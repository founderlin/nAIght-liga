/** Public call logs, prompts and determinism hashes. */
import { escapeHtml, fetchJson, fmtNum } from '../core.mjs';
import { formatDouZeroWp } from '../games/doudizhu.mjs';

const $ = (id) => document.getElementById(id);
const dom = {
  subBtns: [...document.querySelectorAll('[data-audit-sub]')],
  ddzPanel: $('audit-ddz-panel'), tankPanel: $('audit-tank-panel'), footballPanel: $('audit-football-panel'),
  filterModel: $('audit-filter-model'), filterProvider: $('audit-filter-provider'),
  toggleNative: $('audit-toggle-native'), toggleBlunder: $('audit-toggle-blunder'), resetFilters: $('audit-reset-filters'),
  countNote: $('audit-count-note'), callList: $('audit-call-list'), moreWrap: $('audit-more-wrap'), loadMore: $('btn-audit-load-more'),
};

let data = null;
let visible = 30;
let filters = { model: 'all', provider: 'all', onlyNative: false, onlyBlunder: false };

function getFilteredAuditCalls() {
  const calls = data?.ddzCalls || [];
  const f = filters;
  return calls.filter((c) => {
    if (f.model !== 'all' && (c.model || c.modelId) !== f.model) return false;
    if (f.provider !== 'all' && (c.providerBucket || c.provider) !== f.provider) return false;
    if (f.onlyNative && !c.rawReasoning) return false;
    if (f.onlyBlunder && !(Number(c.oracleEval?.blunderDelta ?? 0) <= -0.15)) return false;
    return true;
  });
}

function renderAuditDdzList() {
  const filtered = getFilteredAuditCalls();
  const shown = filtered.slice(0, visible);
  dom.countNote.textContent = `显示 ${shown.length} / ${filtered.length} 条实机调用`;
  dom.moreWrap.hidden = shown.length >= filtered.length;

  if (!shown.length) {
    dom.callList.innerHTML = `<p class="empty-note">当前筛选条件下无匹配调用记录。</p>`;
    return;
  }

  dom.callList.innerHTML = shown
    .map((c) => {
      const roleLabel = c.role === 'landlord' ? '地主' : c.role === 'farmer' ? '农民' : c.role || '';
      const actText =
        c.actionLabel ||
        (typeof c.action === 'object' && c.action !== null
          ? c.action.chineseLabel || c.action.label || c.action.type || '—'
          : c.action || '—');
      const delta = c.oracleEval?.blunderDelta;
      const deltaStr = Number.isFinite(delta) ? `${delta > 0 ? '+' : ''}${Math.round(delta * 100)}%` : '—';
      const deltaCls = Number.isFinite(delta) && delta <= -0.15 ? 'delta-neg' : '';
      const hasNative = Boolean(c.rawReasoning);
      const stepsHtml = (c.cotSteps || [])
        .map((s, i) => `<li class="cot-step-item"><span class="step-idx">${i + 1}</span><span>${escapeHtml(s)}</span></li>`)
        .join('');
      const wpFmt = formatDouZeroWp(c.oracleEval);
      const wpStr = wpFmt.text;
      const deltaBadge = Number.isFinite(delta) && delta <= -0.15 ? `⚠ 相对最优 ${Math.round(delta * 100)}%` : '';
      return `<details class="audit-call-item">
        <summary>
          <span class="audit-summary-main">
            <strong>${escapeHtml(c.displayName || c.model || c.modelId)}</strong>
            <span class="mode-tag">${escapeHtml(roleLabel)} · T${c.turn}</span>
            <span>出牌：<strong>${escapeHtml(actText)}</strong></span>
            ${hasNative ? '<span class="source-tag">原生 CoT</span>' : ''}
            ${deltaBadge ? `<span class="delta-neg">${escapeHtml(deltaBadge)}</span>` : ''}
          </span>
          <span class="audit-summary-meta">
            <span>${escapeHtml(c.matchId)}</span>
            <span>${c.latencyMs ? `${Math.round(c.latencyMs)}ms` : '—'}</span>
            <span>${fmtNum(c.totalTokens)} tok</span>
          </span>
        </summary>
        <div class="audit-call-body">
          <div class="metrics-grid">
            <div class="metric-cell"><span class="metric-label">路由 / 供应商</span><span class="metric-value">${escapeHtml(c.providerRoute || c.provider || '—')}</span></div>
            <div class="metric-cell"><span class="metric-label">DouZero 胜率变化</span><span class="metric-value ${deltaCls}">${escapeHtml(wpStr)}</span></div>
            <div class="metric-cell"><span class="metric-label">Token 消耗（入 / 出）</span><span class="metric-value">${fmtNum(c.promptTokens)} / ${fmtNum(c.completionTokens)}</span></div>
            <div class="metric-cell"><span class="metric-label">合法候选 / 首试合法</span><span class="metric-value">${c.legalActionCount ?? '—'} 步 · ${c.firstTryLegal ? '一次合法' : `重试(${c.attempts || 2})`}</span></div>
          </div>
          ${stepsHtml ? `<div><h4 class="block-heading"><span>结构化推理步骤 (cotSteps)</span></h4><ol class="cot-step-list">${stepsHtml}</ol></div>` : ''}
          ${c.speech ? `<blockquote class="speech-quote">“${escapeHtml(c.speech)}”</blockquote>` : ''}
          ${
            hasNative
              ? `<div><h4 class="block-heading"><span>完整原始思维链 (rawReasoning · ${c.rawReasoning.length} 字符)</span></h4><pre class="raw-cot-pre">${escapeHtml(c.rawReasoning)}</pre></div>`
              : `<p class="empty-note">该次 API 调用未返回独立 native reasoning_content 字段。</p>`
          }
        </div>
      </details>`;
    })
    .join('');
}

