/**
 * Everything the renderers need that is not in the replay itself, derived once per match:
 * gait phase and speed per player, which body action each event drives, ball flights, camera track.
 * All lookups are pure functions of the tick, so seeking and exporting give identical pictures.
 */
import { FLAG, PHASE, decodeFootballReplay } from './football-replay.mjs';

export const PX_PER_M = 24;
const TELEPORT_PX = 40;
const cache = new WeakMap();

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

/** Metres covered by one full left-right cycle at a given speed (m/s). */
const strideLength = (speed) => 1.25 + 0.36 * Math.min(speed, 9.5);

/** Body actions, in ticks relative to the event that causes them. */
const ACTION_WINDOW = {
  pass: [-7, 14], shot: [-10, 20], steal: [-6, 14], tackle_missed: [-6, 14],
  save: [-5, 30], block: [-3, 14], slide: [0, 62], slide_evaded: [-6, 14],
};

const LABELS = {
  steal: '抢断', slide: '铲球', slide_tackle: '铲断', slide_block: '铲球封堵', save: '扑救', block: '封堵', post: '击中门框', intercept: '拦截',
};
const PASS_LABEL = { ground: '地面传球', curve: '弧线传球', lob: '弧线高球' };
const SHOT_LABEL = { ground: '射门', curve: '弧线射门', lob: '吊射' };

export function eventLabel(e) {
  if (e.type === 'pass') return PASS_LABEL[e.style] || '传球';
  if (e.type === 'shot') return SHOT_LABEL[e.style] || '射门';
  if (e.type === 'goal') return e.ownGoal ? '乌龙球' : e.bank ? '折射进球' : e.style === 'curve' ? '弧线破门' : '进球';
  return LABELS[e.type] || '';
}

function smooth(src, radius) {
  const n = src.length;
  const out = new Float32Array(n);
  let sum = 0;
  let count = 0;
  for (let i = -radius; i < n; i++) {
    if (i + radius < n) { sum += src[i + radius]; count += 1; }
    if (i - radius - 1 >= 0) { sum -= src[i - radius - 1]; count -= 1; }
    if (i >= 0) out[i] = sum / count;
  }
  return out;
}

function inferTouches(frames) {
  const touches = [];
  let lastOwner = null;
  let lastDist = Infinity;
  let foot = 'R';
  for (const f of frames) {
    const owner = f.ball.owner;
    if (!owner) {
      lastOwner = null;
      lastDist = Infinity;
      continue;
    }
    const p = f.players.find((q) => q.id === owner);
    if (!p) continue;
    const dist = Math.hypot(f.ball.x - p.x, f.ball.y - p.y);
    if (owner !== lastOwner) {
      lastOwner = owner;
      lastDist = dist;
      continue;
    }
    if (dist > lastDist && lastDist < 28) {
      foot = foot === 'R' ? 'L' : 'R';
      touches.push({ tick: f.tick, player: p.team * 3 + p.slot, foot });
    }
    lastDist = dist;
  }
  return touches;
}

function readTouches(replay, frames) {
  if (Array.isArray(replay.touches) && replay.touches.length) {
    return replay.touches.map((row) => (Array.isArray(row)
      ? { tick: row[0], player: row[1], foot: row[2] }
      : row));
  }
  return inferTouches(frames);
}

