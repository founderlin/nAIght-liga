import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASE, decodeFootballReplay } from '../../broadcast/player/football-replay.mjs';
import { LIVE_RULES, RUNTIME_ERROR_LIMIT, FootballMatchEngine, matchConfig } from '../src/physics.mjs';
import { runSandboxMatch } from '../src/match-runner.mjs';
import { playPK } from '../src/run-pk.mjs';
import { historicalDemo, loadEvaluation, participantsFor } from '../src/strategies.mjs';
import { PROMPT_HASH, SYSTEM_PROMPT_HASH, sha256 } from '../src/evaluation.mjs';
import { LiveMatchController } from '../src/live-server.mjs';
import { generateBatch } from '../src/generate-bots.mjs';

function lastTick(score) {
  const engine = new FootballMatchEngine({ seed: 5, participants: [{ id: 'blue' }, { id: 'orange' }] });
  engine.clockTicks = 3599;
  engine.phase = PHASE.LIVE;
  engine.score = score;
  return engine;
}
function crossLine(engine) {
  Object.assign(engine.ball, { ownerId: null, inNet: false, x: 958, y: 280, vx: 300, vy: 0, z: 0, vz: 0 });
  engine.step();
}

test('single-match rules resolve regulation on the exact last playable tick', () => {
  for (const scoreToWin of [2, 5, 10]) for (const maxMatchSec of [60, 180, 300]) {
    const cfg = matchConfig({ scoreToWin, maxMatchSec });
    assert.deepEqual([cfg.scoreToWin, cfg.maxMatchSec, cfg.overtimeSec], [scoreToWin, maxMatchSec, 60]);
  }
  const engine = lastTick([0, 0]);
  crossLine(engine);
  assert.equal(engine.finishReason, 'time_cap');
  assert.equal(engine.winnerId, 'blue');
  assert.deepEqual(engine.events.slice(-2).map((e) => [e.t, e.type]), [[60, 'goal'], [60, 'time_cap']]);
  const target = lastTick([1, 0]);
  crossLine(target);
  while (!target.finished && target.tick < 500) target.step();
  assert.equal(target.finishReason, 'full_time');
  assert.equal(target.timeSec, 60);
  assert.equal(target.isOvertime, false);
});

test('a last-tick equalizer starts extra time; a goal at +60 wins instead of drawing', () => {
  const engine = lastTick([0, 1]);
  crossLine(engine);
  assert.equal(engine.events.at(-1).type, 'overtime');
  while (engine.phase !== PHASE.LIVE && engine.tick < 500) engine.step();
  const state = engine.buildWorldState('blue');
  assert.deepEqual([state.timeSec, state.isOvertime, state.remainingSec, state.maxMatchSec, state.overtimeSec], [60, true, 60, 60, 60]);
  engine.clockTicks = 7199;
  crossLine(engine);
  assert.equal(engine.events.at(-2).golden, true);
  assert.equal(engine.winnerId, 'blue');
  assert.equal(engine.finishReason, 'golden_goal');
  assert.equal(engine.timeSec, 120);
  assert.equal(engine.exportReplay().summary.finishReason, 'golden_goal');
});

test('CLI plays one reproducible /4 demo from the original sources and rejects legacy options', async () => {
  const { text, summary } = await playPK([]);
  const demo = JSON.parse(fs.readFileSync(new URL('../../docs/data/demo/match.replay.json', import.meta.url)));
  assert.equal(summary.rulesVersion, LIVE_RULES);
  assert.equal(summary.source, 'historical-demo');
  assert.deepEqual(summary.participants.map((p) => p.evalMode), ['Z1-SyntaxFix', 'Z0']);
  assert.deepEqual(JSON.parse(text), demo);
  assert.equal(demo.meta.keeperOwnHalf, true);
  for (const frame of decodeFootballReplay(demo).frames) {
    assert.ok(frame.players[0].x <= 480 && frame.players[3].x >= 480, `keeper left its half at tick ${frame.tick}`);
  }
  assert.ok(summary.matchStats.every((s) => Number.isInteger(s.interceptions) && s.shotsOnTarget <= s.shots));
  for (const args of [['--games', '5'], ['--publish-preview', 'x'], ['--score-to-win', '7'], ['--max-match-sec', '30']]) {
    await assert.rejects(playPK(args));
  }
  assert.throws(() => loadEvaluation(fileURLToPath(new URL('../bots/llm/', import.meta.url))), /complete successful/);
});

