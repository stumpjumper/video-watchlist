import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(path.join(tmpdir(), 'vw-spud-'));
const dbFile = path.join(dir, 'watchlist.db');
process.env.WATCHLIST_DB = dbFile;
process.env.WATCHLIST_TEXT_DIR = path.join(dir, 'text');

let episode: typeof import('./episode.ts');
let audio: typeof import('./audio.ts');
let db: typeof import('./db.ts');

before(async () => {
  // Build a database in a child process, then wind it back to V11 so that the
  // import below runs the V12 migration over rows that predate it.
  execFileSync(process.execPath, ['--import', 'tsx', path.join(__dirname, 'db.ts')], { env: process.env });
  const raw = new DatabaseSync(dbFile);
  raw.exec(`DELETE FROM sources WHERE source_key = 'spudtronomy'`);
  raw.exec('DROP TABLE feed_shares; DROP TABLE shared_episodes');
  const insert = raw.prepare(
    `INSERT INTO videos (id, url, title, channel_name, source, content_type, external_id) VALUES (?, ?, 't', ?, ?, 'article', ?)`,
  );
  insert.run(1, 'https://example.com/1', 'Spudtronomy', 'ai_update', 'https://example.com/1');
  insert.run(2, 'https://example.com/2', ' spudtronomy ', 'ai_update', 'https://example.com/2');
  insert.run(3, 'https://example.com/3', 'Future Tools', 'ai_update', 'https://example.com/3');
  insert.run(4, 'https://example.com/4', 'Spudtronomy', 'web', 'https://example.com/4');
  raw.exec('PRAGMA user_version = 11');
  raw.close();

  db = await import('./db.ts');
  audio = await import('./audio.ts');
  episode = await import('./episode.ts');
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe('V12 migration', () => {
  it('moves only AI Update rows from Spudtronomy', () => {
    assert.deepEqual([1, 2, 3, 4].map(id => db.getVideoById(id)!.source),
      ['spudtronomy', 'spudtronomy', 'ai_update', 'web']);
  });

  it('adds the source row that the feed route looks up', () => {
    const row = db.getSources().find(s => s.source_key === 'spudtronomy');
    assert.equal(row?.display_name, 'Spudtronomy');
    assert.equal(row?.default_speed, 1);
  });
});

describe('episode routing', () => {
  const base = { text: 'Potato orbit.', title: 'Spuds', published_at: '2026-12-18' };

  it('files Spudtronomy on its own source, in any case, and keeps the script', async () => {
    const { video } = await episode.createEpisode({ ...base, channel_name: ' SPUDTRONOMY ', url: 'https://example.com/new' });
    assert.equal(video.source, 'spudtronomy');
    assert.equal(readFileSync(audio.textPath(video.id), 'utf8'), 'Potato orbit.');
  });

  it('returns a migrated row instead of adding a second one', async () => {
    const again = await episode.createEpisode({ ...base, channel_name: 'Spudtronomy', url: 'https://example.com/1' });
    assert.equal(again.created, false);
    assert.equal(again.video.id, 1);
  });

  it('keeps other creators on AI Update', async () => {
    const { video } = await episode.createEpisode({ ...base, channel_name: 'Spudtronomy Weekly', url: 'https://example.com/other' });
    assert.equal(video.source, 'ai_update');
  });

  it('speaks the script for both sources and extracts pages for the rest', () => {
    assert.equal(episode.isScriptSource('spudtronomy'), true);
    assert.equal(episode.isScriptSource('ai_update'), true);
    assert.equal(episode.isScriptSource('web'), false);
  });
});
