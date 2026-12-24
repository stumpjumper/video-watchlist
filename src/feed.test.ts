import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { feedItemTitle, itemPubDate } from './feed';

describe('itemPubDate', () => {
  it('puts a date-only published_at on that day in America/Denver', () => {
    const pub = itemPubDate('2026-12-22', '2026-12-22T23:41:29Z');
    assert.equal(pub, 'Tue, 22 Dec 2026 12:00:00 GMT');
    const denverDay = new Date(pub).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    assert.equal(denverDay, '2026-12-22');
  });

  it('is never later than the ceiling', () => {
    assert.equal(itemPubDate('2026-12-22', '2026-12-22T08:00:00Z'), 'Tue, 22 Dec 2026 08:00:00 GMT');
  });

  it('falls back to the ceiling when published_at is missing or unparseable', () => {
    assert.equal(itemPubDate(null, '2026-12-22T23:41:29Z'), 'Tue, 22 Dec 2026 23:41:29 GMT');
    assert.equal(itemPubDate('someday', '2026-12-22T23:41:29Z'), 'Tue, 22 Dec 2026 23:41:29 GMT');
  });

  it('keeps a full timestamp as given', () => {
    assert.equal(itemPubDate('2026-12-20T15:30:00Z', '2026-12-22T23:41:29Z'), 'Sun, 20 Dec 2026 15:30:00 GMT');
  });
});

describe('feedItemTitle', () => {
  it('prefixes channel when the title does not already start with it', () => {
    assert.equal(
      feedItemTitle('All-In', "Anthropic's Model Attacked Two Strangers On GitHub"),
      "All-In · Anthropic's Model Attacked Two Strangers On GitHub",
    );
  });

  it('does not double-prefix', () => {
    assert.equal(
      feedItemTitle('All-In', 'All-In: E205'),
      'All-In: E205',
    );
    assert.equal(
      feedItemTitle('all-in', 'All-In weekly'),
      'All-In weekly',
    );
  });

  it('returns the title alone when there is no channel', () => {
    assert.equal(feedItemTitle('', 'Untitled'), 'Untitled');
    assert.equal(feedItemTitle('   ', 'Untitled'), 'Untitled');
  });
});
