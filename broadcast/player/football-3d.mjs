/**
 * 3D broadcast stage for street football: night court, cage, crowd, six jointed players, ball flights.
 *
 * World frame: x = (px - 480) / 24, z = (py - 280) / 24, y up, metres. The broadcast camera stands on
 * the +z touchline looking towards -z, so the left goal is on the left of the picture.
 */
import * as THREE from './vendor/three.module.min.js';
import { FLAG, PHASE } from './football-replay.mjs';
import { PX_PER_M, mix, sampleFootball } from './football-timeline.mjs';
import { Footballer, poseFor } from './football-rig.mjs';

const HALF_L = 20;
const HALF_W = 280 / PX_PER_M;
const BEVEL = 2;
const BALL_R = 0.23;
const FENCE_H = 4.2;

const wx = (px) => (px - 480) / PX_PER_M;
const wz = (py) => (py - 280) / PX_PER_M;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const yawOf = (a) => Math.PI / 2 - a; // engine facing (cos a, sin a) on (x, z) -> yaw of a +z-fronted model

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return ((s ^ (s >>> 13)) >>> 0) / 4294967296;
  };
}

function canvasTexture(w, h, draw, { repeat = null, srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...repeat);
  }
  return t;
}

function courtTexture(home, away, goalHalf) {
  const K = 48; // px per metre
  return canvasTexture(HALF_L * 2 * K, Math.round(HALF_W * 2 * K), (g, W, H) => {
    g.fillStyle = '#3A404B';
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(226,232,240,0.07)';
    g.fillRect(0, 0, W * 0.2, H);
    g.fillRect(W * 0.8, 0, W * 0.2, H);
    const area = (goalHalf / PX_PER_M + 1.7) * K;
    [[0, home], [W, away]].forEach(([x, color]) => {
      g.beginPath();
      g.arc(x, H / 2, area, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
    });
    // Worn asphalt.
    const r = rng(7);
    for (let i = 0; i < 26000; i++) {
      g.fillStyle = r() < 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.075)';
      const s = 1 + r() * 2.4;
      g.fillRect(r() * W, r() * H, s, s);
    }
    for (let i = 0; i < 26; i++) {
      const x = r() * W;
      const y = r() * H;
      const rad = 60 + r() * 210;
      const grad = g.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(12,14,18,${0.06 + r() * 0.1})`);
      grad.addColorStop(1, 'rgba(12,14,18,0)');
      g.fillStyle = grad;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    g.strokeStyle = 'rgba(248,250,252,0.9)';
    g.lineWidth = 5;
    const m = 14;
    const b = BEVEL * K;
    g.beginPath();
    g.moveTo(b + m, m); g.lineTo(W - b - m, m); g.lineTo(W - m, b + m); g.lineTo(W - m, H - b - m);
    g.lineTo(W - b - m, H - m); g.lineTo(b + m, H - m); g.lineTo(m, H - b - m); g.lineTo(m, b + m);
    g.closePath();
    g.stroke();
    g.beginPath(); g.moveTo(W / 2, m); g.lineTo(W / 2, H - m); g.stroke();
    g.beginPath(); g.arc(W / 2, H / 2, 3 * K, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(248,250,252,0.9)';
    g.beginPath(); g.arc(W / 2, H / 2, 9, 0, Math.PI * 2); g.fill();
    for (const side of [0, 1]) {
      g.beginPath();
      g.arc(side ? W - m : m, H / 2, area, side ? Math.PI / 2 : -Math.PI / 2, side ? Math.PI * 1.5 : Math.PI / 2);
      g.stroke();
    }
  });
}

function boardTexture(home, away) {
  const items = [
    { text: 'BOT STUDIO ARENA', fg: '#F8FAFC', bg: '#0E1116' },
    { text: home.displayName.toUpperCase(), fg: '#0E1116', bg: home.colorHex },
    { text: '3V3 STREET FOOTBALL', fg: '#F8FAFC', bg: '#1B2029' },
    { text: away.displayName.toUpperCase(), fg: '#F8FAFC', bg: away.colorHex },
  ];
  return canvasTexture(4096, 128, (g, W, H) => {
    const w = W / items.length;
    items.forEach((it, i) => {
      g.fillStyle = it.bg;
      g.fillRect(i * w, 0, w, H);
      g.fillStyle = it.fg;
      g.font = '900 84px "DIN Condensed", "Avenir Next Condensed", "Arial Narrow", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(it.text, i * w + w / 2, H / 2 + 6, w - 60);
    });
  }, { repeat: [1, 1] });
}

const chainLink = () => canvasTexture(64, 64, (g) => {
  g.strokeStyle = 'rgba(205,213,225,0.85)';
  g.lineWidth = 3.4;
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(64, 64); g.moveTo(64, 0); g.lineTo(0, 64);
  g.stroke();
});

const netGrid = () => canvasTexture(64, 64, (g) => {
  g.strokeStyle = 'rgba(248,250,252,0.95)';
  g.lineWidth = 5;
  g.strokeRect(0, 0, 64, 64);
});

const glow = (inner) => canvasTexture(128, 128, (g) => {
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.35, inner.replace(/[\d.]+\)$/, '0.28)'));
  grad.addColorStop(1, inner.replace(/[\d.]+\)$/, '0)'));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
});

const ballTexture = () => canvasTexture(512, 256, (g, W, H) => {
  g.fillStyle = '#FDFDFD';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#14171D';
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const x = ((col + (row % 2) * 0.5) * W) / 6 + 20;
      const y = ((row + 0.5) * H) / 4;
      g.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
        g.lineTo(x + Math.cos(a) * 19, y + Math.sin(a) * 19);
      }
      g.fill();
    }
  }
});

/** Camera-facing strip through a list of world points. */
class Ribbon {
  constructor(max, material) {
    this.max = max;
    this.position = new Float32Array(max * 6);
    this.alpha = new Float32Array(max * 2);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    this.geometry.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    const index = [];
    for (let i = 0; i < max - 1; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    this.geometry.setIndex(index);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
  }

  set(points, camera, widthAt, alphaAt, flat = false) {
    const n = Math.min(points.length, this.max);
    this.mesh.visible = n > 1;
    if (n < 2) return;
    const dir = new THREE.Vector3();
    const side = new THREE.Vector3();
    const view = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      dir.subVectors(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)]);
      if (flat) side.set(-dir.z, 0, dir.x);
      else side.crossVectors(dir, view.subVectors(camera.position, points[i]));
      if (side.lengthSq() < 1e-9) side.set(0, 1, 0);
      const t = i / (n - 1);
      side.normalize().multiplyScalar(widthAt(t) / 2);
      points[i].clone().add(side).toArray(this.position, i * 6);
      points[i].clone().sub(side).toArray(this.position, i * 6 + 3);
      this.alpha[i * 2] = this.alpha[i * 2 + 1] = alphaAt(t);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.alpha.needsUpdate = true;
    this.geometry.setDrawRange(0, (n - 1) * 6);
  }
}

const ribbonMaterial = (color, blending = THREE.AdditiveBlending) => new THREE.ShaderMaterial({
  transparent: true, blending, depthWrite: false, side: THREE.DoubleSide,
  uniforms: { color: { value: new THREE.Color(color) } },
  vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 color; varying float vA; void main(){ gl_FragColor = vec4(color, vA);\n#include <colorspace_fragment>\n}',
});

export class FootballStage {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.3, 220);
    this.timeline = null;
    this.scratch = {};
  }

  get canvas() { return this.renderer.domElement; }

  _setMatch(tl) {
    if (this.timeline === tl) return;
    this.timeline = tl;
    this.scene?.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
      if (o.isMesh || o.isSprite) for (const m of [].concat(o.material)) { m.map?.dispose(); m.dispose(); }
    });
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0A0E17');
    this.scene.fog = new THREE.Fog('#0A0E17', 48, 120);
    const [home, away] = tl.replay.participants;
    this._light();
    this._court(home, away, tl.replay.meta.arena);
    this._surroundings(home, away);
    this._actors(home, away);
  }

  _light() {
    this.scene.add(new THREE.HemisphereLight('#C6D6F2', '#2A2D36', 1.15));
    const sun = new THREE.DirectionalLight('#FFF6E8', 2.7);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 15, bottom: -15, near: 4, far: 60 });
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun, sun.target);
    this.sun = sun;
    const rim = new THREE.DirectionalLight('#8FB4FF', 1.1);
    rim.position.set(-14, 10, -22);
    this.scene.add(rim);
  }

  _court(home, away, arena) {
    const outline = new THREE.Shape([
      [-HALF_L + BEVEL, -HALF_W], [HALF_L - BEVEL, -HALF_W], [HALF_L, -HALF_W + BEVEL], [HALF_L, HALF_W - BEVEL],
      [HALF_L - BEVEL, HALF_W], [-HALF_L + BEVEL, HALF_W], [-HALF_L, HALF_W - BEVEL], [-HALF_L, -HALF_W + BEVEL],
    ].map(([x, y]) => new THREE.Vector2(x, y)));
    const geo = new THREE.ShapeGeometry(outline);
    const uv = geo.attributes.uv;
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + HALF_L) / (HALF_L * 2), (pos.getY(i) + HALF_W) / (HALF_W * 2));
    geo.rotateX(-Math.PI / 2); // shape y becomes -z; texture top (v = 1) is the far touchline
    const court = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: courtTexture(home.colorHex, away.colorHex, arena.goalHalf), roughness: 0.82 }));
    court.receiveShadow = true;
    this.scene.add(court);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(220, 160), new THREE.MeshStandardMaterial({ color: '#1A1E27', roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.03;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Walls, listed clockwise from the far left corner. The near side stays low so it never hides play.
    const gh = arena.goalHalf / PX_PER_M;
    const walls = [
      { a: [-HALF_L + BEVEL, -HALF_W], b: [HALF_L - BEVEL, -HALF_W], fence: true, board: true },
      { a: [HALF_L - BEVEL, -HALF_W], b: [HALF_L, -HALF_W + BEVEL], fence: true },
      { a: [HALF_L, -HALF_W + BEVEL], b: [HALF_L, -gh], fence: true },
      { a: [HALF_L, gh], b: [HALF_L, HALF_W - BEVEL], fence: true },
      { a: [-HALF_L, HALF_W - BEVEL], b: [-HALF_L, gh], fence: true },
      { a: [-HALF_L, -gh], b: [-HALF_L, -HALF_W + BEVEL], fence: true },
      { a: [-HALF_L, -HALF_W + BEVEL], b: [-HALF_L + BEVEL, -HALF_W], fence: true },
      { a: [HALF_L, HALF_W - BEVEL], b: [HALF_L - BEVEL, HALF_W], low: true },
      { a: [HALF_L - BEVEL, HALF_W], b: [-HALF_L + BEVEL, HALF_W], low: true },
      { a: [-HALF_L + BEVEL, HALF_W], b: [-HALF_L, HALF_W - BEVEL], low: true },
    ];
    const plank = new THREE.MeshStandardMaterial({ color: '#252B36', roughness: 0.55 });
    const steel = new THREE.MeshStandardMaterial({ color: '#8C96A8', roughness: 0.35, metalness: 0.7 });
    const led = new THREE.MeshBasicMaterial({ map: boardTexture(home, away) });
    for (const w of walls) {
      const dx = w.b[0] - w.a[0];
      const dz = w.b[1] - w.a[1];
      const len = Math.hypot(dx, dz);
      const g = new THREE.Group();
      g.position.set((w.a[0] + w.b[0]) / 2, 0, (w.a[1] + w.b[1]) / 2);
      g.rotation.y = Math.atan2(-dz, dx); // local +x runs a -> b, local +z faces into the court
      const h = w.low ? 0.45 : 1.05;
      const base = new THREE.Mesh(new THREE.BoxGeometry(len, h, 0.12), plank);
      base.position.set(0, h / 2, -0.08);
      base.receiveShadow = true;
      g.add(base);
      if (w.board) {
        const board = new THREE.Mesh(new THREE.PlaneGeometry(len - 0.3, 0.82), led);
        board.position.set(0, 0.54, 0.0);
        g.add(board);
      }
      const cap = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.16), steel);
      cap.position.set(0, h, -0.08);
      g.add(cap);
      if (w.fence) {
        const link = chainLink();
        link.wrapS = link.wrapT = THREE.RepeatWrapping;
        link.repeat.set(len / 0.34, (FENCE_H - h) / 0.34);
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(len, FENCE_H - h), new THREE.MeshBasicMaterial({ map: link, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }));
        mesh.position.set(0, h + (FENCE_H - h) / 2, -0.08);
        g.add(mesh);
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, len, 8), steel);
        rail.rotation.z = Math.PI / 2;
        rail.position.set(0, FENCE_H, -0.08);
        g.add(rail);
        const posts = Math.max(1, Math.round(len / 4));
        for (let i = 0; i <= posts; i++) {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, FENCE_H, 8), steel);
          post.position.set(-len / 2 + (len * i) / posts, FENCE_H / 2, -0.08);
          g.add(post);
        }
      }
      this.scene.add(g);
    }

    // Goals.
    const bar = arena.goalHeight / PX_PER_M;
    const depth = 1.35;
    const white = new THREE.MeshStandardMaterial({ color: '#F8FAFC', roughness: 0.3, emissive: '#4B5563', emissiveIntensity: 0.35 });
    const net = (w, h) => {
      const t = netGrid();
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(w / 0.2, h / 0.2);
      return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
    };
    for (const s of [-1, 1]) {
      const g = new THREE.Group();
      g.position.x = s * HALF_L;
      const tube = (len, x, y, z, axis) => {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, len, 12), white);
        if (axis === 'z') m.rotation.x = Math.PI / 2;
        m.position.set(x, y, z);
        m.castShadow = true;
        g.add(m);
      };
      tube(bar, 0, bar / 2, -gh, 'y');
      tube(bar, 0, bar / 2, gh, 'y');
      tube(gh * 2 + 0.15, 0, bar, 0, 'z');
      const back = net(gh * 2, bar);
      back.rotation.y = Math.PI / 2;
      back.position.set(s * depth, bar / 2, 0);
      const top = net(depth, gh * 2);
      top.rotation.x = -Math.PI / 2;
      top.position.set((s * depth) / 2, bar, 0);
      g.add(back, top);
      for (const z of [-gh, gh]) {
        const flank = net(depth, bar);
        flank.position.set((s * depth) / 2, bar / 2, z);
        g.add(flank);
      }
      const pad = new THREE.Mesh(new THREE.PlaneGeometry(depth, gh * 2), new THREE.MeshStandardMaterial({ color: '#2B313C', roughness: 0.9 }));
      pad.rotation.x = -Math.PI / 2;
      pad.position.set((s * depth) / 2, 0.005, 0);
      pad.receiveShadow = true;
      g.add(pad);
      this.scene.add(g);
    }
  }

  _surroundings(home, away) {
    const r = rng(2026);
    // Terrace on the far side and behind both goals.
    const seats = [];
    for (let row = 0; row < 6; row++) {
      for (let i = 0; i < 58; i++) seats.push([-24.5 + i * 0.86 + (r() - 0.5) * 0.3, 0.5 + row * 0.62, -HALF_W - 2.6 - row * 1.0, 0]);
      for (let i = 0; i < 17; i++) for (const s of [-1, 1]) seats.push([s * (HALF_L + 4 + row * 1.0), 0.5 + row * 0.62, -8.5 + i * 0.98 + (r() - 0.5) * 0.3, s]);
    }
    const step = new THREE.MeshStandardMaterial({ color: '#232936', roughness: 0.9 });
    for (let row = 0; row < 6; row++) {
      const h = 0.5 + row * 0.62;
      const far = new THREE.Mesh(new THREE.BoxGeometry(52, h, 1.0), step);
      far.position.set(0, h / 2, -HALF_W - 2.6 - row);
      this.scene.add(far);
      for (const s of [-1, 1]) {
        const end = new THREE.Mesh(new THREE.BoxGeometry(1.0, h, 19), step);
        end.position.set(s * (HALF_L + 4 + row), h / 2, -0.6);
        this.scene.add(end);
      }
    }
    const people = seats.filter(() => r() < 0.8);
    const clothes = ['#3B4252', '#5B6478', '#8792A6', '#22262F', '#B9C1CE', '#4A5A7A', home.colorHex, away.colorHex, home.colorHex, away.colorHex];
    this.crowd = people.map(([x, y, z, s]) => ({ x, y, z, s, h: 0.9 + r() * 0.22, beat: r() * 6.28, fan: 0 }));
    this.crowdBody = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.21, 0.5, 3, 8), new THREE.MeshLambertMaterial(), people.length);
    this.crowdHead = new THREE.InstancedMesh(new THREE.SphereGeometry(0.15, 8, 6), new THREE.MeshLambertMaterial(), people.length);
    const c = new THREE.Color();
    const skins = ['#8D5A3B', '#E3B48F', '#5C3A28', '#C98F65', '#F0C9A8'];
    this.crowd.forEach((p, i) => {
      const k = Math.floor(r() * clothes.length);
      p.fan = k < 6 ? -1 : k % 2;
      this.crowdBody.setColorAt(i, c.set(clothes[k]).multiplyScalar(0.62));
      this.crowdHead.setColorAt(i, c.set(skins[Math.floor(r() * skins.length)]).multiplyScalar(0.62));
    });
    this.crowdBody.frustumCulled = false;
    this.crowdHead.frustumCulled = false;
    this.scene.add(this.crowdBody, this.crowdHead);

    // City blocks with lit windows.
    const windows = canvasTexture(128, 256, (g, W, H) => {
      g.fillStyle = '#0D1119';
      g.fillRect(0, 0, W, H);
      const q = rng(11);
      for (let y = 8; y < H - 8; y += 16) {
        for (let x = 8; x < W - 8; x += 16) {
          const lit = q();
          g.fillStyle = lit > 0.72 ? `rgba(255,214,150,${0.35 + q() * 0.6})` : lit > 0.62 ? 'rgba(170,205,255,0.5)' : 'rgba(40,48,64,0.8)';
          g.fillRect(x, y, 8, 9);
        }
      }
    });
    for (let i = 0; i < 26; i++) {
      const w = 6 + r() * 7;
      const h = 9 + r() * 22;
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 6), new THREE.MeshBasicMaterial({ map: windows, color: new THREE.Color().setScalar(0.5 + r() * 0.35) }));
      b.position.set(-84 + i * 6.8, h / 2 - 1, -38 - r() * 22);
      this.scene.add(b);
    }

    // Floodlights.
    const mast = new THREE.MeshStandardMaterial({ color: '#5B6474', roughness: 0.5, metalness: 0.6 });
    const flare = glow('rgba(214,230,255,0.95)');
    for (const x of [-17, 17]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 13, 10), mast);
      pole.position.set(x, 6.5, -HALF_W - 9.6);
      this.scene.add(pole);
      for (let i = 0; i < 6; i++) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.5, 0.2), new THREE.MeshBasicMaterial({ color: '#F4F8FF' }));
        lamp.position.set(x - 0.85 + (i % 3) * 0.85, 12.6 + Math.floor(i / 3) * 0.66, -HALF_W - 9.3);
        this.scene.add(lamp);
      }
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: flare, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }));
      halo.scale.setScalar(12);
      halo.position.set(x, 12.9, -HALF_W - 9);
      this.scene.add(halo);
    }
  }

  _actors(home, away) {
    const teams = [home, away];
    this.figures = this.timeline.players.map((p, i) => {
      const f = new Footballer({ color: teams[p.team].colorHex, team: p.team, slot: p.slot, index: i });
      this.scene.add(f.root);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.76, 40), new THREE.MeshBasicMaterial({ color: teams[p.team].colorHex, transparent: true, opacity: 0.55, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.022;
      this.scene.add(ring);
      const wake = new Ribbon(20, ribbonMaterial(teams[p.team].colorHex));
      this.scene.add(wake.mesh);
      return { f, ring, wake };
    });

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 28, 20), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.35, emissive: '#FFFFFF', emissiveIntensity: 0.1 }));
    this.ball.castShadow = true;
    this.ball.rotation.order = 'XZY';
    this.scene.add(this.ball);
    // A soft spot straight under the ball: its distance to the ball reads as height.
    this.spot = new THREE.Mesh(new THREE.CircleGeometry(0.34, 28), new THREE.MeshBasicMaterial({ color: '#05070B', transparent: true, opacity: 0.5, depthWrite: false }));
    this.spot.rotation.x = -Math.PI / 2;
    this.spot.position.y = 0.028;
    this.scene.add(this.spot);

    this.flight = teams.map((t) => new Ribbon(110, ribbonMaterial(t.colorHex)));
    this.core = new Ribbon(110, ribbonMaterial('#FFFFFF'));
    this.shade = new Ribbon(110, ribbonMaterial('#05070B', THREE.NormalBlending));
    for (const r of [this.shade, ...this.flight, this.core]) this.scene.add(r.mesh);

    const puff = glow('rgba(226,232,240,0.9)');
    this.dust = Array.from({ length: 44 }, () => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, transparent: true, depthWrite: false }));
      s.visible = false;
      this.scene.add(s);
      return s;
    });
    this.shock = Array.from({ length: 3 }, () => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 48), new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2;
      m.position.y = 0.04;
      m.visible = false;
      this.scene.add(m);
      return m;
    });
  }

  _placeCamera(s, view, aspect) {
    const { camera } = this.timeline;
    const cam = this.camera;
    const portrait = aspect < 1;
    let look;
    let fov;
    if (view.mode === 'goal') {
      // Low and tight from the touchline, just upfield of the goal that was scored in.
      const dir = view.team === 0 ? 1 : -1;
      const bx = wx(s.ball.x);
      const bz = wz(s.ball.y);
      const t = view.progress;
      cam.position.set(dir * lerp(6.4, 8.6, t), lerp(2.3, 1.75, t), lerp(10.4, 9.2, t));
      look = new THREE.Vector3(lerp(bx, dir * 17.5, 0.42), 1.0, lerp(bz, 0, 0.45) - 0.6);
      fov = portrait ? 64 : 40;
    } else if (view.mode === 'close') {
      const x = wx(mix(camera.nearX, s));
      const z = wz(mix(camera.nearY, s));
      cam.position.set(clamp(x * 0.9, -15, 15), 3.5, z + 11.2);
      look = new THREE.Vector3(x, 0.95, z - 0.8);
      fov = portrait ? 58 : 34;
    } else {
      const x = clamp(wx(mix(camera.wideX, s)), -11.5, 11.5);
      const z = wz(mix(camera.wideY, s));
      const open = clamp((mix(camera.spread, s) / PX_PER_M - 5) / 9, 0, 1);
      cam.position.set(x * 0.86, 9.6 + open * 0.8, 22.5 + z * 0.12);
      look = new THREE.Vector3(x, 0.5, z * 0.5 - 0.5);
      fov = (portrait ? 44 : 25) + open * 5;
    }
    cam.fov = fov;
    cam.aspect = aspect;
    cam.lookAt(look);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.sun.position.set(look.x + 7, 24, 11);
    this.sun.target.position.set(look.x, 0, 0);
    this.sun.target.updateMatrixWorld();
  }

  _placeCrowd(s) {
    const m = new THREE.Matrix4();
    const goal = s.phase === PHASE.GOAL ? this.timeline.goals.findLast((g) => g.tick <= s.tick) : null;
    const wild = goal ? clamp((s.tick - goal.tick) / 14, 0, 1) : 0;
    this.crowd.forEach((p, i) => {
      const joy = wild * (p.fan === goal?.team ? 1 : p.fan < 0 ? 0.45 : 0.04);
      const hop = 0.035 * Math.sin(s.tick / 26 + p.beat) + joy * 0.42 * Math.abs(Math.sin(s.tick / 8 + p.beat));
      m.makeScale(1, p.h, 1).setPosition(p.x, p.y + 0.45 + hop, p.z);
      this.crowdBody.setMatrixAt(i, m);
      m.makeScale(1, 1, 1).setPosition(p.x, p.y + 0.45 + p.h * 0.62 + hop, p.z);
      this.crowdHead.setMatrixAt(i, m);
    });
    this.crowdBody.instanceMatrix.needsUpdate = true;
    this.crowdHead.instanceMatrix.needsUpdate = true;
  }

  _placeFlight(s) {
    const tl = this.timeline;
    const now = s.tick;
    const fl = tl.flights.findLast((f) => f.startTick <= now);
    for (const r of [...this.flight, this.core, this.shade]) r.mesh.visible = false;
    if (!fl || now > fl.endTick + 26) return;
    const fade = 1 - clamp((now - fl.endTick) / 26, 0, 1);
    const pts = [];
    for (let i = fl.from; i <= fl.to && tl.frames[i].tick <= now; i++) {
      const b = tl.frames[i].ball;
      pts.push(new THREE.Vector3(wx(b.x), b.z / PX_PER_M + BALL_R, wz(b.y)));
    }
    if (now <= fl.endTick) pts.push(this.ball.position.clone());
    const shot = fl.kind === 'shot';
    const bent = fl.style !== 'ground';
    const strength = shot ? 0.85 : bent ? 0.72 : 0.42;
    this.flight[fl.team].set(pts, this.camera, (t) => (shot ? 0.1 + 0.4 * t : 0.09 + 0.15 * t), (t) => strength * fade * (0.25 + 0.75 * t));
    this.core.set(pts, this.camera, (t) => (shot ? 0.13 * t : 0.05), (t) => fade * (shot ? 0.9 : 0.75) * t * t);
    // The flight's ground track: the gap between it and the ribbon shows how high the ball went.
    if (fl.style === 'lob') this.shade.set(pts.map((p) => new THREE.Vector3(p.x, 0.032, p.z)), this.camera, () => 0.12, (t) => 0.5 * fade * t, true);
  }

  _placeEffects(s) {
    const tl = this.timeline;
    for (const d of this.dust) d.visible = false;
    for (const r of this.shock) r.visible = false;
    let d = 0;
    let r = 0;
    for (const e of tl.replay.events) {
      const age = s.tick - e.tick;
      if (age < 0) break;
      if (age > 70) continue;
      if (e.type === 'slide') {
        const idx = tl.byId.get(e.playerId);
        for (let k = 0; k < 11 && d < this.dust.length; k++) {
          const life = age - k * 2.6;
          if (life < 0 || life > 30) continue;
          const f = tl.frames[clamp(Math.round((e.tick + k * 2.6 - 1) / tl.step), 0, tl.count - 1)].players[idx.team * 3 + idx.slot];
          const puff = this.dust[d++];
          const t = life / 30;
          puff.visible = true;
          puff.position.set(wx(f.x) + Math.sin(k * 7.1) * 0.3, 0.14 + t * 0.5, wz(f.y) + Math.cos(k * 5.3) * 0.3);
          puff.scale.setScalar(0.5 + t * 1.5);
          puff.material.opacity = 0.42 * (1 - t);
        }
      }
      if (['steal', 'slide_tackle', 'save', 'post', 'shot'].includes(e.type) && age < 20 && r < this.shock.length) {
        const ring = this.shock[r++];
        const t = age / 20;
        ring.visible = true;
        ring.position.x = wx(e.x);
        ring.position.z = wz(e.y);
        ring.scale.setScalar(0.4 + t * (e.type === 'shot' ? 1.1 : 1.9));
        ring.material.opacity = 0.8 * (1 - t);
      }
    }
  }

  /** Draw the match at `tick`. Returns the internal WebGL canvas. */
  render(tl, tick, view, width, height) {
    this._setMatch(tl);
    const s = sampleFootball(tl, tick);
    if (this.canvas.width !== width || this.canvas.height !== height) this.renderer.setSize(width, height, false);

    this.ball.position.set(wx(s.ball.x), s.ball.z / PX_PER_M + BALL_R, wz(s.ball.y));
    this.ball.rotation.set(mix(tl.rollY, s) / PX_PER_M / BALL_R, 0, -mix(tl.rollX, s) / PX_PER_M / BALL_R);
    this.spot.position.x = this.ball.position.x;
    this.spot.position.z = this.ball.position.z;
    this.spot.scale.setScalar(1 + s.ball.z / 60);
    this.spot.material.opacity = 0.5 / (1 + s.ball.z / 45);

    this._placeCamera(s, view, width / height);
    s.players.forEach((p, i) => {
      const { f, ring, wake } = this.figures[i];
      f.root.position.set(wx(p.x), 0, wz(p.y));
      f.root.rotation.y = yawOf(p.a);
      f.apply(poseFor(tl, s, i, this.scratch));
      ring.position.x = f.root.position.x;
      ring.position.z = f.root.position.z;
      ring.scale.setScalar(p.hasBall ? 1.18 + 0.06 * Math.sin(tick / 6) : 0.8);
      ring.material.opacity = p.hasBall ? 1 : 0.42;
      const pts = [];
      if (p.flags & (FLAG.SPRINT | FLAG.SLIDE)) {
        for (let k = Math.max(0, s.i - 13); k <= s.i; k++) {
          const q = tl.frames[k].players[i];
          if (Math.hypot(q.x - p.x, q.y - p.y) < 110) pts.push(new THREE.Vector3(wx(q.x), 0.03, wz(q.y)));
        }
      }
      wake.set(pts, this.camera, (t) => 0.12 + 0.62 * t, (t) => 0.42 * t * t, true);
    });
    this._placeCrowd(s);
    this._placeFlight(s);
    this._placeEffects(s);
    this.renderer.render(this.scene, this.camera);
    return s;
  }

  /** Engine position and height in px -> picture coordinates in 0..1, or null when behind the camera. */
  project(px, py, height = 0) {
    const v = new THREE.Vector3(wx(px), height, wz(py)).project(this.camera);
    return v.z > 1 ? null : { x: (v.x + 1) / 2, y: (1 - v.y) / 2 };
  }
}
