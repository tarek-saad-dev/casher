'use client';
/**
 * The CUT door bell at the POS when a new booking reaches the queue (owner approval 2026-12-27).
 * Made with Web Audio: no sound file. The same bell the website rings when a customer books.
 * Audio unlocks on the cashier's first tap on the page; the bell never plays on page load.
 * The cashier's mute choice is kept on this device.
 */
const MUTE_KEY = 'pos-booking-sound';
let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let armed = false;

export function posBellOn(): boolean {
  try { return window.localStorage.getItem(MUTE_KEY) !== '0'; } catch { return true; }
}
export function setPosBellOn(on: boolean): void {
  try { window.localStorage.setItem(MUTE_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}

function init(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx) { if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined); return ctx; }
  const AC = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try { ctx = new AC(); } catch { return null; }
  const master = ctx.createGain(); master.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 4;
  master.connect(comp); comp.connect(ctx.destination);
  out = master;
  return ctx;
}

function bell(c: AudioContext, f: number, t: number, d: number, g: number) {
  const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), a = c.createGain();
  car.frequency.value = f; mod.frequency.value = f * 2;
  mg.gain.setValueAtTime(f * 1.1, t); mg.gain.exponentialRampToValueAtTime(1, t + d);
  mod.connect(mg); mg.connect(car.frequency);
  a.gain.setValueAtTime(0.0001, t); a.gain.exponentialRampToValueAtTime(g, t + 0.004); a.gain.exponentialRampToValueAtTime(0.0001, t + d);
  car.connect(a); a.connect(out!);
  car.start(t); mod.start(t); car.stop(t + d + 0.05); mod.stop(t + d + 0.05);
}

/** Unlocks audio on the cashier's first tap or key press. Makes no sound. */
export function armPosBell(): void {
  if (armed || typeof window === 'undefined') return;
  armed = true;
  const unlock = () => { try { init(); } catch { /* ignore */ } };
  for (const type of ['touchend', 'click', 'keydown'] as const) window.addEventListener(type, unlock, { capture: true, passive: true });
}

/** «دينج دونج». Silent if muted or the browser refuses audio. Never throws. */
export function ringPosBell(): void {
  if (typeof window === 'undefined' || !posBellOn()) return;
  try {
    const c = init();
    if (!c || !out) return;
    const t = c.currentTime + 0.02;
    bell(c, 1479.98, t, 0.95, 0.2);
    bell(c, 1174.66, t + 0.3, 1.15, 0.2);
  } catch { /* stays silent */ }
}

/** Test hook. */
export function __resetPosBellForTests() { ctx = null; out = null; armed = false; }
