import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';

import { PHASE, decodeFootballReplay } from '../../broadcast/player/football-replay.mjs';
import { LiveMatchController, createLiveServer, isPathWithinDirectory } from '../src/live-server.mjs';

const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-league-'));

function make() {
  return new LiveMatchController({ archiveDir });
}

async function close(ctrl) {
  ctrl.stopLoops();
  await ctrl.closePool();
}

async function toLive(ctrl) {
  for (let i = 0; i < 180 && ctrl.engine.phase !== PHASE.LIVE; i++) await ctrl.tickPhysics();
}

async function kickoff(ctrl, config) {
  const result = await ctrl.control({ action: 'kickoff', requestId: `k_${Math.random()}`, revision: ctrl.revision, config });
  ctrl.stopLoops();
  if (result.ok) await toLive(ctrl);
  return result;
}

function stoppedRatio(frames) {
  let stopped = 0;
  let counted = 0;
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const cur = frames[i];
    if (cur.phase !== PHASE.LIVE) continue;
    counted += 1;
    const moving = cur.players.some((p, idx) => Math.hypot(p.x - prev.players[idx].x, p.y - prev.players[idx].y) > 0.4);
    if (!moving) stopped += 1;
  }
  return counted ? stopped / counted : 1;
}

test('kickoff loads two generated strategies and does not need a model key', async () => {
  const ctrl = make();
  assert.equal(ctrl.hasStrategies(), true);
  const result = await kickoff(ctrl, { controlMode: 'team' });
  assert.equal(result.ok, true);
  assert.equal(ctrl.controllers.length, 2);
  assert.equal(ctrl.replayPayload().meta.source, 'historical-demo');
  await close(ctrl);
});

test('unknown models and mixed team strategies are rejected', async () => {
  const ctrl = make();
  const bad = await ctrl.control({
    action: 'kickoff', requestId: 'bad_model', revision: 0,
    config: { assignments: { team: ['nope', 'deepseek-v4-pro'] } },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'unknown_model');

  const mixed = await ctrl.control({
    action: 'kickoff', requestId: 'mixed', revision: 0,
    config: {
      controlMode: 'player',
      assignments: { player: [['deepseek-flash', 'deepseek-v4-pro', 'deepseek-flash'], ['deepseek-v4-pro', 'deepseek-v4-pro', 'deepseek-v4-pro']] },
    },
  });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.error, 'invalid_control_mode');
  await close(ctrl);
});

test('generated strategies keep players moving past the old 1.5 second command window', async () => {
  const ctrl = make();
  assert.equal((await kickoff(ctrl, { controlMode: 'team', scoreToWin: 2 })).ok, true);
  for (let i = 0; i < 180; i++) await ctrl.tickPhysics();
  const liveFrames = ctrl.frames.filter((f) => f.phase === PHASE.LIVE);
  assert.ok(liveFrames.length > 40);
  assert.ok(stoppedRatio(ctrl.frames) < 0.2);
  await close(ctrl);
});

test('pause stops the clock and rematch needs the original match id', async () => {
  const ctrl = make();
  await kickoff(ctrl, { controlMode: 'team' });
  ctrl.pause();
  const tick = ctrl.engine.tick;
  await ctrl.tickPhysics();
  assert.equal(ctrl.status, 'paused');
  assert.equal(ctrl.engine.tick, tick);
  ctrl.beginRematch();
  const missing = await ctrl.control({ action: 'startRematch', requestId: 'no_id', revision: ctrl.revision, config: { controlMode: 'team' } });
  assert.equal(missing.ok, false);
  const started = await ctrl.control({ action: 'startRematch', requestId: 'ok_id', revision: ctrl.revision, matchId: ctrl.matchId, config: { controlMode: 'team' } });
  ctrl.stopLoops();
  assert.equal(started.ok, true);
  assert.deepEqual(ctrl.engine.score, [0, 0]);
  assert.equal(ctrl.controllers.length, 2);
  assert.equal(ctrl.history[0].finishReason, 'abandoned');
  await close(ctrl);
});

