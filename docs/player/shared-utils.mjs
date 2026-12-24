/**
 * Shared deterministic Canvas 2D drawing, easing, typography, asset preloading,
 * and timeline resolution utilities for Bot Studio AI Game Arena broadcast players.
 *
 * UI/Color redline compliance (ui-web.md):
 * - Zero dark-green / army-green / olive hues anywhere.
 * - Clean high-contrast Codex-slate light studio + deep obsidian dark tactical mode.
 * - Deterministic pure function of `frameIdx` (zero Date.now() / rAF drift).
 */

export const ASPECT_PRESETS = Object.freeze({
  '16x9': { key: '16x9', width: 1920, height: 1080, label: '16:9 landscape' },
  '9x16': { key: '9x16', width: 1080, height: 1920, label: '9:16 portrait' },
  '3x4':  { key: '3x4',  width: 1080, height: 1440, label: '3:4 portrait' },
});

export const FONT_SANS = '"PingFang SC", "Hiragino Sans GB", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
export const FONT_MONO = '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Monaco, Consolas, monospace';

export function normalizeAspect(aspect) {
  if (!aspect) return ASPECT_PRESETS['16x9'];
  const k = String(aspect).toLowerCase().replace(':', 'x');
  return ASPECT_PRESETS[k] || ASPECT_PRESETS['16x9'];
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export function easeOutCubic(t) {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t) {
  const x = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

export function formatClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

export function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth = 1) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

/**
 * Draws text clipped cleanly with an ellipsis so text NEVER overflows boxes.
 */
export function drawFitText(ctx, text, x, y, maxWidth, align = 'left', baseline = 'middle') {
  const str = String(text ?? '');
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if (!maxWidth || maxWidth <= 0 || ctx.measureText(str).width <= maxWidth) {
    ctx.fillText(str, x, y);
    return;
  }
  const ellipsis = '…';
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  ctx.fillText(str.slice(0, lo) + ellipsis, x, y);
}

/**
 * Multi-line CJK/ASCII wrapper with exact maxLines & ellipsis guard (zero overflow!).
 * Returns the number of lines actually drawn.
 */
export function drawWrappedLines(ctx, text, x, y, maxWidth, lineHeight, maxLines = 2, align = 'left') {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw || maxLines <= 0) return 0;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const lines = [];
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = cur + ch;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      if (lines.length === maxLines - 1) {
        // Fit remaining with ellipsis on last allowed line
        let trimmed = cur;
        while (trimmed.length > 0 && ctx.measureText(trimmed + '…').width > maxWidth) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(trimmed + '…');
        cur = '';
        break;
      }
      if (cur) lines.push(cur);
      cur = ch === ' ' ? '' : ch;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x, y + i * lineHeight);
  }
  return lines.length;
}

export function shortSeedLabel(seed) {
  if (seed === null || seed === undefined || seed === '') return '#0001';
  const s = String(seed).replace(/[^0-9A-Za-z]/g, '');
  return `#${s.length > 4 ? s.slice(-4) : s}`;
}

export function resolveTimelineFrame(edl, frameIdx) {
  const segs = edl?.segments || [];
  if (!segs.length) {
    return {
      segment: {
        id: 'fallback',
        act: 'full_realtime',
        theme: 'light',
        startFrame: 0,
        endFrame: 1,
        sourceStartTick: 0,
        sourceEndTick: 0,
        camera: { mode: 'full', zoom: 1.0, focusId: null },
        banner: null,
        highlightRef: null,
        subAct: 0,
      },
      localFrame: 0,
      progress: 0,
      sourceTick: 0,
      frameIdx: 0,
    };
  }
  const f = clamp(Math.floor(Number(frameIdx) || 0), 0, Math.max(0, (edl.totalFrames || 1) - 1));
  let seg = segs[segs.length - 1];
  for (let i = 0; i < segs.length; i++) {
    if (f >= segs[i].startFrame && f < segs[i].endFrame) {
      seg = segs[i];
      break;
    }
  }
  const span = Math.max(1, seg.endFrame - seg.startFrame);
  const localFrame = clamp(f - seg.startFrame, 0, span - 1);
  const progress = span > 1 ? localFrame / (span - 1) : 1;
  const sourceTick = lerp(seg.sourceStartTick ?? 0, seg.sourceEndTick ?? seg.sourceStartTick ?? 0, progress);
  return { segment: seg, localFrame, progress, sourceTick, frameIdx: f };
}

