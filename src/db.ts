import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'crypto';
import path from 'path';
import {
  inboxFinishedIds, inboxInactiveIds, trashIds, trashOlderIds, trashAudioDueIds,
  stampStarted, stampFinished,
} from './lifecycle';
import { externalIdFor } from './ingest/classify';
import { chooseKeeper, isUniqueConstraint } from './dedupe';

const db = new DatabaseSync(
  process.env.WATCHLIST_DB || path.join(__dirname, '..', 'watchlist.db'),
);

db.exec('PRAGMA foreign_keys = ON');
// Overwrite deleted rows, so a removed friend's name does not linger in the file.
db.exec('PRAGMA secure_delete = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS videos (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    url          TEXT    NOT NULL,
    title        TEXT    NOT NULL,
    channel_name TEXT    NOT NULL DEFAULT '',
    emoji        TEXT    NOT NULL DEFAULT '📺',
    added_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    started_at   TEXT,
    removed_at   TEXT,
    status       TEXT    NOT NULL DEFAULT 'new',
    summary      TEXT
  )
`);

// legacy column additions (old DBs pre-V2)
try { db.exec('ALTER TABLE videos ADD COLUMN started_at TEXT'); } catch {}
try { db.exec('ALTER TABLE videos ADD COLUMN removed_at TEXT'); } catch {}
try { db.exec('ALTER TABLE videos ADD COLUMN summary TEXT'); } catch {}

// legacy status value migrations
db.exec(`UPDATE videos SET status = 'new'     WHERE status = 'unplayed'`);
db.exec(`UPDATE videos SET status = 'started' WHERE status = 'played'`);
const videoCols = new Set(
  (db.prepare('PRAGMA table_info(videos)').all() as { name: string }[]).map(c => c.name),
);
if (videoCols.has('played_at')) {
  db.exec(`UPDATE videos SET started_at = played_at WHERE played_at IS NOT NULL AND started_at IS NULL`);
}

// V3 prep columns (idempotent)
try { db.exec(`ALTER TABLE videos ADD COLUMN source TEXT NOT NULL DEFAULT 'youtube'`); } catch {}
try { db.exec(`ALTER TABLE videos ADD COLUMN content_type TEXT NOT NULL DEFAULT 'video'`); } catch {}
try { db.exec(`ALTER TABLE videos ADD COLUMN external_id TEXT`); } catch {}
try { db.exec(`ALTER TABLE videos ADD COLUMN source_metadata TEXT`); } catch {}

// V2 migration: labels system
const { user_version: userVersion } = db.prepare('PRAGMA user_version').get() as { user_version: number };

if (userVersion < 1) {
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS labels (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT    NOT NULL UNIQUE,
        created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS video_labels (
        video_id   INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        label_id   INTEGER NOT NULL REFERENCES labels(id),
        labeled_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (video_id, label_id)
      )
    `);
    db.exec(`INSERT OR IGNORE INTO labels (id, name) VALUES (1, 'Inbox')`);
    db.exec(`INSERT OR IGNORE INTO labels (id, name) VALUES (2, 'Trash')`);
    // active videos → Inbox
    db.exec(`
      INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at)
      SELECT id, 1, added_at FROM videos WHERE status IN ('new', 'started')
    `);
    // removed videos → Trash
    db.exec(`
      INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at)
      SELECT id, 2, COALESCE(removed_at, added_at) FROM videos WHERE status = 'removed'
    `);
    // normalize: Trash label carries the removed semantic now
    db.exec(`UPDATE videos SET status = 'new' WHERE status = 'removed'`);
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

