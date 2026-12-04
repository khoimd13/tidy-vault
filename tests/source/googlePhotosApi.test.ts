import { describe, expect, it } from 'vitest';
import {
  addPhotosToNewAlbum,
  buildRequest,
  fetchSizes,
  fetchThumbLinks,
  parseSizes,
  parseReply,
  readAccount,
  readSession,
  type Session,
} from '../../src/source/googlePhotosApi';

const SESSION: Session = { at: 'AT:tok', sid: '-123', bl: 'boq_photos_1', path: '/_/PhotosUi/' };

/** A batchexecute-style reply carrying `payload`. */
function reply(rpcid: string, payload: unknown): string {
  return `)]}'\n\n123\n${JSON.stringify([['wrb.fr', rpcid, JSON.stringify(payload), null, null, null, 'generic']])}\n`;
}

describe('readSession', () => {
  it('reads the values from the inline WIZ_global_data script', () => {
    const html = `window.WIZ_global_data = {"SNlM0e":"AT\\u003dtok","FdrFJe":"-123","cfb2h":"boq_photos_1","eptZe":"/_/PhotosUi/","other":1};`;
    expect(readSession(['var x = 1;', html])).toEqual({ ...SESSION, at: 'AT=tok' });
  });
  it('fails clearly when Google changes the page', () => {
    expect(() => readSession(['nothing here'])).toThrow(/SNlM0e/);
  });
});

describe('readAccount', () => {
  it('reads the signed-in account id and email', () => {
    const html = `window.WIZ_global_data = {"S06Grb":"104729383650123456789","oPEP7c":"me\u0040example.com","x":1};`;
    expect(readAccount([html])).toEqual({ id: '104729383650123456789', email: 'me@example.com' });
  });
  it('works without an email', () => {
    expect(readAccount(['WIZ_global_data = {"S06Grb":"42"}'])).toEqual({ id: '42', email: null });
  });
  it('gives null when the page has no account', () => {
    expect(readAccount(['nothing here'])).toBeNull();
    expect(readAccount(['WIZ_global_data = {"S06Grb":"not-a-number"}'])).toBeNull();
  });
});

describe('buildRequest and parseReply', () => {
  it('builds a batchexecute request', () => {
    const { url, body } = buildRequest(SESSION, 'OXvT9d', ['name', null, 2], '/');
    expect(url).toMatch(
      /^https:\/\/photos\.google\.com\/_\/PhotosUi\/data\/batchexecute\?rpcids=OXvT9d/,
    );
    expect(url).toContain('f.sid=-123');
    expect(decodeURIComponent(body)).toContain(
      '[[["OXvT9d","[\\"name\\",null,2]",null,"generic"]]]',
    );
    expect(body).toContain(`at=${encodeURIComponent('AT:tok')}`);
  });
  it('parses the payload and rejects odd replies', () => {
    expect(parseReply(reply('x', [['key']]))).toEqual([['key']]);
    expect(() => parseReply('<html>')).toThrow();
    expect(() => parseReply(`${JSON.stringify([['wrb.fr', 'x', null]])}`)).toThrow(/refused/);
  });
});

describe('addPhotosToNewAlbum', () => {
  const keys = Array.from({ length: 120 }, (_, i) => `AF1QipKey${String(i).padStart(4, '0')}`);

  function fakeGoogle() {
    const calls: { rpcid: string; data: unknown }[] = [];
    const fetcher = (url: string, init: RequestInit) => {
      const rpcid = new URL(url).searchParams.get('rpcids') ?? '';
      const body = typeof init.body === 'string' ? init.body : '';
      const freq = decodeURIComponent(body.split('&')[0]?.slice(6) ?? '');
      const data = JSON.parse((JSON.parse(freq) as string[][][])[0]?.[0]?.[1] ?? 'null') as unknown;
      calls.push({ rpcid, data });
      const payload =
        rpcid === 'OXvT9d'
          ? [['AF1QipAlbumKey0001']]
          : rpcid === 'snAcKc'
            ? [null, [], null, Object.assign(new Array(22).fill(null), { 21: 120 })]
            : [];
      return Promise.resolve(new Response(reply(rpcid, payload)));
    };
    return { calls, fetcher };
  }

  it('creates one album, adds photos in batches of 50 and checks the count', async () => {
    const { calls, fetcher } = fakeGoogle();
    const progress: number[] = [];
    const result = await addPhotosToNewAlbum('Vault Tidy – to remove', [...keys, keys[0] ?? ''], {
      fetcher,
      session: SESSION,
      sourcePath: '/',
      sleep: () => Promise.resolve(),
      onProgress: (added) => progress.push(added),
    });
    expect(calls.map((c) => c.rpcid)).toEqual(['OXvT9d', 'E1Cajb', 'E1Cajb', 'E1Cajb', 'snAcKc']);
    expect(calls[0]?.data).toEqual(['Vault Tidy – to remove', null, 2]);
    expect(calls[1]?.data).toEqual([keys.slice(0, 50), 'AF1QipAlbumKey0001']);
    expect(progress).toEqual([50, 100, 120]);
    expect(result).toEqual({
      albumKey: 'AF1QipAlbumKey0001',
      name: 'Vault Tidy – to remove',
      added: 120,
      verifiedCount: 120,
    });
  });

  it('never sends anything except create, add and read', async () => {
    const { calls, fetcher } = fakeGoogle();
    await addPhotosToNewAlbum('x', keys.slice(0, 3), {
      fetcher,
      session: SESSION,
      sourcePath: '/',
      sleep: () => Promise.resolve(),
    });
    expect(new Set(calls.map((c) => c.rpcid))).toEqual(new Set(['OXvT9d', 'E1Cajb', 'snAcKc']));
  });

  it('rejects junk keys and stops if the album was not created', async () => {
    const send = { fetcher: () => Promise.resolve(new Response(reply('OXvT9d', [[null]]))) };
    const deps = { ...send, session: SESSION, sourcePath: '/', sleep: () => Promise.resolve() };
    await expect(addPhotosToNewAlbum('x', ['bad key!'], deps)).rejects.toThrow('No photos');
    await expect(addPhotosToNewAlbum('x', keys.slice(0, 2), deps)).rejects.toThrow("didn't create");
  });
});