const KNOWN_LOGO_KEYS = new Set([
  'agy', 'amp', 'claude', 'cline', 'codebuddy', 'codex', 'copilot', 'cursor-agent',
  'deepseek', 'dsh', 'gemini', 'generic', 'glm', 'goose', 'grok', 'hermes', 'kimi',
  'legacy', 'mimo', 'muse', 'openai', 'openclaw', 'opencode', 'pi', 'qwen', 'solar',
  'workbuddy',
]);

export function resolveLogoFile(logoKey, modelId = '') {
  const k = String(logoKey || '').toLowerCase();
  const m = String(modelId).toLowerCase();
  if (k && k !== 'generic' && KNOWN_LOGO_KEYS.has(k)) return `${k}.svg`;
  if (m.includes('claude') || m.includes('opus') || m.includes('sonnet')) return 'claude.svg';
  if (m.includes('gemini') || m.includes('neon') || m.includes('hydrogen')) return 'gemini.svg';
  if (m.includes('gpt') || m.includes('openai') || m.includes('codex')) return 'openai.svg';
  if (m.includes('deepseek')) return 'deepseek.svg';
  if (m.includes('qwen')) return 'qwen.svg';
  if (m.includes('kimi')) return 'kimi.svg';
  if (m.includes('glm')) return 'glm.svg';
  if (m.includes('mimo')) return 'mimo.svg';
  if (m.includes('solar')) return 'solar.svg';
  if (m.includes('grok')) return 'grok.svg';
  if (m.includes('muse')) return 'muse.svg';
  if (KNOWN_LOGO_KEYS.has(k)) return `${k}.svg`;
  return 'generic.svg';
}


function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'sync';
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export class AssetStore {
  constructor(basePath = './assets') {
    this.basePath = basePath;
    this.logos = new Map();
  }

  async preloadLogos(participants = []) {
    const files = new Set(['generic.svg']);
    for (const p of participants) {
      if (!p) continue;
      files.add(resolveLogoFile(p.logoKey, p.modelId || p.id || p.displayName));
    }
    await Promise.all(
      [...files].map(async (f) => {
        if (this.logos.has(f)) return;
        const img = await loadImage(`${this.basePath}/logos/${f}`);
        this.logos.set(f, img);
      })
    );
  }


  getLogo(participant) {
    const f = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
    return this.logos.get(f) || this.logos.get('generic.svg') || null;
  }

}

/**
 * Draw a crisp brand emblem circle/rounded badge with official SVG logo or monogram fallback.
 */
export function drawModelBadgeIcon(ctx, assets, participant, cx, cy, size, dark = false) {
  const color = participant?.colorHex || '#3B82F6';
  const r = size / 2;
  const logoFile = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
  // kimi.svg uses light/white vector strokes; dark-stroke logos (grok/openai/codex/generic/etc.) read crisply on light badge backing
  const needsDarkBacking = logoFile === 'kimi.svg';
  const badgeFill = needsDarkBacking ? '#0F172A' : '#FFFFFF';
  ctx.save();
  fillRoundRect(ctx, cx - r, cy - r, size, size, Math.max(4, size * 0.24), badgeFill);
  strokeRoundRect(ctx, cx - r, cy - r, size, size, Math.max(4, size * 0.24), color, Math.max(1.5, size * 0.08));
  const img = assets?.getLogo(participant);
  if (img && img.complete && img.naturalWidth > 0) {
    const pad = size * 0.16;
    ctx.drawImage(img, cx - r + pad, cy - r + pad, size - pad * 2, size - pad * 2);
  } else {
    ctx.fillStyle = needsDarkBacking ? '#FFFFFF' : color;
    ctx.font = `700 ${Math.round(size * 0.48)}px ${FONT_SANS}`;
    const letter = String(participant?.displayName || participant?.id || 'A').slice(0, 1).toUpperCase();
    drawFitText(ctx, letter, cx, cy + 0.5, size * 0.8, 'center', 'middle');
  }
  ctx.restore();
}