if (userVersion < 2) {
  db.exec('BEGIN');
  try {
    db.exec(`ALTER TABLE videos ADD COLUMN published_at TEXT`);
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 3) {
  db.exec('BEGIN');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    db.exec(`INSERT OR IGNORE INTO settings (key, value) VALUES
      ('audio_on_add','true'),
      ('autoplay','true'),
      ('tts_voice','Ava (Premium)'),
      ('pre_cache_count','3')`);

    db.exec(`CREATE TABLE IF NOT EXISTS playlists (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL UNIQUE,
      filter_json TEXT NOT NULL DEFAULT '{}',
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS sources (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key    TEXT NOT NULL UNIQUE,
      display_name  TEXT NOT NULL,
      default_speed REAL NOT NULL DEFAULT 1.0
    )`);
    db.exec(`INSERT OR IGNORE INTO sources (source_key, display_name, default_speed) VALUES
      ('youtube','YouTube',1.0),
      ('ars_technica','Ars Technica',1.2),
      ('web','Web',1.0)`);

    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_status TEXT NOT NULL DEFAULT 'none'`); } catch {}
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_error TEXT`); } catch {}
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_added_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_expires_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_retry_count INTEGER NOT NULL DEFAULT 0`); } catch {}

    db.exec('PRAGMA user_version = 3');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 4) {
  db.exec('BEGIN');
  try {
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_voice TEXT`); } catch {}
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_duration_seconds INTEGER`); } catch {}
    // Nicer podcast title than the terse original — display_name has never been user-editable.
    db.exec(`UPDATE sources SET display_name = 'Web Article' WHERE source_key = 'web' AND display_name = 'Web'`);
    db.exec('PRAGMA user_version = 4');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 5) {
  db.exec('BEGIN');
  try {
    // First time the audio file was actually requested (Overcast fetching it) —
    // distinct from audio_added_at (when generation finished). Set once, never
    // overwritten, so repeat range requests for the same episode don't matter.
    try { db.exec(`ALTER TABLE videos ADD COLUMN audio_fetched_at TEXT`); } catch {}
    db.exec('PRAGMA user_version = 5');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 6) {
  db.exec('BEGIN');
  try {
    db.exec(`INSERT OR IGNORE INTO sources (source_key, display_name, default_speed) VALUES
      ('x','X',1.0)`);
    db.exec('PRAGMA user_version = 6');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 7) {
  db.exec('BEGIN');
  try {
    try { db.exec(`ALTER TABLE videos ADD COLUMN finished_at TEXT`); } catch {}
    db.exec(`INSERT OR IGNORE INTO settings (key, value) VALUES
      ('lifecycle_trash_after_finished_hours','24'),
      ('lifecycle_inbox_inactive_days','30'),
      ('lifecycle_purge_trash_days','30')`);
    db.exec('PRAGMA user_version = 7');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 8) {
  db.exec('BEGIN');
  try {
    // started_at was never written. Without this, inactivity would be added_at
    // and the first lifecycle pass would auto-trash the existing Inbox backlog.
    db.exec(`UPDATE videos SET started_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
             WHERE started_at IS NULL`);
    db.exec('PRAGMA user_version = 8');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 9) {
  db.exec('BEGIN');
  try {
    db.exec(`INSERT OR IGNORE INTO settings (key, value) VALUES
      ('lifecycle_strip_audio_after_trash_seconds','60')`);
    db.exec('PRAGMA user_version = 9');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 10) {
  const rows = db.prepare(
    `SELECT id, url, source FROM videos WHERE external_id IS NULL OR external_id = ''`
  ).all() as { id: number; url: string; source: string }[];
  const upd = db.prepare(
    `UPDATE videos SET external_id = ? WHERE id = ? AND (external_id IS NULL OR external_id = '')`
  );
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const ext = externalIdFor(row.source, row.url);
      if (ext) upd.run(ext, row.id);
    }
    db.exec('PRAGMA user_version = 10');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 11) {
  db.exec('BEGIN');
  try {
    db.exec(`INSERT OR IGNORE INTO sources (source_key, display_name, default_speed) VALUES
      ('ai_update','AI Update',1.0)`);
    db.exec('PRAGMA user_version = 11');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 12) {
  db.exec('BEGIN');
  try {
    db.exec(`INSERT OR IGNORE INTO sources (source_key, display_name, default_speed) VALUES
      ('spudtronomy','Spudtronomy',1.0)`);
    db.exec(`UPDATE videos SET source = 'spudtronomy'
      WHERE source = 'ai_update' AND lower(trim(channel_name)) = 'spudtronomy'`);
    db.exec('PRAGMA user_version = 12');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 13) {
  db.exec('BEGIN');
  try {
    // shared_episodes has no foreign key to videos: it must outlive the original row.
    db.exec(`
      CREATE TABLE IF NOT EXISTS feed_shares (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        token        TEXT NOT NULL UNIQUE,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
        last_feed_at TEXT,
        revoked_at   TEXT
      );
      CREATE TABLE IF NOT EXISTS shared_episodes (
        video_id         INTEGER PRIMARY KEY,
        title            TEXT NOT NULL,
        channel_name     TEXT NOT NULL,
        url              TEXT NOT NULL,
        summary          TEXT,
        published_at     TEXT,
        duration_seconds INTEGER,
        size_bytes       INTEGER NOT NULL,
        shared_at        TEXT NOT NULL
      );
    `);
    db.exec('PRAGMA user_version = 13');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 14) {
  db.exec('BEGIN');
  try {
    // Removing a friend now deletes the row, so nothing keeps the name.
    db.exec(`DELETE FROM feed_shares WHERE revoked_at IS NOT NULL`);
    db.exec(`ALTER TABLE feed_shares DROP COLUMN revoked_at`);
    db.exec('PRAGMA user_version = 14');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

if (userVersion < 15) {
  db.exec('BEGIN');
  try {
    // NULL means the source has no TTS: YouTube plays its own audio.
    try { db.exec(`ALTER TABLE sources ADD COLUMN default_voice TEXT DEFAULT 'say'`); } catch {}
    db.exec(`UPDATE sources SET default_voice = NULL WHERE source_key = 'youtube'`);
    // Shown in Settings but never read by the audio code.
    db.exec(`DELETE FROM settings WHERE key = 'tts_voice'`);
    db.exec('PRAGMA user_version = 15');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureExternalIdIndex(): void {
  const dupe = db.prepare(`
    SELECT 1 AS n FROM videos
    WHERE external_id IS NOT NULL AND external_id != ''
    GROUP BY source, external_id
    HAVING COUNT(*) > 1
    LIMIT 1
  `).get();
  if (dupe) {
    console.warn('[db] duplicate external_id rows present; unique index not created yet');
    return;
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS videos_source_external_id
    ON videos(source, external_id)
    WHERE external_id IS NOT NULL AND external_id != ''
  `);
}
ensureExternalIdIndex();

