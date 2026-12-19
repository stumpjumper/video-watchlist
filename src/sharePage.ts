import { escapeXml, PUBLIC_FEED_BASE_URL } from './feed';

/** The page a friend opens from the text message. Its script is public/feed-page/share.js. */
export function buildSharePage(feedUrl: string): string {
  const overcast = `overcast://x-callback-url/add?url=${encodeURIComponent(feedUrl)}`;
  const apple = feedUrl.replace(/^https?:/, 'podcast:');
  const image = `${PUBLIC_FEED_BASE_URL}/feed/icons/ai_update.png`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>AI Update podcast</title>
<meta property="og:title" content="AI Update podcast">
<meta property="og:description" content="Tap to add it to your podcast app.">
<meta property="og:image" content="${escapeXml(image)}">
<style>
  :root { --bg: #f7f5fb; --text: #1d1530; --muted: #5d5570; --line: #cfc8de; --accent: #4c1d95; --on-accent: #fff; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #15101f; --text: #f1edf9; --muted: #aaa1bd; --line: #40365a; --accent: #c4b0f5; --on-accent: #1d1530; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 17px/1.45 -apple-system, system-ui, sans-serif; }
  main { max-width: 420px; margin: 0 auto; padding: 40px 20px calc(40px + env(safe-area-inset-bottom)); }
  img { display: block; width: 128px; height: 128px; border-radius: 22px; }
  h1 { font-size: 28px; line-height: 1.2; margin: 20px 0 8px; }
  p { margin: 0 0 24px; }
  .btn { display: block; width: 100%; padding: 14px; margin-bottom: 12px; border: 1px solid var(--line); border-radius: 12px;
    background: transparent; color: var(--text); font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
  .btn:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .note { color: var(--muted); font-size: 15px; margin: 16px 0 0; }
</style>
</head>
<body>
<main>
  <img src="/feed/icons/ai_update.png" alt="" width="128" height="128">
  <h1>AI Update</h1>
  <p>Spoken AI news and commentary, added as it comes in. Each episode stays for 30 days.</p>
  <a class="btn primary" href="${escapeXml(overcast)}">Add to Overcast</a>
  <a class="btn" href="${escapeXml(apple)}">Add to Apple Podcasts</a>
  <button class="btn" type="button" id="copy" data-url="${escapeXml(feedUrl)}">Copy address</button>
  <p class="note">The Overcast and Apple Podcasts buttons only work if you have that app. For any other podcast app, copy the address and add it by URL.</p>
  <p class="note">This link is just for you. Please don’t pass it on.</p>
</main>
<script src="/feed/assets/share.js"></script>
</body>
</html>
`;
}
