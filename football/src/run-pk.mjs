#!/usr/bin/env node
// One match, two independent seats. No model requests or directory replacement.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runSandboxMatch, sha256 } from './match-runner.mjs';
import { ARENA_CONFIG, matchConfig } from './physics.mjs';
import { historicalDemo, loadEvaluation, participantsFor } from './strategies.mjs';

const outputRoot = fileURLToPath(new URL('../replays/', import.meta.url));
const string = { type: 'string' };

export async function playPK(args) {
  const { values } = parseArgs({ args, options: {
    'bots-dir': string, 'out-dir': string, home: string, away: string, seed: string,
    'score-to-win': string, 'max-match-sec': string,
  } });
  const config = matchConfig({
    scoreToWin: Number(values['score-to-win'] ?? ARENA_CONFIG.scoreToWin),
    maxMatchSec: Number(values['max-match-sec'] ?? ARENA_CONFIG.maxMatchSec),
  });
  const seed = Number(values.seed ?? 2026122391);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Invalid seed');
  const { mode, strategies } = values['bots-dir'] == null ? historicalDemo() : loadEvaluation(values['bots-dir']);
  const ids = [values.home ?? strategies[0].id, values.away ?? (strategies[1] || strategies[0]).id];
  const bots = ids.map((id) => {
    const bot = strategies.find((s) => s.id === id);
    if (!bot) throw new Error(`Unknown strategy: ${id}`);
    return bot;
  });
  const participants = participantsFor(bots).map((p, i) => ({ ...p, sourceCode: bots[i].sourceCode }));
  const matchId = `pk_${sha256(JSON.stringify([ids, bots.map((b) => b.codeSha256), seed, config])).slice(0, 16)}`;
  const { replay, cpuStatsById } = await runSandboxMatch({ participants, seed, matchId, config, tournamentId: mode, official: mode === 'evaluation' });
  replay.meta.source = mode;
  const text = `${JSON.stringify(replay)}\n`;
  return { text, summary: {
    schema: 'botstudio.arena-pk-summary/2', game: replay.game, rulesVersion: replay.rulesVersion,
    ...replay.meta, ...replay.summary, participants: replay.participants, cpuStatsById, replaySha256: sha256(text),
  }, out: values['out-dir'] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { text, summary, out } = await playPK(process.argv.slice(2));
    const dir = out == null ? path.join(outputRoot, `${summary.matchId}_${Date.now()}`) : path.resolve(out);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.mkdirSync(dir); // reject any existing output, especially historical archives
    fs.writeFileSync(path.join(dir, 'match.replay.json'), text, { flag: 'wx' });
    fs.writeFileSync(path.join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
    const side = (p) => `${p.seat ? 'Orange' : 'Blue'}: ${p.fullName} (${p.evalMode})`;
    const winner = summary.participants.find((p) => p.id === summary.winnerId);
    console.log(`[${summary.source}] ${summary.participants.map(side).join(' vs ')} · ${summary.rulesVersion}`);
    const outcome = summary.finishReason === 'abandoned' ? 'No result' : winner ? side(winner) : 'Draw';
    console.log(`${summary.score.join(':')} · ${outcome} · ${summary.finishReason} · ${summary.clockSec}s`);
    console.table(summary.matchStats);
    console.log(dir);
  } catch (err) {
    console.error(`[pk] ${err.message}`);
    process.exitCode = 1;
  }
}