// ── Types ──────────────────────────────────────────────────────────────────

export interface Source {
  id: number;
  source_key: string;
  display_name: string;
  default_speed: number;
  default_voice: string | null; // NULL: no TTS for this source
}

export interface Playlist {
  id: number;
  name: string;
  filter_json: string;
  created_at: string;
}

export interface Label {
  id: number;
  name: string;
  created_at: string;
}

export interface VideoLabel {
  label_id: number;
  label_name: string;
  labeled_at: string;
}

export interface Video {
  id: number;
  url: string;
  title: string;
  channel_name: string;
  emoji: string;
  added_at: string;
  started_at: string | null;
  finished_at: string | null;
  status: string;
  summary: string | null;
  source: string;
  content_type: string;
  external_id: string | null;
  source_metadata: string | null;
  published_at: string | null;
  audio_status: string;
  audio_error: string | null;
  audio_added_at: string | null;
  audio_expires_at: string | null;
  audio_retry_count: number;
  audio_voice: string | null;
  audio_duration_seconds: number | null;
  audio_fetched_at: string | null;
  labels: VideoLabel[];
}

export interface VideoFilter {
  q?: string;
  after?: string;
  before?: string;
  labels?: number[];
  label_mode?: 'and' | 'or';
  source?: string;
}

// ── Internal helpers ────────────────────────────────────────────────────────

