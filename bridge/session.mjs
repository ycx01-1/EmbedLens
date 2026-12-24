import { createLineAssembler, encodeCommandLine } from './frame-lines.mjs';
import { AI51_PROTOCOL, Mcu51ShellAdapter } from './mcu51-shell.mjs';
import { SerialLink } from './transports/serial.mjs';
import { TcpLink, UdpLink } from './transports/net.mjs';

const RECONNECT_DELAYS = [1000, 2000, 4000, 8000];
const MAX_RECONNECT_ATTEMPTS = 20;
const FRAME_FLUSH_MS = 250;
const AI51_POLL_MS = 1000;

export function describeTarget(target) {
  switch (target.kind) {
    case 'serial': {
      const suffix = target.protocol === AI51_PROTOCOL ? ' · AI51 Shell' : '';
      return `${target.path} · ${target.baudRate} baud${suffix}`;
    }
    case 'tcp': return `TCP ${target.host}:${target.port}`;
    case 'udp': return `UDP ${target.host}:${target.port}`;
    default: return '未知链路';
  }
}

export function validateTarget(target) {
  if (!target || typeof target !== 'object') return '缺少目标定义';
  if (target.protocol !== undefined && target.protocol !== 'embedlens/1' && target.protocol !== AI51_PROTOCOL) {
    return `不支持的串口协议：${target.protocol}`;
  }
  if (target.kind === 'serial') {
    if (typeof target.path !== 'string' || target.path.trim().length === 0) return '串口路径为空';
    if (!Number.isFinite(target.baudRate) || target.baudRate < 1200 || target.baudRate > 4_000_000) return '波特率无效';
    if (target.protocol === AI51_PROTOCOL && Number(target.baudRate) !== 9600) {
      return 'AI51 Shell 固件固定 9600 8N1，请把波特率改为 9600';
    }
    return null;
  }
  if (target.protocol === AI51_PROTOCOL) return 'AI51 Shell 仅支持串口链路';
  if (target.kind === 'tcp' || target.kind === 'udp') {
    if (typeof target.host !== 'string' || target.host.trim().length === 0) return '主机地址为空';
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) return '端口号无效';
    if (target.kind === 'udp' && target.localPort !== undefined
      && (!Number.isInteger(target.localPort) || target.localPort < 0 || target.localPort > 65535)) return '本地端口无效';
    return null;
  }
  return '不支持的链路类型';
}

function createLink(target, handlers) {
  switch (target.kind) {
    case 'serial': return new SerialLink(target, handlers);
    case 'tcp': return new TcpLink(target, handlers);
    case 'udp': return new UdpLink(target, handlers);
    default: throw new Error(`不支持的链路类型：${target.kind}`);
  }
}

/**
 * 一次设备会话即「一条链路 + 协议拼帧 + 可选录制」。
 * 首次连接失败直接报错；连接成功后的掉线进入自动重连，把重连过程显式告诉界面。
 */
export class DeviceSession {
  constructor({ target, store, emit }) {
    this.target = target;
    this.store = store;
    this.emit = emit;
    this.id = `sess-${Date.now().toString(36)}`;
    this.deviceId = null;
    this.frameCount = 0;
    this.byteCount = 0;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.closed = false;
    this.link = null;
    this.recording = null;
    this.shell = this.target.protocol === AI51_PROTOCOL ? new Mcu51ShellAdapter() : null;
    this.pollTimer = null;
    this.assembler = createLineAssembler({
      onLine: (line) => this.handleLine(line),
      onOverflow: (maxBytes) => this.log('error', `接收缓存超过 ${maxBytes} 字节，已丢弃无效数据；请检查波特率与换行符`),
    });
  }

  get isOpen() {
    return Boolean(this.link);
  }

  async open() {
    await this.connect(false);
    return { sessionId: this.id, target: this.target, detail: describeTarget(this.target) };
  }

