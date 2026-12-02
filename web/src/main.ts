import './style.css';
import type { Source } from './transport/source';
import { SerialSource } from './transport/serial';
import { SimSource } from './transport/sim';
import { parseLine } from './proc/parse';
import { Processor, type Derived } from './proc/process';
import { Ring } from './proc/ring';
import { LiveChart, type SeriesDef } from './ui/chart';
import { VectorView, type VectorDisplay } from './ui/vector';
import { readTheme, onThemeChange, type Theme } from './ui/theme';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- state ---------------------------------------------------------------
const KEYS = ['t', 'bx', 'by', 'bz', 'mag', 'az', 'el', 'temp'] as const;
const ring = new Ring(KEYS, 1 << 15); // 32k samples ≈ 65 s at 500 Hz
const proc = new Processor();
let source: Source | null = null;
let latest: Derived | null = null;
let dirty = false;
let paused = false;
let windowSec = 10;
let recording: Derived[] | null = null;
let recorded: Derived[] = [];
let rateCount = 0;
let rateT = performance.now();

// ---- UI ------------------------------------------------------------------
let theme = readTheme();
const fieldSeries = (t: Theme): SeriesDef[] => [
  { label: 'Bx', color: t.s[0], unit: 'mT' },
  { label: 'By', color: t.s[1], unit: 'mT' },
  { label: 'Bz', color: t.s[2], unit: 'mT' },
  { label: '|B|', color: t.s[3], unit: 'mT' },
];
const angleSeries = (t: Theme): SeriesDef[] => [
  { label: 'Azimuth', color: t.s[4], unit: '°', dots: true },
  { label: 'Elevation', color: t.s[5], unit: '°' },
];
const fieldChart = new LiveChart($('chart-field'), 'mT', fieldSeries(theme), theme);
const angleChart = new LiveChart($('chart-angle'), 'degrees', angleSeries(theme), theme, [-180, 180]);

// 3D view: three.js is loaded on demand (separate chunk). Without WebGL, fall back to the 2D canvas view.
const vectorHost = $('vector');
let vector: VectorDisplay = { push() {}, clear() {}, draw() {}, setTheme() {}, resetView() {} };
import('./ui/scene3d')
  .then(({ Scene3D }) => (vector = new Scene3D(vectorHost, theme)))
  .catch((e) => {
    vectorHost.replaceChildren();
    vector = new VectorView(vectorHost, theme);
    log(`3D view unavailable (${(e as Error).message}), using 2D view`, true);
  });

onThemeChange(() => {
  theme = readTheme();
  fieldChart.setTheme(theme, fieldSeries(theme));
  angleChart.setTheme(theme, angleSeries(theme));
  vector.setTheme(theme);
  dirty = true;
});

