import 'dotenv/config';
import express, { Request, Response } from 'express';
import http from 'http';
import https from 'https';
import { readFileSync } from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, readdir, readFile, rm, stat, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import {
  getVideos, getVideoById, addVideoDeduped, findExistingVideo, hardDelete, markStarted, markFinished, saveSummary,
  getLabels, createLabel, deleteLabel, renameLabel,
  addLabelToVideo, removeLabelFromVideo, setVideoLabels, trashVideo, restoreFromTrash,
  getTrashCount, purgeTrash, getCategories,
  getSources, updateSourceSpeed, updateSourceVoice, getSourceVoice, markAudioReady,
  getSettings, setSetting, getPlaylists, createPlaylist, updatePlaylist, deletePlaylist,
  markAudioDeleted,
  setAudioPending, setAudioGenerating, setAudioFailed, getAudioStatus, getPendingAudioIds,
  setAudioVoice, setAudioDuration, getReadyIdsMissingDuration, getReadyArticleIdsMissingVoice,
  getReadyMissingPublishedAt, savePublishedAt, getReadyYouTubeVideos,
  markAudioFetched,
  getInboxFinishedIds, getInboxInactiveIds, getTrashVideoIds, getExpiredTrashIds,
  getTrashAudioDueIds,
  VideoFilter,
} from './db';
import { parseLifecycleInt } from './lifecycle';
import { buildReaderHtml } from './reader';
import {
  generateAudio, generateEpisodeAudio, downloadYouTubeAudio, audioExists, audioUrl, audioDirSizeBytes, AUDIO_DIR,
  readCachedText, audioPath, textPath, textExists, saveYouTubeTranscript,
  probeAudioDuration, probePublishedAt, SAY_VOICE, episodeVoice, XaiTtsError,
} from './audio';
import { createEpisode, EpisodeError, isLoopbackAddress, isScriptSource, requireVoice } from './episode';
import { refuseUntrusted } from './access';
import { feedRouter } from './feedRoutes';
import { shareApiRouter, shareEpisode, sweepSharedEpisodes } from './share';
import {
  previewUrl, resolveSource, EMOJI_BY_SOURCE, normalizeUrl, externalIdFor,
  IngestError, formatFailure, isRetryableFailure,
} from './ingest';

const execFileAsync = promisify(execFile);

function parseVtt(vtt: string): string {
  const seen = new Set<string>();
  const text: string[] = [];
  for (const line of vtt.split('\n')) {
    const l = line.trim();
    if (!l || l.startsWith('WEBVTT') || l.startsWith('NOTE') || l.includes('-->') || /^\d+$/.test(l)) continue;
    const clean = l.replace(/<[^>]+>/g, '').trim();
    if (clean && !seen.has(clean)) { seen.add(clean); text.push(clean); }
  }
  return text.join(' ');
}

async function fetchTranscript(url: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ytdl-'));
  try {
    await execFileAsync('/opt/homebrew/bin/yt-dlp', [
      '--skip-download', '--write-auto-sub',
      '--sub-langs', 'en', '--sub-format', 'vtt',
      '--no-warnings', '-q',
      '-o', path.join(dir, '%(id)s'), url,
    ]);
    const files = await readdir(dir);
    const vttFile = files.find(f => f.endsWith('.vtt'));
    if (!vttFile) throw new Error('no transcript available for this video');
    const raw = await readFile(path.join(dir, vttFile), 'utf8');
    return parseVtt(raw);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function summarizeWithOpenRouter(transcript: string, title: string): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY not configured');
  const prompt = `Summarize this YouTube video using only these HTML tags: <h3>, <p>, <ul>, <li>, <strong>. Output raw HTML only — no markdown, no code fences. Use this structure:

<h3>Overview</h3>
<p>3-4 sentences describing the main topic, context, and why it matters.</p>
<h3>Key Points</h3>
<ul><li>6-8 specific, concrete points from the video</li></ul>
<h3>Takeaway</h3>
<p>2-3 sentences on the conclusion or what the viewer should do or think differently about.</p>

Video title: "${title}"

Transcript:
${transcript.slice(0, 30000)}`;
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: 'google/gemini-2.0-flash-001',
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`OpenRouter error ${res.status}`);
  const data = await res.json() as { choices: Array<{ message: { content: string } }> };
  return data.choices[0].message.content.trim().replace(/^```html?\s*/i, '').replace(/\s*```$/, '');
}

