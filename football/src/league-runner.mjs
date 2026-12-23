#!/usr/bin/env node
// Plays the whole baseline season and publishes it to docs/data. Every fixture is a match of five
// games, each game to ten goals, sides swapping every game, all five played:
//   league  every pairing once, rated game by game with OpenSkill
//   final   the top two of the table
//   koth    king of the hill, lowest rank defends first
// Every game is published with its seed, trajectory hash and replay.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ordinal, rate, rating } from 'openskill';

import { exportPublicAudit } from './export-public-audit.mjs';
import { generateCodeCards } from './extract-code-cards.mjs';
import { loadBaselineParticipants, runSandboxMatch, sha256 } from './match-runner.mjs';
import { ARENA_CONFIG, RULES_VERSION } from './physics.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(REPO, 'docs/data/football');
const CATALOG_PATH = path.join(REPO, 'docs/data/catalog.json');
const GAME = 'street-football-3v3';
const ENGINE_LABEL = `60Hz 确定性引擎 · ${RULES_VERSION}`;
const GAMES_PER_MATCH = 5;
const PARALLEL = 5;
const short = (team) => team.id.replace('baseline-', '');
const round3 = (v) => Math.round(v * 1000) / 1000;

const HIGHLIGHT_LABEL = {
  goal: '进球', bank_goal: '折射进球', save: '扑救', post: '击中门框', slide_tackle: '铲球断下',
};

/** How much a game is worth watching: close, with lead changes, saves and curling goals. */
function drama({ summary, events }) {
  const [a, b] = summary.score;
  const goals = events.filter((e) => e.type === 'goal');
  const n = (type) => Math.min(8, events.filter((e) => e.type === type).length);
  let lead = 0;
  let swings = 0;
  for (const g of goals) {
    const now = Math.sign(g.score[0] - g.score[1]);
    if (now && now !== lead) swings += 1;
    if (now) lead = now;
  }
  return 40 - Math.abs(a - b) * 5 + swings * 6 + n('save') + n('post') + n('slide_tackle') + goals.filter((g) => g.style === 'curve').length * 2;
}

async function play({ matchId, seed, home, away, tournamentId }) {
  const { replay, initErrors, cpuStatsById } = await runSandboxMatch({ matchId, seed, participants: [home, away], tournamentId });
  const strikes = Object.values(cpuStatsById).reduce((n, s) => n + s.cpuStrikes + s.runtimeErrors, 0);
  if (Object.keys(initErrors).length || strikes) throw new Error(`${matchId}: baseline faulted ${JSON.stringify({ initErrors, cpuStatsById })}`);
  return { matchId, seed, home, away, replay, drama: drama(replay) };
}

async function playAll(fixtures) {
  const results = new Array(fixtures.length);
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < fixtures.length) {
      const i = next++;
      results[i] = await play(fixtures[i]);
      if ((i + 1) % 20 === 0) console.log(`[season] game ${i + 1}/${fixtures.length}`);
    }
  }));
  return results;
}

function gamesOf({ id, stage, seed, home, away }) {
  return Array.from({ length: GAMES_PER_MATCH }, (_, i) => {
    const [h, a] = i % 2 ? [away, home] : [home, away];
    return { matchId: `${id}_g${i + 1}`, seed: seed + i, home: h, away: a, tournamentId: `football_baseline_${stage}` };
  });
}

/** Round-robin order: every round uses each team once. */
function leagueFixtures(teams) {
  const n = teams.length;
  const ring = [...teams];
  const fixtures = [];
  for (let r = 0; r < n - 1; r++) {
    for (let k = 0; k < n / 2; k++) {
      const pair = [ring[k], ring[n - 1 - k]];
      if ((r + k) % 2) pair.reverse();
      const [home, away] = pair;
      fixtures.push({ id: `football_league_${short(home)}_${short(away)}`, stage: 'league', round: r + 1, seed: 2026122300 + fixtures.length * 10 + 1, home, away });
    }
    ring.splice(1, 0, ring.pop());
  }
  return fixtures;
}

