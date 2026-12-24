/**
 * Procedural footballer: a jointed figure and the poses that drive it.
 *
 * Model space: +z is the front, +y up, so the figure's right side is -x.
 * Signs (three.js right-handed rotations):  hip/shoulder x<0 swings the limb forward, knee x>0 flexes,
 * elbow x<0 flexes, torso x>0 leans forward, roll z>0 tips the body to its right.
 */
import * as THREE from './vendor/three.module.min.js';
import { FLAG, PHASE } from './football-replay.mjs';
import { mix } from './football-timeline.mjs';

const THIGH = 0.44;
const SHIN = 0.43;
const SOLE = 0.085;
export const FIGURE_SCALE = 1.28;

const SKIN = ['#8D5A3B', '#E3B48F', '#5C3A28', '#C98F65', '#F0C9A8', '#A56B45'];
const HAIR = ['#17130F', '#2B1D14', '#0D0D0F', '#5B3A1E', '#D8B25A', '#1C1512'];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);

function key(u, frames) {
  if (u <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    if (u <= frames[i][0]) {
      const [t0, v0] = frames[i - 1];
      const [t1, v1] = frames[i];
      return lerp(v0, v1, ease((u - t0) / (t1 - t0)));
    }
  }
  return frames[frames.length - 1][1];
}

function textTexture(text, color, outline) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d');
  g.font = '900 108px "DIN Condensed", "Avenir Next Condensed", "Arial Narrow", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.lineJoin = 'round';
  g.strokeStyle = outline;
  g.strokeText(text, 64, 70);
  g.fillStyle = color;
  g.fillText(text, 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const isLight = (hex) => {
  const c = new THREE.Color(hex);
  return c.r * 0.3 + c.g * 0.59 + c.b * 0.11 > 0.42;
};

/** Tapered limb hanging from its joint along -y. */
function limb(top, bottom, length) {
  const g = new THREE.CapsuleGeometry(1, length, 5, 12);
  const p = g.attributes.position;
  const half = length / 2 + 1;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const t = clamp((half - y) / (half * 2), 0, 1);
    const r = lerp(top, bottom, t);
    const cap = Math.max(0, Math.abs(y) - length / 2);
    p.setXYZ(i, p.getX(i) * r, (y > 0 ? length / 2 + cap * r : -length / 2 - cap * r) - length / 2, p.getZ(i) * r);
  }
  g.computeVertexNormals();
  return g;
}

let shared = null;
function geometry() {
  if (shared) return shared;
  const torso = new THREE.CapsuleGeometry(0.165, 0.3, 6, 18);
  const p = torso.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) + 0.31) / 0.62, 0, 1);
    p.setX(i, p.getX(i) * lerp(0.98, 1.36, Math.sin(t * Math.PI * 0.62)));
    p.setZ(i, p.getZ(i) * lerp(0.78, 0.86, t));
  }
  torso.computeVertexNormals();
  const shoe = new THREE.CapsuleGeometry(0.052, 0.15, 4, 10);
  shoe.rotateX(Math.PI / 2);
  shoe.scale(1, 0.85, 1);
  shoe.translate(0, -0.03, 0.055);
  const hair = new THREE.SphereGeometry(0.139, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
  hair.rotateX(-0.42);
  const shorts = new THREE.CapsuleGeometry(0.15, 0.07, 5, 16);
  shorts.scale(1.15, 1, 0.9);
  shared = {
    torso, shoe, hair, shorts,
    shortLeg: limb(0.107, 0.112, 0.2), thigh: limb(0.088, 0.062, THIGH), sock: limb(0.066, 0.045, SHIN - 0.06),
    sleeve: limb(0.075, 0.07, 0.12), upperArm: limb(0.052, 0.043, 0.27), foreArm: limb(0.043, 0.034, 0.24),
    hand: new THREE.SphereGeometry(0.045, 10, 8), head: new THREE.SphereGeometry(0.13, 20, 16), neck: new THREE.CylinderGeometry(0.05, 0.06, 0.12, 10),
    plate: new THREE.PlaneGeometry(0.3, 0.3), eye: new THREE.SphereGeometry(0.016, 8, 6), nose: new THREE.SphereGeometry(0.02, 8, 6),
  };
  shared.head.scale(0.92, 1.08, 1);
  return shared;
}