const app = express();
const HTTP_PORT  = parseInt(process.env.PORT      ?? '4000', 10);
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT ?? '443',  10);
const CERT_DIR   = process.env.CERT_DIR ?? '';

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ── Videos ──────────────────────────────────────────────────────────────────

app.get('/api/videos', (req: Request, res: Response) => {
  const { q, after, before, labels: labelsRaw, label_mode, source } = req.query as Record<string, string>;
  const filter: VideoFilter = {};
  if (q) filter.q = q;
  if (after) filter.after = after;
  if (before) filter.before = before;
  if (labelsRaw) {
    filter.labels = labelsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0);
  }
  if (label_mode === 'and' || label_mode === 'or') filter.label_mode = label_mode;
  if (source) filter.source = source;
  const videos = getVideos(filter);
  const trash_count = getTrashCount();
  res.json({ videos, trash_count });
});

app.post('/api/videos', async (req: Request, res: Response) => {
  let { url, title = '', channel_name = '', emoji = '📺', summary,
        content_type, source, source_metadata, voice } = req.body ?? {};
  if (typeof url !== 'string' || !url.trim()) {
    res.status(400).json({ error: 'url is required' }); return;
  }
  url = url.trim();

  const classified = resolveSource(url, typeof source === 'string' ? source : undefined);
  source = classified.source;
  content_type = classified.contentType;
  if (classified.source === 'x') url = normalizeUrl(url);

  // No voice named: the source's default from Settings. Kept on the row, so a
  // retry uses the same voice and a later change of default does not alter it.
  let voiceMetadata: string | undefined;
  try {
    const choice = requireVoice(voice ?? getSourceVoice(String(source)));
    if (choice.tts === 'xai') voiceMetadata = JSON.stringify(choice);
  } catch (e) {
    if (e instanceof EpisodeError) { res.status(e.status).json({ error: e.message }); return; }
    throw e;
  }

  const externalId = externalIdFor(String(source), url);
  if (externalId) {
    const existing = findExistingVideo(String(source), externalId);
    if (existing) {
      res.status(200).json(existing);
      return;
    }
  }

  if (!String(emoji).trim() || emoji === '📺') {
    emoji = EMOJI_BY_SOURCE[classified.source] ?? emoji;
  }

  if (classified.source === 'x' || !title.trim()) {
    try {
      const preview = await previewUrl(url);
      if (classified.source === 'x') {
        content_type = preview.contentType;
        if (preview.warning?.code === 'not_article') {
          res.status(400).json({ error: preview.warning.message, code: preview.warning.code });
          return;
        }
      }
      if (!title.trim()) title = preview.title || '';
      channel_name = channel_name || preview.channel_name || '';
    } catch (e) {
      if (e instanceof IngestError) {
        res.status(400).json({ error: e.toUserString(), code: e.code }); return;
      }
    }
  }

  if (!title.trim()) {
    res.status(400).json({ error: 'title is required' }); return;
  }

  const summaryStr = typeof summary === 'string' && summary.trim() ? summary.trim() : undefined;
  const { video, created } = addVideoDeduped(
    url, title.trim(), String(channel_name), String(emoji),
    summaryStr, String(source), String(content_type),
    // A video plays its own audio, so a voice only applies to an article.
    (content_type === 'article' ? voiceMetadata : undefined)
      ?? (typeof source_metadata === 'string' ? source_metadata : undefined),
    externalId,
  );
  if (!created) {
    res.status(200).json(video);
    return;
  }
  res.status(201).json(video);

  const settings = getSettings();
  if (settings.audio_on_add === 'true') {
    queueAudioGen(video.id); // queueAudioGen filters to supported types
  }
});