describe('exact sizes (read-only)', () => {
  /** A batch media-info reply row: [key, [.. index 9 = size .., [takesUpSpace, spaceTaken, quality]]]. */
  const row = (key: string, size: number, taken: number) => {
    const info: unknown[] = new Array<unknown>(12).fill(null);
    info[6] = 1761565838103;
    info[7] = 10_800_000;
    info[9] = size;
    info[11] = [1, taken, 2];
    return [key, info];
  };

  it('parses size, space taken and local time per photo', () => {
    const takenTs = Date.UTC(2025, 9, 27, 14, 50, 38, 103);
    const sizes = parseSizes([
      [null, [row('AF1QipA0000001', 3_200_000, 3_200_000), row('AF1QipB0000001', 2_000_000, 0)]],
    ]);
    expect(sizes.get('AF1QipA0000001')).toEqual({
      size: 3_200_000,
      spaceTaken: 3_200_000,
      takenTs,
    });
    expect(sizes.get('AF1QipB0000001')).toEqual({
      size: 2_000_000,
      spaceTaken: 0,
      takenTs,
    });
    expect(parseSizes(null).size).toBe(0);
  });

  it('leaves the time out when Google sends something else there', () => {
    const bad = row('AF1QipA0000001', 1, 1) as [string, unknown[]];
    for (const value of [null, 'x', 1e18]) {
      bad[1][6] = value;
      expect(parseSizes([[null, [bad]]]).get('AF1QipA0000001')?.takenTs).toBeNull();
    }
  });

  it('asks in batches of 100 and only ever reads', async () => {
    const keys = Array.from({ length: 230 }, (_, i) => `AF1QipSize${String(i).padStart(4, '0')}`);
    const calls: { rpcid: string; count: number }[] = [];
    const fetcher = (url: string, init: RequestInit) => {
      const rpcid = new URL(url).searchParams.get('rpcids') ?? '';
      const body = typeof init.body === 'string' ? init.body : '';
      const data = JSON.parse(
        (
          JSON.parse(decodeURIComponent(body.split('&')[0]?.slice(6) ?? '')) as string[][][]
        )[0]?.[0]?.[1] ?? 'null',
      ) as [[[[string][]]]];
      const asked = data[0][0][0].map(([k]) => k);
      calls.push({ rpcid, count: asked.length });
      return Promise.resolve(
        new Response(reply(rpcid, [[null, asked.map((k) => row(k, 1000, 500))]])),
      );
    };
    const sizes = await fetchSizes(keys, {
      fetcher,
      session: SESSION,
      sourcePath: '/',
      sleep: () => Promise.resolve(),
    });
    expect(calls).toEqual([
      { rpcid: 'EWgK9e', count: 100 },
      { rpcid: 'EWgK9e', count: 100 },
      { rpcid: 'EWgK9e', count: 30 },
    ]);
    expect(sizes.size).toBe(230);
  });
});

describe('image links (read-only)', () => {
  const key = (i: number) => `AF1QipLink${String(i).padStart(4, '0')}`;
  const link = (k: string) => `https://photos.fife.usercontent.google.com/pw/${k}`;

  it('uses the library list first and asks one by one only for the rest', async () => {
    const calls: string[] = [];
    const fetcher = (url: string, init: RequestInit) => {
      const rpcid = new URL(url).searchParams.get('rpcids') ?? '';
      calls.push(rpcid);
      const body = typeof init.body === 'string' ? init.body : '';
      const [asked] = JSON.parse(
        (
          JSON.parse(decodeURIComponent(body.split('&')[0]?.slice(6) ?? '')) as string[][][]
        )[0]?.[0]?.[1] ?? 'null',
      ) as [string];
      const answer =
        rpcid === 'lcxiM'
          ? [[0, 1, 2].map((i) => [key(i), [link(key(i))]]), null]
          : [[asked, [link(asked)]]];
      return Promise.resolve(new Response(reply(rpcid, answer)));
    };
    const links = await fetchThumbLinks([0, 1, 2, 3].map(key), null, {
      fetcher,
      session: SESSION,
      sourcePath: '/',
      authUser: '1',
      sleep: () => Promise.resolve(),
    });
    expect(calls).toEqual(['lcxiM', 'VrseUb']);
    expect(links.get(key(3))).toBe(`${link(key(3))}=w224-h224?authuser=1`);
    expect(links.size).toBe(4);
  });

  it('gives up quietly when Google keeps refusing', async () => {
    let calls = 0;
    const links = await fetchThumbLinks(
      Array.from({ length: 200 }, (_, i) => key(i)),
      null,
      {
        fetcher: () => {
          calls += 1;
          return Promise.resolve(new Response('', { status: 429 }));
        },
        session: SESSION,
        sourcePath: '/',
        authUser: '0',
        sleep: () => Promise.resolve(),
      },
    );
    expect(links.size).toBe(0);
    expect(calls).toBeLessThan(20);
  });
});
