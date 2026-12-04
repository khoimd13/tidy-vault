/**
 * Google Photos internal web calls. The "to remove" album is the only place Vault Tidy WRITES to
 * Google Photos, and only by creating
 * one new private album and adding photos to it. It never deletes, trashes, archives or edits.
 *
 * Google's official API can't add existing photos to an album, so this uses the same internal
 * calls the Google Photos web app makes (documented by the open-source Google Photos Toolkit,
 * MIT licence): `OXvT9d` creates an album, `E1Cajb` adds items, `snAcKc` reads an album back.
 * Like the page reader, this can break when Google changes its site; it fails safely (nothing is
 * deleted) and the panel then falls back to the link list and CSV export.
 */

export interface Session {
  /** Anti-forgery token (WIZ_global_data.SNlM0e). */
  at: string;
  /** Session id (FdrFJe). */
  sid: string;
  /** Server build label (cfb2h). */
  bl: string;
  /** App path, e.g. "/_/PhotosUi/" (eptZe). */
  path: string;
}

/**
 * Reads the session values from the page's HTML. Content scripts can't see the page's JavaScript
 * variables, but the values are embedded in an inline script as `"KEY":"value"`.
 */
export function readSession(scriptTexts: readonly string[]): Session {
  const text = scriptTexts.find((t) => t.includes('WIZ_global_data')) ?? '';
  const pick = (key: string): string => {
    const m = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
    if (!m?.[1]) throw new Error(`Google Photos session value ${key} not found`);
    return JSON.parse(`"${m[1]}"`) as string;
  };
  return { at: pick('SNlM0e'), sid: pick('FdrFJe'), bl: pick('cfb2h'), path: pick('eptZe') };
}

/** The Google account signed in to the page, so each account's results are kept apart. */
export interface Account {
  /** Google's numeric account id (WIZ_global_data.S06Grb). */
  id: string;
  /** The account's email (oPEP7c), shown in the panel; null when the page doesn't say. */
  email: string | null;
}

/** Reads the signed-in account from the page's HTML; null when it can't be found. */
export function readAccount(scriptTexts: readonly string[]): Account | null {
  const text = scriptTexts.find((t) => t.includes('WIZ_global_data')) ?? '';
  const pick = (key: string): string | null => {
    const m = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
    if (!m?.[1]) return null;
    try {
      return JSON.parse(`"${m[1]}"`) as string;
    } catch {
      return null;
    }
  };
  const id = pick('S06Grb');
  if (!id || !/^\d+$/.test(id)) return null;
  const email = pick('oPEP7c');
  return { id, email: email?.includes('@') ? email : null };
}

export function buildRequest(
  session: Session,
  rpcid: string,
  data: unknown,
  sourcePath: string,
): { url: string; body: string } {
  const params = new URLSearchParams({
    rpcids: rpcid,
    'source-path': sourcePath,
    'f.sid': session.sid,
    bl: session.bl,
    pageId: 'none',
    rt: 'c',
  });
  const freq = JSON.stringify([[[rpcid, JSON.stringify(data), null, 'generic']]]);
  return {
    url: `https://photos.google.com${session.path}data/batchexecute?${params.toString()}`,
    body: `f.req=${encodeURIComponent(freq)}&at=${encodeURIComponent(session.at)}&`,
  };
}

/** Extracts the JSON payload from a batchexecute reply (the `wrb.fr` envelope line). */
export function parseReply(text: string): unknown {
  const line = text.split('\n').find((l) => l.includes('wrb.fr'));
  if (!line) throw new Error('Unexpected reply from Google Photos');
  const envelope = JSON.parse(line) as unknown[][];
  const payload = envelope[0]?.[2];
  if (typeof payload !== 'string') throw new Error('Google Photos refused the request');
  return JSON.parse(payload) as unknown;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

async function rpc(
  fetcher: Fetcher,
  session: Session,
  rpcid: string,
  data: unknown,
  sourcePath: string,
): Promise<unknown> {
  const { url, body } = buildRequest(session, rpcid, data, sourcePath);
  const res = await fetcher(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body,
  });
  if (!res.ok) throw new Error(`Google Photos answered ${res.status}`);
  return parseReply(await res.text());
}