test('simultaneous kickoff is idempotent, mirror seats are independent, failed rematch is reversible', async (t) => {
  const ctrl = new LiveMatchController();
  t.after(async () => { ctrl.stopLoops(); await ctrl.closePool(); });
  const model = historicalDemo().strategies[0].id;
  const body = { action: 'kickoff', requestId: 'a', revision: 0, config: { assignments: { team: [model, model] } } };
  const [first, duplicate, stale] = await Promise.all([ctrl.control(body), ctrl.control(body), ctrl.control({ ...body, requestId: 'b' })]);
  ctrl.stopLoops();
  assert.equal(first.ok, true);
  assert.equal(ctrl.revision, 1);
  assert.deepEqual(first, duplicate);
  assert.equal(stale.error, 'revision_conflict');
  const { engine, pool, matchId } = ctrl;
  assert.equal(new Set(engine.players.map((p) => p.id)).size, 6);
  assert.equal(new Set(pool.sandboxes.values()).size, 2);
  assert.deepEqual(engine.participants.map((p) => p.modelId), [model, model]);
  assert.ok(engine.participants.every((p) => !p.isBaseline && p.codeSha256 && !p.sourceCode));
  for (let i = 0; i < 63; i++) await ctrl.tickPhysics();
  assert.deepEqual(ctrl.getDeltaPayload().controllers.map((c) => c.calls), [9, 9]);
  ctrl.beginRematch();
  ctrl.strategyById.set(model, { ...ctrl.strategyById.get(model), sourceCode: 'export function decide( {' });
  const failed = await ctrl.control({ action: 'startRematch', requestId: 'c', revision: 1, matchId, config: body.config });
  assert.equal(failed.error, 'strategy_init_failed');
  assert.equal(ctrl.pool, pool);
  assert.equal(ctrl.engine, engine);
  assert.equal(ctrl.matchId, matchId);
  assert.equal(ctrl.history.length, 0);
  ctrl.cancelRematch();
  ctrl.resume();
  ctrl.stopLoops();
  await ctrl.tickPhysics();
  assert.equal(engine.tick, 64);
});

test('one local mock batch feeds both official entry points; edits and failed generation block kickoff', async (t) => {
  const root = fileURLToPath(new URL('../replays/', import.meta.url));
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'integration-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const outDir = path.join(dir, 'success');
  const source = 'export function decide() { return { players: [0,1,2].map(() => ({mx:0,my:0})) }; }';
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: source } }] });
  };
  const models = ['mock/idle'];
  const manifest = await generateBatch({ models, fetchImpl, outDir });
  assert.equal(manifest.status, 'complete');
  const ctrl = new LiveMatchController({ botsDir: outDir, archiveDir: dir });
  assert.equal(ctrl.mode, 'evaluation');
  const { summary } = await playPK(['--bots-dir', outDir, '--home', 'idle', '--away', 'idle']);
  assert.equal(summary.source, 'evaluation');
  assert.equal(summary.finishReason, 'overtime_draw');
  assert.equal(summary.winnerId, null);
  assert.deepEqual(summary.participants.map((p) => p.batchId), [manifest.batchId, manifest.batchId]);
  assert.equal(calls, 1);
  fs.appendFileSync(path.join(outDir, 'idle.mjs'), '// changed');
  await assert.rejects(playPK(['--bots-dir', outDir]), /hash mismatch/i);
  const bad = path.join(dir, 'failure');
  await generateBatch({ models, outDir: bad, fetchImpl: async () => new Response(null, { status: 400 }) });
  await assert.rejects(playPK(['--bots-dir', bad]), /complete successful/);
  assert.throws(() => new LiveMatchController({ botsDir: bad }), /complete successful/);
  assert.deepEqual(fs.readdirSync(bad).filter((f) => f.includes('replay') || f.includes('summary')), []);
});
const IDLE_SOURCE = 'export function decide() { return { players: [0,1,2].map(() => ({ mx: 0, my: 0 })) }; }';
const alwaysFails = 'export function decide() { throw new Error("broken"); }';
const failsThenRecovers = (failures) => `let n = 0;
export function decide() { if (++n <= ${failures}) throw new Error("broken"); return { players: [0,1,2].map(() => ({ mx: 0, my: 0 })) }; }`;

