#!/usr/bin/env node
// Baseline league + Bo5 + KOTH runner for 3v3 cage street football.
// Produces OpenSkill standings and featured spectator replays. No live model calls.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rating, rate, ordinal } from 'openskill';

import { buildEdl } from '../../broadcast/src/director.mjs';
import {
  SLICE_MATCH_ID,
  SLICE_SEED,
  buildCatalogHighlights,
  loadBaselineParticipants,
  runSandboxMatch,
} from './match-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const BOTS_DIR = path.join(ROOT, 'bots');
const REPLAYS_DIR = path.join(ROOT, 'replays');
const DOCS_DIR = path.join(REPO, 'docs', 'data', 'football');
const CATALOG_PATH = path.join(REPO, 'docs', 'data', 'catalog.json');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const text = `${JSON.stringify(obj)}\n`;
  fs.writeFileSync(filePath, text);
  return { bytes: Buffer.byteLength(text), sha256: sha256(text) };
}

function dramaScore(replay) {
  const goals = (replay.events || []).filter((e) => e.type === 'goal').length;
  const banks = (replay.events || []).filter((e) => e.type === 'wall_assist').length;
  const tackles = (replay.events || []).filter((e) => e.type === 'tackle').length;
  const golden = replay.summary?.goldenGoal ? 18 : 0;
  return goals * 8 + banks * 10 + Math.min(12, tackles) + golden;
}

async function playMatch({ matchId, seed, home, away, tournamentId }) {
  const { replay, initErrors } = await runSandboxMatch({
    seed,
    participants: [home, away],
    matchId,
    tournamentId,
  });
  if (Object.keys(initErrors).length) {
    throw new Error(`Init failed for ${matchId}: ${JSON.stringify(initErrors)}`);
  }
  const edl = buildEdl(replay, { fullRealtime: true, fps: 60 });
  const replayName = `${matchId}.replay.json`;
  const edlName = `${matchId}.edl.json`;
  const localReplay = writeJson(path.join(REPLAYS_DIR, replayName), replay);
  const localEdl = writeJson(path.join(REPLAYS_DIR, edlName), edl);
  writeJson(path.join(DOCS_DIR, replayName), replay);
  writeJson(path.join(DOCS_DIR, edlName), edl);
  const receipt = {
    matchId,
    seed,
    replaySha256: localReplay.sha256,
    replayBytes: localReplay.bytes,
    edlSha256: localEdl.sha256,
    edlBytes: localEdl.bytes,
    durationSec: replay.meta.durationSec,
    tickCount: replay.frames.length,
    score: replay.summary.score,
    winnerId: replay.summary.winnerId,
    goldenGoal: Boolean(replay.summary.goldenGoal),
    drama: dramaScore(replay),
  };
  writeJson(path.join(REPLAYS_DIR, `${matchId}.sha256.json`), receipt);
  writeJson(path.join(DOCS_DIR, `${matchId}.sha256.json`), receipt);
  return { replay, edl, receipt };
}

function catalogMatch({ id, title, subtitle, receipt, edl, replay, featured = false }) {
  return {
    id,
    game: 'street-football-3v3',
    renderer: 'street-football-3v3',
    defaultSkin: 'board',
    defaultView: 'play',
    supportsSkin: true,
    title,
    subtitle,
    seed: receipt.seed,
    durationSec: receipt.durationSec,
    tickCount: receipt.tickCount,
    isFeatured: featured,
    isCotEnriched: false,
    engineLabel: '60fps 确定性物理引擎 · street-football/1',
    replayUrl: `./data/football/${id}.replay.json`,
    edlUrl: `./data/football/${id}.edl.json`,
    replaySha256: receipt.replaySha256,
    replayBytes: receipt.replayBytes,
    edlBytes: receipt.edlBytes,
    totalFrames: edl.totalFrames,
    fps: 60,
    highlights: buildCatalogHighlights(replay),
  };
}

function publishBots(participants) {
  fs.mkdirSync(path.join(DOCS_DIR, 'bots'), { recursive: true });
  for (const team of participants) {
    fs.copyFileSync(path.join(BOTS_DIR, team.file), path.join(DOCS_DIR, 'bots', team.file));
  }
  const manifest = {
    schema: 'botstudio.arena-bots/1',
    game: 'street-football-3v3',
    count: participants.length,
    bots: participants.map((p) => ({
      id: p.id,
      lab: 'Baseline',
      isBaseline: true,
      displayName: p.displayName,
      fullName: p.fullName,
      colorHex: p.colorHex,
      logoKey: p.logoKey,
      file: `bots/${p.file}`,
      evalMode: 'baseline',
      style: p.style,
      codeSha256: p.codeSha256,
    })),
  };
  writeJson(path.join(DOCS_DIR, 'bots', 'manifest.json'), manifest);
  writeJson(path.join(REPLAYS_DIR, 'manifest.json'), manifest);
}