  async connect(isRetry) {
    this.emit({ type: 'state', state: 'connecting', detail: isRetry ? '正在尝试重新连接设备' : `正在打开 ${describeTarget(this.target)}` });
    try {
      const link = createLink(this.target, {
        onData: (text) => this.assembler.push(text),
        onClose: (reason) => this.handleDrop(reason),
        onError: (error) => this.log('error', error instanceof Error ? error.message : String(error)),
      });
      await link.open();
      if (this.closed) {
        await link.close();
        return;
      }
      this.link = link;
      this.reconnectAttempt = 0;
      this.emit({ type: 'state', state: 'connected', detail: describeTarget(this.target) });
      if (this.shell) await this.startShell();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isRetry) throw new Error(`无法打开 ${describeTarget(this.target)}：${message}`);
      this.emit({ type: 'state', state: 'disconnected', detail: '重连失败', error: message });
      this.scheduleReconnect(message);
    }
  }

  /** AI51 Shell 握手：先读版本与运行时长，再拉一次端口状态，随后按固定周期轮询 P0..P3。 */
  async startShell() {
    this.stopShellPoll();
    try {
      await this.writeRawLine('i');
      await this.writeRawLine(this.shell.preparePoll());
    } catch (error) {
      this.log('warning', `AI51 Shell 握手未收到响应：${error instanceof Error ? error.message : String(error)}`);
    }
    this.pollTimer = setInterval(() => {
      if (this.link) void this.writeRawLine(this.shell.preparePoll()).catch(() => {});
    }, AI51_POLL_MS);
  }

  stopShellPoll() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  async writeRawLine(text) {
    const link = this.link;
    if (!link) throw new Error('链路未连接，命令未发送');
    await link.write(`${text}\r`);
    return text;
  }

  handleDrop(reason) {
    if (this.closed) return;
    this.stopShellPoll();
    this.link = null;
    this.emit({ type: 'state', state: 'disconnected', detail: reason });
    this.scheduleReconnect(reason);
  }

  scheduleReconnect(reason) {
    if (this.closed) return;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.emit({ type: 'state', state: 'error', detail: '自动重连已达到上限', error: `最后一次原因：${reason}` });
      return;
    }
    const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)];
    this.reconnectAttempt += 1;
    this.emit({
      type: 'state',
      state: 'connecting',
      detail: `链路中断（${reason}），${Math.round(delay / 100) / 10}s 后自动重连，第 ${this.reconnectAttempt} 次`,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect(true);
    }, delay);
  }

  handleLine(line) {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    if (this.shell) {
      for (const translated of this.shell.handleLine(trimmed)) this.emitLine(translated);
    }
    this.byteCount += Buffer.byteLength(trimmed, 'utf8');
    this.emitLine(trimmed);
  }

  /** 统一发出一行（原始设备行或适配器合成的 embedlens/1 行），同步录制与 deviceId。 */
  emitLine(text) {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed?.protocol === 'embedlens/1' && parsed.type === 'telemetry') {
          this.frameCount += 1;
          if (!this.deviceId && typeof parsed.deviceId === 'string') {
            this.deviceId = parsed.deviceId;
            if (this.recording) this.store.setDeviceId(this.recording.id, this.deviceId);
          }
        }
      } catch {
        // 解析失败的行仍然原样转发，渲染端会给出一致的错误提示。
      }
    }

    if (this.recording) {
      this.recording.rows.push({ seq: this.recording.seq++, ts: Date.now(), line: trimmed });
    }
    this.emit({ type: 'line', data: trimmed });
  }

  async writeCommand(command) {
    const link = this.link;
    if (!link) throw new Error('链路未连接，命令未发送');
    if (this.shell) {
      const { lines, immediate } = this.shell.prepareCommand(command);
      for (const line of lines) await this.writeRawLine(line);
      for (const frame of immediate) this.emitLine(frame);
    } else {
      await link.write(encodeCommandLine(command));
    }
    if (this.recording) {
      this.store.appendCommand(this.recording.id, { requestId: command.requestId, type: command.type, payload: command.payload });
    }
    return command.requestId;
  }

  startRecording(label) {
    if (this.recording) throw new Error('当前会话已经在录制');
    if (!this.link) throw new Error('链路未连接，无法开始录制');
    const id = this.store.createRecording({ label, target: this.target });
    if (this.deviceId) this.store.setDeviceId(id, this.deviceId);
    this.recording = {
      id,
      label,
      rows: [],
      seq: 0,
      frameCount: 0,
      byteCount: 0,
      timer: setInterval(() => this.flushRecording(), FRAME_FLUSH_MS),
    };
    return { recordingId: id, label, target: describeTarget(this.target) };
  }

  flushRecording() {
    if (!this.recording || this.recording.rows.length === 0) return;
    const rows = this.recording.rows.splice(0, this.recording.rows.length);
    this.store.appendFrames(this.recording.id, rows);
  }

  async stopRecording() {
    const recording = this.recording;
    if (!recording) throw new Error('当前没有进行中的录制');
    clearInterval(recording.timer);
    this.recording = null;
    this.flushRecordingFor(recording);
    const frameCount = this.store.countFrames(recording.id);
    this.store.finishRecording(recording.id, { frameCount, byteCount: this.byteCount });
    return { recordingId: recording.id, frameCount, label: recording.label };
  }

  flushRecordingFor(recording) {
    if (recording.rows.length === 0) return;
    const rows = recording.rows.splice(0, recording.rows.length);
    this.store.appendFrames(recording.id, rows);
  }

  async close() {
    this.closed = true;
    this.stopShellPoll();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.recording) {
      try {
        await this.stopRecording();
      } catch {
        this.recording = null;
      }
    }
    this.assembler.flush();
    const link = this.link;
    this.link = null;
    if (link) await link.close();
  }

  log(level, message) {
    this.emit({ type: 'log', level, message });
  }
}

export { MAX_RECONNECT_ATTEMPTS, RECONNECT_DELAYS };
