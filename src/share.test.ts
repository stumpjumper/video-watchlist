import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import express from 'express';
import { audioPath } from './audio';
import * as db from './db';
import { createEpisode } from './episode';
import { feedRouter } from './feedRoutes';
import { shareApiRouter, shareEpisode, sharedAudioPath, sweepSharedEpisodes } from './share';

// testEnv.mjs has already pointed the database and media folders at a temp dir.
const raw = new DatabaseSync(process.env.WATCHLIST_DB!);
const OWNER = 'owner-token';
const AUDIO = '0123456789';
let server: http.Server;
let port = 0;
let n = 0;

/** Raw request: fetch() would tidy up ".." in the path before sending it. */
function get(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http.get({ port, path: url, headers }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    }).on('error', reject);
  });
}

async function readyEpisode(channel = 'Ada Lovelace', daysAgo = 0): Promise<number> {
  const { video } = await createEpisode({
    text: 'Script.', title: `Note ${++n}`, channel_name: channel, published_at: '2026-12-18',
    url: `https://example.com/${n}`, summary: '<p>Short ]]> note</p>',
  });
  mkdirSync(path.dirname(audioPath(video.id)), { recursive: true });
  writeFileSync(audioPath(video.id), AUDIO);
  db.setAudioDuration(video.id, 65);
  db.markAudioReady(video.id);
  if (daysAgo) raw.prepare(`UPDATE videos SET audio_added_at = strftime('%Y-%m-%dT%H:%M:%SZ','now',?) WHERE id = ?`).run(`-${daysAgo} days`, video.id);
  return video.id;
}

before(async () => {
  process.env.FEED_TOKEN = OWNER;
  const app = express();
  app.use(express.json());
  app.use('/feed', feedRouter);
  app.use('/api/shares', shareApiRouter);
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  port = (server.address() as AddressInfo).port;
});

after(() => { server.close(); raw.close(); });

describe('friend token', () => {
  it('opens the page, the AI Update feed, and shared audio with ranges', async () => {
    const id = await readyEpisode();
    await shareEpisode(id);
    const { token } = db.createFeedShare('Dana');
    assert.match(token, /^[0-9a-f]{48}$/);

    const page = await get(`/feed/s/${token}`);
    assert.equal(page.status, 200);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.equal(page.headers['x-robots-tag'], 'noindex');
    assert.ok(page.body.includes('overcast://x-callback-url/add?url=https%3A%2F%2F'));
    assert.ok(!page.body.includes('Dana'), 'a message preview must not show the name');
    assert.equal(db.getFeedShareByToken(token)!.last_feed_at, null, 'a preview is not a check');

    const feed = await get(`/feed/s/${token}/ai-update.xml`);
    assert.equal(feed.status, 200);
    assert.match(feed.body, /<itunes:block>Yes<\/itunes:block>/);
    assert.ok(feed.body.includes(`/feed/s/${token}/audio/${id}.m4a" length="${AUDIO.length}"`));
    assert.ok(feed.body.includes('<itunes:duration>1:05</itunes:duration>'));
    assert.ok(!feed.body.includes(OWNER));
    assert.ok(!feed.body.includes(':4443'), 'no tailnet-only address');
    assert.equal(feed.body.split('<![CDATA[').length, feed.body.split(']]>').length);
    assert.ok(db.getFeedShareByToken(token)!.last_feed_at);

    const part = await get(`/feed/s/${token}/audio/${id}.m4a`, { Range: 'bytes=2-4' });
    assert.equal(part.status, 206);
    assert.equal(part.body, '234');
    assert.equal(part.headers['content-type'], 'audio/x-m4a');
    assert.equal(db.getVideoById(id)!.audio_fetched_at, null, 'a friend must not set the owner badge');
  });

  it('does not open the owner feeds, other audio, or the API', async () => {
    const unshared = await readyEpisode();
    const { token } = db.createFeedShare('Eli');
    for (const url of [
      `/feed/${token}/youtube.xml`, `/feed/${token}/ai_update.xml`,
      `/feed/s/${token}/audio/${unshared}.m4a`, `/feed/s/${token}/audio/..%2f..%2fwatchlist.db`,
      `/feed/s/${OWNER}/ai-update.xml`, '/feed/s/nope', '/feed/s/nope/ai-update.xml', '/feed/s/nope/audio/1.m4a',
      '/feed/../api/shares', '/feed/%2e%2e/api/shares', '/feed/icons/..%2f..%2fapp.js', '/feed/api/shares',
    ]) assert.equal((await get(url)).status, 404, url);
  });

  it('leaves the owner feed working', async () => {
    assert.equal((await get(`/feed/${OWNER}/youtube.xml`)).status, 200);
  });

  it('is revoked alone', async () => {
    const id = await readyEpisode();
    await shareEpisode(id);
    const a = db.createFeedShare('A'), b = db.createFeedShare('B');
    const res = await fetch(`http://localhost:${port}/api/shares/${a.id}`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    for (const tail of ['', '/ai-update.xml', `/audio/${id}.m4a`]) {
      assert.equal((await get(`/feed/s/${a.token}${tail}`)).status, 404);
      assert.equal((await get(`/feed/s/${b.token}${tail}`)).status, 200);
    }
    const listed = await (await fetch(`http://localhost:${port}/api/shares`)).json() as { id: number }[];
    assert.ok(!listed.some(s => s.id === a.id) && listed.some(s => s.id === b.id));
  });

  it('leaves no name behind when removed', () => {
    const { id } = db.createFeedShare('Zebedee Quux');
    const onDisk = () => readFileSync(process.env.WATCHLIST_DB!).includes('Zebedee Quux');
    assert.ok(onDisk());
    db.revokeFeedShare(id);
    assert.ok(!onDisk());
  });

  it('needs a name', async () => {
    const res = await fetch(`http://localhost:${port}/api/shares`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"  "}',
    });
    assert.equal(res.status, 400);
  });
});

