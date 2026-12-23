/** Street football track: every tie is five games, each game is first to ten goals. */
import { buildFootballEdl, frameForTick } from '../../player/football-edl.mjs';
import { formatMatchClock, renderFootball3v3Frame } from '../../player/football-3v3-canvas.mjs';
import { eventLabel, footballTimeline, movementLabel, sampleFootball } from '../../player/football-timeline.mjs';
import { dot, escapeHtml, inkOn, nearestSegmentFrame } from '../core.mjs';
import { duelBug } from '../scorebug.mjs';
import { codePanel } from '../panels.mjs';

const STAGE = { final: '决赛', koth: '擂台赛', league: '联赛' };
const isLive = (s) => s.act !== 'goal_replay';

/** The clock and score stay at the goal while its replay runs. */
const tickOf = (resolved) => (resolved.segment.act === 'goal_replay' ? resolved.segment.goalTick + 1 : resolved.sourceTick);

const seriesOf = (game, m) => game.series.find((s) => s.id === m.meta.seriesId);
const winsBefore = (game, m, teamId) => seriesOf(game, m).gameIds.slice(0, m.meta.gameNo - 1)
  .filter((id) => game.matches.find((x) => x.id === id).winnerId === teamId).length;

function scorebug(m, resolved) {
  const tick = tickOf(resolved);
  const s = sampleFootball(footballTimeline(m.replay), tick);
  const side = (p, i) => ({
    name: p.nameZh, colorHex: p.colorHex, score: s.score[i], pips: { won: winsBefore(m.game, m, p.id), of: Math.ceil(seriesOf(m.game, m).gameIds.length / 2) },
  });
  const [home, away] = m.replay.participants.map(side);
  return duelBug({ home, away, clock: formatMatchClock(s.t), stage: `先进 ${m.replay.meta.scoreToWin} 球赢下本局` });
}

function parts(m) {
  const s = seriesOf(m.game, m);
  return s.gameIds.map((id, i) => {
    const g = m.game.matches.find((x) => x.id === id);
    const played = i < m.meta.gameNo - 1;
    const winner = m.replay.participants.find((p) => p.id === g.winnerId);
    return {
      label: `第 ${i + 1} 局`, matchId: id, current: id === m.meta.id,
      note: played ? `${winner.nameZh}胜` : '', color: played ? winner.colorHex : null,
    };
  });
}

/** Running totals, so the panel never shows more than the viewer has seen. */
const totalsCache = new WeakMap();
function totals(tl) {
  let t = totalsCache.get(tl);
  if (t) return t;
  const teamOf = (id) => tl.byId.get(id)?.team;
  const counts = tl.replay.events.map((e) => [e.tick, teamOf(e.playerId), {
    shot: 'shots', pass: 'passes', pass_complete: 'completed', steal: 'steals', slide_tackle: 'tackles', intercept: 'intercepts', save: 'saves', block: 'saves', slide_block: 'saves',
  }[e.type]]).filter(([, team, key]) => key && team !== undefined);
  const held = [new Uint32Array(tl.count + 1), new Uint32Array(tl.count + 1)];
  tl.frames.forEach((f, i) => {
    const team = f.ball.owner ? teamOf(f.ball.owner) : -1;
    for (const k of [0, 1]) held[k][i + 1] = held[k][i] + (team === k ? 1 : 0);
  });
  t = { counts, held };
  totalsCache.set(tl, t);
  return t;
}