function build(source) {
  const replay = decodeFootballReplay(source);
  const { frames } = replay;
  const n = frames.length;
  const step = replay.track?.step || 2;
  const origin = frames[0]?.tick ?? 1;
  const hz = (replay.meta?.tickRate || 60) / step;

  const players = frames[0].players.map((p0, idx) => {
    const speed = new Float32Array(n);
    const phase = new Float32Array(n);
    const accel = new Float32Array(n);
    const turn = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      const a = frames[i - 1].players[idx];
      const b = frames[i].players[idx];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      speed[i] = d > TELEPORT_PX ? 0 : (d / PX_PER_M) * hz;
      let da = b.a - a.a;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      turn[i] = d > TELEPORT_PX ? 0 : da * hz;
    }
    const s = smooth(speed, 3);
    for (let i = 1; i < n; i++) {
      accel[i] = (s[i] - s[i - 1]) * hz;
      phase[i] = phase[i - 1] + (s[i] / hz / strideLength(s[i])) * Math.PI * 2;
    }
    return { id: p0.id, team: p0.team, slot: p0.slot, speed: s, phase, accel: smooth(accel, 4), turn: smooth(turn, 4), actions: [] };
  });
  const byId = new Map(players.map((p) => [p.id, p]));

  const labels = [];
  for (const e of replay.events) {
    const win = ACTION_WINDOW[e.type];
    const actor = byId.get(e.playerId);
    if (win && actor) {
      // An evaded slide is shown by the carrier hopping over it; the slider already has its own action.
      const who = e.type === 'slide_evaded' ? byId.get(e.victimId) : actor;
      who.actions.push({ type: e.type, tick: e.tick, start: e.tick + win[0], end: e.tick + win[1], event: e });
    }
    if (e.type === 'slide_tackle') byId.get(e.victimId)?.actions.push({ type: 'felled', tick: e.tick, start: e.tick, end: e.tick + 40, event: e });
    const text = e.type === 'goal' ? '' : (eventLabel(e) ? eventLabelEn(e) : '');
    if (text && actor) labels.push({ tick: e.tick, end: e.tick + 52, text, playerId: e.playerId, type: e.type, style: e.style });
  }

  const flights = [];
  const at = (tick) => clamp(Math.round((tick - origin) / step), 0, n - 1);
  const kicks = replay.events.filter((e) => e.type === 'pass' || e.type === 'shot');
  const goals = replay.events.filter((e) => e.type === 'goal');
  kicks.forEach((e, k) => {
    const from = at(e.tick);
    const limit = Math.min(n - 1, k + 1 < kicks.length ? at(kicks[k + 1].tick) : n - 1, from + 90);
    // A kick on the newest live frame has no later sample yet. Keep the flight open on that frame
    // instead of reading past the end of the buffer.
    let to = Math.min(from + 1, n - 1);
    while (to < limit && frames[to] && !frames[to].ball.owner && frames[to].phase !== PHASE.KICKOFF) to += 1;
    const endTick = frames[to]?.tick ?? frames[from].tick;
    const goal = goals.find((g) => g.tick >= e.tick && g.tick <= endTick + 2);
    if (goal) to = Math.min(to, at(goal.tick + 14));
    flights.push({ from, to, startTick: e.tick, endTick: frames[to].tick, kind: e.type, style: e.style, playerId: e.playerId, team: byId.get(e.playerId).team, goal: Boolean(goal) });
  });

  // The operator knows the future: smoothing is centred, so the camera leads the ball instead of chasing it.
  const fx = new Float32Array(n);
  const fy = new Float32Array(n);
  const spread = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const { ball, players: ps } = frames[i];
    let mx = 0;
    let my = 0;
    for (const p of ps) { mx += p.x / 6; my += p.y / 6; }
    fx[i] = ball.x * 0.78 + mx * 0.22;
    fy[i] = ball.y * 0.6 + my * 0.4;
    const near = ps.map((p) => Math.abs(p.x - ball.x)).sort((a, b) => a - b);
    spread[i] = near[3];
  }
  const camera = {
    wideX: smooth(smooth(fx, 22), 22), wideY: smooth(smooth(fy, 26), 26), spread: smooth(smooth(spread, 40), 30),
    nearX: smooth(smooth(fx, 12), 12), nearY: smooth(smooth(fy, 12), 12),
  };

  const rollX = new Float32Array(n);
  const rollY = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    const dx = frames[i].ball.x - frames[i - 1].ball.x;
    const dy = frames[i].ball.y - frames[i - 1].ball.y;
    const jump = Math.hypot(dx, dy) > 60;
    rollX[i] = rollX[i - 1] + (jump ? 0 : dx);
    rollY[i] = rollY[i - 1] + (jump ? 0 : dy);
  }

  const touches = readTouches(replay, frames);
  return { replay, frames, step, origin, count: n, players, byId, labels, flights, goals, camera, rollX, rollY, touches };
}

export function footballTimeline(replay) {
  let t = cache.get(replay);
  if (!t) {
    t = build(replay);
    cache.set(replay, t);
    cache.set(t.replay, t);
  }
  return t;
}

export function mix(array, s) {
  return lerp(array[s.i], array[s.j], s.k);
}

/** Interpolated state at a (fractional) tick. `i`, `j`, `k` index the per-frame arrays above. */
export function sampleFootball(tl, tick) {
  const origin = tl.origin ?? tl.frames[0]?.tick ?? 1;
  const pos = clamp((tick - origin) / tl.step, 0, tl.count - 1);
  const i = Math.floor(pos);
  const j = Math.min(tl.count - 1, i + 1);
  let k = pos - i;
  const a = tl.frames[i];
  const b = tl.frames[j];
  if (a.phase !== b.phase && b.phase === PHASE.KICKOFF) k = 0;
  const ballJump = Math.hypot(b.ball.x - a.ball.x, b.ball.y - a.ball.y) > 60;
  const bk = ballJump ? 0 : k;
  const players = a.players.map((p, idx) => {
    const q = b.players[idx];
    if (Math.hypot(q.x - p.x, q.y - p.y) > TELEPORT_PX) return p;
    let da = q.a - p.a;
    if (da > Math.PI) da -= Math.PI * 2;
    if (da < -Math.PI) da += Math.PI * 2;
    return { ...p, x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k), a: p.a + da * k };
  });
  return {
    tick, i, j, k, t: lerp(a.t, b.t, k), phase: a.phase, score: a.score, players,
    ball: { x: lerp(a.ball.x, b.ball.x, bk), y: lerp(a.ball.y, b.ball.y, bk), z: lerp(a.ball.z, b.ball.z, bk), owner: a.ball.owner },
  };
}