function liveEngine(rulesVersion = LIVE_RULES) {
  const engine = new FootballMatchEngine({ seed: 3, participants: [{ id: 'blue' }, { id: 'orange' }], rulesVersion });
  while (engine.phase === PHASE.KICKOFF) engine.step({});
  Object.assign(engine.ball, { x: 480, y: 70, vx: 0, vy: 0, z: 0, vz: 0 });
  return engine;
}

test('the retired /2 and /3 rules are no longer accepted', () => {
  for (const rulesVersion of ['street-football-3v3/2', 'street-football-3v3/3']) {
    assert.throws(() => new FootballMatchEngine({ seed: 1, participants: [{ id: 'a' }, { id: 'b' }], rulesVersion }), /Unknown rules version/);
  }
});

test('a keeper cannot leave its own half by running, sliding, carrying or being pushed', () => {
  for (const team of [0, 1]) {
    const id = team === 0 ? 'blue' : 'orange';
    const dir = team === 0 ? 1 : -1;
    const keeper = (engine) => engine.players[team * 3];
    const hold = (engine) => (team === 0 ? keeper(engine).x <= 480 : keeper(engine).x >= 480);

    const runner = liveEngine();
    for (let i = 0; i < 360; i++) {
      runner.step({ [id]: { players: [{ mx: dir, my: 0, sprint: true }, { mx: 0, my: 0 }, { mx: 0, my: 0 }] } });
      assert.ok(hold(runner), `keeper ran past halfway at tick ${runner.tick}`);
    }
    assert.equal(keeper(runner).x, 480);
    assert.equal(keeper(runner).vx, 0);

    const slider = liveEngine();
    Object.assign(keeper(slider), { x: 470, y: 280 });
    // Kickoff leaves a 60-tick slide cooldown, so the slide starts on the tick after that.
    for (let i = 0; i < 140; i++) {
      slider.step({ [id]: { players: [{ mx: dir, my: 0, slide: i === 60 }, { mx: 0, my: 0 }, { mx: 0, my: 0 }] } });
      assert.ok(hold(slider));
    }
    assert.ok(slider.events.some((e) => e.type === 'slide' && e.playerId === keeper(slider).id));
    assert.equal(keeper(slider).x, 480);

    const carrier = liveEngine();
    Object.assign(keeper(carrier), { x: 478, y: 280, vx: dir * 120, facing: team === 0 ? 0 : Math.PI });
    carrier._give(keeper(carrier));
    for (let i = 0; i < 60; i++) {
      carrier.step({ [id]: { players: [{ mx: dir, my: 0, sprint: true }, { mx: 0, my: 0 }, { mx: 0, my: 0 }] } });
      assert.ok(hold(carrier));
    }
    assert.equal(carrier.ball.ownerId, keeper(carrier).id);

    const pushed = liveEngine();
    Object.assign(keeper(pushed), { x: 480, y: 280 });
    Object.assign(pushed.players[team === 0 ? 4 : 1], { x: 480 - dir * 10, y: 280 });
    pushed.step({});
    assert.equal(keeper(pushed).x, 480);

    const state = runner.buildWorldState(id);
    assert.deepEqual(state.self.keeperXRange, team === 0 ? [0, 480] : [480, 960]);
    assert.equal(runner.exportReplay().meta.keeperOwnHalf, true);
  }
});

test('an abandoned match keeps its score and recording but credits nobody', () => {
  const engine = liveEngine();
  engine.score = [3, 0];
  engine.abandon('blue', 'RUNTIME_ERRORS', { consecutive: RUNTIME_ERROR_LIMIT });
  engine.abandon('orange', 'RUNTIME_ERRORS', { consecutive: RUNTIME_ERROR_LIMIT });
  while (!engine.finished) engine.step({});
  const { summary, events } = engine.exportReplay();
  assert.equal(summary.finishReason, 'abandoned');
  assert.equal(summary.winnerId, null);
  assert.deepEqual(summary.score, [3, 0]);
  assert.deepEqual(summary.abandoned, { reason: 'RUNTIME_ERRORS', teamIds: ['blue', 'orange'] });
  assert.deepEqual(summary.placements.map((row) => row.rank), [null, null]);
  assert.equal(events.filter((e) => e.type === 'abandoned').length, 1);
  assert.equal(events.at(-1).type, 'strategy_fault');
});

