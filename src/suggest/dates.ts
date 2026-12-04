/**
 * Dates that don't depend on the page's language. Tile labels are only understood in English and
 * Vietnamese; for the rest, Google Photos' own record (the size lookup) says when a photo was taken.
 */
import type { PhotoItem } from '../shared/types';

export interface KnownDate {
  /**
   * When it was taken (ms, wall-clock time read as UTC, like PhotoItem.takenTs). null when Google
   * didn't say, undefined when saved before dates were looked up.
   */
  takenTs?: number | null;
}

/** True when the photo has no time and Google hasn't been asked for it yet. */
export function needsDate(item: PhotoItem, known: KnownDate | undefined): boolean {
  return typeof item.takenTs !== 'number' && known?.takenTs === undefined;
}

/** Fills in missing dates; what the page said always wins. Same array when nothing changed. */
export function withKnownDates(
  items: PhotoItem[],
  known: ReadonlyMap<string, KnownDate>,
): PhotoItem[] {
  let changed = false;
  const out = items.map((item) => {
    if (typeof item.takenTs === 'number') return item;
    const takenTs = known.get(item.id)?.takenTs;
    if (typeof takenTs !== 'number') return item;
    changed = true;
    return {
      ...item,
      takenTs,
      takenAt: item.takenAt ?? new Date(takenTs).toISOString().slice(0, 10),
    };
  });
  return changed ? out : items;
}