test('duplicate request ids replay the same result and a five-goal lock stays at five', async () => {
  const ctrl = make();
  const first = await ctrl.control({ action: 'kickoff', requestId: 'same', revision: 0, config: { scoreToWin: 5 } });
  ctrl.stopLoops();
  const second = await ctrl.control({ action: 'kickoff', requestId: 'same', revision: 0, config: { scoreToWin: 10 } });
  assert.deepEqual(second, first);
  assert.equal(ctrl.locked.scoreToWin, 5);
  const conflict = await ctrl.control({ action: 'pause', requestId: 'other', revision: 0 });
  assert.equal(conflict.error, 'revision_conflict');
  await close(ctrl);
});

test('venue match time locks to 1, 3 or 5 minutes', async () => {
  const rejected = make();
  const bad = await rejected.control({ action: 'kickoff', requestId: 'bad_time', revision: 0, config: { maxMatchSec: 120 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid_match_time');
  await close(rejected);

  const ctrl = make();
  assert.equal((await kickoff(ctrl, { controlMode: 'team', scoreToWin: 10, maxMatchSec: 180 })).ok, true);
  assert.equal(ctrl.locked.maxMatchSec, 180);
  assert.equal(ctrl.engine.config.maxMatchSec, 180);
  assert.equal(ctrl.replayPayload().meta.maxMatchSec, 180);
  await close(ctrl);

  const defaults = make();
  assert.equal((await kickoff(defaults, { controlMode: 'team' })).ok, true);
  assert.equal(defaults.locked.maxMatchSec, 60);
  assert.equal(defaults.engine.config.maxMatchSec, 60);
  await close(defaults);
});

for (const [maxMatchSec, scoreToWin] of [[60, 2], [180, 5], [300, 10]]) {
  test(`a ${maxMatchSec}s draw gets 60s of extra time and keeps both clocks in the replay`, async (t) => {
    const ctrl = make();
    t.after(() => close(ctrl));
    assert.equal((await kickoff(ctrl, { controlMode: 'team', scoreToWin, maxMatchSec })).ok, true);
    // Empty decisions keep both sides idle while the live clock advances one tick at a time.
    await ctrl.closePool();
    const ticks = maxMatchSec * ctrl.engine.config.tickRate;
    for (let i = 0; i < ticks - 1; i++) await ctrl.tickPhysics();
    assert.equal(ctrl.engine.phase, PHASE.LIVE);
    await ctrl.tickPhysics();
    assert.equal(ctrl.engine.events.at(-1).type, 'overtime');
    assert.equal(ctrl.getDeltaPayload().isOvertime, true);
    for (let i = 0; i < 60 * ctrl.engine.config.tickRate; i++) await ctrl.tickPhysics();
    assert.equal(ctrl.engine.events.at(-1).type, 'overtime_draw');
    for (let i = 0; i < ctrl.engine.config.fullTimeTicks; i++) await ctrl.tickPhysics();
    assert.equal(ctrl.status, 'finished');
    assert.equal(ctrl.finishReason, 'overtime_draw');
    assert.equal(ctrl.feed[0].text, 'Draw after extra time 0–0.');

    const record = ctrl.readArchive(ctrl.matchId);
    const replay = decodeFootballReplay(record.replay);
    assert.equal(record.locked.maxMatchSec, maxMatchSec);
    assert.equal(replay.meta.maxMatchSec, record.locked.maxMatchSec);
    assert.equal(replay.meta.maxMatchSec, ctrl.replayPayload().meta.maxMatchSec);
    assert.equal(replay.meta.scoreToWin, scoreToWin);
    assert.equal(replay.meta.clockSec, maxMatchSec + 60);
    assert.equal(replay.frames.at(-1).t, maxMatchSec + 60);
    assert.equal(replay.summary.finishReason, 'overtime_draw');
    assert.equal(replay.summary.winnerId, null);
  });
}

test('a generated-strategy match can finish at two goals', async () => {
  const ctrl = make();
  assert.equal((await kickoff(ctrl, { scoreToWin: 2 })).ok, true);
  assert.equal(ctrl.locked.scoreToWin, 2);
  const rejected = make();
  const bad = await rejected.control({ action: 'kickoff', requestId: 'bad_target', revision: 0, config: { scoreToWin: 3 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid_score_target');
  await close(rejected);
  ctrl.engine.score = [2, 0];
  ctrl.engine.phase = PHASE.GOAL;
  ctrl.engine.phaseTicks = 1;
  for (let i = 0; i < 200 && !ctrl.engine.finished; i++) await ctrl.tickPhysics();
  assert.equal(ctrl.engine.finished, true);
  assert.equal(ctrl.engine.config.scoreToWin, 2);
  assert.equal(ctrl.finishReason, 'full_time');
  assert.equal(ctrl.feed[0].text, 'Full time 2–0.');
  const { replay, locked } = ctrl.readArchive(ctrl.matchId);
  assert.equal(replay.meta.maxMatchSec, locked.maxMatchSec);
  assert.ok(replay.meta.clockSec < locked.maxMatchSec);
  await close(ctrl);
});

test('control requests need a request id and the current revision', async () => {
  const ctrl = make();
  assert.equal((await ctrl.control({ action: 'kickoff', revision: 0 })).error, 'missing_request_id');
  assert.equal((await ctrl.control({ action: 'kickoff', requestId: 'need_rev' })).error, 'missing_revision');
  await close(ctrl);
});

test('cancelling rematch restores the paused score and lineup', async () => {
  const ctrl = make();
  await kickoff(ctrl, { controlMode: 'team', scoreToWin: 5 });
  ctrl.pause();
  const score = [...ctrl.engine.score];
  const matchId = ctrl.matchId;
  ctrl.beginRematch();
  assert.equal(ctrl.status, 'rematch');
  const cancelled = await ctrl.control({ action: 'cancelRematch', requestId: 'cancel_rm', revision: ctrl.revision });
  assert.equal(cancelled.ok, true);
  assert.equal(ctrl.status, 'paused');
  assert.equal(ctrl.matchId, matchId);
  assert.deepEqual([...ctrl.engine.score], score);
  assert.equal(ctrl.controllers.length, 2);
  await close(ctrl);
});

test('generated-strategy archives stay labelled and in-progress replays keep the action log', async () => {
  const ctrl = make();
  await kickoff(ctrl, { controlMode: 'team' });
  await ctrl.tickPhysics();
  assert.equal(ctrl.replayPayload().meta.source, 'historical-demo');
  assert.ok(ctrl.replayPayload().actionLog.length >= 1);
  const archived = ctrl.archiveMatch('abandoned');
  assert.equal(archived.source, 'historical-demo');
  assert.equal(archived.replay.meta.source, 'historical-demo');
  assert.equal(ctrl.history[0].source, 'historical-demo');
  await close(ctrl);
});

test('archive reads reject path traversal and corrupt files', async () => {
  const ctrl = make();
  fs.writeFileSync(path.join(archiveDir, 'broken.json'), '{not json');
  assert.equal(ctrl.readArchive('../../package'), null);
  assert.equal(ctrl.readArchive('../package'), null);
  assert.equal(ctrl.readArchive('broken'), null);
  await close(ctrl);
});

test('the last viewer disconnect pauses a running match', async () => {
  const ctrl = make();
  await kickoff(ctrl, { controlMode: 'team' });
  ctrl.noteDisconnect();
  await new Promise((resolve) => setTimeout(resolve, 8100));
  assert.equal(ctrl.status, 'paused');
  assert.match(ctrl.pauseReason, /disconnected/);
  await close(ctrl);
});

test('invalid URL targets return a generic 400 and the live server keeps serving requests', async () => {
  const ctrl = make();
  const { server } = createLiveServer({ port: 0, controller: ctrl });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    for (const target of ['http://[invalid]/', '/%', '/%E0%A4', '/%00']) {
      // Send the request target unchanged so it reaches the server's URL parser.
      const [response] = await once(http.get({
        hostname: '127.0.0.1', port, path: target, signal: AbortSignal.timeout(5000),
      }), 'response');
      const body = await text(response);
      assert.equal(response.statusCode, 400, target);
      assert.match(response.headers['content-type'], /^application\/json\b/);
      assert.deepEqual(JSON.parse(body), { ok: false, error: 'invalid_request_url' }, target);
    }
    const state = await fetch(`http://127.0.0.1:${port}/api/live/state`);
    assert.equal(state.status, 200);
    assert.equal((await state.json()).status, 'setup');
    const asset = await fetch(`http://127.0.0.1:${port}/venue.css`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), /^text\/css\b/);
    assert.ok((await asset.text()).length > 0);
  } finally {
    await close(ctrl);
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the static directory boundary rejects siblings with the same name prefix', () => {
  const docs = path.join(os.tmpdir(), 'docs');
  assert.equal(isPathWithinDirectory(docs, path.join(docs, 'assets', 'icon.png')), true);
  assert.equal(isPathWithinDirectory(docs, path.join(`${docs}-other`, 'icon.png')), false);
});

test('the live HTTP surface rejects foreign origins, leftover panels and oversized bodies', async () => {
  const ctrl = make();
  const { server } = createLiveServer({ port: 0, controller: ctrl });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const origin = await fetch(`http://127.0.0.1:${port}/api/live/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'pause', requestId: 'csrf', revision: 0 }),
    });
    assert.equal(origin.status, 403);
    const traversal = await fetch(`http://127.0.0.1:${port}/api/live/replay?matchId=${encodeURIComponent('../../package')}`);
    assert.equal(traversal.status, 404);
    const leftover = await fetch(`http://127.0.0.1:${port}/app.mjs`);
    assert.equal(leftover.status, 404);
    const leftoverApp = await fetch(`http://127.0.0.1:${port}/app/core.mjs`);
    assert.equal(leftoverApp.status, 404);
    const leftoverCss = await fetch(`http://127.0.0.1:${port}/styles.css`);
    assert.equal(leftoverCss.status, 404);
    const missingOrigin = await fetch(`http://127.0.0.1:${port}/api/live/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause', requestId: 'no_origin', revision: 0 }),
    });
    assert.equal(missingOrigin.status, 403);
    assert.equal((await missingOrigin.json()).error, 'origin_rejected');
    const [encodedParent] = await once(http.get({
      hostname: '127.0.0.1', port, path: '/%2e%2e/package.json', signal: AbortSignal.timeout(5000),
    }), 'response');
    encodedParent.resume();
    assert.equal(encodedParent.statusCode, 403);
    const unsupported = await fetch(`http://127.0.0.1:${port}/?game=unsupported`);
    assert.equal(unsupported.status, 404);
    const recording = await fetch(`http://127.0.0.1:${port}/?game=street-football-3v3&match=football_final_g1`);
    assert.equal(recording.status, 200);
    const football = await fetch(`http://127.0.0.1:${port}/football.html`);
    assert.equal(football.status, 200);
    const page = await football.text();
    assert.match(page, /<title>nAIght-liga · 3v3 AI Football<\/title>/);
    for (const mark of ['main', 'icon']) {
      const asset = `./assets/nAIght-liga-${mark}.png`;
      assert.ok(page.includes(asset));
      const image = await fetch(new URL(asset, football.url));
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), 'image/png');
      const bytes = new Uint8Array(await image.arrayBuffer());
      assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    }
    const huge = await fetch(`http://127.0.0.1:${port}/api/live/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: `{"pad":"${'x'.repeat(70000)}"}`,
    });
    assert.equal(huge.status, 400);
  } finally {
    await close(ctrl);
    await new Promise((resolve) => server.close(resolve));
  }
});
