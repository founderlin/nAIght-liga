#!/usr/bin/env node
// Generate real 3v3 street-football Code-as-Policy bots from live Magpie models.
// Does not write fake bots. If Magpie is down, exit without changing the baseline roster.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { ARENA_CONFIG } from './physics.mjs';
import { BotSandbox, staticCheckBotCode } from './sandbox.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOTS_DIR = path.resolve(__dirname, '../bots');
const LOGS_DIR = path.resolve(__dirname, '../logs');
const PROMPT_PATH = path.resolve(__dirname, '../../audit/football/prompt.json');
const MAGPIE_URL = 'http://127.0.0.1:3425/v1/chat/completions';
const MAGPIE_MODELS_URL = 'http://127.0.0.1:3425/v1/models';

const promptDoc = JSON.parse(fs.readFileSync(PROMPT_PATH, 'utf8'));
export const SYSTEM_PROMPT = promptDoc.systemPrompt;
export const ARENA_PROMPT = promptDoc.userPrompt;
export const PROMPT_HASH = crypto.createHash('sha256').update(ARENA_PROMPT).digest('hex');

export const COMPETITOR_ROSTER = [
  { id: 'claude-opus-5.5', lab: 'Anthropic', displayName: 'Opus 5.5', fullName: 'Claude Opus 5.5', colorHex: '#D97706', logoKey: 'claude', model: 'openrouter/anthropic/claude-opus-5.5' },
  { id: 'gemini-4-hydrogen', lab: 'Google', displayName: 'Gemini 4 Hy', fullName: 'Gemini 4 Hydrogen', colorHex: '#2563EB', logoKey: 'gemini', model: 'openrouter/~google/gemini-hydrogen-latest' },
  { id: 'gpt-6.3-astra', lab: 'OpenAI', displayName: 'GPT-6.3', fullName: 'GPT-6.3 Astra', colorHex: '#10B981', logoKey: 'codex', model: 'openrouter/openai/gpt-6.3-astra' },
  { id: 'deepseek-flash', lab: 'DeepSeek', displayName: 'DS Flash', fullName: 'DeepSeek Flash', colorHex: '#6366F1', logoKey: 'deepseek', model: 'deepseek/deepseek-flash' },
];

function extractJsCode(rawText) {
  const text = String(rawText || '').trim();
  const fenceRegex = /```(?:javascript|js|mjs)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  let best = '';
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    const candidate = match[1].trim();
    if (candidate.length > best.length) best = candidate;
  }
  return best;
}

export async function probeMagpie() {
  try {
    const res = await fetch(MAGPIE_MODELS_URL, { signal: AbortSignal.timeout(2500) });
    return { reachable: res.ok, status: res.status };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function smokeTestBot(botId, sourceCode) {
  const check = staticCheckBotCode(sourceCode);
  if (!check.ok) return { ok: false, error: check.violations.join(', ') };
  const sb = new BotSandbox({ botId, sourceCode, config: ARENA_CONFIG });
  await sb.init();
  try {
    const res = await sb.decide({
      tick: 1,
      rngSeed: 1,
      freeze: false,
      overtime: false,
      cage: { width: 960, height: 560, bevel: 48, goalHalf: 72, goalY: 280 },
      score: { home: 0, away: 0 },
      ball: { x: 480, y: 280, vx: 0, vy: 0, ownerId: null, ownerTeam: null },
      self: { id: botId, seat: 0, attackDir: 1, score: 0, players: [0, 1, 2].map((slot) => ({ id: `${botId}#${slot}`, slot, x: 200, y: 200 + slot * 40, vx: 0, vy: 0, hasBall: slot === 1 })) },
      opponents: { id: 'opp', seat: 1, players: [0, 1, 2].map((slot) => ({ id: `opp#${slot}`, slot, x: 700, y: 200 + slot * 40, vx: 0, vy: 0, hasBall: false })) },
    });
    if (res.error) return { ok: false, error: res.error };
    if (!Array.isArray(res.decision?.players) || res.decision.players.length !== 3) {
      return { ok: false, error: 'decide() must return 3 player actions' };
    }
    return { ok: true };
  } finally {
    await sb.close();
  }
}

async function callMagpie(model) {
  const res = await fetch(MAGPIE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: ARENA_PROMPT },
      ],
      temperature: 0.35,
      max_tokens: 6000,
    }),
    signal: AbortSignal.timeout(150000),
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`Magpie HTTP ${res.status}: ${txt.slice(0, 200)}`);
  const json = JSON.parse(txt);
  const content = json.choices?.[0]?.message?.content || '';
  if (!String(content).trim()) throw new Error(`Empty content for ${model}`);
  return { rawText: content, resolvedModel: json.model || model, usage: json.usage || null };
}

async function main() {
  if (PROMPT_HASH !== promptDoc.promptHash) {
    throw new Error(`promptHash mismatch: computed=${PROMPT_HASH} file=${promptDoc.promptHash}`);
  }
  const probe = await probeMagpie();
  if (!probe.reachable) {
    console.log(JSON.stringify({ magpieReachable: false, liveModelRun: false, reason: probe.error || `HTTP ${probe.status}` }, null, 2));
    return;
  }

  fs.mkdirSync(BOTS_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const manifestPath = path.join(BOTS_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const logPath = path.join(LOGS_DIR, 'bot_gen_calls.jsonl');

  for (const entry of COMPETITOR_ROSTER) {
    console.log(`[gen] ${entry.id} via ${entry.model}`);
    const resp = await callMagpie(entry.model);
    const code = extractJsCode(resp.rawText);
    const smoke = await smokeTestBot(entry.id, code);
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        botId: entry.id,
        model: entry.model,
        resolvedModel: resp.resolvedModel,
        promptHash: PROMPT_HASH,
        rawResponse: resp.rawText,
        usage: resp.usage,
        smokeOk: smoke.ok,
        smokeError: smoke.error || null,
      })}\n`,
    );
    if (!smoke.ok) throw new Error(`${entry.id} smoke failed: ${smoke.error}`);
    const file = `${entry.id}.mjs`;
    fs.writeFileSync(path.join(BOTS_DIR, file), `${code}\n`);
    const existing = manifest.bots.findIndex((b) => b.id === entry.id);
    const row = {
      id: entry.id,
      lab: entry.lab,
      isBaseline: false,
      displayName: entry.displayName,
      fullName: entry.fullName,
      colorHex: entry.colorHex,
      logoKey: entry.logoKey,
      file: `bots/${file}`,
      evalMode: 'Z0',
      codeSha256: crypto.createHash('sha256').update(`${code}\n`).digest('hex'),
    };
    if (existing >= 0) manifest.bots[existing] = row;
    else manifest.bots.push(row);
  }
  manifest.count = manifest.bots.length;
  manifest.promptHash = PROMPT_HASH;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  await main();
}
