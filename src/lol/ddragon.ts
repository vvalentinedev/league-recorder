// Champion names and square icons from Data Dragon, Riot's public static-data
// CDN, cached on disk: each icon is downloaded once, then served locally.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isChampionKey } from './match-info.js';

const CDN = 'https://ddragon.leagueoflegends.com';
// New champions and patches: refresh the table at most this often, or for a key it lacks.
const TABLE_MAX_AGE_MS = 3 * 24 * 3600_000;
const MAX_ICON_BYTES = 512 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface ChampionTable {
  version: string;
  fetchedAt: number;
  /** key (e.g. MonkeyKing) -> display name and numeric id */
  champions: Record<string, { name: string; id: number }>;
}

export class ChampionAssets {
  private table: ChampionTable | null = null;
  private refreshing: Promise<ChampionTable | null> | null = null;
  private failedAt = 0;

  constructor(
    private dir: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  iconPath(key: string): string | null {
    return isChampionKey(key) ? join(this.dir, 'icons', `${key}.png`) : null;
  }

  async nameOf(key: string): Promise<string | null> {
    return (await this.lookup((t) => t.champions[key]))?.name ?? null;
  }

  async keyOfId(id: number): Promise<string | null> {
    return this.lookup((t) => Object.keys(t.champions).find((k) => t.champions[k]!.id === id));
  }

  /** Downloads the champion's icon if it isn't cached; true once it's on disk. */
  async ensureIcon(key: string): Promise<boolean> {
    const file = this.iconPath(key);
    if (!file) return false;
    if (await stat(file).then((s) => s.size > 0, () => false)) return true;
    const table = await this.loadTable(false);
    if (!table) return false;
    const res = await this.fetchImpl(`${CDN}/cdn/${table.version}/img/champion/${key}.png`).catch(() => null);
    if (!res?.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_ICON_BYTES || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
    await mkdir(join(this.dir, 'icons'), { recursive: true });
    await writeFile(`${file}.tmp`, buf);
    await rename(`${file}.tmp`, file);
    return true;
  }

  /** The table entry `pick` finds, refreshing the table once if it's stale or lacks it. */
  private async lookup<T>(pick: (t: ChampionTable) => T | undefined): Promise<T | null> {
    const t = await this.loadTable(false);
    const hit = t ? pick(t) : undefined;
    if (hit !== undefined) return hit;
    const fresh = await this.loadTable(true);
    return (fresh && pick(fresh)) ?? null;
  }

  private async loadTable(forceRefresh: boolean): Promise<ChampionTable | null> {
    if (!this.table) {
      const raw = await readFile(join(this.dir, 'champions.json'), 'utf8').catch(() => null);
      try {
        if (raw) this.table = JSON.parse(raw) as ChampionTable;
      } catch {
        /* refetched below */
      }
    }
    const stale = !this.table || Date.now() - this.table.fetchedAt > TABLE_MAX_AGE_MS;
    // Offline: don't retry on every lookup.
    if ((stale || forceRefresh) && Date.now() - this.failedAt > 10 * 60_000) {
      if (forceRefresh && this.table && Date.now() - this.table.fetchedAt < 60 * 60_000) return this.table;
      this.refreshing ??= this.fetchTable().finally(() => (this.refreshing = null));
      const fresh = await this.refreshing;
      if (fresh) this.table = fresh;
      else this.failedAt = Date.now();
    }
    return this.table;
  }

  private async fetchTable(): Promise<ChampionTable | null> {
    try {
      const versions = (await (await this.fetchImpl(`${CDN}/api/versions.json`)).json()) as unknown;
      const version = Array.isArray(versions) && typeof versions[0] === 'string' ? versions[0] : null;
      if (!version || !/^[0-9.]+$/.test(version)) return null;
      const data = (await (await this.fetchImpl(`${CDN}/cdn/${version}/data/en_US/champion.json`)).json()) as {
        data?: Record<string, { name?: unknown; key?: unknown }>;
      };
      const champions: ChampionTable['champions'] = {};
      for (const [key, c] of Object.entries(data.data ?? {})) {
        if (isChampionKey(key) && typeof c.name === 'string') champions[key] = { name: c.name, id: Number(c.key) };
      }
      if (!Object.keys(champions).length) return null;
      const table = { version, fetchedAt: Date.now(), champions };
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, 'champions.json'), JSON.stringify(table));
      return table;
    } catch (err) {
      console.log(`[ddragon] champion data unavailable: ${(err as Error).message}`);
      return null;
    }
  }
}
