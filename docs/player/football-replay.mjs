/**
 * Compact replay codec for 3v3 cage street football, shared by the engine (Node) and the players (browser).
 *
 * A match is stored as `replay.track`: one column per quantity, sampled every `step` ticks,
 * delta-encoded and packed as text (one character for most samples, runs of "no change" collapsed). `decodeFootballReplay()` expands it to the `frames[]` array the renderers consume.
 */
export const TRACK_ENCODING = 'football-columnar/2';
export const PHASE = Object.freeze({ LIVE: 0, KICKOFF: 1, GOAL: 2, FULL_TIME: 3 });
export const FLAG = Object.freeze({ SPRINT: 1, SLIDE: 2, DOWN: 4, STUMBLE: 8 });

const HEAD_COLUMNS = ['clock', 'phase', 'bx', 'by', 'bz', 'owner'];
const PLAYER_COLUMNS = ['x', 'y', 'a', 'stamina', 'flags', 'intent'];
export const PLAYER_COUNT = 6;
export const ROW_LENGTH = HEAD_COLUMNS.length + PLAYER_COLUMNS.length * PLAYER_COUNT;

// 92 printable ASCII characters that need no escaping in JSON.
const ALPHABET = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter((c) => c !== '"' && c !== '\\').join('');
const DIGIT = new Map([...ALPHABET].map((c, i) => [c, i]));
const BASE = ALPHABET.length;
const LONG = BASE - 1; // three digits follow
const RUN = BASE - 2; // two digits follow: number of zeros
const PAIR = BASE - 12; // PAIR..RUN-1 start a two-digit value

function packColumn(values) {
  let out = '';
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === 0) {
      let n = 1;
      while (n < BASE * BASE - 1 && values[i + n] === 0) n += 1;
      if (n > 3) {
        out += ALPHABET[RUN] + ALPHABET[Math.floor(n / BASE)] + ALPHABET[n % BASE];
        i += n - 1;
        continue;
      }
    }
    const u = v < 0 ? -2 * v - 1 : 2 * v;
    if (u < PAIR) out += ALPHABET[u];
    else if (u - PAIR < (RUN - PAIR) * BASE) out += ALPHABET[PAIR + Math.floor((u - PAIR) / BASE)] + ALPHABET[(u - PAIR) % BASE];
    else out += ALPHABET[LONG] + ALPHABET[Math.floor(u / BASE / BASE)] + ALPHABET[Math.floor(u / BASE) % BASE] + ALPHABET[u % BASE];
  }
  return out;
}

function unpackColumn(text, count) {
  const out = new Array(count).fill(0);
  let at = 0;
  const next = () => DIGIT.get(text[at++]);
  for (let i = 0; i < count; i++) {
    let u = next();
    if (u === RUN) {
      i += next() * BASE + next() - 1;
      continue;
    }
    if (u === LONG) u = (next() * BASE + next()) * BASE + next();
    else if (u >= PAIR) u = PAIR + (u - PAIR) * BASE + next();
    out[i] = u % 2 ? -(u + 1) / 2 : u / 2;
  }
  return out;
}

export function encodeTrack({ rows, ticks, step, intents }) {
  const columns = [];
  for (let c = 0; c < ROW_LENGTH; c++) {
    const col = new Array(rows.length);
    let prev = 0;
    for (let i = 0; i < rows.length; i++) {
      col[i] = rows[i][c] - prev;
      prev = rows[i][c];
    }
    columns.push(packColumn(col));
  }
  return { encoding: TRACK_ENCODING, step, count: rows.length, lastTick: ticks[ticks.length - 1] ?? 0, intents, columns };
}

export function decodeFootballReplay(replay) {
  if (!replay?.track || Array.isArray(replay.frames)) return replay;
  const { track } = replay;
  if (track.encoding !== TRACK_ENCODING) throw new Error(`Unsupported football track encoding: ${track.encoding}`);
  const tickRate = replay.meta?.tickRate || 60;
  const goals = (replay.events || []).filter((e) => e.type === 'goal');
  const ids = (replay.participants || []).flatMap((p) => [0, 1, 2].map((slot) => `${p.id}#${slot}`));
  const columns = track.columns.map((text) => unpackColumn(text, track.count));
  const acc = new Array(ROW_LENGTH).fill(0);
  const frames = new Array(track.count);
  let goalIdx = 0;
  let score = [0, 0];

  for (let i = 0; i < track.count; i++) {
    for (let c = 0; c < ROW_LENGTH; c++) acc[c] += columns[c][i];
    const tick = i === track.count - 1 ? track.lastTick : 1 + i * track.step;
    while (goalIdx < goals.length && goals[goalIdx].tick <= tick) {
      score = goals[goalIdx].score;
      goalIdx += 1;
    }
    const owner = acc[5];
    const players = new Array(PLAYER_COUNT);
    for (let p = 0; p < PLAYER_COUNT; p++) {
      const o = HEAD_COLUMNS.length + p * PLAYER_COLUMNS.length;
      players[p] = {
        id: ids[p],
        team: p < 3 ? 0 : 1,
        slot: p % 3,
        x: acc[o] / 10,
        y: acc[o + 1] / 10,
        a: acc[o + 2] / 100,
        stamina: acc[o + 3] / 100,
        flags: acc[o + 4],
        intent: track.intents[acc[o + 5]] || '',
        hasBall: owner === p,
      };
    }
    frames[i] = {
      tick,
      t: acc[0] / tickRate,
      phase: acc[1],
      score,
      ball: { x: acc[2] / 10, y: acc[3] / 10, z: acc[4] / 10, owner: owner >= 0 ? ids[owner] : null },
      players,
    };
  }
  return { ...replay, frames };
}

/** Straight-line path with cage reflections, for the "where is this ball heading" overlay. */
export function predictBallPath(ball, arena, maxBounces = 2, horizon = 620) {
  const speed = Math.hypot(ball.vx, ball.vy);
  const points = [{ x: ball.x, y: ball.y }];
  if (speed < 60) return points;
  const { width: W, height: H, bevel: B, goalHalf } = arena;
  const r = 7.5;
  let { x, y } = ball;
  let dx = ball.vx / speed;
  let dy = ball.vy / speed;
  let bounces = 0;
  for (let travelled = 0; travelled < horizon; travelled += 6) {
    x += dx * 6;
    y += dy * 6;
    const inMouth = Math.abs(y - H / 2) < goalHalf;
    if (inMouth && (x < 0 || x > W)) break;
    let n = null;
    if (y < r) n = [0, 1];
    else if (y > H - r) n = [0, -1];
    else if (!inMouth && x < r) n = [1, 0];
    else if (!inMouth && x > W - r) n = [-1, 0];
    else {
      const k = Math.SQRT1_2;
      if (x + y - B < r * Math.SQRT2) n = [k, k];
      else if (W - x + y - B < r * Math.SQRT2) n = [-k, k];
      else if (x + H - y - B < r * Math.SQRT2) n = [k, -k];
      else if (W - x + H - y - B < r * Math.SQRT2) n = [-k, -k];
    }
    if (n) {
      const d = dx * n[0] + dy * n[1];
      if (d < 0) {
        points.push({ x, y });
        if (bounces >= maxBounces) return points;
        bounces += 1;
        dx -= 2 * d * n[0];
        dy -= 2 * d * n[1];
      }
    }
  }
  points.push({ x, y });
  return points;
}
