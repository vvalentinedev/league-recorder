import { OBSWebSocket } from 'obs-websocket-js';
import { DISPLAY_FALLBACK_INPUT, GAME_INPUT, planCaptureSync, type ItemTransform } from './capture.js';

export interface IObsClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isRecording(): Promise<boolean>;
  startRecord(): Promise<void>;
  stopRecord(): Promise<string | null>;
  setRecordDirectory(dir: string): Promise<void>;
  /** Fits the game capture to the canvas and shows the display fallback only while the game isn't hooked. */
  syncCapture(): Promise<void>;
  configure(url: string, password: string): void;
}

const NOT_READY_TIMEOUT_MS = 90_000;
const NOT_READY_INTERVAL_MS = 750;

function isNotReadyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown })?.code;
  return code === 207 || /not ready to perform/i.test(msg);
}

export async function withNotReadyRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!isNotReadyError(err) || Date.now() - start > NOT_READY_TIMEOUT_MS) throw err;
      attempt += 1;
      if (attempt === 1) console.log(`[obs] not ready yet (${label}), waiting for OBS to finish loading...`);
      await new Promise((r) => setTimeout(r, NOT_READY_INTERVAL_MS));
    }
  }
}

export class ObsClient implements IObsClient {
  private obs = new OBSWebSocket();
  private connected = false;

  constructor(
    private url = '',
    private password?: string,
  ) {}

  configure(url: string, password: string): void {
    this.url = url;
    this.password = password;
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.obs.connect(this.url, this.password, { rpcVersion: 1 });
    this.connected = true;
    this.obs.on('ConnectionClosed', () => {
      this.connected = false;
      console.error('[obs] connection closed');
    });
    const { obsVersion, obsWebSocketVersion } = await withNotReadyRetry('GetVersion', () =>
      this.obs.call('GetVersion'),
    );
    console.log(`[obs] connected (${this.url}) obs=${obsVersion} ws=${obsWebSocketVersion}`);
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    await this.obs.disconnect();
    this.connected = false;
  }

  async isRecording(): Promise<boolean> {
    const { outputActive } = await withNotReadyRetry('GetRecordStatus', () =>
      this.obs.call('GetRecordStatus'),
    );
    return outputActive;
  }

  async startRecord(): Promise<void> {
    if (await this.isRecording()) {
      console.log('[obs] already recording, skip StartRecord');
      return;
    }
    await withNotReadyRetry('StartRecord', () => this.obs.call('StartRecord'));
    console.log('[obs] StartRecord sent');
  }

  async stopRecord(): Promise<string | null> {
    if (!(await this.isRecording())) {
      console.log('[obs] not recording, skip StopRecord');
      return null;
    }
    const { outputPath } = await withNotReadyRetry('StopRecord', () => this.obs.call('StopRecord'));
    console.log(`[obs] StopRecord sent -> ${outputPath}`);
    return outputPath;
  }

  async setRecordDirectory(dir: string): Promise<void> {
    await withNotReadyRetry('SetRecordDirectory', () =>
      this.obs.call('SetRecordDirectory', { recordDirectory: dir }),
    );
    console.log(`[obs] record directory -> ${dir}`);
  }

  async syncCapture(): Promise<void> {
    const { currentProgramSceneName: sceneName } = await this.obs.call('GetCurrentProgramScene');
    const { sceneItems } = await this.obs.call('GetSceneItemList', { sceneName });
    const idOf = (name: string) => sceneItems.find((i) => i.sourceName === name)?.sceneItemId as number | undefined;
    const gameId = idOf(GAME_INPUT);
    const fallbackId = idOf(DISPLAY_FALLBACK_INPUT);
    if (gameId === undefined || fallbackId === undefined) return; // a scene the user changed: leave it alone
    const [{ sceneItemTransform }, { sceneItemEnabled }, { baseWidth, baseHeight }] = await Promise.all([
      this.obs.call('GetSceneItemTransform', { sceneName, sceneItemId: gameId }),
      this.obs.call('GetSceneItemEnabled', { sceneName, sceneItemId: fallbackId }),
      this.obs.call('GetVideoSettings'),
    ]);
    const game = sceneItemTransform as unknown as ItemTransform;
    const plan = planCaptureSync({
      game,
      fallbackEnabled: sceneItemEnabled,
      canvas: { width: baseWidth, height: baseHeight },
    });
    if (plan.gameTransform) {
      await this.obs.call('SetSceneItemTransform', {
        sceneName,
        sceneItemId: gameId,
        sceneItemTransform: plan.gameTransform,
      });
      console.log(`[obs] game capture fitted to ${baseWidth}x${baseHeight}`);
    }
    if (plan.fallbackEnabled !== null) {
      await this.obs.call('SetSceneItemEnabled', {
        sceneName,
        sceneItemId: fallbackId,
        sceneItemEnabled: plan.fallbackEnabled,
      });
      console.log(
        plan.fallbackEnabled
          ? '[obs] game not hooked: display fallback on'
          : `[obs] game hooked (${game.sourceWidth}x${game.sourceHeight}): display fallback off`,
      );
    }
  }
}

export class FakeObsClient implements IObsClient {
  private recording = false;

  configure(): void {}

  async connect(): Promise<void> {
    console.log('[obs:mock] connected (no real OBS)');
  }

  async disconnect(): Promise<void> {
    console.log('[obs:mock] disconnected');
  }

  async isRecording(): Promise<boolean> {
    return this.recording;
  }

  async startRecord(): Promise<void> {
    if (this.recording) {
      console.log('[obs:mock] already recording, skip');
      return;
    }
    this.recording = true;
    console.log('[obs:mock] ● START recording (fake)');
  }

  async stopRecord(): Promise<string | null> {
    if (!this.recording) {
      console.log('[obs:mock] not recording, skip');
      return null;
    }
    this.recording = false;
    console.log('[obs:mock] ■ STOP recording (fake)');
    return null;
  }

  async setRecordDirectory(): Promise<void> {}

  async syncCapture(): Promise<void> {}
}

export function createObsClient(opts: { url: string; password?: string; mock: boolean }): IObsClient {
  if (opts.mock) return new FakeObsClient();
  return new ObsClient(opts.url, opts.password);
}
