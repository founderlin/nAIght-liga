#!/usr/bin/env node
// Runs one match in the sandbox. The venue and the PK runner import runSandboxMatch from here.

import crypto from 'node:crypto';

import { PHASE } from '../../broadcast/player/football-replay.mjs';
import { FootballMatchEngine, LIVE_RULES, RUNTIME_ERROR_LIMIT, nextFaultRun } from './physics.mjs';
import { BotSandboxPool } from './sandbox.mjs';

// Published matches must not depend on how busy the machine is, so the wall-clock limits are looser
// than the ones contestants are told to design for.
export const OFFICIAL_SANDBOX = Object.freeze({ vmTimeoutMs: 3000, hardTimeoutMs: 10000 });

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function runSandboxMatch({
  seed, participants, matchId, tournamentId, maxTicks = Infinity, sandboxOptions = OFFICIAL_SANDBOX, config, rulesVersion = LIVE_RULES,
  official = false,
}) {
  if (participants[0].id === participants[1].id) {
    participants = participants.map((p, i) => ({ ...p, modelId: p.modelId || p.id, id: i ? 'amber' : 'azure' }));
  }
  const engine = new FootballMatchEngine({ seed, participants, matchId, tournamentId, config, rulesVersion });
  const pool = new BotSandboxPool(participants.map((p) => ({ id: p.id, sourceCode: p.sourceCode })), engine.getStaticConfig(), sandboxOptions);
  const initErrors = await pool.initAll();
  try {
    if (Object.keys(initErrors).length) throw new Error('strategy_init_failed');
    const faultRuns = {};
    while (!engine.finished && engine.tick < maxTicks) {
      const decisions = {};
      if (engine.phase === PHASE.LIVE) {
        const states = Object.fromEntries(participants.map((p) => [p.id, engine.buildWorldState(p.id)]));
        for (const [id, res] of Object.entries(await pool.decideAll(states))) {
          decisions[id] = res.decision;
          if (res.strike) engine._event('cpu_strike', { teamId: id, error: res.error || 'CPU_TIMEOUT' });
          if (res.tko) engine.forfeit(id, res.tkoReason);
          if (!official) continue;
          // An official match ends with no result once one side keeps failing.
          faultRuns[id] = nextFaultRun(faultRuns[id] || 0, res);
          if (faultRuns[id] >= RUNTIME_ERROR_LIMIT) engine.abandon(id, 'RUNTIME_ERRORS', { consecutive: faultRuns[id] });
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