const at = (v: unknown, ...path: number[]): unknown =>
  path.reduce<unknown>((cur, i) => (Array.isArray(cur) ? (cur[i] as unknown) : undefined), v);

/** Photo ids in links are Google's media keys (e.g. "AF1Qip…"). */
const MEDIA_KEY = /^[A-Za-z0-9_-]{10,}$/;
export const ALBUM_BATCH = 50;

export interface AlbumResult {
  albumKey: string;
  name: string;
  added: number;
  /** Count Google reports for the album afterwards, or null if it couldn't be read. */
  verifiedCount: number | null;
}

export interface AlbumDeps {
  fetcher: Fetcher;
  session: Session;
  sourcePath: string;
  sleep: (ms: number) => Promise<void>;
  onProgress?: (added: number, total: number) => void;
}

/** Creates a new private album named `name` and adds the photos to it, in batches. */
export async function addPhotosToNewAlbum(
  name: string,
  mediaKeys: readonly string[],
  deps: AlbumDeps,
): Promise<AlbumResult> {
  const keys = [...new Set(mediaKeys)].filter((k) => MEDIA_KEY.test(k));
  if (keys.length === 0) throw new Error('No photos to add');
  const call = (rpcid: string, data: unknown) =>
    rpc(deps.fetcher, deps.session, rpcid, data, deps.sourcePath);

  const created = await call('OXvT9d', [name, null, 2]);
  const albumKey = at(created, 0, 0);
  if (typeof albumKey !== 'string' || !MEDIA_KEY.test(albumKey)) {
    throw new Error("Google Photos didn't create the album");
  }

  let added = 0;
  for (let i = 0; i < keys.length; i += ALBUM_BATCH) {
    const batch = keys.slice(i, i + ALBUM_BATCH);
    await call('E1Cajb', [batch, albumKey]);
    added += batch.length;
    deps.onProgress?.(added, keys.length);
    if (added < keys.length) await deps.sleep(400);
  }

  // Read the album back to confirm; a failed read doesn't undo a successful add.
  const count = await call('snAcKc', [albumKey, null, null, null]).then(
    (page) => at(page, 3, 21),
    () => null,
  );
  return { albumKey, name, added, verifiedCount: typeof count === 'number' ? count : null };
}

// ---------------------------------------------------------------------------------------------
// Exact file sizes and dates (READ-ONLY): the batch media-info call `EWgK9e` the web app uses for
// its Info panel. For each media key it returns the file size, how much the item really counts
// against the person's Google storage (items saved in the old free "high quality" mode count as 0)
// and when it was taken, which works whatever language the page is in.

export interface SizeInfo {
  /** File size in bytes, or null if Google didn't say. */
  size: number | null;
  /** Bytes it counts against Google storage (what deleting it would free), or null. */
  spaceTaken: number | null;
  /** When it was taken (ms, wall-clock time read as UTC, like the page's labels), or null. */
  takenTs: number | null;
}

export const SIZE_BATCH = 100;

/** Request body for the batch media-info call (shape as used by the Google Photos web app). */
function sizeRequest(keys: readonly string[]): unknown {
  const fields: unknown[] = new Array<unknown>(36).fill(null);
  fields[24] = [];
  fields[35] = [];
  return [[[keys.map((k) => [k])], [fields]]];
}

/** UTC time plus the photo's own time zone offset (both ms); null when it makes no sense. */
function wallClock(utc: unknown, offset: unknown): number | null {
  if (typeof utc !== 'number' || !Number.isFinite(utc)) return null;
  const ts = utc + (typeof offset === 'number' ? offset : 0);
  const year = new Date(ts).getUTCFullYear();
  return year >= 1800 && year <= 2200 ? ts : null;
}

