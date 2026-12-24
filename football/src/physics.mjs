// Deterministic 60fps 3v3 cage street football.
// Bit-reproducible for a given seed, rules version and team decisions. The seed drives the coin toss,
// kickoff positions, kicking error and the outcome of challenges, so different seeds are different matches.
//
// Rules are versioned separately from graphics. Only the current version is accepted:
//   /4  live matches: carrying the ball over the line scores, each player has a fixed role with the
//       keeper starting in goal and never leaving its own half
//   /2 and /3 are retired and no longer accepted.

import { FLAG, PHASE, encodeTrack } from '../../broadcast/player/football-replay.mjs';

export const LIVE_RULES = 'street-football-3v3/4';
const RULES = {
  [LIVE_RULES]: { live: true, carriedGoals: true, roles: ['keeper', 'midfielder', 'forward'], keeperOwnHalf: true },
};
/** Consecutive failed decisions that end an official match with no result. */
export const RUNTIME_ERROR_LIMIT = 120;

/**
 * Consecutive failed decisions after one sandbox result. Invalid output or a thrown exception
 * extends the run, a timeout leaves it unchanged, and any real decision clears it.
 */
export function nextFaultRun(previous, res) {
  if (res.error && !res.strike && !res.tko) return previous + 1;
  return res.error || res.strike ? previous : 0;
}
/** Running distance between two touches of a dribble, in px. */
export const TOUCH_SPACING = 21 * Math.PI;

// 24 px = 1 m. Heights (ball z, goalHeight) use the same scale.
export const ARENA_CONFIG = Object.freeze({
  arenaWidth: 960,
  arenaHeight: 560,
  bevel: 48,
  goalHalf: 62,
  goalHeight: 54,
  goalDepth: 30,
  postRadius: 4.5,
  dt: 1 / 60,
  tickRate: 60,
  recordStep: 2,

  playerRadius: 13,
  playerMaxSpeed: 142,
  playerSprintSpeed: 218,
  carrySpeedFactor: 0.93,
  playerAccel: 620,
  turnRate: 11,
  staminaDrain: 0.34,
  staminaRegen: 0.13,

  ballRadius: 7.5,
  ballFriction: 0.9865,
  airFriction: 0.997,
  gravity: 235,
  kickSpeedMin: 190,
  kickSpeedMax: 610,
  kickErrorRad: 0.028,
  controlRadius: 23,
  controlHeight: 34,
  trapSpeedOwn: 420,
  trapSpeedOpponent: 250,
  saveReach: 31,
  saveRecoverTicks: 24,
  kickCooldownTicks: 14,

  tackleRadius: 31,
  tackleChance: 0.4,
  tackleCooldownTicks: 48,
  slideTicks: 34,
  slideActiveTicks: 24,
  slideSpeed: 290,
  slideReach: 27,
  slideChance: 0.62,
  slideRecoverTicks: 26,
  slideCooldownTicks: 270,
  protectTicks: 26,

  kickoffFreezeTicks: 54,
  goalPauseTicks: 126,
  fullTimeTicks: 150,
  scoreToWin: 2,
  maxMatchSec: 60,
  overtimeSec: 60,
});

export function matchConfig({ scoreToWin = ARENA_CONFIG.scoreToWin, maxMatchSec = ARENA_CONFIG.maxMatchSec } = {}) {
  if (![2, 5, 10].includes(scoreToWin)) throw new Error('invalid_score_target');
  if (![60, 180, 300].includes(maxMatchSec)) throw new Error('invalid_match_time');
  return { ...ARENA_CONFIG, scoreToWin, maxMatchSec };
}

export function round1(v) {
  return Math.round(v * 10) / 10;
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}

export function round3(v) {
  return Math.round(v * 1000) / 1000;
}

export function createRng(seed) {
  let state = (seed >>> 0) || 0x9e3779b9;
  return {
    nextUint32() {
      let x = state;
      x ^= (x << 13) >>> 0;
      x ^= (x >>> 17) >>> 0;
      x ^= (x << 5) >>> 0;
      state = x >>> 0;
      return state;
    },
    next() {
      return this.nextUint32() / 4294967296;
    },
    int(min, maxExclusive) {
      return min + (this.nextUint32() % (maxExclusive - min));
    },
    getState() {
      return state;
    },
  };
}

export function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { x: x1, y: y1, t: 0 };
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return { x: x1 + t * dx, y: y1 + t * dy, t };
}

export function buildCageWalls(config = ARENA_CONFIG) {
  const W = config.arenaWidth;
  const H = config.arenaHeight;
  const B = config.bevel;
  const gy0 = H / 2 - config.goalHalf;
  const gy1 = H / 2 + config.goalHalf;
  const walls = [
    { id: 0, x1: B, y1: 0, x2: W - B, y2: 0, kind: 'wall' },
    { id: 1, x1: W - B, y1: 0, x2: W, y2: B, kind: 'bevel' },
    { id: 2, x1: W, y1: B, x2: W, y2: gy0, kind: 'wall' },
    { id: 3, x1: W, y1: gy1, x2: W, y2: H - B, kind: 'wall' },
    { id: 4, x1: W, y1: H - B, x2: W - B, y2: H, kind: 'bevel' },
    { id: 5, x1: W - B, y1: H, x2: B, y2: H, kind: 'wall' },
    { id: 6, x1: B, y1: H, x2: 0, y2: H - B, kind: 'bevel' },
    { id: 7, x1: 0, y1: H - B, x2: 0, y2: gy1, kind: 'wall' },
    { id: 8, x1: 0, y1: gy0, x2: 0, y2: B, kind: 'wall' },
    { id: 9, x1: 0, y1: B, x2: B, y2: 0, kind: 'bevel' },
  ];
  const posts = [
    { id: 'lp0', x: 0, y: gy0 },
    { id: 'lp1', x: 0, y: gy1 },
    { id: 'rp0', x: W, y: gy0 },
    { id: 'rp1', x: W, y: gy1 },
  ];
  return { walls, posts, gy0, gy1 };
}

