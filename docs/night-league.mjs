/** nAIght-liga venue. Live matches use local strategies; recordings play from their own timeline. */
import { FootballStage } from './player/football-3d.mjs';
import { footballTimeline, sampleFootball, movementLabel, eventLabelEn } from './player/football-timeline.mjs';
import { decodeFootballReplay, PHASE } from './player/football-replay.mjs';

const $ = (id) => document.getElementById(id);
const ui = new Proxy({}, { get: (_, key) => $(key) });
const TEAMS = ['Blue', 'Orange'];
const DEMO = 'Historical demo · Flash Z1 / Pro Z0';
const FINISH = { full_time: 'Full time', time_cap: 'Time up', golden_goal: 'Golden goal', overtime_draw: 'Overtime draw', tko: 'Forfeit', abandoned: 'Match abandoned' };
const ROLES = ['Keeper', 'Midfielder', 'Forward'];
const COLORS = [['#C0F238', '#1675FA'], ['#B84AFB', '#FF671C']];
const CAMERAS = { broadcast: 'Broadcast', close: 'Close', tactical: 'Tactical' };
const LOBBY = { lineup: 'Lineup', broadcast: 'Broadcast', close: 'Close' };
const BUFFER_TICKS = 6;

const clone = (v) => structuredClone(v);
const fmt = (s) => [Math.floor(s / 60), Math.floor(s % 60)].map((n) => String(n).padStart(2, '0')).join(':');
const rid = () => `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeColor = (hex, fallback) => (/^#[0-9A-Fa-f]{6}$/.test(hex) ? hex : fallback);

let live = false;
let staticMode = false;
let editing = true;
let view = 'lineup';
let scene = null;
let problem = false;
let toastTimeout = null;
let request = 0;
let lastFrame = 0;
let renderTick = 0;

let inspectIdx = null;
let source = null;
let busy = false;

let draft = { controlMode: 'team', assignments: { team: [] }, scoreToWin: 2, maxMatchSec: 60 };
let server = {
  status: 'setup', revision: 0, matchId: null, hasStrategies: false, models: [],
  locked: null, score: [0, 0], controllers: [],
};
let frames = [];
let events = [];
let touches = [];
let tl = null;
let replayMeta = null;
let watchAgain = false;
let watchTick = 1;
let watchRunning = false;

function say(text) {
  ui.notices.textContent = text;
  ui.notices.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { ui.notices.hidden = true; }, 2800);
}

function modelLabel(id) {
  return server.models.find((m) => m.id === id)?.label || id;
}

function shirt(color, ink, n) {
  return `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M12 5 3 10 1 19l8 2v14h22V21l8-2-2-9-9-5-8 3z" fill="${color}" stroke="#11161e" stroke-width="1.4"/><path d="M12 5l8 7 8-7M7 12l-3 7m29-7 3 7" fill="none" stroke="${ink}" stroke-width="2" opacity=".6"/><text x="20" y="27" font-family="Arial" text-anchor="middle" fill="${ink}" font-size="16" font-weight="900">${n}</text></svg>`;
}

function badge(team, slot) {
  const kit = COLORS[team][slot === 0 ? 0 : 1];
  const fg = (team === 0 && slot === 0) || (team === 1 && slot !== 0) ? '#12161e' : '#fff';
  return `<span class="jersey" style="--kit:${kit};--text:${fg}">${slot + 1}</span>`;
}

function sideName(team) {
  const cfg = editing ? draft : server.locked;
  const participant = editing ? null : replayMeta?.participants?.[team];
  return participant?.fullName || modelLabel(cfg?.assignments?.team?.[team]) || participant?.displayName || TEAMS[team];
}

function sideColor(team) {
  return COLORS[team][1];
}

function teamCap(team) {
  const name = editing ? `${TEAMS[team]} team` : sideName(team);
  return `<div class="smallhead"><span class="teamcap" style="--club:${sideColor(team)}">${esc(name)}</span></div>`;
}

function showSource() {
  const mode = staticMode ? replayMeta.meta.source : server.mode;
  const demo = mode === 'historical-demo';
  ui.modeNote.textContent = demo ? 'Historical demo' : mode === 'evaluation' ? 'Evaluation' : 'Recorded match';
  const modes = TEAMS.map((_, seat) => editing
    ? server.models.find((m) => m.id === draft.assignments.team[seat])?.evalMode
    : replayMeta?.participants?.[seat]?.evalMode);
  ui.disclaimer.textContent = demo
    ? `Historical demo · Blue ${modes[0]} / Orange ${modes[1]}. Not an official benchmark.`
    : mode === 'evaluation' ? 'Evaluation · One generation per model (Z0). Strategies run locally.'
      : 'Recorded match · Played locally.';
}

