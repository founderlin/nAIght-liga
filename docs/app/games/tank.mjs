/** Tank track: free-for-all, 1v10, best of five and king-of-the-hill replays. */
import { clamp } from '../../player/shared-utils.mjs';
import { renderTankFrame } from '../../player/tank-canvas.mjs';
import { renderBoss1v10Frame } from '../../player/boss-1v10-canvas.mjs';
import { renderDuel1v1Frame } from '../../player/duel-1v1-canvas.mjs';
import { renderGauntletKothFrame } from '../../player/gauntlet-koth-canvas.mjs';
import { escapeHtml, frameAt, logoHtml, nearestSegmentFrame } from '../core.mjs';
import { duelBug, fieldBug } from '../scorebug.mjs';
import { codePanel, matchList } from '../panels.mjs';

const RENDERERS = {
  'tank-boss-1v10': renderBoss1v10Frame, 'tank-duel-bo5': renderDuel1v1Frame, 'tank-gauntlet-koth': renderGauntletKothFrame,
};

const partOf = (s) => s?.roundIndex ?? s?.boutIndex ?? 0;

/** The same replay at 1:1 speed with no cuts. */
function rawEdl(replay, rendererKind = '') {
  const fps = 60;
  if (replay.schema === 'botstudio.arena-duel-bo5/1' || rendererKind === 'tank-duel-bo5') {
    const rounds = replay.rounds || [];
    const segments = [];
    let cursor = 0;
    for (let i = 0; i < rounds.length; i++) {
      const fr = rounds[i]?.frames || [];
      const firstTick = fr[0]?.tick ?? 0;
      const lastTick = fr[fr.length - 1]?.tick ?? 1;
      const span = Math.max(2, lastTick - firstTick + 1);
      segments.push({
        id: `raw_round_${i}`,
        act: 'round_battle',
        theme: 'light',
        roundIndex: i,
        startFrame: cursor,
        endFrame: cursor + span,
        sourceStartTick: firstTick,
        sourceEndTick: lastTick,
      });
      cursor += span;
    }
    return {
      schema: 'botstudio.arena-edl/1',
      game: 'tank-duel-bo5',
      matchId: replay.meta?.matchId || 'duel_raw',
      fps,
      totalFrames: Math.max(2, cursor),
      durationSec: Number((Math.max(2, cursor) / fps).toFixed(3)),
      segments,
    };
  }
  if (replay.schema === 'botstudio.arena-gauntlet-koth/1' || rendererKind === 'tank-gauntlet-koth') {
    const bouts = replay.bouts || replay.rounds || [];
    const segments = [];
    let cursor = 0;
    for (let i = 0; i < bouts.length; i++) {
      const fr = bouts[i]?.frames || [];
      const firstTick = fr[0]?.tick ?? 0;
      const lastTick = fr[fr.length - 1]?.tick ?? 1;
      const span = Math.max(2, lastTick - firstTick + 1);
      segments.push({
        id: `raw_bout_${i}`,
        act: 'bout_battle',
        theme: 'light',
        boutIndex: i,
        roundIndex: i,
        startFrame: cursor,
        endFrame: cursor + span,
        sourceStartTick: firstTick,
        sourceEndTick: lastTick,
      });
      cursor += span;
    }
    return {
      schema: 'botstudio.arena-edl/1',
      game: 'tank-gauntlet-koth',
      matchId: replay.meta?.matchId || 'koth_raw',
      fps,
      totalFrames: Math.max(2, cursor),
      durationSec: Number((Math.max(2, cursor) / fps).toFixed(3)),
      segments,
    };
  }
    const frames = replay.frames || [];
    const firstTick = frames[0]?.tick ?? 0;
    const lastTick = frames[frames.length - 1]?.tick ?? 1;
    const tickSpan = Math.max(1, lastTick - firstTick);
    const totalFrames = Math.max(2, tickSpan + 1);
    return {
      schema: 'botstudio.arena-edl/1',
      game: replay.game || 'tank-battle-royale',
      matchId: replay.meta?.matchId || 'tank_raw',
      fps,
      totalFrames,
      durationSec: Number((totalFrames / fps).toFixed(3)),
      segments: [
        {
          id: 'raw_linear_00',
          act: 'battle',
          theme: 'light',
          startFrame: 0,
          endFrame: totalFrames,
          sourceStartTick: firstTick,
          sourceEndTick: lastTick,
          camera: { mode: 'full', zoom: 1.0, focusId: null },
        },
      ],
    };
}