/** Totals are always given as [home, away] of the fixture, whichever side each team played on. */
function settle(fixture, games) {
  const wins = [0, 0];
  const goals = [0, 0];
  for (const g of games) {
    const { winnerId, score } = g.replay.summary;
    const flip = g.home.id !== fixture.home.id;
    goals[0] += score[flip ? 1 : 0];
    goals[1] += score[flip ? 0 : 1];
    if (winnerId) wins[winnerId === fixture.home.id ? 0 : 1] += 1;
  }
  const lead = wins[0] - wins[1] || goals[0] - goals[1];
  return { ...fixture, games, wins, goals, winner: lead > 0 ? fixture.home : lead < 0 ? fixture.away : null };
}

function rank(teams, series) {
  const ratings = new Map(teams.map((t) => [t.id, rating()]));
  const rows = new Map(teams.map((t) => [t.id, { wins: 0, losses: 0, matches: 0, gamesWon: 0, gamesLost: 0, goalsFor: 0, goalsAgainst: 0, form: [], stats: {} }]));
  for (const s of series) {
    [s.home, s.away].forEach((team, side) => {
      const row = rows.get(team.id);
      row.matches += 1;
      row[s.winner === team ? 'wins' : 'losses'] += 1;
      row.gamesWon += s.wins[side];
      row.gamesLost += s.wins[1 - side];
      row.goalsFor += s.goals[side];
      row.goalsAgainst += s.goals[1 - side];
      row.form.push(s.winner === team ? 'W' : 'L');
    });
    for (const g of s.games) {
      const { winnerId, matchStats } = g.replay.summary;
      for (const m of matchStats) {
        const { stats } = rows.get(m.id);
        for (const [k, v] of Object.entries(m)) if (typeof v === 'number') stats[k] = (stats[k] || 0) + v;
      }
      const places = winnerId === g.home.id ? [1, 2] : winnerId === g.away.id ? [2, 1] : [1, 1];
      const [[h], [a]] = rate([[ratings.get(g.home.id)], [ratings.get(g.away.id)]], { rank: places });
      ratings.set(g.home.id, h);
      ratings.set(g.away.id, a);
    }
  }
  return teams
    .map((t) => {
      const { stats, ...row } = rows.get(t.id);
      const r = ratings.get(t.id);
      const games = row.matches * GAMES_PER_MATCH;
      return {
        id: t.id, lab: 'Baseline', isBaseline: true, displayName: t.displayName, shortName: t.shortName, nameZh: t.nameZh,
        tagline: t.tagline, colorHex: t.colorHex, evalMode: 'baseline', style: t.style,
        mu: round3(r.mu), sigma: round3(r.sigma), ordinal: round3(ordinal(r)), elo: Math.round(1500 + ordinal(r) * 25),
        ...row, winRatePct: Math.round((row.gamesWon / games) * 100),
        perGame: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, Math.round((v / games) * 10) / 10])),
      };
    })
    .sort((a, b) => b.wins - a.wins || b.gamesWon - a.gamesWon || b.goalsFor - b.goalsAgainst - (a.goalsFor - a.goalsAgainst))
    .map((row, i) => ({ rank: i + 1, ...row }));
}

function publishGame(m, seriesId, stage, game) {
  const text = `${JSON.stringify(m.replay)}\n`;
  fs.writeFileSync(path.join(OUT, `${m.matchId}.replay.json`), text);
  const { summary, meta, highlights } = m.replay;
  return {
    id: m.matchId, game: GAME, renderer: GAME, stage, seriesId, gameNo: game,
    title: `第 ${game} 局 · ${m.home.nameZh} ${summary.score.join(':')} ${m.away.nameZh}`,
    homeId: m.home.id, awayId: m.away.id, score: summary.score, winnerId: summary.winnerId,
    seed: m.seed, durationSec: meta.durationSec, fps: 60, engineLabel: ENGINE_LABEL,
    replayUrl: `./data/football/${m.matchId}.replay.json`, replaySha256: sha256(text), replayBytes: Buffer.byteLength(text),
    trajectorySha256: meta.trajectorySha256,
    highlights: highlights.map((h) => ({ kind: h.kind, tick: h.peakTick, actorId: h.actorId, label: HIGHLIGHT_LABEL[h.kind] })),
  };
}

