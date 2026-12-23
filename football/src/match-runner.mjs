#!/usr/bin/env node
// Runs one match in the sandbox. As a CLI it prints the result, or writes the replay with --out.
//   node football/src/match-runner.mjs baseline-press baseline-counter 2026122301 --out /tmp/m.replay.json

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PHASE } from '../../broadcast/player/football-replay.mjs';
import { ARENA_CONFIG, FootballMatchEngine } from './physics.mjs';
import { BotSandboxPool } from './sandbox.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BOTS_DIR = path.resolve(__dirname, '../bots');

// Published matches must not depend on how busy the machine is, so the wall-clock limits are looser
// than the ones contestants are told to design for.
export const OFFICIAL_SANDBOX = Object.freeze({ vmTimeoutMs: 3000, hardTimeoutMs: 10000 });

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function loadBaselineParticipants(ids = null) {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const teams = manifest.bots.map((bot) => {
    const file = path.basename(bot.file);
    const sourceCode = fs.readFileSync(path.join(BOTS_DIR, file), 'utf8');
    return {
      ...bot, file, sourceCode, codeSha256: sha256(sourceCode),
      botId: `bot_${bot.id}`, modelId: bot.id, isBaseline: bot.isBaseline !== false,
    };
  });
  if (!ids) return teams;
  return ids.map((id) => {
    const team = teams.find((t) => t.id === id);
    if (!team) throw new Error(`Unknown team: ${id}`);
    return team;
  });
}

export async function runSandboxMatch({
  seed, participants, matchId, tournamentId, maxTicks = Infinity, sandboxOptions = OFFICIAL_SANDBOX, config = ARENA_CONFIG,
}) {
  const engine = new FootballMatchEngine({ seed, participants, matchId, tournamentId, config });
  const pool = new BotSandboxPool(participants.map((p) => ({ id: p.id, sourceCode: p.sourceCode })), engine.getStaticConfig(), sandboxOptions);
  const initErrors = await pool.initAll();
  for (const id of Object.keys(initErrors)) engine.forfeit(id, 'INIT_FAILED');

  try {
    while (!engine.finished && engine.tick < maxTicks) {
      const decisions = {};
      if (engine.phase === PHASE.LIVE) {
        const states = Object.fromEntries(participants.map((p) => [p.id, engine.buildWorldState(p.id)]));
        for (const [id, res] of Object.entries(await pool.decideAll(states))) {
          decisions[id] = res.decision;
          if (res.strike) engine._event('cpu_strike', { teamId: id, error: res.error || 'CPU_TIMEOUT' });
          if (res.tko) engine.forfeit(id, res.tkoReason);
        }
      }
      engine.step(decisions);
    }
  } finally {
    await pool.closeAll();
  }

  const cpuStatsById = pool.getStatsById();
  const trajectorySha256 = sha256(`${engine.trace.join('\n')}\n${JSON.stringify(engine.events)}`);
  return { engine, cpuStatsById, initErrors, trajectorySha256, replay: engine.exportReplay({ cpuStatsById, trajectorySha256 }) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  const out = outAt >= 0 ? args.splice(outAt, 2)[1] : null;
  const [home = 'baseline-press', away = 'baseline-counter', seed = '2026122301'] = args;
  const { replay } = await runSandboxMatch({
    seed: Number(seed), participants: loadBaselineParticipants([home, away]), matchId: `football_${home}_${away}_${seed}`, tournamentId: 'friendly',
  });
  if (out) fs.writeFileSync(out, `${JSON.stringify(replay)}\n`);
  console.log(JSON.stringify({ home, away, seed: Number(seed), score: replay.summary.score, winnerId: replay.summary.winnerId, trajectorySha256: replay.meta.trajectorySha256, out }, null, 2));
}
