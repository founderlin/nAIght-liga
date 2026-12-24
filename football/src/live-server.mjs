#!/usr/bin/env node
// nAIght-liga runs generated JavaScript strategies locally on every tick.
//
//   node football/src/live-server.mjs --port 4175

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FLAG, PHASE } from '../../broadcast/player/football-replay.mjs';
import { ARENA_CONFIG, FootballMatchEngine, LIVE_RULES, RUNTIME_ERROR_LIMIT, idleTeamDecision, matchConfig, nextFaultRun } from './physics.mjs';
import { BotSandboxPool } from './sandbox.mjs';
import { historicalDemo, loadEvaluation, participantsFor, TEAMS } from './strategies.mjs';
import { OFFICIAL_SANDBOX, sha256 } from './match-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');
const ARCHIVE_DIR = path.join(REPO_ROOT, 'football/replays/live');


loadEnvFile(path.join(REPO_ROOT, '.env'));

const PORT_ARG = process.argv.indexOf('--port');
const PORT = PORT_ARG >= 0 ? Number(process.argv[PORT_ARG + 1]) || 4175 : Number(process.env.LIVE_PORT) || 4175;
const DISCONNECT_PAUSE_MS = 8000;
const MATCH_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SEEN_REQUEST_LIMIT = 256;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] == null) process.env[key] = value;
  }
}

const ROLES = ['keeper', 'midfielder', 'forward'];

function defaultConfig(strategies) {
  const [first, second = first] = strategies;
  return {
    controlMode: 'team', assignments: { team: [first?.id, second?.id] },
    scoreToWin: ARENA_CONFIG.scoreToWin, maxMatchSec: ARENA_CONFIG.maxMatchSec,
  };
}

function validateConfig(input, strategies) {
  const cfg = defaultConfig(strategies);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'invalid_config' };
  if ((input.controlMode != null && input.controlMode !== 'team') || input.assignments?.player) {
    return { ok: false, error: 'invalid_control_mode' };
  }
  try {
    const { scoreToWin, maxMatchSec } = matchConfig(input);
    Object.assign(cfg, { scoreToWin, maxMatchSec });
  } catch (err) { return { ok: false, error: err.message }; }
  if (input.assignments != null) {
    const team = input.assignments.team;
    if (!Array.isArray(team) || team.length !== 2) return { ok: false, error: 'invalid_assignment' };
    if (team.some((id) => !strategies.some((s) => s.id === id))) return { ok: false, error: 'unknown_model' };
    cfg.assignments.team = [...team];
  }
  return { ok: true, config: cfg };
}

function emptyController(partial) {
  return {
    status: 'idle',
    calls: 0,
    latencyMs: null,
    errors: 0,
    consecutiveErrors: 0,
    fallback: false,
    errorCode: null,
    ...partial,
  };
}

export class LiveMatchController {
  constructor({ archiveDir = ARCHIVE_DIR, botsDir } = {}) {
    const roster = botsDir == null ? historicalDemo() : loadEvaluation(botsDir);
    this.archiveDir = archiveDir;
    this.mode = roster.mode;
    this.strategies = roster.strategies;
    this.controlQueue = Promise.resolve();
    this.strategyById = new Map(this.strategies.map((bot) => [bot.id, bot]));
    this.clients = new Set();
    this.revision = 0;
    this.seenRequests = new Map();
    this.draft = defaultConfig(this.strategies);
    this.locked = null;
    this.status = 'setup';
    this.matchId = null;
    this.history = [];
    this.disconnectTimer = null;
    this.physicsTimer = null;
    this.streamTimer = null;
    this.physicsBusy = false;
    this.feed = [];
    this.pool = null;
    this.preview();
  }

  hasStrategies() {
    return this.strategies.length >= 1;
  }