function participantsOf(replay) {
  if (!replay) return [];
  if (Array.isArray(replay.participants) && replay.participants.length) return replay.participants;
  if (Array.isArray(replay.fighters) && replay.fighters.length) return replay.fighters;
  if (replay.boss || Array.isArray(replay.swarm)) {
    return [...(replay.boss ? [replay.boss] : []), ...(replay.swarm || [])];
  }
  if (Array.isArray(replay.roster) && replay.roster.length) return replay.roster;
  return [];
}

function framesFor(replay, segment) {
  if (!replay) return [];
  if (Array.isArray(replay.rounds) && replay.rounds.length) {
    const idx = clamp(Number(segment?.roundIndex ?? segment?.boutIndex ?? 0), 0, replay.rounds.length - 1);
    return replay.rounds[idx]?.frames || [];
  }
  if (Array.isArray(replay.bouts) && replay.bouts.length) {
    const idx = clamp(Number(segment?.boutIndex ?? segment?.roundIndex ?? 0), 0, replay.bouts.length - 1);
    return replay.bouts[idx]?.frames || [];
  }
  return replay.frames || [];
}

function findNearestDecisionChainFrame(frames, targetTick, tankId) {
  if (!frames?.length) return null;
  const idx = frames.findIndex((f) => (f.tick ?? 0) >= targetTick);
  const center = idx >= 0 ? idx : frames.length - 1;
  // Look within +/- 15 ticks for an explicit decisionChain / decisionChainsById entry
  for (let delta = 0; delta <= 20; delta++) {
    for (const dir of delta === 0 ? [0] : [-1, 1]) {
      const i = center + dir * delta;
      if (i < 0 || i >= frames.length) continue;
      const fr = frames[i];
      if (tankId && fr.decisionChainsById?.[tankId]) {
        return { frame: fr, chain: fr.decisionChainsById[tankId] };
      }
      if (!tankId && fr.decisionChain) {
        return { frame: fr, chain: fr.decisionChain };
      }
    }
  }
  return null;
}

function deriveTankDecisionFallback(replay, frame, tankId) {
  const tanks = frame?.tanks || [];
  const me = tanks.find((t) => t.id === tankId) || tanks.find((t) => t.alive) || tanks[0];
  if (!me) return null;
  const p = (replay.participants || []).find((x) => x.id === me.id) || { id: me.id, displayName: me.id };
  const bullets = frame?.bullets || [];
  const aliveOthers = tanks.filter((t) => t.alive && t.id !== me.id);

  let nearestEnemy = null;
  let nearestEnemyDist = Infinity;
  for (const o of aliveOthers) {
    const d = Math.hypot((o.x ?? 0) - (me.x ?? 0), (o.y ?? 0) - (me.y ?? 0));
    if (d < nearestEnemyDist) {
      nearestEnemyDist = d;
      nearestEnemy = o;
    }
  }

  let nearestBulletDist = Infinity;
  for (const b of bullets) {
    const d = Math.hypot((b.x ?? 0) - (me.x ?? 0), (b.y ?? 0) - (me.y ?? 0));
    if (d < nearestBulletDist) nearestBulletDist = d;
  }

  const mvTxt = me.mv > 0 ? '前进' : me.mv < 0 ? '倒车' : '制动';
  const tnTxt = me.tn > 0 ? '右转' : me.tn < 0 ? '左转' : '稳向';
  const shTxt = me.sh ? ' + 开火' : '';
  const actionLabel = me.alive ? `${mvTxt}${tnTxt}${shTxt}` : '已淘汰（观战中）';
  const enemyName = nearestEnemy
    ? (replay.participants || []).find((x) => x.id === nearestEnemy.id)?.displayName || nearestEnemy.id
    : '无对手';

  return {
    actorId: me.id,
    actorName: p.displayName || me.id,
    telemetrySource: p.telemetryNative ? 'bot' : 'engine_fallback',
    tacticTag: me.alive ? (nearestBulletDist < 95 ? '贴弹规避' : me.sh ? '火力压制' : '迷宫机动占位') : '已阵亡',
    actionLabel,
    activeBullets: bullets.length,
    minClearancePx: Number.isFinite(nearestBulletDist) ? Number(nearestBulletDist.toFixed(1)) : null,
    steps: me.alive
      ? [
          `感知: 在场 ${bullets.length} 枚子弹 · 最近对手 ${enemyName} (${Number.isFinite(nearestEnemyDist) ? Math.round(nearestEnemyDist) + 'px' : '—'})`,
          `评估: ${Number.isFinite(nearestBulletDist) && nearestBulletDist < 110 ? `最近来弹 ${Math.round(nearestBulletDist)}px · 高危闪避` : '弹道净空安全 · 寻找折射线'}`,
          `执行: ${actionLabel}`,
        ]
      : [
          `状态: 该 AI 坦克已于本局早些时刻被击毁`,
          `评估: 仍可切换查看其完整 bot.js 源码或点选其他存活坦克`,
          `执行: 观战模式`,
        ],
  };
}