function hypot2(x, y) {
  return Math.hypot(x, y);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function resolveCircleSegment(body, radius, wall, bounce, restitution = 0.82) {
  const cp = closestPointOnSegment(body.x, body.y, wall.x1, wall.y1, wall.x2, wall.y2);
  let dx = body.x - cp.x;
  let dy = body.y - cp.y;
  let dist = hypot2(dx, dy);
  if (dist >= radius) return false;
  if (dist < 1e-6) {
    const wx = wall.x2 - wall.x1;
    const wy = wall.y2 - wall.y1;
    const wLen = hypot2(wx, wy) || 1;
    dx = -wy / wLen;
    dy = wx / wLen;
    dist = 1;
  }
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = radius - dist;
  body.x += nx * overlap;
  body.y += ny * overlap;
  if (bounce) {
    const vDotN = (body.vx || 0) * nx + (body.vy || 0) * ny;
    if (vDotN < 0) {
      body.vx -= (1 + restitution) * vDotN * nx;
      body.vy -= (1 + restitution) * vDotN * ny;
    }
  }
  return true;
}

function resolveCirclePost(body, radius, post, postRadius, bounce) {
  const dx = body.x - post.x;
  const dy = body.y - post.y;
  const minDist = radius + postRadius;
  const dist = hypot2(dx, dy);
  if (dist >= minDist) return false;
  const nx = dist > 1e-6 ? dx / dist : 1;
  const ny = dist > 1e-6 ? dy / dist : 0;
  const overlap = minDist - Math.max(dist, 1e-6);
  body.x += nx * overlap;
  body.y += ny * overlap;
  if (bounce) {
    const vDotN = (body.vx || 0) * nx + (body.vy || 0) * ny;
    if (vDotN < 0) {
      body.vx -= 1.7 * vDotN * nx;
      body.vy -= 1.7 * vDotN * ny;
    }
  }
  return true;
}

export function resolveCage(body, radius, cage, config = ARENA_CONFIG, { bounce = false, allowGoalMouth = false } = {}) {
  const W = config.arenaWidth;
  const H = config.arenaHeight;
  let bounced = false;

  for (let iter = 0; iter < 5; iter++) {
    let hit = false;
    for (const wall of cage.walls) {
      if (resolveCircleSegment(body, radius, wall, bounce)) {
        hit = true;
        if (bounce) bounced = true;
      }
    }
    for (const post of cage.posts) {
      if (resolveCirclePost(body, radius, post, config.postRadius, bounce)) {
        hit = true;
        if (bounce) bounced = true;
      }
    }
    if (!hit) break;
  }

  if (!allowGoalMouth) {
    const margin = radius + 0.5;
    if (body.x < margin) body.x = margin;
    if (body.x > W - margin) body.x = W - margin;
    if (body.y < margin) body.y = margin;
    if (body.y > H - margin) body.y = H - margin;
    // Re-apply bevels after clamp so 45-degree corners stay solid.
    for (const wall of cage.walls) {
      if (wall.kind === 'bevel') resolveCircleSegment(body, radius, wall, false);
    }
  }
  return bounced;
}

function underBar(ball, config) {
  return (ball.z || 0) < config.goalHeight;
}

function ballInGoalMouth(ball, config) {
  const gy0 = config.arenaHeight / 2 - config.goalHalf;
  const gy1 = config.arenaHeight / 2 + config.goalHalf;
  if (ball.y < gy0 || ball.y > gy1) return false;
  if (!ball.inNet && !underBar(ball, config)) return false;
  return ball.x < 0 || ball.x > config.arenaWidth;
}

export function containBallInCage(ball, config = ARENA_CONFIG) {
  const r = config.ballRadius;
  const W = config.arenaWidth;
  const H = config.arenaHeight;
  const B = config.bevel;
  let bounced = false;

  if (ballInGoalMouth(ball, config)) {
    if (ball.z > config.goalHeight - r) ball.z = config.goalHeight - r;
    const gy0 = H / 2 - config.goalHalf + r * 0.2;
    const gy1 = H / 2 + config.goalHalf - r * 0.2;
    if (ball.y < gy0) {
      ball.y = gy0;
      if (ball.vy < 0) ball.vy *= -0.82;
      bounced = true;
    } else if (ball.y > gy1) {
      ball.y = gy1;
      if (ball.vy > 0) ball.vy *= -0.82;
      bounced = true;
    }
    // The net gives; it does not throw the ball back.
    if (ball.x < -config.goalDepth) {
      ball.x = -config.goalDepth;
      if (ball.vx < 0) ball.vx *= -0.12;
      bounced = true;
    } else if (ball.x > W + config.goalDepth) {
      ball.x = W + config.goalDepth;
      if (ball.vx > 0) ball.vx *= -0.12;
      bounced = true;
    }
    return bounced;
  }

  if (ball.y < r) {
    ball.y = r;
    if (ball.vy < 0) ball.vy *= -0.82;
    bounced = true;
  } else if (ball.y > H - r) {
    ball.y = H - r;
    if (ball.vy > 0) ball.vy *= -0.82;
    bounced = true;
  }
  const gy0 = H / 2 - config.goalHalf;
  const gy1 = H / 2 + config.goalHalf;
  const inMouthY = ball.y >= gy0 && ball.y <= gy1 && underBar(ball, config);
  if (!inMouthY && ball.x < r) {
    ball.x = r;
    if (ball.vx < 0) ball.vx *= -0.82;
    bounced = true;
  } else if (!inMouthY && ball.x > W - r) {
    ball.x = W - r;
    if (ball.vx > 0) ball.vx *= -0.82;
    bounced = true;
  }

  const bevels = [
    { inside: ball.x + ball.y - B, nx: Math.SQRT1_2, ny: Math.SQRT1_2 },
    { inside: W - ball.x + ball.y - B, nx: -Math.SQRT1_2, ny: Math.SQRT1_2 },
    { inside: ball.x + (H - ball.y) - B, nx: Math.SQRT1_2, ny: -Math.SQRT1_2 },
    { inside: W - ball.x + (H - ball.y) - B, nx: -Math.SQRT1_2, ny: -Math.SQRT1_2 },
  ];
  for (const bevel of bevels) {
    if (bevel.inside < r) {
      const push = r - bevel.inside;
      ball.x += bevel.nx * push;
      ball.y += bevel.ny * push;
      const vDotN = (ball.vx || 0) * bevel.nx + (ball.vy || 0) * bevel.ny;
      if (vDotN < 0) {
        ball.vx -= 1.82 * vDotN * bevel.nx;
        ball.vy -= 1.82 * vDotN * bevel.ny;
      }
      bounced = true;
    }
  }
  return bounced;
}

const IDLE_ACTION = Object.freeze({
  mx: 0, my: 0, sprint: false,
  kick: false, kickDx: 0, kickDy: 0, kickPower: 0.7, kickLoft: 0, kickCurl: 0,
  tackle: false, slide: false, intent: '',
});

export function idleTeamDecision() {
  return { players: [{ ...IDLE_ACTION }, { ...IDLE_ACTION }, { ...IDLE_ACTION }] };
}

function finite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function sanitizePlayerAction(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    mx: clamp(finite(src.mx), -1, 1),
    my: clamp(finite(src.my), -1, 1),
    sprint: Boolean(src.sprint),
    kick: Boolean(src.kick),
    kickDx: finite(src.kickDx),
    kickDy: finite(src.kickDy),
    kickPower: clamp(finite(src.kickPower, 0.7), 0, 1),
    kickLoft: clamp(finite(src.kickLoft), 0, 1),
    kickCurl: clamp(finite(src.kickCurl), -1, 1),
    tackle: Boolean(src.tackle),
    slide: Boolean(src.slide),
    intent: typeof src.intent === 'string' ? src.intent.replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 10) : '',
  };
}