  preview() {
    this.engine = new FootballMatchEngine({
      seed: 20261223,
      participants: this.hasStrategies() ? participantsFor(this.draft.assignments.team.map((id) => this.strategyById.get(id))) : TEAMS,
      matchId: 'preview',
      tournamentId: 'night_league',
      config: matchConfig(this.draft),
      rulesVersion: LIVE_RULES,
    });
    this.controllers = [];
    this.resetTracking();
  }

  resetTracking() {
    this.frames = [];
    this.lastEventIdx = 0;
    this.lastBroadcastTick = -1;
    this.lastBroadcastEvent = 0;
    this.actionLog = [];
    this.pendingDecision = null;
    this.finishReason = null;
    this.pauseReason = null;
    this.feed = [];
    this.recordFrame();
  }

  controllersFor(cfg) {
    const strategies = cfg.assignments.team;
    return [0, 1].map((team) => emptyController({
      id: `team-${team}`,
      team,
      slots: [0, 1, 2],
      model: strategies[team],
    }));
  }

  async closePool() {
    if (!this.pool) return;
    const pool = this.pool;
    this.pool = null;
    await pool.closeAll();
  }

  async startMatch(cfg, { rematch = false } = {}) {
    const bots = cfg.assignments.team.map((id) => this.strategyById.get(id));
    const engine = new FootballMatchEngine({
      seed: (Date.now() & 0x7fffffff) || 20261223,
      participants: participantsFor(bots),
      matchId: `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      tournamentId: 'night_league', config: matchConfig(cfg), rulesVersion: LIVE_RULES,
    });
    const pool = new BotSandboxPool(
      engine.participants.map(({ id }, i) => ({ id, sourceCode: bots[i].sourceCode })),
      engine.getStaticConfig(), OFFICIAL_SANDBOX,
    );
    // Do not archive, close, or mutate a paused game until both new workers are ready.
    try {
      const errors = await pool.initAll();
      if (Object.keys(errors).length) throw new Error('strategy_init_failed');
    } catch (err) {
      await pool.closeAll();
      throw err;
    }
    if (rematch && !this.engine.finished) this.archiveMatch('abandoned');
    await this.closePool();
    this.locked = cfg;
    this.draft = structuredClone(cfg);
    this.matchId = engine.matchId;
    this.engine = engine;
    this.pool = pool;
    this.controllers = this.controllersFor(cfg);
    this.status = 'running';
    this.resetTracking();
    this.ensureLoops();
    this.pushFeed('system', rematch ? 'Rematch started at 0–0.' : 'Kickoff.');
  }

  remember(requestId, result) {
    if (requestId) {
      this.seenRequests.set(requestId, result);
      if (this.seenRequests.size > SEEN_REQUEST_LIMIT) {
        this.seenRequests.delete(this.seenRequests.keys().next().value);
      }
    }
    return result;
  }

  reject(error, extra = {}) {
    return { ok: false, error, revision: this.revision, ...extra };
  }

  matchSource() {
    if (!this.matchId || this.matchId === 'preview') return 'preview';
    return this.mode;
  }

  matchFinishReason() {
    return this.engine.finishReason;
  }

  control(body = {}) {
    // Revision and request-id checks must run inside the same queue as initialization.
    const pending = this.controlQueue.then(() => this.applyControl(body));
    this.controlQueue = pending.catch(() => {});
    return pending;
  }

  async applyControl(body) {
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    if (!requestId) return this.reject('missing_request_id');
    if (this.seenRequests.has(requestId)) return this.seenRequests.get(requestId);
    if (body.revision == null || Number(body.revision) !== this.revision) {
      return this.reject(body.revision == null ? 'missing_revision' : 'revision_conflict', { state: this.getFullState() });
    }
    const action = body.action;
    let result;
    if (action === 'kickoff') result = await this.kickoff(body);
    else if (action === 'pause') result = this.pause();
    else if (action === 'resume') result = this.resume();
    else if (action === 'rematch') result = this.beginRematch();
    else if (action === 'cancelRematch') result = this.cancelRematch();
    else if (action === 'startRematch') result = await this.startRematch(body);
    else result = this.reject('unknown_action');
    if (result.ok) {
      this.revision += 1;
      this.broadcast('state', this.getFullState());
    }
    result.revision = this.revision;
    return this.remember(requestId, result);
  }

  async kickoff(body) {
    if (this.status !== 'setup') return this.reject('kickoff_locked');
    if (!this.hasStrategies()) return this.reject('missing_strategy');
    const checked = validateConfig(body.config || this.draft, this.strategies);
    if (!checked.ok) return this.reject(checked.error);
    try {
      await this.startMatch(checked.config);
    } catch {
      return this.reject('strategy_init_failed');
    }
    return { ok: true, matchId: this.matchId };
  }

  pause(reason = 'Paused. The generated strategies stop deciding.') {
    if (this.status !== 'running') return { ok: true };
    this.status = 'paused';
    this.pauseReason = reason;
    this.pushFeed('system', reason);
    this.broadcast('status', this.getStatusPayload());
    return { ok: true };
  }

  resume() {
    if (this.status !== 'paused') return this.reject('resume_locked');
    if (!this.hasStrategies()) return this.reject('missing_strategy');
    this.status = 'running';
    this.pauseReason = null;
    this.ensureLoops();
    this.pushFeed('system', 'Resumed.');
    this.broadcast('status', this.getStatusPayload());
    return { ok: true };
  }

  beginRematch() {
    if (!['running', 'paused', 'finished'].includes(this.status)) return this.reject('rematch_unavailable');
    if (this.status === 'running') this.pause();
    this.status = 'rematch';
    this.broadcast('state', this.getFullState());
    return { ok: true };
  }

  cancelRematch() {
    if (this.status !== 'rematch') return this.reject('no_rematch_setup');
    this.status = this.engine.finished ? 'finished' : 'paused';
    this.broadcast('state', this.getFullState());
    return { ok: true };
  }

  async startRematch(body) {
    if (this.status !== 'rematch') return this.reject('no_rematch_setup');
    if (!this.hasStrategies()) return this.reject('missing_strategy');
    if (!body.matchId || body.matchId !== this.matchId) return this.reject('match_mismatch');
    const checked = validateConfig(body.config || this.draft, this.strategies);
    if (!checked.ok) return this.reject(checked.error);
    try {
      await this.startMatch(checked.config, { rematch: true });
    } catch {
      return this.reject('strategy_init_failed');
    }
    return { ok: true, matchId: this.matchId };
  }

  noteDisconnect() {
    if (this.clients.size > 0 || this.status !== 'running') return;
    clearTimeout(this.disconnectTimer);
    this.disconnectTimer = setTimeout(() => {
      if (this.clients.size === 0 && this.status === 'running') this.pause('Paused after the last viewer disconnected. Reconnect and resume.');
    }, DISCONNECT_PAUSE_MS);
  }

  noteConnect() {
    clearTimeout(this.disconnectTimer);
  }

  ensureLoops() {
    if (!this.physicsTimer) {
      const loop = async () => {
        this.physicsTimer = setTimeout(loop, 16);
        if (this.physicsBusy || this.status !== 'running') return;
        this.physicsBusy = true;
        try {
          await this.tickPhysics();
        } finally {
          this.physicsBusy = false;
        }
      };
      this.physicsTimer = setTimeout(loop, 16);
    }
    if (!this.streamTimer) {
      this.streamTimer = setInterval(() => {
        if (this.clients.size === 0) return;
        if (this.status !== 'running' && this.frames.at(-1)?.tick === this.lastBroadcastTick) return;
        this.broadcast('delta', this.getDeltaPayload());
      }, 50);
    }
  }

  stopLoops() {
    clearTimeout(this.physicsTimer);
    clearInterval(this.streamTimer);
    clearTimeout(this.disconnectTimer);
    this.physicsTimer = null;
    this.streamTimer = null;
  }

  async tickPhysics() {
    if (this.status !== 'running') return;
    const decisions = {};
    if (this.engine.phase === PHASE.LIVE && this.pool) {
      const states = Object.fromEntries(this.engine.participants.map((p) => [p.id, this.engine.buildWorldState(p.id)]));
      const pool = this.pool;
      // A policy may keep internal state. A pause during the worker call must not
      // consume that tick twice when play resumes.
      const results = this.pendingDecision ?? await pool.decideAll(states);
      if (this.pool !== pool) return;
      if (this.status !== 'running') {
        this.pendingDecision = results;
        return;
      }
      this.pendingDecision = null;
      for (const participant of this.engine.participants) {
        const res = results[participant.id] || { decision: idleTeamDecision() };
        decisions[participant.id] = res.decision || idleTeamDecision();
        const ctrl = this.controllers.find((c) => c.team === participant.seat);
        if (ctrl) {
          ctrl.status = res.error || res.tko ? 'error' : 'ready';
          ctrl.errorCode = res.tkoReason || (res.error ? 'strategy_error' : null);
          if (ctrl.errorCode) ctrl.errors += 1;
          ctrl.calls += 1;
          ctrl.latencyMs = typeof res.elapsedMs === 'number' ? Math.round(res.elapsedMs) : 0;
          ctrl.fallback = Boolean(res.error || res.tko || res.strike);
          ctrl.consecutiveErrors = nextFaultRun(ctrl.consecutiveErrors, res);
          // Only official batches can end a match without a result.
          if (this.mode === 'evaluation' && ctrl.consecutiveErrors >= RUNTIME_ERROR_LIMIT) {
            this.engine.abandon(participant.id, 'RUNTIME_ERRORS', { consecutive: ctrl.consecutiveErrors });
          }
        }
        if (res.strike) this.engine._event('cpu_strike', { teamId: participant.id, error: res.error || 'CPU_TIMEOUT' });
        if (res.tko) this.engine.forfeit(participant.id, res.tkoReason || 'CPU_TIMEOUT');
      }
      this.actionLog.push({ tick: this.engine.tick + 1, source: this.mode, teams: this.engine.participants.map((p) => p.id) });
    }
    this.engine.step(decisions);
    if (this.engine.tick % 2 === 0 || this.engine.finished) this.recordFrame();
    this.drainEvents();
    if (this.engine.finished && this.status === 'running') {
      this.status = 'finished';
      this.finishReason = this.matchFinishReason();
      this.archiveMatch(this.finishReason);
      const title = { time_cap: 'Time up', golden_goal: 'Golden goal', overtime_draw: 'Draw after extra time', tko: 'TKO', abandoned: 'Match abandoned' }[this.finishReason] || 'Full time';
      this.pushFeed('system', `${title} ${this.engine.score.join('–')}.${this.finishReason === 'abandoned' ? ' No result.' : ''}`);
      this.broadcast('status', this.getStatusPayload());
    }
  }

  recordFrame() {
    const e = this.engine;
    const owner = e.playerById(e.ball.ownerId);
    this.frames.push({
      tick: e.tick,
      t: r2(e.timeSec),
      phase: e.phase,
      score: [...e.score],
      ball: { x: r1(e.ball.x), y: r1(e.ball.y), z: r1(e.ball.z), owner: owner ? owner.id : null },
      players: e.players.map((p) => {
        const flags = (p.sprinting ? FLAG.SPRINT : 0) | (p.slide > 0 ? FLAG.SLIDE : 0) | (p.down > 0 ? FLAG.DOWN : 0) | (p.stumble > 0 ? FLAG.STUMBLE : 0);
        return {
          id: p.id, team: p.team, slot: p.slot, role: p.role,
          x: r1(p.x), y: r1(p.y), a: r2(p.facing), stamina: r2(p.stamina), flags,
          hasBall: e.ball.ownerId === p.id,
          intent: p.action.intent || '',
        };
      }),
    });
  }

  drainEvents() {
    const evs = this.engine.events;
    while (this.lastEventIdx < evs.length) {
      const ev = evs[this.lastEventIdx++];
      if (ev.type === 'goal') this.pushFeed('goal', `${this.engine.participants[ev.team].displayName} scored (${ev.score.join('–')}).`);
      else if (ev.type === 'overtime') this.pushFeed('system', 'Golden goal · 60s extra time.');
      else if (ev.type === 'save') this.pushFeed('save', 'Save.');
      else if (ev.type === 'steal') this.pushFeed('steal', 'Steal.');
    }
  }

  pushFeed(kind, text) {
    const item = { kind, t: r1(this.engine.timeSec), text };
    this.feed = this.feed || [];
    this.feed.unshift(item);
    if (this.feed.length > 24) this.feed.length = 24;
    this.broadcast('ticker', item);
  }

  publicController(ctrl) {
    return {
      id: ctrl.id,
      team: ctrl.team,
      slots: ctrl.slots,
      model: ctrl.model,
      status: ctrl.status,
      latencyMs: ctrl.latencyMs,
      calls: ctrl.calls,
      fallback: Boolean(ctrl.fallback),
      errors: ctrl.errors,
      consecutiveErrors: ctrl.consecutiveErrors,
      errorCode: ctrl.errorCode,
    };
  }

  getStatusPayload() {
    return {
      status: this.status,
      revision: this.revision,
      matchId: this.matchId,
      hasStrategies: this.hasStrategies(),
      mode: this.mode,
      isOvertime: this.engine.isOvertime,
      models: this.strategies.map(({ id, label, evalMode }) => ({ id, label, evalMode })),
      draft: this.draft,
      locked: this.locked,
      score: this.engine ? [...this.engine.score] : [0, 0],
      winnerId: this.engine?.winnerId || null,
      finishReason: this.finishReason,
      pauseReason: this.pauseReason,
      source: this.matchSource(),
    };
  }

  replayPayload() {
    return {
      schema: 'botstudio.arena-replay/1',
      game: 'street-football-3v3',
      rulesVersion: LIVE_RULES,
      roles: ROLES,
      touches: this.engine.touches.map((t) => [t.tick, t.player, t.foot]),
      meta: {
        matchId: this.matchId || 'preview',
        tournamentId: 'night_league',
        seed: this.engine.seed,
        overtimeSec: this.engine.config.overtimeSec,
        isOvertime: this.engine.isOvertime,
        tickRate: 60,
        arena: { width: 960, height: 560, bevel: 48, goalHalf: 62, goalHeight: 54, goalDepth: 30 },
        score: [...this.engine.score],
        scoreToWin: this.locked?.scoreToWin || this.draft.scoreToWin,
        maxMatchSec: this.locked?.maxMatchSec || this.draft.maxMatchSec,
        source: this.matchSource(),
      },
      participants: this.engine.participants,
      track: { step: 2, lastTick: this.frames.at(-1)?.tick || 0 },
      frames: this.frames,
      events: this.engine.events,
      actionLog: this.actionLog,
      summary: { score: [...this.engine.score], winnerId: this.engine.winnerId, finishReason: this.engine.finishReason },
    };
  }

  getFramePayload() {
    return {
      matchId: this.matchId || 'preview',
      tick: this.engine.tick,
      t: r2(this.engine.timeSec),
      phase: this.engine.phase,
      isOvertime: this.engine.isOvertime,
      score: [...this.engine.score],
      frames: this.frames,
      events: this.engine.events,
      roles: ROLES,
      touches: this.engine.touches.map((t) => [t.tick, t.player, t.foot]),
      replay: this.replayPayload(),
    };
  }

  getDeltaPayload() {
    const frames = this.frames.filter((f) => f.tick > this.lastBroadcastTick);
    const events = this.engine.events.slice(this.lastBroadcastEvent);
    this.lastBroadcastTick = this.frames.at(-1)?.tick ?? this.lastBroadcastTick;
    this.lastBroadcastEvent = this.engine.events.length;
    return {
      matchId: this.matchId || 'preview',
      tick: this.engine.tick,
      t: r2(this.engine.timeSec),
      phase: this.engine.phase,
      isOvertime: this.engine.isOvertime,
      score: [...this.engine.score],
      frames,
      events,
      controllers: this.controllers.map((c) => this.publicController(c)),
      touches: this.engine.touches.map((t) => [t.tick, t.player, t.foot]),
    };
  }

  getFullState() {
    return {
      ...this.getStatusPayload(),
      participants: this.engine.participants,
      controllers: this.controllers.map((c) => this.publicController(c)),
      ticker: this.feed || [],
      snapshot: this.getFramePayload(),
      history: this.history,
    };
  }

  archiveMatch(reason) {
    if (!this.matchId || this.matchId === 'preview' || !this.engine) return null;
    const trajectorySha256 = sha256(`${this.engine.trace.join('\n')}\n${JSON.stringify(this.engine.events)}`);
    const replay = this.engine.exportReplay({ cpuStatsById: this.pool?.getStatsById(), trajectorySha256 });
    replay.summary.finishReason = reason;
    if (reason === 'abandoned') {
      replay.summary.winnerId = null;
      replay.summary.placements.forEach((row) => { row.rank = null; });
      replay.summary.abandoned ??= { reason: 'rematch', teamIds: [] };
    }
    replay.meta = { ...replay.meta, maxMatchSec: this.locked.maxMatchSec, source: this.matchSource() };
    replay.actionLog = this.actionLog;
    const record = {
      matchId: this.matchId,
      finishReason: reason,
      score: [...this.engine.score],
      winnerId: reason === 'abandoned' ? null : this.engine.winnerId,
      locked: this.locked,
      source: this.matchSource(),
      controllers: this.controllers.map((c) => this.publicController(c)),
      actionLog: this.actionLog,
      replay,
      frames: this.frames,
      events: this.engine.events,
    };
    const summary = {
      matchId: record.matchId,
      participants: replay.participants,
      finishReason: reason,
      score: record.score,
      winnerId: record.winnerId,
      controlMode: this.locked?.controlMode,
      source: this.matchSource(),
    };
    this.history = [summary, ...this.history.filter((h) => h.matchId !== summary.matchId)].slice(0, 40);
    try {
      fs.mkdirSync(this.archiveDir, { recursive: true });
      fs.writeFileSync(path.join(this.archiveDir, `${this.matchId}.json`), `${JSON.stringify(record)}\n`);
    } catch {
      this.history = this.history.filter((h) => h.matchId !== this.matchId);
      this.pushFeed('system', 'Could not save this recording to disk.');
    }
    return record;
  }

  readArchive(matchId) {
    if (!MATCH_ID_RE.test(matchId)) return null;
    const live = this.history.find((h) => h.matchId === matchId);
    const archiveRoot = path.resolve(this.archiveDir);
    const file = path.resolve(archiveRoot, `${matchId}.json`);
    if (file !== path.join(archiveRoot, `${matchId}.json`) || !file.startsWith(`${archiveRoot}${path.sep}`)) return null;
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    }
    if (this.matchId === matchId) {
      return {
        matchId,
        finishReason: this.finishReason,
        score: [...this.engine.score],
        locked: this.locked,
        frames: this.frames,
        events: this.engine.events,
        actionLog: this.actionLog,
        source: this.matchSource(),
        replay: this.replayPayload(),
      };
    }
    return live || null;
  }

  broadcast(event, data) {
    if (this.clients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) {
      try { res.write(msg); } catch { this.clients.delete(res); }
    }
  }
}

function hostName(host) {
  return String(host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
}

function isLocalHost(req) {
  const host = hostName(req.headers.host);
  return host === '127.0.0.1' || host === 'localhost';
}

function isLocalOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}

function leftoverSurface(rel) {
  return rel === '/app.mjs' || rel === '/app' || rel.startsWith('/app/') || rel === '/styles.css';
}

export function isPathWithinDirectory(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function createLiveServer({ port = PORT, controller } = {}) {
  const ctrl = controller || new LiveMatchController();
  const server = http.createServer(async (req, res) => {
    if (!isLocalHost(req)) {
      res.writeHead(403);
      res.end('Forbidden');
      return undefined;
    }
    let url;
    let pathname;
    try {
      const rawPath = String(req.url || '/').split('?')[0];
      const rawDecoded = decodeURIComponent(rawPath);
      if (rawDecoded.includes('\0')) throw new URIError('Invalid pathname');
      if (rawDecoded.split('/').includes('..') || rawPath.split('/').includes('..')) {
        res.writeHead(403);
        res.end('Forbidden');
        return undefined;
      }
      url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\0')) throw new URIError('Invalid pathname');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid_request_url' });
    }
    if (url.searchParams.has('game') && url.searchParams.get('game') !== 'street-football-3v3') {
      res.writeHead(404);
      res.end('Game not found');
      return undefined;
    }
    if (url.pathname === '/api/live/state' && req.method === 'GET') {
      return sendJson(res, 200, ctrl.getFullState());
    }
    if (url.pathname === '/api/live/history' && req.method === 'GET') {
      return sendJson(res, 200, { history: ctrl.history });
    }
    if (url.pathname === '/api/live/replay' && req.method === 'GET') {
      const rec = ctrl.readArchive(url.searchParams.get('matchId') || '');
      if (!rec) return sendJson(res, 404, { ok: false, error: 'not_found' });
      return sendJson(res, 200, rec);
    }
    if (url.pathname === '/api/live/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      });
      res.write(`event: state\ndata: ${JSON.stringify(ctrl.getFullState())}\n\n`);
      ctrl.clients.add(res);
      ctrl.noteConnect();
      req.on('close', () => {
        ctrl.clients.delete(res);
        ctrl.noteDisconnect();
      });
      return undefined;
    }
    if (url.pathname === '/api/live/control' && req.method === 'POST') {
      if (!isLocalOrigin(req)) return sendJson(res, 403, { ok: false, error: 'origin_rejected' });
      try {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await ctrl.control(body));
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    let rel = url.pathname === '/' ? '/index.html' : pathname;
    if (rel === '/live.html' || rel === '/live' || rel === '/live.mjs') rel = '/index.html';
    if (rel === '/spectator.html' || rel === '/spectator') rel = '/index.html';
    if (rel === '/football.html' || rel === '/football') rel = '/index.html';
    if (leftoverSurface(rel)) {
      res.writeHead(404);
      res.end('Not found');
      return undefined;
    }
    if (rel.split('/').includes('..')) {
      res.writeHead(403);
      res.end('Forbidden');
      return undefined;
    }
    const fullPath = path.resolve(DOCS_DIR, `.${rel}`);
    if (!isPathWithinDirectory(DOCS_DIR, fullPath)) {
      res.writeHead(403);
      res.end('Forbidden');
      return undefined;
    }
    fs.stat(fullPath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    return undefined;
  });
  return { server, controller: ctrl };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      body += chunk;
      if (body.length > 65536) {
        body = '';
        req.pause();
        fail(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(body ? JSON.parse(body) : {}); } catch (err) { reject(err); }
    });
    req.on('error', fail);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--bots-dir');
  if (index >= 0 && !process.argv[index + 1]) throw new Error('Missing --bots-dir value');
  const controller = new LiveMatchController({ botsDir: index < 0 ? undefined : process.argv[index + 1] });
  const { server } = createLiveServer({ port: PORT, controller });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[live] nAIght-liga listening at http://127.0.0.1:${PORT}/`);
    console.log(`[live] ${controller.mode} strategies=${controller.strategies.map((m) => m.id).join(',') || 'none'}`);
  });
}
