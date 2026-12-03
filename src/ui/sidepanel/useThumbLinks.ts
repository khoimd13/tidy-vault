/**
 * Image links for photos that have none. Google Photos only draws pictures while its tab is
 * visible and the computer keeps up, so a scan can find photos without their picture. Those links
 * (and links that stopped working) are asked from Google Photos directly, by photo id.
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { PhotoItem } from '../../shared/types';

/** Looks up image links (id → link); throws when the tab can't answer right now. */
export type LinkFetcher = (ids: string[], newest: number | null) => Promise<Record<string, string>>;

const CHUNK = 300;
/** Most tiles get their picture from the page moments later, so wait before asking. */
const WAIT_MS = 3000;
const MAX_FAILURES = 3;

export function useThumbLinks(
  items: PhotoItem[],
  failedUrls: ReadonlySet<string>,
  fetchLinks: LinkFetcher | null,
  onFound: (items: PhotoItem[]) => void,
) {
  /** Photos already asked about; each is asked once until retry(). */
  const tried = useRef(new Set<string>());
  const busy = useRef(false);
  const failures = useRef(0);
  const [round, setRound] = useState(0);
  const latest = useRef({ items, failedUrls });
  latest.current = { items, failedUrls };

  const todo = () =>
    latest.current.items.filter(
      (i) =>
        (i.thumbUrl === '' || latest.current.failedUrls.has(i.thumbUrl)) &&
        !tried.current.has(i.id),
    );
  const waiting = todo().length;

  useEffect(() => {
    if (!fetchLinks || waiting === 0 || busy.current) return;
    busy.current = true;
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      // Newest first, so one chunk covers one stretch of the library.
      const chunk = todo()
        .sort((a, b) => (b.takenTs ?? 0) - (a.takenTs ?? 0))
        .slice(0, CHUNK);
      try {
        if (chunk.length > 0) {
          const links = await fetchLinks(
            chunk.map((i) => i.id),
            chunk[0]?.takenTs ?? null,
          );
          failures.current = 0;
          for (const i of chunk) tried.current.add(i.id);
          const byId = new Map(latest.current.items.map((i) => [i.id, i]));
          onFound(
            chunk.flatMap((i) => {
              const thumbUrl = links[i.id];
              return thumbUrl ? [{ ...(byId.get(i.id) ?? i), thumbUrl }] : [];
            }),
          );
        }
      } catch {
        // The tab may be reloading. After a few tries, stop and let the person retry.
        failures.current += 1;
        if (failures.current >= MAX_FAILURES) for (const i of todo()) tried.current.add(i.id);
      } finally {
        busy.current = false;
        setRound((r) => r + 1);
      }
    })();
  }, [waiting > 0, fetchLinks, round]);

  const retry = useCallback(() => {
    tried.current.clear();
    failures.current = 0;
    setRound((r) => r + 1);
  }, []);

  return { waiting, retry };
}
