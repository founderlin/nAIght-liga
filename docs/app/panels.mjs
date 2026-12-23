/** Side-panel pieces used by more than one game. */
import { codeListing, dot, escapeHtml } from './core.mjs';

export function matchList(matches, currentId) {
  return `<ul class="match-list">${matches.map((m) => `<li><button type="button" class="match-row${m.id === currentId ? ' is-active' : ''}" data-jump-match="${escapeHtml(m.id)}">
    <strong>${escapeHtml(m.title)}</strong><span>${escapeHtml(m.subtitle || '')}</span></button></li>`).join('')}</ul>`;
}

export function codePanel(cardsById, wantedId, heading) {
  const cards = [...cardsById.values()];
  if (!cards.length) return ['<p class="empty-note">暂无源码。</p>'];
  const card = cardsById.get(wantedId) || cards[0];
  const facts = [
    ['生成方式', card.isBaseline ? '内置陪练队，不是模型作品' : card.evalMode],
    ['路由模型', card.resolvedModel],
    ['代码量', card.codeBytes && `${card.codeBytes} 字节，${card.codeLines} 行`],
    ['生成耗时', card.latencyMs && `${(card.latencyMs / 1000).toFixed(1)} 秒`],
    ['单帧 CPU', card.smokeStats?.avgCpuMs && `${card.smokeStats.avgCpuMs} ms`],
  ].filter(([, v]) => v);
  return [`
    <div>
      <h4 class="block-heading"><span>${escapeHtml(heading)}</span></h4>
      <div class="code-model-list">${cards.map((c) => `<button type="button" class="tank-chip${c.id === card.id ? ' is-active' : ''}" data-open-bot-code="${escapeHtml(c.id)}">${dot(c.colorHex)}<span>${escapeHtml(c.nameZh || c.displayName)}</span></button>`).join('')}</div>
    </div>
    <div class="code-meta-box">
      <strong>${escapeHtml(card.nameZh ? `${card.nameZh} · ${card.displayName}` : card.fullName || card.displayName)}</strong>
      ${card.tagline || card.strategySummary ? `<p>${escapeHtml(card.tagline || card.strategySummary)}</p>` : ''}
      <dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}</dl>
      <div class="code-sha">SHA-256 ${escapeHtml(card.codeSha256 || '—')}</div>
    </div>
    <div class="code-pre-wrap">
      <div class="code-toolbar"><span>${escapeHtml(card.file || `${card.id}.mjs`)}</span><button type="button" class="inline-link-btn" data-copy-code="${escapeHtml(card.id)}">复制源码</button></div>
      <pre class="code-block" tabindex="0"><code>${codeListing(card.sourceCode)}</code></pre>
    </div>`];
}
