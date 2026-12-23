/** Dou Di Zhu track: turn-based replays with the models' recorded reasoning. */
import { clamp } from '../../player/shared-utils.mjs';
import { renderDdzFrame } from '../../player/ddz-canvas.mjs';
import { escapeHtml, logoHtml } from '../core.mjs';
import { seatsBug } from '../scorebug.mjs';
import { matchList } from '../panels.mjs';

/** The same turns at a constant pace, with no slow motion. */
function rawEdl(replay) {
  const fps = 60;
  const turns = replay.turns || [];
  const segments = [];
  let cursor = 0;
  const pushSeg = (act, durationFrames, sourceTurnIndex) => {
    const startFrame = cursor;
    cursor += durationFrames;
    segments.push({
      id: `raw_ddz_${segments.length}`,
      act,
      theme: 'light',
      startFrame,
      endFrame: cursor,
      sourceStartTick: sourceTurnIndex,
      sourceEndTick: sourceTurnIndex,
      sourceTurnIndex,
    });
  };
  let bottomDone = false;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.phase === 'bid' || t.action?.type === 'bid') {
      pushSeg('bid', 45, i);
    } else {
      if (!bottomDone) {
        pushSeg('bottom_reveal', 60, Math.max(0, i - 1));
        bottomDone = true;
      }
      pushSeg('play', 54, i);
    }
  }
  pushSeg('winner', 120, Math.max(0, turns.length - 1));
  return {
    schema: 'botstudio.arena-edl/1',
    game: 'doudizhu',
    matchId: replay.meta?.matchId || 'ddz_raw',
    fps,
    totalFrames: Math.max(1, cursor),
    durationSec: Number((cursor / fps).toFixed(3)),
    segments,
  };
}

function extractTurnCotInfo(turn) {
  if (!turn) return null;
  const rawReasoning =
    turn.cot?.rawReasoning ||
    turn.telemetry?.rawReasoning ||
    turn.rawReasoning ||
    turn.reasoning_content ||
    turn.thinking ||
    null;
  const rawSteps = turn.cot?.steps || turn.telemetry?.cotSteps || turn.cotSteps;
  const explicitSteps = Array.isArray(rawSteps) && rawSteps.length ? rawSteps : null;
  const cotSource = turn.cot?.source || turn.telemetry?.cotSource || turn.cotSource || null;

  let steps = [];
  if (explicitSteps) {
    steps = explicitSteps;
  } else {
    if (turn.telemetry?.intentTag || turn.telemetry?.briefReason) {
      const prefix = turn.telemetry.intentTag ? `[${turn.telemetry.intentTag}] ` : '';
      steps.push(`${prefix}${turn.telemetry.briefReason || ''}`.trim());
    }
    if (Array.isArray(turn.telemetry?.suspectThreats) && turn.telemetry.suspectThreats.length) {
      steps.push(`记牌警戒：重点防范 ${turn.telemetry.suspectThreats.join('、')}`);
    }
    if (turn.oracleEval?.bestActionLabel && turn.action?.chineseLabel) {
      const same = turn.oracleEval.bestActionLabel === turn.action.chineseLabel;
      steps.push(
        same
          ? `DouZero 核验：实际出牌与最优推荐（${turn.oracleEval.bestActionLabel}）一致`
          : `DouZero 核验：实出「${turn.action.chineseLabel}」，理论最优「${turn.oracleEval.bestActionLabel}」`
      );
    }
    if (!steps.length && turn.speech) {
      steps.push(turn.speech);
    }
  }

  let sourceLabel = '结构化推理步骤';
  let isFallback = false;
  if (rawReasoning || cotSource === 'native_reasoning') {
    sourceLabel = '原生 reasoning_content';
  } else if (explicitSteps || cotSource === 'model_cot_steps') {
    sourceLabel = '模型实采推理步骤';
  } else {
    sourceLabel = '模型遥测 + DouZero';
    isFallback = true;
  }

  const latencyMs =
    turn.compliance?.latencyMs ??
    turn.latencyMs ??
    turn.llmMeta?.latencyMs ??
    turn.meta?.latencyMs ??
    null;
  const promptTokens = turn.compliance?.promptTokens ?? turn.usage?.prompt_tokens ?? null;
  const completionTokens = turn.compliance?.completionTokens ?? turn.usage?.completion_tokens ?? null;
  const tokens =
    completionTokens !== null
      ? promptTokens !== null
        ? `${completionTokens} 出 / ${promptTokens} 入`
        : `${completionTokens} tok`
      : turn.totalTokens ?? turn.usage?.total_tokens ?? null;

  return { rawReasoning, steps, sourceLabel, isFallback, latencyMs, tokens };
}

