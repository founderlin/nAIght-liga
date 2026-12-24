import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ARENA_CONFIG, FootballMatchEngine, LIVE_RULES, buildCageWalls, containBallInCage, idleTeamDecision, resolveCage } from '../src/physics.mjs';
import { BotSandbox, staticCheckBotCode } from '../src/sandbox.mjs';
import { runSandboxMatch } from '../src/match-runner.mjs';
import { historicalDemo, participantsFor } from '../src/strategies.mjs';
import { PHASE, decodeFootballReplay } from '../../broadcast/player/football-replay.mjs';
import { buildFootballEdl, frameForTick } from '../../broadcast/player/football-edl.mjs';
import { footballTimeline, movementLabel, sampleFootball, eventLabelEn, intentLabelEn } from '../../broadcast/player/football-timeline.mjs';
import { playerDrift } from '../../broadcast/src/sync-player.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(REPO, p), 'utf8'));
const TEAMS = [{ id: 'home', displayName: 'Home' }, { id: 'away', displayName: 'Away' }];
const idle = () => ({ home: idleTeamDecision(), away: idleTeamDecision() });
const DEMO = 'docs/data/demo/match.replay.json';
/** The two archived programs behind the published demo recording, in their seats. */
function demoParticipants() {
  const { strategies } = historicalDemo();
  return participantsFor(strategies).map((p, i) => ({ ...p, sourceCode: strategies[i].sourceCode }));
}

/** An engine in open play with each side parked in its own half, away from the ball. */
function openPlay(seed = 7, config = ARENA_CONFIG, rulesVersion = LIVE_RULES) {
  const engine = new FootballMatchEngine({ seed, participants: TEAMS, config, rulesVersion });
  engine.phase = PHASE.LIVE;
  engine.players.forEach((p) => Object.assign(p, { x: (p.team === 0 ? 120 : 720) + p.slot * 40, y: 500, vx: 0, vy: 0 }));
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
  const participants = demoParticipants();
  const run = (seed) => runSandboxMatch({ seed, participants, maxTicks: 900 });
  const [a, b, c] = [await run(2026122501), await run(2026122501), await run(2026122502)];
  assert.deepEqual(a.initErrors, {});
  assert.equal(a.trajectorySha256, b.trajectorySha256);
  assert.equal(JSON.stringify(a.replay.track), JSON.stringify(b.replay.track));
  assert.notEqual(a.trajectorySha256, c.trajectorySha256);
  for (const [id, st] of Object.entries(a.cpuStatsById)) assert.equal(st.runtimeErrors, 0, `${id}: ${st.lastError}`);
});

