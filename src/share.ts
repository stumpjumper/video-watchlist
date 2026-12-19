// Friends' copy of the AI Update feed. Each friend has their own token. Episodes
// are snapshots in shared_episodes + audio_shared/, so trashing or finishing the
// original in the app does not take it away from them.

import { constants } from 'fs';
import { copyFile, mkdir, rename, rm, stat } from 'fs/promises';
import path from 'path';
import { Router, type Request, type Response } from 'express';
import { audioPath } from './audio';
import {
  createFeedShare, deleteSharedEpisode, getExpiredSharedIds, getFeedShares, getShareableVideoIds,
  getVideoById, insertSharedEpisode, isEpisodeShared, revokeFeedShare, type FeedShare,
} from './db';
import { AI_UPDATE_SOURCE } from './episode';
import { PUBLIC_FEED_BASE_URL } from './feed';

export const SHARE_DAYS = 30;
const MAX_NAME = 60;

export function sharedDir(): string {
  return process.env.WATCHLIST_SHARED_DIR || path.join(__dirname, '..', 'audio_shared');
}

export function sharedAudioPath(id: number): string {
  return path.join(sharedDir(), `${id}.m4a`);
}

/** Snapshot one ready AI Update episode. Anything else, or a repeat, is a no-op. */
export async function shareEpisode(id: number): Promise<boolean> {
  const video = getVideoById(id);
  if (!video || video.source !== AI_UPDATE_SOURCE || video.audio_status !== 'ready') return false;
  if (!video.audio_added_at || isEpisodeShared(id)) return false;

  await mkdir(sharedDir(), { recursive: true });
  const dest = sharedAudioPath(id);
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    // FICLONE: an APFS clone, so the copy costs no space until the original goes.
    await copyFile(audioPath(id), tmp, constants.COPYFILE_FICLONE);
    const { size } = await stat(tmp);
    await rename(tmp, dest);
    // shared_at is when the audio was first ready, not now. A copy that has
    // expired therefore cannot be shared again while the original is still here.
    insertSharedEpisode(video, size, video.audio_added_at);
    return true;
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** Drop copies past SHARE_DAYS and pick up any ready episode that was missed. */
export async function sweepSharedEpisodes(): Promise<{ added: number; expired: number }> {
  let added = 0, expired = 0;
  for (const id of getExpiredSharedIds(SHARE_DAYS)) {
    await rm(sharedAudioPath(id), { force: true });
    deleteSharedEpisode(id);
    expired++;
  }
  for (const id of getShareableVideoIds(AI_UPDATE_SOURCE, SHARE_DAYS)) {
    try {
      if (await shareEpisode(id)) added++;
    } catch (err) {
      console.error('[share] could not copy episode', id, err instanceof Error ? err.message : err);
    }
  }
  return { added, expired };
}

export function sharePageUrl(token: string): string {
  return `${PUBLIC_FEED_BASE_URL}/feed/s/${token}`;
}

function shareJson(s: FeedShare) {
  return { id: s.id, name: s.name, url: sharePageUrl(s.token), created_at: s.created_at, last_feed_at: s.last_feed_at };
}

/** Management. Mounted at /api/shares, which condor's Funnel does not expose. */
export const shareApiRouter = Router();

shareApiRouter.get('/', (_req: Request, res: Response) => {
  res.json(getFeedShares().map(shareJson));
});

shareApiRouter.post('/', (req: Request, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > MAX_NAME) {
    res.status(400).json({ error: `name is required (up to ${MAX_NAME} characters)` }); return;
  }
  res.status(201).json(shareJson(createFeedShare(name)));
});

shareApiRouter.delete('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || !revokeFeedShare(id)) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ success: true });
});
