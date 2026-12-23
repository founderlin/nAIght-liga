// Baseline sparring squad: high press. Two players hunt the ball, slide in late, shoot early.

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function read(s) {
  const dir = s.self.attackDir;
  const W = s.cage.width;
  const v = { s, dir, W, H: s.cage.height, gy: s.cage.goalY, me: s.self.players, foes: s.opponents.players, ball: s.ball };
  v.goalX = dir > 0 ? W : 0;
  v.ownX = dir > 0 ? 0 : W;
  v.up = (x) => (dir > 0 ? x : W - x);
  v.at = (depth) => (dir > 0 ? depth : W - depth);
  v.mine = v.me.find((p) => p.hasBall) || null;
  v.carrier = v.foes.find((p) => p.hasBall) || null;
  // A lofted ball is met where it lands.
  const b = v.ball;
  const hang = b.z > 26 || b.vz > 30 ? (b.vz + Math.sqrt(b.vz * b.vz + 470 * b.z)) / 235 : 0;
  v.spot = b.ownerId ? b : { x: clamp(b.x + b.vx * hang * 0.93, 20, W - 20), y: clamp(b.y + b.vy * hang * 0.93, 20, s.cage.height - 20) };
  v.flying = hang > 0.15;
  return v;
}

function run(p, x, y, pace, intent, sprint = false) {
  const dx = x - p.x;
  const dy = y - p.y;
  const d = Math.hypot(dx, dy) || 1;
  const k = d < 5 ? 0 : pace * Math.min(1, d / 26);
  return { mx: (dx / d) * k, my: (dy / d) * k, sprint: sprint && d > 34, intent };
}

// Meet a loose ball where it is going, not where it is.
function chase(v, p) {
  if (v.flying) return run(p, v.spot.x, v.spot.y, 1, '抢落点', true);
  const d = dist(p, v.ball);
  const t = clamp(d / 260, 0, 0.8);
  return run(p, v.ball.x + v.ball.vx * t * 0.75, v.ball.y + v.ball.vy * t * 0.75, 1, '追球', d > 46);
}

function press(v, p, { slide = false, sprint = true } = {}) {
  const c = v.carrier;
  const d = dist(p, c);
  const act = run(p, c.x + c.vx * 0.12 - v.dir * 6, c.y + c.vy * 0.12, 1, '上抢', sprint && d > 60);
  if (d < 30 && p.canTackle && !v.ball.protected) return { ...act, tackle: true, intent: '伸脚抢断' };
  if (slide && d > 32 && d < 62 && p.canSlide && p.stamina > 0.45 && !v.ball.protected && Math.hypot(c.vx, c.vy) > 90) {
    const lead = d / 300;
    return { ...run(p, c.x + c.vx * lead, c.y + c.vy * lead, 1, '飞身铲球'), slide: true };
  }
  return act;
}