export async function runLeague() {
  const teams = loadBaselineParticipants();
  if (teams.length < 4 || teams.length > 6) {
    throw new Error(`Expected 4-6 baseline teams, got ${teams.length}`);
  }
  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  publishBots(teams);

  const ratings = new Map(teams.map((t) => [t.id, rating()]));
  const table = new Map(
    teams.map((t) => [
      t.id,
      { id: t.id, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, matches: 0 },
    ]),
  );

  const leagueMatches = [];
  let seedCursor = 2026122301;
  for (let i = 0; i < teams.length; i++) {
    for (let j = i + 1; j < teams.length; j++) {
      const home = teams[i];
      const away = teams[j];
      const matchId =
        home.id === 'baseline-press' && away.id === 'baseline-counter'
          ? SLICE_MATCH_ID
          : `football_league_${home.id}_vs_${away.id}`;
      const seed = matchId === SLICE_MATCH_ID ? SLICE_SEED : seedCursor++;
      const played = await playMatch({
        matchId,
        seed,
        home,
        away,
        tournamentId: 'football_baseline_league',
      });
      leagueMatches.push({ home, away, ...played });

      const score = played.replay.summary.score;
      const homeRow = table.get(home.id);
      const awayRow = table.get(away.id);
      homeRow.matches += 1;
      awayRow.matches += 1;
      homeRow.goalsFor += score[0];
      homeRow.goalsAgainst += score[1];
      awayRow.goalsFor += score[1];
      awayRow.goalsAgainst += score[0];
      let rank = [1, 1];
      if (played.replay.summary.winnerId === home.id) {
        homeRow.wins += 1;
        awayRow.losses += 1;
        rank = [1, 2];
      } else if (played.replay.summary.winnerId === away.id) {
        awayRow.wins += 1;
        homeRow.losses += 1;
        rank = [2, 1];
      } else {
        homeRow.draws += 1;
        awayRow.draws += 1;
      }
      const [nextHome, nextAway] = rate([[ratings.get(home.id)], [ratings.get(away.id)]], { rank });
      ratings.set(home.id, nextHome[0]);
      ratings.set(away.id, nextAway[0]);
      console.log(`[league] ${matchId} ${score[0]}:${score[1]} winner=${played.replay.summary.winnerId || 'draw'}`);
    }
  }

  const standings = teams
    .map((t) => {
      const r = ratings.get(t.id);
      const row = table.get(t.id);
      const ord = ordinal(r);
      return {
        id: t.id,
        lab: 'Baseline',
        isBaseline: true,
        displayName: t.displayName,
        fullName: t.fullName,
        colorHex: t.colorHex,
        evalMode: 'baseline',
        mu: Math.round(r.mu * 1000) / 1000,
        sigma: Math.round(r.sigma * 1000) / 1000,
        ordinal: Math.round(ord * 1000) / 1000,
        elo: Math.round(1500 + ord * 25),
        wins: row.wins,
        draws: row.draws,
        losses: row.losses,
        matches: row.matches,
        goalsFor: row.goalsFor,
        goalsAgainst: row.goalsAgainst,
        winRatePct: row.matches ? Math.round((row.wins / row.matches) * 100) : 0,
      };
    })
    .sort((a, b) => b.ordinal - a.ordinal || b.goalsFor - a.goalsFor)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));

  const featuredLeague = [...leagueMatches].sort((a, b) => b.receipt.drama - a.receipt.drama)[0];

  const top = standings.slice(0, 2).map((row) => teams.find((t) => t.id === row.id));
  const bo5 = [];
  let homeWins = 0;
  let awayWins = 0;
  for (let round = 1; round <= 5 && homeWins < 3 && awayWins < 3; round++) {
    const played = await playMatch({
      matchId: `football_bo5_r${round}`,
      seed: 2026122400 + round,
      home: top[0],
      away: top[1],
      tournamentId: 'football_baseline_bo5',
    });
    if (played.replay.summary.winnerId === top[0].id) homeWins += 1;
    else if (played.replay.summary.winnerId === top[1].id) awayWins += 1;
    bo5.push(played);
    console.log(`[bo5] r${round} ${played.replay.summary.score.join(':')} series ${homeWins}-${awayWins}`);
  }

  const kothOrder = [...standings].reverse();
  let king = teams.find((t) => t.id === kothOrder[0].id);
  const koth = [];
  for (let i = 1; i < kothOrder.length; i++) {
    const challenger = teams.find((t) => t.id === kothOrder[i].id);
    const played = await playMatch({
      matchId: `football_koth_b${i}`,
      seed: 2026122500 + i,
      home: king,
      away: challenger,
      tournamentId: 'football_baseline_koth',
    });
    const winnerId = played.replay.summary.winnerId;
    if (winnerId === challenger.id) king = challenger;
    koth.push({ kingId: played.replay.participants[0].id, challengerId: challenger.id, winnerId, ...played });
    console.log(`[koth] b${i} ${played.replay.summary.score.join(':')} king=${king.id}`);
  }

  const leaderboard = {
    schema: 'botstudio.arena-leaderboard/1',
    game: 'street-football-3v3',
    tournamentId: 'football_baseline_league',
    ratingSystem: 'openskill-plackett-luce',
    baselineOnly: true,
    magpieReachable: false,
    liveModelRun: false,
    generatedAt: new Date().toISOString(),
    standings,
    matches: leagueMatches.map((m) => ({
      matchId: m.receipt.matchId,
      seed: m.receipt.seed,
      homeId: m.home.id,
      awayId: m.away.id,
      score: m.receipt.score,
      winnerId: m.receipt.winnerId,
      replaySha256: m.receipt.replaySha256,
      drama: m.receipt.drama,
    })),
    bo5: {
      homeId: top[0].id,
      awayId: top[1].id,
      series: [homeWins, awayWins],
      winnerId: homeWins > awayWins ? top[0].id : awayWins > homeWins ? top[1].id : null,
      rounds: bo5.map((r) => r.receipt),
    },
    koth: {
      championId: king.id,
      bouts: koth.map((b) => ({
        matchId: b.receipt.matchId,
        kingId: b.kingId,
        challengerId: b.challengerId,
        winnerId: b.winnerId,
        score: b.receipt.score,
        replaySha256: b.receipt.replaySha256,
      })),
    },
  };
  writeJson(path.join(REPLAYS_DIR, 'leaderboard.json'), leaderboard);
  writeJson(path.join(DOCS_DIR, 'leaderboard.json'), leaderboard);

  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  catalog.audit = {
    ...(catalog.audit || {}),
    footballPromptUrl: './data/audit/football_prompt.json',
    footballBotsAuditUrl: './data/audit/football_bots_audit.json',
    footballMatchesAuditUrl: './data/audit/football_matches_audit.json',
  };
  const matches = [];
  matches.push(
    catalogMatch({
      id: featuredLeague.receipt.matchId,
      title: `主推局 · ${featuredLeague.home.displayName} vs ${featuredLeague.away.displayName} · ${featuredLeague.receipt.score.join(':')}`,
      subtitle: `Baseline 联赛 · ${featuredLeague.receipt.durationSec}s · Seed ${featuredLeague.receipt.seed}`,
      receipt: featuredLeague.receipt,
      edl: featuredLeague.edl,
      replay: featuredLeague.replay,
      featured: true,
    }),
  );
  for (const m of leagueMatches) {
    if (m.receipt.matchId === featuredLeague.receipt.matchId) continue;
    matches.push(
      catalogMatch({
        id: m.receipt.matchId,
        title: `联赛 · ${m.home.displayName} vs ${m.away.displayName} · ${m.receipt.score.join(':')}`,
        subtitle: `Baseline 循环赛 · Seed ${m.receipt.seed}`,
        receipt: m.receipt,
        edl: m.edl,
        replay: m.replay,
      }),
    );
  }
  for (const r of bo5) {
    matches.push(
      catalogMatch({
        id: r.receipt.matchId,
        title: `Bo5 · ${top[0].displayName} vs ${top[1].displayName} · ${r.receipt.score.join(':')}`,
        subtitle: `Baseline 五局三胜 · Seed ${r.receipt.seed}`,
        receipt: r.receipt,
        edl: r.edl,
        replay: r.replay,
      }),
    );
  }
  for (const b of koth) {
    matches.push(
      catalogMatch({
        id: b.receipt.matchId,
        title: `KOTH · ${b.receipt.matchId} · ${b.receipt.score.join(':')}`,
        subtitle: `Baseline 擂台 · Seed ${b.receipt.seed}`,
        receipt: b.receipt,
        edl: b.edl,
        replay: b.replay,
      }),
    );
  }

  catalog.games['street-football-3v3'] = {
    id: 'street-football-3v3',
    name: 'AI 3v3 笼式街球',
    shortName: '笼式街球',
    engineLabel: '60fps 确定性物理引擎 · street-football/1',
    leaderboardUrl: './data/football/leaderboard.json',
    manifestUrl: './data/football/bots/manifest.json',
    codeCardsUrl: './data/football/bots/code_cards.json',
    featuredMatchId: featuredLeague.receipt.matchId,
    matches,
  };
  fs.writeFileSync(CATALOG_PATH, `${JSON.stringify(catalog)}\n`);
  return leaderboard;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const leaderboard = await runLeague();
  console.log(JSON.stringify({ champion: leaderboard.standings[0]?.id, matches: leaderboard.matches.length }, null, 2));
}
