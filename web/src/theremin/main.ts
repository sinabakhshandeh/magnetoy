import '../style.css';
import './theremin.css';
import type { Source } from '../transport/source';
import { SerialSource } from '../transport/serial';
import { SimSource } from '../transport/sim';
import { parseLine } from '../proc/parse';
import { Processor } from '../proc/process';
import { readTheme, onThemeChange } from '../ui/theme';
import { SCALES, NOTE_NAMES, Snapper, fieldToPosition, midiToFreq, noteName, type PitchSettings } from './mapping';
import { Synth, type Wave } from './synth';
import { PitchRoll, Scope } from './viz';
import { Looper } from './looper';
import { LooperUI } from './looper-ui';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string) => Number($<HTMLInputElement>(id).value);

// ---- settings (persisted) -------------------------------------------------------------
const STORE = 'tle493d-theremin';
const CONTROL_IDS = [
  'sel-wave', 'rng-volume', 'rng-vibrato', 'rng-reverb', 'sel-tone', 'rng-tone', 'sel-scale', 'sel-key',
  'sel-low', 'num-oct', 'rng-glide', 'chk-invert', 'num-bmin', 'num-bmax', 'rng-smooth',
];

// fill selects
$('sel-scale').innerHTML = Object.keys(SCALES).map((s) => `<option>${s}</option>`).join('');
$<HTMLSelectElement>('sel-scale').value = 'Pentatonic';
$('sel-key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
$('sel-low').innerHTML = [36, 41, 45, 48, 53, 57, 60]
  .map((m) => `<option value="${m}"${m === 48 ? ' selected' : ''}>${noteName(m).name}</option>`)
  .join('');

function loadSettings(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, string | boolean>;
    for (const [id, v] of Object.entries(saved)) {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = Boolean(v);
      else el.value = String(v);
    }
  } catch {
    /* ignore corrupt storage */
  }
}
function saveSettings(): void {
  const out: Record<string, string | boolean> = {};
  for (const id of CONTROL_IDS) {
    const el = $<HTMLInputElement>(id);
    out[id] = el.type === 'checkbox' ? el.checked : el.value;
  }
  localStorage.setItem(STORE, JSON.stringify(out));
}
loadSettings();

const settings: PitchSettings = { bMin: 1, bMax: 40, lowMidi: 48, octaves: 3, invert: false, scale: null, key: 0 };
let glide = 0.05;
let toneMode = 'rotation';

function readSettings(): void {
  settings.bMin = Math.max(0.2, num('num-bmin'));
  settings.bMax = Math.max(settings.bMin * 1.5, num('num-bmax'));
  settings.lowMidi = num('sel-low');
  settings.octaves = Math.min(5, Math.max(1, num('num-oct')));
  settings.invert = $<HTMLInputElement>('chk-invert').checked;
  settings.scale = SCALES[$<HTMLSelectElement>('sel-scale').value] ?? null;
  settings.key = num('sel-key');
  glide = num('rng-glide');
  toneMode = $<HTMLSelectElement>('sel-tone').value;
  proc.alpha = 1 - num('rng-smooth');
  roll.lowMidi = settings.lowMidi;
  roll.highMidi = settings.lowMidi + settings.octaves * 12;
  roll.scale = settings.scale;
  roll.key = settings.key;
  snapper.reset();
  if (synth) applySound(synth);
  placeMarks();
}

function applySound(s: Synth): void {
  s.setWave($<HTMLSelectElement>('sel-wave').value as Wave);
  s.setVolume(num('rng-volume'));
  s.setVibrato(num('rng-vibrato'));
  s.setReverb(num('rng-reverb'));
  if (toneMode === 'fixed') s.setTone(num('rng-tone'));
}

// ---- state -----------------------------------------------------------------------------
let theme = readTheme();
const proc = new Processor();
const snapper = new Snapper();
let synth: Synth | null = null;
let scope: Scope | null = null;
let looper: Looper | null = null;
let soundOn = false;
let source: Source | null = null;
let padActive = false;
let current: number | null = null; // MIDI note being played
let lastMag = 0;
let calibrating: { until: number; max: number } | null = null;

