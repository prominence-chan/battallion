// Sound effects, synthesized with WebAudio (no audio files to load).
// Off switch lives in the menu and is remembered in localStorage.

import type { Grade } from './core.ts';

const KEY = 'battallion.sound';
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
// no sound until the player has clicked or pressed a key (autoplay rules; also keeps a
// refresh mid-round from queueing ticks on a suspended context that all fire on the first click)
let gestured = false;
let on = (() => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
})();

export function soundOn(): boolean {
  return on;
}

export function setSound(v: boolean) {
  on = v;
  try {
    localStorage.setItem(KEY, v ? 'on' : 'off');
  } catch {}
  if (v) blip(880, 0.06, 'triangle', 0.5);
}

function ac(): AudioContext | null {
  if (!on || !gestured) return null;
  if (!ctx) {
    const C = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = 0.22;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

// browsers only start audio after a user gesture: wake the context on the first one
// (capture phase, so it runs before the game's own handlers for that same press)
const unlock = () => {
  gestured = true;
  ac();
  window.removeEventListener('pointerdown', unlock, true);
  window.removeEventListener('keydown', unlock, true);
};
window.addEventListener('pointerdown', unlock, true);
window.addEventListener('keydown', unlock, true);

/** one enveloped oscillator note */
function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', vol = 1, slideTo?: number) {
  const c = ac();
  if (!c || !master) return;
  const t = c.currentTime + start;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function blip(freq: number, dur: number, type: OscillatorType = 'square', vol = 0.35) {
  tone(freq, 0, dur, type, vol);
}

/** short filtered noise burst (thuds, static) */
function noise(start: number, dur: number, vol: number, cutoff: number) {
  const c = ac();
  if (!c || !master) return;
  const t = c.currentTime + start;
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = cutoff;
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t);
}

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export const sfx = {
  /** entering a run (daily, archive, unlimited): a quick power-up */
  start() {
    noise(0, 0.14, 0.1, 2600);
    tone(220, 0, 0.2, 'sawtooth', 0.1, 520);
    tone(523, 0.07, 0.07, 'square', 0.14);
    tone(784, 0.13, 0.07, 'square', 0.14);
    tone(1047, 0.19, 0.18, 'triangle', 0.32);
  },
  /** a new prompt lands on screen */
  prompt(delay = 0) {
    tone(880, delay, 0.07, 'triangle', 0.24);
    tone(1319, delay + 0.05, 0.14, 'sine', 0.18);
  },
  /** menu / next-round button */
  click() {
    blip(1320, 0.035, 'square', 0.12);
  },
  /** answer sent */
  submit() {
    tone(660, 0, 0.05, 'square', 0.18);
    tone(990, 0.04, 0.06, 'square', 0.14);
  },
  /** not on the list */
  wrong() {
    tone(180, 0, 0.16, 'sawtooth', 0.28, 120);
    tone(150, 0.07, 0.18, 'square', 0.18, 95);
  },
  /** last five seconds of the clock */
  tick(secsLeft: number) {
    blip(secsLeft <= 2 ? 1400 : 1000, 0.03, 'square', 0.12);
  },
  /** the round's verdict: higher tiers climb higher */
  grade(g: Grade) {
    if (g === 'miss') {
      // bytecode exceeded: power-down
      tone(440, 0, 0.45, 'sawtooth', 0.22, 70);
      noise(0, 0.25, 0.25, 900);
      return;
    }
    const steps: Record<Exclude<Grade, 'miss'>, number[]> = {
      plankton: [523],
      tooclever: [523, 698],
      schooler: [523, 659, 784],
      rare: [523, 659, 784, 1047],
      deepcut: [587, 740, 880, 1175, 1480],
      gem: [523, 659, 784, 1047, 1319, 1568],
    };
    const notes = steps[g];
    const gap = reduced() ? 0.05 : 0.075;
    notes.forEach((f, i) => tone(f, i * gap, 0.22, 'triangle', 0.4));
    if (g === 'gem' || g === 'deepcut') {
      const end = notes.length * gap;
      tone(notes[notes.length - 1] * 2, end, 0.5, 'sine', 0.22);
      tone(notes[notes.length - 1], end, 0.6, 'triangle', 0.3);
    }
  },
  /** match report: a little fanfare scaled by how the day went (0..1) */
  done(frac: number) {
    const base = frac >= 0.6 ? [523, 659, 784, 1047] : frac >= 0.3 ? [440, 554, 659, 880] : [392, 466, 587, 784];
    base.forEach((f, i) => tone(f, i * 0.11, 0.3, 'triangle', 0.35));
    tone(base[base.length - 1], base.length * 0.11, 0.7, 'sine', 0.3);
  },
};
