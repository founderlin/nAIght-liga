import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ARENA_CONFIG, FootballMatchEngine, buildCageWalls, containBallInCage, idleTeamDecision, resolveCage } from '../src/physics.mjs';
import { BotSandbox, staticCheckBotCode } from '../src/sandbox.mjs';
import { loadBaselineParticipants, runSandboxMatch, sha256 } from '../src/match-runner.mjs';
import { PHASE, decodeFootballReplay } from '../../broadcast/player/football-replay.mjs';
import { buildFootballEdl, frameForTick } from '../../broadcast/player/football-edl.mjs';
import { footballTimeline, movementLabel, sampleFootball } from '../../broadcast/player/football-timeline.mjs';
import { playerDrift } from '../../broadcast/src/sync-player.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(REPO, p), 'utf8'));
const TEAMS = [{ id: 'home', displayName: 'Home' }, { id: 'away', displayName: 'Away' }];
const idle = () => ({ home: idleTeamDecision(), away: idleTeamDecision() });

/** An engine in open play with everyone parked away from the ball. */
function openPlay(seed = 7, config = ARENA_CONFIG) {
  const engine = new FootballMatchEngine({ seed, participants: TEAMS, config });
  engine.phase = PHASE.LIVE;
  engine.players.forEach((p, i) => Object.assign(p, { x: 120 + i * 30, y: 500, vx: 0, vy: 0 }));
  return engine;
}

function scoreFor(engine, team) {
  Object.assign(engine.ball, { ownerId: null, inNet: false, x: team === 0 ? 958 : 2, y: 280, z: 0, vx: team === 0 ? 300 : -300, vy: 0, vz: 0, spin: 0 });
  engine.phase = PHASE.LIVE;
  engine.step(idle());
}

function runUntil(engine, done, limit = 1200) {
  for (let i = 0; i < limit && !done(); i++) engine.step(idle());
  assert.ok(done(), 'condition not reached');
}

test('the same seed reproduces a match exactly and another seed gives a different one', async () => {
  const participants = loadBaselineParticipants(['baseline-press', 'baseline-counter']);
  const run = (seed) => runSandboxMatch({ seed, participants, maxTicks: 900 });
  const [a, b, c] = [await run(2026122501), await run(2026122501), await run(2026122502)];
  assert.deepEqual(a.initErrors, {});
  assert.equal(a.trajectorySha256, b.trajectorySha256);
  assert.equal(JSON.stringify(a.replay.track), JSON.stringify(b.replay.track));
  assert.notEqual(a.trajectorySha256, c.trajectorySha256);
  for (const [id, st] of Object.entries(a.cpuStatsById)) assert.equal(st.runtimeErrors, 0, `${id}: ${st.lastError}`);
});

test('a game ends when one side reaches ten goals, not before', () => {
  const engine = openPlay();
  for (let n = 1; n <= 9; n++) {
    scoreFor(engine, 0);
    assert.deepEqual(engine.score, [n, 0]);
    runUntil(engine, () => engine.phase === PHASE.KICKOFF);
  }
  scoreFor(engine, 1);
  runUntil(engine, () => engine.phase === PHASE.KICKOFF);
  assert.equal(engine.finished, false);
  scoreFor(engine, 0);
  runUntil(engine, () => engine.finished);
  assert.deepEqual(engine.score, [10, 1]);
  assert.equal(engine.winnerId, 'home');
  assert.equal(engine.events.at(-1).type, 'full_time');
});

test('the time cap stops a game nobody can finish', () => {
  const engine = openPlay(3, { ...ARENA_CONFIG, maxMatchSec: 0.5 });
  runUntil(engine, () => engine.finished);
  assert.equal(engine.winnerId, null);
  assert.ok(engine.events.some((e) => e.type === 'time_cap'));
});

test('the side that conceded restarts play', () => {
  const engine = openPlay();
  scoreFor(engine, 0);
  runUntil(engine, () => engine.phase === PHASE.KICKOFF);
  assert.equal(engine.kickoffTeam, 1);
});