function inspector({ replay, meta, resolved, cards, ui }) {
  const tick = Math.round(resolved.sourceTick ?? 0);
  const frames = framesFor(replay, resolved.segment);
  const participants = participantsOf(replay);
  const frame = frameAt(frames, tick);
  if (!frame) return [];

  // Auto-select highlight focus actor if user hasn't pinned a specific tank
  const hl = resolved.segment?.highlightRef
    ? (replay.highlights || []).find((h) => h.id === resolved.segment.highlightRef)
    : null;
  const tanks = frame.tanks || [];
  const aliveTanks = tanks.filter((t) => t.alive);
  let focusId = ui.tankId;
  if (!focusId || !participants.some((p) => p.id === focusId)) {
    focusId = hl?.actorId || frame.decisionChain?.actorId || aliveTanks[0]?.id || participants[0]?.id;
  }


  const participant = participants.find((p) => p.id === focusId) || participants[0];
  const baseBotId = participant?.botId || participant?.sourceBotId || focusId;
  const card =
    cards.get(focusId) ||
    cards.get(baseBotId) ||
    (replay.botsCodeCards || []).find((c) => c.id === focusId);

  // Pull real decisionChain from enriched replay if available, else derive cleanly from frame
  let dc = frame.decisionChainsById?.[focusId] || (frame.decisionChain?.actorId === focusId ? frame.decisionChain : null);
  if (!dc) {
    const near = findNearestDecisionChainFrame(frames, tick, focusId);
    if (near) dc = near.chain;
  }
  if (!dc) {
    dc = deriveTankDecisionFallback({ ...replay, participants }, frame, focusId);
  }

  const isNative = dc?.telemetrySource === 'bot' || Boolean(participant?.telemetryNative);
  const sourceLabel = isNative ? '源码自带遥测' : '由引擎状态推导';
  const tankState = tanks.find((t) => t.id === focusId);

  const chipHtml = participants
    .map((p) => {
      const ts = tanks.find((t) => t.id === p.id);
      const isDead = ts && !ts.alive;
      const isAct = p.id === focusId;
      return `<button type="button" class="tank-chip${isAct ? ' is-active' : ''}${isDead ? ' is-dead' : ''}" data-pick-tank="${escapeHtml(p.id)}" title="${escapeHtml(p.fullName || p.displayName)}">
        <span class="color-dot" style="background:${escapeHtml(p.colorHex || '#2563EB')}"></span>
        <span>${escapeHtml(p.displayName)}</span>
      </button>`;
    })
    .join('');

  const stepsHtml = (dc?.steps || [])
    .map(
      (step, idx) => `<li class="cot-step-item">
        <span class="step-idx">${idx + 1}</span>
        <span>${escapeHtml(step)}</span>
      </li>`
    )
    .join('');

  const tagsHtml = (card?.tacticTags || [])
    .map((t) => `<span class="tactic-tag">${escapeHtml(t)}</span>`)
    .join('');

  const snippetHtml = card?.keySnippet
    ? `<div>
        <div class="block-heading">
          <span>核心策略代码摘录${card.keySnippetLines ? ` (L${card.keySnippetLines[0]}–L${card.keySnippetLines[1]})` : ''}</span>
          <button type="button" class="inline-link-btn" data-open-bot-code="${escapeHtml(focusId)}">查看完整 bot.js</button>
        </div>
        <pre class="snippet-pre"><code>${escapeHtml(card.keySnippet)}</code></pre>
      </div>`
    : `<button type="button" class="inline-link-btn" data-open-bot-code="${escapeHtml(focusId)}">查看完整 bot.js 源码</button>`;

  return [`
    <div class="actor-header">
      <div class="actor-identity">
        ${logoHtml(participant)}
        <div>
          <h3 class="actor-name">${escapeHtml(participant?.fullName || participant?.displayName || focusId)}</h3>
          <div class="actor-sub">TICK #${tick} · ${tankState?.alive ? '存活对抗中' : '已淘汰'} · ${escapeHtml(dc?.tacticTag || '战术机动')}</div>
        </div>
      </div>
      <span class="source-tag${isNative ? '' : ' is-fallback'}">${escapeHtml(sourceLabel)}</span>
    </div>

    <div class="metrics-grid">
      <div class="metric-cell">
        <span class="metric-label">场上存活 / 活跃子弹</span>
        <span class="metric-value">${aliveTanks.length} / ${(frame.bullets || []).length} 弹</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">当前控制输出</span>
        <span class="metric-value">${escapeHtml(dc?.actionLabel || '—')}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">生成模式 / 平均帧耗</span>
        <span class="metric-value">${escapeHtml(card?.evalMode || participant?.evalMode || 'Z0')} · ${card?.smokeStats?.avgCpuMs ? card.smokeStats.avgCpuMs + 'ms' : '—'}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">代码校验 (SHA-256)</span>
        <span class="metric-value">${escapeHtml((card?.codeSha256 || participant?.codeSha256 || '').slice(0, 10) || '—')}</span>
      </div>
    </div>

    <div>
      <h4 class="block-heading"><span>感知 → 评估 → 执行</span></h4>
      <ol class="cot-step-list">${stepsHtml}</ol>
    </div>`, `
    ${tagsHtml ? `<div><h4 class="block-heading"><span>源码里的策略</span></h4><div class="tactic-tags">${tagsHtml}</div></div>` : ''}

    ${snippetHtml}`, `
    <div>
      <h4 class="block-heading">
        <span>点选坦克跟随</span>
        ${ui.tankId ? '<button type="button" class="inline-link-btn" data-pick-tank="">自动跟随</button>' : ''}
      </h4>
      <div class="tank-chip-list">${chipHtml}</div>
    </div>
  `];
}