function guard(v, p, off = 36) {
  const b = v.ball;
  const incoming = !b.ownerId && (v.ownX - b.x) * b.vx > 0 && Math.hypot(b.vx, b.vy) > 170;
  const x = v.at(off);
  if (incoming) {
    const y = b.y + (b.vy / (b.vx || 1)) * (x - b.x);
    if (Math.abs(y - v.gy) < v.s.cage.goalHalf + 40) return run(p, x, clamp(y, v.gy - 60, v.gy + 60), 1, '扑救', true);
  }
  const far = Math.abs(b.x - v.ownX);
  return run(p, x, v.gy + clamp((b.y - v.gy) * (34 / Math.max(90, far)) * 1.5, -34, 34), far > 480 ? 0.4 : 0.85, '守门');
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

// Clear lane: roll it. Blocked but near: bend it round the defender. Blocked and far: lift it over.
function pass(v, p, mate, intent) {
  const lead = clamp(dist(p, mate) / 340, 0.15, 0.75);
  const to = { x: clamp(mate.x + mate.vx * lead, 30, v.W - 30), y: clamp(mate.y + mate.vy * lead, 30, v.H - 30) };
  const d = dist(p, to);
  const { gap, side } = laneGap(p, to, v.foes);
  if (gap > 30) return { kick: true, kickDx: to.x - p.x, kickDy: to.y - p.y, kickPower: clamp(0.05 + d * 0.0019, 0.08, 0.7), intent: intent || '地面传球' };
  if (d > 190) {
    const loft = 0.72;
    const hang = (2 * (40 + 165 * loft)) / 235;
    const far = { x: clamp(mate.x + mate.vx * hang, 40, v.W - 60), y: clamp(mate.y + mate.vy * hang, 40, v.H - 40) };
    const reach = dist(p, far);
    return { kick: true, kickDx: far.x - p.x, kickDy: far.y - p.y, kickPower: clamp((reach / (hang * 0.88 * (1 - 0.3 * loft)) - 190) / 420, 0, 0.72), kickLoft: loft, intent: '弧线吊传' };
  }
  const a = Math.atan2(to.y - p.y, to.x - p.x) - side * 0.3;
  return { kick: true, kickDx: Math.cos(a), kickDy: Math.sin(a), kickPower: clamp(0.12 + d * 0.0021, 0.15, 0.6), kickCurl: side, intent: '弧线搓传' };
}

function shoot(v, p, { power = 0.92, curl = 0, loft = 0 } = {}) {
  const keeper = v.foes.reduce((a, b) => (Math.abs(a.x - v.goalX) < Math.abs(b.x - v.goalX) ? a : b));
  const corner = keeper.y > v.gy ? -1 : 1;
  const ty = v.gy + corner * (v.s.cage.goalHalf - 17);
  let a = Math.atan2(ty - p.y, v.goalX - p.x);
  const spin = curl * corner * v.dir;
  a -= spin * 0.2;
  return { kick: true, kickDx: Math.cos(a), kickDy: Math.sin(a), kickPower: power, kickCurl: spin, kickLoft: loft, intent: curl ? '弧线射门' : '射门' };
}

// Carry towards a point, stepping round whoever is in the way.
function dribble(v, p, x, y, intent) {
  let ax = x - p.x;
  let ay = y - p.y;
  const n = Math.hypot(ax, ay) || 1;
  ax /= n;
  ay /= n;
  for (const f of v.foes) {
    const d = dist(p, f);
    if (d > 84 || f.down) continue;
    const ahead = ((f.x - p.x) * ax + (f.y - p.y) * ay) / (d || 1);
    if (ahead < 0.1) continue;
    const side = ax * (f.y - p.y) - ay * (f.x - p.x) > 0 ? -1 : 1;
    const k = ((84 - d) / 84) * 1.7;
    const px = -ay * side * k;
    const py = ax * side * k;
    ax += px;
    ay += py;
  }
  const open = v.foes.every((f) => dist(p, f) > 78);
  return { ...run(p, p.x + ax * 90, p.y + ay * 90, 1, intent), sprint: open && p.stamina > 0.35 };
}

function nearest(list, q, skip = []) {
  let best = null;
  for (const p of list) if (!skip.includes(p) && !p.down && (!best || dist(p, q) < dist(best, q))) best = p;
  return best;
}

const space = (v, p) => Math.min(...v.foes.map((f) => dist(p, f)));
const finish = (list) => ({ players: list.map((a) => a || {}) });

export function decide(state) {
  const v = read(state);
  const out = [];
  const last = v.me.reduce((a, b) => (v.up(a.x) < v.up(b.x) ? a : b));

  if (v.mine) {
    const p = v.mine;
    const range = Math.abs(v.goalX - p.x);
    for (const m of v.me) {
      if (m === p) continue;
      const lane = m.slot < p.slot || (m.slot === 0) ? -1 : 1;
      out[m.slot] = m === last && v.up(p.x) > 330
        ? run(m, v.at(v.up(p.x) - 210), v.gy, 0.7, '压上保护')
        : run(m, v.at(clamp(v.up(p.x) + 90, 0, v.W - 90)), v.gy + lane * 125, 1, '前插', m.stamina > 0.5);
    }
    const mate = v.me.filter((m) => m !== p && v.up(m.x) > v.up(p.x) - 30).sort((a, b) => space(v, b) - space(v, a))[0];
    if (range < 235 && laneGap(p, { x: v.goalX, y: v.gy }, v.foes).gap > 18) out[p.slot] = shoot(v, p, { power: 0.95 });
    else if (range < 150) out[p.slot] = shoot(v, p, { power: 0.86, curl: 0.7 });
    else if (mate && space(v, p) < 44 && space(v, mate) > 70) out[p.slot] = pass(v, p, mate);
    else out[p.slot] = dribble(v, p, v.goalX, v.gy, '带球突进');
    return finish(out);
  }

  const first = nearest(v.me, v.spot) || v.me[0];
  const second = nearest(v.me, v.spot, [first]) || v.me[1];
  for (const p of v.me) {
    if (p === first) out[p.slot] = v.carrier ? press(v, p, { slide: true }) : chase(v, p);
    else if (p === second && (v.up(v.ball.x) > 300 || p !== last)) {
      out[p.slot] = v.carrier
        ? (dist(p, v.carrier) < 66 ? press(v, p, { slide: false }) : run(p, v.carrier.x - v.dir * 64, v.carrier.y + (p.y > v.carrier.y ? 34 : -34), 1, '夹击', p.stamina > 0.4))
        : run(p, v.ball.x - v.dir * 80, v.gy, 0.85, '二点球');
    } else out[p.slot] = guard(v, p, v.up(v.ball.x) > 400 ? 190 : 40);
  }
  return finish(out);
}