function matchup() {
  ui.score.hidden = false;
  ui.score.classList.toggle('lineup', editing);
  ui.homeName.textContent = sideName(0);
  ui.awayName.textContent = sideName(1);
  if (!editing) return;
  ui.time.textContent = 'VS';
  ui.key.innerHTML = TEAMS.map((_, i) => `<div class="legend"><div class="icon-kit">${shirt(COLORS[i][1], i ? '#161a20' : 'white', 3)}${shirt(COLORS[i][0], i ? 'white' : '#161a20', 1)}</div><div><b>${esc(sideName(i))}</b><p>${i ? 'Orange kit · Violet keeper' : 'Blue kit · Lime keeper'}</p></div></div>`).join('');
}

function currentConfig() {
  return {
    controlMode: 'team',
    assignments: { team: [...draft.assignments.team] },
    scoreToWin: Number(ui.goals.value),
    maxMatchSec: Number(ui.duration.value),
  };
}

function matchMinutes(sec) {
  return Math.round(Number(sec) / 60);
}

function durationLabel(sec) {
  const minutes = matchMinutes(sec);
  return minutes === 1 ? '1 min' : `${minutes} min`;
}

function lockedRules(cfg) {
  const time = Number(cfg?.maxMatchSec) > 0 ? ` · ${durationLabel(cfg.maxMatchSec)}` : '';
  return `First to ${cfg.scoreToWin}${time}`;
}

function matchLimit() {
  const locked = Number(server.locked?.maxMatchSec);
  if (locked > 0) return locked;
  const recorded = Number(replayMeta?.meta?.maxMatchSec);
  return recorded > 0 ? recorded : 0;
}

