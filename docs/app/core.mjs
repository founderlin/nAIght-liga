/** Small helpers shared by every view. */
import { resolveLogoFile } from '../player/shared-utils.mjs';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const fmtNum = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US'));

export async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return res.json();
}

const toast = document.getElementById('toast-live');
let toastTimer = 0;
export function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
}

export async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制${label ? ` ${label}` : ''}`);
  } catch {
    showToast('复制失败，请手动选中复制');
  }
}

export function logoHtml(participant, cls = 'actor-avatar') {
  const file = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
  return `<span class="${cls}${file === 'kimi.svg' ? ' is-dark-logo' : ''}"><img src="./player/assets/logos/${escapeHtml(file)}" alt=""></span>`;
}

export const dot = (color) => `<span class="color-dot" style="background:${escapeHtml(color || '#2563EB')}"></span>`;

/** Black or white, whichever reads better on `hex`. */
export function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 148 ? '#0B0E14' : '#FFFFFF';
}

export function codeListing(source) {
  return escapeHtml(String(source || '').split(/\r?\n/).map((l, i) => `${String(i + 1).padStart(3, ' ')}  ${l}`).join('\n'));
}

/** Last frame at or before `tick`, by binary search. */
export function frameAt(frames, tick) {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((frames[mid].tick ?? 0) <= tick) lo = mid;
    else hi = mid - 1;
  }
  return frames[lo];
}

/** Frame of `edl` that shows source `tick`, looking only at segments accepted by `accept`. */
export function nearestSegmentFrame(edl, accept, tick) {
  const segs = edl.segments.filter(accept);
  const hit = segs.find((s) => tick >= Math.min(s.sourceStartTick, s.sourceEndTick) && tick <= Math.max(s.sourceStartTick, s.sourceEndTick));
  if (hit) {
    const span = hit.sourceEndTick - hit.sourceStartTick;
    const frac = span ? (tick - hit.sourceStartTick) / span : 0;
    return Math.round(hit.startFrame + frac * (hit.endFrame - hit.startFrame - 1));
  }
  return (segs.find((s) => s.sourceStartTick >= tick) || segs.at(-1) || edl.segments[0]).startFrame;
}