export function sanitizeTeamDecision(raw) {
  return { players: [0, 1, 2].map((i) => sanitizePlayerAction(raw?.players?.[i])) };
}

const HIGHLIGHT_WINDOW = { goal: [130, 40], save: [70, 30], post: [70, 30], slide_tackle: [40, 40] };

export function buildReplayHighlights(events = []) {
  const picked = [];
  const counts = {};
  const limit = { goal: 99, save: 3, post: 2, slide_tackle: 3 };
  for (const e of events) {
    const kind = e.type === 'goal' && e.bank ? 'bank_goal' : e.type;
    if (!HIGHLIGHT_WINDOW[e.type]) continue;
    counts[e.type] = (counts[e.type] || 0) + 1;
    if (counts[e.type] > limit[e.type]) continue;
    const [before, after] = HIGHLIGHT_WINDOW[e.type];
    picked.push({
      id: `hl_${e.type}_${counts[e.type]}`,
      kind,
      actorId: e.teamId,
      playerId: e.playerId ?? null,
      peakTick: e.tick,
      startTick: Math.max(1, e.tick - before),
      endTick: e.tick + after,
    });
  }
  return picked;
}

export class FootballMatchEngine {
  constructor({
    seed,
    participants,
    matchId = `football_seed_${seed}`,
    tournamentId = 'street_football_3v3',
    rulesVersion = LIVE_RULES,
    config = ARENA_CONFIG,
  }) {
    if (!RULES[rulesVersion]) throw new Error(`Unknown rules version: ${rulesVersion}`);
    this.rulesVersion = rulesVersion;
    this.rules = RULES[rulesVersion];
    this.seed = seed >>> 0;
    this.matchId = matchId;
    this.tournamentId = tournamentId;
    this.config = config;
    this.rng = createRng(this.seed ^ 0x5bd1e995);
    for (let i = 0; i < 8; i++) this.rng.next();
    this.cage = buildCageWalls(config);
    this.participants = participants.map((p, idx) => ({ ...p, seat: idx }));

    this.tick = 0;
    this.clockTicks = 0;
    this.isOvertime = false;
    this.finishReason = null;
    this.finished = false;
    this.winnerId = null;
    this.forfeitId = null;
    this.abandoned = null;
    this.score = [0, 0];
    this.events = [];
    /** Every dribble touch: which player, which foot, and when. */
    this.touches = [];
    this.possessionTicks = [0, 0];
    this.distance = [0, 0, 0, 0, 0, 0];

    this.rows = [];
    this.rowTicks = [];
    this.trace = [];
    this.intentTable = [''];
    this.intentIndex = new Map([['', 0]]);

    this.players = this.participants.flatMap((spec, team) =>
      [0, 1, 2].map((slot) => ({
        id: `${spec.id}#${slot}`,
        index: team * 3 + slot,
        teamId: spec.id,
        team,
        slot,
        role: this.rules.roles?.[slot] ?? null,
        stamina: 1,
        action: { ...IDLE_ACTION },
      })),
    );
    this.ball = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, ownerId: null, inNet: false };
    this._kickoff(this.rng.next() < 0.5 ? 0 : 1);
  }

  get timeSec() {
    return this.clockTicks * this.config.dt;
  }

  getStaticConfig() {
    const c = this.config;
    return {
      arenaWidth: c.arenaWidth, arenaHeight: c.arenaHeight, bevel: c.bevel,
      goalHalf: c.goalHalf, goalHeight: c.goalHeight, dt: c.dt,
      playerRadius: c.playerRadius, ballRadius: c.ballRadius,
      playerMaxSpeed: c.playerMaxSpeed, playerSprintSpeed: c.playerSprintSpeed,
      kickSpeedMin: c.kickSpeedMin, kickSpeedMax: c.kickSpeedMax,
      controlRadius: c.controlRadius, tackleRadius: c.tackleRadius,
    };
  }

  playerById(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  teamPlayers(team) {
    return this.players.filter((p) => p.team === team);
  }

  _event(type, extra = {}) {
    const e = { tick: this.tick, t: round2(this.timeSec), type, ...extra };
    this.events.push(e);
    return e;
  }

  _kickoff(team) {
    const { arenaWidth: W, arenaHeight: H } = this.config;
    const cx = W / 2;
    const cy = H / 2;
    const jitter = () => (this.rng.next() - 0.5) * 30;
    for (const p of this.players) {
      const dir = p.team === 0 ? 1 : -1;
      const kicker = p.team === team && p.slot === 1;
      const depth = kicker ? 22 : p.slot === 1 ? 250 : p.team === team ? 90 : 190;
      p.x = cx - dir * depth + (kicker ? 0 : jitter());
      p.y = cy + (p.slot - 1) * (p.team === team ? 130 : 96) + (kicker ? 0 : jitter());
      if (p.role === 'keeper') {
        p.x = cx - dir * (cx - 40);
        p.y = cy + jitter() * 0.4;
      }
      p.vx = 0;
      p.vy = 0;
      p.facing = p.team === 0 ? 0 : Math.PI;
      p.kickCd = 0;
      p.tackleCd = 0;
      p.slideCd = Math.min(p.slideCd || 0, 60);
      p.slide = 0;
      p.down = 0;
      p.stumble = 0;
      p.dribble = 0;
      p.stamina = Math.min(1, p.stamina + 0.35);
    }
    Object.assign(this.ball, { x: cx, y: cy, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, ownerId: null, inNet: false });
    this.ownedSince = 0;
    this.kick = null;
    this.assist = null;
    this.wallLatch = false;
    this.kickoffTeam = team;
    this.phase = PHASE.KICKOFF;
    this.phaseTicks = this.config.kickoffFreezeTicks;
    this._event('kickoff', { team, teamId: this.participants[team].id });
  }

  buildWorldState(teamId) {
    const self = this.participants.find((p) => p.id === teamId);
    const opp = this.participants.find((p) => p.id !== teamId);
    const c = this.config;
    const pack = (p) => ({
      id: p.id, slot: p.slot,
      ...(p.role && { role: p.role }),
      x: round2(p.x), y: round2(p.y), vx: round2(p.vx), vy: round2(p.vy),
      stamina: round2(p.stamina),
      hasBall: this.ball.ownerId === p.id,
      canTackle: p.tackleCd <= 0 && this._free(p),
      canSlide: p.slideCd <= 0 && this._free(p) && p.stamina > 0.2,
      down: !this._free(p),
    });
    const owner = this.playerById(this.ball.ownerId);
    return {
      tick: this.tick,
      timeSec: round3(this.timeSec),
      scoreToWin: c.scoreToWin,
      ...(this.rules.live && {
        maxMatchSec: c.maxMatchSec, overtimeSec: c.overtimeSec, isOvertime: this.isOvertime,
        remainingSec: round3(Math.max(0, c.maxMatchSec + (this.isOvertime ? c.overtimeSec : 0) - this.timeSec)),
      }),
      rngSeed: (this.seed ^ Math.imul(this.tick, 2654435761) ^ Math.imul(self.seat + 1, 1597334677)) >>> 0,
      cage: { width: c.arenaWidth, height: c.arenaHeight, bevel: c.bevel, goalHalf: c.goalHalf, goalHeight: c.goalHeight, goalY: c.arenaHeight / 2 },
      score: { home: this.score[0], away: this.score[1] },
      freeze: this.phase !== PHASE.LIVE,
      ball: {
        x: round2(this.ball.x), y: round2(this.ball.y), z: round2(this.ball.z),
        vx: round2(this.ball.vx), vy: round2(this.ball.vy), vz: round2(this.ball.vz),
        ownerId: this.ball.ownerId,
        ownerTeam: owner ? owner.team : null,
        protected: Boolean(owner) && this.ownedSince < c.protectTicks,
      },
      self: {
        id: self.id, seat: self.seat, attackDir: self.seat === 0 ? 1 : -1, score: this.score[self.seat],
        ...(this.rules.keeperOwnHalf && { keeperXRange: self.seat === 0 ? [0, c.arenaWidth / 2] : [c.arenaWidth / 2, c.arenaWidth] }),
        players: this.teamPlayers(self.seat).map(pack),
      },
      opponents: { id: opp.id, seat: opp.seat, players: this.teamPlayers(opp.seat).map(pack) },
    };
  }

  _free(p) {
    return p.slide <= 0 && p.down <= 0 && p.stumble <= 0;
  }

  _applyDecision(team, decision) {
    const clean = sanitizeTeamDecision(decision);
    for (const p of this.teamPlayers(team)) p.action = clean.players[p.slot];
  }

  /** Celebration and walk-back while the ball is dead. The policies are not consulted. */
  _scriptDeadBall() {
    const { arenaWidth: W, arenaHeight: H } = this.config;
    const goal = this.lastGoal;
    for (const p of this.players) {
      p.action = { ...IDLE_ACTION };
      if (this.phase !== PHASE.GOAL || !goal) continue;
      const scorer = this.playerById(goal.playerId);
      let tx;
      let ty;
      let pace;
      if (p.team === goal.team && scorer) {
        const cornerX = goal.team === 0 ? W - 120 : 120;
        const cornerY = scorer.y < H / 2 ? 74 : H - 74;
        const isScorer = p.id === scorer.id;
        tx = isScorer ? cornerX : scorer.x - (goal.team === 0 ? 34 : -34);
        ty = isScorer ? cornerY : scorer.y + (p.slot - 1) * 30;
        pace = isScorer ? 0.95 : 0.85;
        p.action.intent = this.rules.roles ? 'celebrate' : (isScorer ? '进球庆祝' : '跟上庆祝');
      } else {
        const back = p.role === 'keeper' ? W / 2 - 40 : 170;
        tx = p.team === 0 ? W / 2 - back : W / 2 + back;
        ty = p.role === 'keeper' ? H / 2 : H / 2 + (p.slot - 1) * 110;
        pace = 0.38;
        p.action.intent = this.rules.roles ? 'walkBack' : '走回中圈';
      }
      const d = Math.hypot(tx - p.x, ty - p.y);
      if (d > 10) {
        p.action.mx = ((tx - p.x) / d) * pace;
        p.action.my = ((ty - p.y) / d) * pace;
      }
    }
  }

  /** /4: a keeper stays in its own half whatever the policy, a slide or a collision asks for. */
  _holdKeeper(p) {
    if (!this.rules.keeperOwnHalf || p.role !== 'keeper') return;
    const mid = this.config.arenaWidth / 2;
    if (p.team === 0 ? p.x > mid : p.x < mid) {
      p.x = mid;
      if (p.team === 0 ? p.vx > 0 : p.vx < 0) p.vx = 0;
    }
  }

  _startSlide(p) {
    const a = p.action;
    const len = Math.hypot(a.mx, a.my);
    p.slideDx = len > 0.1 ? a.mx / len : Math.cos(p.facing);
    p.slideDy = len > 0.1 ? a.my / len : Math.sin(p.facing);
    p.facing = Math.atan2(p.slideDy, p.slideDx);
    p.slide = this.config.slideTicks;
    p.slideHit = false;
    p.slideCd = this.config.slideCooldownTicks;
    p.stamina = Math.max(0, p.stamina - 0.12);
    this._event('slide', { playerId: p.id, teamId: p.teamId, x: round1(p.x), y: round1(p.y) });
  }

  _movePlayers() {
    const c = this.config;
    const { dt } = c;
    for (const p of this.players) {
      const a = p.action;
      if (p.slide <= 0 && a.slide && p.slideCd <= 0 && this._free(p) && p.stamina > 0.2 && this.ball.ownerId !== p.id && this.phase === PHASE.LIVE) {
        this._startSlide(p);
      }
      const x0 = p.x;
      const y0 = p.y;
      p.sprinting = false;
      if (p.slide > 0) {
        const speed = c.slideSpeed * Math.pow(p.slide / c.slideTicks, 0.8);
        p.vx = p.slideDx * speed;
        p.vy = p.slideDy * speed;
        p.slide -= 1;
        if (p.slide === 0) p.down = c.slideRecoverTicks;
      } else if (p.down > 0) {
        p.vx *= 0.7;
        p.vy *= 0.7;
        p.down -= 1;
      } else {
        const mag = Math.min(1, hypot2(a.mx, a.my));
        const canSprint = a.sprint && p.stamina > 0.04 && mag > 0.6 && p.stumble <= 0;
        let top = canSprint ? c.playerSprintSpeed : c.playerMaxSpeed;
        if (this.ball.ownerId === p.id) top *= c.carrySpeedFactor;
        if (p.stumble > 0) {
          top *= 0.3;
          p.stumble -= 1;
        }
        const ux = mag > 1e-6 ? a.mx / Math.max(1, hypot2(a.mx, a.my)) : 0;
        const uy = mag > 1e-6 ? a.my / Math.max(1, hypot2(a.mx, a.my)) : 0;
        let dvx = ux * top - p.vx;
        let dvy = uy * top - p.vy;
        const dv = hypot2(dvx, dvy);
        const maxDv = c.playerAccel * dt;
        if (dv > maxDv) {
          dvx *= maxDv / dv;
          dvy *= maxDv / dv;
        }
        p.vx += dvx;
        p.vy += dvy;
        const speed = hypot2(p.vx, p.vy);
        p.sprinting = canSprint && speed > c.playerMaxSpeed * 1.04;
        const want = speed > 14 ? Math.atan2(p.vy, p.vx) : Math.atan2(this.ball.y - p.y, this.ball.x - p.x);
        let turn = want - p.facing;
        while (turn > Math.PI) turn -= Math.PI * 2;
        while (turn < -Math.PI) turn += Math.PI * 2;
        p.facing += clamp(turn, -c.turnRate * dt, c.turnRate * dt);
        if (p.facing > Math.PI) p.facing -= Math.PI * 2;
        if (p.facing < -Math.PI) p.facing += Math.PI * 2;
      }
      p.stamina = clamp(p.stamina + (p.sprinting ? -c.staminaDrain : c.staminaRegen) * dt, 0, 1);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      resolveCage(p, c.playerRadius, this.cage, c, { bounce: false, allowGoalMouth: false });
      this._holdKeeper(p);
      if (p.kickCd > 0) p.kickCd -= 1;
      if (p.tackleCd > 0) p.tackleCd -= 1;
      if (p.slideCd > 0) p.slideCd -= 1;
      const moved = hypot2(p.x - x0, p.y - y0);
      p.dribble += moved;
      this.distance[p.index] += moved;
    }

    const minDist = c.playerRadius * 2;
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const a = this.players[i];
        const b = this.players[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = hypot2(dx, dy);
        if (d >= minDist || d < 1e-8 || a.slide > 0 || b.slide > 0) continue;
        const push = (minDist - d) * 0.5;
        a.x -= (dx / d) * push;
        a.y -= (dy / d) * push;
        b.x += (dx / d) * push;
        b.y += (dy / d) * push;
        resolveCage(a, c.playerRadius, this.cage, c, { bounce: false });
        resolveCage(b, c.playerRadius, this.cage, c, { bounce: false });
      }
    }
    for (const p of this.players) this._holdKeeper(p);
  }

  _pressure(p) {
    let nearest = Infinity;
    for (const q of this.players) if (q.team !== p.team) nearest = Math.min(nearest, hypot2(q.x - p.x, q.y - p.y));
    return clamp(1 - (nearest - 26) / 50, 0, 1);
  }

  _tryKick() {
    const c = this.config;
    const owner = this.playerById(this.ball.ownerId);
    if (!owner || !owner.action.kick || owner.kickCd > 0 || owner.stumble > 0) return;
    const a = owner.action;
    let angle = hypot2(a.kickDx, a.kickDy) < 1e-6 ? owner.facing : Math.atan2(a.kickDy, a.kickDx);
    const power = a.kickPower;
    const spread = c.kickErrorRad * (0.6 + 1.6 * power * power) * (1 + 1.1 * this._pressure(owner)) * (1.35 - 0.35 * owner.stamina);
    angle += (this.rng.next() + this.rng.next() + this.rng.next() - 1.5) * 1.6 * spread;
    const speed = (c.kickSpeedMin + (c.kickSpeedMax - c.kickSpeedMin) * power) * (0.96 + 0.08 * this.rng.next());
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const loft = a.kickLoft;

    // A driven ball aimed at (or banked towards) the goal is a shot; anything softer is a pass.
    const goalX = owner.team === 0 ? c.arenaWidth : 0;
    const type = (goalX - owner.x) * dx > 0 && power >= 0.74 && Math.abs(goalX - owner.x) < 520 ? 'shot' : 'pass';
    const style = loft > 0.25 ? 'lob' : Math.abs(a.kickCurl) > 0.25 ? 'curve' : 'ground';

    const reach = c.playerRadius + c.ballRadius + 1.5;
    Object.assign(this.ball, {
      ownerId: null,
      x: owner.x + dx * reach,
      y: owner.y + dy * reach,
      z: 0,
      vx: dx * speed * (1 - 0.3 * loft),
      vy: dy * speed * (1 - 0.3 * loft),
      vz: loft > 0.05 ? 40 + 165 * loft : 0,
      spin: a.kickCurl,
    });
    owner.kickCd = c.kickCooldownTicks;
    owner.facing = angle > Math.PI ? angle - 2 * Math.PI : angle < -Math.PI ? angle + 2 * Math.PI : angle;
    this.kick = { type, style, playerId: owner.id, team: owner.team, tick: this.tick, bounces: 0 };
    this._event(type, {
      playerId: owner.id, teamId: owner.teamId, style, power: round2(power),
      x: round1(owner.x), y: round1(owner.y), a: round2(angle),
    });
  }

  _challenges() {
    const c = this.config;
    // Alternate which side is resolved first so neither seat has a structural edge.
    const order = this.tick % 2 === 0 ? this.players : [...this.players].reverse();
    for (const p of order) {
      const carrier = this.playerById(this.ball.ownerId);
      const protectedBall = this.ownedSince < c.protectTicks;

      if (p.slide > c.slideTicks - c.slideActiveTicks && !p.slideHit) {
        const tipX = p.x + p.slideDx * 14;
        const tipY = p.y + p.slideDy * 14;
        const onBall = this.ball.z < 14 && hypot2(tipX - this.ball.x, tipY - this.ball.y) < c.slideReach;
        if (carrier && carrier.team !== p.team && (onBall || hypot2(tipX - carrier.x, tipY - carrier.y) < c.slideReach)) {
          p.slideHit = true;
          const won = !protectedBall && this.rng.next() < c.slideChance;
          this._event(won ? 'slide_tackle' : 'slide_evaded', { playerId: p.id, victimId: carrier.id, teamId: p.teamId, x: round1(carrier.x), y: round1(carrier.y) });
          if (won) {
            carrier.stumble = 34;
            carrier.kickCd = Math.max(carrier.kickCd, 22);
            const kickAngle = Math.atan2(p.slideDy, p.slideDx) + (this.rng.next() - 0.5) * 1.4;
            this._looseBall(kickAngle, 170 + this.rng.next() * 90, 30);
          }
        } else if (!carrier && onBall && this.kick?.playerId !== p.id) {
          p.slideHit = true;
          this._event('slide_block', { playerId: p.id, teamId: p.teamId, x: round1(this.ball.x), y: round1(this.ball.y) });
          this._looseBall(Math.atan2(p.slideDy, p.slideDx) + (this.rng.next() - 0.5), 200, 40);
        }
        continue;
      }

      if (!carrier || carrier.team === p.team || protectedBall) continue;
      if (!p.action.tackle || p.tackleCd > 0 || !this._free(p)) continue;
      if (hypot2(p.x - carrier.x, p.y - carrier.y) > c.tackleRadius) continue;
      p.tackleCd = c.tackleCooldownTicks;
      const chance = c.tackleChance + 0.12 * (p.stamina - carrier.stamina);
      if (this.rng.next() < chance) {
        this._event('steal', { playerId: p.id, victimId: carrier.id, teamId: p.teamId, x: round1(p.x), y: round1(p.y) });
        carrier.kickCd = Math.max(carrier.kickCd, 18);
        carrier.stumble = 14;
        this._give(p);
        this.kick = null;
        this.assist = null;
      } else {
        p.stumble = 16;
        this._event('tackle_missed', { playerId: p.id, victimId: carrier.id, teamId: p.teamId });
      }
    }
  }

  _looseBall(angle, speed, vz) {
    Object.assign(this.ball, { ownerId: null, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, vz, spin: 0 });
    this.kick = null;
    this.assist = null;
  }

  _give(p) {
    this.ball.ownerId = p.id;
    this.ball.spin = 0;
    this.ownedSince = 0;
    p.dribble = 0;
    this._touch(p, 0);
  }

  _touch(p, count) {
    p.touchCount = count;
    if (!this.rules.roles) return;
    this.touches.push({ tick: this.tick, player: p.index, foot: count % 2 ? 'L' : 'R' });
  }

  _carryBall(owner) {
    const c = this.config;
    // The ball rolls ahead of the foot and is touched again roughly every stride and a half.
    const speed = hypot2(owner.vx, owner.vy);
    const touch = Math.abs(Math.sin(owner.dribble / 21)) * 9 * Math.min(1, speed / c.playerMaxSpeed);
    const hold = c.playerRadius + c.ballRadius - 1 + touch;
    this.ball.x += (owner.x + Math.cos(owner.facing) * hold - this.ball.x) * 0.45;
    this.ball.y += (owner.y + Math.sin(owner.facing) * hold - this.ball.y) * 0.45;
    this.ball.z *= 0.7;
    this.ball.vx = owner.vx;
    this.ball.vy = owner.vy;
    this.ball.vz = 0;
    containBallInCage(this.ball, c);
    this.ownedSince += 1;
    const count = Math.floor(owner.dribble / TOUCH_SPACING);
    if (count > owner.touchCount) this._touch(owner, count);
  }

  _flyBall() {
    const c = this.config;
    const b = this.ball;
    const { dt } = c;
    const airborne = b.z > 0.5 || b.vz > 0;
    if (Math.abs(b.spin) > 0.01) {
      const w = b.spin * (airborne ? 1.0 : 1.1) * dt;
      const cos = Math.cos(w);
      const sin = Math.sin(w);
      [b.vx, b.vy] = [b.vx * cos - b.vy * sin, b.vx * sin + b.vy * cos];
      b.spin *= 0.988;
    }
    const drag = airborne ? c.airFriction : c.ballFriction;
    b.vx *= drag;
    b.vy *= drag;
    if (airborne) {
      b.vz -= c.gravity * dt;
      b.z += b.vz * dt;
      if (b.z <= 0) {
        b.z = 0;
        b.vz = b.vz < -42 ? -b.vz * 0.52 : 0;
        b.vx *= 0.88;
        b.vy *= 0.88;
      }
    }
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    const nearPost = this.cage.posts.some((q) => b.z < c.goalHeight && hypot2(b.x - q.x, b.y - q.y) < c.ballRadius + c.postRadius);
    const overBar = b.z >= c.goalHeight - 2 && b.z < c.goalHeight + 12 && Math.abs(b.y - c.arenaHeight / 2) < c.goalHalf && (b.x < c.ballRadius || b.x > c.arenaWidth - c.ballRadius);
    const hit = resolveCage(b, c.ballRadius, this.cage, c, { bounce: true, allowGoalMouth: true });
    const contained = containBallInCage(b, c);
    if (!hit && !contained) {
      this.wallLatch = false;
      return;
    }
    if (this.wallLatch || b.inNet) return;
    this.wallLatch = true;
    b.spin *= 0.3;
    if (hypot2(b.vx, b.vy) < 25) return;
    if (this.kick) this.kick.bounces += 1;
    const at = { x: round1(b.x), y: round1(b.y), z: round1(b.z) };
    if ((nearPost || overBar) && this.kick?.type === 'shot') {
      this._event('post', { ...at, playerId: this.kick.playerId, teamId: this.participants[this.kick.team].id, bar: overBar && !nearPost });
    } else {
      this._event('wall_bounce', at);
    }
  }

  _contactFreeBall() {
    const c = this.config;
    const b = this.ball;
    const speed = hypot2(b.vx, b.vy);
    let best = null;
    let bestD = Infinity;
    for (const p of this.players) {
      if (!this._free(p)) continue;
      if (this.kick?.playerId === p.id && this.tick - this.kick.tick < 16) continue;
      const d = hypot2(p.x - b.x, p.y - b.y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (!best) return;
    const own = this.kick && this.kick.team === best.team;
    const limit = !this.kick || own ? c.trapSpeedOwn : c.trapSpeedOpponent;

    if (bestD <= c.controlRadius && b.z < c.controlHeight && speed < limit) {
      this._claim(best);
      return;
    }

    if (own || !this.kick) return;
    const ownGoalX = best.team === 0 ? 0 : c.arenaWidth;
    const guarding = this.kick.type === 'shot' && Math.abs(best.x - ownGoalX) < 150 && this.tick - this.kick.tick > 9;
    const reach = guarding ? c.saveReach : c.playerRadius + c.ballRadius - 2;
    if (bestD > reach || b.z > (guarding ? 50 : 38) || this.kick.touchedBy === best.id) return;
    this.kick.touchedBy = best.id;

    const toGoal = (ownGoalX - b.x) * b.vx > 0;
    const crossY = b.y + (b.vy / (b.vx || 1e-6)) * (ownGoalX - b.x);
    const onTarget = toGoal && Math.abs(crossY - c.arenaHeight / 2) < c.goalHalf + 6;
    // A full-stretch save can be beaten by pace; a body block cannot.
    if (guarding && bestD > c.playerRadius + c.ballRadius && this.rng.next() < 0.18 + speed / 1900) return;

    const isSave = guarding && onTarget;
    this._event(isSave ? 'save' : 'block', {
      playerId: best.id, teamId: best.teamId, shooterId: this.kick.playerId,
      ...(this.rules.live && isSave && this.kick.type === 'shot' && { shotTick: this.kick.tick }),
      x: round1(b.x), y: round1(b.y), z: round1(b.z), side: (b.x - best.x) * -Math.sin(best.facing) + (b.y - best.y) * Math.cos(best.facing) > 0 ? 1 : -1,
    });
    if (isSave) {
      // A diving keeper has to get back up before playing the ball.
      best.down = c.saveRecoverTicks;
      best.kickCd = Math.max(best.kickCd, c.saveRecoverTicks + 6);
    }
    if (isSave && speed < 330) {
      this._claim(best);
      return;
    }
    const away = Math.atan2(b.y - best.y, b.x - best.x) + (this.rng.next() - 0.5) * 0.9;
    this._looseBall(away, speed * (0.34 + 0.18 * this.rng.next()), 50 + 60 * this.rng.next());
  }

  _claim(p) {
    const kick = this.kick;
    if (kick && kick.team === p.team && kick.playerId !== p.id) {
      if (kick.type === 'pass') {
        this._event('pass_complete', { playerId: p.id, fromId: kick.playerId, teamId: p.teamId, style: kick.style, bounces: kick.bounces });
        this.assist = { playerId: kick.playerId, tick: this.tick, bounces: kick.bounces, style: kick.style };
      }
    } else if (kick && kick.team !== p.team) {
      if (kick.type === 'pass') this._event('intercept', { playerId: p.id, teamId: p.teamId, fromId: kick.playerId });
      this.assist = null;
    }
    this.kick = null;
    this._give(p);
  }

  /** `carrier` is the player running the ball over the line, or null when it was struck. */
  _checkGoal(carrier = null) {
    const c = this.config;
    const b = this.ball;
    if (Math.abs(b.y - c.arenaHeight / 2) > c.goalHalf || b.z > c.goalHeight) return;
    const team = b.x < 0 ? 1 : b.x > c.arenaWidth ? 0 : null;
    if (team === null) return;
    b.inNet = true;
    this.score[team] += 1;
    const kick = carrier ? { playerId: carrier.id, team: carrier.team, style: 'carry', bounces: 0 } : this.kick;
    if (carrier) {
      b.ownerId = null;
      b.spin = 0;
    }
    const scorer = kick && kick.team === team ? kick : null;
    const assist = scorer && this.assist && this.assist.playerId !== scorer.playerId && this.tick - this.assist.tick < 300 ? this.assist : null;
    this.lastGoal = this._event('goal', {
      team,
      teamId: this.participants[team].id,
      playerId: scorer?.playerId ?? null,
      assistId: assist?.playerId ?? null,
      wallAssist: Boolean(assist?.bounces),
      bank: Boolean(scorer?.bounces),
      style: scorer?.style ?? null,
      ownGoal: !scorer,
      ...(this.rules.live && scorer?.type === 'shot' && { shotTick: scorer.tick }),
      ...(this.isOvertime && { golden: true }),
      ...(carrier && { carried: true, ...(!scorer && { conceder: carrier.id }) }),
      score: [...this.score],
      y: round1(b.y),
      z: round1(b.z),
    });
    this.phase = PHASE.GOAL;
    this.phaseTicks = c.goalPauseTicks;
  }

  _endMatch(type, extra = {}) {
    this.finishReason = type;
    this.phase = PHASE.FULL_TIME;
    this.phaseTicks = this.config.fullTimeTicks;
    this.winnerId = type === 'abandoned' ? null
      : this.forfeitId
        ? this.participants.find((p) => p.id !== this.forfeitId).id
      : this.score[0] === this.score[1] ? null : this.participants[this.score[0] > this.score[1] ? 0 : 1].id;
    this._event(type, { score: [...this.score], winnerId: this.winnerId, ...extra });
  }

  forfeit(teamId, reason) {
    if (this.phase === PHASE.FULL_TIME) return;
    this.forfeitId = teamId;
    this._endMatch('tko', { teamId, reason });
  }

  /**
   * End the match with no result: the recording is kept and neither side is credited.
   * A second fault in the same tick is recorded without changing the outcome.
   */
  abandon(teamId, reason, extra = {}) {
    if (this.phase === PHASE.FULL_TIME) {
      if (this.abandoned) {
        this.abandoned.teamIds.push(teamId);
        this._event('strategy_fault', { teamId, reason, ...extra });
      }
      return;
    }
    this.abandoned = { reason, teamIds: [teamId] };
    this._endMatch('abandoned', { teamId, reason, ...extra });
  }

  _checkClock() {
    const { maxMatchSec, overtimeSec, tickRate, scoreToWin } = this.config;
    // Resolve the goal before the whistle, including the very last playable tick.
    if (this.isOvertime) {
      if (this.phase === PHASE.GOAL) this._endMatch('golden_goal');
      else if (this.clockTicks >= (maxMatchSec + overtimeSec) * tickRate) this._endMatch('overtime_draw');
      return;
    }
    if (Math.max(...this.score) >= scoreToWin) return; // celebration, then full_time
    if (this.clockTicks < maxMatchSec * tickRate) return;
    if (this.score[0] !== this.score[1]) return this._endMatch('time_cap');
    this.isOvertime = true;
    this._event('overtime', { score: [...this.score], overtimeSec });
  }

  step(decisionsByTeamId = {}) {
    if (this.finished) return;
    this.tick += 1;

    if (this.phase === PHASE.LIVE) {
      this.clockTicks += 1;
      for (let team = 0; team < 2; team++) this._applyDecision(team, decisionsByTeamId[this.participants[team].id]);
      this._movePlayers();
      this._tryKick();
      this._challenges();
      const owner = this.playerById(this.ball.ownerId);
      if (owner) {
        this._carryBall(owner);
        this.possessionTicks[owner.team] += 1;
        if (this.rules.carriedGoals) this._checkGoal(owner);
      } else {
        this._flyBall();
        this._checkGoal();
        if (this.phase === PHASE.LIVE) this._contactFreeBall();
      }
      this._checkClock();
    } else {
      this._scriptDeadBall();
      this.phaseTicks -= 1;
      if (this.phase !== PHASE.KICKOFF) {
        this._movePlayers();
        if (this.ball.ownerId) this._carryBall(this.playerById(this.ball.ownerId));
        else {
          this.kick = null;
          this._flyBall();
          if (this.ball.inNet) {
            this.ball.vx *= 0.9;
            this.ball.vy *= 0.9;
          }
        }
      }
      if (this.phaseTicks <= 0) {
        if (this.phase === PHASE.FULL_TIME) this.finished = true;
        else if (this.phase === PHASE.KICKOFF) this.phase = PHASE.LIVE;
        else if (Math.max(...this.score) >= this.config.scoreToWin) this._endMatch('full_time');
        else this._kickoff(this.lastGoal.team === 0 ? 1 : 0);
      }
    }
    this._record();
  }

  _intentCode(text) {
    let code = this.intentIndex.get(text);
    if (code === undefined) {
      if (this.intentTable.length >= 96) return 0;
      code = this.intentTable.length;
      this.intentTable.push(text);
      this.intentIndex.set(text, code);
    }
    return code;
  }

  _record() {
    const b = this.ball;
    const owner = this.playerById(b.ownerId);
    const row = [
      this.clockTicks, this.phase,
      Math.round(b.x * 10), Math.round(b.y * 10), Math.round(b.z * 10),
      owner ? owner.index : -1,
    ];
    for (const p of this.players) {
      const flags = (p.sprinting ? FLAG.SPRINT : 0) | (p.slide > 0 ? FLAG.SLIDE : 0) | (p.down > 0 ? FLAG.DOWN : 0) | (p.stumble > 0 ? FLAG.STUMBLE : 0);
      row.push(Math.round(p.x * 10), Math.round(p.y * 10), Math.round(p.facing * 100), Math.round(p.stamina * 100), flags, this._intentCode(p.action.intent));
    }
    this.trace.push(row.join());
    if ((this.tick - 1) % this.config.recordStep === 0 || this.finished) {
      this.rows.push(row);
      this.rowTicks.push(this.tick);
    }
  }

  computeMatchStats() {
    const count = (type, id, test = () => true) => this.events.filter((e) => e.type === type && e.teamId === id && test(e)).length;
    const owned = this.possessionTicks[0] + this.possessionTicks[1] || 1;
    return this.participants.map((p) => {
      const opp = this.participants[1 - p.seat].id;
      const passes = count('pass', p.id);
      return {
        id: p.id,
        displayName: p.displayName || p.id,
        goals: this.score[p.seat],
        shots: count('shot', p.id),
        shotsOnTarget: new Set(this.events.filter((e) => e.shotTick != null && ((e.type === 'goal' && e.teamId === p.id)
          || (e.type === 'save' && e.teamId === opp))).map((e) => e.shotTick)).size,
        passes,
        passesCompleted: count('pass_complete', p.id),
        lobPasses: count('pass', p.id, (e) => e.style !== 'ground'),
        wallPasses: count('pass_complete', p.id, (e) => e.bounces > 0),
        bankGoals: count('goal', p.id, (e) => e.bank),
        steals: count('steal', p.id),
        slides: count('slide', p.id),
        slideTackles: count('slide_tackle', p.id),
        interceptions: count('intercept', p.id),
        saves: count('save', p.id),
        possessionPct: Math.round((this.possessionTicks[p.seat] / owned) * 100),
        distanceM: Math.round(this.distance.slice(p.seat * 3, p.seat * 3 + 3).reduce((a, b) => a + b, 0) / 24),
      };
    });
  }

  exportReplay({ cpuStatsById = {}, trajectorySha256 = null } = {}) {
    const c = this.config;
    const matchStats = this.computeMatchStats();
    return {
      schema: 'botstudio.arena-replay/1',
      game: 'street-football-3v3',
      rulesVersion: this.rulesVersion,
      meta: {
        matchId: this.matchId,
        tournamentId: this.tournamentId,
        seed: this.seed,
        tickRate: c.tickRate,
        durationSec: round2(this.tick * c.dt),
        clockSec: round2(this.timeSec),
        scoreToWin: c.scoreToWin,
        maxMatchSec: c.maxMatchSec,
        overtimeSec: this.rules.live ? c.overtimeSec : 0,
        ...(this.rules.keeperOwnHalf && { keeperOwnHalf: true }),
        isOvertime: this.isOvertime,
        arena: { width: c.arenaWidth, height: c.arenaHeight, bevel: c.bevel, goalHalf: c.goalHalf, goalHeight: c.goalHeight, goalDepth: c.goalDepth },
        score: [...this.score],
        trajectorySha256,
      },
      participants: this.participants.map((p) => ({
        seat: p.seat,
        id: p.id,
        botId: p.botId || `bot_${p.id}`,
        modelId: p.modelId || p.id,
        displayName: p.displayName || p.id,
        nameZh: p.nameZh || null,
        fullName: p.fullName || p.displayName || p.id,
        lab: p.lab || 'Baseline',
        isBaseline: p.isBaseline !== false,
        colorHex: p.colorHex || (p.seat === 0 ? '#FEDD06' : '#0076BD'),
        logoKey: p.logoKey || 'generic',
        evalMode: p.evalMode || 'baseline',
        style: p.style || null,
        codeSha256: p.codeSha256 || '',
        ...(p.promptHash && { promptHash: p.promptHash }),
        ...(p.batchId && { batchId: p.batchId, systemPromptHash: p.systemPromptHash }),
        ...(p.model && { model: p.model, resolvedModel: p.resolvedModel || p.model }),
      })),
      ...(this.rules.roles && { roles: this.rules.roles, touches: this.touches.map((t) => [t.tick, t.player, t.foot]) }),
      track: encodeTrack({ rows: this.rows, ticks: this.rowTicks, step: c.recordStep, intents: this.intentTable }),
      events: this.events,
      highlights: buildReplayHighlights(this.events),
      summary: {
        winnerId: this.winnerId,
        forfeitId: this.forfeitId,
        finishReason: this.finishReason,
        ...(this.abandoned && { abandoned: this.abandoned }),
        score: [...this.score],
        matchStats,
        placements: this.participants.map((p) => ({
          id: p.id,
          rank: this.abandoned ? null : this.winnerId === null || this.winnerId === p.id ? 1 : 2,
          score: this.score[p.seat],
          cpuStrikes: cpuStatsById[p.id]?.cpuStrikes || 0,
        })),
      },
    };
  }
}
