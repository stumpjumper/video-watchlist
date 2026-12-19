import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (f: string) => readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

it('app.js and sw.js carry the same version', () => {
  const app = read('app.js').match(/const APP_VERSION = (\d+);/)?.[1];
  const sw = read('sw.js').match(/const CACHE = 'v6-audio-v(\d+)';/)?.[1];
  assert.ok(app);
  assert.equal(app, sw);
});
