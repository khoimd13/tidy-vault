import { describe, expect, it } from 'vitest';
import { findNearDuplicates } from '../../src/ml/duplicates';
import { needsDate, withKnownDates } from '../../src/suggest/dates';
import type { PhotoItem } from '../../src/shared/types';

const TAKEN = Date.UTC(2024, 10, 24, 19, 38, 50);

const item = (id: string, extra: Partial<PhotoItem> = {}): PhotoItem => ({
  id,
  url: `https://photos.google.com/photo/${id}`,
  thumbUrl: '',
  takenAt: null,
  takenTs: null,
  aspect: 1,
  kind: 'photo',
  label: '写真 - 縦向き - 2024/11/24 19:38:50',
  ...extra,
});

describe('dates from Google when the page language is not understood', () => {
  it('fills in the date and time', () => {
    const [a] = withKnownDates([item('a')], new Map([['a', { takenTs: TAKEN }]]));
    expect(a).toMatchObject({ takenTs: TAKEN, takenAt: '2024-11-24' });
  });

  it('never overrides what the page said', () => {
    const read = item('a', { takenTs: 5, takenAt: '2020-01-01' });
    const dayOnly = item('b', { takenAt: '2020-01-01' });
    const known = new Map([
      ['a', { takenTs: TAKEN }],
      ['b', { takenTs: TAKEN }],
    ]);
    expect(withKnownDates([read, dayOnly], known)).toEqual([read, { ...dayOnly, takenTs: TAKEN }]);
  });

  it('keeps the same array when there is nothing to add', () => {
    const items = [item('a'), item('b')];
    expect(withKnownDates(items, new Map([['a', { takenTs: null }]]))).toBe(items);
  });

  it('asks again only for photos saved before dates were looked up', () => {
    expect(needsDate(item('a'), undefined)).toBe(true);
    expect(needsDate(item('a'), {})).toBe(true);
    expect(needsDate(item('a'), { takenTs: null })).toBe(false);
    expect(needsDate(item('a'), { takenTs: TAKEN })).toBe(false);
    expect(needsDate(item('a', { takenTs: TAKEN }), {})).toBe(false);
  });

  it('lets bursts be found in any language', () => {
    const items = [item('a'), item('b'), item('c')];
    const known = new Map([
      ['a', { takenTs: TAKEN }],
      ['b', { takenTs: TAKEN + 2000 }],
      ['c', { takenTs: TAKEN + 60 * 60_000 }], // same look, an hour later
    ]);
    const find = (list: PhotoItem[]) =>
      findNearDuplicates(
        list.map((i) => ({
          id: i.id,
          takenAt: i.takenAt,
          takenTs: i.takenTs,
          vec: Float32Array.from([1, 0]),
          sharpness: i.id === 'b' ? 2 : 1,
        })),
      );
    expect(find(items).size).toBe(0);
    expect([...find(withKnownDates(items, known))]).toMatchObject([['a', { keepId: 'b' }]]);
  });
});