export class Footballer {
  constructor({ color, team, slot, index }) {
    const g = geometry();
    const std = (c, roughness = 0.72) => new THREE.MeshStandardMaterial({ color: c, roughness });
    const kit = std(color, 0.6);
    const shorts = std(team === 0 ? '#15181E' : '#F3F5F8', 0.7);
    const skin = std(SKIN[index % SKIN.length], 0.62);
    const hair = std(HAIR[(index * 5 + 1) % HAIR.length], 0.9);
    const shoe = std(team === 0 ? '#F8FAFC' : '#111318', 0.35);
    const mesh = (geo, mat, parent, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const joint = (parent, x, y, z) => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      parent.add(o);
      return o;
    };

    this.root = new THREE.Group();
    this.root.scale.setScalar(FIGURE_SCALE);
    this.body = joint(this.root, 0, 0.9, 0);
    mesh(g.shorts, shorts, this.body, 0, 0.0, 0);

    this.spine = joint(this.body, 0, 0.06, 0);
    mesh(g.torso, kit, this.spine, 0, 0.27, 0);
    const ink = isLight(color) ? '#12151B' : '#FFFFFF';
    const back = mesh(g.plate, new THREE.MeshStandardMaterial({ map: textTexture(String(slot + 1), ink, isLight(color) ? '#FFFFFF00' : '#00000055'), transparent: true, roughness: 0.6 }), this.spine, 0, 0.32, -0.152);
    back.rotation.y = Math.PI; // a plane faces +z; the number belongs on the back
    back.castShadow = false;
    this.neck = joint(this.spine, 0, 0.55, 0);
    mesh(g.neck, skin, this.neck, 0, 0.03, 0);
    mesh(g.head, skin, this.neck, 0, 0.19, 0.01);
    mesh(g.hair, hair, this.neck, 0, 0.2, 0);
    for (const sx of [-1, 1]) mesh(g.eye, std('#14161B', 0.3), this.neck, 0.045 * sx, 0.2, 0.128).castShadow = false;
    mesh(g.nose, skin, this.neck, 0, 0.17, 0.138).castShadow = false;

    const side = (sx) => {
      const hip = joint(this.body, 0.095 * sx, -0.03, 0);
      mesh(g.thigh, skin, hip);
      mesh(g.shortLeg, shorts, hip, 0, 0.02, 0);
      const knee = joint(hip, 0, -THIGH, 0);
      mesh(g.sock, kit, knee);
      const ankle = joint(knee, 0, -SHIN, 0);
      mesh(g.shoe, shoe, ankle);
      const shoulder = joint(this.spine, 0.225 * sx, 0.46, 0);
      mesh(g.sleeve, kit, shoulder);
      mesh(g.upperArm, skin, shoulder);
      const elbow = joint(shoulder, 0, -0.28, 0);
      mesh(g.foreArm, skin, elbow);
      mesh(g.hand, skin, elbow, 0, -0.27, 0);
      return { hip, knee, ankle, shoulder, elbow };
    };
    this.left = side(1);
    this.right = side(-1);
  }

  apply(pose) {
    const { left, right } = this;
    left.hip.rotation.set(pose.hipL, 0, pose.hipLz);
    right.hip.rotation.set(pose.hipR, 0, pose.hipRz);
    left.knee.rotation.x = pose.kneeL;
    right.knee.rotation.x = pose.kneeR;
    left.ankle.rotation.x = pose.ankL;
    right.ankle.rotation.x = pose.ankR;
    left.shoulder.rotation.set(pose.shL, 0, pose.shLz);
    right.shoulder.rotation.set(pose.shR, 0, -pose.shRz);
    left.elbow.rotation.x = pose.elL;
    right.elbow.rotation.x = pose.elR;
    this.spine.rotation.set(pose.lean, pose.twist, 0);
    this.neck.rotation.set(pose.headX, pose.headY, 0);
    this.body.rotation.set(pose.pitch, 0, pose.roll);
    // The pelvis rides on whichever foot reaches lowest, so feet neither sink nor hover.
    const reach = (hip, knee) => THIGH * Math.cos(hip) + SHIN * Math.cos(hip + knee);
    const standing = Math.max(reach(pose.hipL, pose.kneeL), reach(pose.hipR, pose.kneeR)) + SOLE + 0.03;
    this.body.position.y = lerp(standing, pose.floor, pose.floorW) + pose.lift;
  }
}

