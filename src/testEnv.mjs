// Loaded before every test file (see "test" in package.json). Each test process
// gets its own empty database and media folders, never the live ones.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'vw-test-'));
process.env.WATCHLIST_DB = path.join(dir, 'watchlist.db');
process.env.WATCHLIST_AUDIO_DIR = path.join(dir, 'audio');
process.env.WATCHLIST_SHARED_DIR = path.join(dir, 'audio_shared');
process.env.WATCHLIST_TEXT_DIR = path.join(dir, 'text');
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