export function formatDouZeroWp(oracleEval) {
  const wpBefore = oracleEval?.actorWinProbBefore;
  const wpAfter = oracleEval?.actorWinProbAfter;
  const blunder = oracleEval?.blunderDelta;
  const bestLabel = oracleEval?.bestActionLabel || '';
  if (!Number.isFinite(wpBefore) || !Number.isFinite(wpAfter)) {
    return { text: '—', cls: '' };
  }
  const base = `${Math.round(wpBefore * 100)}% → ${Math.round(wpAfter * 100)}%`;
  if (Number.isFinite(blunder)) {
    const bPct = Math.round(blunder * 100);
    if (bPct === 0) {
      return { text: `${base}（最优解）`, cls: wpAfter - wpBefore >= 0.05 ? 'delta-pos' : '' };
    }
    const sign = bPct > 0 ? '+' : '';
    const ref = bestLabel ? `相对最优「${bestLabel}」 ${sign}${bPct}%` : `相对最优 ${sign}${bPct}%`;
    return { text: `${base}（${ref}）`, cls: bPct <= -15 ? 'delta-neg' : bPct >= 5 ? 'delta-pos' : '' };
  }
  const shiftPct = Math.round((wpAfter - wpBefore) * 100);
  const sign = shiftPct > 0 ? '+' : '';
  return { text: `${base} (${sign}${shiftPct}%)`, cls: shiftPct <= -15 ? 'delta-neg' : shiftPct >= 5 ? 'delta-pos' : '' };
}