const NEUTRAL = {
  hipL: -0.12, hipR: -0.12, hipLz: 0.09, hipRz: -0.09, kneeL: 0.24, kneeR: 0.24, ankL: -0.12, ankR: -0.12,
  shL: 0.05, shR: 0.05, shLz: 0.22, shRz: 0.22, elL: -0.5, elR: -0.5,
  lean: 0.1, twist: 0, headX: -0.04, headY: 0, pitch: 0, roll: 0, floor: 0.9, floorW: 0, lift: 0,
};

function blend(pose, target, w) {
  if (w <= 0) return;
  for (const k in target) pose[k] = lerp(pose[k], target[k], w);
}

function gait(pose, phase, speed, tick, seed) {
  const walk = clamp(speed / 1.1, 0, 1);
  const run = clamp((speed - 2.2) / 2.4, 0, 1);
  const sprint = clamp((speed - 6.1) / 2.2, 0, 1);
  const swing = walk * (0.36 + run * 0.42 + sprint * 0.3);
  const lift = walk * (0.62 + run * 0.95 + sprint * 0.42);
  const leg = (p) => {
    const f = Math.sin(p);
    return {
      hip: -swing * (f * 1.05 + 0.16) - 0.12 * (1 - walk),
      knee: 0.12 + 0.12 * (1 - walk) + run * 0.12 + lift * Math.pow(Math.max(0, Math.cos(p + 0.45)), 1.4),
      ank: -0.05 - 0.28 * walk * Math.max(0, f) + 0.45 * walk * Math.max(0, -f),
    };
  };
  const l = leg(phase);
  const r = leg(phase + Math.PI);
  pose.hipL = l.hip; pose.kneeL = l.knee; pose.ankL = l.ank;
  pose.hipR = r.hip; pose.kneeR = r.knee; pose.ankR = r.ank;
  pose.hipLz = 0.09 * (1 - walk * 0.8); pose.hipRz = -pose.hipLz;
  const arm = walk * (0.38 + run * 0.4 + sprint * 0.36);
  pose.shL = arm * Math.sin(phase) + 0.05;
  pose.shR = -arm * Math.sin(phase) + 0.05;
  pose.elL = -0.32 - run * 1.05 - sprint * 0.12;
  pose.elR = pose.elL;
  pose.shLz = 0.2 - run * 0.05; pose.shRz = pose.shLz;
  pose.lean = 0.06 + run * 0.1 + sprint * 0.2;
  pose.headX = -pose.lean * 0.7;
  pose.twist = 0.16 * walk * (0.4 + run) * Math.sin(phase);
  // Two flight phases per cycle once running.
  pose.lift = run * 0.05 * (1 + sprint) * Math.max(0, Math.cos(2 * phase + 0.4));
  if (walk < 1) pose.lift -= (1 - walk) * 0.012 * (1 + Math.sin(tick / 21 + seed * 2));
}

/** Kicks: draw the leg back before contact at u = 0, strike, follow through. */
function kick(pose, u, e) {
  const shot = e.type === 'shot';
  const big = shot ? 1 : 0.55 + 0.35 * e.power;
  const curl = e.style === 'curve' ? 1 : 0;
  const lob = e.style === 'lob' ? 1 : 0;
  const w = key(u, [[shot ? -10 : -7, 0], [shot ? -6 : -4, 1], [shot ? 11 : 7, 1], [shot ? 20 : 14, 0]]);
  blend(pose, {
    hipR: key(u, [[-10, 0.2], [-4, 0.95 * big], [0, -0.35], [5, -1.35 * big - lob * 0.25], [16, -0.2]]),
    kneeR: key(u, [[-10, 0.6], [-4, 1.75 * big], [0, 0.28], [5, 0.12], [16, 0.4]]),
    ankR: key(u, [[-5, 0.1], [0, 0.42], [6, 0.3], [14, 0]]),
    hipRz: -0.12 - curl * key(u, [[-5, 0.38], [1, 0.12], [7, -0.42], [15, 0]]),
    hipL: -0.22, kneeL: 0.42, ankL: -0.16, hipLz: 0.05,
    shL: key(u, [[-5, 0.5], [2, -0.95], [10, -0.4]]), shLz: 0.75 * big, elL: -0.5,
    shR: key(u, [[-5, -0.6], [3, 0.75], [12, 0.2]]), shRz: 0.5 * big, elR: -0.55,
    lean: key(u, [[-6, -0.08], [0, 0.18 - lob * 0.34], [7, 0.26 * big - lob * 0.4], [16, 0.08]]),
    twist: key(u, [[-6, -0.4 * big], [1, 0.12], [7, 0.42 * big + curl * 0.2], [16, 0]]),
    roll: key(u, [[-6, 0], [0, -0.14 * big - curl * 0.12], [8, -0.06], [16, 0]]),
    lift: shot ? key(u, [[0, 0], [6, 0.09], [13, 0]]) : 0,
    headX: 0.16, floorW: 0,
  }, w);
}

