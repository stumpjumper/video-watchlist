# Design decisions

Why things are the way they are, and ideas that were considered and turned down.
Read this before proposing or designing a feature. Rules an agent must follow
stay in `AGENTS.md`; how the product works is in `README.md`.

Newest first. Each entry: what was decided, why, and what would reopen it.

## 2026-12-29: No way to add an article to the AI Update feed (rejected)

**Idea:** a "Send to AI Update" switch on the Add screen, so a pasted article goes
out on the AI Update feed instead of Web Article.

**Decision:** not built.

**Why:**
- Every AI Update episode is copied to the friends' feed. A full reading of
  someone else's article is probably copyrighted material, and should not be
  sent to other people.
- Marking such items "keep off the friends' feed" was considered too. A feed where
  some items go out and some do not is too confusing. Everything in AI Update
  goes to friends, with no exceptions.

**Instead:** an Overcast playlist can combine AI Update and Web Article for the
owner's own listening.

**Reopen if:** AI Update stops being shared with friends.

## 2026-12-29: A default voice per source; a named voice always wins

**Decision:** `sources.default_voice`, set next to the playback speed in Settings.
A request that names a voice gets that voice, whatever the default is.

**Why:**
- The old "TTS voice" box in Settings saved a value the audio code never read.
- NanoClaw may ask for Ara on Spudtronomy and must get it.
- The voice is fixed when the item is added, so a retry sounds the same and a new
  default does not change older items.

## 2026-12-23: Pause tags are translated per engine

xAI read NanoClaw's `[[slnc 800]]` aloud as "SLNC 800", and `say` does the same
with `[pause]`. Translating on the server lets senders use either form with any
voice. Measured on `ara`: `[pause]` is about 0.8 s, `[long-pause]` about 1.8 s.

## 2026-12-23: A date-only `published_at` is a calendar day

`new Date("YYYY-MM-DD")` is UTC midnight, which is the previous evening in
America/Denver. The spoken date and the cards were a day early until 2026-11-06,
and Overcast until 2026-12-23. The feeds use noon UTC, so the day is right in
Mountain time.

## 2026-12-19: Friends get snapshots, not the live items

The live lifecycle deletes audio after the owner finishes an episode, which would
take it away from friends who had not heard it. Copies last 30 days instead.
The clock starts at the original's `audio_added_at`, so an expired copy is not
shared again.

## 2026-12-19: Untrusted addresses are dropped, because there is no login

The HTTPS listener binds every interface, so any device on the local network could
read the app. Connections from outside this Mac and the tailnet are dropped before
TLS.

## 2026-08-23: Audio lives until Trash, not for 30 days

The Inbox/Trash lifecycle replaced a 30-day limit counted from when the audio was
generated. Items filed to a label are a library and keep their audio.

## 2026-08-23: Articles end with a spoken closer

"Article audio complete." is part of the recording, so it is also heard in
Overcast. The mini-player's beep at the end was dropped at the same time.