test('players and ball stay inside the cage, except through the goal mouth', () => {
  const cage = buildCageWalls();
  assert.equal(cage.walls.length, 10);
  assert.equal(cage.posts.length, 4);
  const { arenaWidth: W, arenaHeight: H, ballRadius: R, playerRadius, playerSprintSpeed, bevel } = ARENA_CONFIG;
  const body = { x: 60, y: 60, vx: 0, vy: 0 };
  for (let i = 0; i < 90; i++) {
    body.vx = body.vy = -playerSprintSpeed;
    body.x += body.vx / 60;
    body.y += body.vy / 60;
    resolveCage(body, playerRadius, cage, ARENA_CONFIG, { bounce: false, allowGoalMouth: false });
  }
  assert.ok((body.x + body.y - bevel) / Math.SQRT2 >= playerRadius - 0.01, 'sprinting into a corner does not get through it');

  const ball = { x: 1004, y: 573, vx: 288, vy: 193 };
  containBallInCage(ball, ARENA_CONFIG);
  assert.ok(ball.x <= W - R + 0.01 && ball.y <= H - R + 0.01);
  assert.ok(W - ball.x + (H - ball.y) - bevel >= R - 0.05, 'ball inside the bevel');

  const mouth = { x: W - 4, y: H / 2, vx: 220, vy: 0 };
  containBallInCage(mouth, ARENA_CONFIG);
  assert.ok(mouth.x > W - 8 && mouth.vx > 0, 'a shot on goal keeps going');
});

test('a ball off the wall bounces back and is recorded', () => {
  const engine = openPlay(11);
  Object.assign(engine.ball, { ownerId: null, x: 480, y: 14, vx: 0, vy: -320 });
  runUntil(engine, () => engine.events.some((e) => e.type === 'wall_bounce'), 12);
  assert.ok(engine.ball.vy > 0);
});

test('ground, curled and lofted kicks fly differently', () => {
  const fly = (kick) => {
    const engine = openPlay(5);
    const p = engine.players[0];
    Object.assign(p, { x: 200, y: 280 });
    engine._give(p);
    const decision = idle();
    Object.assign(decision.home.players[0], { kick: true, kickDx: 1, kickDy: 0, kickPower: 0.6, ...kick });
    engine.step(decision);
    const start = engine.events.at(-1);
    const heading = () => Math.atan2(engine.ball.vy, engine.ball.vx);
    const h0 = heading();
    let top = 0;
    for (let i = 0; i < 30; i++) {
      engine.step(idle());
      top = Math.max(top, engine.ball.z);
    }
    return { style: start.style, top, bend: Math.abs(heading() - h0) };
  };
  const ground = fly({});
  const curve = fly({ kickCurl: 1 });
  const lob = fly({ kickLoft: 0.8 });
  assert.deepEqual([ground.style, curve.style, lob.style], ['ground', 'curve', 'lob']);
  assert.equal(ground.top, 0);
  assert.ok(ground.bend < 0.01, `ground pass bent ${ground.bend}`);
  assert.ok(curve.bend > 0.2, `curled pass bent only ${curve.bend}`);
  assert.ok(lob.top > ARENA_CONFIG.controlHeight, `lob reached only ${lob.top}`);
});

test('a slide commits the player and a won slide knocks the ball loose', () => {
  let won = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const engine = openPlay(seed);
    const [carrier] = engine.teamPlayers(1);
    const [slider] = engine.teamPlayers(0);
    Object.assign(carrier, { x: 500, y: 280 });
    Object.assign(slider, { x: 440, y: 280 });
    engine._give(carrier);
    engine.ownedSince = 999;
    const decision = idle();
    Object.assign(decision.home.players[0], { mx: 1, my: 0, slide: true });
    engine.step(decision);
    assert.ok(slider.slide > 0);
    runUntil(engine, () => slider.slide === 0, 60);
    assert.ok(slider.down > 0, 'has to get up again');
    const hit = engine.events.find((e) => e.type === 'slide_tackle');
    if (hit) {
      won += 1;
      assert.equal(hit.victimId, carrier.id);
    }
  }
  assert.ok(won > 4 && won < 20, `won ${won} of 20`);
});

