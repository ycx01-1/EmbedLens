import type {
  ConnectionConfig,
  HostCommand,
  ReplayStatus,
  TransportHandlers,
} from '../types/telemetry';
import { LineTransport } from './lineTransport';

interface BridgeMessage {
  type: string;
  [key: string]: unknown;
}

interface PendingRequest {
  resolve: (message: BridgeMessage) => void;
  reject: (error: Error) => void;
  timer: number;
}

export type BridgeConfig = Extract<ConnectionConfig, { kind: 'bridge' }>;

export function normalizeBridgeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return 'ws://127.0.0.1:8787/control';
  const withScheme = /^wss?:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
  const parsed = new URL(withScheme);
  if (!parsed.pathname || parsed.pathname === '/') parsed.pathname = '/control';
  return parsed.toString();
}

/**
 * 硬件桥链路：渲染进程不再直接打开串口，而是把命令交给桥进程，
 * 桥独占 COM 口并负责断线重连；这里只保留与其它链路完全一致的收发接口。
 */
export class BridgeTransport extends LineTransport {
  private socket?: WebSocket;
  private pending = new Map<string, PendingRequest>();
  private requestCounter = 0;
  private closedByUs = false;
  private replayMeta?: { recordingId: string; label: string };
  private recordingId?: string;

  constructor(private readonly url: string, private readonly config: BridgeConfig) {
    super();
  }

  get activeRecordingId(): string | undefined {
    return this.recordingId;
  }

