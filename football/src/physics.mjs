// Deterministic 60fps 3v3 cage street football (botstudio.arena-replay/1)
// Zero external dependencies; bit-reproducible given identical seed and team decisions.

export const ARENA_CONFIG = Object.freeze({
  arenaWidth: 960,
  arenaHeight: 560,
  bevel: 48,
  goalHalf: 72,
  goalDepth: 28,
  postRadius: 4.5,
  dt: 1 / 60,
  tickRate: 60,
  playerRadius: 13,
  ballRadius: 7.5,
  playerMaxSpeed: 168,
  playerAccel: 920,
  ballFriction: 0.986,
  kickSpeedMin: 190,
  kickSpeedMax: 430,
  controlRadius: 22,
  tackleRadius: 26,
  kickCooldownTicks: 8,
  tackleCooldownTicks: 14,
  kickoffFreezeTicks: 36,
  maxMatchSec: 48,
  overtimeMaxSec: 24,
  scoreToWin: 5,
});

export function buildReplayHighlights(events = []) {
  const highlights = [];
  let goalIdx = 0;
  let tackleIdx = 0;
  for (const e of events) {
    if (e.type === 'goal') {
      goalIdx += 1;
      highlights.push({
        id: `hl_goal_${goalIdx}`,
        kind: e.wallAssist ? 'bank_shot_goal' : 'goal',
        actorId: e.teamId,
        peakTick: e.tick,
        startTick: Math.max(1, e.tick - 90),
        endTick: e.tick + 24,
      });
    } else if (e.type === 'wall_assist') {
      highlights.push({
        id: `hl_wall_assist_${highlights.length + 1}`,
        kind: 'wall_assist',
        actorId: e.teamId,
        peakTick: e.tick,
        startTick: Math.max(1, e.tick - 90),
        endTick: e.tick + 24,
      });
    } else if (e.type === 'tackle') {
      tackleIdx += 1;
      if (tackleIdx <= 3) {
        highlights.push({
          id: `hl_tackle_${tackleIdx}`,
          kind: 'tackle',
          actorId: e.teamId,
          peakTick: e.tick,
          startTick: Math.max(1, e.tick - 45),
          endTick: e.tick + 18,
        });
      }
    } else if (e.type === 'golden_goal') {
      highlights.push({
        id: 'hl_golden_goal',
        kind: 'golden_goal',
        actorId: e.teamId,
        peakTick: e.tick,
        startTick: Math.max(1, e.tick - 90),
        endTick: e.tick + 24,
      });
    }
  }
  return highlights;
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

function ballInGoalMouth(ball, config) {
  const gy0 = config.arenaHeight / 2 - config.goalHalf;
  const gy1 = config.arenaHeight / 2 + config.goalHalf;
  if (ball.y < gy0 || ball.y > gy1) return false;
  return ball.x < 0 || ball.x > config.arenaWidth;
}

export function containBallInCage(ball, config = ARENA_CONFIG) {
  const r = config.ballRadius;
  const W = config.arenaWidth;
  const H = config.arenaHeight;
  const B = config.bevel;
  let bounced = false;

  if (ballInGoalMouth(ball, config)) {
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
    if (ball.x < -config.goalDepth) {
      ball.x = -config.goalDepth;
      if (ball.vx < 0) ball.vx *= -0.82;
      bounced = true;
    } else if (ball.x > W + config.goalDepth) {
      ball.x = W + config.goalDepth;
      if (ball.vx > 0) ball.vx *= -0.82;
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
  const inMouthY = ball.y >= gy0 && ball.y <= gy1;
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

function reflectVelocity(vx, vy, nx, ny, restitution = 0.82) {
  const vDotN = vx * nx + vy * ny;
  if (vDotN >= 0) return { vx, vy };
  return {
    vx: vx - (1 + restitution) * vDotN * nx,
    vy: vy - (1 + restitution) * vDotN * ny,
  };
}

export function predictShotRay(ball, cage, config = ARENA_CONFIG, maxBounces = 2, horizon = 420) {
  const points = [{ x: round1(ball.x), y: round1(ball.y) }];
  let x = ball.x;
  let y = ball.y;
  let vx = ball.vx;
  let vy = ball.vy;
  const speed = hypot2(vx, vy);
  if (speed < 40) return points;
  const step = 8;
  let traveled = 0;
  let bounces = 0;
  const radius = config.ballRadius;
  while (traveled < horizon && bounces <= maxBounces) {
    const len = hypot2(vx, vy) || 1;
    x += (vx / len) * step;
    y += (vy / len) * step;
    traveled += step;
    const body = { x, y, vx, vy };
    let hit = false;
    for (const wall of cage.walls) {
      const cp = closestPointOnSegment(body.x, body.y, wall.x1, wall.y1, wall.x2, wall.y2);
      let dx = body.x - cp.x;
      let dy = body.y - cp.y;
      let dist = hypot2(dx, dy);
      if (dist >= radius) continue;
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
      const reflected = reflectVelocity(vx, vy, nx, ny);
      vx = reflected.vx;
      vy = reflected.vy;
      x = cp.x + nx * radius;
      y = cp.y + ny * radius;
      points.push({ x: round1(x), y: round1(y) });
      bounces++;
      hit = true;
      break;
    }
    if (!hit && (x < -config.goalDepth || x > config.arenaWidth + config.goalDepth || y < 0 || y > config.arenaHeight)) {
      points.push({ x: round1(x), y: round1(y) });
      break;
    }
  }
  if (points.length === 1) points.push({ x: round1(x), y: round1(y) });
  else if (points[points.length - 1].x !== round1(x) || points[points.length - 1].y !== round1(y)) {
    points.push({ x: round1(x), y: round1(y) });
  }
  return points;
}

function derivePlayerIntent(player, ball, config) {
  const act = player.lastAction || idlePlayerAction();
  const slot = (player.slot ?? 0) + 1;
  if (ball.ownerId === player.id) {
    if (act.kick) {
      const goalX = player.team === 0 ? config.arenaWidth : 0;
      const towardGoal = (goalX - player.x) * (act.kickDx || Math.cos(player.facing)) > 0;
      return {
        slot,
        label: towardGoal && act.kickPower >= 0.72 ? '持球推进' : '持球组织',
        tag: towardGoal && act.kickPower >= 0.72 ? '射门' : '传球',
      };
    }
    return { slot, label: '持球推进', tag: '带球' };
  }
  if (act.tackle) return { slot, label: '盯防持球人', tag: '贴防' };
  const distBall = hypot2(player.x - ball.x, player.y - ball.y);
  if (distBall < 90) return { slot, label: '压迫持球点', tag: '压迫' };
  const ownGoalX = player.team === 0 ? 0 : config.arenaWidth;
  if (Math.abs(player.x - ownGoalX) < 180) return { slot, label: '回防补位', tag: '保护' };
  return { slot, label: '无球前插', tag: '接应' };
}

function idlePlayerAction() {
  return { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.7, tackle: false };
}

export function sanitizePlayerAction(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    mx: clamp(Number(src.mx) || 0, -1, 1),
    my: clamp(Number(src.my) || 0, -1, 1),
    kick: Boolean(src.kick),
    kickDx: Number.isFinite(Number(src.kickDx)) ? Number(src.kickDx) : 0,
    kickDy: Number.isFinite(Number(src.kickDy)) ? Number(src.kickDy) : 0,
    kickPower: clamp(Number(src.kickPower) || 0.7, 0, 1),
    tackle: Boolean(src.tackle),
  };
}

export function sanitizeTeamDecision(raw) {
  const players = [];
  for (let i = 0; i < 3; i++) {
    players.push(sanitizePlayerAction(raw?.players?.[i]));
  }
  return { players };
}

function kickoffSlots(config) {
  const cy = config.arenaHeight / 2;
  return {
    home: [
      { x: 168, y: cy - 92 },
      { x: 214, y: cy },
      { x: 168, y: cy + 92 },
    ],
    away: [
      { x: config.arenaWidth - 168, y: cy - 92 },
      { x: config.arenaWidth - 214, y: cy },
      { x: config.arenaWidth - 168, y: cy + 92 },
    ],
  };
}

export class FootballMatchEngine {
  constructor({
    seed,
    participants,
    matchId = `football_seed_${seed}`,
    tournamentId = 'slice_street_football_3v3',
    config = ARENA_CONFIG,
  }) {
    this.seed = seed >>> 0;
    this.matchId = matchId;
    this.tournamentId = tournamentId;
    this.config = config;
    this.rng = createRng(this.seed);
    this.cage = buildCageWalls(config);
    this.tick = 0;
    this.timeSec = 0;
    this.finished = false;
    this.winnerId = null;
    this.overtime = false;
    this.goldenGoal = false;
    this.kickoffTeam = 0;
    this.freezeTicks = config.kickoffFreezeTicks;
    this.score = [0, 0];
    this.events = [];
    this.frames = [];

    this.participants = participants.map((p, idx) => ({ ...p, seat: idx }));
    const slots = kickoffSlots(config);
    this.players = [];
    for (let team = 0; team < 2; team++) {
      const teamSlots = team === 0 ? slots.home : slots.away;
      for (let slot = 0; slot < 3; slot++) {
        const spec = this.participants[team];
        this.players.push({
          id: `${spec.id}#${slot}`,
          teamId: spec.id,
          team,
          slot,
          x: teamSlots[slot].x,
          y: teamSlots[slot].y,
          vx: 0,
          vy: 0,
          facing: team === 0 ? 0 : Math.PI,
          kickCd: 0,
          tackleCd: 0,
          lastAction: idlePlayerAction(),
        });
      }
    }

    this.ball = {
      x: config.arenaWidth / 2,
      y: config.arenaHeight / 2,
      vx: 0,
      vy: 0,
      ownerId: null,
    };
    this.lastKick = null;
    this.ballBouncedSinceKick = false;
    this.wallBounceLatch = false;
    this.possessionTicks = [0, 0];

    this.events.push({
      tick: 0,
      t: 0,
      type: 'kickoff',
      team: this.kickoffTeam,
    });
  }

  getStaticConfig() {
    return {
      arenaWidth: this.config.arenaWidth,
      arenaHeight: this.config.arenaHeight,
      bevel: this.config.bevel,
      goalHalf: this.config.goalHalf,
      dt: this.config.dt,
      playerRadius: this.config.playerRadius,
      ballRadius: this.config.ballRadius,
      playerMaxSpeed: this.config.playerMaxSpeed,
      controlRadius: this.config.controlRadius,
      tackleRadius: this.config.tackleRadius,
    };
  }

  playerById(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  teamPlayers(team) {
    return this.players.filter((p) => p.team === team);
  }

  resetKickoff(concedingTeam) {
    const slots = kickoffSlots(this.config);
    for (const p of this.players) {
      const teamSlots = p.team === 0 ? slots.home : slots.away;
      p.x = teamSlots[p.slot].x;
      p.y = teamSlots[p.slot].y;
      p.vx = 0;
      p.vy = 0;
      p.facing = p.team === 0 ? 0 : Math.PI;
      p.kickCd = 0;
      p.tackleCd = 0;
    }
    this.ball.x = this.config.arenaWidth / 2;
    this.ball.y = this.config.arenaHeight / 2;
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.ball.ownerId = null;
    this.lastKick = null;
    this.ballBouncedSinceKick = false;
    this.wallBounceLatch = false;
    this.kickoffTeam = concedingTeam;
    this.freezeTicks = this.config.kickoffFreezeTicks;
    this.events.push({
      tick: this.tick,
      t: round2(this.timeSec),
      type: 'kickoff',
      team: this.kickoffTeam,
    });
  }

  buildWorldState(teamId) {
    const self = this.participants.find((p) => p.id === teamId);
    const opp = this.participants.find((p) => p.id !== teamId);
    const tickSeed = (this.seed ^ (this.tick * 2654435761) ^ ((self?.seat || 0) * 1597334677)) >>> 0;
    const packPlayer = (p) => ({
      id: p.id,
      slot: p.slot,
      x: round2(p.x),
      y: round2(p.y),
      vx: round2(p.vx),
      vy: round2(p.vy),
      hasBall: this.ball.ownerId === p.id,
    });
    return {
      tick: this.tick,
      timeSec: round3(this.timeSec),
      rngSeed: tickSeed,
      cage: {
        width: this.config.arenaWidth,
        height: this.config.arenaHeight,
        bevel: this.config.bevel,
        goalHalf: this.config.goalHalf,
        goalY: this.config.arenaHeight / 2,
      },
      score: { home: this.score[0], away: this.score[1] },
      freeze: this.freezeTicks > 0,
      overtime: this.overtime,
      ball: {
        x: round2(this.ball.x),
        y: round2(this.ball.y),
        vx: round2(this.ball.vx),
        vy: round2(this.ball.vy),
        ownerId: this.ball.ownerId,
        ownerTeam: this.ball.ownerId ? this.playerById(this.ball.ownerId)?.team ?? null : null,
      },
      self: {
        id: self.id,
        seat: self.seat,
        attackDir: self.seat === 0 ? 1 : -1,
        score: this.score[self.seat],
        players: this.teamPlayers(self.seat).map(packPlayer),
      },
      opponents: {
        id: opp.id,
        seat: opp.seat,
        players: this.teamPlayers(opp.seat).map(packPlayer),
      },
    };
  }

  _applyTeamDecision(team, decision) {
    const clean = sanitizeTeamDecision(decision);
    const members = this.teamPlayers(team);
    for (let i = 0; i < 3; i++) {
      members[i].lastAction = clean.players[i];
    }
  }

  _movePlayers(dt) {
    for (const p of this.players) {
      const act = p.lastAction;
      let mx = act.mx;
      let my = act.my;
      const mag = hypot2(mx, my);
      if (mag > 1) {
        mx /= mag;
        my /= mag;
      }
      const targetVx = mx * this.config.playerMaxSpeed;
      const targetVy = my * this.config.playerMaxSpeed;
      const ax = clamp(targetVx - p.vx, -this.config.playerAccel * dt, this.config.playerAccel * dt);
      const ay = clamp(targetVy - p.vy, -this.config.playerAccel * dt, this.config.playerAccel * dt);
      p.vx += ax;
      p.vy += ay;
      if (mag < 0.08) {
        p.vx *= 0.78;
        p.vy *= 0.78;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (mag > 0.12) p.facing = Math.atan2(my, mx);
      resolveCage(p, this.config.playerRadius, this.cage, this.config, { bounce: false, allowGoalMouth: false });
      if (p.kickCd > 0) p.kickCd--;
      if (p.tackleCd > 0) p.tackleCd--;
    }

    const minDist = this.config.playerRadius * 2;
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = hypot2(dx, dy);
        if (d < minDist && d > 1e-8) {
          const push = (minDist - d) * 0.5;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
          resolveCage(a, this.config.playerRadius, this.cage, this.config, { bounce: false });
          resolveCage(b, this.config.playerRadius, this.cage, this.config, { bounce: false });
        }
      }
    }
  }

  _nearestPlayerToBall() {
    let best = null;
    let bestD = Infinity;
    for (const p of this.players) {
      const d = hypot2(p.x - this.ball.x, p.y - this.ball.y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return { player: best, dist: bestD };
  }

  _tryClaimAndDribble() {
    const owner = this.ball.ownerId ? this.playerById(this.ball.ownerId) : null;
    if (owner) {
      const hold = this.config.playerRadius + this.config.ballRadius + 2.2;
      this.ball.x = owner.x + Math.cos(owner.facing) * hold;
      this.ball.y = owner.y + Math.sin(owner.facing) * hold;
      this.ball.vx = owner.vx;
      this.ball.vy = owner.vy;
      const hitWall = resolveCage(this.ball, this.config.ballRadius, this.cage, this.config, { bounce: true, allowGoalMouth: true });
      const contained = containBallInCage(this.ball, this.config);
      if (hitWall || contained) {
        this._noteWallBounce();
      } else {
        this.wallBounceLatch = false;
      }
      return;
    }

    const speed = hypot2(this.ball.vx, this.ball.vy);
    const { player, dist } = this._nearestPlayerToBall();
    if (player && dist <= this.config.controlRadius && speed < 260) {
      this.ball.ownerId = player.id;
      this.lastKick = this.lastKick && this.lastKick.team === player.team ? this.lastKick : null;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'possess',
        playerId: player.id,
        teamId: player.teamId,
      });
    }
  }

  _tryKickAndTackle() {
    const owner = this.ball.ownerId ? this.playerById(this.ball.ownerId) : null;

    if (owner && owner.lastAction.kick && owner.kickCd <= 0) {
      let dx = owner.lastAction.kickDx;
      let dy = owner.lastAction.kickDy;
      if (hypot2(dx, dy) < 1e-6) {
        dx = Math.cos(owner.facing);
        dy = Math.sin(owner.facing);
      }
      const len = hypot2(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const power = owner.lastAction.kickPower;
      const speed = this.config.kickSpeedMin + (this.config.kickSpeedMax - this.config.kickSpeedMin) * power;
      this.ball.ownerId = null;
      this.ball.vx = dx * speed;
      this.ball.vy = dy * speed;
      this.ball.x = owner.x + dx * (this.config.playerRadius + this.config.ballRadius + 1.5);
      this.ball.y = owner.y + dy * (this.config.playerRadius + this.config.ballRadius + 1.5);
      owner.kickCd = this.config.kickCooldownTicks;
      const goalX = owner.team === 0 ? this.config.arenaWidth : 0;
      const towardGoal = (goalX - owner.x) * dx > 0 && Math.abs(dy) < 0.72;
      const kickType = towardGoal && power >= 0.72 ? 'shot' : 'pass';
      this.lastKick = {
        type: kickType,
        playerId: owner.id,
        team: owner.team,
        teamId: owner.teamId,
        x: owner.x,
        y: owner.y,
        dx,
        dy,
        tick: this.tick,
      };
      this.ballBouncedSinceKick = false;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: kickType,
        playerId: owner.id,
        teamId: owner.teamId,
        power: round2(power),
        x: round1(this.ball.x),
        y: round1(this.ball.y),
        dx: round2(dx),
        dy: round2(dy),
      });
      return;
    }

    if (!owner) return;
    for (const p of this.players) {
      if (p.team === owner.team) continue;
      if (!p.lastAction.tackle || p.tackleCd > 0) continue;
      const d = hypot2(p.x - owner.x, p.y - owner.y);
      if (d <= this.config.tackleRadius) {
        this.ball.ownerId = p.id;
        p.tackleCd = this.config.tackleCooldownTicks;
        owner.kickCd = Math.max(owner.kickCd, 6);
        this.lastKick = null;
        this.ballBouncedSinceKick = false;
        this.events.push({
          tick: this.tick,
          t: round2(this.timeSec),
          type: 'tackle',
          playerId: p.id,
          victimId: owner.id,
          teamId: p.teamId,
        });
        break;
      }
    }
  }

  _stepFreeBall(dt) {
    if (this.ball.ownerId) return;
    this.ball.vx *= this.config.ballFriction;
    this.ball.vy *= this.config.ballFriction;
    this.ball.x += this.ball.vx * dt;
    this.ball.y += this.ball.vy * dt;
    const hitWall = resolveCage(this.ball, this.config.ballRadius, this.cage, this.config, { bounce: true, allowGoalMouth: true });
    const contained = containBallInCage(this.ball, this.config);
    if (hitWall || contained) {
      this._noteWallBounce();
    } else {
      this.wallBounceLatch = false;
    }
  }

  _noteWallBounce() {
    this.ballBouncedSinceKick = true;
    if (this.wallBounceLatch) return;
    this.wallBounceLatch = true;
    this.events.push({
      tick: this.tick,
      t: round2(this.timeSec),
      type: 'wall_bounce',
      x: round1(this.ball.x),
      y: round1(this.ball.y),
      vx: round1(this.ball.vx),
      vy: round1(this.ball.vy),
    });
  }

  _checkGoal() {
    const H = this.config.arenaHeight;
    const gy0 = H / 2 - this.config.goalHalf + this.config.ballRadius * 0.2;
    const gy1 = H / 2 + this.config.goalHalf - this.config.ballRadius * 0.2;
    if (this.ball.y < gy0 || this.ball.y > gy1) return false;
    const scoringTeam = this.ball.x < 0 ? 1 : this.ball.x > this.config.arenaWidth ? 0 : null;
    if (scoringTeam === null) return false;
    this.score[scoringTeam] += 1;
    const wallAssist = Boolean(this.ballBouncedSinceKick && this.lastKick && this.lastKick.team === scoringTeam);
    this.events.push({
      tick: this.tick,
      t: round2(this.timeSec),
      type: 'goal',
      team: scoringTeam,
      teamId: this.participants[scoringTeam].id,
      score: [...this.score],
      wallAssist,
    });
    if (wallAssist) {
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'wall_assist',
        team: scoringTeam,
        teamId: this.participants[scoringTeam].id,
      });
    }
    this.resetKickoff(scoringTeam === 0 ? 1 : 0);
    return true;
  }

  _buildFrameTelemetry() {
    const owner = this.ball.ownerId ? this.playerById(this.ball.ownerId) : null;
    let passLine = null;
    if (owner) {
      let mate = null;
      let best = -Infinity;
      for (const p of this.teamPlayers(owner.team)) {
        if (p.id === owner.id) continue;
        const progress = owner.team === 0 ? p.x : this.config.arenaWidth - p.x;
        if (progress > best) {
          best = progress;
          mate = p;
        }
      }
      if (mate) {
        passLine = {
          x1: round1(owner.x),
          y1: round1(owner.y),
          x2: round1(mate.x),
          y2: round1(mate.y),
        };
      }
    } else if (this.lastKick?.type === 'pass') {
      passLine = {
        x1: round1(this.lastKick.x),
        y1: round1(this.lastKick.y),
        x2: round1(this.ball.x),
        y2: round1(this.ball.y),
      };
    }

    let shotRay = null;
    if (!this.ball.ownerId && hypot2(this.ball.vx, this.ball.vy) >= 80) {
      shotRay = predictShotRay(this.ball, this.cage, this.config);
    }

    const intents = [[], []];
    for (const p of this.players) {
      intents[p.team].push(derivePlayerIntent(p, this.ball, this.config));
    }
    return { passLine, shotRay, intents };
  }

  _recordFrame() {
    if (this.ball.ownerId) {
      const owner = this.playerById(this.ball.ownerId);
      if (owner) this.possessionTicks[owner.team] += 1;
    }
    this.frames.push({
      tick: this.tick,
      t: round2(this.timeSec),
      score: [...this.score],
      freeze: this.freezeTicks > 0 ? 1 : 0,
      ball: {
        x: round1(this.ball.x),
        y: round1(this.ball.y),
        vx: round1(this.ball.vx),
        vy: round1(this.ball.vy),
        o: this.ball.ownerId,
      },
      players: this.players.map((p) => ({
        id: p.id,
        team: p.team,
        slot: p.slot,
        x: round1(p.x),
        y: round1(p.y),
        a: round2(p.facing),
        mx: round2(p.lastAction.mx),
        my: round2(p.lastAction.my),
        kick: p.lastAction.kick ? 1 : 0,
        tackle: p.lastAction.tackle ? 1 : 0,
        hasBall: this.ball.ownerId === p.id ? 1 : 0,
      })),
      telemetry: this._buildFrameTelemetry(),
    });
  }

  _finishIfNeeded() {
    if (this.score[0] >= this.config.scoreToWin || this.score[1] >= this.config.scoreToWin) {
      this.finished = true;
    } else if (this.overtime && this.score[0] !== this.score[1]) {
      this.finished = true;
      this.goldenGoal = true;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'golden_goal',
        score: [...this.score],
        teamId: this.score[0] > this.score[1] ? this.participants[0].id : this.participants[1].id,
      });
    } else if (!this.overtime && this.timeSec >= this.config.maxMatchSec) {
      if (this.score[0] === this.score[1]) {
        this.overtime = true;
        this.events.push({
          tick: this.tick,
          t: round2(this.timeSec),
          type: 'golden_goal_start',
          score: [...this.score],
        });
      } else {
        this.finished = true;
        this.events.push({
          tick: this.tick,
          t: round2(this.timeSec),
          type: 'time_limit',
          score: [...this.score],
        });
      }
    } else if (this.overtime && this.timeSec >= this.config.maxMatchSec + this.config.overtimeMaxSec) {
      this.finished = true;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'time_limit',
        score: [...this.score],
        overtime: true,
      });
    }
    if (this.finished) {
      if (this.score[0] > this.score[1]) this.winnerId = this.participants[0].id;
      else if (this.score[1] > this.score[0]) this.winnerId = this.participants[1].id;
      else this.winnerId = null;
    }
  }

  step(decisionsByTeamId = {}) {
    if (this.finished) return;
    const dt = this.config.dt;
    this.tick++;
    this.timeSec = this.tick * dt;

    for (let team = 0; team < 2; team++) {
      const id = this.participants[team].id;
      this._applyTeamDecision(team, decisionsByTeamId[id] || { players: [idlePlayerAction(), idlePlayerAction(), idlePlayerAction()] });
    }

    if (this.freezeTicks > 0) {
      this.freezeTicks--;
      this._recordFrame();
      this._finishIfNeeded();
      return;
    }

    this._movePlayers(dt);
    this._tryKickAndTackle();
    this._tryClaimAndDribble();
    this._stepFreeBall(dt);
    this._checkGoal();
    this._recordFrame();
    this._finishIfNeeded();
  }

  computeMatchStats() {
    const stats = this.participants.map((p) => ({
      id: p.id,
      displayName: p.displayName || p.id,
      goals: 0,
      shots: 0,
      passes: 0,
      steals: 0,
      wallAssists: 0,
      possessionTicks: this.possessionTicks[p.seat] || 0,
    }));
    for (const ev of this.events) {
      const idx = this.participants.findIndex((p) => p.id === ev.teamId);
      if (idx < 0) continue;
      if (ev.type === 'goal') stats[idx].goals += 1;
      else if (ev.type === 'shot') stats[idx].shots += 1;
      else if (ev.type === 'pass') stats[idx].passes += 1;
      else if (ev.type === 'tackle') stats[idx].steals += 1;
      else if (ev.type === 'wall_assist') stats[idx].wallAssists += 1;
    }
    return stats;
  }

  exportReplay({ cpuStatsById = {} } = {}) {
    const winnerId = this.winnerId;
    const matchStats = this.computeMatchStats();
    return {
      schema: 'botstudio.arena-replay/1',
      game: 'street-football-3v3',
      rulesVersion: 'street-football-3v3/1',
      meta: {
        matchId: this.matchId,
        tournamentId: this.tournamentId,
        seed: this.seed,
        tickRate: this.config.tickRate,
        durationSec: round2(this.timeSec),
        arena: {
          width: this.config.arenaWidth,
          height: this.config.arenaHeight,
          bevel: this.config.bevel,
          goalHalf: this.config.goalHalf,
          goalDepth: this.config.goalDepth,
        },
        score: [...this.score],
        overtime: this.overtime,
        goldenGoal: this.goldenGoal,
      },
      participants: this.participants.map((p) => ({
        seat: p.seat,
        id: p.id,
        botId: p.botId || `bot_${p.id}`,
        modelId: p.modelId || p.id,
        displayName: p.displayName || p.id,
        fullName: p.fullName || p.displayName || p.id,
        lab: p.lab || 'Baseline',
        isBaseline: p.isBaseline !== false,
        colorHex: p.colorHex || (p.seat === 0 ? '#FEDD06' : '#0076BD'),
        logoKey: p.logoKey || 'generic',
        evalMode: p.evalMode || 'baseline',
        codeSha256: p.codeSha256 || '',
        telemetryNative: false,
      })),
      cage: {
        walls: this.cage.walls.map((w) => ({ id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, kind: w.kind })),
        posts: this.cage.posts.map((p) => ({ id: p.id, x: p.x, y: p.y })),
      },
      frames: this.frames,
      events: this.events,
      highlights: buildReplayHighlights(this.events),
      summary: {
        winnerId,
        score: [...this.score],
        overtime: this.overtime,
        goldenGoal: this.goldenGoal,
        matchStats,
        placements: this.participants.map((p) => ({
          id: p.id,
          rank: winnerId === p.id ? 1 : winnerId === null ? 1 : 2,
          score: this.score[p.seat],
          cpuStrikes: cpuStatsById[p.id]?.cpuStrikes || 0,
        })),
      },
    };
  }
}