// Submitted script → AI Update or Spudtronomy feed. Caller supplies the origin URL, creator,
// and date. The server stores them and does not fetch the page. Loopback only,
// so the tailnet HTTPS listener does not gain an unauthenticated write.
app.post('/api/episodes', async (req: Request, res: Response) => {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    res.sendStatus(404);
    return;
  }
  try {
    const { video, created } = await createEpisode(req.body ?? {});
    if (created) queueAudioGen(video.id);
    res.status(created ? 201 : 200).json(video);
  } catch (err) {
    if (err instanceof EpisodeError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[episodes]', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Could not create episode' });
  }
});

app.get('/api/categories', (_req: Request, res: Response) => {
  res.json(getCategories());
});

app.get('/api/videos/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(video);
});

// ── Sources ──────────────────────────────────────────────────────────────────

app.get('/api/sources', (_req: Request, res: Response) => {
  res.json(getSources());
});

app.put('/api/sources/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const { default_speed, default_voice } = req.body ?? {};
  if (isNaN(id) || typeof default_speed !== 'number') {
    res.status(400).json({ error: 'invalid' }); return;
  }
  if (default_voice !== undefined) {
    const current = getSources().find(s => s.id === id);
    if (current && current.default_voice === null) {
      res.status(400).json({ error: `${current.display_name} has no TTS` }); return;
    }
    try {
      requireVoice(default_voice || null);
    } catch (e) {
      if (e instanceof EpisodeError) { res.status(e.status).json({ error: e.message }); return; }
      throw e;
    }
  }
  if (!updateSourceSpeed(id, default_speed)) {
    res.status(404).json({ error: 'not found' }); return;
  }
  if (default_voice !== undefined) updateSourceVoice(id, default_voice || 'say');
  res.json({ success: true });
});

app.get('/reader/:id', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).send('Invalid id'); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).send('Not found'); return; }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(buildReaderHtml(video.title, video.channel_name, video.added_at, video.url,
    await audioExists(id) ? audioUrl(id) : null,
    audioGenerating.has(id),
    audioFailed.get(id) ?? null,
    id,
    video.status,
    video.labels,
    video.published_at));
});

app.get('/api/videos/:id/text', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).json({ error: 'Not found' }); return; }

  const cached = await readCachedText(id);
  if (req.query.download !== undefined) {
    if (!cached) { res.status(404).json({ error: 'No text' }); return; }
    const safe = (video.title || '').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || `watchlist-${id}`;
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.txt"`);
    res.type('text/plain; charset=utf-8').send(cached);
    return;
  }
  res.json({ text: cached ?? null });
});

app.get('/api/videos/:id/fileinfo', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).json({ error: 'Not found' }); return; }

  async function statOrNull(p: string) {
    try {
      const s = await stat(p);
      return { size: s.size, mtime: s.mtime.toISOString() };
    } catch { return null; }
  }

  const [audioStat, textStat] = await Promise.all([
    statOrNull(audioPath(id)),
    statOrNull(textPath(id)),
  ]);

  res.json({
    added_at:     video.added_at,
    published_at: video.published_at,
    audio: audioStat && {
      path:              path.relative(path.join(__dirname, '..'), audioPath(id)),
      size:              audioStat.size,
      modified_at:       audioStat.mtime,
      generated_at:      video.audio_added_at,
      fetched_at:        video.audio_fetched_at,
      duration_seconds:  video.audio_duration_seconds,
      voice:             video.audio_voice,
    },
    text: textStat && {
      path:        path.relative(path.join(__dirname, '..'), textPath(id)),
      size:        textStat.size,
      modified_at: textStat.mtime,
    },
  });
});

// ── Audio ────────────────────────────────────────────────────────────────────

const audioGenerating = new Set<number>();
const audioFailed     = new Map<number, string>(); // id → error message

// ── Audio production ──────────────────────────────────────────────────────────
// Articles: fetch text → TTS → m4a.  YouTube videos: yt-dlp download → m4a.

