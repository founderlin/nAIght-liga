#!/usr/bin/env node
// Replays published matches from their seed and the published source, then compares hashes.
//   node football/src/verify-published.mjs                  every published game
//   node football/src/verify-published.mjs football_final   one match or one game, by id prefix

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadBaselineParticipants, runSandboxMatch } from './match-runner.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const lb = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/data/football/leaderboard.json'), 'utf8'));
const arg = process.argv[2] || '';
const picked = lb.matches.filter((m) => m.matchId.startsWith(arg));
if (!picked.length) throw new Error(`No such game: ${arg}`);

let bad = 0;
for (const m of picked) {
  const { replay } = await runSandboxMatch({ seed: m.seed, participants: loadBaselineParticipants([m.homeId, m.awayId]), matchId: m.matchId, tournamentId: 'verify' });
  const ok = replay.meta.trajectorySha256 === m.trajectorySha256;
  if (!ok) bad += 1;
  console.log(`${ok ? 'OK      ' : 'MISMATCH'} ${m.matchId} ${replay.summary.score.join(':')}`);
}
console.log(`${picked.length - bad}/${picked.length} games reproduced`);
process.exitCode = bad ? 1 : 0;
