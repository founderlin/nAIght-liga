#!/usr/bin/env node
// Minimum-slice match runner: two baseline teams, one deterministic replay + SHA-256.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ARENA_CONFIG, FootballMatchEngine } from './physics.mjs';
import { BotSandboxPool } from './sandbox.mjs';
import { buildEdl } from '../../broadcast/src/director.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const BOTS_DIR = path.join(ROOT, 'bots');
const REPLAYS_DIR = path.join(ROOT, 'replays');
const DOCS_DIR = path.join(REPO, 'docs', 'data', 'football');

export const SLICE_SEED = 2026122201;
export const SLICE_MATCH_ID = 'football_slice_seed_2026122201';

export function loadManifestTeams() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  return (manifest.bots || []).map((bot) => ({
    id: bot.id,
    displayName: bot.displayName,
    fullName: bot.fullName,
    lab: bot.lab || 'Baseline',
    isBaseline: bot.isBaseline !== false,
    colorHex: bot.colorHex,
    logoKey: bot.logoKey || 'generic',
    file: String(bot.file || '').replace(/^bots\//, ''),
    evalMode: bot.evalMode || 'baseline',
    style: bot.style || null,
  }));
}

export const BASELINE_TEAMS = loadManifestTeams();

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function loadBaselineParticipants(ids = null) {
  const teams = ids ? BASELINE_TEAMS.filter((team) => ids.includes(team.id)) : BASELINE_TEAMS;
  return teams.map((team) => {
    const sourceCode = fs.readFileSync(path.join(BOTS_DIR, team.file), 'utf8');
    return {
      ...team,
      botId: `bot_${team.id}`,
      modelId: team.id,
      evalMode: team.evalMode || 'baseline',
      sourceCode,
      codeSha256: sha256(sourceCode),
    };
  });
}

export async function runSandboxMatch({
  seed = SLICE_SEED,
  participants,
  matchId = SLICE_MATCH_ID,
  tournamentId = 'slice_street_football_3v3',
  maxTicks = null,
  sandboxOptions = {},
  config = ARENA_CONFIG,
} = {}) {
  const teams = participants || loadBaselineParticipants();
  const engine = new FootballMatchEngine({
    seed,
    participants: teams,
    matchId,
    tournamentId,
    config,
  });

  const pool = new BotSandboxPool(
    teams.map((p) => ({ id: p.id, sourceCode: p.sourceCode })),
    engine.getStaticConfig(),
    sandboxOptions
  );

  const initErrors = await pool.initAll();
  const tickLimit =
    maxTicks ??
    Math.round((config.maxMatchSec + (config.overtimeMaxSec || 0)) * config.tickRate);

  try {
    while (!engine.finished && engine.tick < tickLimit) {
      const statesById = {};
      for (const team of teams) {
        statesById[team.id] = engine.buildWorldState(team.id);
      }
      const results = await pool.decideAll(statesById);
      const decisionsById = {};
      for (const [id, res] of Object.entries(results)) {
        if (res.strike) {
          engine.events.push({
            tick: engine.tick + 1,
            t: Math.round((engine.tick + 1) * config.dt * 100) / 100,
            type: 'cpu_timeout_strike',
            teamId: id,
            error: res.error || 'CPU_TIMEOUT',
          });
        }
        decisionsById[id] = res.decision;
      }
      engine.step(decisionsById);
    }
  } finally {
    await pool.closeAll();
  }

  const cpuStatsById = pool.getStatsById();
  const replay = engine.exportReplay({ cpuStatsById });
  return { engine, replay, cpuStatsById, initErrors };
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const text = `${JSON.stringify(obj)}\n`;
  fs.writeFileSync(filePath, text);
  return { bytes: Buffer.byteLength(text), sha256: sha256(text) };
}

export async function runAndExportSlice({ seed = SLICE_SEED } = {}) {
  const participants = loadBaselineParticipants(['baseline-press', 'baseline-counter']);
  const { replay, cpuStatsById, initErrors } = await runSandboxMatch({
    seed,
    participants,
    matchId: SLICE_MATCH_ID,
  });
  if (Object.keys(initErrors).length) {
    throw new Error(`Baseline init failed: ${JSON.stringify(initErrors)}`);
  }

  const edl = buildEdl(replay, { fullRealtime: true, fps: 60 });
  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.mkdirSync(path.join(DOCS_DIR, 'bots'), { recursive: true });

  const replayName = `${SLICE_MATCH_ID}.replay.json`;
  const edlName = `${SLICE_MATCH_ID}.edl.json`;
  const localReplay = writeJson(path.join(REPLAYS_DIR, replayName), replay);
  const localEdl = writeJson(path.join(REPLAYS_DIR, edlName), edl);
  writeJson(path.join(DOCS_DIR, replayName), replay);
  writeJson(path.join(DOCS_DIR, edlName), edl);

  for (const team of participants) {
    fs.copyFileSync(path.join(BOTS_DIR, team.file), path.join(DOCS_DIR, 'bots', team.file));
  }

  const manifest = {
    schema: 'botstudio.arena-bots/1',
    game: 'street-football-3v3',
    count: participants.length,
    bots: participants.map((p) => ({
      id: p.id,
      lab: 'Baseline',
      isBaseline: true,
      displayName: p.displayName,
      fullName: p.fullName,
      colorHex: p.colorHex,
      logoKey: p.logoKey,
      file: `bots/${p.file}`,
      evalMode: 'baseline',
      codeSha256: p.codeSha256,
    })),
  };
  writeJson(path.join(DOCS_DIR, 'bots', 'manifest.json'), manifest);
  writeJson(path.join(REPLAYS_DIR, 'manifest.json'), manifest);

  const codeCards = {
    schema: 'botstudio.arena-code-cards/1',
    game: 'street-football-3v3',
    count: participants.length,
    cards: participants.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      fullName: p.fullName,
      lab: 'Baseline',
      isBaseline: true,
      colorHex: p.colorHex,
      codeSha256: p.codeSha256,
      sourceCode: p.sourceCode,
    })),
  };
  writeJson(path.join(DOCS_DIR, 'bots', 'code_cards.json'), codeCards);

  const receipt = {
    matchId: SLICE_MATCH_ID,
    seed,
    replaySha256: localReplay.sha256,
    replayBytes: localReplay.bytes,
    edlSha256: localEdl.sha256,
    edlBytes: localEdl.bytes,
    durationSec: replay.meta.durationSec,
    tickCount: replay.frames.length,
    score: replay.summary.score,
    winnerId: replay.summary.winnerId,
    cpuStatsById,
  };
  writeJson(path.join(REPLAYS_DIR, `${SLICE_MATCH_ID}.sha256.json`), receipt);
  writeJson(path.join(DOCS_DIR, `${SLICE_MATCH_ID}.sha256.json`), receipt);
  patchSpectatorCatalog({ replay, edl, receipt });
  return { replay, edl, receipt };
}

