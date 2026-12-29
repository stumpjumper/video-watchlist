# video_watchlist

Personal video and article watchlist. The web app is a continuous-playback player (Overcast-style) for iPhone listening; Overcast itself also subscribes to per-source RSS feeds of the same audio.

**Stack:** Node + TypeScript via `tsx` (no build step), Express, SQLite (`node:sqlite`), plain HTML/CSS/JS SPA.

**Keep this file current.** When a feature lands — ingest, audio, feed, UI, routes, schema, env vars — update `README.md` in the same change. `AGENTS.md` is agent/ops rules; this file is the human product and ops doc. Do not leave it as a historical snapshot.

---

## Running

Managed by launchd as `aal`: `gui/502/com.video-watchlist`. Do **not** start a second server.

```bash
# Restart after code changes
launchctl kickstart -k gui/502/com.video-watchlist

# Logs
tail -f logs/server.log

# Tests
npm test   # src/ingest/*.test.ts + src/feed.test.ts + src/lifecycle.test.ts + src/audio.test.ts

# Dev (hot reload, same port — stop launchd first)
npm run dev
```

| Client | URL |
|--------|-----|
| Mac | http://localhost:4000 |
| iPhone / Overcast audio | https://turbo.taild6cb04.ts.net:4443 |
| Overcast feed XML / artwork | https://condor.taild6cb04.ts.net/feed/… |

HTTPS is on **4443** so the process does not need root for 443. Certs in `certs/` (gitignored) are Tailscale Let’s Encrypt for `turbo.taild6cb04.ts.net` (90-day lifetime). Renew: `~/bin/renew_tailscale_https_cert` (`scripts/renew_tailscale_https_cert`), weekly via `com.tailscale-cert-renew` (Sunday 4am).

**yt-dlp** is a Homebrew formula (`/opt/homebrew/bin/yt-dlp`). YouTube (and X native video) audio is a media-URL download; a stale extractor 403s even when the video still exists. Daily upgrade: `com.ytdlp-upgrade` at **5:00** (`scripts/upgrade_ytdlp`, plist `scripts/com.ytdlp-upgrade.plist` installed to `~/Library/LaunchAgents/`). Emails only when the version actually changes or `brew upgrade` fails — same OneCLI agent as cert renew. The server execs the binary per job, so an upgrade does not need a kickstart.

**Do not enable Tailscale Funnel or serve on turbo.** Funnel for `/feed` lives on **condor**. Putting Funnel on turbo publishes public DNS for turbo and breaks iPhone browsers that use iCloud Private Relay (they hit Funnel on 443; the app only answers on 4443).

---

## File map

| Path | Role |
|------|------|
| `src/server.ts` | Express routes, audio queue, lifecycle, feed route |
| `src/db.ts` | SQLite + migrations (`PRAGMA user_version` = **14**) |
| `src/lifecycle.ts` | Inbox/Trash clocks (queries + stamps); `lifecycle.test.ts` |
| `src/audio.ts` | Article TTS + yt-dlp native-audio download, transcripts, duration |
| `src/feed.ts` | Overcast RSS 2.0 + iTunes namespace |
| `src/ingest/` | Classify / preview / extract (YouTube, X, Ars/web) |
| `src/reader.ts` | Legacy server-rendered reader — still wired, not the primary path |
| `public/index.html` | SPA shell + mini-player CSS |
| `public/app.js` | Router + list / reader / settings / playlists |
| `public/player.js` | AudioEngine (`window.Player`) |
| `public/sw.js` | Service worker — bump `CACHE` on static changes, with `APP_VERSION` in `app.js` |
| `public/update.js` | Registers the service worker. Checks for a new version on open and on return to the app, and reloads into it before the first tap or in the background. Waits while audio plays. Once the page has been touched, it also waits while a dialog or Settings is open or a field has focus. Settings shows the running version, whether the server has a newer one, and an Update now button if so. |
| `public/feed-icons/` | 1400×1400 podcast artwork per source |
| `skill.md` | HTTP API notes for NanoClaw agents |
| `skill-ai-update.md` | Agent contract for the AI Update episode route |
| `scripts/renew_tailscale_https_cert` | Cert renew |
| `scripts/notify_cert_status.mjs` | Email cert renew success/failure via nano’s OneCLI |
| `scripts/upgrade_ytdlp` | Daily `brew upgrade yt-dlp` |
| `scripts/notify_ytdlp_status.mjs` | Email yt-dlp upgrade / failure via nano’s OneCLI |
| `scripts/com.ytdlp-upgrade.plist` | launchd job (copy to `~/Library/LaunchAgents/`) |