function livePanel(m, resolved, ui, edl) {
  const tl = footballTimeline(m.replay);
  const tick = tickOf(resolved);
  const s = sampleFootball(tl, tick);
  const teams = m.replay.participants;
  const { counts, held } = totals(tl);
  const sum = [{}, {}];
  for (const [t, team, key] of counts) {
    if (t > tick) break;
    sum[team][key] = (sum[team][key] || 0) + 1;
  }
  const n = (team, key) => sum[team][key] || 0;
  const has = [held[0][s.i], held[1][s.i]];
  const total = has[0] + has[1] || 1;
  const rows = [
    ['控球', has.map((v) => Math.round((v / total) * 100)), '%'],
    ['射门', [n(0, 'shots'), n(1, 'shots')]],
    ['传球成功', [0, 1].map((k) => n(k, 'completed')), '', [0, 1].map((k) => ` / ${n(k, 'passes')}`)],
    ['抢断', [n(0, 'steals'), n(1, 'steals')]],
    ['铲断', [n(0, 'tackles'), n(1, 'tackles')]],
    ['拦截', [n(0, 'intercepts'), n(1, 'intercepts')]],
    ['扑救与封堵', [n(0, 'saves'), n(1, 'saves')]],
  ];
  const squads = teams.map((t, k) => `<div class="squad" style="--team:${t.colorHex};--team-ink:${inkOn(t.colorHex)}">
      <h4>${escapeHtml(t.nameZh)}</h4>
      ${s.players.map((p, i) => (p.team !== k ? '' : `<div class="squad-row${p.hasBall ? ' has-ball' : ''}">
        <b>${p.slot + 1}</b><span>${escapeHtml(movementLabel(tl, s, i))}</span>
        <i class="stamina" title="体能 ${Math.round(p.stamina * 100)}%"><i style="width:${Math.round(p.stamina * 100)}%"></i></i></div>`)).join('')}
    </div>`).join('');
  const goals = tl.goals.filter((g) => g.tick <= tick);
  return [
    `<div class="squads">${squads}</div>`,
    `<div class="stat-rows" style="--home:${teams[0].colorHex};--away:${teams[1].colorHex}">${rows.map(([label, [a, b], unit = '', extra = ['', '']]) => {
      const share = a + b ? (a / (a + b)) * 100 : 50;
      return `<div class="stat-row${a + b ? '' : ' is-empty'}"><b>${a}${unit}<small>${extra[0]}</small></b><span>${label}</span><b>${b}${unit}<small>${extra[1]}</small></b><i style="--share:${share.toFixed(1)}%"></i></div>`;
    }).join('')}</div>`,
    goals.length ? `<div><h4 class="block-heading"><span>进球</span></h4><ol class="goal-list">${goals.slice().reverse().map((g) => `<li><button type="button" data-seek="${goalFrame(edl, g)}">
        <time>${formatMatchClock(g.t)}</time>${dot(teams[g.team].colorHex)}<span>${escapeHtml(eventLabel(g))}${g.playerId ? `<small>${Number(g.playerId.split('#')[1]) + 1} 号${g.assistId ? `，${Number(g.assistId.split('#')[1]) + 1} 号助攻` : ''}</small>` : ''}</span><strong>${g.score.join(' : ')}</strong></button></li>`).join('')}</ol></div>` : '<p class="empty-note">还没有进球。</p>',
  ];
}

/** Start a little before the goal so the build-up is visible. */
const goalFrame = (edl, g) => Math.max(0, frameForTick(edl, Math.max(1, g.tick - 150)));

function markers(m, edl) {
  const tl = footballTimeline(m.replay);
  const teams = m.replay.participants;
  const goals = tl.goals.map((g) => ({ frame: goalFrame(edl, g), at: frameForTick(edl, g.tick), label: `${formatMatchClock(g.t)} ${eventLabel(g)}`, title: `${teams[g.team].nameZh} ${eventLabel(g)}`, color: teams[g.team].colorHex, spoiler: true }));
  const other = (m.meta.highlights || []).filter((h) => h.kind !== 'goal' && !tl.goals.some((g) => Math.abs(g.tick - h.tick) < 4)).map((h) => {
    const team = teams.find((p) => p.id === h.actorId);
    return { frame: nearestSegmentFrame(edl, isLive, Math.max(1, h.tick - 90)), at: frameForTick(edl, h.tick), label: h.label, title: h.label, color: team?.colorHex };
  });
  return [...goals, ...other].sort((a, b) => a.at - b.at);
}