test('a standing tackle can take the ball', () => {
  let won = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const engine = openPlay(seed);
    const [carrier] = engine.teamPlayers(1);
    const [tackler] = engine.teamPlayers(0);
    Object.assign(carrier, { x: 500, y: 280 });
    Object.assign(tackler, { x: 472, y: 280 });
    engine._give(carrier);
    engine.ownedSince = 999;
    const decision = idle();
    decision.home.players[0].tackle = true;
    engine.step(decision);
    if (engine.events.some((e) => e.type === 'steal')) {
      won += 1;
      assert.equal(engine.ball.ownerId, tackler.id);
    }
  }
  assert.ok(won > 2 && won < 18, `won ${won} of 20`);
});

test('the sandbox blocks escapes and every bundled team is labelled a baseline', async () => {
  const malicious = `export function decide(state) {
    const p = state.constructor.constructor('return process')();
    return { players: [{ mx: p ? 1 : 0, my: 0 }] };
  }`;
  assert.equal(staticCheckBotCode(malicious).ok, false);
  const teams = loadBaselineParticipants();
  assert.equal(teams.length, 6);
  for (const t of teams) {
    assert.equal(t.isBaseline, true);
    assert.equal(t.lab, 'Baseline');
    assert.equal(staticCheckBotCode(t.sourceCode).ok, true);
  }
  const sb = new BotSandbox({ botId: 'evil', sourceCode: malicious, config: ARENA_CONFIG, skipStaticCheck: true });
  await sb.init();
  try {
    const res = await sb.decide({ tick: 1, rngSeed: 1, self: { players: [] }, opponents: { players: [] }, ball: {}, cage: {} });
    assert.match(res.error, /code generation from strings disallowed|EvalError/i);
  } finally {
    await sb.close();
  }
});

test('the compact track decodes to exactly what the engine recorded', () => {
  const engine = openPlay(9);
  const decision = idle();
  Object.assign(decision.home.players[1], { mx: 1, my: -0.4, sprint: true, intent: '前插' });
  Object.assign(engine.ball, { x: 300, y: 200, vx: 260, vy: 120, vz: 90 });
  for (let i = 0; i < 400; i++) engine.step(decision);
  const { frames } = decodeFootballReplay(engine.exportReplay());
  assert.equal(frames.length, engine.rows.length);
  engine.rows.forEach((row, i) => {
    const f = frames[i];
    assert.deepEqual([f.phase, f.ball.x, f.ball.y, f.ball.z], [row[1], row[2] / 10, row[3] / 10, row[4] / 10]);
    f.players.forEach((p, k) => assert.deepEqual([p.x, p.y, p.a, p.flags], [row[6 + k * 6] / 10, row[7 + k * 6] / 10, row[8 + k * 6] / 100, row[10 + k * 6]]));
  });
  assert.equal(frames.at(-1).players[1].intent, '前插');
});

