import type { GameEventData, LoLEvent, LoLGameStats } from './types.js';

export class LoLNotInGameError extends Error {
  constructor() {
    super('Not in a League game (Live Client unreachable)');
  }
}

export class LoLClient {
  constructor(private baseUrl: string) {}

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  async getGameStats(): Promise<LoLGameStats | null> {
    const res = await fetch(this.url('/liveclientdata/gamestats'));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`gamestats HTTP ${res.status}`);
    const data = (await res.json()) as { gameTime: number; gameMode: string; mapName?: string };
    return { gameTime: data.gameTime, gameMode: data.gameMode, mapName: data.mapName };
  }

  async getEvents(sinceEventId = 0): Promise<LoLEvent[]> {
    const res = await fetch(this.url(`/liveclientdata/eventdata?eventNumber=${sinceEventId}`));
    if (res.status === 404) throw new LoLNotInGameError();
    if (!res.ok) throw new Error(`eventdata HTTP ${res.status}`);
    const data = (await res.json()) as GameEventData;
    return Array.isArray(data.Events) ? data.Events : [];
  }

  async isInGame(): Promise<boolean> {
    try {
      const stats = await this.getGameStats();
      return stats !== null;
    } catch {
      return false;
    }
  }
}
