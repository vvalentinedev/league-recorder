import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChampionAssets } from '../../src/lol/ddragon.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lr-ddragon-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function fakeFetch(icon: Buffer = PNG) {
  const urls: string[] = [];
  const impl = (async (url: string) => {
    urls.push(url);
    if (url.endsWith('/api/versions.json')) return Response.json(['16.24.1', '16.23.1']);
    if (url.endsWith('/data/en_US/champion.json'))
      return Response.json({ data: { MonkeyKing: { name: 'Wukong', key: '62' }, KogMaw: { name: "Kog'Maw", key: '96' } } });
    if (url.endsWith('/img/champion/MonkeyKing.png')) return new Response(new Uint8Array(icon));
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  return { impl, urls };
}

describe('ChampionAssets', () => {
  it('names champions and maps ids to keys from one cached table', async () => {
    const f = fakeFetch();
    const assets = new ChampionAssets(dir, f.impl);
    expect(await assets.nameOf('MonkeyKing')).toBe('Wukong');
    expect(await assets.keyOfId(96)).toBe('KogMaw');
    expect(f.urls.filter((u) => u.endsWith('champion.json'))).toHaveLength(1);

    // A new instance reads the table from disk.
    const again = fakeFetch();
    expect(await new ChampionAssets(dir, again.impl).nameOf('KogMaw')).toBe("Kog'Maw");
    expect(again.urls).toEqual([]);
  });

  it('downloads an icon once, for the current version', async () => {
    const f = fakeFetch();
    const assets = new ChampionAssets(dir, f.impl);
    expect(await assets.ensureIcon('MonkeyKing')).toBe(true);
    expect(await readFile(assets.iconPath('MonkeyKing')!)).toEqual(PNG);
    expect(await assets.ensureIcon('MonkeyKing')).toBe(true);
    expect(f.urls.filter((u) => u.includes('/img/'))).toEqual(['https://ddragon.leagueoflegends.com/cdn/16.24.1/img/champion/MonkeyKing.png']);
  });

  it('refuses keys that are not champion keys, and files that are not PNGs', async () => {
    const assets = new ChampionAssets(dir, fakeFetch(Buffer.from('<html>')).impl);
    expect(assets.iconPath('../../evil')).toBeNull();
    expect(await assets.ensureIcon('../../evil')).toBe(false);
    expect(await assets.ensureIcon('MonkeyKing')).toBe(false);
  });
});