  async connect(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
    this.closedByUs = false;
    const endpoint = normalizeBridgeUrl(this.url);
    handlers.onState('connecting', `正在连接硬件桥 ${endpoint}`);

    const socket = new WebSocket(endpoint);
    this.socket = socket;
    socket.onmessage = (event) => this.handleMessage(String(event.data));
    socket.onclose = () => {
      this.rejectPending(new Error('硬件桥连接已关闭'));
      if (!this.closedByUs) handlers.onState('disconnected', '硬件桥连接已关闭');
    };

    let socketOpened = false;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        socket.close();
        reject(new Error(`连接硬件桥 ${endpoint} 超时。请先运行 npm run bridge，或在桌面版中打开 EmbedLens`));
      }, 6000);
      socket.onopen = () => {
        socketOpened = true;
        window.clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        if (socketOpened) {
          handlers.onLog('warning', '硬件桥连接出现异常，等待桥自动恢复');
          return;
        }
        window.clearTimeout(timer);
        reject(new Error(`无法连接硬件桥 ${endpoint}。请确认桥进程已启动并且端口未被占用`));
      };
    });

    const welcome = await this.request({ type: 'hello' }, 'welcome', 5000);
    if (welcome.protocol !== 'bridge/1') throw new Error('硬件桥协议版本不匹配，请更新桥进程');

    if (this.config.mode === 'replay') {
      const replayOpened = await this.request(
        { type: 'replay.open', recordingId: this.config.replayId, rate: this.config.rate },
        'replay.opened',
        10_000,
      );
      this.replayMeta = {
        recordingId: this.config.replayId,
        label: typeof replayOpened.label === 'string' ? replayOpened.label : this.config.label ?? '录制回放',
      };
      handlers.onState('connected', `回放 · ${this.replayMeta.label} · ${this.config.rate}×`);
      return;
    }

    const sessionOpened = await this.request({ type: 'session.open', target: this.config.target }, 'session.opened', 20_000);
    handlers.onState('connected', typeof sessionOpened.detail === 'string' ? sessionOpened.detail : '硬件桥已连接');
  }

  async disconnect(): Promise<void> {
    this.closedByUs = true;
    this.rejectPending(new Error('链路已断开'));
    const socket = this.socket;
    this.socket = undefined;
    this.recordingId = undefined;
    socket?.close();
    this.handlers?.onState('disconnected', '链路已断开');
  }

  async send(command: HostCommand): Promise<void> {
    await this.request({ type: 'command', command }, 'command.sent', 6000);
  }

  async startRecording(label: string): Promise<{ recordingId: string; label: string }> {
    const response = await this.request({ type: 'record.start', label }, 'record.started', 8000);
    const recordingId = String(response.recordingId);
    this.recordingId = recordingId;
    return { recordingId, label: String(response.label ?? label) };
  }

  async stopRecording(): Promise<{ recordingId: string; frameCount: number }> {
    const response = await this.request({ type: 'record.stop' }, 'record.stopped', 10_000);
    this.recordingId = undefined;
    return { recordingId: String(response.recordingId), frameCount: Number(response.frameCount ?? 0) };
  }

  async controlReplay(action: 'pause' | 'resume' | 'rate' | 'seek' | 'stop', value?: number): Promise<void> {
    this.sendRaw({ type: 'replay.control', action, value });
  }

  async addBookmark(recordingId: string, ts: number, label: string): Promise<void> {
    await this.request({ type: 'bookmark.add', recordingId, ts, label }, 'bookmark.added', 6000);
  }

  private handleMessage(raw: string): void {
    let message: BridgeMessage;
    try {
      message = JSON.parse(raw);
    } catch {
      this.handlers?.onLog('warning', '硬件桥返回了无法解析的控制消息');
      return;
    }

    if (message.type === 'line' && typeof message.data === 'string') {
      this.ingestText(`${message.data}\n`);
      return;
    }
    if (message.type === 'state') {
      const state = message.state;
      if (state === 'connected' || state === 'connecting' || state === 'disconnected' || state === 'error') {
        this.handlers?.onState(state, String(message.detail ?? ''), typeof message.error === 'string' ? message.error : undefined);
      }
      return;
    }
    if (message.type === 'log') {
      const level = message.level === 'error' ? 'error' : message.level === 'warning' ? 'warning' : 'info';
      this.handlers?.onLog(level, String(message.message ?? ''));
      return;
    }
    if (message.type === 'replay.state' && this.replayMeta) {
      const status: ReplayStatus = {
        state: (message.state as ReplayStatus['state']) ?? 'playing',
        position: Number(message.position ?? 0),
        index: Number(message.index ?? 0),
        total: Number(message.total ?? 0),
        rate: Number(message.rate ?? this.replayRate()),
        recordingId: this.replayMeta.recordingId,
        label: this.replayMeta.label,
      };
      this.handlers?.onReplay?.(status);
      return;
    }
    if (message.type === 'error') {
      const requestId = typeof message.requestId === 'string' ? message.requestId : undefined;
      const error = new Error(String(message.message ?? '硬件桥返回错误'));
      if (requestId && this.pending.has(requestId)) {
        this.pending.get(requestId)?.reject(error);
        this.pending.delete(requestId);
      } else {
        this.handlers?.onLog('error', error.message);
      }
      return;
    }
    const requestId = typeof message.requestId === 'string' ? message.requestId : undefined;
    if (requestId && this.pending.has(requestId)) {
      this.pending.get(requestId)?.resolve(message);
      this.pending.delete(requestId);
      return;
    }
    if (message.type === 'session.closed') {
      this.handlers?.onState('disconnected', '设备会话已关闭');
    }
  }

  private replayRate(): number {
    return this.config.mode === 'replay' ? this.config.rate : 1;
  }

  private request(payload: Record<string, unknown>, expectType: string, timeoutMs: number): Promise<BridgeMessage> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('硬件桥未连接'));
    const requestId = `r${++this.requestCounter}`;
    return new Promise<BridgeMessage>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`硬件桥未在 ${timeoutMs / 1000}s 内响应「${expectType}」`));
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: (message) => {
          window.clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
        timer,
      });
      socket.send(JSON.stringify({ ...payload, requestId }));
    });
  }

  private sendRaw(payload: Record<string, unknown>): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  }

  private rejectPending(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      window.clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }
}
