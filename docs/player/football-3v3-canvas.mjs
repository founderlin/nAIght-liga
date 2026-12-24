/**
 * Street football renderer. Pure function of (replay, edl, frameIdx, aspect, options).
 *   options.camera  'broadcast' (default) | 'close' | 'tactical'
 *   options.hud     draw the scoreboard into the picture (exports)
 *   options.labelPx smallest caption size, so captions stay readable on small screens
 * The picture is a 3D stage drawn into the 2D context; without WebGL it falls back to the tactical board.
 */
import { FLAG, PHASE, predictBallPath } from './football-replay.mjs';
import { eventLabelEn, footballTimeline, intentLabelEn, movementLabel, sampleFootball } from './football-timeline.mjs';
import { FootballStage } from './football-3d.mjs';
import { FONT_SANS, clamp, easeInOutCubic, easeOutCubic, fillRoundRect, resolveTimelineFrame } from './shared-utils.mjs';

const FONT_NUM = '"DIN Condensed", "Avenir Next Condensed", "Arial Narrow", "PingFang SC", sans-serif';
const INK = '#0B0E14';

let stage;
function getStage() {
  if (stage === undefined) {
    try {
      stage = new FootballStage();
    } catch (err) {
      console.warn('WebGL unavailable, using the tactical board.', err);
      stage = null;
    }
  }
  return stage;
}

export function hasFootball3d() {
  return Boolean(getStage());
}

const luminance = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return (((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255;
};
const inkOn = (hex) => (luminance(hex) > 0.58 ? INK : '#FFFFFF');
const alphaHex = (hex, a) => hex + Math.round(clamp(a, 0, 1) * 255).toString(16).padStart(2, '0');
const teamName = (p) => p.displayName || p.nameZh;

export function formatMatchClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function pill(ctx, x, y, text, { size, bg, fg, alpha = 1, taken = [] }) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `800 ${size}px ${FONT_SANS}`;
  const w = ctx.measureText(text).width + size * 1.1;
  const h = size * 1.65;
  while (taken.some((r) => Math.abs(r.x - x) < (r.w + w) / 2 + 4 && Math.abs(r.y - y) < h * 1.08)) y -= h * 0.3;
  taken.push({ x, y, w });
  fillRoundRect(ctx, x - w / 2, y - h, w, h, h * 0.22, bg);
  ctx.beginPath();
  ctx.moveTo(x - size * 0.34, y - 0.5);
  ctx.lineTo(x + size * 0.34, y - 0.5);
  ctx.lineTo(x, y + size * 0.36);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - h / 2 + size * 0.04);
  ctx.restore();
}

/** Action captions above whoever just did something, and a marker over the ball carrier. */
function drawCaptions(ctx, tl, s, W, H, labelPx, project) {
  const teams = tl.replay.participants;
  const size = Math.round(Math.max(Math.min(W, H * 1.5) * 0.0148, labelPx));
  const captioned = new Set();
  const taken = [];
  for (const l of tl.labels) {
    if (s.tick < l.tick - 2 || s.tick > l.end) continue;
    captioned.add(l.playerId);
  }
  for (const id of captioned) {
    const l = tl.labels.findLast((x) => x.playerId === id && s.tick >= x.tick - 2 && s.tick <= x.end);
    const idx = tl.players.findIndex((p) => p.id === id);
    const p = s.players[idx];
    const at = project(p.x, p.y, 2.55);
    if (!at) continue;
    const age = s.tick - l.tick;
    const color = teams[p.team].colorHex;
    pill(ctx, at.x * W, at.y * H - size * 0.5 - easeOutCubic(clamp((age + 2) / 9, 0, 1)) * size * 0.4, l.text, {
      size, bg: color, fg: inkOn(color), alpha: Math.min(1, (age + 3) / 5, (l.end - s.tick) / 12), taken,
    });
  }
  const carrier = s.players.findIndex((p) => p.hasBall);
  if (carrier < 0 || s.phase !== PHASE.LIVE || captioned.has(tl.players[carrier].id)) return;
  const p = s.players[carrier];
  const at = project(p.x, p.y, 2.55);
  if (!at) return;
  const color = teams[p.team].colorHex;
  if (p.flags & FLAG.SPRINT) {
    pill(ctx, at.x * W, at.y * H - size * 0.5, 'Dribbling at pace', { size: size * 0.86, bg: '#FFFFFF', fg: INK, alpha: 0.95 });
    return;
  }
  const x = at.x * W;
  const y = at.y * H - size * 0.4 + Math.sin(s.tick / 8) * size * 0.12;
  ctx.beginPath();
  ctx.moveTo(x - size * 0.6, y - size * 0.75);
  ctx.lineTo(x + size * 0.6, y - size * 0.75);
  ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(11,14,20,0.8)';
  ctx.lineWidth = Math.max(1.5, size * 0.12);
  ctx.stroke();
  ctx.fill();
}