test('an official match ends with no result after 120 consecutive failed decisions', async () => {
  const run = (sourceCode, options = {}) => runSandboxMatch({
    seed: 9, participants: [{ id: 'azure', sourceCode }, { id: 'amber', sourceCode: IDLE_SOURCE }],
    matchId: 'fault', tournamentId: 'test', maxTicks: 500, ...options,
  });

  const abandoned = await run(alwaysFails, { official: true });
  assert.equal(abandoned.replay.summary.finishReason, 'abandoned');
  assert.equal(abandoned.replay.summary.winnerId, null);
  assert.deepEqual(abandoned.replay.summary.abandoned, { reason: 'RUNTIME_ERRORS', teamIds: ['azure'] });
  assert.deepEqual(abandoned.replay.summary.placements.map((row) => row.rank), [null, null]);
  assert.equal(abandoned.replay.events.find((e) => e.type === 'abandoned').consecutive, RUNTIME_ERROR_LIMIT);
  assert.equal(abandoned.cpuStatsById.azure.runtimeErrors, RUNTIME_ERROR_LIMIT);
  assert.ok(abandoned.replay.track.count > 100);

  const both = await runSandboxMatch({
    seed: 9, participants: [{ id: 'azure', sourceCode: alwaysFails }, { id: 'amber', sourceCode: alwaysFails }],
    matchId: 'fault', tournamentId: 'test', official: true,
  });
  assert.deepEqual([...both.replay.summary.abandoned.teamIds].sort(), ['amber', 'azure']);
  assert.equal(both.replay.summary.winnerId, null);

  const recovers = await run(failsThenRecovers(RUNTIME_ERROR_LIMIT - 1), { official: true });
  assert.equal(recovers.engine.finishReason, null);
  assert.equal(recovers.cpuStatsById.azure.runtimeErrors, RUNTIME_ERROR_LIMIT - 1);

  const demo = await run(alwaysFails);
  assert.equal(demo.engine.finishReason, null);
  assert.equal(demo.cpuStatsById.azure.runtimeErrors, demo.cpuStatsById.azure.ticksRun);
});

test('the venue abandons an official match with no result and keeps the recording', async (t) => {
  const root = fileURLToPath(new URL('../replays/', import.meta.url));
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'fault-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const batch = path.join(dir, 'batch');
  fs.mkdirSync(batch);
  fs.writeFileSync(path.join(batch, 'broken.mjs'), alwaysFails);
  const common = { batchId: 'fault-batch', evalMode: 'Z0', promptHash: PROMPT_HASH, systemPromptHash: SYSTEM_PROMPT_HASH };
  fs.writeFileSync(path.join(batch, 'manifest.json'), JSON.stringify({
    schema: 'botstudio.arena-bots/1', game: 'street-football-3v3', rulesVersion: LIVE_RULES, ...common, status: 'complete',
    requestedModels: ['mock/broken'], maxTokens: 16000, effort: '', count: 1, failures: [],
    bots: [{ id: 'broken', model: 'mock/broken', fullName: 'mock/broken', ...common, isBaseline: false, style: 'llm-generated',
      file: 'broken.mjs', attempt: 1, smokeOk: true, codeSha256: sha256(alwaysFails) }],
  }));
  const ctrl = new LiveMatchController({ botsDir: batch, archiveDir: dir });
  t.after(async () => { ctrl.stopLoops(); await ctrl.closePool(); });
  const started = await ctrl.control({ action: 'kickoff', requestId: 'fault', revision: 0, config: { assignments: { team: ['broken', 'broken'] } } });
  ctrl.stopLoops();
  assert.equal(started.ok, true);
  for (let i = 0; i < 600 && ctrl.status !== 'finished'; i++) await ctrl.tickPhysics();
  assert.equal(ctrl.finishReason, 'abandoned');
  assert.equal(ctrl.engine.winnerId, null);
  assert.deepEqual(ctrl.controllers.map((c) => c.consecutiveErrors), [RUNTIME_ERROR_LIMIT, RUNTIME_ERROR_LIMIT]);
  assert.equal(ctrl.feed[0].text, 'Match abandoned 0–0. No result.');
  const record = ctrl.readArchive(ctrl.matchId);
  assert.equal(record.winnerId, null);
  assert.equal(record.replay.summary.finishReason, 'abandoned');
  assert.deepEqual([...record.replay.summary.abandoned.teamIds].sort(), ['amber', 'azure']);
  assert.deepEqual(record.replay.summary.placements.map((row) => row.rank), [null, null]);
});