import crypto from 'node:crypto';
import fs from 'node:fs';

import { LIVE_RULES } from './physics.mjs';

const PROMPT_FILE = 'prompt-v4.json';
const prompt = JSON.parse(fs.readFileSync(new URL(`../../audit/football/${PROMPT_FILE}`, import.meta.url), 'utf8'));
export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const SYSTEM_PROMPT = prompt.systemPrompt;
export const ARENA_PROMPT = prompt.userPrompt;
export const PROMPT_HASH = sha256(ARENA_PROMPT);
export const SYSTEM_PROMPT_HASH = sha256(SYSTEM_PROMPT);
if (prompt.rulesVersion !== LIVE_RULES || prompt.promptHash !== PROMPT_HASH || prompt.systemPromptHash !== SYSTEM_PROMPT_HASH) {
  throw new Error(`Invalid rules version or prompt hash in audit/football/${PROMPT_FILE}`);
}

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;

// Check the entire batch even when only two of its strategies will play. Re-hash
// the selected files against the original manifest, not a loader-supplied hash.
export function verifyEvaluation(manifest, bots) {
  if (manifest?.schema !== 'botstudio.arena-bots/1' || manifest.game !== 'street-football-3v3' ||
      manifest.rulesVersion !== LIVE_RULES || !nonempty(manifest.batchId) || manifest.status !== 'complete' ||
      !Array.isArray(manifest.failures) || manifest.failures.length || !Array.isArray(manifest.bots) ||
      !Array.isArray(manifest.requestedModels) || !manifest.count || manifest.count !== manifest.bots.length ||
      manifest.count !== manifest.requestedModels.length || new Set(manifest.requestedModels).size !== manifest.count) {
    throw new Error(`Official evaluation requires a complete successful ${LIVE_RULES} batch`);
  }
  if (manifest.evalMode !== 'Z0' || manifest.promptHash !== PROMPT_HASH || manifest.systemPromptHash !== SYSTEM_PROMPT_HASH) {
    throw new Error(`Official evaluation requires Z0 and the current ${LIVE_RULES} prompt hashes`);
  }
  const byId = new Map();
  for (const [index, bot] of manifest.bots.entries()) {
    if (!nonempty(bot?.id) || !/^[a-z0-9][a-z0-9._-]*$/.test(bot.id) || byId.has(bot.id) ||
        !nonempty(bot.model) || bot.model !== manifest.requestedModels[index] || !nonempty(bot.fullName) ||
        bot.batchId !== manifest.batchId || bot.file !== `${bot.id}.mjs` || bot.isBaseline !== false ||
        bot.evalMode !== 'Z0' || bot.attempt !== 1 || bot.smokeOk !== true ||
        bot.promptHash !== PROMPT_HASH || bot.systemPromptHash !== SYSTEM_PROMPT_HASH ||
        !/^[a-f0-9]{64}$/.test(bot.codeSha256)) {
      throw new Error(`Invalid Z0 evaluation record at index ${index}`);
    }
    byId.set(bot.id, bot);
  }
  if (!Array.isArray(bots) || !bots.length) throw new Error('No evaluation strategies selected');
  for (const bot of bots) {
    const row = byId.get(bot?.id);
    if (!row || Object.keys(row).some((key) => row[key] !== bot[key])) {
      throw new Error(`Duplicate, unknown or mismatched evaluation strategy: ${bot?.id}`);
    }
    if (!nonempty(bot.sourceCode) || sha256(bot.sourceCode) !== row.codeSha256) {
      throw new Error(`Source hash mismatch for ${bot.id}`);
    }
    byId.delete(bot.id);
  }
}