function drawScoreboard(ctx, tl, s, W, H) {
  const [home, away] = tl.replay.participants;
  const h = Math.round(Math.min(W, H * 1.6) * 0.034);
  const x = h * 1.1;
  const y = h * 0.95;
  const nameW = h * 3.5;
  const scoreW = h * 1.35;
  const clockW = h * 2.1;
  ctx.save();
  ctx.textBaseline = 'middle';
  fillRoundRect(ctx, x, y, nameW * 2 + scoreW * 2 + clockW, h, h * 0.16, 'rgba(11,14,20,0.94)');
  const team = (p, left, nameX, scoreX) => {
    ctx.fillStyle = p.colorHex;
    ctx.fillRect(left ? x : x + nameW * 2 + scoreW * 2 - h * 0.16, y, h * 0.16, h);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `800 ${h * 0.46}px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(teamName(p), nameX, y + h * 0.53, nameW * 0.86);
    ctx.fillStyle = p.colorHex;
    ctx.fillRect(scoreX, y, scoreW, h);
    ctx.fillStyle = inkOn(p.colorHex);
    ctx.font = `900 ${h * 0.86}px ${FONT_NUM}`;
    ctx.fillText(String(s.score[left ? 0 : 1]), scoreX + scoreW / 2, y + h * 0.56);
  };
  team(home, true, x + h * 0.08 + nameW / 2, x + nameW);
  team(away, false, x + nameW * 1.5 + scoreW * 2 - h * 0.04, x + nameW + scoreW);
  ctx.fillStyle = '#F8FAFC';
  ctx.font = `800 ${h * 0.64}px ${FONT_NUM}`;
  ctx.fillText(formatMatchClock(s.t), x + nameW * 2 + scoreW * 2 + clockW / 2, y + h * 0.55);
  ctx.restore();
}

function drawGoalBanner(ctx, tl, s, W, H) {
  const g = tl.goals.findLast((e) => e.tick <= s.tick);
  if (!g || s.phase !== PHASE.GOAL) return;
  const age = s.tick - g.tick;
  if (age < 10 || age > 92) return;
  const team = tl.replay.participants[g.team];
  const enter = easeOutCubic(clamp((age - 10) / 14, 0, 1));
  const leave = easeInOutCubic(clamp((age - 80) / 12, 0, 1));
  const unit = Math.min(W, H * 1.6);
  const h = unit * 0.074;
  const w = unit * 0.46;
  const x = W / 2 - w / 2;
  const y = H * 0.8 - h / 2;
  ctx.save();
  ctx.globalAlpha = 1 - leave;
  ctx.beginPath();
  ctx.rect(x + (w / 2) * (1 - enter), y - h, w * enter, h * 3);
  ctx.clip();
  ctx.fillStyle = 'rgba(11,14,20,0.94)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = team.colorHex;
  ctx.fillRect(x, y, w * 0.34, h);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = inkOn(team.colorHex);
  ctx.font = `900 ${h * 0.5}px ${FONT_SANS}`;
  ctx.fillText(eventLabelEn(g), x + w * 0.17, y + h * 0.53, w * 0.3);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#F8FAFC';
  ctx.font = `800 ${h * 0.34}px ${FONT_SANS}`;
  const num = (id) => `No. ${Number(id.split('#')[1]) + 1}`;
  ctx.fillText(g.playerId ? `${teamName(team)} ${num(g.playerId)}` : teamName(team), x + w * 0.38, y + h * 0.34, w * 0.38);
  ctx.fillStyle = '#A9B4C6';
  ctx.font = `600 ${h * 0.25}px ${FONT_SANS}`;
  ctx.fillText(g.assistId ? `Assist ${num(g.assistId)}` : `Goal ${g.score[0] + g.score[1]}`, x + w * 0.38, y + h * 0.7, w * 0.38);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 ${h * 0.76}px ${FONT_NUM}`;
  ctx.fillText(g.score.join(' : '), x + w * 0.965, y + h * 0.55);
  ctx.restore();
}

function drawReplayDressing(ctx, tl, seg, W, H) {
  const team = tl.replay.participants[seg.goalTeam];
  const bar = H * 0.045;
  ctx.fillStyle = '#05070B';
  ctx.fillRect(0, 0, W, bar);
  ctx.fillRect(0, H - bar, W, bar);
  const size = Math.min(W, H * 1.6) * 0.017;
  ctx.save();
  ctx.font = `800 ${size}px ${FONT_SANS}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  const text = 'Slow-motion replay';
  const w = ctx.measureText(text).width + size * 1.4;
  fillRoundRect(ctx, W - w - size * 1.6, bar + size * 1.1, w, size * 1.9, size * 0.35, team.colorHex);
  ctx.fillStyle = inkOn(team.colorHex);
  ctx.fillText(text, W - size * 2.3, bar + size * 2.08);
  ctx.restore();
}

const WIPE_FRAMES = 12;

/** A slanted sweep in the scoring team's colour hides every cut into and out of a goal replay. */
function drawWipe(ctx, tl, edl, seg, localFrame, W, H) {
  const at = edl.segments.indexOf(seg);
  const left = seg.endFrame - seg.startFrame - localFrame;
  const cut = (other) => [seg, other].find((x) => x?.act === 'goal_replay');
  let goal;
  let from;
  let to;
  const lean = H * 0.35;
  const full = W + lean;
  if (left <= WIPE_FRAMES && (goal = cut(edl.segments[at + 1]))) {
    from = 0;
    to = easeInOutCubic(1 - (left - 1) / WIPE_FRAMES) * full;
  } else if (localFrame < WIPE_FRAMES && (goal = cut(edl.segments[at - 1]))) {
    from = easeInOutCubic(localFrame / WIPE_FRAMES) * full;
    to = full;
  } else return;
  ctx.fillStyle = tl.replay.participants[goal.goalTeam].colorHex;
  ctx.beginPath();
  ctx.moveTo(from ? from : -lean, 0);
  ctx.lineTo(to, 0);
  ctx.lineTo(to - lean, H);
  ctx.lineTo(from ? from - lean : -lean * 2, H);
  ctx.closePath();
  ctx.fill();
}

function drawFullTime(ctx, tl, W, H, progress) {
  const { participants, summary } = tl.replay;
  const winner = participants.find((p) => p.id === summary.winnerId);
  const e = easeOutCubic(clamp(progress * 5, 0, 1));
  const unit = Math.min(W, H * 1.5);
  ctx.save();
  ctx.globalAlpha = e;
  const grad = ctx.createLinearGradient(0, H * 0.3, 0, H);
  grad.addColorStop(0, 'rgba(8,11,17,0)');
  grad.addColorStop(0.6, 'rgba(8,11,17,0.9)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, H * 0.3, W, H * 0.7);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = winner?.colorHex || '#F8FAFC';
  ctx.font = `900 ${unit * 0.034}px ${FONT_SANS}`;
  ctx.fillText(winner ? `${teamName(winner)} wins` : 'Draw', W / 2, H * 0.68);
  const y = H * 0.82;
  ctx.font = `900 ${unit * 0.105}px ${FONT_NUM}`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(summary.score.join(' : '), W / 2, y);
  ctx.font = `800 ${unit * 0.027}px ${FONT_SANS}`;
  ctx.textAlign = 'right';
  ctx.fillText(teamName(participants[0]), W / 2 - unit * 0.15, y);
  ctx.textAlign = 'left';
  ctx.fillText(teamName(participants[1]), W / 2 + unit * 0.15, y);
  ctx.restore();
}

/** Top-down board: positions, runs, passing options and where the ball is going. */
function drawTactical(ctx, tl, s, W, H) {
  const { arena } = tl.replay.meta;
  const teams = tl.replay.participants;
  ctx.fillStyle = '#10141C';
  ctx.fillRect(0, 0, W, H);
  const turned = H > W;
  const long = turned ? H : W;
  const short = turned ? W : H;
  const k = Math.min((long * 0.93) / (arena.width + 60), (short * 0.93) / arena.height);
  const pt = (x, y) => (turned
    ? { x: W / 2 + (y - arena.height / 2) * k, y: H / 2 - (x - arena.width / 2) * k }
    : { x: W / 2 + (x - arena.width / 2) * k, y: H / 2 + (y - arena.height / 2) * k });
  const path = (pts, close = false) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => { const q = pt(x, y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    if (close) ctx.closePath();
  };
  const { width: AW, height: AH, bevel: B, goalHalf: G } = arena;
  path([[B, 0], [AW - B, 0], [AW, B], [AW, AH - B], [AW - B, AH], [B, AH], [0, AH - B], [0, B]], true);
  ctx.fillStyle = '#2A303B';
  ctx.fill();
  ctx.strokeStyle = 'rgba(248,250,252,0.55)';
  ctx.lineWidth = 2.4 * k;
  ctx.stroke();
  path([[AW / 2, 0], [AW / 2, AH]]);
  ctx.stroke();
  const mid = pt(AW / 2, AH / 2);
  ctx.beginPath();
  ctx.arc(mid.x, mid.y, 72 * k, 0, Math.PI * 2);
  ctx.stroke();
  [[0, -28, teams[0]], [AW, 28, teams[1]]].forEach(([gx, d, team]) => {
    path([[gx, AH / 2 - G], [gx + d, AH / 2 - G], [gx + d, AH / 2 + G], [gx, AH / 2 + G]], true);
    ctx.fillStyle = alphaHex(team.colorHex, 0.35);
    ctx.fill();
    ctx.strokeStyle = team.colorHex;
    ctx.stroke();
  });

  const carrier = s.players.findIndex((p) => p.hasBall);
  if (carrier >= 0) {
    const from = s.players[carrier];
    const color = teams[from.team].colorHex;
    s.players.forEach((m, i) => {
      if (i === carrier || m.team !== from.team) return;
      const open = Math.min(...s.players.filter((f) => f.team !== from.team).map((f) => {
        const dx = m.x - from.x;
        const dy = m.y - from.y;
        const t = clamp(((f.x - from.x) * dx + (f.y - from.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        return Math.hypot(f.x - from.x - dx * t, f.y - from.y - dy * t);
      })) > 30;
      path([[from.x, from.y], [m.x, m.y]]);
      ctx.strokeStyle = open ? color : 'rgba(148,163,184,0.45)';
      ctx.setLineDash(open ? [] : [7 * k, 8 * k]);
      ctx.lineWidth = (open ? 3 : 2) * k;
      ctx.stroke();
      ctx.setLineDash([]);
    });
  } else if (s.phase === PHASE.LIVE) {
    const a = tl.frames[s.i].ball;
    const b = tl.frames[s.j].ball;
    const rate = 60 / tl.step;
    path(predictBallPath({ x: s.ball.x, y: s.ball.y, vx: (b.x - a.x) * rate, vy: (b.y - a.y) * rate }, arena, 1, 420).map((p) => [p.x, p.y]));
    ctx.strokeStyle = 'rgba(248,250,252,0.75)';
    ctx.setLineDash([9 * k, 7 * k]);
    ctx.lineWidth = 2.4 * k;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  s.players.forEach((p, i) => {
    const color = teams[p.team].colorHex;
    const trail = [];
    for (let f = Math.max(0, s.i - 24); f <= s.i; f += 3) {
      const q = tl.frames[f].players[i];
      if (Math.hypot(q.x - p.x, q.y - p.y) < 190) trail.push([q.x, q.y]);
    }
    if (trail.length > 1) {
      path(trail);
      ctx.strokeStyle = alphaHex(color, p.flags & FLAG.SPRINT ? 0.75 : 0.32);
      ctx.lineWidth = (p.flags & FLAG.SPRINT ? 7 : 4) * k;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    const c = pt(p.x, p.y);
    const r = 17 * k;
    const nose = pt(p.x + Math.cos(p.a) * 27, p.y + Math.sin(p.a) * 27);
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(nose.x, nose.y);
    ctx.strokeStyle = '#F8FAFC';
    ctx.lineWidth = 4 * k;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = p.hasBall ? '#FFFFFF' : INK;
    ctx.lineWidth = (p.hasBall ? 3.6 : 2) * k;
    ctx.stroke();
    ctx.fillStyle = inkOn(color);
    ctx.font = `900 ${21 * k}px ${FONT_NUM}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(p.slot + 1), c.x, c.y + k);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `700 ${12.5 * k}px ${FONT_SANS}`;
    ctx.fillText(intentLabelEn(p.intent) || movementLabel(tl, s, i, 'en'), c.x, c.y + 29 * k);
  });
  const b = pt(s.ball.x, s.ball.y);
  ctx.beginPath();
  ctx.arc(b.x, b.y, (8 + s.ball.z * 0.09) * k, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2 * k;
  ctx.stroke();
}