Gitignored runtime: `.env`, `certs/`, `watchlist.db`, `audio/`, `text/`, `logs/`, `node_modules/`.

---

## What gets ingested

Server-side classify in `src/ingest` overwrites the client’s source hint for known hosts.

| Source | URLs | Audio |
|--------|------|--------|
| `youtube` | YouTube / youtu.be | yt-dlp → m4a; optional captions → `text/<id>.txt` |
| `x` | `x.com` / `twitter.com` status URLs | **Attached native video** → yt-dlp m4a. **X Articles** and long Premium posts → TTS. Regular tweets, and replies that only *display* someone else’s video, are refused (`not_article`). `/status/{id}/video/N` is the same post as `/status/{id}`. Page fetch retries HTTP 5xx a couple of times (X does that). |
| `ars_technica` | arstechnica.com | TTS (prefers `post-content`, then JSON-LD / Readability / trafilatura) |
| `web` | everything else | TTS (one fetch: JSON-LD + Readability + trafilatura). JS-only shells fail `parse_failed` — no Playwright. |

`content_type` is `video` (YouTube, or X with attached video) or `article`. Native X video stays `source=x` and lands in the **x** Overcast feed, not YouTube’s.

Do not buy the X API, add Playwright, or stitch X threads unless asked.

---

## Database

**File:** `watchlist.db` (gitignored). Schema via `PRAGMA user_version` (currently **15**).

### `videos`

| Column | Notes |
|--------|--------|
| `url`, `title`, `channel_name`, `emoji` | |
| `added_at` | ISO 8601 UTC |
| `started_at` | Last time the in-app reader was opened |
| `finished_at` | First in-app `audio` ended (does not move on repeat) |
| `status` | `new` \| `started` \| `finished` |
| `source` | `youtube` \| `ars_technica` \| `x` \| `web` \| `ai_update` \| `spudtronomy` (or a custom slug) |
| `external_id` | Dedupe key with `source`. YouTube video id, X status id, or canonical page URL. Unique when set. |
| `content_type` | `video` \| `article` |
| `published_at` | Creation date. Filled during audio production (`yt-dlp` upload date, or extractor date). Feed `<pubDate>` is `published_at ?? added_at`, never later than `added_at`. A `YYYY-MM-DD` value is noon UTC, so Overcast shows that calendar day (midnight UTC showed a day early in Mountain time). |
| `summary` | AI HTML summary (YouTube, OpenRouter) |
| `audio_status` | `none` \| `pending` \| `generating` \| `ready` \| `failed` \| `deleted` |
| `audio_error` | Set on `failed` |
| `audio_added_at` / `audio_expires_at` | Ready stamp. `audio_expires_at` is leftover; media now dies on Trash, not on a generation TTL |
| `audio_retry_count` | Background queue |
| `audio_voice` | TTS voice used (articles only) |
| `audio_duration_seconds` | From macOS `afinfo` |
| `audio_fetched_at` | First time `/audio/<id>.m4a` was requested (almost always Overcast). Idempotent. UI 🦴 badge. |

Labels are many-to-many (`video_labels`). Every item has ≥1 label. Inbox = 1, Trash = 2 (reserved).

