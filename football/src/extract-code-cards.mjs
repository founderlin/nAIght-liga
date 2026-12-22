#!/usr/bin/env node
// Extract football code cards from bots/manifest.json and source files.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const BOTS_DIR = path.join(ROOT, 'bots');

const TACTIC_DETECTORS = [
  { tag: '高位压迫', test: (src) => /\bpress|hunter|chase\b/i.test(src) },
  { tag: '防守反击', test: (src) => /\bsweeper|ownGoalX|counter\b/i.test(src) },
  { tag: '撞墙折射', test: (src) => /\bwallY|bank|wide\b/i.test(src) },
  { tag: '控球传导', test: (src) => /\bpossess|short pass|kickPower: 0\.5/i.test(src) },
  { tag: '轮转换位', test: (src) => /\brotate|tick % 90/i.test(src) },
  { tag: '直接打门', test: (src) => /\blong shots|kickPower = Math\.abs/i.test(src) },
];

export function generateCodeCards() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const cards = manifest.bots.map((bot) => {
    const file = String(bot.file || '').replace(/^bots\//, '');
    const sourceCode = fs.readFileSync(path.join(BOTS_DIR, file), 'utf8');
    const codeSha256 = crypto.createHash('sha256').update(sourceCode).digest('hex');
    if (bot.codeSha256 && bot.codeSha256 !== codeSha256) {
      throw new Error(`SHA-256 mismatch for ${bot.id}`);
    }
    const tacticTags = TACTIC_DETECTORS.filter((d) => d.test(sourceCode)).map((d) => d.tag);
    if (!tacticTags.length) tacticTags.push('实时攻防');
    return {
      id: bot.id,
      displayName: bot.displayName,
      fullName: bot.fullName,
      lab: bot.lab,
      isBaseline: bot.isBaseline !== false,
      colorHex: bot.colorHex,
      codeSha256,
      tacticTags,
      sourceCode,
    };
  });
  const payload = {
    schema: 'botstudio.arena-code-cards/1',
    game: 'street-football-3v3',
    count: cards.length,
    cards,
  };
  const text = `${JSON.stringify(payload)}\n`;
  fs.writeFileSync(path.join(BOTS_DIR, 'code_cards.json'), text);
  fs.mkdirSync(path.join(REPO, 'docs', 'data', 'football', 'bots'), { recursive: true });
  fs.writeFileSync(path.join(REPO, 'docs', 'data', 'football', 'bots', 'code_cards.json'), text);
  return payload;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const cards = generateCodeCards();
  console.log(JSON.stringify({ count: cards.count }, null, 2));
}