function attachLabels(videos: Omit<Video, 'labels'>[]): Video[] {
  if (videos.length === 0) return [];
  const ids = videos.map(v => v.id);
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT vl.video_id, vl.label_id, l.name AS label_name, vl.labeled_at
    FROM video_labels vl JOIN labels l ON l.id = vl.label_id
    WHERE vl.video_id IN (${ph})
    ORDER BY vl.labeled_at
  `).all(...ids) as { video_id: number; label_id: number; label_name: string; labeled_at: string }[];

  const labelMap = new Map<number, VideoLabel[]>();
  for (const row of rows) {
    if (!labelMap.has(row.video_id)) labelMap.set(row.video_id, []);
    labelMap.get(row.video_id)!.push({
      label_id: row.label_id,
      label_name: row.label_name,
      labeled_at: row.labeled_at,
    });
  }
  return videos.map(v => ({ ...v, labels: labelMap.get(v.id) ?? [] }));
}

// ── Video queries ──────────────────────────────────────────────────────────

export function getVideos(filter: VideoFilter = {}): Video[] {
  const { q, after, before, labels, label_mode = 'or', source } = filter;
  const conditions: string[] = [];
  const params: (string | number)[] = [];

  const requestingTrash = labels && labels.includes(2);

  if (!labels || labels.length === 0) {
    conditions.push('EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 1)');
    conditions.push('NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 2)');
  } else if (label_mode === 'and') {
    for (const lid of labels) {
      conditions.push('EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = ?)');
      params.push(lid);
    }
    if (!requestingTrash) conditions.push('NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 2)');
  } else {
    const lph = labels.map(() => '?').join(',');
    conditions.push(`EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id IN (${lph}))`);
    params.push(...labels);
    if (!requestingTrash) conditions.push('NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 2)');
  }

  if (q) {
    conditions.push('(LOWER(v.title) LIKE ? OR LOWER(v.channel_name) LIKE ?)');
    const like = `%${q.toLowerCase()}%`;
    params.push(like, like);
  }
  if (after)  { conditions.push('v.added_at >= ?'); params.push(after); }
  if (before) { conditions.push('v.added_at <= ?'); params.push(before); }
  if (source) { conditions.push('v.source = ?'); params.push(source); }

  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const rows = db.prepare(`SELECT * FROM videos v ${where} ORDER BY v.added_at DESC`).all(...params) as Omit<Video, 'labels'>[];
  return attachLabels(rows);
}

export function getVideoById(id: number): Video | null {
  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as Omit<Video, 'labels'> | undefined;
  if (!row) return null;
  return attachLabels([row])[0];
}

export function addVideo(
  url: string,
  title: string,
  channel_name: string,
  emoji: string,
  summary?: string,
  source?: string,
  content_type?: string,
  source_metadata?: string,
  external_id?: string | null,
): Video {
  const info = db.prepare(
    `INSERT INTO videos (url, title, channel_name, emoji, status, summary, source, content_type, source_metadata, external_id)
     VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`
  ).run(
    url, title, channel_name, emoji,
    summary ?? null,
    source ?? 'youtube',
    content_type ?? 'video',
    source_metadata ?? null,
    external_id || null,
  );
  const id = info.lastInsertRowid as number;
  db.prepare(`INSERT INTO video_labels (video_id, label_id) VALUES (?, 1)`).run(id);
  return getVideoById(id)!;
}

function getVideosByExternalId(source: string, externalId: string): Video[] {
  const rows = db.prepare(
    `SELECT * FROM videos WHERE source = ? AND external_id = ? ORDER BY id`
  ).all(source, externalId) as Omit<Video, 'labels'>[];
  return attachLabels(rows);
}

export function findExistingVideo(source: string, externalId: string): Video | null {
  const existing = getVideosByExternalId(source, externalId);
  if (existing.length === 0) return null;
  return chooseKeeper(existing);
}

/**
 * Insert, or return the row already stored for this source + external id.
 * Does not overwrite title, status, labels, or audio. A Trash match is returned as-is.
 */
export function addVideoDeduped(
  url: string,
  title: string,
  channel_name: string,
  emoji: string,
  summary: string | undefined,
  source: string,
  content_type: string,
  source_metadata: string | undefined,
  external_id: string | null,
): { video: Video; created: boolean } {
  if (external_id) {
    const existing = findExistingVideo(source, external_id);
    if (existing) return { video: existing, created: false };
  }
  try {
    const video = addVideo(
      url, title, channel_name, emoji, summary, source, content_type, source_metadata, external_id,
    );
    return { video, created: true };
  } catch (err) {
    if (external_id && isUniqueConstraint(err)) {
      const existing = findExistingVideo(source, external_id);
      if (existing) return { video: existing, created: false };
    }
    throw err;
  }
}

export function getCategories(): { source: string; count: number }[] {
  return db.prepare(
    `SELECT source, COUNT(*) AS count FROM videos
     WHERE EXISTS (SELECT 1 FROM video_labels WHERE video_id = videos.id AND label_id = 1)
     GROUP BY source ORDER BY source`
  ).all() as { source: string; count: number }[];
}

export function hardDelete(id: number): boolean {
  return (db.prepare('DELETE FROM videos WHERE id = ?').run(id).changes as number) > 0;
}

export function markStarted(id: number): boolean {
  return stampStarted(db, id);
}

export function markFinished(id: number): boolean {
  return stampFinished(db, id);
}

export function getInboxFinishedIds(hours: number): number[] {
  return inboxFinishedIds(db, hours);
}

export function getInboxInactiveIds(days: number): number[] {
  return inboxInactiveIds(db, days);
}

export function getTrashVideoIds(): number[] {
  return trashIds(db);
}

export function getExpiredTrashIds(days: number): number[] {
  return trashOlderIds(db, days);
}

export function getTrashAudioDueIds(seconds: number): number[] {
  return trashAudioDueIds(db, seconds);
}

export function saveSummary(id: number, summary: string): boolean {
  return (db.prepare('UPDATE videos SET summary = ? WHERE id = ?').run(summary, id).changes as number) > 0;
}

// ── Label management ────────────────────────────────────────────────────────

export function getLabels(): Label[] {
  return db.prepare('SELECT * FROM labels ORDER BY id').all() as Label[];
}

export function createLabel(name: string): Label | null {
  try {
    const info = db.prepare('INSERT INTO labels (name) VALUES (?)').run(name.trim());
    return db.prepare('SELECT * FROM labels WHERE id = ?').get(info.lastInsertRowid) as Label;
  } catch {
    return null; // duplicate name
  }
}

export function deleteLabel(id: number): { ok: boolean; reason?: string } {
  if (id === 1 || id === 2) return { ok: false, reason: 'system label' };
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM video_labels WHERE label_id = ?').get(id) as { n: number };
  if (n > 0) return { ok: false, reason: 'label in use' };
  db.prepare('DELETE FROM labels WHERE id = ?').run(id);
  return { ok: true };
}

export function renameLabel(id: number, name: string): { ok: boolean; reason?: string } {
  if (id === 1 || id === 2) return { ok: false, reason: 'system label' };
  try {
    const changed = (db.prepare('UPDATE labels SET name = ? WHERE id = ?').run(name.trim(), id).changes as number) > 0;
    return changed ? { ok: true } : { ok: false, reason: 'not found' };
  } catch { return { ok: false, reason: 'name already exists' }; }
}

// ── Label assignment ────────────────────────────────────────────────────────

export function addLabelToVideo(videoId: number, labelId: number): boolean {
  if (!db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId)) return false;
  db.prepare(
    `INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
  ).run(videoId, labelId);
  return true;
}

