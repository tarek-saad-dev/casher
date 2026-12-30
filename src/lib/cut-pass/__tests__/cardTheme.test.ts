import { describe, expect, it } from 'vitest';
import { cutPassTheme } from '../cardTheme';

describe('cutPassTheme', () => {
  it('gives each monthly card its own look', () => {
    const keys = ['PASS المظبوط', 'PASS الدقن', 'PASS الشعر', 'PASS السكين كير', 'PASS الكامل'].map((n) => cutPassTheme(n).key);
    expect(keys).toEqual(['mazboot', 'beard', 'hair', 'skin', 'complete']);
    const accents = ['PASS المظبوط', 'PASS الدقن', 'PASS الشعر', 'PASS السكين كير', 'PASS الكامل'].map((n) => cutPassTheme(n).accent);
    expect(new Set(accents).size).toBe(5);
  });
  it('keeps the old starter cards on the plain look', () => {
    expect(cutPassTheme('PASS شعر ×4').key).toBe('plain');
    expect(cutPassTheme('PASS شعر ودقن ×8').key).toBe('plain');
    expect(cutPassTheme(null).key).toBe('plain');
  });
});