/** Standing tackle: lunge onto a bent left leg and stab the right foot at the ball. */
function lunge(pose, u) {
  const w = key(u, [[-6, 0], [-2, 1], [6, 1], [14, 0]]);
  const out = key(u, [[-5, 0], [0, 1], [5, 0.9], [13, 0]]);
  blend(pose, {
    hipR: -1.12 * out, kneeR: 0.1, ankR: -0.35, hipRz: -0.1,
    hipL: 0.1 - 0.5 * out, kneeL: 0.4 + 1.0 * out, ankL: -0.3,
    lean: 0.42 * out, twist: 0.32 * out, shL: -0.75 * out, shLz: 0.85, elL: -0.35, shR: 0.7 * out, shRz: 0.95, elR: -0.4, headX: 0.12, floorW: 0,
  }, w);
}

/** Slide tackle: 34 ticks along the ground on the left hip, then a push back up. */
function slide(pose, u) {
  const w = key(u, [[0, 0], [5, 1], [38, 1], [60, 0]]);
  const up = clamp((u - 38) / 20, 0, 1);
  blend(pose, {
    hipR: lerp(-1.5, -1.25, up), kneeR: lerp(0.06, 1.5, up), ankR: -0.15, hipRz: -0.16,
    hipL: lerp(-1.32, -0.5, up), kneeL: lerp(1.95, 1.7, up), ankL: 0.4, hipLz: 0.42,
    lean: lerp(-0.72, 0.42, up), twist: 0.24, headX: 0.42, roll: lerp(-0.2, 0, up),
    shL: lerp(0.95, 0.5, up), shLz: 0.62, elL: -0.22, shR: lerp(-0.9, -0.3, up), shRz: 0.95, elR: -0.3,
    floor: lerp(0.19, 0.52, up), floorW: 1, lift: 0,
  }, w);
}

/** Full-stretch save towards `side` (+1 is the figure's right). */
function dive(pose, u, side) {
  const w = key(u, [[-5, 0], [0, 1], [13, 1], [30, 0]]);
  const tip = key(u, [[-5, 0], [3, 1], [15, 1], [28, 0.1]]);
  const near = side > 0;
  blend(pose, {
    roll: side * 1.22 * tip, lean: 0.02, twist: -side * 0.2, pitch: 0,
    shL: near ? -2.4 : -2.9, shR: near ? -2.9 : -2.4, shLz: 0.18, shRz: 0.18, elL: -0.14, elR: -0.14,
    hipL: near ? -0.75 : 0.12, kneeL: near ? 1.1 : 0.22, hipR: near ? 0.12 : -0.75, kneeR: near ? 0.22 : 1.1, headX: -0.25,
    // Hip height that keeps the feet at ground level for this tilt, plus the leap and the landing.
    floor: 0.9 * Math.cos(1.22 * tip) + 0.14 * Math.sin(1.22 * tip) + key(u, [[-1, 0], [3, 0.17], [12, -0.16], [17, -0.14], [22, 0]]), floorW: 1, lift: 0,
  }, w);
}

function felled(pose, u) {
  const w = key(u, [[0, 0], [7, 1], [22, 1], [40, 0]]);
  blend(pose, {
    pitch: 0.95, lean: 0.12, headX: -0.55, roll: 0.16,
    shL: -1.7, shR: -1.45, shLz: 0.5, shRz: 0.6, elL: -0.65, elR: -0.75,
    hipL: 0.1, kneeL: 1.1, hipR: -0.55, kneeR: 1.35, floor: key(u, [[0, 0.88], [9, 0.36], [24, 0.36], [40, 0.86]]), floorW: 1, lift: 0,
  }, w);
}

