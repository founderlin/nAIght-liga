import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARENA_CONFIG,
  FootballMatchEngine,
  buildCageWalls,
  resolveCage,
  containBallInCage,
} from '../src/physics.mjs';
import { BotSandbox, staticCheckBotCode } from '../src/sandbox.mjs';
import { loadBaselineParticipants, runSandboxMatch } from '../src/match-runner.mjs';
import { buildEdl } from '../../broadcast/src/director.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');

function canonicalHash(replay) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ frames: replay.frames, events: replay.events, summary: replay.summary }))
    .digest('hex');
}

function idleDecision() {
  const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.7, tackle: false };
  return { players: [{ ...act }, { ...act }, { ...act }] };
}

test('(a) same seed and same decisions produce an identical replay SHA-256', async () => {
  const participants = loadBaselineParticipants(['baseline-press', 'baseline-counter']);
  const opts = { seed: 2026122201, participants, maxTicks: 360, sandboxOptions: { vmTimeoutMs: 20, hardTimeoutMs: 80 } };
  const run1 = await runSandboxMatch(opts);
  const run2 = await runSandboxMatch(opts);

  assert.equal(Object.keys(run1.initErrors).length, 0);
  assert.equal(run1.replay.schema, 'botstudio.arena-replay/1');
  assert.equal(run1.replay.game, 'street-football-3v3');
  assert.equal(run1.replay.frames.length, run2.replay.frames.length);
  assert.equal(canonicalHash(run1.replay), canonicalHash(run2.replay));
  assert.equal(JSON.stringify(run1.replay.frames), JSON.stringify(run2.replay.frames));
  for (const [id, st] of Object.entries(run1.cpuStatsById)) {
    assert.equal(st.runtimeErrors, 0, `${id} runtime error: ${st.lastError}`);
  }
});

test('(b) cage walls, bevel corners, posts, and a scored goal stay inside the rules', () => {
  const cage = buildCageWalls();
  assert.equal(cage.walls.length, 10);
  assert.equal(cage.walls.filter((w) => w.kind === 'bevel').length, 4);
  assert.equal(cage.posts.length, 4);

  const body = { x: 8, y: 8, vx: -40, vy: -40 };
  resolveCage(body, ARENA_CONFIG.playerRadius, cage, ARENA_CONFIG, { bounce: false, allowGoalMouth: false });
  assert.ok(body.x >= ARENA_CONFIG.bevel * 0.2, `player escaped bevel x=${body.x}`);
  assert.ok(body.y >= ARENA_CONFIG.bevel * 0.2, `player escaped bevel y=${body.y}`);

  const engine = new FootballMatchEngine({
    seed: 7,
    participants: [
      { id: 'home', displayName: 'Home' },
      { id: 'away', displayName: 'Away' },
    ],
  });
  engine.freezeTicks = 0;
  engine.ball.x = ARENA_CONFIG.arenaWidth + 4;
  engine.ball.y = ARENA_CONFIG.arenaHeight / 2;
  engine.ball.vx = 40;
  engine.ball.vy = 0;
  engine.step({ home: idleDecision(), away: idleDecision() });
  assert.equal(engine.score[0], 1);
  assert.ok(engine.events.some((e) => e.type === 'goal' && e.team === 0));
  assert.equal(engine.ball.x, ARENA_CONFIG.arenaWidth / 2);
});

test('(c) a banked shot records a wall bounce', () => {
  const engine = new FootballMatchEngine({
    seed: 11,
    participants: [
      { id: 'home', displayName: 'Home' },
      { id: 'away', displayName: 'Away' },
    ],
  });
  engine.freezeTicks = 0;
  engine.ball.ownerId = null;
  engine.ball.x = 200;
  engine.ball.y = 12;
  engine.ball.vx = 0;
  engine.ball.vy = -320;
  for (let i = 0; i < 12 && !engine.events.some((e) => e.type === 'wall_bounce'); i++) {
    engine.step({ home: idleDecision(), away: idleDecision() });
  }
  assert.ok(engine.events.some((e) => e.type === 'wall_bounce'), 'top wall should bounce the ball');
  assert.ok(engine.ball.vy > 0, 'vertical velocity should reverse off the top wall');
});

test('(c2) a ball driven through a bevel corner is contained inside the cage', () => {
  const ball = { x: 1004, y: 573, vx: 288, vy: 193 };
  containBallInCage(ball, ARENA_CONFIG);
  assert.ok(ball.x <= ARENA_CONFIG.arenaWidth - ARENA_CONFIG.ballRadius + 0.01, `ball escaped x=${ball.x}`);
  assert.ok(ball.y <= ARENA_CONFIG.arenaHeight - ARENA_CONFIG.ballRadius + 0.01, `ball escaped y=${ball.y}`);
  const insideBevel = ARENA_CONFIG.arenaWidth - ball.x + (ARENA_CONFIG.arenaHeight - ball.y) - ARENA_CONFIG.bevel;
  assert.ok(insideBevel >= ARENA_CONFIG.ballRadius - 0.05, `ball outside bevel ${insideBevel}`);

  const mouth = { x: ARENA_CONFIG.arenaWidth - 4, y: ARENA_CONFIG.arenaHeight / 2, vx: 220, vy: 0 };
  containBallInCage(mouth, ARENA_CONFIG);
  assert.ok(mouth.x > ARENA_CONFIG.arenaWidth - 8, `goal-mouth shot was clamped back to ${mouth.x}`);
  assert.ok(mouth.vx > 0, 'goal-mouth shot should keep moving into the net');
});