function inspector({ replay, resolved }) {
  const turns = replay.turns || [];
  let turnIdx = resolved.segment?.sourceTurnIndex ?? 0;
  if (turnIdx < 0) turnIdx = 0;
  turnIdx = clamp(turnIdx, 0, Math.max(0, turns.length - 1));


  const turn = turns[turnIdx];
  if (!turn) {
    return ['<p class="empty-note">开局发牌，尚未轮到出牌。</p>'];
  }

  const participant =
    (replay.participants || []).find((p) => Number(p.seat) === Number(turn.seat)) ||
    (replay.participants || []).find((p) => p.id === turn.botId) || {
      displayName: turn.botId || `Seat ${turn.seat}`,
      colorHex: '#2563EB',
    };

  const cot = extractTurnCotInfo(turn);
  const roleLabel = turn.role === 'landlord' ? '地主' : '农民';
  const actionLabel = turn.action?.chineseLabel || turn.action?.label || (turn.action?.type === 'pass' ? '不出' : '叫分');

  const wpFmt = formatDouZeroWp(turn.oracleEval);
  const wpDisplay = wpFmt.text;
  const wpClass = wpFmt.cls;

  const stepsHtml = (cot.steps || [])
    .map(
      (s, i) => `<li class="cot-step-item">
        <span class="step-idx">${i + 1}</span>
        <span>${escapeHtml(s)}</span>
      </li>`
    )
    .join('');

  const cands = (turn.telemetry?.candidates || []).slice(0, 3);
  const candsHtml = cands.length
    ? `<div>
        <h4 class="block-heading"><span>DouZero 候选出牌胜率对照</span></h4>
        <ol class="cot-step-list">
          ${cands
            .map(
              (c, i) => `<li class="cot-step-item">
                <span class="step-idx">${i + 1}</span>
                <span><strong>${escapeHtml(c.label || c.actionId)}</strong> · 胜率 ${Number.isFinite(c.estWinProb) ? (c.estWinProb * 100).toFixed(1) + '%' : '—'}${c.chosen ? '（实选）' : ''}</span>
              </li>`
            )
            .join('')}
        </ol>
      </div>`
    : '';

  const rawDetailsHtml = cot.rawReasoning
    ? `<details class="raw-cot-details" open>
        <summary>完整原始思维链（reasoning_content · ${cot.rawReasoning.length} 字符）</summary>
        <div style="margin-top:6px;display:flex;justify-content:flex-end;">
          <button type="button" class="inline-link-btn" data-copy-from="raw-cot-text">复制思维链原文</button>
        </div>
        <pre class="raw-cot-pre" id="raw-cot-text">${escapeHtml(cot.rawReasoning)}</pre>
      </details>`
    : `<details class="raw-cot-details">
        <summary>原始 reasoning_content 状态</summary>
        <pre class="raw-cot-pre">该模型在本手 API 返回中未单独输出 native reasoning_content 字段，上方展示的为模型当手真实返回的结构化推理步骤（cotSteps / telemetry）与 DouZero 胜率评估。</pre>
      </details>`;

  return [`
    <div class="actor-header">
      <div class="actor-identity">
        ${logoHtml(participant)}
        <div>
          <h3 class="actor-name">${escapeHtml(participant.fullName || participant.displayName)}</h3>
          <div class="actor-sub">第 ${turnIdx + 1} / ${turns.length} 手 · ${roleLabel} · 出牌：<strong>${escapeHtml(actionLabel)}</strong></div>
        </div>
      </div>
      <span class="source-tag${cot.isFallback ? ' is-fallback' : ''}">${escapeHtml(cot.sourceLabel)}</span>
    </div>

    <div class="metrics-grid">
      <div class="metric-cell">
        <span class="metric-label">DouZero 胜率变化</span>
        <span class="metric-value ${wpClass}">${escapeHtml(wpDisplay)}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">合法出牌候选数</span>
        <span class="metric-value">${turn.legalActionCount ?? '—'} 步</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">API 响应耗时</span>
        <span class="metric-value">${cot.latencyMs ? `${Math.round(cot.latencyMs)} ms` : '—'}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">Token 用量</span>
        <span class="metric-value">${cot.tokens ? escapeHtml(typeof cot.tokens === 'number' ? `${cot.tokens} tok` : cot.tokens) : '—'}</span>
      </div>
    </div>

    <div>
      <h4 class="block-heading"><span>AI 实时推理步骤</span></h4>
      <ol class="cot-step-list">${stepsHtml}</ol>
    </div>

    ${turn.speech ? `<blockquote class="speech-quote">“${escapeHtml(turn.speech)}”</blockquote>` : ''}

    ${rawDetailsHtml}

    ${candsHtml}
  `];
}

function turnLog({ replay }) {
  const turns = replay?.turns || [];
  if (!turns.length) {
    return '<p class="empty-note">当前对局暂无手顺记录。</p>';
  }

  const itemsHtml = turns
    .map((t, idx) => {
      const p = (replay.participants || []).find((x) => Number(x.seat) === Number(t.seat));
      const role = t.role === 'landlord' ? '地主' : '农民';
      const action = t.action?.chineseLabel || t.action?.label || (t.action?.type === 'pass' ? '不出' : '叫分');
      const cot = extractTurnCotInfo(t);
      const preview = cot?.steps?.[0] || t.speech || '—';
      const delta = t.oracleEval?.blunderDelta;
      const deltaStr = Number.isFinite(delta) && delta <= -0.15 ? ` · ⚠ ${Math.round(delta * 100)}%` : '';

      return `<button type="button" class="turn-log-item" data-turn-idx="${idx}">
        <div class="turn-log-top">
          <span class="turn-log-actor">#${idx + 1} ${escapeHtml(p?.displayName || t.botId || '')} (${role})</span>
          <span class="turn-log-action">${escapeHtml(action)}${escapeHtml(deltaStr)}</span>
        </div>
        <div class="turn-log-preview">${escapeHtml(preview)}</div>
      </button>`;
    })
    .join('');

  return `<div class="turn-log-list">${itemsHtml}</div>`;
}

