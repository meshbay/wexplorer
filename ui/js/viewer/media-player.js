/**
 * Audio and video, with Windows Media Player-like controls. The file plays
 * natively when Chromium can decode it; otherwise (or when native playback
 * fails, or a video track decodes to nothing) it is streamed through ffmpeg,
 * and seeking restarts the stream at the requested time.
 */
import { h, clamp, mediaUrl } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { t, formatDuration } from '../lib/i18n.js';
import { tipped } from '../lib/tooltip.js';
import { placeIcon } from '../lib/file-icons.js';

// In full screen, the controls fade out after this much inactivity while playing.
const IDLE_MS = 3000;

let savedVolume = 1;
try { savedVolume = Number(localStorage.getItem('volume') ?? 1); } catch {}

export class MediaPlayer {
  constructor(entry, { compact = false, autoplay = true, onFullscreen } = {}) {
    this.entry = entry;
    this.compact = compact;
    this.autoplay = autoplay && !compact;
    this.onFullscreen = onFullscreen;
    this.isAudio = entry.category === 'audio';
    this.mode = 'native';
    this.offset = 0;
    this.duration = null;
    this.el = h('div', { class: ['mp', this.isAudio && 'audio', compact && 'compact'], tabindex: '0' });
    this.media = h(this.isAudio ? 'audio' : 'video', { class: 'mp-media', preload: 'metadata', playsinline: true });
    this.media.volume = clamp(savedVolume, 0, 1);
    this.stage = h('div', { class: 'mp-stage' });
    if (this.isAudio) {
      this.cover = h('div', { class: 'mp-cover' }, placeIcon('MUSIC', 96));
      this.tags = h('div', { class: 'mp-tags' }, h('div', { class: 'mp-title' }, entry.name));
      this.stage.append(h('div', { class: 'mp-audio' }, this.cover, this.tags), this.media);
    } else {
      this.stage.append(this.media);
    }
    this.notice = h('div', { class: 'mp-notice', hidden: true });
    this.stage.append(this.notice);
    this.controls = this.buildControls();
    this.el.append(this.stage, this.controls);
    this.bind();
  }

  buildControls() {
    const btn = (ic, label, fn, size = 20) => { const b = tipped(h('button', { class: 'icon-btn' }, icon(ic, size, 'filled')), label); b.onclick = fn; return b; };
    this.playBtn = btn('play', t('media.play'), () => this.toggle(), 24);
    this.playBtn.classList.add('mp-play');
    this.seek = h('input', { type: 'range', class: 'mp-seek', min: 0, max: 1000, value: 0, step: 1, 'aria-label': t('media.seek') });
    this.time = h('span', { class: 'mp-time' }, '0:00');
    this.total = h('span', { class: 'mp-time' }, '--:--');
    this.muteBtn = btn('speaker_2', t('media.mute'), () => { this.media.muted = !this.media.muted; this.updateVolume(); }, 16);
    this.vol = h('input', { type: 'range', class: 'mp-vol', min: 0, max: 100, value: Math.round(this.media.volume * 100), 'aria-label': t('media.volume') });
    this.speedBtn = h('button', { class: 'icon-btn mp-speed' }, '1×');
    tipped(this.speedBtn, t('media.speed'));
    this.speedBtn.onclick = async () => {
      const { showMenu } = await import('../lib/menu.js');
      showMenu([0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => ({ label: `${r}×`, checked: this.media.playbackRate === r, action: () => { this.media.playbackRate = r; this.speedBtn.textContent = `${r}×`; } })), { anchor: this.speedBtn });
    };
    this.fsBtn = btn('full_screen_maximize', t('media.fullscreen'), () => this.toggleFullscreen(), 16);
    this.modeBadge = h('span', { class: 'mp-badge', hidden: true }, 'ffmpeg');
    const row1 = h('div', { class: 'mp-row' }, this.time, this.seek, this.total);
    const row2 = h('div', { class: 'mp-row' },
      h('div', { class: 'mp-left' }, this.modeBadge),
      h('div', { class: 'mp-center' },
        btn('arrow_rotate_counterclockwise', t('media.back10'), () => this.seekBy(-10), 16), this.playBtn,
        btn('arrow_rotate_clockwise', t('media.fwd30'), () => this.seekBy(30), 16)),
      h('div', { class: 'mp-right' }, this.muteBtn, this.vol, this.speedBtn, this.isAudio ? null : this.fsBtn));
    return h('div', { class: 'mp-controls' }, row1, row2);
  }