function celebrate(pose, tick, phase, isScorer, seed) {
  const hop = Math.abs(Math.sin(tick / 9 + seed));
  blend(pose, isScorer
    ? { shL: -0.2, shR: -0.2, shLz: 1.62, shRz: 1.62, elL: -0.12, elR: -0.12, lean: 0.12, roll: 0.14 * Math.sin(phase * 0.5), headX: -0.3 }
    : { shL: -2.75, shR: -2.75, shLz: 0.35, shRz: 0.35, elL: -0.3 - 0.3 * hop, elR: -0.3 - 0.3 * hop, headX: -0.25, lift: 0.17 * hop }, 1);
}

const dejected = { lean: 0.26, headX: 0.5, shL: -0.05, shR: -0.05, shLz: 0.1, shRz: 0.1, elL: -0.12, elR: -0.12 };

/** The full pose of player `idx` at sample `s`. */
export function poseFor(tl, s, idx, scratch) {
  const pose = Object.assign(scratch, NEUTRAL);
  const track = tl.players[idx];
  const p = s.players[idx];
  const speed = mix(track.speed, s);
  const phase = mix(track.phase, s);
  const dribbling = Boolean(p.hasBall) && speed > 0.35;
  gait(pose, phase, dribbling ? speed * 0.72 : speed, s.tick, idx);
  if (dribbling) {
    const touch = (tl.touches || []).find((t) => t.player === idx && Math.abs(s.tick - t.tick) <= 3);
    if (touch) {
      if (touch.foot === 'L') {
        pose.hipL *= 0.28;
        pose.kneeL = Math.max(pose.kneeL, 0.42);
        pose.ankL = -0.08;
      } else {
        pose.hipR *= 0.28;
        pose.kneeR = Math.max(pose.kneeR, 0.42);
        pose.ankR = -0.08;
      }
    }
  }

  // Lean into acceleration and corners.
  pose.lean += clamp(mix(track.accel, s) * 0.016, -0.22, 0.2);
  pose.roll += clamp(mix(track.turn, s) * speed * 0.011, -0.3, 0.3);

  const toBall = Math.atan2(s.ball.y - p.y, s.ball.x - p.x) - p.a;
  // Engine angles grow clockwise seen from above, model yaw grows anticlockwise.
  pose.headY = clamp(-Math.atan2(Math.sin(toBall), Math.cos(toBall)), -1.05, 1.05) * 0.8;

  const flags = p.flags;
  if (flags & FLAG.STUMBLE) blend(pose, { lean: 0.48, shL: -0.9 + 0.5 * Math.sin(s.tick / 4), shR: -0.5 - 0.5 * Math.sin(s.tick / 4), shLz: 1.0, shRz: 1.0, elL: -0.5, elR: -0.5 }, 0.85);

  const goal = s.phase === PHASE.GOAL ? tl.goals.findLast((g) => g.tick <= s.tick) : null;
  const winner = s.phase === PHASE.FULL_TIME ? tl.replay.summary.winnerId : null;
  const happyTeam = goal ? goal.team : winner ? tl.replay.participants.findIndex((q) => q.id === winner) : -1;
  if (happyTeam >= 0 && !(flags & (FLAG.SLIDE | FLAG.DOWN))) {
    const since = goal ? s.tick - goal.tick : 60;
    if (p.team === happyTeam) {
      if (since > 14) celebrate(pose, s.tick, phase, goal ? goal.playerId === p.id : p.slot === 1, idx);
    } else if (since > 10) blend(pose, dejected, 1);
  }

  for (const a of track.actions) {
    if (s.tick < a.start || s.tick > a.end) continue;
    const u = s.tick - a.tick;
    if (a.type === 'pass' || a.type === 'shot') kick(pose, u, a.event);
    else if (a.type === 'steal' || a.type === 'tackle_missed') lunge(pose, u);
    else if (a.type === 'slide') slide(pose, u);
    else if (a.type === 'save') dive(pose, u, a.event.side);
    else if (a.type === 'felled') felled(pose, u);
    else if (a.type === 'slide_evaded') pose.lift += 0.34 * Math.max(0, Math.sin(((u + 6) / 20) * Math.PI));
    else if (a.type === 'block') blend(pose, { hipR: -0.8, kneeR: 1.1, shLz: 0.7, shRz: 0.7, lean: 0.24 }, Math.sin(clamp((u + 3) / 17, 0, 1) * Math.PI));
  }
  return pose;
}
