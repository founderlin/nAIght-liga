// Hardened Sandbox Worker for Node 22 worker_threads (street-football-3v3 teams)
// Runs untrusted team code inside vm.createContext with strings/wasm codegen disabled.

import { parentPort, workerData } from 'node:worker_threads';
import vm from 'node:vm';

import { idleTeamDecision, sanitizeTeamDecision } from './physics.mjs';

const VM_TIMEOUT_MS = Number(workerData?.vmTimeoutMs) || 10;

const NUMBERS = ['mx', 'my', 'kickDx', 'kickDy', 'kickPower', 'kickLoft', 'kickCurl'];
const FLAGS = ['sprint', 'kick', 'tackle', 'slide'];

// Inspect the serialized policy output before sanitization pads missing slots
// or coerces malformed values. An explicit zero movement is a valid idle action.
function decisionError(raw) {
  if (!Array.isArray(raw?.players) || raw.players.length !== 3) return 'Expected exactly 3 player actions';
  for (const [slot, action] of raw.players.entries()) {
    if (!action || typeof action !== 'object' || Array.isArray(action) ||
        !('mx' in action || 'my' in action || FLAGS.some((key) => key in action)) ||
        NUMBERS.some((key) => key in action && !Number.isFinite(action[key])) ||
        FLAGS.some((key) => key in action && typeof action[key] !== 'boolean') ||
        ('intent' in action && typeof action.intent !== 'string')) {
      return `Invalid player action at slot ${slot}`;
    }
  }
  return null;
}

function transformBotSourceForVm(source) {
  let code = String(source || '');
  code = code.replace(/^```(?:javascript|js|mjs)?\s*/i, '').replace(/\s*```\s*$/, '');
  code = code.replace(/\bexport\s+default\b/g, 'var __default_export__ =');
  code = code.replace(/\bexport\s+(?:async\s+)?function\s+/g, 'function ');
  code = code.replace(/\bexport\s+(const|let|var)\s+/g, '$1 ');
  code = code.replace(/\bexport\s*\{[^}]*\}\s*;?/g, '');

  return `
(function() {
"use strict";
const __exports__ = Object.create(null);
${code}
if (typeof __default_export__ !== 'undefined' && __default_export__ !== null) {
  if (typeof __default_export__ === 'function') {
    __exports__.decide = __default_export__;
  } else if (typeof __default_export__ === 'object') {
    if (typeof __default_export__.init === 'function') __exports__.init = __default_export__.init;
    if (typeof __default_export__.decide === 'function') __exports__.decide = __default_export__.decide;
  }
}
if (!__exports__.init && typeof init === 'function') __exports__.init = init;
if (!__exports__.decide && typeof decide === 'function') __exports__.decide = decide;
return __exports__;
})();
`;
}

const sandboxGlobals = Object.create(null);
const context = vm.createContext(sandboxGlobals, {
  name: `football-team-${workerData?.botId || 'unknown'}`,
  codeGeneration: {
    strings: false,
    wasm: false,
  },
});

vm.runInContext(
  `
(function() {
  let __rngState = 0x12345678;
  globalThis.__setRngSeed__ = function(s) {
    __rngState = (s >>> 0) || 0x9e3779b9;
  };
  Math.random = function() {
    let x = __rngState;
    x ^= (x << 13) >>> 0;
    x ^= (x >>> 17) >>> 0;
    x ^= (x << 5) >>> 0;
    __rngState = x >>> 0;
    return __rngState / 4294967296;
  };
  try { delete globalThis.Date; } catch {}
  try { delete globalThis.WebAssembly; } catch {}
  try { delete globalThis.SharedArrayBuffer; } catch {}
  try { delete globalThis.Atomics; } catch {}
  globalThis.__parseAndCallInit__ = function(configJson) {
    if (typeof globalThis.__botInit__ === 'function') {
      const cfg = JSON.parse(configJson);
      globalThis.__botInit__(cfg);
    }
  };
  globalThis.__parseAndCallDecide__ = function(stateJson) {
    const st = JSON.parse(stateJson);
    if (typeof st.rngSeed === 'number') globalThis.__setRngSeed__(st.rngSeed);
    const res = globalThis.__botDecide__(st);
    return JSON.stringify(res === undefined || res === null ? { players: [] } : res);
  };
})();
`,
  context,
  { timeout: 100 }
);

try {
  const transformed = transformBotSourceForVm(workerData.sourceCode);
  const script = new vm.Script(transformed, { filename: `${workerData.botId || 'team'}.mjs` });
  const exportsObj = script.runInContext(context, { timeout: Math.max(50, VM_TIMEOUT_MS * 5) });

  context.__loadedExports__ = exportsObj;
  const hasDecide = vm.runInContext(
    `
    globalThis.__botInit__ = (__loadedExports__ && typeof __loadedExports__.init === 'function') ? __loadedExports__.init : null;
    globalThis.__botDecide__ = (__loadedExports__ && typeof __loadedExports__.decide === 'function') ? __loadedExports__.decide : null;
    delete globalThis.__loadedExports__;
    typeof globalThis.__botDecide__ === 'function';
    `,
    context,
    { timeout: 50 }
  );

  if (!hasDecide) {
    throw new Error('Team module did not export a decide(state) function');
  }

  if (workerData.configJson) {
    context.__pendingJson__ = workerData.configJson;
    vm.runInContext(
      `
      (function() {
        const __j = globalThis.__pendingJson__;
        delete globalThis.__pendingJson__;
        globalThis.__parseAndCallInit__(__j);
      })();
      `,
      context,
      { timeout: Math.max(50, VM_TIMEOUT_MS * 5) }
    );
  }

  parentPort.postMessage({ type: 'ready' });
} catch (err) {
  parentPort.postMessage({
    type: 'init_error',
    error: err instanceof Error ? err.message : String(err),
  });
}

const decideScript = new vm.Script(
  `
  (function() {
    const __j = globalThis.__pendingJson__;
    delete globalThis.__pendingJson__;
    return globalThis.__parseAndCallDecide__(__j);
  })();
  `,
  { filename: 'vm-tick-dispatch.js' }
);

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'decide') return;
  const startNs = process.hrtime.bigint();
  try {
    context.__pendingJson__ = String(msg.stateJson);
    const outJson = decideScript.runInContext(context, { timeout: VM_TIMEOUT_MS });
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;

    let parsed;
    try {
      parsed = JSON.parse(String(outJson));
    } catch (err) {
      if (msg.validateActions) throw err;
      parsed = idleTeamDecision();
    }
    const error = msg.validateActions ? decisionError(parsed) : null;

    parentPort.postMessage({
      type: 'decision',
      reqId: msg.reqId,
      ok: !error,
      error,
      elapsedMs,
      decision: sanitizeTeamDecision(parsed),
    });
  } catch (err) {
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    parentPort.postMessage({
      type: 'decision',
      reqId: msg.reqId,
      ok: false,
      timedOut: err?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT',
      elapsedMs,
      error: err instanceof Error ? err.message : String(err),
      decision: idleTeamDecision(),
    });
  }
});