const MOVE_EN = {
  slide: 'Sliding', felled: 'Recovering', down: 'Getting up', stumble: 'Stumbling',
  sprintBall: 'Dribbling at pace', sprint: 'Sprinting', runBall: 'Dribbling', run: 'Running',
  walkBall: 'On the ball', walk: 'Moving', hold: 'Holding', reach: 'Challenging',
};
const EVENT_EN = {
  steal: 'Stealing', slide: 'Sliding', slide_tackle: 'Slide tackle', slide_block: 'Blocking',
  save: 'Saving', block: 'Blocking', post: 'Off the post', intercept: 'Intercepting',
  pass: 'Passing', shot: 'Shooting', pass_complete: 'Pass completed', tackle_missed: 'Tackle missed',
  wall_bounce: 'Off the wall', kickoff: 'Kickoff', full_time: 'Full time', time_cap: 'Time up', slide_evaded: 'Slide evaded',
};

/** What a player is visibly doing, in words. Used by labels, the tactical board and the side panel. */
export function movementLabel(tl, s, idx, lang = 'zh') {
  const p = s.players[idx];
  const act = tl.players[idx].actions.find((x) => s.tick >= x.start && s.tick <= x.end && x.type !== 'slide_evaded');
  const en = lang === 'en';
  if (p.flags & FLAG.SLIDE) return en ? MOVE_EN.slide : '铲球';
  if (act?.type === 'felled') return en ? MOVE_EN.felled : '被铲倒';
  if (act && act.type !== 'slide') return (en ? (EVENT_EN[act.type] || 'Challenging') : (eventLabel(act.event) || '伸脚抢球'));
  if (p.flags & FLAG.DOWN) return en ? MOVE_EN.down : '起身';
  if (p.flags & FLAG.STUMBLE) return en ? MOVE_EN.stumble : '踉跄';
  const v = mix(tl.players[idx].speed, s);
  if (p.flags & FLAG.SPRINT) return p.hasBall ? (en ? MOVE_EN.sprintBall : '带球冲刺') : (en ? MOVE_EN.sprint : '冲刺');
  if (v > 3.4) return p.hasBall ? (en ? MOVE_EN.runBall : '带球跑') : (en ? MOVE_EN.run : '跑动');
  if (v > 0.5) return p.hasBall ? (en ? MOVE_EN.walkBall : '控球') : (en ? MOVE_EN.walk : '走动');
  return en ? MOVE_EN.hold : '站位';
}

const INTENT_EN = {
  追球: 'Chasing', 守门: 'Keeping goal', 二点球: 'Second ball', 收缩防线: 'Dropping back',
  上抢: 'Pressing', 夹击: 'Doubling up', 反击前插: 'Counter run', 快速推进: 'Advancing',
  飞身铲球: 'Sliding', 解围长传: 'Clearing', 伸脚抢断: 'Tackling', 弧线吊传: 'Lofted pass',
  扑救: 'Saving', 抢落点: 'Attacking the drop', 前插: 'Running forward', 地面传球: 'Ground pass',
  带球突进: 'Dribbling', 压上保护: 'Covering', 弧线搓传: 'Curved pass', 射门: 'Shooting',
  弧线射门: 'Curved shot', 直塞反击: 'Through ball', 进球庆祝: 'Celebrating', 跟上庆祝: 'Joining the celebration',
  走回中圈: 'Walking back', chase: 'Chasing', hold: 'Holding', support: 'Supporting',
  Advance: 'Advancing', Chase: 'Chasing', Defend: 'Defending', press: 'Pressing',
  cover: 'Covering', mark: 'Marking', Dribble: 'Dribbling', tackle: 'Tackling',
  Shoot: 'Shooting', Midfield: 'Holding midfield', drive: 'Driving forward',
  shoot: 'Shooting', pass: 'Passing',
};

export function intentLabelEn(intent) {
  if (!intent) return '';
  if (INTENT_EN[intent]) return INTENT_EN[intent];
  return /[\u4e00-\u9fff]/.test(intent) ? '' : intent;
}

export function eventLabelEn(e) {
  if (!e) return '';
  if (e.type === 'pass') return e.style === 'curve' ? 'Curved pass' : e.style === 'lob' ? 'Lofted pass' : 'Pass';
  if (e.type === 'shot') return e.style === 'curve' ? 'Curved shot' : e.style === 'lob' ? 'Chip shot' : 'Shot';
  if (e.type === 'goal') return e.ownGoal ? 'Own goal' : e.bank ? 'Banked goal' : e.style === 'curve' ? 'Curved goal' : e.carried ? 'Carried goal' : 'Goal';
  return EVENT_EN[e.type] || e.type;
}