function scorebug(m, resolved) {
  const { replay } = m;
  const part = partOf(resolved.segment);
  const tick = resolved.sourceTick ?? 0;
  const frame = frameAt(framesFor(replay, resolved.segment), tick) || {};
  const ended = /winner|outro|transition|kill_cam/.test(resolved.segment?.act || '');
  const seconds = `${(tick / 60).toFixed(0)} 秒`;
  if (replay.boss) {
    return duelBug({
      home: { ...replay.boss, name: replay.boss.displayName, colorHex: '#F8FAFC', score: frame.bossHp ?? replay.boss.maxHp, note: '宗师生命' },
      away: { name: '黑甲十将', colorHex: '#64748B', score: frame.swarmAlive ?? replay.swarm.length, note: '剩余对手' },
      clock: seconds, stage: '1 打 10',
    });
  }
  if (replay.rounds) {
    const r = replay.rounds[part];
    const score = ended ? r.scoreAfter : r.scoreBefore;
    const [home, away] = replay.fighters.map((f) => ({ ...f, name: f.displayName, score: score[f.id] }));
    return duelBug({ home, away, clock: seconds, stage: `第 ${part + 1} 局，共 ${replay.rounds.length} 局` });
  }
  if (replay.bouts) {
    const b = replay.bouts[part];
    const who = (id) => replay.roster.find((p) => p.id === id);
    const streak = ended && b.winnerId === b.kingId ? b.kingStreakAfter : b.kingStreakBefore;
    return duelBug({
      home: { ...who(b.kingId), name: b.kingName, score: streak, note: '擂主连胜' },
      away: { ...who(b.challengerId), name: b.challengerName, score: ended && b.winnerId === b.challengerId ? 1 : 0, note: '挑战者' },
      clock: seconds, stage: `擂台第 ${part + 1} 场，共 ${replay.bouts.length} 场`,
    });
  }
  const alive = new Map((frame.tanks || []).map((t) => [t.id, t.alive]));
  return fieldBug({
    items: replay.participants.map((p) => ({ ...p, out: !alive.get(p.id) })),
    clock: seconds, stage: `存活 ${[...alive.values()].filter(Boolean).length} / ${replay.participants.length}`,
  });
}