const logEl = $('log');
function log(text: string, isErr = false): void {
  const line = document.createElement('div');
  if (isErr) line.className = 'err';
  line.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  logEl.append(line);
  while (logEl.childElementCount > 200) logEl.firstElementChild!.remove();
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(text: string, cls: '' | 'on' | 'err' = ''): void {
  const s = $('status');
  s.textContent = text;
  s.className = 'status ' + cls;
}

function setConnectedUI(on: boolean): void {
  $('btn-connect').hidden = on;
  $('btn-demo').hidden = on;
  $('btn-disconnect').hidden = !on;
}

// ---- data path -----------------------------------------------------------
function onLine(line: string): void {
  const p = parseLine(line);
  if (!p) return;
  if (p.kind === 'meta') return log(p.text);
  if (p.kind === 'error') return log(p.text, true);
  const d = proc.process(p.s);
  latest = d;
  ring.push(d);
  vector.push(d.bx, d.by, d.bz);
  recording?.push(d);
  rateCount++;
  dirty = true;
}

async function connect(src: Source): Promise<void> {
  try {
    proc.reset();
    ring.clear();
    vector.clear();
    await src.open(onLine, (err) => {
      if (source !== src) return;
      source = null;
      setConnectedUI(false);
      if (err) {
        setStatus('Connection lost', 'err');
        log(`connection lost: ${err}`, true);
      } else setStatus('Disconnected');
    });
    source = src;
    setConnectedUI(true);
    setStatus(src.name, 'on');
    log(`connected: ${src.name}`);
    await src.send(`RATE ${($('sel-rate') as HTMLSelectElement).value}`);
    await src.send(`RANGE ${($('sel-range') as HTMLSelectElement).value}`);
  } catch (e) {
    // user cancelled the port picker -> NotFoundError; not worth an error state
    if ((e as Error).name !== 'NotFoundError') {
      setStatus('Connect failed', 'err');
      log(`connect failed: ${(e as Error).message}`, true);
    }
  }
}

async function disconnect(): Promise<void> {
  const src = source;
  source = null;
  await src?.close();
  setConnectedUI(false);
  setStatus('Disconnected');
  log('disconnected');
}

// ---- controls ------------------------------------------------------------
if (!SerialSource.supported()) {
  ($('btn-connect') as HTMLButtonElement).disabled = true;
  $('unsupported').hidden = false;
}
$('btn-connect').onclick = () => connect(new SerialSource());
$('btn-demo').onclick = () => connect(new SimSource());
$('btn-disconnect').onclick = () => disconnect();

$('sel-rate').onchange = (e) => source?.send(`RATE ${(e.target as HTMLSelectElement).value}`);
$('sel-range').onchange = (e) => source?.send(`RANGE ${(e.target as HTMLSelectElement).value}`);
$('rng-smooth').oninput = (e) => (proc.alpha = 1 - Number((e.target as HTMLInputElement).value));
$('sel-window').onchange = (e) => {
  windowSec = Number((e.target as HTMLSelectElement).value);
  dirty = true;
};
$('btn-zero').onclick = () => {
  proc.zero();
  vector.clear();
  log('zero offset set');
};
$('btn-unzero').onclick = () => {
  proc.clearZero();
  vector.clear();
  log('zero offset cleared');
};
$('btn-view-reset').onclick = () => vector.resetView();
$('btn-fullscreen').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else $('vector-panel').requestFullscreen();
};
$('btn-pause').onclick = (e) => {
  paused = !paused;
  const b = e.target as HTMLButtonElement;
  b.textContent = paused ? 'Resume view' : 'Pause view';
  b.classList.toggle('active', paused);
  dirty = true;
};
$('btn-rec').onclick = (e) => {
  const b = e.target as HTMLButtonElement;
  if (recording) {
    recorded = recording;
    recording = null;
    b.textContent = '● Record';
    b.classList.remove('active');
    ($('btn-export') as HTMLButtonElement).disabled = recorded.length === 0;
    log(`recorded ${recorded.length} samples`);
  } else {
    recording = [];
    b.textContent = '■ Stop';
    b.classList.add('active');
  }
};
$('btn-export').onclick = () => {
  const head = 't_s,bx_mT,by_mT,bz_mT,mag_mT,azimuth_deg,elevation_deg,temp_C\n';
  const rows = recorded.map(
    (d) =>
      `${d.t.toFixed(3)},${d.bx.toFixed(3)},${d.by.toFixed(3)},${d.bz.toFixed(3)},${d.mag.toFixed(3)},${d.az.toFixed(2)},${d.el.toFixed(2)},${d.temp.toFixed(1)}`,
  );
  const blob = new Blob([head, rows.join('\n'), '\n'], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `tle493d_${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$('cmd-form').onsubmit = (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('cmd');
  const cmd = input.value.trim();
  if (!cmd) return;
  if (!source) return log('not connected', true);
  log(`> ${cmd}`);
  source.send(cmd);
  input.value = '';
};

// ---- render loop (one redraw per animation frame, however fast data arrives) ----
const fmt = (v: number, d = 2) => (Math.abs(v) < 10 ** -d / 2 ? 0 : v).toFixed(d);
let lastTiles = 0;

function frame(now: number): void {
  if (now - rateT >= 1000) {
    $('v-rate').textContent = source ? String(Math.round((rateCount * 1000) / (now - rateT))) : '–';
    rateCount = 0;
    rateT = now;
  }
  if (dirty && latest) {
    dirty = false;
    if (!paused) {
      const c = ring.since('t', latest.t - windowSec);
      fieldChart.setData(c.t, [c.bx, c.by, c.bz, c.mag]);
      angleChart.setData(c.t, [c.az, c.el]);
      vector.draw();
    }
    if (now - lastTiles > 100) {
      lastTiles = now;
      $('v-bx').textContent = fmt(latest.bx);
      $('v-by').textContent = fmt(latest.by);
      $('v-bz').textContent = fmt(latest.bz);
      $('v-mag').textContent = fmt(latest.mag);
      $('v-az').textContent = fmt(latest.az, 1);
      $('v-el').textContent = fmt(latest.el, 1);
      $('v-temp').textContent = fmt(latest.temp, 1);
    }
  } else if (!paused) vector.draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ?demo starts the simulator straight away (handy for screenshots and trying the UI without a kit)
if (new URLSearchParams(location.search).has('demo')) connect(new SimSource());
