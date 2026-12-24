#!/usr/bin/env node
// Generate a fresh Z0 batch. Each model receives exactly one chat POST; no
// repairs, parameter retries, redirects, cached strategies or substitute bots.
//   node football/src/generate-bots.mjs --models model-a,model-b --out-dir football/bots/batch-01

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { PHASE } from '../../broadcast/player/football-replay.mjs';
import { FootballMatchEngine, LIVE_RULES, idleTeamDecision } from './physics.mjs';
import { BotSandbox, staticCheckBotCode } from './sandbox.mjs';
import { ARENA_PROMPT, SYSTEM_PROMPT, PROMPT_HASH, SYSTEM_PROMPT_HASH, sha256 } from './evaluation.mjs';

export { ARENA_PROMPT, SYSTEM_PROMPT, PROMPT_HASH, SYSTEM_PROMPT_HASH };
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_BASE_URL = 'http://127.0.0.1:3425/v1';

export const COMPETITOR_ROSTER = [
  { id: 'claude-opus-5.5', lab: 'Anthropic', displayName: 'Opus 5.5', fullName: 'Claude Opus 5.5', shortName: 'Opus', nameZh: 'Opus 5.5', tagline: 'Claude Opus 5.5 生成的 3v3 策略', colorHex: '#D97706', logoKey: 'claude', model: 'openrouter/anthropic/claude-opus-5.5' },
  { id: 'gemini-4-hydrogen', lab: 'Google', displayName: 'Gemini 4 Hy', fullName: 'Gemini 4 Hydrogen', shortName: 'Gemini', nameZh: 'Gemini 4 Hy', tagline: 'Gemini 4 Hydrogen 生成的 3v3 策略', colorHex: '#2563EB', logoKey: 'gemini', model: 'openrouter/~google/gemini-hydrogen-latest' },
  { id: 'gpt-6.3-astra', lab: 'OpenAI', displayName: 'GPT-6.3', fullName: 'GPT-6.3 Astra', shortName: 'GPT-6.3', nameZh: 'GPT-6.3', tagline: 'GPT-6.3 Astra 生成的 3v3 策略', colorHex: '#10B981', logoKey: 'codex', model: 'openrouter/openai/gpt-6.3-astra' },
  { id: 'deepseek-flash', lab: 'DeepSeek', displayName: 'DS Flash', fullName: 'DeepSeek-V4.1-Flash', shortName: 'Flash', nameZh: 'DS Flash', tagline: 'DeepSeek-V4.1-Flash 生成的 3v3 策略', colorHex: '#0EA5E9', logoKey: 'deepseek', model: 'deepseek-flash' },
  { id: 'deepseek-v4-pro', lab: 'DeepSeek', displayName: 'DS V4 Pro', fullName: 'DeepSeek-V4-Pro', shortName: 'Pro', nameZh: 'DS V4 Pro', tagline: 'DeepSeek-V4-Pro 生成的 3v3 策略', colorHex: '#F97316', logoKey: 'deepseek', model: 'deepseek-v4-pro' },
];

const FALLBACK_COLORS = ['#0EA5E9', '#F97316', '#10B981', '#8B5CF6', '#EC4899', '#EAB308'];

function normalizeBaseUrl(raw) {
  const base = String(raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base.slice(0, -'/chat/completions'.length) : base;
}

function authHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function slugId(model) {
  const slug = model.split('/').pop().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 100);
  return slug && slug !== 'constructor' ? slug : `model-${sha256(model).slice(0, 10)}`;
}

function resolveEntry(modelSpec, index) {
  const trimmed = String(modelSpec).trim();
  const known = COMPETITOR_ROSTER.find((r) => r.id === trimmed || r.model === trimmed || r.model.endsWith(`/${trimmed}`));
  if (known) return { ...known, model: trimmed };
  const id = slugId(trimmed);
  return {
    id,
    lab: trimmed.includes('/') ? trimmed.split('/')[0] : 'Custom',
    displayName: id,
    fullName: trimmed,
    shortName: id.slice(0, 10),
    nameZh: id,
    tagline: `${trimmed} 生成的 3v3 策略`,
    colorHex: FALLBACK_COLORS[index % FALLBACK_COLORS.length],
    logoKey: 'generic',
    model: trimmed,
  };
}

