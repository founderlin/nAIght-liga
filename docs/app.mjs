/** Spectator entry point: catalog, navigation, match loading and page panels. */
import { copyText, escapeHtml, fetchJson } from './app/core.mjs';
import { Stage } from './app/stage.mjs';

/** Loaded on first visit, so a track never waits for another track's renderer (football brings a 3D library). */
const GAMES = new Map([
  ['street-football-3v3', () => import('./app/games/football.mjs').then((m) => m.football)],
  ['tank-battle-royale', () => import('./app/games/tank.mjs').then((m) => m.tank)],
  ['doudizhu', () => import('./app/games/doudizhu.mjs').then((m) => m.doudizhu)],
]);
const DEFAULT_GAME = 'street-football-3v3';
const $ = (id) => document.getElementById(id);

const state = { page: null, game: null, match: null, tab: 'schedule', ui: {}, lastMatch: new Map() };
const cache = new Map();
let catalog;
let request = 0;

/** Fetch once; a failed request is forgotten so the next attempt retries. */
function once(url) {
  if (!cache.has(url)) cache.set(url, fetchJson(url).catch((err) => { cache.delete(url); throw err; }));
  return cache.get(url);
}

const stage = new Stage({ onPanel: renderPanel, onNext: (id) => loadMatch(state.game.id, id, 0, true) });

