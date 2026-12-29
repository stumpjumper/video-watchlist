# Skill: video-watchlist

Add videos and articles to a self-hosted watchlist server. The server stores items with title, channel/source, status, and optional metadata. It exposes a simple HTTP API.

## Configuration

The server URL must be defined in your group's config. Typically `http://localhost:4000` when the agent and server run on the same machine, or a LAN/VPN address (e.g. Tailscale) when they don't.

Reference it in your group config as `watchlist_url`, for example:

```json
{ "watchlist_url": "http://localhost:4000" }
```

## When to add an item

Add an item to the watchlist when:
- The channel/feed config has `watchlist: true`
- The item passed all filters (shorts check, minimum duration, keyword match, etc.)

Do not add skipped or filtered-out items.

## API: add a YouTube video

```bash
curl -s -w "\n%{http_code}" -X POST "$WATCHLIST_URL/api/videos" \
  -H "Content-Type: application/json" \
  -d "{
    \"url\":          \"$VIDEO_URL\",
    \"title\":        \"$VIDEO_TITLE\",
    \"channel_name\": \"$CHANNEL_NAME\",
    \"emoji\":        \"$CHANNEL_EMOJI\",
    \"summary\":      \"$SUMMARY\"
  }"
```

Fields:
| Field | Required | Description |
|---|---|---|
| `url` | yes | Full YouTube video URL |
| `title` | no | Video title. If omitted, the server fetches it from YouTube oEmbed automatically. |
| `channel_name` | no | Channel display name. If omitted alongside `title`, the server fills it from oEmbed. |
| `emoji` | no | Emoji for the channel (defaults to 📺) |
| `summary` | no | Plain-text summary; include if you already generated one |
| `source` | no | Source identifier (default: `youtube`) |
| `content_type` | no | `video` or `article` (default: `video`) |
| `voice` | no | Articles only. Default: the source's voice in Settings. `say` (free) or `ara`, `eve`, `rex`, `sal`, `leo` (paid xAI). Leave it out unless the user asks for one. |

**Tip:** pass `title` and `channel_name` when you already have them (e.g. from an RSS feed) — it saves the server a round-trip to YouTube.

## API: add an article

```bash
curl -s -w "\n%{http_code}" -X POST "$WATCHLIST_URL/api/videos" \
  -H "Content-Type: application/json" \
  -d "{
    \"url\":          \"$ARTICLE_URL\",
    \"title\":        \"$ARTICLE_TITLE\",
    \"channel_name\": \"$SOURCE_NAME\",
    \"emoji\":        \"$EMOJI\",
    \"content_type\": \"article\",
    \"source\":       \"ars_technica\"
  }"
```

`title` is optional — if omitted the server previews the URL (YouTube oEmbed, X ArticleEntity, or og:title). Do **not** include article body text — the server extracts it on demand when audio is generated.

Known source identifiers: `youtube`, `ars_technica`, `x`, `web`. The server classifies youtube / x.com / arstechnica from the URL and overwrites those; other slugs you send are kept. For a new site, use a lowercase underscore slug (e.g. `the_verge`) — the UI will display it in Title Case automatically.

X status URLs (`https://x.com/{user}/status/{id}`, including `/video/N`) are classified by the server: attached native video becomes `content_type: video` (yt-dlp audio, x feed); Articles and long Premium posts become `content_type: article` (TTS). Regular short posts — including a reply that only displays someone else’s video — are refused (`not_article`).

The same item posted again is not a second row. The server matches a YouTube video id (`watch?v=`, `youtu.be/`, `/shorts/`), an X status id (including `/video/N`), or a canonical article URL. It does not overwrite the stored title, status, labels, or audio.

Success:
- HTTP 201 — new item. Body is the new record.
- HTTP 200 — already on the list. Body is the **existing** record, including when that row is in Trash. Do not retry, do not report a failure, and do not treat Trash as permission to add it again.

Notable response fields:
- `id` — integer; use this to reference the item in subsequent API calls
- `audio_status` — `none` | `pending` | `generating` | `ready` | `failed`; if `audio_on_add` is enabled on the server, YouTube and article items will begin audio production immediately after a **201**. A 200 does not start another download.

Errors:
- HTTP 400 — missing `url`, or `title` was not provided and preview also failed (error string explains why)
- Connection refused / HTTP 5xx — server is unavailable; treat as a soft failure

## Handling the response

On HTTP 201: note `(added to watchlist)` in your report for this item.

On HTTP 200: note `(already on watchlist)` and continue. Do not send a Telegram "new item" notification for it.

On connection refused, HTTP 400, or HTTP 5xx: note `(watchlist unavailable)` and continue without stopping the check. Do not retry.

## Reporting example

```
🔭 Scott Manley: NEW — "Apollo at 50" — https://youtu.be/abc123 (added to watchlist)
🛸 Ars Technica: NEW — "NASA's new rocket" — https://arstechnica.com/... (added to watchlist)
⚡ Tesla: NEW — "Cybertruck Update" — https://youtu.be/xyz789 (already on watchlist)
⚡ Tesla: NEW — "Cybertruck Update" — https://youtu.be/xyz789 (watchlist unavailable)
```

## On-demand summaries (videos only)

The server can generate an AI summary for any video on demand. When a user asks for a summary of a watchlist video, direct them to tap **Summary** in the app, or call:

```bash
curl -s -X POST "$WATCHLIST_URL/api/videos/$VIDEO_ID/summary"
```

The server fetches the YouTube transcript via yt-dlp, sends it to an LLM, and returns structured HTML. This requires `OPENROUTER_API_KEY` to be configured on the server.

## AI Update episodes

A finished script for the AI Update feed is a different call. Follow `skill-ai-update.md`. Do not send that script to `POST /api/videos`.

## Other available endpoints

```
GET  /api/videos              → list active items (new + started); supports ?source=ars_technica filter
GET  /api/categories          → list sources with counts: [{source, count}]
GET  /reader/:id              → browser TTS reader page for articles
GET  /api/preview?url=        → fetch title + channel_name from YouTube oEmbed (without adding)
POST /api/videos/:id/started  → mark an item as started
POST /api/videos/:id/trash    → move to trash
POST /api/videos/:id/restore  → restore from trash
DELETE /api/videos/:id        → hard delete
DELETE /api/videos/purge      → hard-delete all trash items
```