describe('shared episodes', () => {
  const inFeed = (id: number) => db.getSharedEpisodes(30).some(e => e.video_id === id);

  it('outlive the original, then go after 30 days', async () => {
    const id = await readyEpisode();
    await shareEpisode(id);
    db.trashVideo(id);
    rmSync(audioPath(id));
    db.hardDelete(id);
    await sweepSharedEpisodes();
    assert.ok(inFeed(id) && existsSync(sharedAudioPath(id)));

    raw.prepare(`UPDATE shared_episodes SET shared_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-31 days') WHERE video_id = ?`).run(id);
    const { token } = db.createFeedShare('Late');
    assert.equal((await get(`/feed/s/${token}/audio/${id}.m4a`)).status, 404, 'expired before the sweep runs');
    await sweepSharedEpisodes();
    assert.ok(!inFeed(id) && !existsSync(sharedAudioPath(id)));
  });

  it('are backfilled once, and not again after they expire', async () => {
    const recent = await readyEpisode('Ada Lovelace', 10);
    const old = await readyEpisode('Ada Lovelace', 31);
    await sweepSharedEpisodes();
    assert.ok(inFeed(recent) && !inFeed(old));
    raw.prepare(`UPDATE shared_episodes SET shared_at = '2026-01-01T00:00:00Z' WHERE video_id = ?`).run(recent);
    raw.prepare(`UPDATE videos SET audio_added_at = '2026-01-01T00:00:00Z' WHERE id = ?`).run(recent);
    await sweepSharedEpisodes();
    await sweepSharedEpisodes();
    assert.ok(!inFeed(recent) && !existsSync(sharedAudioPath(recent)));
    assert.ok(existsSync(audioPath(recent)), 'the original is not touched');
  });

  it('never include Spudtronomy', async () => {
    const id = await readyEpisode('Spudtronomy');
    assert.equal(await shareEpisode(id), false);
    await sweepSharedEpisodes();
    assert.ok(!inFeed(id) && !existsSync(sharedAudioPath(id)));
  });
});
