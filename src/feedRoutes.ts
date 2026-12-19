// Everything under /feed. This is the only path condor's Funnel exposes, so this
// file is the whole public surface of the server. Keep it read-only.
// A bad token is 404, not 403, so a scanner cannot tell that the route exists.

import path from 'path';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { getFeedShareByToken, getSharedEpisodes, getSources, isEpisodeShared, stampFeedShare } from './db';
import { buildFeedXml, buildSharedFeedXml } from './feed';
import { SHARE_DAYS, sharedAudioPath, sharePageUrl } from './share';
import { buildSharePage } from './sharePage';

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

export const feedRouter = Router();

// Artwork and the share page's script are not sensitive, so they are unguarded.
feedRouter.use('/icons', express.static(path.join(PUBLIC_DIR, 'feed-icons'), { maxAge: '7d' }));
feedRouter.use('/assets', express.static(path.join(PUBLIC_DIR, 'feed-page'), { maxAge: '1h' }));

// ── Friends (AI Update only) ────────────────────────────────────────────────

feedRouter.use('/s', (_req: Request, res: Response, next: NextFunction) => {
  res.set({
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-cache',
  });
  next();
});

feedRouter.get('/s/:token', (req: Request, res: Response) => {
  const share = getFeedShareByToken(req.params.token);
  if (!share) { res.sendStatus(404); return; }
  res.set('Content-Security-Policy',
    "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type('html').send(buildSharePage(`${sharePageUrl(share.token)}/ai-update.xml`));
});

feedRouter.get('/s/:token/ai-update.xml', (req: Request, res: Response) => {
  const share = getFeedShareByToken(req.params.token);
  if (!share) { res.sendStatus(404); return; }
  // Only the feed counts as a check. Message previews fetch the page.
  stampFeedShare(share.id);
  res.set('Content-Type', 'application/rss+xml; charset=utf-8');
  res.send(buildSharedFeedXml(getSharedEpisodes(SHARE_DAYS), sharePageUrl(share.token)));
});

feedRouter.get('/s/:token/audio/:id(\\d+).m4a', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!getFeedShareByToken(req.params.token) || !isEpisodeShared(id, SHARE_DAYS)) { res.sendStatus(404); return; }
  res.sendFile(sharedAudioPath(id), { cacheControl: false, headers: { 'Content-Type': 'audio/x-m4a' } }, err => {
    if (err && !res.headersSent) res.sendStatus(404);
  });
});

// ── The owner's feeds ───────────────────────────────────────────────────────
// One feed per sources row. A new source needs a row and a matching
// public/feed-icons/<source_key>.png, and no route change.

feedRouter.get('/:token/:sourceKey.xml', (req: Request, res: Response) => {
  if (req.params.token !== process.env.FEED_TOKEN) { res.sendStatus(404); return; }
  const source = getSources().find(s => s.source_key === req.params.sourceKey);
  if (!source) { res.sendStatus(404); return; }
  res.set('Content-Type', 'application/rss+xml; charset=utf-8');
  res.send(buildFeedXml(source.source_key, source.display_name, `${source.source_key}.png`));
});