function showPage(page) {
  state.page = page;
  for (const btn of document.querySelectorAll('[data-page]')) {
    if (btn.dataset.page === page) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  const arena = GAMES.has(page);
  $('arena').hidden = !arena;
  $('ledger-view').hidden = page !== 'ledger';
  $('audit-view').hidden = page !== 'audit';
  if (!arena) stage.pause();
}

async function openPage(page) {
  if (GAMES.has(page)) return loadMatch(page, state.lastMatch.get(page));
  request += 1;
  showPage(page);
  history.replaceState(null, '', `?page=${page}`);
  try {
    if (page === 'ledger') {
      const [{ renderLedger }, data] = await Promise.all([import('./app/views/ledger.mjs'), once(catalog.tokenLedgerUrl)]);
      renderLedger(data, $('ledger-content'));
    } else {
      const { openAudit } = await import('./app/views/audit.mjs');
      await openAudit(catalog.audit);
    }
  } catch (err) {
    console.error(err);
    $(page === 'ledger' ? 'ledger-content' : 'audit-call-list').innerHTML = '<p class="empty-note">数据加载失败，请重新打开这一页。</p>';
  }
  return undefined;
}

async function loadMatch(gameId, matchId, frame = null, autoplay = false) {
  const ticket = ++request;
  const entry = catalog.games[gameId];
  const meta = entry.matches.find((m) => m.id === matchId) || entry.matches.find((m) => m.id === entry.featuredMatchId) || entry.matches[0];
  const keepPlaying = autoplay || (stage.playing && state.game?.id === gameId);
  stage.pause();
  stage.cancelNext();
  showPage(gameId);
  $('stage-loading').textContent = '正在加载回放';
  $('stage-loading').hidden = false;
  try {
    const [adapter, replay, edited, board, cards] = await Promise.all([
      GAMES.get(gameId)(), once(meta.replayUrl), meta.edlUrl ? once(meta.edlUrl) : null, once(entry.leaderboardUrl), entry.codeCardsUrl ? once(entry.codeCardsUrl) : null,
    ]);
    await stage.assets.preloadLogos([replay.boss, ...(replay.swarm || []), ...(replay.roster || []), ...(replay.fighters || []), ...(replay.participants || []), ...(replay.meta?.mirrorStandings || [])]);
    if (gameId === 'doudizhu') await stage.assets.preloadAllPokerCards();
    if (ticket !== request) return;

    const changedGame = state.game !== adapter;
    state.game = adapter;
    state.board = board;
    state.match = { meta, replay, game: entry, cards: new Map((cards?.cards || []).map((c) => [c.id, c])), edls: adapter.edls(replay, edited, meta) };
    state.ui = { codeId: changedGame ? null : state.ui.codeId };
    if (changedGame) state.tab = 'live';
    state.lastMatch.set(gameId, meta.id);
    $('stage-loading').hidden = true;
    renderTabs();
    await stage.open(adapter, state.match, frame);
    renderStandings();
    renderProof();
    document.title = `${meta.title} · harzva.online`;
    const url = new URLSearchParams({ game: gameId, match: meta.id });
    if (frame) url.set('frame', String(stage.frame));
    history.replaceState(null, '', `?${url}`);
    if (keepPlaying) stage.play();
  } catch (err) {
    if (ticket !== request) return;
    console.error(err);
    $('stage-loading').innerHTML = `<span>回放加载失败</span><button type="button" class="cta-btn" data-jump-match="${escapeHtml(meta.id)}">重试</button>`;
  }
}

function renderTabs() {
  $('rail-tabs').innerHTML = [...state.game.tabs, ['schedule', '赛程']].map(([id, label]) => `<button type="button" role="tab" id="tab-${id}" aria-controls="rail-body" aria-selected="${id === state.tab}" tabindex="${id === state.tab ? 0 : -1}" data-tab="${id}">${label}</button>`).join('');
  $('rail-body').setAttribute('aria-labelledby', `tab-${state.tab}`);
  $('rail-body').replaceChildren();
  $('rail-body').scrollTop = 0;
}

function selectTab(tab) {
  state.tab = tab;
  renderTabs();
  stage.draw(true);
  if (tab === 'schedule') $('rail-body').querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
}

/** The panel is a list of blocks; only blocks whose markup changed are replaced, so clicks and scroll survive playback. */
function renderPanel(at, edl) {
  const { game, match, tab, ui } = state;
  const blocks = tab === 'schedule' ? [game.schedule(match.game, match)] : game.panel(tab, match, at, ui, edl);
  const body = $('rail-body');
  while (body.children.length > blocks.length) body.lastElementChild.remove();
  blocks.forEach((html, i) => {
    const el = body.children[i] || body.appendChild(Object.assign(document.createElement('div'), { className: 'rail-block' }));
    if (el.source === html) return;
    el.source = html;
    el.innerHTML = html;
  });
  if (tab === 'log') {
    const idx = game.activeTurn(match, at);
    if (body.dataset.turn !== String(idx) || !body.querySelector('.turn-log-item.is-active')) {
      body.dataset.turn = String(idx);
      body.querySelector('.turn-log-item.is-active')?.classList.remove('is-active');
      const row = body.querySelector(`[data-turn-idx="${idx}"]`);
      row?.classList.add('is-active');
      if (row) body.scrollTop = row.offsetTop - body.clientHeight / 2;
    }
  }
}

function renderStandings() {
  const s = state.game.standings(state.match, state.board, state.ui, state.match.game.matches);
  $('standings-title').textContent = s.title;
  $('standings-desc').textContent = s.desc;
  $('standings-tabs').hidden = !s.tabs;
  $('standings-tabs').innerHTML = (s.tabs || []).map(([id, label]) => `<button type="button" data-standings="${id}" aria-pressed="${id === s.tab}">${label}</button>`).join('');
  $('standings-body').innerHTML = s.html;
}

function renderProof() {
  const { meta, game } = state.match;
  const hash = (label, value) => (value ? `<div><dt>${label}</dt><dd><button type="button" class="hash" data-copy="${escapeHtml(value)}" title="点击复制">${escapeHtml(value.slice(0, 16))}…</button></dd></div>` : '');
  const { desc, label, command } = state.game.proof(meta);
  $('proof-desc').textContent = desc;
  $('proof-list').innerHTML = `
    <div><dt>随机种子</dt><dd>${escapeHtml(meta.seed ?? '—')}</dd></div>
    <div><dt>引擎</dt><dd>${escapeHtml(meta.engineLabel || game.engineLabel)}</dd></div>
    ${hash('回放文件 SHA-256', meta.replaySha256)}${hash('逐帧轨迹 SHA-256', meta.trajectorySha256)}
    <div class="is-wide"><dt>${label}</dt><dd><button type="button" class="hash" data-copy="${escapeHtml(command)}" title="点击复制">${escapeHtml(command)}</button></dd></div>
    <div><dt>原始数据</dt><dd><a href="${escapeHtml(meta.replayUrl)}" download>下载回放 JSON</a></dd></div>`;
  $('btn-why-color').hidden = !state.game.colorNote;
}

function openBotCode(id) {
  state.ui.codeId = id;
  selectTab('code');
  if (matchMedia('(max-width: 1080px)').matches) $('rail').scrollIntoView({ block: 'start' });
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.page) openPage(d.page);
  else if (d.tab) { selectTab(d.tab); $(`tab-${d.tab}`).focus(); }
  else if (d.view) stage.setView(d.view);
  else if (d.pace) stage.setPace(d.pace);
  else if (d.seek) stage.seek(Number(d.seek));
  else if (d.jumpMatch) loadMatch(state.page, d.jumpMatch, null, false);
  else if (d.openBotCode) openBotCode(d.openBotCode);
  else if (d.turnIdx) stage.seek(state.game.turnFrame(stage.edl, Number(d.turnIdx)));
  else if (d.pickTank !== undefined) { state.ui.tankId = d.pickTank || null; stage.draw(true); }
  else if (d.standings) { state.ui.standingsTab = d.standings; renderStandings(); }
  else if (d.copy) copyText(d.copy, '');
  else if (d.copyCode) copyText(state.match.cards.get(d.copyCode).sourceCode, '源码');
  else if (d.copyFrom) copyText($(d.copyFrom).textContent, '思维链');
});

