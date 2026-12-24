#!/usr/bin/env node
// Package the venue from an explicit file list.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOOTBALL_PLAYER_FILES, playerDrift } from '../../broadcast/src/sync-player.mjs';
import { LIVE_RULES } from './physics.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const docs = join(root, 'docs');
const outputArg = process.argv.indexOf('--out-dir');
const out = outputArg < 0 ? join(root, 'dist') : resolve(process.argv[outputArg + 1]);
const marker = join(out, '.naight-liga-build');
const game = 'street-football-3v3';
const { stale, extra } = playerDrift();
if (stale.length || extra.length) throw new Error('Player mirror out of date. Run npm run sync-player.');

const files = [
  'data/demo/match.replay.json', '.nojekyll', 'index.html', 'football.html', 'live.html', 'spectator.html', 'venue.css', 'night-league.mjs',
  'assets/nAIght-liga-main.png', 'assets/nAIght-liga-icon.png',
  ...FOOTBALL_PLAYER_FILES.map((f) => `player/${f}`),
];
const readJson = (file) => JSON.parse(readFileSync(join(docs, file), 'utf8'));
const demo = readJson('data/demo/match.replay.json');
if (demo.rulesVersion !== LIVE_RULES || demo.meta.source !== 'historical-demo') throw new Error('Invalid demo');
for (const file of files) {
  if (file.endsWith('.json') && readJson(file).game !== game) throw new Error(`Expected football data in ${file}`);
}

if (existsSync(out) && (outputArg >= 0 || !existsSync(marker))) throw new Error('Cannot replace an unrelated dist/ directory.');
if (outputArg < 0) rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(marker, '');
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
for (const file of files) {
  mkdirSync(dirname(join(out, file)), { recursive: true });
  if (file === 'index.html') {
    const html = readFileSync(join(docs, file), 'utf8').replace('<html lang="en">', '<html lang="en" data-recordings-only>');
    writeFileSync(join(out, file), html);
  } else copyFileSync(join(docs, file), join(out, file));
}
console.log(`Built nAIght-liga in ${out} with ${files.filter((f) => f.endsWith('.replay.json')).length} recordings.`);
