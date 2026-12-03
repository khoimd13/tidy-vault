import { describe, expect, it } from 'vitest';
import { toConfidence } from '../../src/ml/classifier';
import { createClipClassifier, type Analysis } from '../../src/ml/clipClassifier';
import { FACE_MAX_SCORE, showsClearFace } from '../../src/ml/people';
import type { TextBank } from '../../src/ml/zeroShot';
import { buildSuggestions, groupSuggestions } from '../../src/suggest/suggestions';
import { photo } from '../fixtures';

const v = (...x: number[]) => new Float32Array(x);
// Axis 0: looks like a meme. Axis 1: shows people. Axis 2: anything else.
const bank: TextBank = {
  labels: [
    { categoryId: 'memes', text: 'Memes', vec: v(1, 0, 0) },
    { categoryId: null, text: 'a photo', vec: v(0, 0, 1) },
  ],
  prompts: [{ categoryId: 'memes', text: 'a meme', vec: v(1, 0, 0) }],
  people: { yes: [v(0, 1, 0)], no: [v(0, 0, 1)] },
};
const sharp = { sharpness: 400, brightness: 120, contrast: 50 };
const blurry = { sharpness: 5, brightness: 120, contrast: 50 };
const dark = { sharpness: 5, brightness: 8, contrast: 5 };
const face: Analysis = { vec: v(0.8, 0.6, 0), quality: sharp };
const noFace: Analysis = { vec: v(0.8, 0, 0.6), quality: sharp };
const now = new Date('2026-01-01');

describe('photos with a clear face', () => {
  it('are recognised, also when dim light measures as blurry, but not when very dark', () => {
    expect(showsClearFace(face.vec, sharp, bank)).toBe(true);
    expect(showsClearFace(noFace.vec, sharp, bank)).toBe(false);
    expect(showsClearFace(face.vec, blurry, bank)).toBe(true);
    expect(showsClearFace(face.vec, dark, bank)).toBe(false);
  });

  it('are never High and say why, while the same photo without a face is', () => {
    const c = createClipClassifier(
      bank,
      new Map([
        ['f', face],
        ['n', noFace],
      ]),
    );
    const withFace = c.score(photo('f'), now)[0];
    expect(withFace?.score).toBeLessThanOrEqual(FACE_MAX_SCORE);
    expect(withFace?.reasons).toContain('Shows a face');
    expect(toConfidence(c.score(photo('n'), now)[0]?.score ?? 0)).toBe('high');
  });

  it('are not called blurry by the measurement alone', () => {
    // A good selfie in dim light: the model sees people, the thumbnail has little fine detail.
    const selfie: Analysis = { vec: v(0, 1, 0.3), quality: blurry };
    const place: Analysis = { vec: v(0, 0, 1), quality: blurry };
    const c = createClipClassifier(
      bank,
      new Map([
        ['s', selfie],
        ['p', place],
      ]),
    );
    expect(c.score(photo('s'), now)).toEqual([]);
    expect(c.score(photo('p'), now)[0]?.categoryId).toBe('blurry');
  });

  it('do not hold back near-duplicates', () => {
    const dup = { keepId: 'k', similarity: 0.98, minutesApart: 1, groupSize: 2 };
    const c = createClipClassifier(bank, new Map([['f', face]]), undefined, new Map([['f', dup]]));
    const d = c.score(photo('f'), now).find((s) => s.categoryId === 'duplicates');
    expect(toConfidence(d?.score ?? 0)).toBe('high');
    expect(d?.face).toBeUndefined();
  });

  it('come last in their group, even when older', () => {
    const c = createClipClassifier(
      bank,
      new Map([
        ['f', face],
        ['n', noFace],
      ]),
    );
    const items = [photo('f', { takenAt: '2015-01-01' }), photo('n', { takenAt: '2024-01-01' })];
    const [group] = groupSuggestions(buildSuggestions(items, c, new Map(), now));
    expect(group?.suggestions.map((s) => s.item.id)).toEqual(['n', 'f']);
  });
});
