import { OBSWebSocket } from 'obs-websocket-js';

export interface IObsClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isRecording(): Promise<boolean>;
  startRecord(): Promise<void>;
  stopRecord(): Promise<void>;
}

export class ObsClient implements IObsClient {
  private obs = new OBSWebSocket();
  private connected = false;

  constructor(
    private url: string,
    private password?: string,
  ) {}

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.obs.connect(this.url, this.password, { rpcVersion: 1 });
    this.connected = true;
    this.obs.on('ConnectionClosed', () => {
      this.connected = false;
      console.error('[obs] connection closed');
    });
    const { obsVersion, obsWebSocketVersion } = await this.obs.call('GetVersion');
    console.log(`[obs] connected (${this.url}) obs=${obsVersion} ws=${obsWebSocketVersion}`);
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    await this.obs.disconnect();
    this.connected = false;
  }

  async isRecording(): Promise<boolean> {
    const { outputActive } = await this.obs.call('GetRecordStatus');
    return outputActive;
  }

  async startRecord(): Promise<void> {
    if (await this.isRecording()) {
      console.log('[obs] already recording, skip StartRecord');
      return;
    }
    await this.obs.call('StartRecord');
    console.log('[obs] StartRecord sent');
  }

  async stopRecord(): Promise<void> {
    if (!(await this.isRecording())) {
      console.log('[obs] not recording, skip StopRecord');
      return;
    }
    await this.obs.call('StopRecord');
    console.log('[obs] StopRecord sent');
  }
}

export class FakeObsClient implements IObsClient {
  private recording = false;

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

  async stopRecord(): Promise<void> {
    if (!this.recording) {
      console.log('[obs:mock] not recording, skip');
      return;
    }
    this.recording = false;
    console.log('[obs:mock] ■ STOP recording (fake)');
  }
}

export function createObsClient(opts: { url: string; password?: string; mock: boolean }): IObsClient {
  if (opts.mock) return new FakeObsClient();
  return new ObsClient(opts.url, opts.password);
}