function buildTeams() {
  ui.teams.innerHTML = TEAMS.map((name, team) => {
    const options = server.models.map((m) => `<option value="${esc(m.id)}" ${draft.assignments.team[team] === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
    const roster = ROLES.map((role, slot) => `<span>${badge(team, slot)}${role}</span>`).join('');
    return `<section class="team">${teamCap(team)}<label class="modelrow"><select aria-label="${name} team model" data-side="${team}">${options}</select></label><div class="squadlock">${roster}</div></section>`;
  }).join('');
}

function makeReplay() {
  if (!frames.length) return null;
  const last = frames.at(-1);
  return {
    schema: 'botstudio.arena-replay/1',
    game: 'street-football-3v3',
    rulesVersion: replayMeta?.rulesVersion || 'street-football-3v3/4',
    roles: replayMeta?.roles || (frames[0].players[0].role ? ['keeper', 'midfielder', 'forward'] : undefined),
    touches,
    meta: {
      matchId: editing ? `preview:${JSON.stringify(draft.assignments.team)}` : replayMeta?.meta?.matchId || server.matchId || 'preview',
      tickRate: 60,
      arena: { width: 960, height: 560, bevel: 48, goalHalf: 62, goalHeight: 54, goalDepth: 30 },
      score: last.score,
      scoreToWin: server.locked?.scoreToWin || draft.scoreToWin,
      maxMatchSec: server.locked?.maxMatchSec || draft.maxMatchSec,
    },
    participants: TEAMS.map((name, seat) => {
      const p = replayMeta?.participants?.[seat];
      return { ...p, seat, displayName: editing ? sideName(seat) : p?.fullName || name, colorHex: sideColor(seat) };
    }),
    track: { step: replayMeta?.track?.step || 2, lastTick: last.tick },
    frames,
    events,
    summary: { score: last.score, winnerId: server.winnerId || replayMeta?.winnerId || null },
  };
}

// A separate team portrait for the Lineup camera. Never move players in match or replay frames.
let lineupTimeline;
function makeLineup(replay) {
  const players = replay.frames[0].players.map((p) => {
    const side = p.team === 0 ? -1 : 1;
    return { ...p, x: 480 + side * (132 - 47 * p.slot), y: 352 + 24 * p.slot,
      a: Math.PI / 2 + side * 0.66, flags: 0, hasBall: false };
  });
  const pose = { tick: 0, t: 0, phase: PHASE.KICKOFF, score: [0, 0], players,
    ball: { x: 480, y: 422, z: 0, owner: -1 } };
  return footballTimeline({ ...replay, touches: [], events: [], track: { step: 2, lastTick: 2 },
    frames: [pose, { ...pose, tick: 2 }] });
}

function rebuildTimeline() {
  const replay = makeReplay();
  if (!replay || replay.frames.length < 1) {
    tl = null;
    return;
  }
  if (replay.frames.length === 1) replay.frames = [replay.frames[0], { ...replay.frames[0], tick: replay.frames[0].tick + 2 }];
  tl = footballTimeline(replay);
  if (editing) lineupTimeline = makeLineup(replay);
}

function initStage() {
  if (scene || problem) return;
  try {
    scene = new FootballStage();
    const cv = scene.canvas;
    cv.style.width = cv.style.height = '100%';
    cv.style.display = 'block';
    ui.liveCanvas.replaceChildren(cv);
    cv.addEventListener('webglcontextlost', () => { problem = true; switchView('tactical'); });
  } catch {
    problem = true;
    say('3D unavailable. Showing the tactical view.');
  }
}

function drawBoard(s, w, h) {
  const c = ui.board;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  const k = Math.min((w - 62) / 960, (h - 120) / 560);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#0e1421';
  g.fillRect(0, 0, w, h);
  g.setTransform(k, 0, 0, k, (w - 960 * k) / 2, (h - 560 * k) / 2 + 33);
  g.fillStyle = '#222e40';
  g.strokeStyle = '#8492a5';
  g.lineWidth = 2;
  g.beginPath();
  for (const [x, y] of [[48, 0], [912, 0], [960, 48], [960, 512], [912, 560], [48, 560], [0, 512], [0, 48]]) g.lineTo(x, y);
  g.closePath();
  g.fill();
  g.stroke();
  g.beginPath(); g.moveTo(480, 0); g.lineTo(480, 560); g.stroke();
  g.beginPath(); g.arc(480, 280, 77, 0, Math.PI * 2); g.stroke();
  for (const t of [0, 1]) {
    g.strokeStyle = COLORS[t][1];
    g.lineWidth = 4;
    g.strokeRect(960 * t, 218, t ? 22 : -22, 124);
    g.beginPath();
    g.arc(960 * t, 280, 119, t ? Math.PI * 0.5 : -Math.PI * 0.5, t ? Math.PI * 1.5 : Math.PI * 0.5);
    g.stroke();
  }
  const assigned = Array.isArray(tl?.replay.roles);
  s.players.forEach((p, i) => {
    g.fillStyle = assigned ? COLORS[p.team][p.slot === 0 ? 0 : 1] : COLORS[p.team][1];
    g.beginPath(); g.arc(p.x, p.y, 16, 0, Math.PI * 2); g.fill();
    g.strokeStyle = p.hasBall ? '#ffe34f' : COLORS[p.team][1];
    g.lineWidth = 3; g.stroke();
    g.fillStyle = (assigned && ((p.team === 0 && p.slot === 0) || (p.team === 1 && p.slot !== 0))) ? '#0a111c' : '#fff';
    g.textBaseline = 'middle'; g.textAlign = 'center'; g.font = 'bold 19px Arial';
    g.fillText(assigned ? String(p.slot + 1) : String(p.slot + 1), p.x, p.y + 1);
    const label = assigned && (p.role === 'keeper' || p.slot === 0) ? 'GK' : (!assigned && p.slot === 0 ? 'No. 1' : '');
    if (label) {
      const ballNear = Math.hypot(p.x - s.ball.x, p.y - s.ball.y) < 36;
      g.font = 'bold 13px Arial'; g.fillStyle = '#fff';
      g.fillText(label, p.x, ballNear ? p.y + 30 : p.y - 27);
    }
    if (inspectIdx === i) {
      g.strokeStyle = '#ffe34f'; g.lineWidth = 2;
      g.beginPath(); g.arc(p.x, p.y, 22, 0, Math.PI * 2); g.stroke();
    }
  });
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(s.ball.x, s.ball.y, 8 + s.ball.z * 0.046, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#0a111c'; g.lineWidth = 2; g.stroke();
}

function describePlayer(s, idx) {
  const ctrl = !watchAgain && server.controllers.find((c) => c.team === s.players[idx].team && c.slots.includes(s.players[idx].slot));
  if (ctrl?.fallback) return 'Strategy error';
  return movementLabel(tl, s, idx, 'en');
}

let lastRows = '';
function teamState(s) {
  const html = TEAMS.map((_, team) => {
    const assigned = Array.isArray(tl?.replay?.roles);
    const rows = ROLES.map((role, slot) => {
      const idx = team * 3 + slot;
      const label = assigned ? role : `No. ${slot + 1}`;
      return `<button class="rplayer ${s.players[idx].hasBall ? 'poss' : ''}" data-inspect="${idx}">${badge(team, slot)}<div class="who"><b>${label}</b></div><span class="move">${esc(describePlayer(s, idx))}</span></button>`;
    }).join('');
    return `<div class="team">${teamCap(team)}${rows}</div>`;
  }).join('');
  if (html !== lastRows) ui.liveRows.innerHTML = lastRows = html;
}

function latestTick() {
  return frames.at(-1)?.tick || 0;
}

function atEnd() {
  return watchAgain ? watchTick >= latestTick() : server.status === 'finished';
}

function announce(label, team, score) {
  const text = team == null ? `${sideName(0)} vs ${sideName(1)}` : sideName(team);
  if (!ui.announcement.hidden && ui.callout.textContent === label && ui.headline.textContent === text && ui.result.textContent === score) return;
  ui.callout.textContent = label;
  ui.headline.className = team == null ? '' : team === 0 ? 'home' : 'away';
  if (team == null) ui.headline.innerHTML = `<span class="home">${esc(sideName(0))}</span> vs <span class="away">${esc(sideName(1))}</span>`;
  else ui.headline.textContent = text;
  ui.result.textContent = score;
  ui.announcement.hidden = false;
}

function drawScore(s) {
  // The server and complete recordings can be ahead of the picture. Only reveal events already on screen.
  const goal = tl.goals.findLast((e) => e.tick <= s.tick);
  const extra = events.find((e) => e.type === 'overtime');
  const overtime = extra ? extra.tick <= s.tick : !watchAgain && server.isOvertime;
  const limit = matchLimit();
  const end = limit + (overtime ? extra?.overtimeSec ?? 60 : 0);
  const whistle = events.findLast((e) => e.tick <= s.tick && FINISH[e.type]);
  const score = whistle?.score || goal?.score || s.score;
  ui.bl.textContent = score[0];
  ui.or.textContent = score[1];
  ui.time.textContent = `${overtime ? 'OT · ' : ''}${fmt(s.t)}${limit ? ` / ${fmt(end)}` : ''}`;
  const ev = events.findLast((e) => e.tick <= s.tick);
  const label = ev?.type === 'goal' ? `${ev.golden ? 'Golden goal' : eventLabelEn(ev)} · ${sideName(ev.team)} ${ev.score.join('–')}`
    : ev?.type === 'overtime' ? 'Overtime · Golden goal' : FINISH[ev?.type] || eventLabelEn(ev);
  ui.lastEvent.textContent = ev ? `${fmt(ev.t)}  ·  ${label}` : 'Kickoff';
  if (goal && s.tick - goal.tick < 100 && !atEnd()) {
    announce(goal.golden ? 'Golden goal' : 'Goal!', goal.team, score.join('–'));
  } else if (whistle || atEnd()) {
    const reason = whistle?.type || server.finishReason;
    const winnerId = whistle ? whistle.winnerId : server.winnerId;
    const seat = tl.replay.participants.findIndex((p) => p.id === winnerId);
    const winner = seat >= 0 ? seat : score[0] === score[1] ? null : Number(score[1] > score[0]);
    const label = reason === 'abandoned' ? `${FINISH.abandoned} · No result` : reason === 'overtime_draw'
      ? FINISH[reason] : `${FINISH[reason] || 'Full time'} · ${winner == null ? 'Draw' : 'Winner'}`;
    announce(label, reason === 'abandoned' ? null : winner, score.join('–'));
  } else ui.announcement.hidden = true;
}

function draw(force = false) {
  if (!tl) return;
  const dpr = Math.min(devicePixelRatio || 1, 1.5, 1620 / ui.pitch.clientWidth);
  const w = Math.floor(ui.pitch.clientWidth * dpr);
  const h = Math.floor(ui.pitch.clientHeight * dpr);
  const tick = watchAgain ? watchTick : Math.max(tl.frames[0].tick, renderTick);
  let s;
  if (view === 'tactical' || problem || editing && view !== 'lineup' && view !== 'broadcast' && view !== 'close') {
    s = sampleFootball(tl, tick);
    drawBoard(s, w, h);
  } else {
    try {
      initStage();
      const portrait = editing && view === 'lineup';
      s = scene.render(portrait ? lineupTimeline : tl, portrait ? 0 : tick, { mode: view }, w, h);
    } catch (err) {
      problem = true;
      console.warn('Using the tactical view', err);
      switchView('tactical');
      return;
    }
  }
  if (!editing) {
    drawScore(s);
    teamState(s);
    document.documentElement.dataset.game = JSON.stringify({ tick: s.tick, score: [+ui.bl.textContent, +ui.or.textContent], over: atEnd(), ball: [s.ball.x, s.ball.y] });
  }
  if (inspectIdx != null && tl) {
    const p = s.players[inspectIdx];
    const ctrl = !watchAgain && server.controllers.find((c) => c.team === p.team && c.slots.includes(p.slot));
    ui.inspect.hidden = false;
    const role = Array.isArray(tl.replay.roles) ? `${ROLES[p.slot]}${p.slot === 0 ? ' · GK' : ''}` : `No. ${p.slot + 1}`;
    ui.inspect.textContent = `${sideName(p.team)} ${role} · ${describePlayer(s, inspectIdx)}${ctrl ? ` · ${ctrl.latencyMs ?? '—'} ms · ${ctrl.calls} local decisions` : ''}`;
  }
  if (!force) return s;
  return s;
}

function switchView(key) {
  const options = editing ? LOBBY : CAMERAS;
  if (!(key in options) && key !== 'tactical') return;
  if (!editing && problem) key = 'tactical';
  view = key;
  ui.views.innerHTML = Object.entries(options).map(([id, label], i) => `<button data-cam="${id}" aria-pressed="${key === id}" title="${label}${editing ? '' : ` (${i + 1})`}">${label}</button>`).join('');
  ui.art.hidden = true;
  ui.posterTitle.hidden = !editing;
  ui.compactBrand.hidden = editing;
  document.body.classList.toggle('finished', !editing && atEnd());
  matchup();
  ui.key.hidden = !editing;
  ui.events.hidden = editing;
  ui.skip.hidden = editing || !watchAgain || atEnd();
  ui.board.hidden = !(view === 'tactical' || problem);
  ui.liveCanvas.hidden = view === 'tactical' || problem;
  ui.fPlay.hidden = editing;
  ui.fCamera.hidden = editing;
  draw(true);
}

function setupPanel() {
  editing = true;
  delete document.documentElement.dataset.game;
  watchAgain = watchRunning = false;
  inspectIdx = null;
  ui.inspect.hidden = ui.announcement.hidden = true;
  ui.paused.hidden = true;
  ui.setup.hidden = false;
  ui.runpanel.hidden = true;
  ui.cancel.hidden = server.status !== 'rematch';
  ui.remind.hidden = server.status !== 'rematch';
  if (server.status === 'rematch') {
    const previous = FINISH[server.finishReason] || 'Paused';
    ui.remind.textContent = `${previous} · ${server.score.join('–')}. Confirm to start a new game at 0–0.`;
  }
  ui.goals.value = String(draft.scoreToWin);
  ui.duration.value = String(draft.maxMatchSec || 60);

  ui.title.textContent = server.status === 'rematch' ? 'Rematch setup' : 'Match setup';
  ui.phase.textContent = server.status === 'rematch' ? 'New game' : 'Pre-match';
  ui.phase.classList.remove('run');
  ui.topname.textContent = server.status === 'rematch' ? 'NEXT LINEUP' : 'THE LINEUP';
  ui.topsub.textContent = 'COURT 03   /   NIGHT SESSION';
  ui.start.disabled = !live || !server.hasStrategies;
  ui.start.textContent = server.status === 'rematch' ? 'Start rematch' : 'Kick off';
  ui.hints.textContent = 'F   Fullscreen';
  showSource();
  if (!server.hasStrategies && live) say('Kickoff stays unavailable until generated strategies are loaded.');
  buildTeams();
  rebuildTimeline();
  switchView('lineup');
}

function runPanel() {
  if (editing) {
    editing = false;
    rebuildTimeline();
  }
  ui.setup.hidden = true;
  ui.runpanel.hidden = false;
  ui.title.textContent = 'On the pitch';
  showSource();
  ui.locktext.textContent = watchAgain ? 'Recorded play' : 'Lineup locked';
  ui.win.textContent = lockedRules(server.locked || draft);
  const finished = atEnd();
  const running = watchAgain ? watchRunning : server.status === 'running';
  const finishLabel = FINISH[server.finishReason] || 'Full time';
  ui.phase.classList.toggle('run', running);
  ui.phase.textContent = finished ? finishLabel : !running ? 'Paused' : watchAgain ? 'Replay' : 'In play';
  ui.topname.textContent = finished ? 'FINAL SCORE' : 'MATCH';
  ui.topsub.textContent = watchAgain ? 'RECORDED PLAY' : 'GENERATED STRATEGY';
  ui.paused.hidden = running || finished;
  ui.paused.textContent = watchAgain ? 'Recording paused' : 'Paused';
  ui.toggle.textContent = finished ? 'Watch again' : running ? 'Pause' : 'Resume';
  ui.fPlay.textContent = ui.toggle.textContent;
  ui.help.textContent = finished ? `${finishLabel} · ${server.score.join('–')}. Watch again from kickoff.`
    : watchAgain ? 'Recorded match. Pause or jump to the next goal.'
      : server.pauseReason || 'Choose Rematch to change the lineup. A tie goes to 60 seconds of golden goal overtime.';
  ui.hints.textContent = 'Space   Play / Pause    ·    1–3   Camera    ·    F   Fullscreen';
  ui.again.hidden = staticMode && !live;
  ui.again.textContent = staticMode ? 'Back to venue' : 'Rematch';
  switchView(view in CAMERAS ? view : 'broadcast');
}

function applyState(next) {
  const prevMatch = server.matchId;
  server = { ...server, ...next };
  if (next.draft && (server.status === 'setup' || server.status === 'rematch')) draft = clone(next.draft);
  else if (next.locked) draft = clone(next.locked);
  const snap = next.snapshot;
  if (snap) {
    server.isOvertime = snap.isOvertime;
    if (snap.matchId !== prevMatch) {
      frames = [];
      events = [];
      touches = [];
      renderTick = 0;
      watchAgain = watchRunning = false;
    }
    if (snap.replay) replayMeta = snap.replay;
    if (Array.isArray(snap.frames)) {
      frames = snap.frames.slice();
      events = (snap.events || []).slice();
      touches = snap.touches || [];
    }
    rebuildTimeline();
    if (server.status === 'finished' || server.status === 'paused') renderTick = latestTick();
    else if (!renderTick) renderTick = Math.max(0, latestTick() - BUFFER_TICKS);
  }
  if (server.status === 'setup' || server.status === 'rematch') setupPanel();
  else runPanel();
}

function applyDelta(delta) {
  if (!delta || (server.matchId && delta.matchId && delta.matchId !== server.matchId && delta.matchId !== 'preview')) return;
  const seen = new Set(frames.map((f) => f.tick));
  for (const frame of delta.frames || []) if (!seen.has(frame.tick)) frames.push(frame);
  frames.sort((a, b) => a.tick - b.tick);
  const evSeen = new Set(events.map((e) => `${e.tick}:${e.type}:${e.playerId || ''}`));
  for (const ev of delta.events || []) {
    const key = `${ev.tick}:${ev.type}:${ev.playerId || ''}`;
    if (!evSeen.has(key)) events.push(ev);
  }
  if (delta.touches) touches = delta.touches;
  if (delta.score) server.score = delta.score;
  server.isOvertime = delta.isOvertime;
  if (delta.controllers) {
    server.controllers = delta.controllers;
    if (ui.usage.open) renderUsage();
  }
  if (server.status === 'finished') renderTick = latestTick();
  rebuildTimeline();
}

async function control(action, extra = {}) {
  if (busy) return null;
  busy = true;
  try {
    const body = { action, requestId: rid(), revision: server.revision, matchId: server.matchId, ...extra };
    const res = await fetch('/api/live/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (json.error === 'revision_conflict' && json.state) applyState(json.state);
    else if (!json.ok) say(safeError(json.error));
    else if (json.revision != null) server.revision = json.revision;
    return json;
  } catch {
    say('The match server did not respond.');
    return null;
  } finally {
    busy = false;
  }
}

function safeError(code) {
  return ({
    missing_strategy: 'Kickoff stays unavailable until generated strategies are loaded.',
    strategy_init_failed: 'A generated strategy failed to start in the sandbox.',
    kickoff_locked: 'The lineup is locked. Choose Rematch to change control.',
    resume_locked: 'Resume is only available from a paused match.',
    rematch_unavailable: 'Rematch is not available yet.',
    no_rematch_setup: 'There is no rematch setup to confirm.',
    match_mismatch: 'This rematch belongs to a different match.',
    unknown_model: 'That model is not configured on the server.',
    invalid_assignment: 'Choose a model for each team.',
    invalid_score_target: 'Choose first to 2, first to 5, or first to 10.',
    invalid_match_time: 'Choose 1 min, 3 min, or 5 min.',
    revision_conflict: 'The match changed in another tab. The current state was reloaded.',

    missing_request_id: 'Every control request needs a request id.',
    missing_revision: 'Every control request needs the current match revision.',
    origin_rejected: 'This control request did not come from the local venue.',
  })[code] || 'The server rejected that action.';
}

function connect() {
  source = new EventSource('/api/live/events');
  source.addEventListener('state', (e) => applyState(JSON.parse(e.data)));
  source.addEventListener('delta', (e) => applyDelta(JSON.parse(e.data)));
  source.addEventListener('status', (e) => {
    server = { ...server, ...JSON.parse(e.data) };
    if (server.status === 'finished') renderTick = latestTick();
    if (!editing) runPanel();
  });
  source.onerror = () => { if (!staticMode) say('Reconnecting to the match server.'); };
}

function unavailable() {
  ui.modeNote.textContent = 'Unavailable';
  ui.start.disabled = true;
  ui.setup.hidden = true;
  ui.phase.hidden = true;
  ui.title.textContent = 'Recording not found';
  ui.disclaimer.innerHTML = '<a href="./">Return to the football venue</a>';
}

function playRecording(replay) {
  const full = decodeFootballReplay(replay);
  if (!full?.frames?.length) return unavailable();
  // A live stream must not append new frames to a historical match.
  source?.close();
  staticMode = true;
  replayMeta = full;
  frames = full.frames;
  events = full.events || [];
  touches = full.touches || [];
  watchAgain = watchRunning = true;
  watchTick = frames[0].tick;
  inspectIdx = null;
  ui.inspect.hidden = true;
  server.status = 'finished';
  server.controllers = [];
  server.finishReason = full.summary?.finishReason || events.findLast((e) => FINISH[e.type])?.type || 'full_time';
  server.winnerId = full.summary?.winnerId;
  server.score = full.meta.score;
  server.locked = { scoreToWin: full.meta.scoreToWin, maxMatchSec: full.meta.maxMatchSec };
  rebuildTimeline();
  runPanel();
}

// The demo is the only static recording; any other deep link has nothing to open.
async function loadStaticReplay(wanted) {
  if (wanted && wanted !== 'demo') return unavailable();
  const replay = await fetch('./data/demo/match.replay.json').then((r) => r.json()).catch(() => null);
  if (!replay) return unavailable();
  playRecording(replay);
}

function loop(now) {
  const dt = Math.max(0, Math.min(0.15, (now - lastFrame) / 1000));
  lastFrame = now;
  if (watchAgain && watchRunning && tl) {
    watchTick = Math.min(tl.frames.at(-1).tick, watchTick + dt * 60);
    if (watchTick >= tl.frames.at(-1).tick) {
      watchRunning = false;
      runPanel();
    }
  } else if (!watchAgain && server.status === 'running') {
    const latest = latestTick();
    const target = Math.max(tl?.frames[0].tick || 0, latest - BUFFER_TICKS);
    if (!renderTick) renderTick = target;
    else {
      renderTick = Math.min(target, renderTick + dt * 60);
      if (target - renderTick > 18) renderTick = target;
    }
  }
  draw();
  request = requestAnimationFrame(loop);
}

async function boot() {
  const params = new URLSearchParams(location.search);
  if (params.has('game') && params.get('game') !== 'street-football-3v3') return unavailable();
  const wanted = params.get('replay') || params.get('match');
  if (!document.documentElement.hasAttribute('data-recordings-only') && !wanted && params.get('preview') !== 'demo') {
    const state = await fetch('/api/live/state', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).catch(() => null);
    if (state) {
      live = true;
      applyState(state);
      connect();
    }
  }
  if (!live) await loadStaticReplay(wanted);
  lastFrame = performance.now();
  requestAnimationFrame(loop);
}

ui.teams.addEventListener('change', (e) => {
  if (!editing || e.target.tagName !== 'SELECT') return;
  draft.assignments.team[Number(e.target.dataset.side)] = e.target.value;
  showSource();
  matchup();
  rebuildTimeline();
});
ui.goals.onchange = () => { if (editing) draft.scoreToWin = Number(ui.goals.value); };
ui.duration.onchange = () => { if (editing) draft.maxMatchSec = Number(ui.duration.value); };

ui.views.onclick = (e) => { if (e.target.closest('button')) switchView(e.target.closest('button').dataset.cam); };
ui.liveRows.addEventListener('click', (e) => {
  const row = e.target.closest('[data-inspect]');
  if (row) inspectIdx = Number(row.dataset.inspect);
});
ui.board.addEventListener('click', (e) => {
  if (!tl) return;
  const rect = ui.board.getBoundingClientRect();
  const s = sampleFootball(tl, watchAgain ? watchTick : renderTick);
  const k = Math.min((ui.board.width - 62) / 960, (ui.board.height - 120) / 560);
  const x = ((e.clientX - rect.left) * (ui.board.width / rect.width) - (ui.board.width - 960 * k) / 2) / k;
  const y = ((e.clientY - rect.top) * (ui.board.height / rect.height) - ((ui.board.height - 560 * k) / 2 + 33)) / k;
  let best = 0;
  let dist = Infinity;
  s.players.forEach((p, i) => {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < dist) { dist = d; best = i; }
  });
  if (dist < 28) inspectIdx = best;
});

ui.start.onclick = async () => {
  if (!editing || ui.start.disabled) return;
  const config = currentConfig();
  const result = server.status === 'rematch'
    ? await control('startRematch', { config, matchId: server.matchId })
    : await control('kickoff', { config });
  if (result?.ok) window.scrollTo(0, 0);
};
ui.cancel.onclick = async () => { if (server.status === 'rematch') await control('cancelRematch'); };
ui.again.onclick = async () => {
  if (staticMode) return location.reload();
  if ((await control('rematch'))?.ok) window.scrollTo(0, 0);
};
ui.toggle.onclick = async () => {
  if (watchAgain || server.status === 'finished') {
    if (atEnd()) watchTick = frames[0].tick;
    watchAgain = true;
    watchRunning = !watchRunning;
    runPanel();
    return;
  }
  if (server.status === 'running') await control('pause');
  else if (server.status === 'paused') await control('resume');
};
ui.fPlay.onclick = () => ui.toggle.click();
ui.skip.onclick = () => {
  if (!watchAgain) return;
  const next = tl.goals.find((e) => e.tick > watchTick);
  watchTick = next?.tick ?? latestTick();
  if (atEnd()) watchRunning = false;
  runPanel();
};
ui.historyBtn.onclick = async () => {
  const liveHistory = live ? await fetch('/api/live/history').then((r) => r.json()).catch(() => ({})) : {};
  const rows = [];
  for (const m of liveHistory.history || []) {
    const label = m.source === 'evaluation' ? 'Evaluation' : m.source === 'historical-demo' ? 'Historical demo' : 'Recorded match';
    const names = m.participants?.map((p) => p.fullName).join(' vs ');
    rows.push(`<div class="histrow"><span>${label} · ${esc(names || m.matchId)}</span><button data-live="${esc(m.matchId)}">Open</button></div>`);
  }
  rows.push(`<div class="histrow"><span>${DEMO} · Not an official benchmark</span><a href="./?preview=demo">Open</a></div>`);
  ui.historyList.innerHTML = rows.join('');
  ui.history.showModal();
};
ui.historyList.addEventListener('click', async (e) => {
  const id = e.target.dataset?.live;
  if (!id) return;
  const rec = await fetch(`/api/live/replay?matchId=${encodeURIComponent(id)}`).then((r) => r.json()).catch(() => null);
  ui.history.close();
  if (!rec?.replay && !rec?.frames && !rec?.track) return say('Recording not found.');
  playRecording(rec.replay || rec);
});
function renderUsage() {
  ui.usageList.innerHTML = (server.controllers || []).map((c) => `<div class="histrow"><span>${TEAMS[c.team]} · ${esc(modelLabel(c.model))}</span><span>${esc(c.calls)} decisions · ${esc(c.errors ?? 0)} errors · ${esc(c.latencyMs ?? '—')} ms</span></div>`).join('') || `<p>${watchAgain ? 'No live decisions during playback.' : 'No strategy decisions yet.'}</p>`;
}
ui.usageBtn.onclick = () => {
  renderUsage();
  ui.usage.showModal();
};
ui.closeHistory.onclick = () => ui.history.close();
ui.closeUsage.onclick = () => ui.usage.close();
ui.rulesBtn.onclick = () => ui.guide.showModal();
ui.closeGuide.onclick = () => ui.guide.close();
async function full() {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await ui.frame.requestFullscreen(); }
  catch { say('Fullscreen is unavailable in this window.'); }
}
ui.full.onclick = full;
ui.fExit.onclick = full;
ui.fCamera.onclick = () => {
  const keys = Object.keys(CAMERAS);
  switchView(keys[(keys.indexOf(view) + 1) % keys.length]);
};
document.addEventListener('keydown', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (ui.guide.open || ui.history.open || ui.usage.open || e.altKey || e.metaKey || e.ctrlKey || e.repeat || target?.matches('select,input,textarea')) return;
  if (e.key === ' ' && !editing && !target?.closest('button')) { e.preventDefault(); ui.toggle.click(); }
  if (e.key.toLowerCase() === 'f') full();
  if (!editing && ['1', '2', '3'].includes(e.key)) switchView(Object.keys(CAMERAS)[Number(e.key) - 1]);
  if (editing && server.status === 'rematch' && e.key === 'Escape' && !document.fullscreenElement) ui.cancel.click();
});
new ResizeObserver(() => draw(true)).observe(ui.pitch);
boot();