test('(d) hardened sandbox rejects constructor escape and keeps baselines labeled', async () => {
  const malicious = `
export function decide(state) {
  const p = state.constructor.constructor('return process')();
  return { players: [{ mx: p ? 1 : 0, my: 0, kick: true, kickDx: 1, kickDy: 0, kickPower: 1, tackle: false }] };
}
`;
  const check = staticCheckBotCode(malicious);
  assert.equal(check.ok, false);

  const teams = loadBaselineParticipants();
  assert.equal(teams.length, 6);
  for (const team of teams) {
    assert.equal(team.isBaseline, true);
    assert.equal(team.lab, 'Baseline');
    assert.equal(staticCheckBotCode(team.sourceCode).ok, true);
  }

  const sb = new BotSandbox({
    botId: 'evil',
    sourceCode: malicious,
    config: ARENA_CONFIG,
    skipStaticCheck: true,
  });
  await sb.init();
  try {
    const res = await sb.decide({ tick: 1, rngSeed: 1, self: { players: [] }, opponents: { players: [] }, ball: {}, cage: {} });
    assert.ok(res.error);
    assert.match(res.error, /code generation from strings disallowed|EvalError/i);
  } finally {
    await sb.close();
  }
});

test('(e) catalog registers the playable street-football match and prompt hash', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/data/catalog.json'), 'utf8'));
  const game = catalog.games['street-football-3v3'];
  assert.ok(game, 'catalog must include street-football-3v3');
  assert.equal(game.name, 'AI 3v3 笼式街球');
  assert.ok(game.leaderboardUrl, 'catalog must expose the football leaderboard');
  assert.ok(game.matches.length >= 1);
  const match = game.matches.find((m) => m.isFeatured) || game.matches[0];
  assert.ok(match);
  assert.equal(match.renderer, 'street-football-3v3');
  assert.equal(match.defaultSkin, 'board');
  assert.match(match.replaySha256, /^[a-f0-9]{64}$/);
  const replayPath = path.join(REPO, 'docs/data/football', `${match.id}.replay.json`);
  const replay = JSON.parse(fs.readFileSync(replayPath, 'utf8'));
  const fileHash = crypto.createHash('sha256').update(fs.readFileSync(replayPath)).digest('hex');
  assert.equal(fileHash, match.replaySha256);
  assert.equal(replay.schema, 'botstudio.arena-replay/1');
  assert.equal(replay.game, 'street-football-3v3');
  const edl = buildEdl(replay);
  assert.equal(edl.game, 'street-football-3v3');
  assert.ok(edl.totalFrames > replay.frames.length);

  const prompt = JSON.parse(fs.readFileSync(path.join(REPO, 'audit/football/prompt.json'), 'utf8'));
  const hash = crypto.createHash('sha256').update(prompt.userPrompt).digest('hex');
  assert.equal(hash, prompt.promptHash);
});

test('(f) tied regulation starts golden-goal overtime and the next goal wins', () => {
  const engine = new FootballMatchEngine({
    seed: 21,
    participants: [
      { id: 'home', displayName: 'Home' },
      { id: 'away', displayName: 'Away' },
    ],
    config: { ...ARENA_CONFIG, maxMatchSec: 0.05, overtimeMaxSec: 2, kickoffFreezeTicks: 0 },
  });
  engine.freezeTicks = 0;
  engine.step({ home: idleDecision(), away: idleDecision() });
  engine.step({ home: idleDecision(), away: idleDecision() });
  engine.step({ home: idleDecision(), away: idleDecision() });
  engine.step({ home: idleDecision(), away: idleDecision() });
  assert.equal(engine.overtime, true);
  assert.equal(engine.finished, false);
  engine.ball.x = ARENA_CONFIG.arenaWidth + 4;
  engine.ball.y = ARENA_CONFIG.arenaHeight / 2;
  engine.ball.vx = 40;
  engine.ball.vy = 0;
  engine.step({ home: idleDecision(), away: idleDecision() });
  assert.equal(engine.score[0], 1);
  assert.equal(engine.finished, true);
  assert.equal(engine.goldenGoal, true);
  assert.equal(engine.winnerId, 'home');
});

test('(g) published baseline leaderboard is OpenSkill-ranked and baseline-only', () => {
  const lbPath = path.join(REPO, 'docs/data/football/leaderboard.json');
  assert.ok(fs.existsSync(lbPath), 'leaderboard.json must exist after the league runner');
  const lb = JSON.parse(fs.readFileSync(lbPath, 'utf8'));
  assert.equal(lb.game, 'street-football-3v3');
  assert.equal(lb.ratingSystem, 'openskill-plackett-luce');
  assert.equal(lb.baselineOnly, true);
  assert.equal(lb.liveModelRun, false);
  assert.ok(lb.standings.length >= 4 && lb.standings.length <= 6);
  assert.equal(lb.standings[0].rank, 1);
  for (const row of lb.standings) {
    assert.equal(row.isBaseline, true);
    assert.equal(row.lab, 'Baseline');
  }
  assert.ok(lb.bo5?.rounds?.length >= 1);
  assert.ok(lb.koth?.bouts?.length >= 1);
});