/** Reads `{ mediaKey → SizeInfo }` from a batch media-info reply payload. */
export function parseSizes(payload: unknown): Map<string, SizeInfo> {
  const out = new Map<string, SizeInfo>();
  const rows = at(payload, 0, 1);
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const key = at(row, 0);
    const info = at(row, 1);
    if (typeof key !== 'string' || !Array.isArray(info)) continue;
    const size = info[9] as unknown;
    const storage = info.at(-1) as unknown;
    const taken = Array.isArray(storage) ? (storage[1] as unknown) : undefined;
    out.set(key, {
      size: typeof size === 'number' ? size : null,
      spaceTaken: typeof taken === 'number' ? taken : null,
      takenTs: wallClock(info[6], info[7]),
    });
  }
  return out;
}

/** Looks up exact sizes and dates for these photos, in batches. Read-only: changes nothing. */
export async function fetchSizes(
  mediaKeys: readonly string[],
  deps: Omit<AlbumDeps, 'onProgress'>,
): Promise<Map<string, SizeInfo>> {
  const keys = [...new Set(mediaKeys)].filter((k) => MEDIA_KEY.test(k));
  const out = new Map<string, SizeInfo>();
  for (let i = 0; i < keys.length; i += SIZE_BATCH) {
    const batch = keys.slice(i, i + SIZE_BATCH);
    const payload = await rpc(
      deps.fetcher,
      deps.session,
      'EWgK9e',
      sizeRequest(batch),
      deps.sourcePath,
    );
    for (const [k, v] of parseSizes(payload)) out.set(k, v);
    if (i + SIZE_BATCH < keys.length) await deps.sleep(300);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Image links (READ-ONLY), for photos whose tile had no picture yet. `lcxiM` lists the library by
// date (up to 500 photos with their image link per call); `VrseUb` describes one photo, for those
// the list doesn't have (e.g. in someone else's album).

const LINK_PAGES = 4;
const LINKS_AT_ONCE = 4;

export interface LinkDeps extends Omit<AlbumDeps, 'onProgress'> {
  /** Which signed-in account the page shows ("0", "1", …); image links need it. */
  authUser: string;
}

/** Image links by media key; `newest` is when the newest of these photos was taken (ms). */
export async function fetchThumbLinks(
  mediaKeys: readonly string[],
  newest: number | null,
  deps: LinkDeps,
): Promise<Map<string, string>> {
  const missing = new Set(mediaKeys.filter((k) => MEDIA_KEY.test(k)));
  const out = new Map<string, string>();
  const call = (rpcid: string, data: unknown) =>
    rpc(deps.fetcher, deps.session, rpcid, data, deps.sourcePath);
  const found = (key: unknown, link: unknown): boolean => {
    if (typeof key !== 'string' || !missing.has(key) || typeof link !== 'string' || !link) {
      return false;
    }
    missing.delete(key);
    out.set(key, `${link.replace(/=[^/=]*$/, '')}=w224-h224?authuser=${deps.authUser}`);
    return true;
  };

  // A day of margin: dates read from the page are local time.
  const before = newest === null ? null : newest + 24 * 60 * 60_000;
  let page: unknown = null;
  for (let i = 0; i < LINK_PAGES && missing.size > 0; i++) {
    const reply = await call('lcxiM', [page, before, 500, null, 1, 1, 1]).catch(() => null);
    const rows = at(reply, 0);
    if (!Array.isArray(rows)) break;
    const hits = rows.filter((row) => found(at(row, 0), at(row, 1, 0))).length;
    page = at(reply, 1);
    if (hits === 0 || typeof page !== 'string' || !page) break;
    await deps.sleep(200);
  }

  const rest = [...missing];
  let failures = 0;
  const worker = async () => {
    // Stop early when Google keeps refusing, instead of asking hundreds of times.
    for (let key = rest.shift(); key !== undefined && failures < 10; key = rest.shift()) {
      const reply = await call('VrseUb', [key, null, null, null, null]).catch(() => null);
      if (!found(key, at(reply, 0, 1, 0))) failures += 1;
    }
  };
  await Promise.all(Array.from({ length: LINKS_AT_ONCE }, worker));
  return out;
}
