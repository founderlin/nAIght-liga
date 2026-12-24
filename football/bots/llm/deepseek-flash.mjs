// Tuned 3v3 cage strategy. Started from a DeepSeek Flash generation, then rewritten
// for keeper duty, high press, and short combination play. Stamina is 0-1.

const STYLE = {
  keeperDepth: 86,
  keeperSweep: 124,
  pressHigh: true,
  gegen: true,
  trap: true,
  passBias: 1.2,
  switchBias: 0.65,
  cutbackBias: 0.8,
  shootRange: 236,
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dist = (a, b) => Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));

function blank() {
  return {
    mx: 0, my: 0, sprint: false, kick: false, kickDx: 0, kickDy: 0,
    kickPower: 0, kickLoft: 0, kickCurl: 0, tackle: false, slide: false, intent: '',
  };
}

function move(p, tx, ty, sprint, intent) {
  const a = blank();
  const dx = tx - p.x;
  const dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  if (d >= 1) {
    a.mx = dx / d;
    a.my = dy / d;
  }
  a.sprint = !!(sprint && d > 26 && (p.stamina == null || p.stamina > 0.16));
  a.intent = intent;
  return a;
}

function keeperOf(players) {
  return players.find((p) => p.role === 'keeper') || players.find((p) => p.slot === 0) || players[0];
}

function along(ownX, dir, depth) {
  return ownX + dir * depth;
}

function clampDepth(x, ownX, dir, minD, maxD) {
  return along(ownX, dir, clamp(Math.abs(x - ownX), minD, maxD));
}

function laneGap(from, to, foes) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len2 = dx * dx + dy * dy || 1;
  let gap = 999;
  let side = 1;
  for (const f of foes) {
    const t = ((f.x - from.x) * dx + (f.y - from.y) * dy) / len2;
    if (t < 0.08 || t > 1.02) continue;
    const off = (dx * (f.y - from.y) - dy * (f.x - from.x)) / Math.sqrt(len2);
    if (Math.abs(off) < gap) {
      gap = Math.abs(off);
      side = off > 0 ? 1 : -1;
    }
  }
  return { gap, side };
}

function spaceAround(p, foes) {
  let best = 999;
  for (const f of foes) best = Math.min(best, dist(p, f));
  return best;
}

function kick(p, tx, ty, power, loft, curl, intent) {
  const a = blank();
  const dx = tx - p.x;
  const dy = ty - p.y;
  const d = Math.hypot(dx, dy) || 1;
  a.kick = true;
  a.kickDx = dx / d;
  a.kickDy = dy / d;
  a.kickPower = clamp(power, 0.12, 0.96);
  a.kickLoft = clamp(loft, 0, 1);
  a.kickCurl = clamp(curl, -1, 1);
  a.intent = intent;
  return a;
}

function passBall(p, mate, foes, intent) {
  const lead = clamp(dist(p, mate) / 340, 0.12, 0.7);
  const to = { x: mate.x + (mate.vx || 0) * lead, y: mate.y + (mate.vy || 0) * lead };
  const d = dist(p, to);
  const { gap, side } = laneGap(p, to, foes);
  if (gap > 26) return kick(p, to.x, to.y, 0.16 + d / 820, 0, 0, intent || 'pass');
  if (d > 190) return kick(p, to.x, to.y, 0.42 + d / 1400, 0.58, 0, 'lob');
  const ang = Math.atan2(to.y - p.y, to.x - p.x) - side * 0.32;
  return kick(p, p.x + Math.cos(ang) * d, p.y + Math.sin(ang) * d, 0.2 + d / 900, 0, side * 0.72, 'curve');
}

function shootBall(p, goalX, aimY, curl, loft, intent) {
  const power = loft > 0.25 ? 0.8 : 0.88;
  return kick(p, goalX, aimY, power, loft, curl, intent);
}