export function removeLabelFromVideo(videoId: number, labelId: number): { ok: boolean; restoredInbox: boolean } {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM video_labels WHERE video_id = ?').get(videoId) as { n: number };
  if (n <= 1) {
    if (labelId === 1) return { ok: false, restoredInbox: false };
    // last label: restore Inbox before removing
    db.prepare(
      `INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at) VALUES (?, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
    ).run(videoId);
    db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = ?').run(videoId, labelId);
    return { ok: true, restoredInbox: true };
  }
  db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = ?').run(videoId, labelId);
  return { ok: true, restoredInbox: false };
}

export function setVideoLabels(videoId: number, labelIds: number[]): boolean {
  if (!db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId)) return false;
  const finalIds = labelIds.length === 0 ? [1] : labelIds; // enforce min one label (default Inbox)
  const current = (db.prepare('SELECT label_id FROM video_labels WHERE video_id = ?').all(videoId) as { label_id: number }[]).map(r => r.label_id);
  for (const lid of current) {
    if (!finalIds.includes(lid)) db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = ?').run(videoId, lid);
  }
  for (const lid of finalIds) {
    if (!current.includes(lid)) db.prepare(
      `INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
    ).run(videoId, lid);
  }
  return true;
}

export function archiveVideo(videoId: number, labelIds: number[]): boolean {
  const validIds = labelIds.filter(id => id !== 1 && id !== 2);
  if (validIds.length === 0) return false;
  if (!db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId)) return false;
  for (const lid of validIds) {
    db.prepare(
      `INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
    ).run(videoId, lid);
  }
  db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = 1').run(videoId);
  return true;
}

export function trashVideo(videoId: number): boolean {
  if (!db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId)) return false;
  db.prepare(
    `INSERT OR IGNORE INTO video_labels (video_id, label_id, labeled_at) VALUES (?, 2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
  ).run(videoId);
  db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = 1').run(videoId);
  return true;
}

export function restoreFromTrash(videoId: number): boolean {
  if (!db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId)) return false;
  db.prepare('DELETE FROM video_labels WHERE video_id = ? AND label_id = 2').run(videoId);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM video_labels WHERE video_id = ?').get(videoId) as { n: number };
  if (n === 0) {
    db.prepare(
      `INSERT INTO video_labels (video_id, label_id, labeled_at) VALUES (?, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
    ).run(videoId);
  }
  return true;
}

export function getTrashCount(): number {
  return (db.prepare('SELECT COUNT(DISTINCT video_id) AS n FROM video_labels WHERE label_id = 2').get() as { n: number }).n;
}

export function purgeTrash(): number {
  const rows = db.prepare('SELECT video_id FROM video_labels WHERE label_id = 2').all() as { video_id: number }[];
  if (rows.length === 0) return 0;
  const ids = rows.map(r => r.video_id);
  const ph = ids.map(() => '?').join(',');
  return (db.prepare(`DELETE FROM videos WHERE id IN (${ph})`).run(...ids).changes as number);
}

export function getReadyAudioVideos(source: string): Video[] {
  const rows = db.prepare(`
    SELECT * FROM videos v
    WHERE v.source = ? AND v.audio_status = 'ready'
      AND NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 2)
    ORDER BY v.audio_added_at DESC
  `).all(source) as Omit<Video, 'labels'>[];
  return attachLabels(rows);
}

export function savePublishedAt(id: number, publishedAt: string): void {
  db.prepare(`UPDATE videos SET published_at = ? WHERE id = ? AND published_at IS NULL`)
    .run(publishedAt, id);
}

// ── Sources ─────────────────────────────────────────────────────────────────

export function getSources(): Source[] {
  return db.prepare('SELECT * FROM sources ORDER BY id').all() as Source[];
}

export function updateSourceSpeed(id: number, speed: number): boolean {
  return (db.prepare('UPDATE sources SET default_speed = ? WHERE id = ?').run(speed, id).changes as number) > 0;
}

export function updateSourceVoice(id: number, voice: string): void {
  db.prepare('UPDATE sources SET default_voice = ? WHERE id = ?').run(voice, id);
}

/** Voice for a new item when the caller names none. Null for a source with no TTS or no row. */
export function getSourceVoice(sourceKey: string): string | null {
  const row = db.prepare('SELECT default_voice FROM sources WHERE source_key = ?').get(sourceKey) as
    { default_voice: string | null } | undefined;
  return row?.default_voice ?? null;
}

// ── Audio status ─────────────────────────────────────────────────────────────

export function markAudioReady(id: number): void {
  db.prepare(
    `UPDATE videos SET
      audio_status    = 'ready',
      audio_added_at  = COALESCE(audio_added_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      audio_expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '+30 days'))
     WHERE id = ? AND audio_status IN ('none','generating','pending','failed','deleted')
       AND NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = videos.id AND label_id = 2)`
  ).run(id);
}

export function markAudioDeleted(id: number): void {
  db.prepare(`UPDATE videos SET audio_status = 'deleted' WHERE id = ?`).run(id);
}

export function setAudioPending(id: number): void {
  db.prepare(`UPDATE videos SET audio_status = 'pending', audio_error = NULL WHERE id = ?`).run(id);
}

export function setAudioGenerating(id: number): void {
  db.prepare(`UPDATE videos SET audio_status = 'generating' WHERE id = ?`).run(id);
}

export function setAudioFailed(id: number, error: string): void {
  db.prepare(
    `UPDATE videos SET audio_status = 'failed', audio_error = ?, audio_retry_count = audio_retry_count + 1 WHERE id = ?`
  ).run(error, id);
}

export function getAudioStatus(id: number): { audio_status: string; audio_error: string | null } | null {
  return db.prepare('SELECT audio_status, audio_error FROM videos WHERE id = ?').get(id) as
    { audio_status: string; audio_error: string | null } | null;
}

export function setAudioVoice(id: number, voice: string): void {
  db.prepare(`UPDATE videos SET audio_voice = ? WHERE id = ?`).run(voice, id);
}

export function markAudioFetched(id: number): void {
  db.prepare(
    `UPDATE videos SET audio_fetched_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ? AND audio_fetched_at IS NULL`
  ).run(id);
}

export function setAudioDuration(id: number, seconds: number): void {
  db.prepare(`UPDATE videos SET audio_duration_seconds = ? WHERE id = ?`).run(seconds, id);
}

export function getReadyIdsMissingDuration(): number[] {
  return (db.prepare(
    `SELECT id FROM videos WHERE audio_status = 'ready' AND audio_duration_seconds IS NULL`
  ).all() as { id: number }[]).map(r => r.id);
}

export function getReadyArticleIdsMissingVoice(): number[] {
  return (db.prepare(
    `SELECT id FROM videos WHERE audio_status = 'ready' AND content_type = 'article' AND audio_voice IS NULL`
  ).all() as { id: number }[]).map(r => r.id);
}

export function getReadyYouTubeVideos(): { id: number; url: string }[] {
  return db.prepare(
    `SELECT id, url FROM videos WHERE audio_status = 'ready' AND content_type = 'video' AND source = 'youtube'`
  ).all() as { id: number; url: string }[];
}

export function getReadyMissingPublishedAt(): { id: number; url: string; content_type: string }[] {
  return db.prepare(
    `SELECT id, url, content_type FROM videos WHERE audio_status = 'ready' AND published_at IS NULL`
  ).all() as { id: number; url: string; content_type: string }[];
}

export function getPendingAudioIds(): number[] {
  return (db.prepare(
    `SELECT id FROM videos WHERE audio_status = 'pending' ORDER BY added_at ASC`
  ).all() as { id: number }[]).map(r => r.id);
}

// ── Friends' AI Update feed ──────────────────────────────────────────────────

export interface FeedShare {
  id: number;
  name: string;
  token: string;
  created_at: string;
  last_feed_at: string | null;
}

export interface SharedEpisode {
  video_id: number;
  title: string;
  channel_name: string;
  url: string;
  summary: string | null;
  published_at: string | null;
  duration_seconds: number | null;
  size_bytes: number;
  shared_at: string;
}

export function getFeedShares(): FeedShare[] {
  return db.prepare('SELECT * FROM feed_shares ORDER BY id').all() as unknown as FeedShare[];
}

export function createFeedShare(name: string): FeedShare {
  const info = db.prepare('INSERT INTO feed_shares (name, token) VALUES (?, ?)')
    .run(name, randomBytes(24).toString('hex'));
  return db.prepare('SELECT * FROM feed_shares WHERE id = ?').get(info.lastInsertRowid) as unknown as FeedShare;
}

export function revokeFeedShare(id: number): boolean {
  return (db.prepare('DELETE FROM feed_shares WHERE id = ?').run(id).changes as number) > 0;
}

export function getFeedShareByToken(token: string): FeedShare | null {
  return (db.prepare('SELECT * FROM feed_shares WHERE token = ?').get(token) as
    unknown as FeedShare | undefined) ?? null;
}

export function stampFeedShare(id: number): void {
  db.prepare(`UPDATE feed_shares SET last_feed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`).run(id);
}

const SHARE_CUTOFF = `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-' || ? || ' days')`;

