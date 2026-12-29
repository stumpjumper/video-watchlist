# Video Watchlist

Personal video/article watchlist server. Adopted from Claude on 2026-08-15 (former path: `/Users/nano/projects/video_watchlist`). This file is canonical; `CLAUDE.md` only imports it. Old notes, partly outdated, are in `docs/history.md`. iOS quirks are in `README.md`.

**Runtime is aal on turbo** (cut over 2026-08-16 from `/Users/nano/projects/video_watchlist`). NanoClaw and Docker stay on nano — do not touch them.

## Stack

- Node + TypeScript via `tsx` (no build step): `npm start` / `npm run dev` / `npm test` (`node --import tsx --import ./src/testEnv.mjs --test src/ingest/*.test.ts src/feed.test.ts src/lifecycle.test.ts src/audio.test.ts src/calendarDate.test.ts src/dedupe.test.ts src/episode.test.ts src/spudtronomy.test.ts src/share.test.ts src/version.test.ts src/access.test.ts`)
- Express, SQLite (`watchlist.db`, schema `PRAGMA user_version` = 15), plain HTML/CSS/JS SPA
- Live branch: **`main`**.

## URLs / ports

- HTTP: http://localhost:4000
- HTTPS (iPhone / Overcast audio): https://turbo.taild6cb04.ts.net:4443
- Keep these ports. Do not put Tailscale Funnel/serve on turbo (Funnel for `/feed` stays on condor).

## Runtime data (gitignored — copy, do not regenerate)

