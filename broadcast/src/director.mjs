#!/usr/bin/env node
/**
 * Build the broadcast edit for a 3v3 football recording.
 *   node broadcast/src/director.mjs docs/data/demo/match.replay.json [out.edl.json]
 */
import fs from 'node:fs';
import { buildFootballEdl } from '../player/football-edl.mjs';

export function buildEdl(replay, options = {}) {
  if (replay?.game && replay.game !== 'street-football-3v3') {
    throw new Error(`director.mjs: unsupported game "${replay.game}"`);
  }
  return buildFootballEdl(replay, options);
}

if (process.argv[1] && process.argv[1].endsWith('director.mjs')) {
  const input = process.argv[2];
  if (!input) {
    console.error('Usage: node broadcast/src/director.mjs <football_replay.json> [out_edl.json]');
    process.exit(1);
  }
  const replay = JSON.parse(fs.readFileSync(input, 'utf8'));
  const edl = buildEdl(replay);
  const out = process.argv[3];
  if (out) fs.writeFileSync(out, `${JSON.stringify(edl)}\n`);
  else console.log(JSON.stringify(edl, null, 2));
}