function produceAudio(video: { id: number; url: string; title: string; published_at: string | null; content_type: string; source: string; source_metadata: string | null }): Promise<void> {
  if (isScriptSource(video.source)) {
    return generateEpisodeAudio(video.id, video.title, video.published_at, video.source_metadata);
  }
  return video.content_type === 'video'
    // Transcript after audio: saveYouTubeTranscript never throws, so a
    // caption-less video still gets its audio marked ready. X native video
    // uses the same yt-dlp grab but skips the YouTube caption path.
    ? downloadYouTubeAudio(video.id, video.url)
        .then(() => video.source === 'youtube' ? saveYouTubeTranscript(video.id, video.url) : undefined)
        .then(() => undefined)
    : generateAudio(video.id, video.url, video.title, video.published_at, video.source_metadata);
}

async function finishAudioSuccess(video: { id: number; content_type: string; source_metadata: string | null }): Promise<void> {
  const duration = await probeAudioDuration(video.id);
  if (duration !== null) setAudioDuration(video.id, duration);
  if (video.content_type === 'article') setAudioVoice(video.id, episodeVoice(video.source_metadata).voice);
  markAudioReady(video.id);
  // The hourly sweep retries a failed copy, so it must not fail the audio.
  await shareEpisode(video.id).catch(e => console.error('[share] could not copy episode', video.id, e));
}

// ── Background audio generation queue ────────────────────────────────────────

const audioQueue: number[] = [];
let queueRunning = false;
const QUEUE_MAX_RETRIES = 5;
const QUEUE_RETRY_DELAY = 5 * 60 * 1000; // 5 minutes

const drainQueue = async (): Promise<void> => {
  if (queueRunning) return;
  queueRunning = true;
  while (audioQueue.length > 0) {
    const id = audioQueue.shift()!;
    const video = getVideoById(id);
    if (!video) continue;
    if (video.audio_status === 'ready') continue;
    if (video.audio_retry_count >= QUEUE_MAX_RETRIES) {
      setAudioFailed(id, 'max retries exceeded');
      console.error('[audio] queue: max retries reached for video', id);
      continue;
    }
    setAudioGenerating(id);
    try {
      await produceAudio(video);
      await finishAudioSuccess(video);
      console.log('[audio] queue: generated audio for video', id);
    } catch (e) {
      const msg = formatFailure(e);
      setAudioFailed(id, msg);
      console.error('[audio] queue: failed for video', id, msg);
      const retry = e instanceof XaiTtsError ? e.retryable : isRetryableFailure(e);
      if (!retry) {
        console.error('[audio] queue: permanent failure, not retrying', id);
        continue;
      }
      setTimeout(() => {
        const v = getVideoById(id);
        if (v && v.audio_retry_count < QUEUE_MAX_RETRIES) {
          setAudioPending(id);
          audioQueue.push(id);
          drainQueue().catch(() => {});
        }
      }, QUEUE_RETRY_DELAY);
    }
  }
  queueRunning = false;
};

const queueAudioGen = (id: number): void => {
  const video = getVideoById(id);
  if (!video) return;
  const supported = video.content_type === 'article' || video.content_type === 'video';
  if (!supported) return;
  if (video.audio_status === 'ready' || video.audio_status === 'generating' ||
      video.audio_status === 'pending') return;
  setAudioPending(id);
  if (!audioQueue.includes(id)) audioQueue.push(id);
  drainQueue().catch(e => console.error('[audio] queue error', e));
};

// ── Lifecycle: Inbox auto-trash, audio-on-trash, Trash purge ─────────────────

async function stripAudio(id: number): Promise<void> {
  let hadFile = false;
  try { await unlink(audioPath(id)); hadFile = true; } catch {}
  const st = getAudioStatus(id);
  if (hadFile || (st && st.audio_status !== 'none' && st.audio_status !== 'deleted')) {
    markAudioDeleted(id);
  }
}

/** Row is going away — drop leftover files so they don't orphan. */
async function unlinkItemFiles(id: number): Promise<void> {
  await stripAudio(id);
  try { await unlink(textPath(id)); } catch {}
}

function stripAudioDelaySeconds(): number {
  return parseLifecycleInt(getSettings().lifecycle_strip_audio_after_trash_seconds, 60);
}

async function stripDueAudio(): Promise<number> {
  const seconds = stripAudioDelaySeconds();
  if (seconds <= 0) return 0;
  const ids = getTrashAudioDueIds(seconds);
  for (const id of ids) await stripAudio(id);
  return ids.length;
}