$('rail-tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  e.stopPropagation();
  const tabs = [...$('rail-tabs').children].map((b) => b.dataset.tab);
  const tab = tabs[(tabs.indexOf(state.tab) + step + tabs.length) % tabs.length];
  selectTab(tab);
  $(`tab-${tab}`).focus();
});

document.addEventListener('keydown', (e) => {
  if (!GAMES.has(state.page) || !state.match || e.metaKey || e.ctrlKey || e.altKey || $('dialog-why-color').open) return;
  if (e.target.closest('input, select, textarea, pre')) return;
  if (e.key === ' ' && !e.target.closest('button, summary, a')) stage.toggle();
  else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') stage.seek(stage.frame + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 15 : 120));
  else if (e.key === 'f' && document.fullscreenEnabled) stage.toggleFullscreen();
  else return;
  e.preventDefault();
});

$('btn-why-color').addEventListener('click', () => $('dialog-why-color').showModal());
$('btn-close-why').addEventListener('click', () => $('dialog-why-color').close());

/** Hooks for scripted checks. */
window.__spectatorApp = {
  stage,
  getState: () => ({ page: state.page, game: state.game?.id, matchId: state.match?.meta.id, frame: stage.frame, playing: stage.playing, pace: stage.pace, view: stage.view, tab: state.tab, quality: stage.quality, totalFrames: state.match ? stage.edl.totalFrames : 0 }),
  seekFrame: (f) => stage.seek(f),
  setSkin: (view) => stage.setView(view),
  switchToLedger: () => openPage('ledger'),
  openBotCode,
  loadMatch,
};

try {
  catalog = await fetchJson('./data/catalog.json');
  const params = new URLSearchParams(location.search);
  if (['ledger', 'audit'].includes(params.get('page'))) await openPage(params.get('page'));
  else {
    const wanted = params.get('match');
    const game = GAMES.has(params.get('game')) ? params.get('game')
      : [...GAMES.keys()].find((id) => catalog.games[id].matches.some((m) => m.id === wanted)) || DEFAULT_GAME;
    await loadMatch(game, wanted, params.has('frame') ? Number(params.get('frame')) || 0 : null);
  }
} catch (err) {
  console.error(err);
  $('stage-loading').textContent = '对局目录加载失败，请刷新页面。';
}
