/** Canvas, clock, timeline and transport controls. Knows nothing about any particular game. */
import { AssetStore, clamp, resolveTimelineFrame } from '../player/shared-utils.mjs';
import { escapeHtml } from './core.mjs';

const $ = (id) => document.getElementById(id);
const WIDE = { width: 1920, height: 1080 };
const PANEL_INTERVAL_MS = 130;

const clockText = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export class Stage {
  constructor({ onPanel, onNext }) {
    this.canvas = $('arena-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.assets = new AssetStore('./player/assets');
    this.onPanel = onPanel;
    this.onNext = onNext;
    this.frame = 0;
    this.speed = 1;
    this.pace = 'director';
    this.view = null;
    this.playing = false;
    this.quality = 1;
    this.times = [];
    this.panelAt = 0;
    this.bind();
  }

  bind() {
    $('btn-play').addEventListener('click', () => this.toggle());
    $('btn-big-play').addEventListener('click', () => this.play());
    this.canvas.addEventListener('click', () => this.toggle());
    const scrub = $('timeline');
    scrub.addEventListener('input', () => { this.pause(); this.seek(Number(scrub.value)); });
    $('speed').addEventListener('change', (e) => { this.speed = Number(e.target.value); });
    $('btn-restart').addEventListener('click', () => { this.seek(0); this.play(); });
    $('btn-next-now').addEventListener('click', () => this.onNext(this.next.id));
    $('btn-next-stay').addEventListener('click', () => this.cancelNext());
    const full = $('btn-fullscreen');
    if (document.fullscreenEnabled) {
      full.addEventListener('click', () => this.toggleFullscreen());
      document.addEventListener('fullscreenchange', () => {
        full.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
      });
    } else full.hidden = true;
    new ResizeObserver(() => { if (this.match) this.draw(); }).observe($('stage-frame'));
    document.addEventListener('visibilitychange', () => { this.last = 0; });
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('stage').requestFullscreen();
  }

  get edl() { return this.match.edls[this.pace]; }
  get lastFrame() { return this.edl.totalFrames - 1; }

  /** Show a loaded match. `frame` null picks a good opening picture. */
  async open(game, match, frame) {
    this.pause();
    this.cancelNext();
    this.game = game;
    this.match = match;
    match.at = (f) => resolveTimelineFrame(match.edls.director, f);
    if (!game.keepView || !game.views.some(([id]) => id === this.view)) this.view = game.initialView?.(match.meta) ?? null;
    this.next = game.next?.(match) || null;
    this.frame = clamp(Math.floor(frame ?? game.landing(this.edl)), 0, this.lastFrame);
    this.bumps = {};
    this.bugHtml = this.partsHtml = '';
    this.renderOptions();
    this.renderTimeline();
    $('btn-big-play').hidden = false;
    this.draw(true);
  }

  play() {
    if (this.playing || !this.match) return;
    if (this.frame >= this.lastFrame) this.frame = 0;
    this.cancelNext();
    this.playing = true;
    this.last = 0;
    this.carry = 0;
    $('btn-big-play').hidden = true;
    $('btn-play').textContent = '暂停';
    this.raf = requestAnimationFrame((t) => this.step(t));
  }

  pause() {
    cancelAnimationFrame(this.raf);
    this.playing = false;
    $('btn-play').textContent = '播放';
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  step(now) {
    if (!this.playing) return;
    if (this.last) {
      const dt = now - this.last;
      this.adapt(dt);
      this.carry += (Math.min(dt, 120) / 1000) * (this.edl.fps || 60) * this.speed;
      const whole = Math.floor(this.carry);
      this.carry -= whole;
      if (whole) {
        this.frame = Math.min(this.lastFrame, this.frame + whole);
        this.draw();
      }
      if (this.frame >= this.lastFrame) {
        this.pause();
        this.draw(true);
        this.offerNext();
        return;
      }
    }
    this.last = now;
    this.raf = requestAnimationFrame((t) => this.step(t));
  }

  /** Lower the 3D resolution on machines that cannot keep up; undo it if that was not the bottleneck. */
  adapt(dt) {
    if (!this.game.keepView || dt > 250 || this.adapted) return;
    this.times.push(dt);
    if (this.times.length < 90) return;
    const typical = this.times.sort((a, b) => a - b)[45];
    this.times = [];
    if (this.before && typical > this.before.typical * 0.9) {
      this.quality = this.before.quality;
      this.adapted = true;
    } else if (typical > 21 && this.quality > 0.45) {
      this.before = { typical, quality: this.quality };
      this.quality *= 0.75;
    } else this.adapted = true;
  }

  seek(frame) {
    this.cancelNext();
    this.frame = clamp(Math.floor(frame), 0, this.lastFrame);
    this.draw(true);
  }

  setPace(pace) {
    if (pace === this.pace) return;
    const at = resolveTimelineFrame(this.edl, this.frame);
    this.pace = pace;
    this.frame = clamp(this.game.carry(at, this.edl), 0, this.lastFrame);
    this.renderOptions();
    this.renderTimeline();
    this.draw(true);
  }

  setView(view) {
    if (!this.game.views.some(([id]) => id === view)) return;
    this.view = view;
    this.renderOptions();
    this.draw(true);
  }

  offerNext() {
    if (!this.next) return;
    let left = 6;
    const tell = () => { $('next-text').textContent = `${left} 秒后播放${this.next.label}`; };
    tell();
    $('next-up').hidden = false;
    this.nextTimer = setInterval(() => {
      left -= 1;
      if (left > 0) tell();
      else this.onNext(this.next.id);
    }, 1000);
  }

  cancelNext() {
    clearInterval(this.nextTimer);
    $('next-up').hidden = true;
  }

  size() {
    const box = $('stage-frame');
    const aspect = this.game.aspect?.(box.clientWidth) || WIDE;
    box.style.setProperty('--ar', `${aspect.width} / ${aspect.height}`);
    const scale = clamp((box.clientWidth * Math.min(2, devicePixelRatio || 1)) / aspect.width, 0.5, 1.5);
    const w = Math.round(aspect.width * scale);
    const h = Math.round(aspect.height * scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.labelPx = (11.5 * aspect.width) / Math.max(1, box.clientWidth);
    return aspect;
  }

  draw(force = false) {
    if (!this.match) return;
    const { game, match, edl } = this;
    const aspect = this.size();
    game.draw(this.ctx, match, edl, this.frame, aspect, this.assets, { view: this.view, quality: this.quality, labelPx: this.labelPx });
    const at = resolveTimelineFrame(edl, this.frame);

    const bug = game.scorebug(match, at);
    if (bug !== this.bugHtml) {
      this.bugHtml = bug;
      const el = $('scorebug');
      el.innerHTML = bug;
      for (const b of el.querySelectorAll('[data-bump]')) {
        const old = this.bumps[b.dataset.bump];
        if (old !== undefined && old !== b.textContent && this.playing) b.classList.add('is-bumped');
        this.bumps[b.dataset.bump] = b.textContent;
      }
    }
    const parts = game.parts(match, at, edl).map((p) => `<button type="button" class="part${p.current ? ' is-current' : ''}"${p.current ? ' aria-current="true"' : ''} ${p.matchId ? `data-jump-match="${escapeHtml(p.matchId)}"` : `data-seek="${p.frame}"`}>${escapeHtml(p.label)}${p.note ? `<small${p.color ? ` style="--team:${p.color}"` : ''}>${escapeHtml(p.note)}</small>` : ''}</button>`).join('');
    if (parts !== this.partsHtml) {
      this.partsHtml = parts;
      $('parts').innerHTML = parts;
      $('parts').hidden = !parts;
    }

    const scrub = $('timeline');
    scrub.value = this.frame;
    scrub.style.setProperty('--done', `${(this.frame / Math.max(1, this.lastFrame)) * 100}%`);
    const fps = edl.fps || 60;
    const text = `${clockText(this.frame / fps)} / ${clockText(edl.totalFrames / fps)}`;
    if ($('time-readout').textContent !== text) $('time-readout').textContent = text;
    const note = game.note(at.segment, this.pace);
    if ($('stage-note').textContent !== note) {
      $('stage-note').textContent = note;
      $('stage-note').hidden = !note;
    }

    const now = performance.now();
    if (force || !this.playing || now - this.panelAt > PANEL_INTERVAL_MS) {
      this.panelAt = now;
      this.onPanel(at, edl);
    }
  }

  renderOptions() {
    const group = (label, items, active, attr) => (items.length < 2 ? '' : `<div class="seg" role="group" aria-label="${label}">${items.map(([id, text]) => `<button type="button" ${attr}="${id}" aria-pressed="${id === active}">${text}</button>`).join('')}</div>`);
    $('options').innerHTML = group(this.game.viewLabel, this.game.views, this.view, 'data-view') + group('播放方式', this.game.paces, this.pace, 'data-pace');
  }

  renderTimeline() {
    const scrub = $('timeline');
    scrub.max = this.lastFrame;
    this.marks = this.game.markers(this.match, this.edl, this.pace);
    $('marks').innerHTML = this.marks.map((k) => `<i style="left:${((k.at ?? k.frame) / this.lastFrame) * 100}%;${k.color ? `--team:${k.color}` : ''}"${k.spoiler ? ' class="is-goal"' : ''}></i>`).join('');
    $('moments').innerHTML = this.marks.map((k) => `<button type="button" class="moment" data-seek="${k.frame}" title="${escapeHtml(k.title)}"${k.color ? ` style="--team:${k.color}"` : ''}>${escapeHtml(k.label)}</button>`).join('');
    $('moments-row').hidden = !this.marks.length;
  }
}