function scheduleStripAudio(id: number): void {
  const seconds = stripAudioDelaySeconds();
  if (seconds <= 0) return;
  setTimeout(() => {
    if (!getTrashAudioDueIds(seconds).includes(id)) return;
    stripAudio(id).catch(e => console.error('[audio] delayed strip error:', e));
  }, seconds * 1000);
}

async function runAudioLifecycle(): Promise<void> {
  // Before anything is trashed, so an episode cannot lose its audio uncopied.
  const shared = await sweepSharedEpisodes();
  if (shared.added > 0 || shared.expired > 0) {
    console.log(`[share] copied ${shared.added}, expired ${shared.expired}`);
  }

  const settings = getSettings();
  const finishedHours = parseLifecycleInt(settings.lifecycle_trash_after_finished_hours, 24);
  const inactiveDays  = parseLifecycleInt(settings.lifecycle_inbox_inactive_days, 30);
  const purgeDays     = parseLifecycleInt(settings.lifecycle_purge_trash_days, 30);

  const toTrash = new Set<number>();
  const finished = finishedHours > 0 ? getInboxFinishedIds(finishedHours) : [];
  const inactive = inactiveDays > 0 ? getInboxInactiveIds(inactiveDays) : [];
  for (const id of finished) toTrash.add(id);
  for (const id of inactive) toTrash.add(id);
  for (const id of toTrash) trashVideo(id);

  const stripped = await stripDueAudio();

  let purged = 0;
  if (purgeDays > 0) {
    for (const id of getExpiredTrashIds(purgeDays)) {
      await unlinkItemFiles(id);
      if (hardDelete(id)) purged++;
    }
  }

  if (toTrash.size > 0 || stripped > 0 || purged > 0) {
    console.log(
      `[lifecycle] inbox→trash ${toTrash.size} (finished ${finished.length}, inactive ${inactive.length}); stripped audio ${stripped}; purged ${purged}`
    );
  }
}

(async () => {
  // Inbox/Trash lifecycle first (may unlink media), then mark remaining disk files as ready
  await runAudioLifecycle().catch(e => console.error('[audio] lifecycle error:', e));
  try {
    const files = await readdir(AUDIO_DIR);
    for (const f of files) {
      const m = f.match(/^(\d+)\.m4a$/);
      if (m) markAudioReady(parseInt(m[1], 10));
    }
  } catch {}
  // Re-queue any items that were pending when the server last stopped
  const pending = getPendingAudioIds();
  if (pending.length > 0) {
    console.log(`[audio] queue: re-queuing ${pending.length} pending item(s) from previous run`);
    for (const id of pending) audioQueue.push(id);
    drainQueue().catch(e => console.error('[audio] queue error', e));
  }
  // Backfill duration/voice for existing ready audio that predates these columns.
  // Voice is a best-effort assumption (current SAY_VOICE) — historical voice isn't
  // recoverable if it was ever changed, but it never has been.
  const missingDuration = getReadyIdsMissingDuration();
  for (const id of missingDuration) {
    const duration = await probeAudioDuration(id);
    if (duration !== null) setAudioDuration(id, duration);
  }
  if (missingDuration.length > 0) console.log(`[audio] backfill: probed duration for ${missingDuration.length} file(s)`);
  const missingVoice = getReadyArticleIdsMissingVoice();
  for (const id of missingVoice) setAudioVoice(id, SAY_VOICE);
  if (missingVoice.length > 0) console.log(`[audio] backfill: assumed voice "${SAY_VOICE}" for ${missingVoice.length} article(s)`);
  // Backfill published_at for ready items that predate its capture — the
  // podcast feed sorts by it now. Best-effort; items whose date can't be
  // determined keep falling back to added_at in the feed.
  const missingPublished = getReadyMissingPublishedAt();
  let publishedFilled = 0;
  for (const v of missingPublished) {
    const publishedAt = await probePublishedAt(v.url, v.content_type);
    if (publishedAt) { savePublishedAt(v.id, publishedAt); publishedFilled++; }
  }
  if (missingPublished.length > 0) console.log(`[audio] backfill: published_at for ${publishedFilled}/${missingPublished.length} item(s)`);
  await sweepMissingTranscripts();
})();