function renderAuditTankPanel() {
  const promptObj = data?.tankPrompt || {};
  const botsObj = data?.tankBotsAudit || {};
  const matchesObj = data?.tankMatchesAudit || {};
  const bots = botsObj.bots || [];

  // Support both flat `matches[]` and structured `modes: { ffa10Player, duel1v1Bo5, boss1v10, gauntletKoth10Models }`
  let matches = Array.isArray(matchesObj.matches) ? matchesObj.matches.slice() : [];
  if (!matches.length && matchesObj.modes) {
    const m = matchesObj.modes;
    if (m.ffa10Player?.seeds) {
      for (const s of m.ffa10Player.seeds) {
        matches.push({
          matchId: s.matchId,
          mode: '10机大乱斗 FFA',
          seed: s.seed,
          deterministicSha256:
            s.deterministicSha256 ||
            (s.matchId === m.ffa10Player.highlightMatchId ? m.ffa10Player.cotHighlightDeterministicSha256 : null),
          durationSec: s.durationSec,
        });
      }
    }
    if (m.duel1v1Bo5) {
      matches.push({
        matchId: m.duel1v1Bo5.matchId,
        mode: '双神 1v1 Bo5',
        seed: m.duel1v1Bo5.rounds?.[0]?.seed ?? null,
        deterministicSha256: m.duel1v1Bo5.deterministicSha256,
        durationSec: m.duel1v1Bo5.totalCombatSec,
      });
    }
    if (m.boss1v10) {
      matches.push({
        matchId: m.boss1v10.matchId,
        mode: '1打10宗师无双',
        seed: m.boss1v10.seed,
        deterministicSha256: m.boss1v10.deterministicSha256,
        durationSec: m.boss1v10.durationSec,
      });
    }
    if (m.gauntletKoth10Models) {
      matches.push({
        matchId: m.gauntletKoth10Models.matchId,
        mode: '10模型车轮擂台',
        seed: m.gauntletKoth10Models.bouts?.[0]?.seed ?? null,
        deterministicSha256: m.gauntletKoth10Models.deterministicSha256,
        durationSec: m.gauntletKoth10Models.totalCombatSec,
      });
    }
  }

  const matchRows = matches
    .map(
      (m) => `<tr>
        <td><strong>${escapeHtml(m.matchId)}</strong></td>
        <td><span class="mode-tag">${escapeHtml(m.mode || m.game || 'tank')}</span></td>
        <td>${m.seed ?? '—'}</td>
        <td><code>${escapeHtml(String(m.deterministicSha256 || '—').slice(0, 16))}</code></td>
        <td>${m.durationSec ? `${Number(m.durationSec).toFixed(1)}s` : '—'}</td>
      </tr>`
    )
    .join('');

  const botRows = bots
    .map(
      (b) => `<tr>
        <td><strong>${escapeHtml(b.fullName || b.id)}</strong></td>
        <td>${escapeHtml(b.upstreamProvider || '—')}</td>
        <td><code>${escapeHtml(b.route || '—')}</code></td>
        <td><span class="mode-tag${String(b.evalMode || '').startsWith('Z1') ? ' is-z1' : ''}">${escapeHtml(b.evalMode || 'Z0')}</span></td>
        <td>${fmtNum(b.codeBytes)} B / ${b.codeLines || '—'} 行</td>
        <td><code>${escapeHtml(String(b.codeSha256 || '').slice(0, 14))}</code></td>
      </tr>`
    )
    .join('');

  const sysPrompt = promptObj.systemPrompt || promptObj.system || '';
  const usrPrompt = promptObj.userPrompt || promptObj.user || '';

  dom.tankPanel.innerHTML = `
    <div class="ledger-block" style="border-top:0;padding-top:0">
      <div>
        <h3 class="ledger-block-title">坦克 bot.js 生成公开提示词（Prompt Hash: <code>${escapeHtml(String(promptObj.promptHash || '').slice(0, 16) || '—')}</code>）</h3>
        <p class="ledger-block-desc">10 个大模型均接收完全相同的系统与用户提示词，零偏置生成纯 JS 坦克控制代码</p>
      </div>
      ${
        sysPrompt || usrPrompt
          ? `<details class="raw-cot-details" open>
              <summary>System Prompt（${sysPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(sysPrompt)}</pre>
            </details>
            <details class="raw-cot-details">
              <summary>User Prompt（${usrPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(usrPrompt)}</pre>
            </details>`
          : `<p class="empty-note">${escapeHtml(promptObj.note || '完整提示词正在同步中。')}</p>`
      }
    </div>

    <div class="ledger-block">
      <h3 class="ledger-block-title">确定性对局种子与 SHA-256 哈希清单（FFA + Bo5 + 1v10 + KOTH）</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>对局 ID</th><th>模式</th><th>起始 Seed</th><th>确定性 SHA-256</th><th>实机时长</th></tr>
          </thead>
          <tbody>${matchRows}</tbody>
        </table>
      </div>
    </div>

    <div class="ledger-block">
      <h3 class="ledger-block-title">10 模型真实 bot.js 审计清单</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>模型</th><th>上游供应商</th><th>真实路由</th><th>生成模式</th><th>代码规模</th><th>SHA-256</th></tr>
          </thead>
          <tbody>${botRows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAuditFootballPanel() {
  if (!dom.footballPanel) return;
  const promptObj = data?.footballPrompt || {};
  const bots = data?.footballBotsAudit?.bots || [];
  const matches = data?.footballMatchesAudit?.matches || [];
  const botRows = bots
    .map(
      (b) => `<tr>
        <td><strong>${escapeHtml(b.displayName || b.id)}</strong></td>
        <td>${escapeHtml(b.lab || 'Baseline')}</td>
        <td>${b.isBaseline ? 'Baseline' : escapeHtml(b.evalMode || 'Z0')}</td>
        <td><code>${escapeHtml(String(b.codeSha256 || '').slice(0, 14))}</code></td>
      </tr>`
    )
    .join('');
  const matchRows = matches
    .map(
      (m) => `<tr>
        <td><code>${escapeHtml(m.matchId || '')}</code></td>
        <td>${m.seed ?? '—'}</td>
        <td>${escapeHtml((m.score || []).join(':') || '—')}</td>
        <td><code>${escapeHtml(String(m.replaySha256 || '').slice(0, 16))}</code></td>
      </tr>`
    )
    .join('');
  const sysPrompt = promptObj.systemPrompt || '';
  const usrPrompt = promptObj.userPrompt || '';
  const liveNote = data?.footballBotsAudit?.liveModelRun
    ? '本页含真实模型生成记录。'
    : '当前审计只覆盖 baseline 源码与确定性回放哈希。Magpie 未跑通时不会伪造大模型输出。';
  dom.footballPanel.innerHTML = `
    <div class="ledger-block" style="border-top:0;padding-top:0">
      <h3 class="ledger-block-title">街球 decide(state) 公开提示词（Prompt Hash: <code>${escapeHtml(String(promptObj.promptHash || '').slice(0, 16) || '—')}</code>）</h3>
      <p class="ledger-block-desc">${escapeHtml(liveNote)}</p>
      ${
        sysPrompt || usrPrompt
          ? `<details class="raw-cot-details" open>
              <summary>System Prompt（${sysPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(sysPrompt)}</pre>
            </details>
            <details class="raw-cot-details">
              <summary>User Prompt（${usrPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(usrPrompt)}</pre>
            </details>`
          : `<p class="empty-note">街球提示词尚未导出。</p>`
      }
    </div>
    <div class="ledger-block">
      <h3 class="ledger-block-title">确定性对局 SHA-256 清单</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>对局 ID</th><th>Seed</th><th>比分</th><th>SHA-256</th></tr>
          </thead>
          <tbody>${matchRows || '<tr><td colspan="4">暂无对局审计。</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <div class="ledger-block">
      <h3 class="ledger-block-title">街球队源码审计清单</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>队伍</th><th>厂商</th><th>模式</th><th>SHA-256</th></tr>
          </thead>
          <tbody>${botRows || '<tr><td colspan="4">暂无源码审计。</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function bind() {
  for (const btn of dom.subBtns) btn.addEventListener('click', () => showAuditPanel(btn.dataset.auditSub));
  dom.filterModel.addEventListener('change', () => {
    filters.model = dom.filterModel.value;
    visible = 30;
    renderAuditDdzList();
  });

  dom.filterProvider.addEventListener('change', () => {
    filters.provider = dom.filterProvider.value;
    visible = 30;
    renderAuditDdzList();
  });

  dom.toggleNative.addEventListener('click', () => {
    filters.onlyNative = !filters.onlyNative;
    dom.toggleNative.classList.toggle('is-active', filters.onlyNative);
    dom.toggleNative.setAttribute('aria-pressed', String(filters.onlyNative));
    visible = 30;
    renderAuditDdzList();
  });

  dom.toggleBlunder.addEventListener('click', () => {
    filters.onlyBlunder = !filters.onlyBlunder;
    dom.toggleBlunder.classList.toggle('is-active', filters.onlyBlunder);
    dom.toggleBlunder.setAttribute('aria-pressed', String(filters.onlyBlunder));
    visible = 30;
    renderAuditDdzList();
  });

  dom.resetFilters.addEventListener('click', () => {
    filters = { model: 'all', provider: 'all', onlyNative: false, onlyBlunder: false };
    dom.filterModel.value = 'all';
    dom.filterProvider.value = 'all';
    dom.toggleNative.classList.remove('is-active');
    dom.toggleNative.setAttribute('aria-pressed', 'false');
    dom.toggleBlunder.classList.remove('is-active');
    dom.toggleBlunder.setAttribute('aria-pressed', 'false');
    visible = 30;
    renderAuditDdzList();
  });

  dom.loadMore.addEventListener('click', () => {
    visible += 50;
    renderAuditDdzList();
  });
}

export function showAuditPanel(name) {
  for (const b of dom.subBtns) b.classList.toggle('is-active', b.dataset.auditSub === name);
  dom.ddzPanel.hidden = name !== 'ddz';
  dom.tankPanel.hidden = name !== 'tank';
  dom.footballPanel.hidden = name !== 'football';
}

export async function openAudit(urls) {
  if (data) return;
  const [ddzCalls, tankPrompt, tankBotsAudit, tankMatchesAudit, footballPrompt, footballBotsAudit, footballMatchesAudit] = await Promise.all([
    urls.ddzCallsUrl, urls.tankPromptUrl, urls.tankBotsAuditUrl, urls.tankMatchesAuditUrl, urls.footballPromptUrl, urls.footballBotsAuditUrl, urls.footballMatchesAuditUrl,
  ].map(fetchJson));
  data = { ddzCalls, tankPrompt, tankBotsAudit, tankMatchesAudit, footballPrompt, footballBotsAudit, footballMatchesAudit };
  const fill = (select, label, values) => {
    const list = [...new Set(values.filter(Boolean))].sort();
    select.innerHTML = `<option value="all">${label} (${list.length})</option>${list.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('')}`;
  };
  fill(dom.filterModel, '全部模型', ddzCalls.map((c) => c.model || c.modelId));
  fill(dom.filterProvider, '全部供应商', ddzCalls.map((c) => c.providerBucket || c.provider));
  bind();
  renderAuditDdzList();
  renderAuditTankPanel();
  renderAuditFootballPanel();
}