function parts(m, resolved, edl) {
  const list = m.replay.rounds || m.replay.bouts;
  if (!list) return [];
  const current = partOf(resolved.segment);
  return list.map((r, i) => ({
    label: m.replay.rounds ? `第 ${i + 1} 局` : r.challengerName,
    note: i < current ? `${(m.replay.roster || m.replay.fighters).find((p) => p.id === r.winnerId)?.displayName} 胜` : '',
    current: i === current,
    frame: edl.segments.find((s) => /battle/.test(s.act) && partOf(s) === i)?.startFrame ?? 0,
  }));
}

function note(segment, pace) {
  if (pace === 'raw') return '';
  const act = String(segment.act || '');
  if (/hook/.test(act)) return '高光预览';
  if (/sniper|kill_cam/.test(act) || segment.theme === 'dark_cyan') return '慢放：击杀弹道';
  if (/xray/.test(act)) return '慢放：威胁扫描';
  if (segment.theme === 'crimson_rampage') return '只剩两台，墙体开始坍塌';
  return '';
}

export const tank = {
  id: 'tank-battle-royale',
  tabs: [['live', '决策链'], ['code', '源码']],
  views: [['clean_light', '白黑'], ['classic_battle_city', '红砖']],
  viewLabel: '战场',
  paces: [['director', '带慢放'], ['raw', '原速']],
  initialView: (meta) => meta.defaultSkin || 'clean_light',
  colorNote: true,
  proof: () => ({
    desc: '画面由回放数据实时绘制。引擎是确定性的，相同的程序和种子会打出相同的结果。',
    label: '检查引擎的确定性', command: 'node --test tank/test/tank.test.mjs',
  }),
  edls: (replay, edited, meta) => ({ director: edited, raw: rawEdl(replay, meta.renderer) }),
  draw: (ctx, m, edl, frame, aspect, assets, { view }) => (RENDERERS[m.meta.renderer] || renderTankFrame)(ctx, m.replay, edl, frame, aspect, assets, { skin: view }),
  carry: (from, to) => nearestSegmentFrame(to, (s) => partOf(s) === partOf(from.segment) && Number.isFinite(s.sourceStartTick), from.sourceTick ?? 0),
  landing: (edl) => {
    const s = edl.segments.find((x) => /battle/.test(x.act)) || edl.segments[0];
    return Math.min(s.startFrame + 90, s.endFrame - 1);
  },
  markers: (m, edl, pace) => (m.meta.highlights || []).map((h) => ({
    label: h.shortLabel || h.label, title: h.label,
    frame: pace === 'director' ? h.frameIdx : tank.carry(m.at(h.frameIdx), edl),
  })),
  scorebug, parts, note,
  panel: (tab, m, resolved, ui) => (tab === 'code'
    ? codePanel(m.cards, ui.codeId || ui.tankId, '十个模型各写一份 bot.js')
    : inspector({ replay: m.replay, resolved, cards: m.cards, ui })),
  schedule: (game, m) => matchList(game.matches, m.meta.id),
  standings: (m, lb) => {
    const rows = lb?.standings || [];
    return { title: '坦克总榜', desc: '按多局对战结果计算，可以打开每个模型写的完整程序。', html: `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>模型</th>
            <th>厂商</th>
            <th>生成模式</th>
            <th>Elo</th>
            <th>胜场 / 场次</th>
            <th>前三率</th>
            <th>总击杀</th>
            <th>折射击杀</th>
            <th>源码核验</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r) => {
              const isZ1 = String(r.evalMode || '').startsWith('Z1');
              return `<tr>
                <td><strong>${r.rank ?? '—'}</strong></td>
                <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(r.colorHex || '#2563EB')}"></span>${escapeHtml(r.fullName || r.displayName)}</span></td>
                <td>${escapeHtml(r.lab || '—')}</td>
                <td><span class="mode-tag${isZ1 ? ' is-z1' : ''}">${escapeHtml(r.evalMode || 'Z0')}</span></td>
                <td><strong>${Math.round(r.elo ?? 1500)}</strong></td>
                <td>${r.wins ?? 0} / ${r.matches ?? 5}</td>
                <td>${r.top3RatePct ?? 0}%</td>
                <td>${r.totalKills ?? 0}</td>
                <td>${r.ricochetKills ?? 0}</td>
                <td><button type="button" class="table-action-btn" data-open-bot-code="${escapeHtml(r.id)}">查看 bot.js</button></td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    ` };
  },
};
