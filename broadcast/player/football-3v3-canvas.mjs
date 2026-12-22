/**
 * Deterministic Canvas 2D renderer for 3v3 cage street football.
 * Pure function of (replay, edl, frameIdx, aspect, options). Zero Date.now() / rAF drift.
 * Default skin is the approved light tactical board (no cream, no grass).
 */
import {
  FONT_SANS,
  FONT_MONO,
  clamp,
  lerp,
  fillRoundRect,
  formatClock,
  resolveTimelineFrame,
} from './shared-utils.mjs';

function binarySearchFrames(frames, targetTick) {
  if (!frames.length) return { a: null, b: null, alpha: 0 };
  if (targetTick <= (frames[0].tick ?? 0)) return { a: frames[0], b: frames[0], alpha: 0 };
  const last = frames[frames.length - 1];
  if (targetTick >= (last.tick ?? 0)) return { a: last, b: last, alpha: 0 };
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if ((frames[mid].tick ?? 0) <= targetTick) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = Math.max(1e-6, (b.tick ?? 0) - (a.tick ?? 0));
  return { a, b, alpha: clamp((targetTick - (a.tick ?? 0)) / span, 0, 1) };
}

function interpolateFrame(frames, targetTick) {
  const { a, b, alpha } = binarySearchFrames(frames, targetTick);
  if (!a) return { tick: 0, t: 0, score: [0, 0], ball: { x: 480, y: 280 }, players: [], telemetry: null };
  if (a === b || alpha <= 0.001) return a;
  if (alpha >= 0.999) return b;
  const bPlayers = new Map((b.players || []).map((p) => [p.id, p]));
  return {
    ...a,
    ball: {
      ...a.ball,
      x: lerp(a.ball?.x ?? 0, b.ball?.x ?? 0, alpha),
      y: lerp(a.ball?.y ?? 0, b.ball?.y ?? 0, alpha),
    },
    players: (a.players || []).map((pa) => {
      const pb = bPlayers.get(pa.id);
      if (!pb) return pa;
      return { ...pa, x: lerp(pa.x, pb.x, alpha), y: lerp(pa.y, pb.y, alpha) };
    }),
  };
}

function pitchLayout(aspect, arena) {
  const W = aspect.width;
  const H = aspect.height;
  const padX = 86;
  const padY = 118;
  const availW = W - padX * 2;
  const availH = H - padY - 72;
  const scale = Math.min(availW / arena.width, availH / arena.height);
  const pitchW = arena.width * scale;
  const pitchH = arena.height * scale;
  return {
    scale,
    x: (W - pitchW) / 2,
    y: padY + (availH - pitchH) / 2,
    w: pitchW,
    h: pitchH,
  };
}

function toScreen(layout, x, y) {
  return { x: layout.x + x * layout.scale, y: layout.y + y * layout.scale };
}

function cagePath(ctx, layout, bevel) {
  ctx.beginPath();
  ctx.moveTo(layout.x + bevel, layout.y);
  ctx.lineTo(layout.x + layout.w - bevel, layout.y);
  ctx.lineTo(layout.x + layout.w, layout.y + bevel);
  ctx.lineTo(layout.x + layout.w, layout.y + layout.h - bevel);
  ctx.lineTo(layout.x + layout.w - bevel, layout.y + layout.h);
  ctx.lineTo(layout.x + bevel, layout.y + layout.h);
  ctx.lineTo(layout.x, layout.y + layout.h - bevel);
  ctx.lineTo(layout.x, layout.y + bevel);
  ctx.closePath();
}

function skinPalette(skin) {
  if (skin === 'cage' || skin === 'street_cage') {
    return {
      id: 'cage',
      bg: '#111315',
      floor: '#1C2128',
      line: '#94A3B8',
      wall: '#E5E7EB',
      hud: '#F8FAFC',
      muted: '#94A3B8',
      scoreBg: '#181B1F',
      goal: '#0B0D10',
      outline: '#F8FAFC',
    };
  }
  return {
    id: 'board',
    bg: '#F8FAFC',
    floor: '#EEF2F6',
    line: '#64748B',
    wall: '#1F2937',
    hud: '#111827',
    muted: '#4B5563',
    scoreBg: '#111827',
    goal: '#E2E8F0',
    outline: '#0F172A',
  };
}

function resolveView(options, edl) {
  const raw = options?.view || edl?.footballView || 'play';
  return raw === 'xray' || raw === 'tactical' ? 'xray' : 'play';
}

function resolveSkin(options, edl) {
  const raw = options?.skin || edl?.skin || 'board';
  if (raw === 'cage' || raw === 'street_cage' || raw === '街头笼式') return 'cage';
  return 'board';
}

function jerseyNumberColor(hex) {
  const raw = String(hex || '').replace('#', '');
  if (raw.length !== 6) return '#F8FAFC';
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 160 ? '#111827' : '#F8FAFC';
}