**`settings`:** `autoplay` (default true), `audio_on_add` (default true in V3 seed), `pre_cache_count`, plus lifecycle (below). `0` on a lifecycle key disables that rule.

**`playlists`:** named snapshots of the current filter (not a frozen ID list).

**`feed_shares`:** one row per friend: name, token, `last_feed_at`. Removing a friend deletes the row, and `secure_delete` overwrites it.

**`shared_episodes`:** snapshot of an AI Update episode for friends. No foreign key to `videos`, because it outlives the original.

**`sources`:** per-source `default_speed`, `default_voice` (`say` or an xAI voice; NULL = no TTS, as for YouTube) and `display_name` (podcast title). Seeded: youtube, ars_technica, web, x, ai_update, spudtronomy.

### Migrations

- **V1:** labels + Inbox/Trash
- **V2:** `published_at`
- **V3:** settings, playlists, sources, audio lifecycle columns
- **V4:** `audio_voice`, `audio_duration_seconds`
- **V5:** `audio_fetched_at`
- **V6:** `x` source row
- **V7:** `finished_at`; lifecycle settings (`lifecycle_trash_after_finished_hours=24`, `lifecycle_inbox_inactive_days=30`, `lifecycle_purge_trash_days=30`)
- **V8:** backfill `started_at = now` where null, so the inactivity clock does not treat the whole historic Inbox as already stale
- **V9:** `lifecycle_strip_audio_after_trash_seconds` (default 60)
- **V10:** backfill `external_id`. Unique index `videos_source_external_id` once no duplicate keys remain.
- **V11:** `ai_update` source row (podcast title “AI Update”)
- **V12:** `spudtronomy` source row; moves existing `ai_update` rows with channel name Spudtronomy to it
- **V13:** `feed_shares`, `shared_episodes`
- **V14:** delete removed friends' rows; drop `feed_shares.revoked_at`
- **V15:** `sources.default_voice`; drop the unused `tts_voice` setting

---

## SPA

`index.html` loads once. `app.js` swaps `#view`. Mini-player is always in the DOM. Hash routes: `#list`, `#reader/:id`, `#settings`, `#playlists`.

`window.navigate(hash)` is global so `player.js` can autoplay-advance. List filters/sort/scroll persist in `localStorage` (`watchlist-state`).

**Every content type taps through to `#reader/:id`** (YouTube is not a new-tab skip). Reader loads the item into the player.

### List (`#list`)

Filters: search (title/channel; × clears the field), source, labels (AND/OR), date range. Sort: added, posted, status, channel, title.

Cards: emoji + channel, title, status, published (✎) / added (↓), labels, 🦴 if Overcast fetched audio. `···` action sheet. 🗑 trash.

Audio spinner / fail icon shows for `content_type` article or video (generating / failed).

**Action sheet:** Open original · Play / Download audio (native video) · Summary (**YouTube only**) · File Info… · Labels.

### Reader (`#reader/:id`)

Loads `/api/videos/:id` and `/api/videos/:id/text` in parallel, then `Player.load()`.

- **Articles:** Generate Audio (TTS). Cached text shown as `<pre>` when present; Copy / Download are Blob-based (no navigation to `Content-Disposition`).
- **Native audio** (`content_type=video`): Download Audio (yt-dlp). YouTube transcripts sit behind Show Transcript when `text/<id>.txt` exists; otherwise “Audio ready.”

Green reader button is the generate/download entry point. Mini-player does not start generation.

Text downloads must stay client-side Blobs — a real navigation to an attachment response can strand an iOS PWA outside the SPA.

### Add screen