function resolveEntries(models) {
  const entries = models.map(resolveEntry);
  if (!entries.length || entries.some((e) => !e.model) || new Set(entries.map((e) => e.model)).size !== entries.length) {
    throw new Error('Specify distinct, nonempty model names');
  }
  const ids = entries.map((e) => e.id);
  for (const entry of entries) {
    if (ids.indexOf(entry.id) === ids.lastIndexOf(entry.id)) continue;
    entry.id += `-${sha256(entry.model).slice(0, 10)}`;
    entry.displayName = entry.model;
  }
  if (new Set(entries.map((e) => e.id)).size !== entries.length) throw new Error('Conflicting model IDs');
  return entries;
}

function parseCliArgs(argv) {
  const out = { effort: process.env.LLM_REASONING_EFFORT || '' };
  let models = process.env.LLM_MODELS;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') { out.dryRun = true; continue; }
    if (arg === '--force') throw new Error('--force is not supported; choose a new --out-dir');
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
    if (arg === '--models') models = value;
    else if (arg === '--out-dir') out.outDir = path.resolve(REPO_ROOT, value);
    else if (arg === '--max-tokens') out.maxTokens = Number(value);
    else if (arg === '--effort') out.effort = value;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!models?.trim() && !out.dryRun) throw new Error('Specify --models or set LLM_MODELS before making paid requests');
  out.models = models?.trim() ? models.split(',') : COMPETITOR_ROSTER.slice(0, 4).map((r) => r.model);
  return out;
}

function extractJsCode(rawText) {
  const text = rawText.trim();
  const blocks = [...text.matchAll(/```(?:javascript|js|mjs)?[ \t]*\r?\n?([\s\S]*?)```/gi)];
  if (blocks.length > 1) throw new Error('Expected a single JavaScript code block');
  const code = blocks.length ? blocks[0][1].trim() : text;
  if (!/\bexport\s+(?:default|function|const|let|var|\{)/.test(code)) throw new Error('No JavaScript module extracted from response');
  return `${code}\n`;
}

// Optional standalone diagnostic; generation does not depend on a /models route.
export async function probeEndpoint({ baseUrl, apiKey } = {}) {
  const url = `${normalizeBaseUrl(baseUrl)}/models`;
  try {
    const res = await fetch(url, { headers: authHeaders(apiKey), signal: AbortSignal.timeout(5000) });
    return { reachable: res.ok, status: res.status, url };
  } catch (err) {
    return { reachable: false, url, error: err instanceof Error ? err.message : String(err) };
  }
}

async function smokeTestBot(botId, sourceCode) {
  const check = staticCheckBotCode(sourceCode);
  if (!check.ok) throw new Error(`STATIC_CHECK_FAILED: ${check.violations.join(', ')}`);
  const opponent = `${botId}-opponent`;
  const engine = new FootballMatchEngine({ seed: 2026122301, participants: [{ id: botId }, { id: opponent }], rulesVersion: LIVE_RULES });
  const sb = new BotSandbox({ botId, sourceCode, config: engine.getStaticConfig(), vmTimeoutMs: 500, hardTimeoutMs: 2000, softBudgetMs: 10 });
  try {
    await sb.init();
    while (engine.phase === PHASE.KICKOFF) engine.step({});
    for (let t = 0; t < 60 && engine.phase === PHASE.LIVE; t++) {
      const res = await sb.decide(engine.buildWorldState(botId));
      if (res.error || res.strike || res.tko) throw new Error(`RUNTIME_ERROR at tick ${engine.tick}: ${res.error || res.tkoReason}`);
      engine.step({ [botId]: res.decision, [opponent]: idleTeamDecision() });
    }
    const stats = sb.getStats();
    if (!stats.ticksRun) throw new Error('No live decisions tested');
    return stats.avgCpuMs;
  } finally {
    await sb.close();
  }
}

async function callChatCompletion({ baseUrl, apiKey, maxTokens, effort, fetchImpl }, call) {
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST', redirect: 'error', headers: authHeaders(apiKey),
      body: JSON.stringify({
        model: call.model, stream: false, temperature: 0.35, max_tokens: maxTokens,
        ...(effort && { reasoning_effort: effort }),
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: ARENA_PROMPT }],
      }),
      signal: AbortSignal.timeout(240000),
    });
    call.httpStatus = response.status;
    if (!response.ok) throw new Error(`LLM HTTP ${response.status}`);
    const json = await response.json().catch(() => { throw new Error('Invalid JSON response'); });
    const choice = json?.choices?.[0];
    const msg = choice?.message;
    call.resolvedModel = json?.model || call.model;
    call.finishReason = choice?.finish_reason ?? null;
    call.hasReasoning = Boolean(msg?.reasoning_content);
    call.usage = json?.usage ?? null;
    if (typeof msg?.content !== 'string' || !msg.content.trim()) throw new Error('Empty model response');
    if (call.finishReason === 'length') throw new Error('Truncated model response');
    return msg.content;
  } finally {
    call.latencyMs = Date.now() - startedAt;
  }
}