// Fetch transcripts for ready videos that don't have one (predate capture,
// or hit a 429 when their audio was produced). Paced, and aborts on a 429 —
// YouTube rate-limits caption-fetch bursts, sometimes for hours; runs at
// startup and on a daily timer, so gaps self-heal.
async function sweepMissingTranscripts(): Promise<void> {
  let tried = 0, got = 0, limited = false;
  for (const v of getReadyYouTubeVideos()) {
    if (await textExists(v.id)) continue;
    tried++;
    const r = await saveYouTubeTranscript(v.id, v.url);
    if (r === 'ok') got++;
    if (r === 'ratelimited') { limited = true; break; }
    await new Promise(res => setTimeout(res, 3000));
  }
  if (tried > 0) console.log(`[audio] backfill: transcripts for ${got}/${tried} video(s)`
    + (limited ? ' — YouTube rate-limited, will retry on the daily sweep' : ''));
}

// Hourly so a 24h "after I finish" setting is ~24h, not 24–48h from a daily tick.
setInterval(() => {
  runAudioLifecycle().catch(e => console.error('[audio] lifecycle error:', e));
}, 60 * 60 * 1000);

setInterval(() => {
  sweepMissingTranscripts().catch(e => console.error('[audio] transcript sweep error:', e));
}, 24 * 60 * 60 * 1000);

// Frequent enough that a 60s restore window is real, not "next hourly tick".
setInterval(() => {
  stripDueAudio().catch(e => console.error('[audio] strip error:', e));
}, 15 * 1000);

// Serve generated audio files. Record the first time each file is actually
// requested (almost always Overcast) as "fetched" — a signal distinct from
// audio_added_at (when generation finished). markAudioFetched() is a no-op
// after the first call, so repeat range requests for the same episode
// (common with streaming/partial downloads) don't matter.
app.use('/audio', (req: Request, _res: Response, next) => {
  const m = req.path.match(/^\/(\d+)\.m4a$/);
  if (m) markAudioFetched(parseInt(m[1], 10));
  next();
});
app.use('/audio', express.static(AUDIO_DIR, { maxAge: '7d' }));

// ── Podcast feeds and friend sharing ────────────────────────────────────────
// /feed is public through condor's Funnel (src/feedRoutes.ts). /api/shares is not.
app.use('/feed', feedRouter);
app.use('/api/shares', shareApiRouter);

// Check / trigger audio generation
app.post('/api/videos/:id/audio', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).json({ error: 'Not found' }); return; }

  if (await audioExists(id)) {
    res.json({ status: 'ready', url: audioUrl(id) });
    return;
  }

  const supported = video.content_type === 'article' || video.content_type === 'video';
  if (!supported) {
    res.status(422).json({ error: 'Audio not supported for this content type' });
    return;
  }

  if (audioGenerating.has(id)) {
    res.json({ status: 'generating' });
    return;
  }

  // Clear any previous failure so user can retry
  audioFailed.delete(id);
  audioGenerating.add(id);
  setAudioGenerating(id);
  res.json({ status: 'generating' });

  produceAudio(video)
    .then(() => finishAudioSuccess(video))
    .then(() => { audioGenerating.delete(id); })
    .catch(e => {
      audioGenerating.delete(id);
      const msg = formatFailure(e);
      audioFailed.set(id, msg);
      setAudioFailed(id, msg);
      console.error('[audio] production failed for video', id, msg);
    });
});

app.get('/api/videos/:id/next', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  const { q, after, before, labels: labelsRaw, label_mode, source } = req.query as Record<string, string>;
  const filter: VideoFilter = {};
  if (q) filter.q = q;
  if (after) filter.after = after;
  if (before) filter.before = before;
  if (labelsRaw) filter.labels = labelsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0);
  if (label_mode === 'and' || label_mode === 'or') filter.label_mode = label_mode;
  if (source) filter.source = source;
  const videos = getVideos(filter);
  const idx = videos.findIndex(v => v.id === id);
  const next = idx >= 0 && idx < videos.length - 1 ? videos[idx + 1] : null;
  if (!next) { res.json(null); return; }
  res.json({ id: next.id, title: next.title, channel_name: next.channel_name, has_audio: await audioExists(next.id) });
});