Articles show a **Voice** picker: the Mac voice or an xAI voice (`ara`, `eve`, `rex`, `sal`, `leo`; paid, sends the article text to xAI). It is hidden for videos, which play their own audio. It starts on the source's default from Settings. The client sends `voice` to `POST /api/videos` only when you change it; without one the server applies the source's default. An xAI choice is kept in `source_metadata`, so a retry uses the same voice. An unknown voice, or an xAI voice without `XAI_API_KEY_WATCHLIST`, is **400** and adds nothing. Adding a URL already on the list does not change its voice.

### Settings / playlists

Autoplay, audio-on-add, per-source default voice and speed (YouTube shows a disabled “No TTS”; a new default voice applies to items added after it), Inbox/Trash lifecycle (toggles + durations; off is a toggle, not `0` in the number box), audio dir size. Playlists re-run the saved filter live (`confirmTap` for destructive overwrite/delete).

---

## Mini-player and AudioEngine

Fixed frosted bar: scrub + `1:23 / 5:45`, ↺10s / ▶⏸ / ↻30s, speed badge (0.75×–2×), info (tap → reader). iOS does not draw the range thumb when `background` is an inline style — do not depend on it.

`window.Player` owns one `<audio>` element (never destroyed — iOS autoplay continuity). `Player.load(meta)`, `Player.setQueue(videos)`, `Player.triggerGenerate(id)`. Speed from `/api/sources`. MediaSession for lock screen / headphones.

**Autoplay** on `ended`: mark finished; if next in queue has `audio_status=ready`, start that m4a **synchronously** (iOS allows play inside an audio event) then navigate; otherwise just navigate. Article TTS already ends with a spoken closer, so the player does not play a transition beep. Pre-cache message covers the next few **articles** that are already ready (not native video files).

Position: `localStorage` `pos-<id>`, every 5s and on pause.

---

## Audio production

Two entry points, same `produceAudio(video)` in `server.ts`:

- Reader / Player: `POST /api/videos/:id/audio`
- Add: `queueAudioGen(id)` when `settings.audio_on_add=true`

Dispatch on **`content_type`**:

| `content_type` | Path |
|----------------|------|
| `article` | `extractDocument(url)` → `text/<id>.txt` → `say`, or the xAI voice chosen when it was added (body) → 2s silence → `say` closer in `SAY_CLOSER_VOICE` (“Article audio complete.”) → 2s silence → `afconvert` → `audio/<id>.m4a`. Records `audio_voice` (body). Closer is audio-only, not stored in the text cache. Existing m4a are unchanged until regenerated. |
| `ai_update` / `spudtronomy` episode | Text is the script from `POST /api/episodes` (the origin URL is not fetched). Mac `say` uses `SAY_VOICE` and skips the closer. An xAI voice (`XAI_API_KEY_WATCHLIST`) is one `POST https://api.x.ai/v1/tts` per 50k characters, then the same `afconvert` to `audio/<id>.m4a`. A failure stays `failed`. Pause tags are converted for the engine: `[[slnc N]]` becomes `[pause]`, or `[long-pause]` from 1600 ms, for xAI. `[pause]` / `[long-pause]` become `[[slnc 700]]` / `[[slnc 1600]]` for `say`. Each engine reads the other's tags aloud. |
| `video` | `yt-dlp -x --audio-format m4a` → `audio/<id>.m4a`. YouTube also tries captions (`saveYouTubeTranscript`); X video skips that. |

The spoken intro is the title, then the publication date with its weekday ("Wednesday, December 23, 2026"). A `YYYY-MM-DD` `published_at` is that calendar day. A value that includes a time is formatted in local time. The same rule is used for dates on the card, in the reader, and in the feed's Published line. Already generated audio is not re-recorded. An episode's sender can turn off the title or the date (`speak_title`, `speak_date`), for a script or title that already says it. The choice is kept in `source_metadata`, so a re-render keeps it. Articles always get both.

Duration via `/usr/bin/afinfo`. Status: `pending` → `generating` → `ready` (or `failed`). Queue is sequential, 5-minute retry, max 5 attempts, re-queued on startup.