`.env`, `certs/`, `watchlist.db`, `audio/` (Overcast enclosure `.m4a` files), `audio_shared/` (friends' copies), `text/`, `logs/`, `node_modules/`.

Overcast subscriptions use `FEED_TOKEN` + `PUBLIC_AUDIO_BASE_URL` + `PUBLIC_FEED_BASE_URL` in `.env`. Do not rotate the token or change those URLs.

## Autostart

launchd as aal: `gui/502/com.video-watchlist`. Restart: `launchctl kickstart -k gui/502/com.video-watchlist`. Dev: stop launchd first, then `npm run dev`.

Server Node (2026-12-27): `/usr/local/lib/node-servers/current/bin` (standalone Node 24 LTS, not Homebrew), first in `PATH` in the launchd job and in the cert and yt-dlp scripts. Owned by `~/projects/claude_mac_care` (`topics/node-servers.md`).

Cert renew: `scripts/renew_tailscale_https_cert` (aal cert/project paths), invoked via `~/bin/renew_tailscale_https_cert`. Agent `com.tailscale-cert-renew`, Sunday 4am. LaunchAgent PATH must include `/Users/aal/.local/bin`. Inbox (`com.aal.inbox`) symlinks these cert files; the renew script kickstarts it too (non-fatal if that job is missing).

yt-dlp: Homebrew `/opt/homebrew/bin/yt-dlp`. Daily upgrade `com.ytdlp-upgrade` at 5:00 (`scripts/upgrade_ytdlp`). Plist lives at `scripts/com.ytdlp-upgrade.plist` — copy to `~/Library/LaunchAgents/`. Emails on version change or brew failure, not when already current. Hardcoded path in `src/audio.ts`; no server restart after upgrade.

Cert / yt-dlp email uses **nano’s existing OneCLI** (`/Users/nano/.local/bin/onecli`, agent `videowatchlist`, gateway on localhost:10254). Do not install a second OneCLI. aal only has `~/.onecli/config.json` pointing at that API. If nano’s OneCLI/Docker/gateway stops, notify stops.

Web extract uses `/Users/aal/.local/bin/trafilatura` (pipx; `TRAFILATURA` override). `scripts/extract_article.py` is leftover, not the live path.

## Layout

| Path | Role |
|---|---|
| `src/server.ts` | Express routes |
| `src/db.ts` | SQLite + migrations |
| `src/lifecycle.ts` | Inbox/Trash clocks (`lifecycle.test.ts`) |
| `src/audio.ts` | TTS / yt-dlp audio |
| `src/feed.ts` | Overcast RSS |
| `src/feedRoutes.ts` | Everything under `/feed`: the whole public surface |
| `src/share.ts`, `src/sharePage.ts` | Friends' AI Update feed: snapshots, `/api/shares`, share page |
| `src/ingest/` | URL classify / preview / extract (YouTube, X, web) |
| `public/app.js` | SPA router + views |
| `public/player.js` | AudioEngine |
| `public/update.js` | Registers the service worker; reloads into a new version when idle |
| `public/sw.js` | Service worker — bump `CACHE` on static changes |
| `skill.md` | NanoClaw HTTP API (agents consume over the network) |
| `README.md` | Human product/ops doc — update with each feature |

## Ingest

`src/ingest/` is the URL pipeline: classify → preview → extract → quality gate. Adapters: YouTube (oEmbed + yt-dlp), **X** (Relay `ArticleEntity` / `note_tweet` / attached native video), Ars/web (JSON-LD + Mozilla Readability + trafilatura on one fetch; Ars still prefers the `post-content` container). Failures are `IngestError` with a human sentence + `retryable`; permanent codes (`not_article`, `http_404`, `login_wall`, `unsupported`, `paywall`, `too_short`, `parse_failed`) must not be retried.

X status URLs are not “web articles.” Attached native video (`kind=native_video`, `content_type=video`, yt-dlp) and Articles / long Premium posts are in; regular short posts are refused (`not_article`). A reply that only *displays* someone else’s video is still `not_article` — detection is scoped to the opened status’s Relay id, not any `VideoInfo` on the page. `/status/{id}/video/N` is the same post as `/status/{id}` (`normalizeUrl` strips the suffix). Audio lands in the existing **x** Overcast feed (`/feed/<token>/x.xml`). Relay `firstJsStringField` keys must be whole identifiers (`__typename:"__Root"` contains `name:"__Root"`). Prefer `authorName`. `fetchPage` retries HTTP 5xx. Do not buy the X API or add Playwright.

JS-only shells (no article in the HTML) fail `parse_failed` — do not reach for Playwright. Do not add X threads unless asked.

`POST /api/videos` is idempotent on `(source, external_id)`: YouTube video id, X status id, or canonical page URL. A duplicate returns **200** with the existing row (Trash included — do not resurrect) and does not queue audio. **201** means newly inserted. `skill.md` is the agent contract: 200 is `(already on watchlist)`, not a failure.

`produceAudio` dispatches on `isScriptSource(source)` — `ai_update` and `spudtronomy` (cached script, no page fetch; Mac `say` without the closer, or xAI via `XAI_API_KEY_WATCHLIST`), else `content_type === 'video'` (yt-dlp) vs article (TTS). Article TTS (`renderArticleAudio`) appends 2s silence + Daniel “Article audio complete.” + 2s silence; not stored in the text cache; existing m4a until regen. An article added with an xAI `voice` (Add screen or `POST /api/videos`) keeps it in `source_metadata` and gets the same closer; `voice` omitted (articles and episodes) means `sources.default_voice`, resolved when the item is added; NULL there means the source has no TTS. Native video is unchanged. X native video is stamped `content_type=video` at add time; do not re-`extractDocument` just to read `nativeAudio`. Transcript sweep is youtube-only. The mini-player does not play `beep.wav` on `ended`. `POST /api/episodes` is loopback-only; it files channel name `Spudtronomy` under `spudtronomy` and everything else under `ai_update` (`episodeSourceFor`). `speak_title` / `speak_date` (episodes only, default on) drop that part of the spoken intro; only an "off" is written to `source_metadata`. Episode scripts go through `pauseTagsFor`: each engine speaks the other's pause tags aloud (xAI said "SLNC 800"), so `[[slnc N]]` ↔ `[pause]` / `[long-pause]` is translated per engine. `ara` honours `[pause]` (~0.8 s) and `[long-pause]` (~1.8 s), measured. Re-rendering an existing episode: delete `audio/<id>.m4a` and, for a shared one, its `shared_episodes` row + `audio_shared/<id>.m4a` (otherwise friends keep the old copy), then `POST /api/videos/:id/audio`. `audio_added_at` is kept. Overcast will not re-download a changed file on its own.

Lifecycle replaces the old 30-day generation TTL. Inbox auto-trash / audio-on-trash delay / Trash hard-delete are settings (`0` = that rule off, never “immediate”). Audio strips after the Trash delay; text is kept until the row is permanently deleted. Filed items are a library. Details in `README.md`.

## Friend sharing

Condor's Funnel exposes `/feed` and nothing else, so `src/feedRoutes.ts` is the whole public surface. Keep it read-only, and never put management routes there (`/api/shares` is tailnet only). Each friend has a token in `feed_shares`. It opens only `/feed/s/<token>` (page, `ai-update.xml`, `audio/<id>.m4a`). Never hand out `FEED_TOKEN`; it opens every feed. Do not log tokens or friends' names, and do not put the name on the page or in the feed. Remove deletes the row.

Friends get snapshots (`shared_episodes` + `audio_shared/`), never `getReadyAudioVideos`: the lifecycle would take episodes away when the owner finishes them. `shared_at` is the original's `audio_added_at`, so the 30 days are fixed and an expired copy is not shared again. Enclosures use `PUBLIC_FEED_BASE_URL`, not `PUBLIC_AUDIO_BASE_URL`. Only `ai_update` is shared, and all of it: never let a pasted article be filed there (`DESIGN.md`, 2026-12-29).

## Conventions

- Before proposing or designing a feature, read `DESIGN.md`: past decisions, the reasons, and rejected ideas. Record new ones there, with the reason. Keep here only the rule an agent must follow.
- Client JS is `.js` files only — never embed TypeScript in HTML/template strings.
- A `YYYY-MM-DD` `published_at` is a calendar day. Format it with `src/calendarDate.ts` (`spokenPublishedDate` / `formatStoredDate`) or the same check in `public/app.js`. `new Date("YYYY-MM-DD")` is UTC midnight and lands on the previous evening in America/Denver. RSS `<pubDate>` goes through `itemPubDate` (`src/feed.ts`): noon UTC for a date-only value, never later than `added_at` / `shared_at`. The spoken intro includes the weekday. Timestamps that include a time stay in local time. Do not regenerate existing m4a just to fix an old spoken date.
- Bind `::`, not `0.0.0.0`. The app has no login: `refuseUntrusted` (`src/access.ts`) drops HTTPS connections that are not from this Mac or the tailnet. Keep it on any new listener. Refused addresses are logged once as `[access] refused`.
- iOS: no real navigation to `Content-Disposition` attachments (Blob download); do not intercept audio range requests in the SW.
- Do not commit secrets, `certs/`, or the DB.
- Test client changes in a browser, but the owner's iPhone is the real check. If a change seems missing there, ask which version Settings shows, and whether Tailscale is on: the app opens from cache without it.
- On static changes, bump `CACHE` in `public/sw.js` and `APP_VERSION` in `public/app.js` to the same number. `npm test` fails if they differ. Settings shows the running version.
- `npm test` never opens the live `watchlist.db`: `src/testEnv.mjs` gives each test process its own temp database and media folders. Running a test file without that import does open it and runs migrations. A fresh database has no legacy `played_at` column; that copy is guarded.
- **When a feature is complete, update `README.md` in the same change** (ingest, audio, feed, UI, routes, schema, env vars). `README.md` is the human product/ops doc; this file is agent rules. Do not leave README as a historical snapshot. Do not revive `README_local.md` — machine facts that must be shared live here or in README.

## Leftovers (not urgent)

Nano tree `/Users/nano/projects/video_watchlist` is a rollback copy (`RETIRED.md`, 2026-09-12). Ask before deleting it. Do not re-enable nano's `com.video-watchlist` or `com.tailscale-cert-renew`. Optional: NanoClaw cert dead-man’s-switch. Sources: `youtube`, `ars_technica`, `x`, `web`, `ai_update`, `spudtronomy` (one Overcast feed each).