test('a game ends when one side reaches ten goals, not before', () => {
  const engine = openPlay(7, { ...ARENA_CONFIG, scoreToWin: 10, maxMatchSec: 900 });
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

test('the time cap stops a game nobody can finish, and a tie goes to overtime', () => {
  const leader = openPlay(3, { ...ARENA_CONFIG, maxMatchSec: 0.5 });
  scoreFor(leader, 0);
  runUntil(leader, () => leader.phase === PHASE.KICKOFF);
  runUntil(leader, () => leader.finished);
  assert.equal(leader.finishReason, 'time_cap');
  assert.equal(leader.winnerId, 'home');

  const tied = openPlay(3, { ...ARENA_CONFIG, maxMatchSec: 0.5, overtimeSec: 0.5 });
  runUntil(tied, () => tied.finished);
  assert.equal(tied.finishReason, 'overtime_draw');
  assert.equal(tied.winnerId, null);
  assert.deepEqual(tied.events.filter((e) => e.type === 'overtime' || e.type === 'overtime_draw').map((e) => e.type), ['overtime', 'overtime_draw']);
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
    const carrier = engine.teamPlayers(1)[1];
    const slider = engine.teamPlayers(0)[1];
    Object.assign(carrier, { x: 500, y: 280 });
    Object.assign(slider, { x: 440, y: 280 });
    engine._give(carrier);
    engine.ownedSince = 999;
    const decision = idle();
    Object.assign(decision.home.players[1], { mx: 1, my: 0, slide: true });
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
    const carrier = engine.teamPlayers(1)[1];
    const tackler = engine.teamPlayers(0)[1];
    Object.assign(carrier, { x: 500, y: 280 });
    Object.assign(tackler, { x: 472, y: 280 });
    engine._give(carrier);
    engine.ownedSince = 999;
    const decision = idle();
    decision.home.players[1].tackle = true;
    engine.step(decision);
    if (engine.events.some((e) => e.type === 'steal')) {
      won += 1;
      assert.equal(engine.ball.ownerId, tackler.id);
    }
  }
  assert.ok(won > 2 && won < 18, `won ${won} of 20`);
});

test('the sandbox blocks escapes and the archived demo programs pass the static check', async () => {
  const malicious = `export function decide(state) {
    const p = state.constructor.constructor('return process')();
    return { players: [{ mx: p ? 1 : 0, my: 0 }] };
  }`;
  assert.equal(staticCheckBotCode(malicious).ok, false);
  const { strategies } = historicalDemo();
  assert.equal(strategies.length, 2);
  for (const bot of strategies) assert.equal(staticCheckBotCode(bot.sourceCode).ok, true, bot.id);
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

test('the broadcast cut covers the whole game once and replays every goal', () => {
  const replay = readJson(DEMO);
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

test('walking, running, sprinting and ball actions show up in the demo recording', () => {
  const seen = new Set();
  const english = new Set();
  const tl = footballTimeline(readJson(DEMO));
  for (let tick = 1; tick < tl.frames.at(-1).tick; tick += 5) {
    const s = sampleFootball(tl, tick);
    s.players.forEach((_, i) => {
      seen.add(movementLabel(tl, s, i));
      english.add(movementLabel(tl, s, i, 'en'));
    });
  }
  for (const label of ['走动', '跑动', '冲刺', '带球跑', '射门', '抢断', '地面传球', '封堵', '扑救']) {
    assert.ok(seen.has(label), `${label} never shown; saw ${[...seen].join(' ')}`);
  }
  assert.ok([...english].some((label) => /Running|Sprinting|Dribbling|Moving/.test(label)), `English labels missing; saw ${[...english].join(' ')}`);
});

test('docs/player is an exact copy of broadcast/player', () => {
  assert.deepEqual(playerDrift(), { stale: [], extra: [] });
});

test('the old spectator stack is gone from docs', () => {
  for (const rel of ['docs/app.mjs', 'docs/styles.css', 'docs/app']) {
    assert.equal(fs.existsSync(path.join(REPO, rel)), false, rel);
  }
});

test('the retired /2 season, its recordings and its tools are gone', () => {
  for (const rel of [
    'docs/data/football', 'docs/data/catalog.json', 'docs/data/audit', 'docs/data/football-pk/catalog.json', 'docs/data/football-pk/leaderboard.json',
    'audit/football/prompt.json', 'football/src/league-runner.mjs', 'football/src/verify-published.mjs',
    'football/src/export-public-audit.mjs', 'football/src/extract-code-cards.mjs', 'football/bots/manifest.json',
  ]) {
    assert.equal(fs.existsSync(path.join(REPO, rel)), false, rel);
  }
  assert.deepEqual(fs.readdirSync(path.join(REPO, 'football/bots')).filter((f) => f.startsWith('baseline-')), []);
  assert.equal(fs.readdirSync(path.join(REPO, 'docs/data/football-pk')).filter((f) => f.endsWith('.replay.json')).length, 0);
  assert.equal(fs.existsSync(path.join(REPO, 'docs/data/football-pk/bots/code_cards.json')), true, 'the archived demo programs stay');
});

test('carrying the ball over the line scores under the live rules', () => {
  const engine = openPlay(4, ARENA_CONFIG, LIVE_RULES);
  // A keeper may not leave its own half, so a midfielder carries the ball over the line.
  const carrier = engine.players[1];
  Object.assign(carrier, { x: 958, y: 280, vx: 180, vy: 0, facing: 0 });
  engine._give(carrier);
  Object.assign(engine.ball, { x: 958, y: 280, z: 0, vx: 180, vy: 0, vz: 0 });
  engine.step(idle());
  assert.deepEqual(engine.score, [1, 0]);
  assert.equal(engine.events.at(-1).type, 'goal');
  assert.equal(engine.events.at(-1).carried, true);
  assert.equal(engine.ball.ownerId, null);
  assert.equal(engine.computeMatchStats()[0].shotsOnTarget, 0);
});

test('live rules put the keeper in goal and keep that role after kickoff', () => {
  const engine = new FootballMatchEngine({ seed: 11, participants: TEAMS, rulesVersion: LIVE_RULES });
  assert.deepEqual(engine.players.filter((p) => p.team === 0).map((p) => p.role), ['keeper', 'midfielder', 'forward']);
  const homeKeeper = engine.players[0];
  const awayKeeper = engine.players[3];
  assert.ok(homeKeeper.x < 80, `home keeper started at ${homeKeeper.x}`);
  assert.ok(awayKeeper.x > 880, `away keeper started at ${awayKeeper.x}`);
  const state = engine.buildWorldState('home');
  assert.equal(state.self.players[0].role, 'keeper');
  engine.phase = PHASE.LIVE;
  engine.step(idle());
  assert.equal(engine.players[0].role, 'keeper');
});

test('live carried goals cover both ends, the line, the post, the bar, own goals and reset', () => {
  const carryAt = (team, x, y = 280, z = 0, vx = team === 0 ? 180 : -180) => {
    const engine = openPlay(4, ARENA_CONFIG, LIVE_RULES);
    const carrier = engine.players[team === 0 ? 1 : 4];
    const facing = vx === 0 ? (team === 0 ? 0 : Math.PI) : (vx > 0 ? 0 : Math.PI);
    Object.assign(carrier, { x, y, vx, vy: 0, facing });
    engine._give(carrier);
    Object.assign(engine.ball, { x, y, z, vx, vy: 0, vz: 0 });
    engine.step(idle());
    return engine;
  };
  const right = carryAt(0, 958);
  assert.deepEqual(right.score, [1, 0]);
  assert.equal(right.events.filter((e) => e.type === 'goal').length, 1);
  const left = carryAt(1, 2);
  assert.deepEqual(left.score, [0, 1]);
  const onLine = openPlay(4, ARENA_CONFIG, LIVE_RULES);
  Object.assign(onLine.ball, { ownerId: null, inNet: false, x: 960, y: 280, z: 0, vx: 0, vy: 0, vz: 0 });
  onLine.step(idle());
  assert.equal(onLine.ball.x, 960);
  assert.deepEqual(onLine.score, [0, 0]);
  const post = carryAt(0, 958, 280 + ARENA_CONFIG.goalHalf + 8);
  assert.deepEqual(post.score, [0, 0]);
  const over = openPlay(4, ARENA_CONFIG, LIVE_RULES);
  Object.assign(over.ball, { ownerId: null, inNet: false, x: 961, y: 280, z: ARENA_CONFIG.goalHeight + 2, vx: 300, vy: 0, vz: 0 });
  over.step(idle());
  assert.deepEqual(over.score, [0, 0]);
  const own = carryAt(0, 2, 280, 0, -180);
  assert.deepEqual(own.score, [0, 1]);
  assert.equal(own.events.at(-1).ownGoal, true);
  runUntil(right, () => right.phase === PHASE.KICKOFF);
  assert.equal(right.ball.x, 480);
  assert.equal(right.ball.y, 280);
  assert.equal(right.ball.ownerId, null);
  const before = right.score[0];
  right.step(idle());
  assert.equal(right.score[0], before);
});

test('absolute live ticks keep gait phase moving after the old four-second window', () => {
  const frames = Array.from({ length: 180 }, (_, i) => {
    const tick = 240 + i * 2;
    return {
      tick, t: tick / 60, phase: PHASE.LIVE, score: [0, 0],
      ball: { x: 300 + i, y: 280, z: 0, owner: 'azure#1' },
      players: Array.from({ length: 6 }, (_, p) => ({
        id: `${p < 3 ? 'azure' : 'amber'}#${p % 3}`, team: p < 3 ? 0 : 1, slot: p % 3,
        x: 200 + i * 2 + p, y: 260 + p * 8, a: 0, stamina: 1, flags: 0, intent: '', hasBall: p === 1,
      })),
    };
  });
  const replay = {
    schema: 'botstudio.arena-replay/1', game: 'street-football-3v3',
    meta: { matchId: 'live_phase', tickRate: 60, arena: { width: 960, height: 560, bevel: 48, goalHalf: 62, goalHeight: 54 }, score: [0, 0] },
    participants: [{ id: 'azure', displayName: 'Azure', colorHex: '#1675FA' }, { id: 'amber', displayName: 'Amber', colorHex: '#FF671C' }],
    track: { step: 2, lastTick: frames.at(-1).tick },
    frames, events: [], summary: { score: [0, 0] },
  };
  const tl = footballTimeline(replay);
  const early = sampleFootball(tl, 260);
  const late = sampleFootball(tl, 500);
  assert.ok(late.players[1].x > early.players[1].x);
  assert.ok(tl.players[1].phase.at(-1) > tl.players[1].phase[10]);
  assert.ok(tl.rollX.at(-1) > tl.rollX[10]);
  assert.equal(sampleFootball(tl, 500).tick, 500);
});

test('a shot on the newest live frame does not read a missing future sample', () => {
  const frames = [1, 3].map((tick) => ({
    tick, t: tick / 60, phase: PHASE.LIVE, score: [0, 0],
    ball: { x: 400 + tick, y: 280, z: 0, owner: tick === 1 ? 'home#1' : null },
    players: Array.from({ length: 6 }, (_, i) => ({
      id: `${i < 3 ? 'home' : 'away'}#${i % 3}`, team: i < 3 ? 0 : 1, slot: i % 3,
      x: 200 + i * 40, y: 280, a: 0, stamina: 1, flags: 0, intent: '', hasBall: i === 1 && tick === 1,
    })),
  }));
  const replay = {
    schema: 'botstudio.arena-replay/1', game: 'street-football-3v3',
    meta: { tickRate: 60, arena: { width: 960, height: 560, bevel: 48, goalHalf: 62, goalHeight: 54 }, score: [0, 0] },
    participants: [{ id: 'home', displayName: 'Home', colorHex: '#1675FA' }, { id: 'away', displayName: 'Away', colorHex: '#FF671C' }],
    track: { step: 2, lastTick: 3 },
    frames,
    events: [{ tick: 3, t: 0.05, type: 'shot', playerId: 'home#1', style: 'ground' }],
    summary: { score: [0, 0] },
  };
  const tl = footballTimeline(replay);
  assert.equal(tl.flights.length, 1);
  assert.equal(tl.flights[0].to, tl.count - 1);
  assert.doesNotThrow(() => sampleFootball(tl, 3));
});

test('brick headpieces keep a local slot so keeper kits can build', () => {
  const src = fs.readFileSync(path.join(REPO, 'broadcast/player/brick-player.mjs'), 'utf8');
  const head = src.slice(src.indexOf('function headpiece'), src.indexOf('function clampHand'));
  assert.match(head, /const team=Number\(index>=3\),slot=index%3/);
  assert.match(head, /slot===1/);
});

test('published event names stay in English and EDL subtitles follow the recording source', () => {
  const demo = readJson(DEMO);
  const types = new Set(demo.events.map((e) => e.type));
  for (const type of types) {
    const label = eventLabelEn({ type });
    assert.notEqual(label, type, type);
    assert.match(label, /^[A-Za-z][A-Za-z -]*$/);
  }
  const withSource = (source) => ({ ...demo, meta: { ...demo.meta, source } });
  assert.equal(buildFootballEdl(demo).subtitle, 'Historical demo recording');
  assert.equal(buildFootballEdl(withSource('evaluation')).subtitle, 'Evaluation match recording');
  assert.equal(buildFootballEdl(withSource('generated-strategy')).subtitle, 'Generated-strategy recording');
  assert.equal(buildFootballEdl(withSource('live-model')).subtitle, 'Live model match');
  assert.equal(buildFootballEdl(withSource('mock')).subtitle, 'Mock match recording');
  const unlabelled = { ...demo, meta: { ...demo.meta, source: undefined }, participants: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }] };
  assert.equal(buildFootballEdl(unlabelled).subtitle, 'Match recording');
  const tl = footballTimeline(demo);
  assert.ok(tl.labels.length > 0);
  assert.ok(tl.labels.every((label) => /^[A-Za-z][A-Za-z -]*$/.test(label.text)), tl.labels.map((label) => label.text).join(' | '));
  for (const intent of demo.track.intents.filter(Boolean)) {
    const label = intentLabelEn(intent);
    assert.match(label, /^[A-Za-z][A-Za-z -]*$/, intent);
  }
});

test('the 3D stage reuses a scene when match, kits and roles stay the same', () => {
  const src = fs.readFileSync(path.join(REPO, 'broadcast/player/football-3d.mjs'), 'utf8');
  assert.match(src, /_sceneKey\(tl\)/);
  assert.match(src, /if \(this\.scene && this\.sceneKey === key\) return;/);
  assert.match(src, /this\.sceneBuilds \+= 1;/);
  const kits = fs.readFileSync(path.join(REPO, 'broadcast/player/brick-player.mjs'), 'utf8');
  assert.match(kits, /palette/);
  assert.match(src, /teams\[p\.team\]\.colorHex/);
});