function schedule(game, m) {
  const team = (id) => m.cards.get(id);
  const row = (s) => {
    const active = s.id === m.meta.seriesId;
    const line = (id, k) => `<span class="tie-team${s.winnerId === id ? ' is-winner' : ''}">${dot(team(id).colorHex)}${escapeHtml(team(id).nameZh)}<b>${s.wins[k]}</b></span>`;
    const label = s.stage === 'koth' ? `第 ${s.bout} 擂` : '';
    return `<li><button type="button" class="tie${active ? ' is-active' : ''}" data-jump-match="${s.gameIds[0]}">${line(s.homeId, 0)}${line(s.awayId, 1)}${label ? `<small>${label}${s.dethroned ? '，擂主易位' : ''}</small>` : ''}</button></li>`;
  };
  return ['final', 'koth', 'league'].map((stage) => {
    const list = game.series.filter((s) => s.stage === stage);
    return list.length ? `<section class="ties"><h4 class="block-heading"><span>${STAGE[stage]}</span></h4><ul>${list.map(row).join('')}</ul></section>` : '';
  }).join('');
}

function standings(m, lb) {
  return {
    title: '联赛排名',
    desc: '六支内置陪练队单循环，每场打满五局，每局先进十球者胜。陪练队是固定程序，不是大模型的作品。',
    html: `<table class="data-table"><thead><tr><th>#</th><th>球队</th><th>打法</th><th>胜 - 负</th><th>小局</th><th>进球</th><th>失球</th><th>净胜</th><th>近五场</th><th>每局射门</th><th>每局抢断</th><th>每局铲断</th><th></th></tr></thead><tbody>
      ${(lb?.standings || []).map((r) => `<tr>
        <td><strong>${r.rank}</strong></td>
        <td><span class="model-cell">${dot(r.colorHex)}${escapeHtml(r.nameZh)}</span></td>
        <td class="is-wrap">${escapeHtml(r.tagline)}</td>
        <td><strong>${r.wins} - ${r.losses}</strong></td><td>${r.gamesWon} - ${r.gamesLost}</td>
        <td>${r.goalsFor}</td><td>${r.goalsAgainst}</td><td>${r.goalsFor - r.goalsAgainst > 0 ? '+' : ''}${r.goalsFor - r.goalsAgainst}</td>
        <td><span class="form">${r.form.map((f) => `<i class="${f === 'W' ? 'is-win' : ''}">${f === 'W' ? '胜' : '负'}</i>`).join('')}</span></td>
        <td>${r.perGame.shots}</td><td>${r.perGame.steals}</td><td>${r.perGame.slideTackles}</td>
        <td><button type="button" class="table-action-btn" data-open-bot-code="${escapeHtml(r.id)}">源码</button></td></tr>`).join('')}
    </tbody></table>`,
  };
}

export const football = {
  id: 'street-football-3v3',
  tabs: [['live', '场上'], ['code', '源码']],
  views: [['broadcast', '转播'], ['close', '近景'], ['tactical', '战术']],
  viewLabel: '机位',
  paces: [['director', '进球慢放'], ['raw', '连续比赛']],
  initialView: () => 'broadcast',
  keepView: true,
  aspect: (cssWidth) => (cssWidth < 640 ? { width: 1200, height: 1050 } : null),
  proof: (meta) => ({
    desc: '画面由回放数据实时绘制。用同一份程序和种子重跑，会得到同样的结果。',
    label: '重跑这一局并比对', command: `node football/src/verify-published.mjs ${meta.id}`,
  }),
  edls: (replay) => ({ director: buildFootballEdl(replay), raw: buildFootballEdl(replay, { replays: false }) }),
  draw: (ctx, m, edl, frame, aspect, _assets, { view, quality, labelPx }) => renderFootball3v3Frame(ctx, m.replay, edl, frame, aspect, null, { camera: view, quality, labelPx }),
  carry: (from, to) => nearestSegmentFrame(to, isLive, from.sourceTick ?? 0),
  landing: () => 60,
  markers, scorebug, parts, schedule, standings,
  note: (segment) => (segment.act === 'goal_replay' ? '进球慢动作' : ''),
  panel: (tab, m, resolved, ui, edl) => (tab === 'code' ? codePanel(m.cards, ui.codeId || m.meta.homeId, '六支陪练队的程序') : livePanel(m, resolved, ui, edl)),
  next: (m) => {
    const ids = seriesOf(m.game, m).gameIds;
    const id = ids[ids.indexOf(m.meta.id) + 1];
    return id ? { id, label: `第 ${m.meta.gameNo + 1} 局` } : null;
  },
};