Supported: any `article` or `video` (YouTube **and** X native video). Wrong/missing token on the feed route is **404**, not 403.

Lifecycle (startup + every hour) in `runAudioLifecycle()`:

| Rule | Default | Scope |
|------|---------|--------|
| Inbox, full listen in-app | 24 hours after first `finished_at` | Then Trash. Podcast RSS activity has no impact. Filing off Inbox cancels it. |
| Inbox, last activity | 30 days | Activity = adding, opening the reader, partial listen (`started_at` on play), or full listen (`finished_at`). **Not** RSS/Overcast fetch. |
| Audio files | after N seconds in Trash (default 60) | Manual 🗑 and auto-trash. Restore before then keeps the file. Toggle off = keep audio until the row is permanently deleted. Text is always kept on Trash. |
| Hard-delete Trash | 30 days after Trash `labeled_at` | Row + leftover audio **and** text. |

Settings `#settings` Inbox / Trash sections. `0` stored value = that rule is off (the toggle is unchecked; the number box still shows the last/default duration). Remaining on-disk m4a are marked `ready` after the job (crash recovery). Daily sweep still backfills missing YouTube transcripts only (`source=youtube`); aborts on caption 429.

First run after deploy strips **audio** from everything already in Trash and hard-deletes Trash older than 30 days. V8 stamps `started_at` on rows that never had one, so the Inbox backlog is not auto-trashed on day one.

---

## Podcast feed (Overcast)

`GET /feed/:token/:sourceKey.xml` — one feed per `sources` row (`youtube`, `ars_technica`, `web`, `x`, `ai_update`, `spudtronomy`). Token is `FEED_TOKEN`. Items are `audio_status=ready` and not Trash.

- Episode `<title>` is `channel · title` (Overcast playlists ignore `itunes:author`). DB title unchanged.
- `<itunes:author>` / subtitle = `channel_name`.
- `<description>` is CDATA HTML (keep summaries unescaped).
- `<enclosure>` uses **`PUBLIC_AUDIO_BASE_URL`** (turbo:4443) — the phone fetches audio on the tailnet.
- `<link>` and artwork use **`PUBLIC_FEED_BASE_URL`** (condor, no port) — Overcast’s crawler is not on the tailnet.

Artwork: `public/feed-icons/<source_key>.png`, served at `/feed/icons/`.

Condor: `tailscale funnel --set-path=/feed` → local proxy → turbo:4443. Bare `tailscale funnel --bg 443` (no `--set-path`) silently maps `/` as well — don’t do that.

Do not rotate `FEED_TOKEN` or change those public URLs without resubscribing Overcast.

---

## Caching

| Layer | Where | What | Lifetime |
|-------|--------|------|----------|
| Text | `text/<id>.txt` | Article extract or YouTube transcript | Until the row is permanently deleted (not on Trash) |
| Audio | `audio/<id>.m4a` | TTS or yt-dlp | Until Trash (filed library: until manual trash) |
| Browser | SW cache `v6-audio-v29` | Precached full m4a + static assets | Until `CACHE` bump |

SW **must not** intercept audio **range** requests (iOS streaming; caching 206 corrupts playback). API is network-only.

---

## API

Preview: `GET /api/preview?url=` — YouTube oEmbed, X Relay parse, or web title. Failures `{ error, code, retryable }`. Regular X posts return 200 with `warning.code = not_article`; `POST /api/videos` then 400s those.

Add: `POST /api/videos` — server classifies. For `source=x` it always previews on a **new** row (even if title is filled), stamps `content_type` from that, normalizes `/video/N` off the URL. A repeat of the same YouTube id, X status id, or canonical article URL returns **200** with the existing row and does not overwrite it or queue audio. A Trash match is returned as-is (not restored). **201** is a new row.

Add screen errors: if the server cannot be reached (the app still opens from cache), it says “Can't reach the server. Is Tailscale on?” and Add can be tapped again. If the server refuses the URL, its own `error` text is shown.

