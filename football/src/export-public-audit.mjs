#!/usr/bin/env node
// Export sanitized public football audit bundles. No secrets, no live-model claims.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadBaselineParticipants, sha256 } from './match-runner.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AUDIT_DIR = path.join(REPO, 'audit/football');
const DOCS_AUDIT = path.join(REPO, 'docs/data/audit');

export function exportPublicAudit() {
  const prompt = JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, 'prompt.json'), 'utf8'));
  if (sha256(prompt.userPrompt) !== prompt.promptHash) throw new Error('promptHash mismatch in audit/football/prompt.json');
  const lb = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/data/football/leaderboard.json'), 'utf8'));
  const teams = loadBaselineParticipants();
  const head = { site: 'harzva.online', game: 'street-football-3v3', baselineOnly: teams.every((t) => t.isBaseline), liveModelRun: false };

  const bots = {
    schema: 'botstudio.arena-bots-audit/1', ...head, promptHash: prompt.promptHash, count: teams.length,
    bots: teams.map((t) => ({ id: t.id, lab: t.lab, isBaseline: t.isBaseline, displayName: t.displayName, codeSha256: t.codeSha256, evalMode: t.evalMode })),
    exportedAt: lb.generatedAt,
  };
  const matches = {
    schema: 'botstudio.arena-matches-audit/1', ...head, rulesVersion: lb.rulesVersion,
    reproduce: 'node football/src/verify-published.mjs',
    matches: lb.matches,
    exportedAt: lb.generatedAt,
  };
  for (const [name, obj] of Object.entries({ prompt, bots_audit: bots, matches_audit: matches })) {
    fs.writeFileSync(path.join(DOCS_AUDIT, `football_${name}.json`), `${JSON.stringify(obj)}\n`);
    fs.writeFileSync(path.join(AUDIT_DIR, `${name}.json`), `${JSON.stringify(obj, null, 2)}\n`);
  }
  return { bots: bots.count, matches: matches.matches.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(exportPublicAudit()));
}
