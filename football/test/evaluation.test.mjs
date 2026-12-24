import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { generateBatch } from '../src/generate-bots.mjs';
import { ARENA_PROMPT, SYSTEM_PROMPT, PROMPT_HASH, SYSTEM_PROMPT_HASH, sha256, verifyEvaluation } from '../src/evaluation.mjs';
import { BotSandbox } from '../src/sandbox.mjs';
import { idleTeamDecision } from '../src/physics.mjs';

function output(t) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, '.evaluation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'batch');
}
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
const load = (dir) => JSON.parse(read(dir, 'manifest.json'));
const select = (dir, rows) => rows.map((row) => ({ ...row, sourceCode: read(dir, row.file) }));
const completion = (content) => Response.json({
  choices: [{ message: { content }, finish_reason: 'stop' }], usage: { total_tokens: 123 },
});
const policy = `export function decide(s) {
  if (s.scoreToWin !== 2 || s.maxMatchSec !== 60 || s.overtimeSec !== 60 || s.isOvertime !== false ||
      s.remainingSec <= 0 || s.self.players[0].role !== 'keeper' ||
      s.self.keeperXRange?.[1] - s.self.keeperXRange?.[0] !== 480) throw Error('not /4');
  return { players: [{ mx: 0, my: 0 }, { mx: 1 }, { tackle: true }] };
}`;

test('CLI requires explicit models for a paid batch but permits an offline dry run', (t) => {
  const outDir = output(t);
  const cli = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, '../src/generate-bots.mjs'), '--out-dir', outDir, ...args], {
    encoding: 'utf8', env: { LLM_BASE_URL: 'invalid:' },
  });
  const missing = cli();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--models or set LLM_MODELS/);
  const dry = cli('--dry-run');
  assert.equal(dry.status, 0);
  assert.ok(JSON.parse(dry.stdout).models.length);
  assert.equal(fs.existsSync(outDir), false);
});

test('one identical /4 prompt per model, isolated files and a verifiable Z0 subset', async (t) => {
  const outDir = output(t);
  const models = ['provider-a/shared', 'provider-b/shared', 'third'];
  const requests = [], snapshots = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, method: options.method, redirect: options.redirect, body: JSON.parse(options.body) });
    snapshots.push(load(outDir));
    return completion('```javascript\n' + policy + '\n```');
  };
  const args = { outDir, models, baseUrl: 'https://example.invalid/v1/', fetchImpl };
  await generateBatch(args);
  assert.deepEqual(snapshots.map((s) => [s.status, s.count]), [['running', 0], ['running', 1], ['running', 2]]);
  assert.deepEqual(requests.map((r) => r.body.model), models);
  for (const req of requests) {
    assert.equal(req.url, 'https://example.invalid/v1/chat/completions');
    assert.equal(req.method, 'POST');
    assert.equal(req.redirect, 'error');
    assert.deepEqual(req.body.messages, [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: ARENA_PROMPT }]);
  }
  assert.match(ARENA_PROMPT, /street-football-3v3\/4/);
  assert.match(ARENA_PROMPT, /keeper \(slot 0\) may never leave your own half/);
  assert.match(ARENA_PROMPT, /120 consecutive failed decisions/);
  assert.equal(sha256(ARENA_PROMPT), PROMPT_HASH);
  assert.equal(sha256(SYSTEM_PROMPT), SYSTEM_PROMPT_HASH);
  const manifest = load(outDir);
  assert.equal(manifest.status, 'complete');
  assert.equal(new Set(manifest.bots.map((bot) => bot.id)).size, 3);
  const pair = select(outDir, manifest.bots.slice(0, 2));
  assert.doesNotThrow(() => verifyEvaluation(manifest, pair));
  assert.throws(() => verifyEvaluation(manifest, [pair[0], pair[0]]));
  assert.throws(() => verifyEvaluation(manifest, [{ ...pair[0], batchId: 'other' }, pair[1]]));
  assert.throws(() => verifyEvaluation(manifest, [{ ...pair[0], sourceCode: policy + ' ' }, pair[1]]), /hash/);
  for (const change of [
    { status: 'running' }, { failures: [{}] }, { requestedModels: models.slice(1) }, { rulesVersion: 'street-football-3v3/3' },
    { promptHash: 'old' }, { systemPromptHash: 'old' }, { evalMode: 'Z1-SyntaxFix' },
  ]) assert.throws(() => verifyEvaluation({ ...manifest, ...change }, pair));
  for (const change of [{ id: pair[0].id }, { attempt: 2 }, { smokeOk: false }, { evalMode: 'Z1' }, { promptHash: 'old' }, { isBaseline: true }]) {
    const altered = structuredClone(manifest);
    Object.assign(altered.bots[2], change);
    assert.throws(() => verifyEvaluation(altered, pair));
  }
  await assert.rejects(generateBatch(args), /already exists/);
  await assert.rejects(generateBatch({ ...args, models: ['same', ' same '] }), /distinct/);
  assert.equal(requests.length, 3);
  assert.deepEqual(load(outDir), manifest);
  assert.deepEqual(select(outDir, manifest.bots.slice(0, 2)), pair);
});

