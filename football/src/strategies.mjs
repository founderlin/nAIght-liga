// The archive is a source of two historical programs, never a source of official results.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyEvaluation } from './evaluation.mjs';
import { sha256 } from './match-runner.mjs';

const archive = fileURLToPath(new URL('../../docs/data/football-pk/bots/', import.meta.url));
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const originals = new Map([
  ['deepseek-flash', 'ef9a47208f36baef952d27640702485782dc4ea2bd967aaa4efae01739fea52f'],
  ['deepseek-v4-pro', 'a8e202ba9b8d448a0c7b83c9d8cacd2a9d3baad1306a7bd89aed375ee2de6883'],
]);

export const TEAMS = [
  { id: 'azure', colorHex: '#1675FA', keeperHex: '#C0F238' },
  { id: 'amber', colorHex: '#FF671C', keeperHex: '#B84AFB' },
];

export function historicalDemo() {
  const { cards } = read(archive, 'code_cards.json');
  const { bots } = read(archive, 'manifest.json');
  const strategies = Array.from(originals, ([id, hash]) => {
    const bot = bots.find((b) => b.id === id);
    const sourceCode = cards.find((b) => b.id === id)?.sourceCode;
    if (!sourceCode || bot?.codeSha256 !== hash || sha256(sourceCode) !== hash) throw new Error(`Demo hash mismatch: ${id}`);
    return { ...bot, sourceCode, label: bot.fullName };
  });
  return { mode: 'historical-demo', strategies };
}

export function loadEvaluation(dir) {
  const manifest = read(dir, 'manifest.json');
  const strategies = manifest.bots.map((bot) => ({
    ...bot, label: bot.fullName || bot.model || bot.id,
    sourceCode: fs.readFileSync(path.join(dir, path.basename(bot.file)), 'utf8'),
  }));
  verifyEvaluation(manifest, strategies);
  return { mode: 'evaluation', strategies };
}

// A model may occupy both seats. Never put source text into the live state.
export function participantsFor(bots) {
  return bots.map((bot, seat) => ({
    ...TEAMS[seat], modelId: bot.id, botId: `bot_${bot.id}`, model: bot.model,
    resolvedModel: bot.resolvedModel, fullName: bot.label, displayName: bot.label,
    isBaseline: false, lab: bot.lab, logoKey: bot.logoKey, style: bot.style,
    evalMode: bot.evalMode, codeSha256: bot.codeSha256, promptHash: bot.promptHash,
    batchId: bot.batchId, systemPromptHash: bot.systemPromptHash,
  }));
}
