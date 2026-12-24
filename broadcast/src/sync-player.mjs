#!/usr/bin/env node
/**
 * broadcast/player is the only place renderers are edited; docs/player is its published copy.
 *   node broadcast/src/sync-player.mjs           copy
 *   node broadcast/src/sync-player.mjs --check   exit 1 if the copy is out of date
 */
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FROM = join(ROOT, 'broadcast/player');
const TO = join(ROOT, 'docs/player');
/** Only the export page needs index.html. */
const SKIP = new Set(['index.html']);
// Only registered football modules and provider logos enter the player mirror.
export const FOOTBALL_PLAYER_FILES = [
  'brick-player.mjs', 'street-court.mjs', 'shared-utils.mjs',
  'football-3d.mjs', 'football-3v3-canvas.mjs', 'football-edl.mjs',
  'football-replay.mjs', 'football-rig.mjs', 'football-timeline.mjs',
  'vendor/three.module.min.js', 'vendor/three.LICENSE',
];
const isPublished = (f) => FOOTBALL_PLAYER_FILES.includes(f) || /^assets\/logos\/[^/]+\.svg$/.test(f);

const list = (dir) => (existsSync(dir)
  ? readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1).split(sep).join('/'))
    .filter((f) => !SKIP.has(f) && !f.startsWith('_'))
  : []);

export function playerDrift() {
  const want = list(FROM);
  const unknown = want.filter((f) => !isPublished(f));
  if (unknown.length) throw new Error(`Unregistered player files: ${unknown.join(', ')}`);
  const have = new Set(list(TO));
  const stale = want.filter((f) => !have.delete(f) || !readFileSync(join(FROM, f)).equals(readFileSync(join(TO, f))));
  return { stale, extra: [...have] };
}

export function syncPlayer() {
  const { stale, extra } = playerDrift();
  for (const f of stale) cpSync(join(FROM, f), join(TO, f));
  for (const f of extra) rmSync(join(TO, f));
  return { stale, extra };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const { stale, extra } = check ? playerDrift() : syncPlayer();
  for (const f of stale) console.log(`${check ? 'out of date' : 'copied'}  ${f}`);
  for (const f of extra) console.log(`${check ? 'not in source' : 'removed'}  ${f}`);
  if (!stale.length && !extra.length) console.log('docs/player matches broadcast/player');
  if (check && (stale.length || extra.length)) process.exitCode = 1;
}