test('failed models are logged once, never repaired or replaced, and invalidate the entire batch', async (t) => {
  const outDir = output(t);
  const models = ['first', 'unsupported', 'invalid', 'empty', 'offline', 'last'];
  const seen = [];
  const fetchImpl = async (_, options) => {
    const body = JSON.parse(options.body);
    seen.push(body.model);
    if (body.model === 'unsupported') return new Response('unsupported reasoning_effort: private-key', { status: 400 });
    if (body.model === 'invalid') return completion('export function decide() { return { players: [{}, {}, {}] }; }');
    if (body.model === 'empty') return completion('');
    if (body.model === 'offline') throw new Error('network failure: private-key');
    return completion(policy);
  };
  await generateBatch({ outDir, models, fetchImpl, effort: 'high', apiKey: 'private-key' });
  assert.deepEqual(seen, models);
  const manifest = load(outDir);
  assert.equal(manifest.status, 'failed');
  assert.deepEqual(manifest.failures.map((row) => row.model), models.slice(1, -1));
  assert.match(manifest.failures[1].error, /Invalid player action/);
  assert.equal(manifest.failures[2].usage.total_tokens, 123);
  assert.deepEqual(manifest.bots.map((row) => row.id), ['first', 'last']);
  assert.throws(() => verifyEvaluation(manifest, select(outDir, manifest.bots)), /complete/);
  const log = read(outDir, 'bot_gen_calls.jsonl');
  assert.doesNotMatch(log + JSON.stringify(manifest), /private-key/);
  const rows = log.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.model), models);
  assert.ok(rows.every((row) => row.attempt === 1 && row.evalMode === 'Z0'));
  assert.deepEqual(fs.readdirSync(outDir).sort(), ['bot_gen_calls.jsonl', 'first.mjs', 'last.mjs', 'manifest.json']);
});

test('malformed raw actions are observable before padding; ordinary errors never add strikes', async (t) => {
  const sb = new BotSandbox({ botId: 'validation', sourceCode: `export function decide(s) {
    if (s.fail) throw new Error('timed out in my own logic');
    return s.raw;
  }` });
  t.after(() => sb.close());
  await sb.init();
  const invalid = [undefined, {}, { players: [] }, { players: [{ mx: 2 }] }, ...[{}, null, [], 1, { intent: 'run' },
    { invalid: true }, { mx: '1' }, { mx: 0, kickPower: null }, { kick: 1 }].map((action) => ({ players: [{ mx: 1 }, action, { my: 1 }] }))];
  for (const raw of invalid) {
    const result = await sb.decide({ raw, isOvertime: false });
    assert.match(result.error, /player action/);
    assert.equal(result.decision.players.length, 3);
    assert.equal(result.decision.players[0].mx, raw?.players?.[0] ? 1 : 0);
    assert.equal(result.strike, false);
    assert.equal(result.tko, false);
  }
  const legacy = await sb.decide({ raw: { players: [{ mx: 2 }, {}] } });
  assert.equal(legacy.error, undefined);
  assert.equal(legacy.decision.players[0].mx, 1);
  assert.deepEqual(legacy.decision.players[2], idleTeamDecision().players[2]);
  const thrown = await sb.decide({ fail: true, isOvertime: true });
  assert.deepEqual(thrown.decision, idleTeamDecision());
  assert.match(thrown.error, /my own logic/);
  assert.equal(sb.getStats().runtimeErrors, invalid.length + 1);
  assert.equal(sb.getStats().cpuStrikes, 0);
  assert.equal((await sb.decide({ raw: idleTeamDecision(), isOvertime: true })).error, undefined);
  assert.match((await sb.decide({ raw: {}, isOvertime: true })).error, /player action/);
});

test('an actual VM timeout still triggers the existing strike limit', async (t) => {
  const sb = new BotSandbox({ botId: 'timeout', sourceCode: 'export function decide() { while (true) {} }', maxStrikes: 1, hardTimeoutMs: 2000 });
  t.after(() => sb.close());
  await sb.init();
  const result = await sb.decide({ isOvertime: false });
  assert.equal(result.strike, true);
  assert.equal(result.tkoReason, 'CPU_TIMEOUT');
});