app.get('/api/videos/:id/audio/status', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  if (await audioExists(id)) {
    res.json({ status: 'ready', url: audioUrl(id) }); return;
  }
  // Check in-memory state first (user-triggered generation)
  if (audioGenerating.has(id)) {
    res.json({ status: 'generating' }); return;
  }
  if (audioFailed.has(id)) {
    res.json({ status: 'failed', error: audioFailed.get(id) }); return;
  }
  // Fall back to DB status (background queue)
  const dbSt = getAudioStatus(id);
  if (dbSt?.audio_status === 'generating' || dbSt?.audio_status === 'pending') {
    res.json({ status: 'generating' }); return;
  }
  if (dbSt?.audio_status === 'failed') {
    res.json({ status: 'failed', error: dbSt.audio_error }); return;
  }
  res.json({ status: 'none' });
});

app.get('/api/audio/stats', async (_req: Request, res: Response) => {
  const bytes = await audioDirSizeBytes();
  res.json({ bytes, mb: Math.round(bytes / 1024 / 1024 * 10) / 10 });
});

app.get('/api/preview', async (req: Request, res: Response) => {
  const url = req.query.url as string;
  if (!url) { res.status(400).json({ error: 'url required', code: 'bad_url' }); return; }

  try {
    const preview = await previewUrl(url);
    res.json(preview);
  } catch (e) {
    if (e instanceof IngestError) {
      res.status(422).json({ error: e.message, code: e.code, retryable: e.retryable });
      return;
    }
    res.status(502).json({ error: formatFailure(e), code: 'fetch_failed' });
  }
});

app.delete('/api/videos/purge', async (_req: Request, res: Response) => {
  const ids = getTrashVideoIds();
  for (const id of ids) await unlinkItemFiles(id);
  const count = purgeTrash();
  res.json({ deleted: count });
});

app.delete('/api/videos/:id', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  if (!getVideoById(id)) { res.status(404).json({ error: 'not found' }); return; }
  await unlinkItemFiles(id);
  if (!hardDelete(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

app.post('/api/videos/:id/started', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || !markStarted(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

app.post('/api/videos/:id/finished', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || !markFinished(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

app.put('/api/videos/:id/labels', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const { labelIds } = req.body ?? {};
  if (isNaN(id) || !Array.isArray(labelIds)) {
    res.status(400).json({ error: 'labelIds array required' }); return;
  }
  if (!setVideoLabels(id, labelIds.map(Number))) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

app.post('/api/videos/:id/trash', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || !trashVideo(id)) { res.status(404).json({ error: 'not found' }); return; }
  scheduleStripAudio(id);
  res.json({ success: true });
});

app.post('/api/videos/:id/restore', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || !restoreFromTrash(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

app.post('/api/videos/:id/labels/:labelId', (req: Request, res: Response) => {
  const id      = parseInt(req.params.id, 10);
  const labelId = parseInt(req.params.labelId, 10);
  if (isNaN(id) || isNaN(labelId) || !addLabelToVideo(id, labelId)) {
    res.status(404).json({ error: 'not found' }); return;
  }
  res.json({ success: true });
});

app.delete('/api/videos/:id/labels/:labelId', (req: Request, res: Response) => {
  const id      = parseInt(req.params.id, 10);
  const labelId = parseInt(req.params.labelId, 10);
  if (isNaN(id) || isNaN(labelId)) { res.status(400).json({ error: 'invalid id' }); return; }
  const result = removeLabelFromVideo(id, labelId);
  if (!result.ok) { res.status(409).json({ error: 'cannot remove last label' }); return; }
  res.json({ success: true, restoredInbox: result.restoredInbox });
});

app.post('/api/videos/:id/summary', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'invalid id' }); return; }
  const video = getVideoById(id);
  if (!video) { res.status(404).json({ error: 'not found' }); return; }
  if (video.summary) { res.json({ summary: video.summary }); return; }
  try {
    const transcript = await fetchTranscript(video.url);
    const summary = await summarizeWithOpenRouter(transcript, video.title);
    saveSummary(id, summary);
    res.json({ summary });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'unknown error';
    res.status(502).json({ error: msg });
  }
});

// ── Labels ──────────────────────────────────────────────────────────────────

app.get('/api/labels', (_req: Request, res: Response) => {
  res.json(getLabels());
});

app.post('/api/labels', (req: Request, res: Response) => {
  const { name } = req.body ?? {};
  if (typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'name is required' }); return;
  }
  const label = createLabel(name);
  if (!label) { res.status(409).json({ error: 'label name already exists' }); return; }
  res.status(201).json(label);
});

app.delete('/api/labels/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'invalid id' }); return; }
  const result = deleteLabel(id);
  if (!result.ok) { res.status(409).json({ error: result.reason }); return; }
  res.json({ success: true });
});

app.put('/api/labels/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const { name } = req.body ?? {};
  if (isNaN(id) || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'name required' }); return;
  }
  const result = renameLabel(id, name);
  if (!result.ok) { res.status(409).json({ error: result.reason }); return; }
  res.json({ success: true });
});

