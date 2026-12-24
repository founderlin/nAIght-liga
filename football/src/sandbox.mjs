// Hardened Node 22 Policy Sandbox Manager for 3v3 street football teams.
// Static pre-check + worker_threads isolation + 50ms hard kill + 3-strike TKO.

import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { idleTeamDecision } from './physics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(__dirname, 'sandbox-worker.mjs');

const FORBIDDEN_PATTERNS = [
  { name: 'require()', regex: /\brequire\s*\(/ },
  { name: 'dynamic import()', regex: /\bimport\s*\(/ },
  { name: 'static import', regex: /^\s*import\s+.+\s+from\s+['"]/m },
  { name: 'process access', regex: /\bprocess\b/ },
  { name: 'child_process', regex: /\bchild_process\b/ },
  { name: 'eval()', regex: /\beval\s*\(/ },
  { name: 'Function constructor', regex: /\bnew\s+Function\b|\bFunction\s*\(/ },
  { name: 'constructor.constructor', regex: /\.constructor\s*\.\s*constructor\b|\[\s*['"]constructor['"]\s*\]/ },
  { name: 'SharedArrayBuffer', regex: /\bSharedArrayBuffer\b/ },
  { name: 'WebAssembly', regex: /\bWebAssembly\b/ },
  { name: 'Proxy', regex: /\bnew\s+Proxy\b/ },
];

export function staticCheckBotCode(sourceCode) {
  const stripped = String(sourceCode || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  const violations = [];
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.regex.test(stripped)) {
      violations.push(rule.name);
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  };
}

export class BotSandbox {
  constructor({
    botId,
    sourceCode,
    config,
    vmTimeoutMs = 10,
    hardTimeoutMs = 50,
    softBudgetMs = 2.0,
    maxStrikes = 3,
    skipStaticCheck = false,
  }) {
    this.botId = botId;
    this.sourceCode = sourceCode;
    this.configJson = JSON.stringify(config || {});
    this.vmTimeoutMs = vmTimeoutMs;
    this.hardTimeoutMs = hardTimeoutMs;
    this.softBudgetMs = softBudgetMs;
    this.maxStrikes = maxStrikes;
    this.skipStaticCheck = skipStaticCheck;

    this.worker = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.nextReqId = 1;

    this.cpuSamplesMs = [];
    this.softOverruns = 0;
    this.cpuStrikes = 0;
    this.runtimeErrors = 0;
    this.lastError = null;
    this.tko = false;
    this.tkoReason = null;
    this.telemetryNativeCount = 0;
    this.ticksRun = 0;
    this.closed = false;
  }

  async init() {
    if (!this.skipStaticCheck) {
      const check = staticCheckBotCode(this.sourceCode);
      if (!check.ok) {
        this.tko = true;
        this.tkoReason = `STATIC_POLICY_VIOLATION:${check.violations.join(',')}`;
        this.lastError = this.tkoReason;
        throw new Error(`Team ${this.botId} failed static check: ${check.violations.join(', ')}`);
      }
    }
    await this._spawnWorker();
  }

  async _spawnWorker() {
    if (this.closed) return;
    await this._terminateWorker();

    this.readyPromise = new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_SCRIPT, {
        workerData: {
          botId: this.botId,
          sourceCode: this.sourceCode,
          configJson: this.configJson,
          vmTimeoutMs: this.vmTimeoutMs,
        },
        execArgv: [],
        env: {},
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      });
      this.worker = worker;

      let settled = false;
      const initTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          worker.terminate().catch(() => {});
          reject(new Error(`Team ${this.botId} init timed out after 3000ms`));
        }
      }, 3000);

      worker.on('message', (msg) => {
        if (msg.type === 'ready' && !settled) {
          settled = true;
          clearTimeout(initTimer);
          resolve();
          return;
        }
        if (msg.type === 'init_error' && !settled) {
          settled = true;
          clearTimeout(initTimer);
          reject(new Error(msg.error || 'Team init_error'));
          return;
        }
        if (msg.type === 'decision') {
          const entry = this.pending.get(msg.reqId);
          if (entry) {
            this.pending.delete(msg.reqId);
            entry.resolve(msg);
          }
        }
      });

      worker.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          reject(err);
        }
        for (const [, entry] of this.pending) {
          entry.reject(err);
        }
        this.pending.clear();
      });

      worker.on('exit', (code) => {
        if (!settled && code !== 0) {
          settled = true;
          clearTimeout(initTimer);
          reject(new Error(`Team ${this.botId} worker exited with code ${code}`));
        }
        for (const [, entry] of this.pending) {
          entry.reject(new Error(`Worker exited (${code})`));
        }
        this.pending.clear();
      });
    });

    await this.readyPromise;
  }

  async _terminateWorker() {
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      for (const [, entry] of this.pending) {
        entry.reject(new Error('Worker terminated'));
      }
      this.pending.clear();
      try {
        await w.terminate();
      } catch {
        // Ignore termination errors
      }
    }
  }

  async decide(worldState, { retried = false } = {}) {
    if (this.tko || this.closed) {
      return {
        decision: idleTeamDecision(),
        tko: this.tko,
        tkoReason: this.tkoReason,
        strike: false,
        elapsedMs: 0,
      };
    }

    if (!this.worker) {
      try {
        await this._spawnWorker();
      } catch (err) {
        this.cpuStrikes = this.maxStrikes;
        this.tko = true;
        this.tkoReason = 'RESPAWN_FAILED';
        this.lastError = err instanceof Error ? err.message : String(err);
        return {
          decision: idleTeamDecision(),
          tko: true,
          tkoReason: this.tkoReason,
          strike: true,
          elapsedMs: 0,
        };
      }
    }

    const reqId = this.nextReqId++;
    const stateJson = JSON.stringify(worldState);
    // Live states always carry a boolean overtime flag; a state without one skips action validation.
    const validateActions = typeof worldState?.isOvertime === 'boolean';
    const startWall = performance.now();

    const workerPromise = new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.worker.postMessage({ type: 'decide', reqId, stateJson, validateActions });
    });

    let hardTimer;
    const timeoutPromise = new Promise((_, reject) => {
      hardTimer = setTimeout(() => {
        reject(new Error('HARD_TIMEOUT'));
      }, this.hardTimeoutMs);
    });

    try {
      const res = await Promise.race([workerPromise, timeoutPromise]);
      clearTimeout(hardTimer);
      this.ticksRun++;

      const elapsedMs = typeof res.elapsedMs === 'number' ? res.elapsedMs : performance.now() - startWall;
      this.cpuSamplesMs.push(elapsedMs);
      if (elapsedMs > this.softBudgetMs) this.softOverruns++;

      if (!res.ok) {
        this.runtimeErrors++;
        this.lastError = res.error || 'Runtime error';
        if (validateActions ? res.timedOut : /timed out/i.test(this.lastError)) {
          this.cpuStrikes++;
          if (this.cpuStrikes >= this.maxStrikes) {
            this.tko = true;
            this.tkoReason = 'CPU_TIMEOUT';
            await this._terminateWorker();
          }
          return {
            decision: idleTeamDecision(),
            tko: this.tko,
            tkoReason: this.tkoReason,
            strike: true,
            error: this.lastError,
            elapsedMs,
          };
        }
        return {
          // Retain any usable slots after sanitization; thrown exceptions still idle.
          decision: res.decision,
          tko: false,
          strike: false,
          error: this.lastError,
          elapsedMs,
        };
      }

      return {
        decision: res.decision,
        tko: false,
        strike: false,
        elapsedMs,
      };
    } catch (err) {
      clearTimeout(hardTimer);
      this.pending.delete(reqId);
      const elapsedMs = performance.now() - startWall;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.lastError = errMsg;

      await this._terminateWorker();
      // A wall-clock hard timeout under machine load is not a bot decision.
      // Retry the same tick once before counting a strike, so published hashes stay stable.
      if (errMsg === 'HARD_TIMEOUT' && !retried && !this.closed) {
        return this.decide(worldState, { retried: true });
      }
      this.cpuStrikes++;
      const isOom = /heap|memory|oom/i.test(errMsg);
      if (this.cpuStrikes >= this.maxStrikes || isOom) {
        this.tko = true;
        this.tkoReason = isOom ? 'OOM' : 'CPU_TIMEOUT';
      }
      return {
        decision: idleTeamDecision(),
        tko: this.tko,
        tkoReason: this.tkoReason,
        strike: true,
        error: errMsg,
        elapsedMs,
      };
    }
  }

  getStats() {
    const samples = this.cpuSamplesMs;
    let avgCpuMs = 0;
    let p99CpuMs = 0;
    if (samples.length > 0) {
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i];
      avgCpuMs = sum / samples.length;
      const sorted = [...samples].sort((a, b) => a - b);
      const p99Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99));
      p99CpuMs = sorted[p99Idx];
    }
    return {
      botId: this.botId,
      ticksRun: this.ticksRun,
      avgCpuMs: Math.round(avgCpuMs * 1000) / 1000,
      p99CpuMs: Math.round(p99CpuMs * 1000) / 1000,
      softOverruns: this.softOverruns,
      cpuStrikes: this.cpuStrikes,
      runtimeErrors: this.runtimeErrors,
      lastError: this.lastError,
      tko: this.tko,
      tkoReason: this.tkoReason,
      telemetryNative: this.telemetryNativeCount > 0,
    };
  }

  async close() {
    this.closed = true;
    await this._terminateWorker();
  }
}