const turnIndex = (m, resolved) => clamp(resolved.segment?.sourceTurnIndex ?? 0, 0, m.replay.turns.length - 1);

function scorebug(m, resolved) {
  const { replay } = m;
  const idx = turnIndex(m, resolved);
  const turn = replay.turns[idx];
  const after = turn.stateAfter;
  const landlord = after.landlordSeat ?? replay.settlement.landlordSeat;
  const known = turn.phase === 'play';
  return seatsBug({
    seats: replay.participants.map((p) => ({ ...p, landlord: known && p.seat === landlord, cards: after.handCounts[p.seat], acting: p.seat === turn.seat })),
    prob: known ? turn.oracleEval?.landlordWinProbAfter : null,
    stage: `第 ${idx + 1} / ${replay.turns.length} 手`, clock: `${after.multiplier || 1} 倍`,
  });
}

function note(segment, pace) {
  if (pace === 'raw') return '';
  const act = String(segment.act || '');
  if (act === 'mirror_compare') return '同一副牌，换人来打的结果';
  if (act === 'bomb_impact' || segment.theme === 'crimson_rampage') return '慢放：炸弹翻倍';
  if (/mind_?read|xray/.test(act) || segment.theme === 'dark_gold') return '慢放：出牌前的推理';
  return '';
}

const atTurn = (edl, turn) => {
  const near = (s) => Math.abs((s.sourceTurnIndex ?? 0) - turn);
  const plays = edl.segments.filter((s) => s.act === 'play' || s.act === 'bid');
  return (plays.length ? plays : edl.segments).reduce((a, b) => (near(b) < near(a) ? b : a)).startFrame;
};