export function frameIndexForTick(replay, tick) {
  const frames = replay.frames || [];
  if (!frames.length) return 0;
  const first = frames[0].tick ?? 0;
  const last = frames[frames.length - 1].tick ?? first;
  const span = Math.max(1, last - first);
  const frac = Math.max(0, Math.min(1, (tick - first) / span));
  return Math.round(frac * (frames.length - 1));
}

export function buildCatalogHighlights(replay) {
  const events = replay.events || [];
  const highlights = [];
  const firstGoal = events.find((e) => e.type === 'goal');
  const bankGoal = events.find((e) => e.type === 'goal' && e.wallAssist);
  const wallAssist = events.find((e) => e.type === 'wall_assist');
  const tackle = events.find((e) => e.type === 'tackle');
  const golden = events.find((e) => e.type === 'golden_goal');
  const score = replay.summary?.score || [0, 0];
  if (firstGoal) {
    highlights.push({
      label: '首粒进球',
      shortLabel: '首粒进球',
      frameIdx: frameIndexForTick(replay, firstGoal.tick),
      sourceTick: firstGoal.tick,
      kind: 'goal',
    });
  }
  if (bankGoal) {
    highlights.push({
      label: '折射进球',
      shortLabel: '折射进球',
      frameIdx: frameIndexForTick(replay, bankGoal.tick),
      sourceTick: bankGoal.tick,
      kind: 'bank_shot_goal',
    });
  }
  if (wallAssist) {
    highlights.push({
      label: '撞墙助攻',
      shortLabel: '撞墙助攻',
      frameIdx: frameIndexForTick(replay, wallAssist.tick),
      sourceTick: wallAssist.tick,
      kind: 'wall_assist',
    });
  }
  if (tackle) {
    highlights.push({
      label: '关键抢断',
      shortLabel: '关键抢断',
      frameIdx: frameIndexForTick(replay, tackle.tick),
      sourceTick: tackle.tick,
      kind: 'tackle',
    });
  }
  if (golden) {
    highlights.push({
      label: '金球绝杀',
      shortLabel: '金球绝杀',
      frameIdx: frameIndexForTick(replay, golden.tick),
      sourceTick: golden.tick,
      kind: 'golden_goal',
    });
  }
  const lastTick = replay.frames?.[replay.frames.length - 1]?.tick ?? 0;
  highlights.push({
    label: `终场 ${score[0]}:${score[1]}`,
    shortLabel: `终场 ${score[0]}:${score[1]}`,
    frameIdx: frameIndexForTick(replay, lastTick),
    sourceTick: lastTick,
    kind: 'winner',
  });
  return highlights;
}

function patchSpectatorCatalog({ replay, edl, receipt }) {
  const catalogPath = path.join(REPO, 'docs', 'data', 'catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const score = receipt.score || [0, 0];
  catalog.games['street-football-3v3'] = {
    id: 'street-football-3v3',
    name: 'AI 3v3 笼式街球',
    shortName: '笼式街球',
    engineLabel: '60fps 确定性物理引擎 · street-football/1',
    manifestUrl: './data/football/bots/manifest.json',
    codeCardsUrl: './data/football/bots/code_cards.json',
    featuredMatchId: SLICE_MATCH_ID,
    matches: [
      {
        id: SLICE_MATCH_ID,
        game: 'street-football-3v3',
        renderer: 'street-football-3v3',
        defaultSkin: 'board',
        defaultView: 'play',
        supportsSkin: true,
        title: `主推局 · Baseline Press vs Baseline Counter · ${score[0]}:${score[1]}`,
        subtitle: `Baseline 对打 · ${receipt.durationSec}s · Seed ${receipt.seed}`,
        seed: receipt.seed,
        durationSec: receipt.durationSec,
        tickCount: receipt.tickCount,
        isFeatured: true,
        isCotEnriched: false,
        engineLabel: '60fps 确定性物理引擎 · street-football/1',
        replayUrl: `./data/football/${SLICE_MATCH_ID}.replay.json`,
        edlUrl: `./data/football/${SLICE_MATCH_ID}.edl.json`,
        replaySha256: receipt.replaySha256,
        replayBytes: receipt.replayBytes,
        edlBytes: receipt.edlBytes,
        totalFrames: edl.totalFrames,
        fps: 60,
        highlights: buildCatalogHighlights(replay),
      },
    ],
  };
  fs.writeFileSync(catalogPath, `${JSON.stringify(catalog)}\n`);
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const result = await runAndExportSlice();
  console.log(JSON.stringify(result.receipt, null, 2));
}
