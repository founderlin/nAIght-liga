#!/usr/bin/env node
// Export sanitized public football audit bundles. No secrets, no live-model claims.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const PROMPT_PATH = path.join(REPO, 'audit', 'football', 'prompt.json');
const MANIFEST_PATH = path.join(ROOT, 'bots', 'manifest.json');
const CARDS_PATH = path.join(ROOT, 'bots', 'code_cards.json');
const LEADERBOARD_PATH = path.join(ROOT, 'replays', 'leaderboard.json');
const AUDIT_DIR = path.join(REPO, 'audit', 'football');
const DOCS_AUDIT = path.join(REPO, 'docs', 'data', 'audit');

function writeBoth(name, obj) {
  const text = `${JSON.stringify(obj)}\n`;
  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  fs.mkdirSync(DOCS_AUDIT, { recursive: true });
  fs.writeFileSync(path.join(AUDIT_DIR, name), text);
  fs.writeFileSync(path.join(DOCS_AUDIT, name.replace(/^/, 'football_').replace('football_football_', 'football_')), text);
}

function main() {
  const prompt = JSON.parse(fs.readFileSync(PROMPT_PATH, 'utf8'));
  const computed = crypto.createHash('sha256').update(prompt.userPrompt).digest('hex');
  if (computed !== prompt.promptHash) {
    throw new Error(`promptHash mismatch: ${computed} vs ${prompt.promptHash}`);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const cards = fs.existsSync(CARDS_PATH) ? JSON.parse(fs.readFileSync(CARDS_PATH, 'utf8')) : { cards: [] };
  const leaderboard = JSON.parse(fs.readFileSync(LEADERBOARD_PATH, 'utf8'));

  const botsAudit = {
    schema: 'botstudio.arena-bots-audit/1',
    site: 'harzva.online',
    game: 'street-football-3v3',
    promptHash: prompt.promptHash,
    count: manifest.bots.length,
    baselineOnly: manifest.bots.every((b) => b.isBaseline),
    liveModelRun: false,
    bots: manifest.bots.map((bot) => {
      const card = (cards.cards || []).find((c) => c.id === bot.id);
      return {
        id: bot.id,
        lab: bot.lab,
        isBaseline: bot.isBaseline !== false,
        displayName: bot.displayName,
        codeSha256: bot.codeSha256 || card?.codeSha256 || null,
        evalMode: bot.evalMode || 'baseline',
      };
    }),
    exportedAt: new Date().toISOString(),
  };

  const matchesAudit = {
    schema: 'botstudio.arena-matches-audit/1',
    site: 'harzva.online',
    game: 'street-football-3v3',
    baselineOnly: true,
    liveModelRun: false,
    matches: [
      ...(leaderboard.matches || []),
      ...((leaderboard.bo5?.rounds || []).map((r) => ({ matchId: r.matchId, seed: r.seed, replaySha256: r.replaySha256, score: r.score, winnerId: r.winnerId }))),
      ...((leaderboard.koth?.bouts || []).map((b) => ({ matchId: b.matchId, replaySha256: b.replaySha256, score: b.score, winnerId: b.winnerId }))),
    ],
    exportedAt: new Date().toISOString(),
  };

  fs.mkdirSync(DOCS_AUDIT, { recursive: true });
  fs.writeFileSync(path.join(DOCS_AUDIT, 'football_prompt.json'), `${JSON.stringify(prompt)}\n`);
  fs.writeFileSync(path.join(AUDIT_DIR, 'prompt.json'), `${JSON.stringify(prompt, null, 2)}\n`);
  fs.writeFileSync(path.join(DOCS_AUDIT, 'football_bots_audit.json'), `${JSON.stringify(botsAudit)}\n`);
  fs.writeFileSync(path.join(AUDIT_DIR, 'bots_audit.json'), `${JSON.stringify(botsAudit, null, 2)}\n`);
  fs.writeFileSync(path.join(DOCS_AUDIT, 'football_matches_audit.json'), `${JSON.stringify(matchesAudit)}\n`);
  fs.writeFileSync(path.join(AUDIT_DIR, 'matches_audit.json'), `${JSON.stringify(matchesAudit, null, 2)}\n`);
  return { bots: botsAudit.count, matches: matchesAudit.matches.length };
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  console.log(JSON.stringify(main(), null, 2));
}