export function renderFootball3v3Frame(ctx, source, edl, frameIdx, aspect, _assets, options = {}) {
  const tl = footballTimeline(source);
  const { segment, localFrame, sourceTick, progress } = resolveTimelineFrame(edl, frameIdx);
  const W = aspect.width;
  const H = aspect.height;
  const isReplay = segment.act === 'goal_replay';
  const camera = options.camera || 'broadcast';
  ctx.save();
  let s;
  const g = camera === 'tactical' && !isReplay ? null : getStage();
  if (g) {
    const scale = Math.min(1, 2560 / ctx.canvas.width) * (options.quality || 1);
    const view = isReplay ? { mode: 'goal', team: segment.goalTeam, progress } : { mode: camera === 'close' ? 'close' : 'broadcast' };
    s = g.render(tl, sourceTick, view, Math.round(ctx.canvas.width * scale), Math.round(ctx.canvas.height * scale));
    ctx.drawImage(g.canvas, 0, 0, W, H);
    drawCaptions(ctx, tl, s, W, H, options.labelPx || 0, (x, y, h) => g.project(x, y, h));
  } else {
    s = sampleFootball(tl, sourceTick);
    drawTactical(ctx, tl, s, W, H);
  }
  if (isReplay) drawReplayDressing(ctx, tl, segment, W, H);
  else {
    if (options.hud) drawScoreboard(ctx, tl, s, W, H);
    drawGoalBanner(ctx, tl, s, W, H);
  }
  drawWipe(ctx, tl, edl, segment, localFrame, W, H);
  if (segment.act === 'winner') drawFullTime(ctx, tl, W, H, progress);
  ctx.restore();
  return s;
}

