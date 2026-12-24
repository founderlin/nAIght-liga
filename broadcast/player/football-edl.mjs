/**
 * Turns a street-football replay into a broadcast cut. Runs in the browser and in Node.
 *   buildFootballEdl(replay)                      live play, plus a slow-motion replay after every goal
 *   buildFootballEdl(replay, { replays: false })  live play only
 */
import { decodeFootballReplay } from './football-replay.mjs';

const FPS = 60;
const REPLAY_SPEED = 0.42;
const REPLAY_BEFORE = 84;
const REPLAY_AFTER = 20;
const CUT_AFTER_GOAL = 92;
const HOLD_FRAMES = 150;

function replaySource(replay) {
  if (replay.meta?.source) return replay.meta.source;
  const parts = replay.participants || [];
  if (replay.meta?.tournamentId === 'football_llm_pk' || parts.some((p) => p.isBaseline === false)) return 'generated-strategy';
  if (String(replay.meta?.matchId || '').startsWith('live_')) return 'live-model';
  return '';
}

const SOURCE_SUBTITLES = {
  'historical-demo': 'Historical demo recording',
  evaluation: 'Evaluation match recording',
  'generated-strategy': 'Generated-strategy recording',
  'live-model': 'Live model match',
  mock: 'Mock match recording',
};

function sourceSubtitle(source) {
  return SOURCE_SUBTITLES[source] || 'Match recording';
}

const FILLER = {
  theme: 'dark', camera: { mode: 'full', zoom: 1, focusId: null }, banner: null, highlightRef: null, subAct: 0,
  audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
};

export function buildFootballEdl(source, { replays = true } = {}) {
  const replay = decodeFootballReplay(source);
  const lastTick = replay.frames[replay.frames.length - 1].tick;
  const nameOf = (id) => replay.participants.find((p) => p.id === id)?.displayName || '';
  const segments = [];
  let frame = 0;
  const push = (seg) => {
    const span = Math.max(1, Math.round(seg.frames));
    delete seg.frames;
    segments.push({ ...FILLER, id: `seg_${String(segments.length).padStart(2, '0')}`, startFrame: frame, endFrame: frame + span, durationSec: Math.round((span / FPS) * 1000) / 1000, ...seg });
    frame += span;
  };
  const live = (from, to) => {
    if (to >= from) push({ act: 'full_realtime', speed: 1, sourceStartTick: from, sourceEndTick: to, frames: to - from + 1 });
  };

  let cursor = 1;
  if (replays) {
    for (const g of replay.events.filter((e) => e.type === 'goal')) {
      const cut = Math.min(lastTick, g.tick + CUT_AFTER_GOAL);
      live(cursor, cut);
      cursor = cut + 1;
      const from = Math.max(1, g.tick - REPLAY_BEFORE);
      const to = Math.min(lastTick, g.tick + REPLAY_AFTER);
      push({ act: 'goal_replay', speed: REPLAY_SPEED, sourceStartTick: from, sourceEndTick: to, frames: (to - from) / REPLAY_SPEED, goalTick: g.tick, goalTeam: g.team });
    }
  }
  live(cursor, lastTick);
  const [a, b] = replay.summary.score;
  push({
    act: 'winner', speed: 0, sourceStartTick: lastTick, sourceEndTick: lastTick, frames: HOLD_FRAMES,
    banner: { badge: `${replay.participants[0].displayName} ${a} : ${b} ${replay.participants[1].displayName}`, caption: replay.summary.winnerId ? `${nameOf(replay.summary.winnerId)} wins` : 'Draw', verdict: replay.summary.winnerId ? 'VICTORY' : 'DRAW' },
  });

  return {
    schema: 'botstudio.arena-edl/1', edition: replays ? 'broadcast' : 'full_realtime', fullRealtime: !replays,
    game: 'street-football-3v3', matchId: replay.meta.matchId, fps: FPS, totalFrames: frame, gameplayFrames: frame - HOLD_FRAMES,
    gameplayDurationSec: Math.round(((frame - HOLD_FRAMES) / FPS) * 1000) / 1000, durationSec: Math.round((frame / FPS) * 1000) / 1000,
    coverFrameIndex: Math.max(0, (segments.find((s) => s.act === 'goal_replay') || segments[0]).endFrame - 60),
    title: `nAIght-liga · ${a}:${b}`, subtitle: sourceSubtitle(replaySource(replay)), audioMode: 'mode_a_music_sfx',
    segments, sfxCues: [], commentaryCues: [],
  };
}

/** First frame at which a source tick is on screen in live play. */
export function frameForTick(edl, tick) {
  const seg = edl.segments.find((s) => s.act === 'full_realtime' && tick >= s.sourceStartTick && tick <= s.sourceEndTick);
  return seg ? seg.startFrame + (tick - seg.sourceStartTick) : 0;
}