export class BotSandboxPool {
  constructor(bots, config, options = {}) {
    this.sandboxes = new Map();
    for (const bot of bots) {
      this.sandboxes.set(
        bot.id,
        new BotSandbox({
          botId: bot.id,
          sourceCode: bot.sourceCode,
          config,
          ...options,
        })
      );
    }
  }

  async initAll() {
    const errors = {};
    await Promise.all(
      [...this.sandboxes.entries()].map(async ([id, sb]) => {
        try {
          await sb.init();
        } catch (err) {
          errors[id] = err instanceof Error ? err.message : String(err);
        }
      })
    );
    return errors;
  }

  async decideAll(worldStatesById) {
    const entries = Object.entries(worldStatesById);
    const results = await Promise.all(
      entries.map(async ([id, state]) => {
        const sb = this.sandboxes.get(id);
        if (!sb) {
          return [id, { decision: idleTeamDecision(), tko: false, strike: false, elapsedMs: 0 }];
        }
        const res = await sb.decide(state);
        return [id, res];
      })
    );
    return Object.fromEntries(results);
  }

  getStatsById() {
    const out = {};
    for (const [id, sb] of this.sandboxes.entries()) {
      out[id] = sb.getStats();
    }
    return out;
  }

  async closeAll() {
    await Promise.all([...this.sandboxes.values()].map((sb) => sb.close()));
  }
}
