import type { Theme } from '../ui/theme';
import { Looper, TRACKS, type Track } from './looper';
import { encodeWav, download } from './wav';

const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;

interface Row {
  el: HTMLElement;
  rec: HTMLButtonElement;
  mute: HTMLButtonElement;
  solo: HTMLButtonElement;
  wave: HTMLCanvasElement;
  head: HTMLElement;
  cells: HTMLElement;
  drawn: AudioBuffer | null;
}

/**
 * UI for the loop studio. The Looper (and its AudioContext) only exists after a user gesture, so
 * every handler goes through `get()`, which creates the audio engine on first use.
 */
export class LooperUI {
  private rows: Row[] = [];
  private looper: Looper | null = null;
  private status: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly get: () => Looper,
    private theme: Theme,
    /** Called before a recording is armed (main turns the live sound on). */
    private readonly onRecord: () => void,
  ) {
    this.status = $(root, '#lp-status');
    const list = $(root, '#lp-tracks');
    for (let i = 0; i < TRACKS; i++) list.append(this.buildRow(i));
    this.buildHeader();
    this.bindTransport();
    document.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'r' || e.key === 'R') this.recordNextEmpty();
      else if (e.key === 'p' || e.key === 'P') this.togglePlay();
    });
    this.render();
  }

  setTheme(t: Theme): void {
    this.theme = t;
    this.rows.forEach((r) => (r.drawn = null));
    this.render();
  }

  /** Lets main.ts hand over the looper once the audio engine exists (e.g. created by Start sound). */
  attach(l: Looper): void {
    if (this.looper === l) return;
    this.looper = l;
    l.onChange = () => this.render();
    const lat = $<HTMLInputElement>(this.root, '#lp-lat');
    lat.value = String(Math.round(l.latency * 1000));
    this.readTransport();
    this.render();
  }

  private lp(): Looper {
    const l = this.get();
    this.attach(l);
    return l;
  }

  // ---- building -------------------------------------------------------------------------
  private buildHeader(): void {
    const head = $(this.root, '#lp-head-cells');
    head.innerHTML = Array.from({ length: 16 }, (_, k) => `<span data-k="${k}">${k + 1}</span>`).join('');
  }

  private buildRow(i: number): HTMLElement {
    const el = document.createElement('div');
    el.className = 'trk empty';
    el.innerHTML = `
      <span class="trk-num">${(i + 1) % 10}</span>
      <input class="trk-name" value="Track ${i + 1}" aria-label="Track ${i + 1} name" />
      <button class="trk-rec" title="Record this track (starts at the next loop)">● Rec</button>
      <button class="trk-m" title="Mute">M</button>
      <button class="trk-s" title="Solo">S</button>
      <input class="trk-vol" type="range" min="0" max="1" step="0.01" value="0.8" title="Volume" />
      <div class="trk-wave"><canvas></canvas><div class="trk-head"></div></div>
      <div class="trk-cells">${Array.from({ length: 16 }, (_, k) => `<button data-k="${k}" class="cell on" aria-label="Section ${k + 1}"></button>`).join('')}</div>
      <button class="trk-dl" title="Download this loop (WAV)">⤓</button>
      <button class="trk-x" title="Clear track">✕</button>`;
    const row: Row = {
      el,
      rec: $(el, '.trk-rec'),
      mute: $(el, '.trk-m'),
      solo: $(el, '.trk-s'),
      wave: $(el, '.trk-wave canvas'),
      head: $(el, '.trk-head'),
      cells: $(el, '.trk-cells'),
      drawn: null,
    };
    this.rows.push(row);
    const t = () => this.lp().tracks[i];

    row.rec.onclick = () => {
      const l = this.lp();
      const tr = t();
      if (tr.state === 'armed' || tr.state === 'recording') l.cancelArm();
      else if (!l.busy) {
        if (tr.buffer && !confirm(`Replace ${tr.name}?`)) return;
        this.onRecord();
        void l.arm(tr);
      }
    };
    row.mute.onclick = () => {
      const tr = t();
      tr.muted = !tr.muted;
      this.lp().applyLevels();
      this.render();
    };
    row.solo.onclick = () => {
      const tr = t();
      tr.solo = !tr.solo;
      this.lp().applyLevels();
      this.render();
    };
    $<HTMLInputElement>(el, '.trk-vol').oninput = (e) => {
      t().volume = Number((e.target as HTMLInputElement).value);
      this.lp().applyLevels();
    };
    $<HTMLInputElement>(el, '.trk-name').oninput = (e) => (t().name = (e.target as HTMLInputElement).value || `Track ${i + 1}`);
    row.cells.onclick = (e) => {
      const k = (e.target as HTMLElement).dataset.k;
      if (k === undefined) return;
      const tr = t();
      tr.sections[+k] = !tr.sections[+k];
      this.render();
    };
    $(el, '.trk-dl').onclick = () => {
      const tr = t();
      if (tr.buffer) download(encodeWav(tr.buffer), `${slug(tr.name)}.wav`);
    };
    $(el, '.trk-x').onclick = () => {
      const tr = t();
      if (tr.buffer && !confirm(`Clear ${tr.name}?`)) return;
      this.lp().clear(tr);
    };
    return el;
  }

  private bindTransport(): void {
    const r = this.root;
    $(r, '#lp-play').onclick = () => this.togglePlay();
    $(r, '#lp-stop').onclick = () => this.lp().stop();
    for (const id of ['#lp-bpm', '#lp-bars', '#lp-metro', '#lp-countin', '#lp-lat', '#lp-sections', '#lp-vol']) {
      $(r, id).addEventListener('input', () => this.readTransport());
    }
    $(r, '#lp-mode-loop').onclick = () => this.setMode(false);
    $(r, '#lp-mode-song').onclick = () => this.setMode(true);
    $(r, '#lp-export').onclick = () => void this.exportSong();
  }

  private setMode(song: boolean): void {
    const l = this.lp();
    l.stop(); // the mode decides where the song starts and ends, so restart cleanly
    l.songMode = song;
    this.render();
  }

  private readTransport(): void {
    const l = this.looper;
    if (!l) return;
    const r = this.root;
    if (!l.locked) {
      l.bpm = clamp(Number($<HTMLInputElement>(r, '#lp-bpm').value) || 100, 40, 220);
      l.bars = Number($<HTMLSelectElement>(r, '#lp-bars').value);
    }
    l.metronome = $<HTMLInputElement>(r, '#lp-metro').checked;
    l.countIn = $<HTMLInputElement>(r, '#lp-countin').checked;
    l.latency = clamp(Number($<HTMLInputElement>(r, '#lp-lat').value) || 0, 0, 400) / 1000;
    l.sectionCount = clamp(Number($<HTMLInputElement>(r, '#lp-sections').value) || 8, 1, 16);
    l.bus.gain.value = Number($<HTMLInputElement>(r, '#lp-vol').value);
    this.render();
  }

  // ---- actions --------------------------------------------------------------------------
  private togglePlay(): void {
    const l = this.lp();
    if (l.running) l.stop();
    else l.start();
  }

  private recordNextEmpty(): void {
    const l = this.lp();
    if (l.busy) return;
    const t = l.tracks.find((tr) => !tr.buffer);
    if (t) {
      this.onRecord();
      void l.arm(t);
    } else this.say('All 10 tracks are full: clear one first.');
  }

  private async exportSong(): Promise<void> {
    const l = this.lp();
    if (!l.tracks.some((t) => t.buffer)) return this.say('Record at least one track first.');
    this.say('Rendering…');
    const buf = await l.render();
    download(encodeWav(buf), `magnetic-theremin-song_${l.bpm}bpm.wav`);
    this.say(`Exported ${buf.duration.toFixed(1)} s (${l.sectionCount} × ${l.bars} bars${l.songMode ? ', song arrangement' : ''}).`);
  }

  private say(text: string): void {
    this.status.textContent = text;
  }

  // ---- rendering ------------------------------------------------------------------------
  /** Structural refresh: states, buttons, cells (cheap; called on every change). */
  render(): void {
    const l = this.looper;
    const r = this.root;
    const locked = l?.locked ?? false;
    $<HTMLInputElement>(r, '#lp-bpm').disabled = locked;
    $<HTMLSelectElement>(r, '#lp-bars').disabled = locked;
    $(r, '#lp-lock').hidden = !locked;
    const song = l?.songMode ?? false;
    $(r, '#lp-mode-loop').classList.toggle('on', !song);
    $(r, '#lp-mode-song').classList.toggle('on', song);
    r.classList.toggle('song', song);
    const sections = l?.sectionCount ?? 8;
    r.style.setProperty('--sections', String(sections));
    $(r, '#lp-play').textContent = l?.running ? '❚❚ Pause' : '▶ Play';

    this.rows.forEach((row, i) => {
      const t: Track | undefined = l?.tracks[i];
      const state = t?.state ?? 'empty';
      row.el.className = `trk ${state}${t?.muted ? ' muted' : ''}`;
      row.rec.textContent = state === 'armed' ? 'Armed…' : state === 'recording' ? '■ Rec' : '● Rec';
      row.rec.classList.toggle('active', state === 'armed' || state === 'recording');
      row.rec.disabled = !!l?.busy && state !== 'armed' && state !== 'recording';
      row.mute.classList.toggle('on', !!t?.muted);
      row.solo.classList.toggle('on', !!t?.solo);
      [...row.cells.children].forEach((c, k) => {
        (c as HTMLElement).hidden = k >= sections;
        c.classList.toggle('on', t ? t.sections[k] : true);
      });
      if (t && row.drawn !== t.buffer) {
        drawWave(row.wave, t.buffer, this.theme);
        row.drawn = t.buffer;
      }
    });
    [...$(r, '#lp-head-cells').children].forEach((c, k) => ((c as HTMLElement).hidden = k >= sections));
  }

  /** Per-frame refresh: position, progress, playheads. */
  frame(): void {
    const l = this.looper;
    const pos = l?.position();
    const r = this.root;
    const recording = l?.tracks.find((t) => t.state === 'recording' || t.state === 'armed');
    let text = 'Stopped';
    if (pos?.countIn) text = `Count-in… ${pos.beat}`;
    else if (pos) {
      const sec = l!.songMode ? ` · section ${(pos.loop % l!.sectionCount) + 1}/${l!.sectionCount}` : ` · loop ${pos.loop + 1}`;
      text = `Bar ${pos.bar} · Beat ${pos.beat}${sec}`;
    }
    if (recording) text += recording.state === 'recording' ? ` · ● recording ${recording.name}` : ` · ${recording.name} starts next loop`;
    $(r, '#lp-pos').textContent = text;
    const phase = pos && !pos.countIn ? pos.phase : 0;
    $(r, '#lp-progress').style.width = `${phase * 100}%`;
    for (const row of this.rows) row.head.style.left = `${phase * 100}%`;
    const cur = pos && !pos.countIn && l!.songMode ? pos.loop % l!.sectionCount : -1;
    [...$(r, '#lp-head-cells').children].forEach((c, k) => c.classList.toggle('cur', k === cur));
  }
}

function drawWave(c: HTMLCanvasElement, buf: AudioBuffer | null, t: Theme): void {
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth || 160, h = c.clientHeight || 28;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!buf) return;
  const l = buf.getChannelData(0), r = buf.getChannelData(1);
  const step = Math.max(1, Math.floor(l.length / w));
  let peak = 0.0001;
  const peaks: number[] = [];
  for (let x = 0; x < w; x++) {
    let m = 0;
    for (let i = x * step, end = Math.min(l.length, i + step); i < end; i++) m = Math.max(m, Math.abs(l[i] + r[i]) / 2);
    peaks.push(m);
    peak = Math.max(peak, m);
  }
  g.fillStyle = t.s[0];
  for (let x = 0; x < w; x++) {
    const ph = Math.max(1, (peaks[x] / peak) * (h - 4));
    g.fillRect(x, (h - ph) / 2, 1, ph);
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const slug = (s: string) => s.trim().replace(/[^\w-]+/g, '_') || 'track';
