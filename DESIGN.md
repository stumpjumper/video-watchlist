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