const roll = new PitchRoll($<HTMLCanvasElement>('roll'), theme, (p) => {
  padActive = p !== null;
  if (!p) return play(null, null);
  ensureSound(true);
  play(p.y, p.x);
});

const studio = new LooperUI(
  $('studio'),
  () => {
    ensureSound(false);
    return looper!;
  },
  theme,
  () => setSound(true),
);

onThemeChange(() => {
  theme = readTheme();
  roll.setTheme(theme);
  scope?.setTheme(theme);
  studio.setTheme(theme);
});

// ---- sound -----------------------------------------------------------------------------
/** Creates/resumes the audio engine. Must run inside a user gesture (click, key, pointer). */
function ensureSound(turnOn: boolean): void {
  if (!synth) {
    synth = new Synth();
    scope = new Scope($<HTMLCanvasElement>('scope'), synth.analyser, theme);
    $('scope-hint').hidden = true;
    looper = new Looper(synth.ctx, synth.voice, synth.mix);
    studio.attach(looper);
    applySound(synth);
  }
  void synth.resume();
  if (turnOn) setSound(true);
}

function setSound(on: boolean): void {
  soundOn = on;
  const b = $('btn-sound');
  b.textContent = on ? '■ Mute' : '▶ Start sound';
  b.classList.toggle('primary', !on);
  if (!on) synth?.setLevel(0);
}

/** pos: 0..1 within the pitch range (null = silent); tone: 0..1 or null to leave it. */
function play(pos: number | null, tone: number | null): void {
  if (pos === null) {
    current = null;
    snapper.reset();
    synth?.setLevel(0);
    roll.push(null);
    return;
  }
  const raw = settings.lowMidi + pos * settings.octaves * 12;
  current = snapper.snap(raw, settings.scale, settings.key);
  if (synth) {
    synth.setPitch(midiToFreq(current), glide);
    synth.setLevel(soundOn ? 1 : 0);
    if (tone !== null && toneMode !== 'fixed') synth.setTone(tone);
  }
  roll.push(current);
}

// ---- sensor ----------------------------------------------------------------------------
function onLine(line: string): void {
  const p = parseLine(line);
  if (!p || p.kind !== 'sample') return;
  const d = proc.process(p.s);
  lastMag = d.mag;
  if (calibrating) calibrating.max = Math.max(calibrating.max, d.mag);
  if (padActive) return; // mouse has priority while pressed
  const tone =
    toneMode === 'rotation' ? (1 + Math.cos((d.az * Math.PI) / 180)) / 2
    : toneMode === 'tilt' ? (d.el + 90) / 180
    : null;
  play(fieldToPosition(d.mag, settings), tone);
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

async function connect(src: Source): Promise<void> {
  try {
    proc.reset();
    await src.open(onLine, (err) => {
      if (source !== src) return;
      source = null;
      setConnectedUI(false);
      play(null, null);
      setStatus(err ? 'Connection lost' : 'Disconnected', err ? 'err' : '');
    });
    source = src;
    setConnectedUI(true);
    setStatus(src.name, 'on');
    await src.send('RATE 100');
  } catch (e) {
    const err = e as Error;
    if (err.name === 'NotFoundError') return; // port picker cancelled
    // InvalidStateError / NetworkError: usually the port is open in another tab (the viewer)
    setStatus(err.name === 'InvalidStateError' || err.name === 'NetworkError' ? 'Port busy: disconnect the viewer tab' : 'Connect failed', 'err');
  }
}

async function disconnect(): Promise<void> {
  const src = source;
  source = null;
  await src?.close();
  setConnectedUI(false);
  play(null, null);
  setStatus('Disconnected');
}

// ---- controls --------------------------------------------------------------------------
if (!SerialSource.supported()) {
  ($('btn-connect') as HTMLButtonElement).disabled = true;
  $('unsupported').hidden = false;
}
$('btn-connect').onclick = () => {
  ensureSound(false);
  void connect(new SerialSource());
};
$('btn-demo').onclick = () => {
  ensureSound(false);
  void connect(new SimSource());
};
$('btn-disconnect').onclick = () => void disconnect();
$('btn-sound').onclick = () => {
  ensureSound(false);
  setSound(!soundOn);
};
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
    e.preventDefault();
    $('btn-sound').click();
  }
});

