// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { __resetPosBellForTests, armPosBell, posBellOn, ringPosBell, setPosBellOn } from '@/lib/sound/posBookingBell';

let started = 0;
let created = 0;
const param = () => ({
  value: 0,
  setValueAtTime(v: number) { if (!Number.isFinite(v)) throw new Error('bad'); },
  exponentialRampToValueAtTime(v: number) { if (!(v > 0)) throw new Error('bad ramp'); },
});
const node = () => ({ connect() {}, start() { started++; }, stop() {}, frequency: param(), gain: param(), threshold: param(), ratio: param() });
class FakeAudioContext {
  currentTime = 0; state = 'running'; destination = {};
  constructor() { created++; }
  createGain() { return node(); } createOscillator() { return node(); } createDynamicsCompressor() { return node(); }
  resume() { return Promise.resolve(); }
}

describe('POS booking bell', () => {
  beforeEach(() => {
    started = 0; created = 0; __resetPosBellForTests(); window.localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  });
  it('rings, and stays silent once the cashier mutes it', () => {
    ringPosBell();
    expect(started).toBeGreaterThan(0);
    const before = started;
    setPosBellOn(false);
    expect(posBellOn()).toBe(false);
    ringPosBell();
    expect(started).toBe(before);
  });
  it('makes no audio before the first tap', () => {
    armPosBell();
    expect(created).toBe(0);
    window.dispatchEvent(new Event('click'));
    expect(created).toBe(1);
    expect(started).toBe(0);
  });
});