| Method | Path | Notes |
|--------|------|--------|
| `GET/POST` | `/api/videos` | List / add |
| `GET` | `/api/videos/:id` | |
| `GET` | `/api/videos/:id/text` | JSON; `?download=1` exists but the UI must not navigate to it |
| `GET` | `/api/videos/:id/fileinfo` | Size/dates for audio + text files |
| `POST` | `/api/episodes` | AI Update or Spudtronomy script. Loopback only (other addresses get 404). See below. |
| `POST` | `/api/videos/:id/audio` | Generate or return ready |
| `GET` | `/api/videos/:id/audio/status` | |
| `POST` | `/api/videos/:id/summary` | YouTube only |
| `GET` | `/feed/:token/:sourceKey.xml` | RSS |
| `GET` | `/feed/s/:token` | Friend's page. Also `/ai-update.xml` and `/audio/:id.m4a` (ranges). See Friend sharing. |
| `GET/POST` | `/api/shares` | List / create (`{name}`). Tailnet only. |
| `DELETE` | `/api/shares/:id` | Revoke a friend's link |
| `GET` | `/audio/:id.m4a` | Stamps `audio_fetched_at` once |

Labels, trash, settings, sources, playlists, categories match the routes in `src/server.ts`.

### Who can reach the app

There is no login. HTTP is loopback only. HTTPS (4443) drops any connection that is not from this Mac or the tailnet, so a device on the same Wi-Fi without Tailscale gets nothing. The refused address is logged once (`[access] refused`). The public reaches `/feed` only, through condor.

### Friend sharing (AI Update)

Settings → **Share AI Update**: type a name, tap Share, send the message. The friend opens the link and taps Add to Overcast or Add to Apple Podcasts, or copies the address. They do not need Tailscale.

- Every AI Update episode is shared with every friend on the list. Spudtronomy and the other feeds are never shared.
- When an episode's audio is ready, it is copied to `audio_shared/` (an APFS clone) and its details to `shared_episodes`. Finishing, trashing, or deleting the original does not affect the copy.
- A copy lasts 30 days from when the audio was first ready. The hourly lifecycle run deletes expired copies and picks up any that were missed.
- The message and link go to the share sheet as one text. With a separate `url`, Copy and Signal kept only the link.
- The link is the key. It can be forwarded. **Remove** makes the page, feed, and audio 404 for that friend only; episodes already downloaded stay on their phone.
- The name is a label for the owner only. It is not on the page, in the feed, in the message, or in the log.
- “Last checked” is the last time a podcast app fetched the feed. Overcast checks from its own servers, so it does not mean the friend listened.

### AI Update and Spudtronomy episodes

`POST /api/episodes` on `127.0.0.1:4000` only. Any other remote address gets **404**. The server does not fetch `url`. The caller sends the script and the origin metadata it already has. Agent instructions for Grok Bot and NanoClaw are `skill-ai-update.md`.

The channel name picks the feed: `Spudtronomy` (any case) is stored as `source=spudtronomy`, everything else as `source=ai_update`. The caller does not choose.

| Field | Required | Notes |
|-------|----------|--------|
| `text` | yes | Plain text, up to 200,000 characters. JSON body limit is 1mb. |
| `title` | yes | Episode title |
| `url` | yes | Origin `http` or `https` page. Stored for Open original. Dedupe key (YouTube video id, X status id, or canonical page URL) with the episode's source. |
| `channel_name` | yes | Creator name. Feed author / subtitle. |
| `published_at` | yes | `YYYY-MM-DD` creation date. Spoken as that calendar day. |
| `voice` | no | Default: the feed's voice in Settings. `say` (`SAY_VOICE`) or `ara`, `eve`, `rex`, `sal`, `leo`. |
| `speak_title` | no | Boolean, default `true`. `false` leaves the title out of the spoken intro. |
| `speak_date` | no | Boolean, default `true`. `false` leaves the date out of the spoken intro. |
| `summary` | no | Optional HTML, CDATA-wrapped in the feed. |