export function getSharedEpisodes(days: number): SharedEpisode[] {
  return db.prepare(
    `SELECT * FROM shared_episodes WHERE shared_at > ${SHARE_CUTOFF} ORDER BY shared_at DESC, video_id DESC`
  ).all(days) as unknown as SharedEpisode[];
}

/** With `days`, an expired copy that the sweep has not removed yet does not count. */
export function isEpisodeShared(videoId: number, days?: number): boolean {
  return days === undefined
    ? !!db.prepare('SELECT 1 AS n FROM shared_episodes WHERE video_id = ?').get(videoId)
    : !!db.prepare(`SELECT 1 AS n FROM shared_episodes WHERE video_id = ? AND shared_at > ${SHARE_CUTOFF}`).get(videoId, days);
}

export function insertSharedEpisode(v: Video, sizeBytes: number, sharedAt: string): void {
  db.prepare(`
    INSERT OR IGNORE INTO shared_episodes
      (video_id, title, channel_name, url, summary, published_at, duration_seconds, size_bytes, shared_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(v.id, v.title, v.channel_name, v.url, v.summary, v.published_at, v.audio_duration_seconds, sizeBytes, sharedAt);
}

export function deleteSharedEpisode(videoId: number): void {
  db.prepare('DELETE FROM shared_episodes WHERE video_id = ?').run(videoId);
}

export function getExpiredSharedIds(days: number): number[] {
  return (db.prepare(`SELECT video_id FROM shared_episodes WHERE shared_at <= ${SHARE_CUTOFF}`).all(days) as
    { video_id: number }[]).map(r => r.video_id);
}

/** Ready, not in Trash, first ready within the window, and not copied yet. */
export function getShareableVideoIds(source: string, days: number): number[] {
  return (db.prepare(`
    SELECT id FROM videos v
    WHERE v.source = ? AND v.audio_status = 'ready' AND v.audio_added_at > ${SHARE_CUTOFF}
      AND NOT EXISTS (SELECT 1 FROM video_labels WHERE video_id = v.id AND label_id = 2)
      AND NOT EXISTS (SELECT 1 FROM shared_episodes WHERE video_id = v.id)
    ORDER BY v.id
  `).all(source, days) as { id: number }[]).map(r => r.id);
}

// ── Settings ─────────────────────────────────────────────────────────────────

export function getSettings(): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

export function setSetting(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
}

// ── Playlists ─────────────────────────────────────────────────────────────────

export function getPlaylists(): Playlist[] {
  return db.prepare('SELECT * FROM playlists ORDER BY created_at ASC').all() as Playlist[];
}

export function createPlaylist(name: string, filterJson: string): Playlist | null {
  try {
    const info = db.prepare('INSERT INTO playlists (name, filter_json) VALUES (?, ?)').run(name.trim(), filterJson);
    return db.prepare('SELECT * FROM playlists WHERE id = ?').get(info.lastInsertRowid) as Playlist;
  } catch { return null; }
}

export function updatePlaylist(id: number, name: string, filterJson: string): boolean {
  return (db.prepare('UPDATE playlists SET name = ?, filter_json = ? WHERE id = ?').run(name.trim(), filterJson, id).changes as number) > 0;
}

export function deletePlaylist(id: number): boolean {
  return (db.prepare('DELETE FROM playlists WHERE id = ?').run(id).changes as number) > 0;
}
