import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const MODEL = 'gpt-5.4-nano-2026-03-17';
const API_URL = 'https://api.openai.com/v1/responses';
const LOCAL_ENV = new URL('../.env.openai.local', import.meta.url);
const MAX_INPUT_TOKENS = 400_000;
const MAX_OUTPUT_TOKENS = 32;
const BUDGET_USD = 0.10;
const EXPECTED_TEXT = 'PASS';
const API_ERROR_CODES = new Set([
  'api_key_spend_limit_exceeded', 'insufficient_quota', 'invalid_api_key',
  'model_not_found', 'rate_limit_exceeded',
]);

// Standard USD per million tokens. The budget allows the entire model context
// at uncached rates, the full output allowance, and a 10% pricing margin.
function tokenCost(input, output, cached = 0) {
  return Number((((input - cached) * 0.20 + cached * 0.02 + output * 1.25) / 1_000_000).toFixed(9));
}

const WORST_CASE_USD = Number((tokenCost(MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS) * 1.10).toFixed(9));

function report(status, fields = {}) {
  return {
    status, httpStatus: null, model: MODEL, resolvedModel: null,
    inputTokens: null, outputTokens: null, costUsd: null,
    budgetUsd: BUDGET_USD, worstCaseUsd: WORST_CASE_USD, ...fields,
  };
}

function withinRange(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

export async function runOpenAISmoke(apiKey, send = fetch) {
  if (WORST_CASE_USD > BUDGET_USD) return report('budget_exceeded', { costUsd: 0 });
  if (!apiKey?.startsWith('sk-proj-')) return report('missing_project_key', { costUsd: 0 });

  let response;
  try {
    response = await send(API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        input: 'Synthetic football test: reply with exactly the single word PASS.',
        max_output_tokens: MAX_OUTPUT_TOKENS,
        reasoning: { effort: 'none' },
        service_tier: 'default',
        store: false,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return report('transport_error');
  }

  const evidence = { httpStatus: response.status };
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const code = result?.error?.code;
    const apiErrorCode = API_ERROR_CODES.has(code) ? code : null;
    return report('http_error', { ...evidence, apiErrorCode });
  }

  const usage = result?.usage;
  const inputTokens = usage?.input_tokens;
  const outputTokens = usage?.output_tokens;
  const cachedTokens = usage?.input_tokens_details?.cached_tokens ?? 0;
  if (result?.model === MODEL) evidence.resolvedModel = MODEL;
  if (withinRange(inputTokens, MAX_INPUT_TOKENS) && withinRange(outputTokens, MAX_OUTPUT_TOKENS)
      && withinRange(cachedTokens, inputTokens)) {
    Object.assign(evidence, { inputTokens, outputTokens });
    if (evidence.resolvedModel) evidence.costUsd = tokenCost(inputTokens, outputTokens, cachedTokens);
  }

  if (!result) return report('invalid_response', evidence);
  if (!evidence.resolvedModel) return report('unexpected_model', evidence);
  if (result.status !== 'completed') {
    return report(result.status === 'incomplete' ? 'incomplete' : 'response_failed', evidence);
  }
  if (evidence.costUsd === undefined) return report('usage_unavailable', evidence);

  const output = Array.isArray(result.output) ? result.output : [];
  const text = output.flatMap(item => Array.isArray(item?.content) ? item.content : [])
    .filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text).join('').trim();
  return report(text === EXPECTED_TEXT ? 'passed' : 'unexpected_output', evidence);
}

async function main(args) {
  if (!args.length) return report('dry_run', { costUsd: 0 });
  if (args.length !== 1 || args[0] !== '--live') return report('invalid_arguments', { costUsd: 0 });

  let apiKey;
  try {
    const env = parseEnv(await readFile(LOCAL_ENV, 'utf8'));
    apiKey = env.OPENAI_API_KEY?.trim();
  } catch (error) {
    const status = error.code === 'ENOENT' ? 'missing_project_key' : 'local_env_unreadable';
    return report(status, { costUsd: 0 });
  }
  return runOpenAISmoke(apiKey);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await main(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'dry_run' && result.status !== 'passed') process.exitCode = 1;
}
