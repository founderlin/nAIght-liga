#!/usr/bin/env node
// Refresh code hashes in bots/manifest.json and publish the team sources to docs/data/football/bots.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BOTS_DIR, loadBaselineParticipants } from './match-runner.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(REPO, 'docs/data/football/bots');

export function generateCodeCards() {
  const teams = loadBaselineParticipants();
  const manifestPath = path.join(BOTS_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.bots = manifest.bots.map((bot) => ({ ...bot, codeSha256: teams.find((t) => t.id === bot.id).codeSha256 }));

  const payload = {
    schema: 'botstudio.arena-code-cards/1', game: 'street-football-3v3', count: teams.length,
    cards: teams.map((t) => ({
      id: t.id, displayName: t.displayName, nameZh: t.nameZh, fullName: t.fullName, lab: t.lab, isBaseline: t.isBaseline,
      colorHex: t.colorHex, tagline: t.tagline, codeSha256: t.codeSha256, sourceCode: t.sourceCode,
    })),
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  fs.writeFileSync(path.join(OUT, 'code_cards.json'), `${JSON.stringify(payload)}\n`);
  for (const t of teams) fs.copyFileSync(path.join(BOTS_DIR, t.file), path.join(OUT, t.file));
  return payload;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify({ count: generateCodeCards().count }));
}