// ── Trash ────────────────────────────────────────────────────────────────────

app.get('/api/trash', (_req: Request, res: Response) => {
  const videos = getVideos({ labels: [2] });
  res.json({ videos });
});

// ── Settings ─────────────────────────────────────────────────────────────────

app.get('/api/settings', (_req: Request, res: Response) => {
  res.json(getSettings());
});

app.put('/api/settings', (req: Request, res: Response) => {
  const updates = req.body ?? {};
  if (typeof updates !== 'object' || Array.isArray(updates)) {
    res.status(400).json({ error: 'body must be an object' }); return;
  }
  for (const [key, value] of Object.entries(updates)) setSetting(key, String(value));
  res.json(getSettings());
});

// ── Playlists ─────────────────────────────────────────────────────────────────

app.get('/api/playlists', (_req: Request, res: Response) => {
  res.json(getPlaylists());
});

app.post('/api/playlists', (req: Request, res: Response) => {
  const { name, filter_json } = req.body ?? {};
  if (!name || typeof name !== 'string') { res.status(400).json({ error: 'name required' }); return; }
  const playlist = createPlaylist(name, typeof filter_json === 'string' ? filter_json : '{}');
  if (!playlist) { res.status(409).json({ error: 'name already exists' }); return; }
  res.status(201).json(playlist);
});

app.put('/api/playlists/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const { name, filter_json } = req.body ?? {};
  if (isNaN(id) || !name || typeof name !== 'string') { res.status(400).json({ error: 'invalid' }); return; }
  if (!updatePlaylist(id, name, typeof filter_json === 'string' ? filter_json : '{}')) {
    res.status(404).json({ error: 'not found' }); return;
  }
  res.json({ success: true });
});

app.delete('/api/playlists/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || !deletePlaylist(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});

// ── Servers ──────────────────────────────────────────────────────────────────

http.createServer(app).listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`HTTP  listening on http://localhost:${HTTP_PORT}`);
});

if (CERT_DIR) {
  try {
    const key  = readFileSync(`${CERT_DIR}/server.key`);
    const cert = readFileSync(`${CERT_DIR}/server.crt`);
    // '::' with dual-stack (Node doesn't set IPV6_V6ONLY) covers both IPv4 and IPv6 —
    // '0.0.0.0' alone left the Tailscale IPv6 address unreachable, causing hangs on
    // clients that try IPv6 first (Happy Eyeballs) before ever falling back to IPv4.
    const secure = https.createServer({ key, cert }, app);
    refuseUntrusted(secure);
    secure.listen(HTTPS_PORT, '::', () => {
      console.log(`HTTPS listening on port ${HTTPS_PORT} (IPv4 + IPv6)`);
    });
  } catch (err) {
    console.error('HTTPS cert load failed — running HTTP only:', err);
  }
}