export function renderFootball3v3Frame(ctx, replay, edl, frameIdx, aspect, _assets, options = {}) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const frames = replay.frames || [];
  const frame = interpolateFrame(frames, tl.sourceTick);
  const arena = replay.meta?.arena || { width: 960, height: 560, bevel: 48, goalHalf: 72, goalDepth: 28 };
  const layout = pitchLayout(aspect, arena);
  const home = replay.participants?.[0] || { displayName: 'Home', colorHex: '#FEDD06' };
  const away = replay.participants?.[1] || { displayName: 'Away', colorHex: '#0076BD' };
  const score = frame.score || replay.summary?.score || [0, 0];
  const palette = skinPalette(resolveSkin(options, edl));
  const view = resolveView(options, edl);
  const telemetry = frame.telemetry || null;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = palette.hud;
  ctx.font = `700 28px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('3v3 笼式街球', 48, 52);
  ctx.font = `500 16px ${FONT_SANS}`;
  ctx.fillStyle = palette.muted;
  const clock = formatClock(frame.t || 0);
  ctx.fillText(`Baseline 对打 · Seed ${replay.meta?.seed ?? '—'} · ${clock}`, 48, 80);

  const homeName = String(home.displayName || 'Home').replace(/^Baseline\s+/i, '');
  const awayName = String(away.displayName || 'Away').replace(/^Baseline\s+/i, '');
  fillRoundRect(ctx, W / 2 - 230, 24, 460, 62, 12, palette.scoreBg);
  ctx.fillStyle = home.colorHex || '#FEDD06';
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.textAlign = 'right';
  ctx.fillText(homeName, W / 2 - 42, 62);
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.font = `800 30px ${FONT_MONO}`;
  ctx.fillText(`${score[0]}  :  ${score[1]}`, W / 2, 64);
  ctx.fillStyle = away.colorHex || '#0076BD';
  ctx.textAlign = 'left';
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.fillText(awayName, W / 2 + 42, 62);

  const bevel = (arena.bevel || 48) * layout.scale;
  cagePath(ctx, layout, bevel);
  ctx.fillStyle = palette.floor;
  ctx.fill();
  ctx.lineWidth = Math.max(6, 8 * layout.scale);
  ctx.strokeStyle = palette.wall;
  ctx.stroke();

  const mid = toScreen(layout, arena.width / 2, arena.height / 2);
  ctx.beginPath();
  ctx.moveTo(mid.x, layout.y);
  ctx.lineTo(mid.x, layout.y + layout.h);
  ctx.strokeStyle = palette.line;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(mid.x, mid.y, 78 * layout.scale, 0, Math.PI * 2);
  ctx.stroke();

  const goalHalf = (arena.goalHalf || 72) * layout.scale;
  const goalDepth = Math.max(18, (arena.goalDepth || 28) * layout.scale * 0.7);
  ctx.fillStyle = palette.goal;
  ctx.fillRect(layout.x - goalDepth, mid.y - goalHalf, goalDepth, goalHalf * 2);
  ctx.fillRect(layout.x + layout.w, mid.y - goalHalf, goalDepth, goalHalf * 2);
  ctx.strokeStyle = palette.wall;
  ctx.lineWidth = 4;
  ctx.strokeRect(layout.x - goalDepth, mid.y - goalHalf, goalDepth, goalHalf * 2);
  ctx.strokeRect(layout.x + layout.w, mid.y - goalHalf, goalDepth, goalHalf * 2);

  for (const post of replay.cage?.posts || []) {
    const p = toScreen(layout, post.x, post.y);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(3.5, 4.5 * layout.scale), 0, Math.PI * 2);
    ctx.fillStyle = palette.wall;
    ctx.fill();
  }

  if (view === 'xray' && telemetry) {
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 3;
    if (telemetry.passLine) {
      const a = toScreen(layout, telemetry.passLine.x1, telemetry.passLine.y1);
      const b = toScreen(layout, telemetry.passLine.x2, telemetry.passLine.y2);
      ctx.strokeStyle = '#C9A400';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillStyle = '#1D4ED8';
      ctx.font = `700 16px ${FONT_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('接应点', b.x, b.y - 18);
    }
    const ray = Array.isArray(telemetry.shotRay) ? telemetry.shotRay : [];
    if (ray.length >= 2) {
      ctx.strokeStyle = '#D97706';
      ctx.beginPath();
      const first = toScreen(layout, ray[0].x, ray[0].y);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < ray.length; i++) {
        const p = toScreen(layout, ray[i].x, ray[i].y);
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      const bend = ray[Math.min(ray.length - 1, 1)];
      const label = toScreen(layout, bend.x, bend.y);
      ctx.fillStyle = '#92400E';
      ctx.font = `700 16px ${FONT_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('折射线路', label.x, label.y - 14);
    }
    ctx.setLineDash([]);
  }

  for (const pl of frame.players || []) {
    const p = toScreen(layout, pl.x, pl.y);
    const color = pl.team === 0 ? home.colorHex || '#FEDD06' : away.colorHex || '#0076BD';
    const radius = 18 * layout.scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = pl.hasBall ? 4 : 2;
    ctx.strokeStyle = pl.hasBall ? '#F59E0B' : palette.outline;
    ctx.stroke();
    ctx.fillStyle = jerseyNumberColor(color);
    ctx.font = `700 16px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String((pl.slot ?? 0) + 1), p.x, p.y + 1);
    ctx.textBaseline = 'alphabetic';
  }

  const ball = toScreen(layout, frame.ball?.x ?? arena.width / 2, frame.ball?.y ?? arena.height / 2);
  const ballR = 9 * layout.scale;
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, ballR, 0, Math.PI * 2);
  ctx.fillStyle = '#111827';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(ball.x - ballR * 0.28, ball.y - ballR * 0.28, ballR * 0.28, 0, Math.PI * 2);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();

  ctx.fillStyle = palette.muted;
  ctx.font = `500 16px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.fillText(
    view === 'xray' ? '战术透视 · 传球线 / 折射预览 / 无球跑位' : '比赛视角 · 持球人金圈 · 四角斜切防卡球',
    48,
    H - 36
  );

  if (tl.segment?.act === 'winner' && tl.segment?.banner) {
    fillRoundRect(ctx, W / 2 - 320, H - 96, 640, 48, 12, palette.scoreBg);
    ctx.fillStyle = '#F9FAFB';
    ctx.font = `700 20px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(tl.segment.banner.badge || '终场', W / 2, H - 66);
  }
}