function guard(p, ball, foes, ownX, dir, gy, gh) {
  const speed = Math.hypot(ball.vx || 0, ball.vy || 0);
  const holdX = along(ownX, dir, STYLE.keeperDepth);
  let tx = holdX;
  let ty = gy + clamp((ball.y - gy) * 0.46, -gh + 8, gh - 8);
  const toward = (ownX - ball.x) * (ball.vx || 0) > 0;
  if (!ball.ownerId && toward && speed > 150) {
    const t = (holdX - ball.x) / (ball.vx || 1e-6);
    if (t > 0 && t < 1.15) {
      ty = clamp(ball.y + (ball.vy || 0) * t, gy - gh - 8, gy + gh + 8);
      return move(p, holdX, ty, true, 'gksave');
    }
  }
  const carrier = foes.find((f) => f.hasBall) || null;
  if (carrier && Math.abs(carrier.x - ownX) < 230) {
    const d = dist(p, carrier);
    ty = gy + clamp((carrier.y - gy) * 0.58, -gh + 6, gh - 6);
    if (d < 78 && Math.abs(p.x - ownX) < 140) {
      const nx = clampDepth(carrier.x - dir * 16, ownX, dir, 30, 138);
      return move(p, nx, carrier.y, d > 36, d < 72 ? 'gk1v1' : 'gkstep');
    }
    tx = along(ownX, dir, STYLE.keeperDepth + (Math.abs(carrier.x - ownX) < 170 ? 12 : 0));
    return move(p, clampDepth(tx, ownX, dir, 32, 138), ty, false, 'gkangle');
  }
  if (!ball.ownerId && Math.abs(ball.x - ownX) < STYLE.keeperSweep + 36) {
    let foeD = 999;
    for (const f of foes) foeD = Math.min(foeD, dist(f, ball));
    if (dist(p, ball) + 10 < foeD) {
      return move(p, clampDepth(ball.x, ownX, dir, 24, STYLE.keeperSweep), ball.y, true, 'gksweep');
    }
  }
  return move(p, clampDepth(tx, ownX, dir, 32, 138), ty, dist(p, { x: tx, y: ty }) > 64, 'gkhold');
}

function press(p, carrier, ball, ownX, dir) {
  const d = dist(p, carrier) || 1;
  if (ball.protected) {
    const tx = carrier.x + (ownX - carrier.x) * 0.16;
    return move(p, tx, carrier.y, d > 50, 'delay');
  }
  const act = move(p, carrier.x + (carrier.vx || 0) * 0.1, carrier.y + (carrier.vy || 0) * 0.1, d > 34, STYLE.pressHigh ? 'presshi' : 'pressmd');
  if (d < 31 && p.canTackle) {
    act.tackle = true;
    act.intent = 'tackle';
    return act;
  }
  const threat = Math.hypot(carrier.vx || 0, carrier.vy || 0) > 96 || Math.abs(carrier.x - ownX) < 210;
  if (p.canSlide && (p.stamina == null || p.stamina > 0.28) && d > 34 && d < 60 && threat) {
    act.slide = true;
    act.mx = (carrier.x - p.x) / d;
    act.my = (carrier.y - p.y) / d;
    act.intent = 'slide';
    return act;
  }
  if (STYLE.pressHigh && Math.abs(carrier.x - ownX) > 280) act.intent = 'presshi';
  return act;
}

function markMan(p, mark, ownX, gy) {
  const tx = mark.x + (ownX - mark.x) * 0.28;
  const ty = mark.y + (gy - mark.y) * 0.12;
  return move(p, tx, ty, dist(p, mark) > 70, 'mark');
}

function coverLane(p, carrier, ownX, gy) {
  const tx = carrier.x + (ownX - carrier.x) * 0.38;
  const ty = gy + (carrier.y - gy) * 0.45;
  return move(p, tx, ty, dist(p, carrier) > 90, 'cover');
}