export async function runSeason() {
  const teams = loadBaselineParticipants();
  const byId = (id) => teams.find((t) => t.id === id);

  const fixtures = leagueFixtures(teams);
  const flat = await playAll(fixtures.flatMap(gamesOf));
  const league = fixtures.map((f, i) => settle(f, flat.slice(i * GAMES_PER_MATCH, (i + 1) * GAMES_PER_MATCH)));
  const standings = rank(teams, league);

  const [first, second] = standings.slice(0, 2).map((s) => byId(s.id));
  const finalFixture = { id: 'football_final', stage: 'final', seed: 2026122501, home: first, away: second };
  const final = settle(finalFixture, await playAll(gamesOf(finalFixture)));

  const queue = [...standings].reverse().map((s) => byId(s.id));
  let king = queue.shift();
  let streak = 0;
  const koth = [];
  for (const [i, challenger] of queue.entries()) {
    const fixture = { id: `football_koth_b${i + 1}`, stage: 'koth', seed: 2026122601 + i * 10, home: king, away: challenger };
    const s = settle(fixture, await playAll(gamesOf(fixture)));
    // The king keeps the hill unless beaten.
    const dethroned = s.winner === challenger;
    koth.push({ ...s, bout: i + 1, kingId: king.id, challengerId: challenger.id, streakBefore: streak, dethroned });
    streak = dethroned ? 1 : streak + 1;
    if (dethroned) king = challenger;
  }

  // Nothing published is touched until every match has been played.
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'bots'), { recursive: true });
  generateCodeCards();

  const matches = [];
  const series = [final, ...koth, ...league].map(({ games, home, away, winner, seed, ...s }) => {
    const published = games.map((g, i) => publishGame(g, s.id, s.stage, i + 1));
    matches.push(...published);
    return { ...s, homeId: home.id, awayId: away.id, winnerId: winner?.id ?? null, drama: games.reduce((n, g) => n + g.drama, 0), gameIds: published.map((g) => g.id) };
  });
  const decider = final.games.reduce((a, b) => (b.drama > a.drama ? b : a));
  const row = ({ id, seriesId, stage, gameNo, seed, homeId, awayId, score, winnerId, trajectorySha256, replaySha256 }) =>
    ({ matchId: id, seriesId, stage, gameNo, seed, homeId, awayId, score, winnerId, trajectorySha256, replaySha256 });

  const leaderboard = {
    schema: 'botstudio.arena-leaderboard/1', game: GAME, rulesVersion: RULES_VERSION, tournamentId: 'football_baseline_league',
    ratingSystem: 'openskill-plackett-luce', baselineOnly: true, liveModelRun: false, generatedAt: new Date().toISOString(),
    format: { scoreToWin: ARENA_CONFIG.scoreToWin, gamesPerMatch: GAMES_PER_MATCH, league: 'single-round-robin', sides: 'swap every game' },
    standings, series, kothChampionId: king.id, matches: matches.map(row),
  };
  fs.writeFileSync(path.join(OUT, 'leaderboard.json'), `${JSON.stringify(leaderboard)}\n`);

  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  catalog.games[GAME] = {
    id: GAME, name: 'AI 3v3 笼式街球', shortName: '笼式街球', engineLabel: ENGINE_LABEL,
    leaderboardUrl: './data/football/leaderboard.json', manifestUrl: './data/football/bots/manifest.json', codeCardsUrl: './data/football/bots/code_cards.json',
    featuredMatchId: decider.matchId, series, matches: matches.map((m) => ({ ...m, isFeatured: m.id === decider.matchId })),
  };
  fs.writeFileSync(CATALOG_PATH, `${JSON.stringify(catalog)}\n`);
  exportPublicAudit();
  return leaderboard;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lb = await runSeason();
  for (const s of lb.standings) console.log(`${s.rank}. ${s.id.padEnd(18)} match ${s.wins}-${s.losses}  games ${s.gamesWon}-${s.gamesLost}  goals ${s.goalsFor}:${s.goalsAgainst}  elo ${s.elo}`);
  for (const s of lb.series.filter((x) => x.stage !== 'league')) console.log(`${s.id} ${s.homeId} ${s.wins.join('-')} ${s.awayId}`);
}