// Commit each snapshot atomically. The directory itself was exclusively created
// for this run, so neither a crash nor another invocation can promote a partial batch.
function persistBatch(outDir, manifest) {
  manifest.count = manifest.bots.length;
  manifest.updatedAt = new Date().toISOString();
  const target = path.join(outDir, 'manifest.json');
  fs.writeFileSync(`${target}.new`, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  fs.renameSync(`${target}.new`, target);
}

export async function generateBatch({ models, outDir, baseUrl, apiKey = '', maxTokens = 16000, effort = '', dryRun = false, fetchImpl = fetch }) {
  const entries = resolveEntries(models);
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new Error('Invalid --max-tokens');
  const batchId = randomUUID();
  outDir ??= path.join(REPO_ROOT, 'football/bots/evaluations', batchId);
  const request = { baseUrl: normalizeBaseUrl(baseUrl), apiKey, maxTokens, effort, fetchImpl };
  const common = { batchId, evalMode: 'Z0', promptHash: PROMPT_HASH, systemPromptHash: SYSTEM_PROMPT_HASH };
  const manifest = {
    schema: 'botstudio.arena-bots/1', game: 'street-football-3v3', rulesVersion: LIVE_RULES,
    ...common, status: 'running', requestedModels: entries.map((e) => e.model),
    maxTokens, effort, count: 0, bots: [], failures: [],
  };
  if (fs.existsSync(outDir)) throw new Error(`Output directory already exists; choose a new --out-dir: ${outDir}`);
  if (dryRun) return { ...common, outDir, hasApiKey: Boolean(apiKey), models: entries.map(({ id, model }) => ({ id, model })) };
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  fs.mkdirSync(outDir);
  persistBatch(outDir, manifest);
  console.log(`[gen] ${outDir}`);

  for (const entry of entries) {
    const call = { ...common, ts: new Date().toISOString(), botId: entry.id, model: entry.model, attempt: 1, smokeOk: false };
    try {
      const rawText = await callChatCompletion(request, call);
      const source = extractJsCode(rawText);
      call.codeSha256 = sha256(source);
      call.codeBytes = Buffer.byteLength(source);
      const avgCpuMs = await smokeTestBot(entry.id, source);
      const file = `${entry.id}.mjs`;
      fs.writeFileSync(path.join(outDir, file), source, { flag: 'wx' });
      call.smokeOk = true;
      manifest.bots.push({
        ...entry, ...common, isBaseline: false, style: 'llm-generated', file,
        resolvedModel: call.resolvedModel, attempt: call.attempt, smokeOk: true, latencyMs: call.latencyMs, avgCpuMs,
        codeBytes: call.codeBytes, codeSha256: call.codeSha256,
        promptTokens: call.usage?.prompt_tokens ?? null, completionTokens: call.usage?.completion_tokens ?? null,
        totalTokens: call.usage?.total_tokens ?? null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      call.error = (apiKey ? message.replaceAll(apiKey, '[redacted]') : message).slice(0, 300);
      manifest.failures.push({ ...call, id: entry.id });
    }
    fs.appendFileSync(path.join(outDir, 'bot_gen_calls.jsonl'), `${JSON.stringify(call)}\n`);
    if (manifest.failures.length) manifest.status = 'failed';
    else if (manifest.bots.length === entries.length) manifest.status = 'complete';
    persistBatch(outDir, manifest);
    console.log(`[gen] ${entry.id} Z0 ${call.smokeOk ? 'OK' : `FAILED: ${call.error}`}`);
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  const result = await generateBatch({ ...args, baseUrl: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY });
  if (args.dryRun) console.log(JSON.stringify(result, null, 2));
  else if (result.status !== 'complete') process.exitCode = 1;
}