**201** is a new Inbox row (`content_type=article`, emoji 🤖) and audio is queued even if `audio_on_add` is off. **200** is the existing row for that origin, including Trash. Text and audio are left as they were. An xAI voice with no `XAI_API_KEY_WATCHLIST` is **400** and inserts nothing, and so is a `speak_title` or `speak_date` that is not a JSON boolean. Poll `GET /api/videos/:id/audio/status`.

The add-by-URL form does not offer AI Update or Spudtronomy. A pasted link cannot be filed onto these feeds.

```bash
python3 - <<'PY'
import json, pathlib, urllib.request
body = {
  "text": pathlib.Path("episode.txt").read_text(),
  "title": "Morning note",
  "url": "https://example.com/story",
  "channel_name": "Ada Lovelace",
  "published_at": "2026-10-28",
  "voice": "say",
}
req = urllib.request.Request(
  "http://127.0.0.1:4000/api/episodes",
  data=json.dumps(body).encode(),
  headers={"Content-Type": "application/json"},
)
print(urllib.request.urlopen(req).read().decode())
PY
```

Subscribe in Overcast to `/feed/<FEED_TOKEN>/ai_update.xml` and `/feed/<FEED_TOKEN>/spudtronomy.xml`. Same token and public base URLs as the other feeds.

---

## NanoClaw

`POST /api/videos` with `url`, `title`, `channel_name`, `emoji`, `content_type`, `source`. Do **not** send body text. See `skill.md`. Server still classifies youtube / x / ars from the URL.

---

## iOS

- Clipboard over HTTP: `execCommand('copy')`, not `navigator.clipboard`.
- `window.open()` must run before any `await`.
- `audio.play()` only in a user gesture or audio event (never after `await`).
- Never TypeScript inside HTML template-string JS.
- `closeActionModal()` clears `current` — copy `id` / `url` first.
- Blob downloads, not attachment navigations.

---

## Environment (`.env`, via `dotenv/config` — launchd only sets `PATH`)

| Variable | Purpose |
|----------|---------|
| `OPENROUTER_API_KEY` | YouTube summaries |
| `SAY_VOICE` | Mac voice behind `say` (default `Ava (Premium)`). If you change it, change the “Ava” label in `public/index.html` too. |
| `XAI_API_KEY_WATCHLIST` | xAI TTS for episodes, and for articles added with an xAI voice. Absent key rejects an xAI voice at `POST /api/episodes` and `POST /api/videos`. Do not name this `XAI_API_KEY`. |
| `SAY_CLOSER_VOICE` | Spoken end-marker after article TTS (default `Daniel`) |
| `CERT_DIR`, `HTTPS_PORT` | TLS (`4443` here) |
| `FEED_TOKEN` | Feed path; wrong token → 404 |
| `PUBLIC_AUDIO_BASE_URL` | Enclosure base (turbo:4443) |
| `PUBLIC_FEED_BASE_URL` | Feed link + artwork (condor) |
| `TRAFILATURA` | Optional path; default `/Users/aal/.local/bin/trafilatura` |

Template: `.env.example`. Do not commit `.env`. Do not rotate feed token/URLs casually.

---

## Docs map

| File | Role |
|------|------|
| **`README.md`** | This file — product + ops, kept in lockstep with features |
| **`AGENTS.md`** | Agent rules (runtime user, ports, ingest constraints) |
| **`CLAUDE.md`** | One line that imports `AGENTS.md` for Claude Code |
| **`docs/history.md`** | Old notes, partly outdated; prefer README + AGENTS |
| **`skill.md`** | NanoClaw HTTP add API |
| **`skill-ai-update.md`** | Agent contract for posting an AI Update episode |