function choosePass(p, mates, foes, goalX, styleBias) {
  let best = null;
  let bestScore = -1e9;
  for (const m of mates) {
    const d = dist(p, m);
    if (d < 46 || d > 360) continue;
    const open = spaceAround(m, foes);
    if (open < 36) continue;
    const advance = Math.abs(goalX - p.x) - Math.abs(goalX - m.x);
    const weak = Math.abs(m.y - p.y);
    const score = open * 1.3 + advance * styleBias + weak * (STYLE.switchBias * 0.25) - d * 0.08;
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

function onBall(p, mates, foes, goalX, gy, gh, ball, W, H) {
  const dGoal = Math.abs(goalX - p.x);
  const pressure = spaceAround(p, foes);
  const oppKeeper = foes.reduce((a, b) => (Math.abs(a.x - goalX) < Math.abs(b.x - goalX) ? a : b));
  const farSide = oppKeeper.y > gy ? -1 : 1;
  const aimY = gy + farSide * (gh - 14);
  const shotLane = laneGap(p, { x: goalX, y: aimY }, foes);
  const outMates = mates.filter((m) => m.role !== 'keeper' && m.slot !== 0);
  const byline = dGoal < 118 && Math.abs(p.y - gy) > gh * 0.55;
  const cutMate = outMates.slice().sort((a, b) => Math.abs(a.y - gy) - Math.abs(b.y - gy))[0];

  if (byline && cutMate && dist(p, cutMate) < 240 && STYLE.cutbackBias >= 0.75) {
    return passBall(p, cutMate, foes, 'cutback');
  }
  if (dGoal < STYLE.shootRange && Math.abs(p.y - gy) < 210) {
    if (shotLane.gap > 16) return shootBall(p, goalX, aimY, 0, 0, farSide < 0 ? 'far' : 'near');
    if (Math.abs(oppKeeper.x - goalX) > 78) return shootBall(p, goalX, gy, 0, 0.46, 'chip');
    return shootBall(p, goalX, aimY, farSide * 0.62, 0, 'curl');
  }
  if (dGoal < 92 && pressure > 28) return shootBall(p, goalX, aimY, 0, 0, 'shot');

  const fieldMates = mates.filter((m) => m.role !== 'keeper' && m.slot !== 0);
  const mate = choosePass(p, fieldMates, foes, goalX, STYLE.passBias);
  const ahead = mate && Math.abs(goalX - mate.x) + 48 < dGoal && spaceAround(mate, foes) > 52;
  const wall = p.y < 70 || p.y > H - 70;
  if (mate && (pressure < 42 || (ahead && pressure < 68))) {
    if (wall && laneGap(p, mate, foes).gap < 22) {
      const wallY = p.y < H / 2 ? 18 : H - 18;
      return kick(p, mate.x, wallY, 0.34, 0, 0, 'wallps');
    }
    const intent = Math.abs(mate.y - p.y) > 150 ? 'switch' : (ahead ? 'thru' : 'pass');
    return passBall(p, mate, foes, intent);
  }

  let tx = goalX - Math.sign(goalX - p.x || 1) * 36;
  let ty = clamp(p.y + (gy - p.y) * 0.22, 36, H - 36);
  let nearest = null;
  let nd = 1e9;
  for (const f of foes) {
    const d = dist(p, f);
    if (d < nd) {
      nd = d;
      nearest = f;
    }
  }
  if (nearest && nd < 74) ty = clamp(p.y + (p.y >= nearest.y ? 58 : -58), 36, H - 36);
  if (dGoal < 90) return move(p, goalX, gy, true, 'carryin');
  return move(p, tx, ty, pressure > 60, 'carry');
}

function support(p, carrier, mates, goalX, gy, gh, dir, H, ownX) {
  if (p.role === 'keeper' || p.slot === 0) {
    return move(p, along(ownX, dir, STYLE.keeperDepth), gy + clamp((carrier.y - gy) * 0.2, -28, 28), false, 'rest');
  }
  const dGoal = Math.abs(goalX - carrier.x);
  if (dGoal < 130 && Math.abs(carrier.y - gy) > gh * 0.5) {
    return move(p, goalX - dir * 88, gy + (p.y >= gy ? 18 : -18), true, 'cutback');
  }
  const ahead = carrier.x + dir * (p.role === 'forward' || p.slot === 2 ? 110 : 70);
  const side = (p.slot === 1 ? -1 : 1) * (STYLE.trap ? 118 : 96);
  const tx = clamp(ahead, 40, 920);
  const ty = clamp(gy + side + (carrier.y - gy) * 0.25, 40, H - 40);
  return move(p, tx, ty, true, p.role === 'forward' || p.slot === 2 ? 'run' : 'support');
}

export function decide(state) {
  const me = state.self;
  const opp = state.opponents;
  const ball = state.ball;
  const cage = state.cage;
  const W = cage.width;
  const H = cage.height;
  const gy = cage.goalY;
  const gh = cage.goalHalf;
  const dir = me.attackDir || 1;
  const goalX = dir > 0 ? W : 0;
  const ownX = dir > 0 ? 0 : W;
  const myP = me.players || [];
  const opP = (opp && opp.players) || [];
  const keeper = keeperOf(myP);
  const mine = myP.find((p) => p.hasBall) || myP.find((p) => p.id === ball.ownerId) || null;
  const theirs = opP.find((p) => p.hasBall) || opP.find((p) => p.id === ball.ownerId) || null;
  const out = [];

  for (const p of myP) {
    if (p.down) {
      out[p.slot] = blank();
      continue;
    }
    const mates = myP.filter((m) => m.id !== p.id);

    if (mine && mine.id === p.id) {
      if (p === keeper || p.role === 'keeper') {
        const target = choosePass(p, mates, opP, goalX, 0.8) || mates[0];
        out[p.slot] = target ? passBall(p, target, opP, 'gkout') : move(p, along(ownX, dir, 70), gy, false, 'gkhold');
      } else {
        out[p.slot] = onBall(p, mates, opP, goalX, gy, gh, ball, W, H);
      }
      continue;
    }

    if (mine) {
      out[p.slot] = support(p, mine, mates, goalX, gy, gh, dir, H, ownX);
      continue;
    }

    if (p === keeper || p.role === 'keeper') {
      out[p.slot] = guard(p, ball, opP, ownX, dir, gy, gh);
      continue;
    }

    if (theirs) {
      const field = myP.filter((m) => m !== keeper && !m.down);
      const presser = field.slice().sort((a, b) => dist(a, theirs) - dist(b, theirs))[0];
      if (p === presser) {
        out[p.slot] = press(p, theirs, ball, ownX, dir);
      } else if (STYLE.trap && (theirs.y < 90 || theirs.y > H - 90) && dist(p, theirs) < 110) {
        out[p.slot] = press(p, theirs, ball, ownX, dir);
        out[p.slot].intent = 'trap';
      } else {
        const marks = opP.filter((q) => q.id !== theirs.id);
        const danger = marks.slice().sort((a, b) => Math.abs(a.x - ownX) - Math.abs(b.x - ownX))[0];
        out[p.slot] = danger ? markMan(p, danger, ownX, gy) : coverLane(p, theirs, ownX, gy);
        if (STYLE.gegen && Math.abs(theirs.x - goalX) < 420 && dist(p, theirs) < 150) {
          out[p.slot] = coverLane(p, theirs, ownX, gy);
          out[p.slot].intent = 'gegen';
        }
      }
      continue;
    }

    const field = myP.filter((m) => m !== keeper && !m.down);
    const chaser = field.slice().sort((a, b) => dist(a, ball) - dist(b, ball))[0];
    if (p === chaser) {
      const lead = clamp(dist(p, ball) / 280, 0.08, 0.45);
      out[p.slot] = move(p, ball.x + (ball.vx || 0) * lead, ball.y + (ball.vy || 0) * lead, true, 'chase');
    } else {
      out[p.slot] = move(p, ball.x + (ownX - ball.x) * 0.35, gy + (ball.y - gy) * 0.4, true, 'cover');
    }
  }

  const players = [];
  for (let i = 0; i < 3; i++) {
    const a = out[i] || blank();
    let mx = a.mx || 0;
    let my = a.my || 0;
    const len = Math.hypot(mx, my);
    if (len > 1) {
      mx /= len;
      my /= len;
    }
    players.push({
      mx, my,
      sprint: !!a.sprint,
      kick: !!a.kick,
      kickDx: a.kickDx || 0,
      kickDy: a.kickDy || 0,
      kickPower: a.kickPower || 0,
      kickLoft: a.kickLoft || 0,
      kickCurl: a.kickCurl || 0,
      tackle: !!a.tackle,
      slide: !!a.slide,
      intent: String(a.intent || '').slice(0, 10),
    });
  }
  return { players };
}

export function init() {}
