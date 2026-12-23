/** Token and provider ledger. */
import { escapeHtml, fmtNum } from '../core.mjs';

export function renderLedger(ledger, target) {
  if (!ledger) {
    target.innerHTML = `<p class="empty-note">暂无算力与供应商账单数据。</p>`;
    return;
  }
  const s = ledger.summary || {};
  const providers = ledger.providerBreakdown || [];
  const ddzModels = ledger.ddzModels || [];
  const tankBots = ledger.tankBots || [];
  const maxProvTokens = Math.max(1, ...providers.map((p) => p.totalTokens || 0));
  const maxDdzTokens = Math.max(1, ...ddzModels.map((m) => m.totalTokens || 0));

  const providerBarsHtml = providers
    .map((p) => {
      const pPct = ((p.promptTokens || 0) / maxProvTokens) * 100;
      const cPct = ((p.completionTokens || 0) / maxProvTokens) * 100;
      return `<div class="bar-row">
        <div class="bar-label" title="${escapeHtml(p.models.join(' · '))}">${escapeHtml(p.provider)}</div>
        <div class="bar-track" aria-label="${escapeHtml(p.provider)} Token 分布">
          <span class="bar-fill-prompt" style="width:${pPct.toFixed(1)}%"></span>
          <span class="bar-fill-completion" style="width:${cPct.toFixed(1)}%"></span>
        </div>
        <div class="bar-num">${fmtNum(p.totalTokens)} tok (${p.ddzApiCalls} 调)</div>
      </div>`;
    })
    .join('');

  const ddzRowsHtml = ddzModels
    .map((m) => {
      const pPct = ((m.promptTokens || 0) / maxDdzTokens) * 100;
      const cPct = ((m.completionTokens || 0) / maxDdzTokens) * 100;
      return `<tr>
        <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(m.colorHex || '#2563EB')}"></span>${escapeHtml(m.fullName || m.displayName)}</span></td>
        <td>${escapeHtml(m.provider)}</td>
        <td>${m.matches} 局 / ${m.apiCalls} 步</td>
        <td>${fmtNum(m.promptTokens)}</td>
        <td>${fmtNum(m.completionTokens)}</td>
        <td>
          <span class="inline-bar-wrap">
            <span class="inline-bar-track"><span class="bar-fill-prompt" style="width:${pPct.toFixed(1)}%"></span><span class="bar-fill-completion" style="width:${cPct.toFixed(1)}%"></span></span>
            <strong>${fmtNum(m.totalTokens)}</strong>
          </span>
        </td>
        <td>${fmtNum(m.avgLatencyMs)} ms</td>
        <td>${m.firstTryLegalRatePct}%</td>
        <td>${m.nativeCotTurns} 手</td>
      </tr>`;
    })
    .join('');

  const tankRowsHtml = tankBots
    .map((b) => {
      const isZ1 = String(b.evalMode || '').startsWith('Z1');
      const tokenCell =
        b.tokenStatus === 'logged'
          ? `<strong>${fmtNum(b.totalTokens)}</strong> (${fmtNum(b.promptTokens)}入/${fmtNum(b.completionTokens)}出)`
          : `<span class="actor-sub">${escapeHtml(b.tokenNote)}</span>`;
      return `<tr>
        <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(b.colorHex || '#2563EB')}"></span>${escapeHtml(b.fullName || b.displayName)}</span></td>
        <td>${escapeHtml(b.provider)}</td>
        <td><code>${escapeHtml(b.resolvedModel)}</code></td>
        <td><span class="mode-tag${isZ1 ? ' is-z1' : ''}">${escapeHtml(b.evalMode)}</span></td>
        <td>${(b.latencyMs / 1000).toFixed(1)} s</td>
        <td>${fmtNum(b.codeBytes)} B</td>
        <td>${b.avgCpuMs !== null ? `${b.avgCpuMs} ms` : '—'}</td>
        <td>${tokenCell}</td>
      </tr>`;
    })
    .join('');

  target.innerHTML = `
    <div class="ledger-kpi-strip">
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">斗地主总消耗 Token（${s.ddzMatches || 0} 局）</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzTotalTokens)}</span>
        <span class="ledger-kpi-sub">输入 ${fmtNum(s.ddzPromptTokens)} · 输出 ${fmtNum(s.ddzCompletionTokens)}</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">实机 LLM API 调用次数</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzApiCalls)} 次</span>
        <span class="ledger-kpi-sub">零密钥泄露 · 全程经本机 Magpie 网关路由</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">斗地主单手平均延迟</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzAvgLatencyMs)} ms</span>
        <span class="ledger-kpi-sub">含原生 reasoning_content 思维链耗时</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">坦克 bot.js 生成总耗时（${s.tankBots || 10} 模型）</span>
        <span class="ledger-kpi-val">${((s.tankTotalLatencyMs || 0) / 1000).toFixed(1)} s</span>
        <span class="ledger-kpi-sub">${escapeHtml(s.tankTokenNote || '')}</span>
      </div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">上游网关与模型供应商 Token 分布</h3>
        <p class="ledger-block-desc">所有调用均通过本机 Magpie 网关转发至公开模型路由，不暴露任何密钥或私人账号</p>
      </div>
      <div class="bar-legend">
        <span><span class="legend-dot" style="background:var(--accent)"></span>输入 Prompt Tokens</span>
        <span><span class="legend-dot" style="background:#D97706"></span>输出 Completion / Reasoning Tokens</span>
      </div>
      <div class="bar-chart-list">${providerBarsHtml}</div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">AI 斗地主复式赛 · 逐模型真实 Token 与延迟账单</h3>
        <p class="ledger-block-desc">按 21 局真实对局（12 局 Ep.01 基准 + 9 局 CoT v2 实采思维链）逐手 API 回执精确累加</p>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>模型</th>
              <th>网关与供应商</th>
              <th>场次 / 调用</th>
              <th>Prompt Tokens</th>
              <th>Completion Tokens</th>
              <th>总 Token（含分布条）</th>
              <th>平均延迟</th>
              <th>首试合法率</th>
              <th>原生 CoT 手数</th>
            </tr>
          </thead>
          <tbody>${ddzRowsHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">AI 坦克大乱斗 · 10 模型 bot.js 生成供应商与延迟账单</h3>
        <p class="ledger-block-desc">坦克对局运行 60fps 纯本地确定性 JS 物理引擎（对局阶段 0 API 消耗）；下方为生成 bot.js 阶段的真实记录</p>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>模型</th>
              <th>网关与供应商</th>
              <th>真实路由 ID</th>
              <th>生成模式</th>
              <th>生成耗时</th>
              <th>代码体积</th>
              <th>单帧 CPU</th>
              <th>Token 采集状态</th>
            </tr>
          </thead>
          <tbody>${tankRowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}