export const doudizhu = {
  id: 'doudizhu',
  tabs: [['live', '思维链'], ['log', '每一手']],
  views: [],
  paces: [['director', '带慢放'], ['raw', '匀速']],
  colorNote: true,
  proof: (meta) => ({
    desc: '画面由回放数据实时绘制。种子只决定发牌，出牌来自模型的实时调用，重跑不会完全相同；可以下载回放，核对文件校验值和调用日志。',
    label: '核对回放文件', command: `shasum -a 256 docs/${meta.replayUrl.replace('./', '')}`,
  }),
  edls: (replay, edited) => ({ director: edited, raw: rawEdl(replay) }),
  draw: (ctx, m, edl, frame, aspect, assets) => renderDdzFrame(ctx, m.replay, edl, frame, aspect, assets),
  carry: (from, to) => atTurn(to, from.segment?.sourceTurnIndex ?? 0),
  landing: (edl) => (edl.segments.find((s) => s.act === 'play') || edl.segments[0]).startFrame + 20,
  markers: (m, edl, pace) => (m.meta.highlights || []).map((h) => ({
    label: h.shortLabel || h.label, title: h.label, frame: pace === 'director' ? h.frameIdx : atTurn(edl, h.sourceTurnIndex ?? 0),
  })),
  scorebug, note,
  parts: () => [],
  turnFrame: atTurn,
  panel: (tab, m, resolved) => (tab === 'log' ? [turnLog(m)] : inspector({ replay: m.replay, resolved })),
  activeTurn: turnIndex,
  schedule: (game, m) => matchList(game.matches, m.meta.id),
  standings: (m, lb, ui, matches) => {
    const mirrorEntries = m.replay.meta?.mirrorStandings || [];
    const tabs = mirrorEntries.length ? [['mirror', '同牌对照'], ['total', '总榜']] : null;
    const tab = tabs ? ui.standingsTab || 'mirror' : 'total';
    if (tab === 'mirror') {
      const matchIds = new Set(matches.map((x) => x.id));
      return { title: '同一副牌的对照', desc: '每个模型都拿同一手地主牌打一遍，运气因素被抵消。', tabs, tab, html: `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>地主模型</th>
            <th>厂商</th>
            <th>胜负</th>
            <th>倍率</th>
            <th>净分</th>
            <th>复式 IMP</th>
            <th>对局回放</th>
          </tr>
        </thead>
        <tbody>
          ${mirrorEntries
            .map((e, idx) => {
              const isCur = e.matchId === m.meta.id;
              const canJump = e.matchId && matchIds.has(e.matchId);
              const imp = Number(e.duplicateImp ?? 0);
              const impClass = imp > 0 ? 'delta-pos' : imp < 0 ? 'delta-neg' : '';
              return `<tr class="${isCur ? 'is-highlighted' : ''}">
                <td><strong>${idx + 1}</strong></td>
                <td><span class="model-cell">${escapeHtml(e.displayName || e.modelId)}</span></td>
                <td>${escapeHtml(e.lab || '—')}</td>
                <td>${e.landlordWon ? '<span class="delta-pos">地主胜</span>' : '<span class="delta-neg">地主败</span>'}</td>
                <td>${e.multiplier ?? 1}×</td>
                <td>${e.rawScore > 0 ? '+' : ''}${e.rawScore ?? 0}</td>
                <td class="${impClass}">${imp > 0 ? '+' : ''}${imp}</td>
                <td>${
                  isCur
                    ? '<span class="mode-tag">当前播放</span>'
                    : canJump
                    ? `<button type="button" class="table-action-btn" data-jump-match="${escapeHtml(e.matchId)}">看此局</button>`
                    : '—'
                }</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    ` };
    }
    const rows = lb?.rankings || lb?.standings || [];
    return { title: '斗地主总榜', desc: 'BT 评分按全部对局的胜负关系拟合。', tabs, tab, html: `
    <table class="data-table">
      <thead>
        <tr>
          <th>#</th>
          <th>模型</th>
          <th>厂商</th>
          <th>BT 评分</th>
          <th>场次</th>
          <th>胜率</th>
          <th>复式 IMP</th>
          <th>均步失误</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((r, idx) => {
            const elo = r.btElo ?? r.elo ?? r.rating ?? 1500;
            const winRate =
              r.winRatePct !== undefined
                ? `${Number(r.winRatePct).toFixed(0)}%`
                : r.winRate !== undefined
                ? `${Math.round(Number(r.winRate) * 100)}%`
                : '—';
            const imp = r.totalDuplicateImp ?? r.duplicateImp ?? r.avgDuplicateImp ?? null;
            const blunder = r.avgBlunderDelta ?? r.avgBlunder ?? null;
            return `<tr>
              <td><strong>${r.rank ?? idx + 1}</strong></td>
              <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(r.colorHex || '#2563EB')}"></span>${escapeHtml(r.fullName || r.displayName || r.id)}</span></td>
              <td>${escapeHtml(r.lab || '—')}</td>
              <td><strong>${Math.round(elo)}</strong></td>
              <td>${r.matches ?? r.games ?? '—'}</td>
              <td>${winRate}</td>
              <td>${imp !== null ? `${imp > 0 ? '+' : ''}${Number(imp).toFixed(1)}` : '—'}</td>
              <td>${blunder !== null ? `${(Number(blunder) * 100).toFixed(1)}%` : '—'}</td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  ` };
  },
};