for (const id of CONTROL_IDS) {
  $(id).addEventListener('input', () => {
    readSettings();
    saveSettings();
  });
}
$('sel-tone').addEventListener('change', () => ($('rng-tone').closest('label')!.hidden = toneMode !== 'fixed'));
$('rng-tone').closest('label')!.hidden = $<HTMLSelectElement>('sel-tone').value !== 'fixed';

$('btn-zero').onclick = () => proc.zero();

$('btn-calibrate').onclick = () => {
  if (!source) return setStatus('Connect the sensor first', 'err');
  calibrating = { until: performance.now() + 3000, max: 0 };
};

$('btn-rec-audio').onclick = async (e) => {
  const b = e.currentTarget as HTMLButtonElement;
  ensureSound(false);
  if (b.classList.contains('active')) {
    b.classList.remove('active');
    b.textContent = '● Record audio';
    const blob = await synth!.stopRecording();
    if (!blob.size) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `theremin_${new Date().toISOString().replace(/[:.]/g, '-')}.${blob.type.includes('ogg') ? 'ogg' : 'webm'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } else {
    synth!.startRecording();
    b.classList.add('active');
    b.textContent = '■ Stop & save';
  }
};

// ---- field meter -----------------------------------------------------------------------
const meterPos = (mT: number) => Math.min(100, Math.max(0, ((Math.log10(Math.max(mT, 0.1)) + 1) / 3) * 100));
function placeMarks(): void {
  $('mark-min').style.left = `${meterPos(settings.bMin)}%`;
  $('mark-max').style.left = `${meterPos(settings.bMax)}%`;
}

// ---- render loop -----------------------------------------------------------------------
let lastText = 0;
function frame(now: number): void {
  if (calibrating && now >= calibrating.until) {
    const max = calibrating.max;
    calibrating = null;
    if (max < settings.bMin * 2) setStatus('Calibration: no magnet detected', 'err');
    else {
      $<HTMLInputElement>('num-bmax').value = (max * 0.95).toFixed(1);
      readSettings();
      saveSettings();
      setStatus(`Range set: top = ${(max * 0.95).toFixed(1)} mT`, 'on');
    }
  }
  roll.draw();
  scope?.draw();
  studio.frame();
  if (now - lastText > 50) {
    lastText = now;
    $('meter-fill').style.width = `${meterPos(lastMag)}%`;
    $('mag').textContent = source ? lastMag.toFixed(2) : '–';
    if (calibrating) {
      $('note').textContent = '…';
      $('hz').textContent = `Calibrating: hold the magnet at your closest point (${Math.ceil((calibrating.until - now) / 1000)} s)`;
    } else if (current === null) {
      $('note').textContent = '–';
      $('hz').textContent = source || padActive ? 'bring a magnet close to the sensor' : 'connect the sensor, or drag on the pitch pad';
    } else {
      const n = noteName(current);
      $('note').textContent = n.name;
      const cents = settings.scale ? '' : ` · ${n.cents >= 0 ? '+' : ''}${n.cents}¢`;
      $('hz').textContent = `${midiToFreq(current).toFixed(1)} Hz${cents}${soundOn ? '' : ' · muted'}`;
    }
  }
  requestAnimationFrame(frame);
}

readSettings();
requestAnimationFrame(frame);

// ?demo starts the simulator straight away (screenshots, trying without a kit)
if (new URLSearchParams(location.search).has('demo')) void connect(new SimSource());
