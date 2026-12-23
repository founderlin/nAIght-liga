/** The score strip above the picture. Each function returns markup; `data-bump` values flash when they change. */
import { escapeHtml, inkOn, logoHtml } from './core.mjs';

const team = (color) => `style="--team:${escapeHtml(color)};--team-ink:${inkOn(color)}"`;
const mid = (clock, stage) => `<div class="bug-mid"><strong>${escapeHtml(clock)}</strong><span>${escapeHtml(stage)}</span></div>`;

function side(s, where) {
  const pips = s.pips ? `<span class="pips" role="img" aria-label="已赢 ${s.pips.won} 局">${Array.from({ length: s.pips.of }, (_, i) => `<i${i < s.pips.won ? ' class="is-won"' : ''}></i>`).join('')}</span>` : '';
  return `<div class="bug-side is-${where}" ${team(s.colorHex)}>
    <div class="bug-team">${s.logoKey ? logoHtml(s, 'bug-logo') : ''}<div class="bug-name"><strong>${escapeHtml(s.name)}</strong>${pips}${s.note ? `<span>${escapeHtml(s.note)}</span>` : ''}</div></div>
    <b class="bug-score" data-bump="${where}">${escapeHtml(s.score)}</b>
  </div>`;
}

export function duelBug({ home, away, clock, stage }) {
  return `<div class="bug bug-duel">${side(home, 'home')}${mid(clock, stage)}${side(away, 'away')}</div>`;
}

/** Many contestants at once: who is still in. */
export function fieldBug({ items, clock, stage }) {
  return `<div class="bug bug-field">${mid(clock, stage)}<ul>${items.map((p) => `<li${p.out ? ' class="is-out"' : ''} ${team(p.colorHex)}>${logoHtml(p, 'bug-logo')}<span>${escapeHtml(p.displayName)}</span></li>`).join('')}</ul></div>`;
}

export function seatsBug({ seats, prob, clock, stage }) {
  const pct = Number.isFinite(prob) ? Math.round(prob * 100) : null;
  return `<div class="bug bug-seats">${mid(clock, stage)}
    <ul>${seats.map((p) => `<li${p.acting ? ' class="is-acting"' : ''}>${logoHtml(p, 'bug-logo')}<div class="bug-name"><strong>${escapeHtml(p.displayName)}</strong><span>${p.landlord ? '地主' : '农民'}</span></div><b data-bump="seat${p.seat}">${p.cards}</b></li>`).join('')}</ul>
    <div class="bug-prob">${pct === null ? '<span>叫分中</span>' : `<span>地主胜率</span><strong>${pct}%</strong><i style="--p:${pct}%"></i>`}</div>
  </div>`;
}