test('published games: every tie is five games to ten, sides swap, files match their hashes', () => {
  const game = readJson('docs/data/catalog.json').games['street-football-3v3'];
  const byId = new Map(game.matches.map((m) => [m.id, m]));
  assert.ok(byId.has(game.featuredMatchId));
  assert.equal(game.series.length, 21);
  assert.equal(game.matches.length, 105);
  for (const s of game.series) {
    assert.equal(s.gameIds.length, 5);
    const wins = { [s.homeId]: 0, [s.awayId]: 0 };
    s.gameIds.forEach((id, i) => {
      const m = byId.get(id);
      assert.equal(Math.max(...m.score), 10, id);
      assert.ok(Math.min(...m.score) < 10, id);
      assert.equal(m.homeId, i % 2 ? s.awayId : s.homeId, `${id} side`);
      assert.equal(m.winnerId, m.score[0] === 10 ? m.homeId : m.awayId);
      wins[m.winnerId] += 1;
    });
    assert.deepEqual(s.wins, [wins[s.homeId], wins[s.awayId]]);
    assert.equal(s.winnerId, wins[s.homeId] > 2 ? s.homeId : s.awayId);
  }
  assert.equal(new Set(game.matches.map((m) => m.seed)).size, 105);
  for (const m of game.matches) {
    const file = fs.readFileSync(path.join(REPO, 'docs', m.replayUrl));
    assert.equal(sha256(file), m.replaySha256, m.id);
    assert.equal(JSON.parse(file).meta.trajectorySha256, m.trajectorySha256, m.id);
  }
  const onDisk = fs.readdirSync(path.join(REPO, 'docs/data/football')).filter((f) => f.endsWith('.replay.json'));
  assert.equal(onDisk.length, 105, 'no leftover replays');
});

test('the leaderboard and prompt are baseline-only and match what is published', () => {
  const lb = readJson('docs/data/football/leaderboard.json');
  assert.equal(lb.baselineOnly, true);
  assert.equal(lb.liveModelRun, false);
  assert.equal(lb.standings.length, 6);
  for (const row of lb.standings) {
    assert.equal(row.isBaseline, true);
    assert.equal(row.wins + row.losses, 5);
    assert.equal(row.gamesWon + row.gamesLost, 25);
  }
  const source = new Map(loadBaselineParticipants().map((t) => [t.id, t.codeSha256]));
  for (const card of readJson('docs/data/football/bots/code_cards.json').cards) assert.equal(card.codeSha256, source.get(card.id));
  const prompt = readJson('audit/football/prompt.json');
  assert.equal(sha256(prompt.userPrompt), prompt.promptHash);
});

test('the broadcast cut covers the whole game once and replays every goal', () => {
  const game = readJson('docs/data/catalog.json').games['street-football-3v3'];
  const replay = readJson(`docs/${game.matches.find((m) => m.id === game.featuredMatchId).replayUrl}`);
  const goals = replay.events.filter((e) => e.type === 'goal');
  const cut = buildFootballEdl(replay);
  const plain = buildFootballEdl(replay, { replays: false });
  assert.equal(cut.segments.filter((s) => s.act === 'goal_replay').length, goals.length);
  assert.equal(plain.segments.filter((s) => s.act === 'goal_replay').length, 0);
  for (const edl of [cut, plain]) {
    let frame = 0;
    let tick = 1;
    for (const s of edl.segments) {
      assert.equal(s.startFrame, frame);
      frame = s.endFrame;
      if (s.act !== 'full_realtime') continue;
      assert.equal(s.sourceStartTick, tick);
      tick = s.sourceEndTick + 1;
    }
    assert.equal(frame, edl.totalFrames);
    assert.equal(tick - 1, replay.track.lastTick);
  }
  assert.ok(goals.every((g) => frameForTick(cut, g.tick) > 0));
});

test('walking, running, sprinting and every ball action show up in a published game', () => {
  const game = readJson('docs/data/catalog.json').games['street-football-3v3'];
  const seen = new Set();
  for (const m of game.matches.slice(0, 5)) {
    const tl = footballTimeline(readJson(`docs/${m.replayUrl}`));
    for (let tick = 1; tick < tl.frames.at(-1).tick; tick += 5) {
      const s = sampleFootball(tl, tick);
      s.players.forEach((_, i) => seen.add(movementLabel(tl, s, i)));
    }
  }
  for (const label of ['走动', '跑动', '冲刺', '铲球', '射门', '抢断', '地面传球', '弧线传球']) assert.ok(seen.has(label), `${label} never shown; saw ${[...seen].join(' ')}`);
});

test('docs/player is an exact copy of broadcast/player', () => {
  assert.deepEqual(playerDrift(), { stale: [], extra: [] });
});