  bind() {
    const m = this.media;
    m.addEventListener('play', () => this.updatePlay());
    m.addEventListener('pause', () => this.updatePlay());
    m.addEventListener('timeupdate', () => this.updateTime());
    m.addEventListener('durationchange', () => { if (this.mode === 'native' && Number.isFinite(m.duration)) this.duration = m.duration; this.updateTime(); });
    m.addEventListener('loadedmetadata', () => this.checkTracks());
    m.addEventListener('error', () => this.onError());
    m.addEventListener('ended', () => this.updatePlay());
    m.addEventListener('click', () => this.toggle());
    m.addEventListener('dblclick', () => this.toggleFullscreen());
    this.seek.addEventListener('input', () => { this.seeking = true; this.time.textContent = formatDuration(this.seekValue()); });
    this.seek.addEventListener('change', () => { this.seeking = false; this.seekTo(this.seekValue()); });
    this.vol.addEventListener('input', () => { m.volume = this.vol.value / 100; m.muted = false; this.updateVolume(); });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('fullscreenchange', this.fsListener = () => this.syncFullscreen());

    // Full screen: hide the controls (and the pointer) after IDLE_MS while
    // playing; any real pointer move, click or player key brings them back.
    // Paused, they stay. Hovering them keeps them.
    for (const ev of ['play', 'pause', 'ended', 'seeked']) m.addEventListener(ev, () => this.wake());
    this.el.addEventListener('mousemove', (e) => {
      const last = this.lastPointer;
      this.lastPointer = [e.screenX, e.screenY];
      // Chromium also fires mousemove when the cursor is hidden/shown without moving.
      if (last && Math.abs(last[0] - e.screenX) < 2 && Math.abs(last[1] - e.screenY) < 2) return;
      this.wake();
    });
    this.el.addEventListener('mousedown', () => this.wake());
    this.controls.addEventListener('mouseenter', () => { this.overControls = true; this.wake(); });
    this.controls.addEventListener('mouseleave', () => { this.overControls = false; this.wake(); });
    this.seek.addEventListener('input', () => this.wake());
    // The viewer window's own full screen is a class on <body>.
    this.bodyObserver = new MutationObserver(() => this.syncFullscreen());
    this.bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  isFullscreen() {
    return document.fullscreenElement === this.el || (!this.compact && document.body.classList.contains('fullscreen'));
  }

  syncFullscreen() {
    const fs = this.isFullscreen();
    if (fs === this.el.classList.contains('fs')) return;
    this.el.classList.toggle('fs', fs);
    this.fsBtn.replaceChildren(icon(fs ? 'full_screen_minimize' : 'full_screen_maximize', 16));
    if (fs) this.focus();
    this.wake();
  }

  /** Show the controls and restart the countdown that hides them. */
  wake() {
    this.el.classList.remove('idle');
    clearTimeout(this.idleTimer);
    const playing = !this.media.paused && !this.media.ended;
    if (this.isFullscreen() && playing && !this.overControls && !this.seeking) {
      this.idleTimer = setTimeout(() => this.el.classList.add('idle'), IDLE_MS);
    }
  }

  async load() {
    let plan = null;
    try { plan = await call('media:plan', this.entry.path); } catch {}
    this.plan = plan;
    if (plan && plan.info) {
      this.duration = plan.info.duration;
      this.hasVideo = plan.info.streams.some((s) => s.type === 'video' && !s.cover);
      if (this.isAudio) this.showTags(plan.info);
    }
    if (plan && !plan.native && plan.canTranscode) this.startTranscode(0);
    else if (plan && !plan.native && !plan.canTranscode) { this.media.src = this.fileUrl(); this.showNotice(t('media.needFfmpeg')); }
    else this.media.src = this.fileUrl();
    if (this.autoplay) this.media.play().catch(() => {});
    this.updateTime();
    this.updateVolume();
    return this;
  }

  fileUrl() { return mediaUrl('file', this.entry.path, { m: Math.floor(this.entry.mtime || 0) }); }

  showTags(info) {
    const tg = info.tags || {};
    const lines = [h('div', { class: 'mp-title' }, tg.title || this.entry.name)];
    if (tg.artist || tg.album_artist) lines.push(h('div', { class: 'mp-artist' }, tg.artist || tg.album_artist));
    if (tg.album) lines.push(h('div', { class: 'mp-album' }, tg.album + (tg.date ? ` (${String(tg.date).slice(0, 4)})` : '')));
    this.tags.replaceChildren(...lines);
    if (info.hasCover) {
      const img = h('img', { alt: '', src: mediaUrl('cover', this.entry.path) });
      img.onload = () => this.cover.replaceChildren(img);
    }
  }

  startTranscode(at) {
    this.mode = 'transcode';
    this.offset = Math.max(0, at || 0);
    this.modeBadge.hidden = false;
    this.modeBadge.title = t('media.transcoding');
    const wasPlaying = !this.media.paused || this.autoplay;
    this.media.src = mediaUrl('transcode', this.entry.path, { t: this.offset.toFixed(2) });
    if (wasPlaying) this.media.play().catch(() => {});
  }

  checkTracks() {
    // A codec Chromium does not decode can still "load": the picture stays black.
    if (this.mode === 'native' && !this.isAudio && this.hasVideo !== false && this.media.videoWidth === 0 && this.media.videoHeight === 0) {
      if (this.plan && this.plan.info && this.plan.info.streams.some((s) => s.type === 'video' && !s.cover) && this.plan.canTranscode !== false) {
        this.startTranscode(this.media.currentTime || 0);
      }
    }
  }

  onError() {
    if (this.mode === 'native') {
      if (!this.plan || this.plan.canTranscode !== false) {
        this.startTranscode(this.media.currentTime || 0);
        return;
      }
      this.showNotice(t('media.unsupported'));
    } else {
      this.showNotice(t('media.transcodeFailed'));
    }
  }

  showNotice(text) { this.notice.hidden = false; this.notice.textContent = text; }

  currentTime() { return this.mode === 'transcode' ? this.offset + (this.media.currentTime || 0) : this.media.currentTime || 0; }

  seekValue() { return (this.seek.value / 1000) * (this.duration || 0); }

  seekTo(sec) {
    if (!this.duration && this.mode === 'transcode') return;
    sec = clamp(sec, 0, this.duration || Infinity);
    if (this.mode === 'transcode') this.startTranscode(sec);
    else this.media.currentTime = sec;
  }

  seekBy(d) { this.seekTo(this.currentTime() + d); }

  toggle() {
    if (this.media.paused) this.media.play().catch(() => {}); else this.media.pause();
  }

  updatePlay() {
    const playing = !this.media.paused && !this.media.ended;
    this.playBtn.replaceChildren(icon(playing ? 'pause' : 'play', 24, 'filled'));
    tipped(this.playBtn, playing ? t('media.pause') : t('media.play'));
    this.el.classList.toggle('playing', playing);
  }

  updateTime() {
    const cur = this.currentTime();
    if (!this.seeking) {
      this.time.textContent = formatDuration(cur);
      if (this.duration) this.seek.value = String(Math.round((cur / this.duration) * 1000));
    }
    this.total.textContent = formatDuration(this.duration);
    this.seek.disabled = !this.duration;
    this.seek.style.setProperty('--p', `${this.seek.value / 10}%`);
  }

  updateVolume() {
    const muted = this.media.muted || this.media.volume === 0;
    this.muteBtn.replaceChildren(icon(muted ? 'speaker_mute' : 'speaker_2', 16, 'regular'));
    this.vol.value = String(Math.round((this.media.muted ? 0 : this.media.volume) * 100));
    this.vol.style.setProperty('--p', `${this.vol.value}%`);
    savedVolume = this.media.volume;
    try { localStorage.setItem('volume', String(savedVolume)); } catch {}
  }

  async toggleFullscreen() {
    if (this.isAudio) return;
    if (this.onFullscreen) { this.onFullscreen(); return; }
    if (document.fullscreenElement) document.exitFullscreen(); else this.el.requestFullscreen().catch(() => {});
  }

  onKey(e) {
    const k = e.key;
    this.wake();
    if (k === ' ' || k === 'k') { e.preventDefault(); e.stopPropagation(); this.toggle(); }
    else if (k === 'ArrowLeft' && !e.altKey) { e.preventDefault(); e.stopPropagation(); this.seekBy(e.shiftKey ? -30 : -5); }
    else if (k === 'ArrowRight' && !e.altKey) { e.preventDefault(); e.stopPropagation(); this.seekBy(e.shiftKey ? 30 : 5); }
    else if (k === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); this.media.volume = clamp(this.media.volume + 0.05, 0, 1); this.updateVolume(); }
    else if (k === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); this.media.volume = clamp(this.media.volume - 0.05, 0, 1); this.updateVolume(); }
    else if (k.toLowerCase() === 'm') { e.preventDefault(); this.media.muted = !this.media.muted; this.updateVolume(); }
    else if (k.toLowerCase() === 'f') { e.preventDefault(); this.toggleFullscreen(); }
  }

  focus() { this.el.focus({ preventScroll: true }); }

  dispose() {
    document.removeEventListener('fullscreenchange', this.fsListener);
    this.bodyObserver.disconnect();
    clearTimeout(this.idleTimer);
    this.media.pause();
    this.media.removeAttribute('src');
    this.media.load();
    this.el.remove();
  }
}
