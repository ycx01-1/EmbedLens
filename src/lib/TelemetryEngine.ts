import { PARAMETER_DEFINITIONS } from '../data/hardware';
import type {
  ConnectionConfig,
  ConnectionInfo,
  EngineSnapshot,
  LogEntry,
  ParameterAck,
  ParameterCommitAck,
  Scenario,
  TelemetryFrame,
} from '../types/telemetry';
import { runDiagnostics } from './diagnostics';
import { fallbackPinPlan, type PinExpectation } from './pinPlan';
import { createTransport, SimulatorTransport } from './transports';
import { BridgeTransport } from './bridgeTransport';
import type { TelemetryTransport } from '../types/telemetry';

const DISCONNECTED: ConnectionInfo = {
  kind: 'simulation',
  state: 'disconnected',
  label: '未连接',
  detail: '选择仿真或真实硬件',
};

export class TelemetryEngine {
  private snapshot: EngineSnapshot = {
    frame: null,
    connection: DISCONNECTED,
    diagnostics: [],
    logs: [],
    rate: 0,
    dropped: 0,
    paused: false,
    pendingParameters: false,
    commit: { state: 'idle', detail: '' },
    replay: null,
  };
  private listeners = new Set<() => void>();
  private transport?: TelemetryTransport;
  private history: TelemetryFrame[] = [];
  private latestFrame?: TelemetryFrame;
  private lastReceivedAt = 0;
  private lastSequence?: number;
  private arrivalTimes: number[] = [];
  private watchdog?: number;
  private emitTimer?: number;
  private parameterTimer?: number;
  private commitTimer?: number;
  private commitRequestId?: string;
  private pendingValues?: Record<string, number>;
  private pendingRequestId?: string;
  private pinPlan: PinExpectation[] = fallbackPinPlan();
  private logId = 0;

  getSnapshot = (): EngineSnapshot => this.snapshot;

  /** 切换装配/主控时更新引脚期望，并立即重算当前帧的诊断。 */
  setPinPlan(plan: PinExpectation[]): void {
    this.pinPlan = plan;
    if (!this.latestFrame) return;
    this.update({ diagnostics: runDiagnostics(this.latestFrame, this.history, false, this.pinPlan) });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getHistory(): readonly TelemetryFrame[] {
    return this.history;
  }

  async connect(config: ConnectionConfig): Promise<void> {
    if (config.kind === 'simulation' && this.transport instanceof SimulatorTransport && this.snapshot.connection.state === 'connected') {
      this.transport.setScenario(config.scenario);
      return;
    }
    await this.disconnect(false);
    const transport = createTransport(config);
    this.transport = transport;
    this.history = [];
    this.latestFrame = undefined;
    this.lastSequence = undefined;
    this.arrivalTimes = [];
    this.update({
      frame: null,
      diagnostics: [],
      rate: 0,
      dropped: 0,
      replay: null,
      connection: {
        kind: config.kind,
        state: 'connecting',
        label: this.labelFor(config.kind),
        detail: '正在建立数据链路',
      },
    });

    try {
      await transport.connect({
        onFrame: (frame) => {
          if (this.transport === transport) this.receiveFrame(frame);
        },
        onState: (state, detail, error) => {
          if (this.transport !== transport) return;
          this.update({
            connection: { kind: config.kind, state, label: this.labelFor(config.kind), detail, error },
          });
          if (state === 'connected') this.startWatchdog();
          if (state === 'error' || state === 'disconnected') this.stopWatchdog();
        },
        onLog: (level, message) => {
          if (this.transport === transport) this.addLog(level, message);
        },
        onAck: (ack) => {
          if (this.transport === transport) this.handleAck(ack);
        },
        onCommit: (ack) => {
          if (this.transport === transport) this.handleCommit(ack);
        },
        onReplay: (status) => {
          if (this.transport === transport) this.update({ replay: status });
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.addLog('error', message);
      this.update({
        connection: { kind: config.kind, state: 'error', label: this.labelFor(config.kind), detail: '连接失败', error: message },
      });
      this.transport = undefined;
      throw error;
    }
  }

  async disconnect(updateState = true): Promise<void> {
    this.stopWatchdog();
    if (this.parameterTimer) window.clearTimeout(this.parameterTimer);
    this.pendingValues = undefined;
    this.pendingRequestId = undefined;
    const transport = this.transport;
    this.transport = undefined;
    if (transport) await transport.disconnect();
    if (updateState) {
      this.update({
        connection: { ...DISCONNECTED, kind: this.snapshot.connection.kind },
        diagnostics: [],
        rate: 0,
        pendingParameters: false,
        commit: { state: 'idle', detail: '' },
        replay: null,
      });
    }
  }

  setScenario(scenario: Scenario): void {
    if (this.transport instanceof SimulatorTransport) this.transport.setScenario(scenario);
  }

  setPaused(paused: boolean): void {
    this.update({ paused, frame: paused ? this.snapshot.frame : (this.latestFrame ?? null) });
  }

  async writeParameters(values: Record<string, number>): Promise<void> {
    if (!this.transport || this.snapshot.connection.state !== 'connected') throw new Error('设备未连接，参数未发送');
    const safeValues: Record<string, number> = {};
    for (const definition of PARAMETER_DEFINITIONS) {
      const value = values[definition.key];
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${definition.label} 不是有效数值`);
      safeValues[definition.key] = Math.min(definition.max, Math.max(definition.min, value));
    }
    const requestId = `req-${Date.now().toString(36)}`;
    this.pendingValues = safeValues;
    this.pendingRequestId = requestId;
    this.update({ pendingParameters: true });
    await this.transport.send({ type: 'parameter.set', requestId, payload: safeValues });
    if (this.parameterTimer) window.clearTimeout(this.parameterTimer);
    this.parameterTimer = window.setTimeout(() => {
      this.pendingValues = undefined;
      this.pendingRequestId = undefined;
      this.update({ pendingParameters: false });
      this.addLog('warning', '设备尚未回显参数，也未返回 parameter.ack；请检查固件是否支持参数确认');
    }, 1800);
  }

  /** 把设备端显式确认与本次请求关联：只认同一 requestId，避免旧确认误判新写入。 */
  private handleAck(ack: ParameterAck): void {
    if (!this.pendingValues ||
      (this.pendingRequestId !== undefined && ack.requestId !== this.pendingRequestId)) return;
    const mismatched = Object.entries(this.pendingValues).filter(
      ([key, value]) => Math.abs((ack.applied[key] ?? Number.NaN) - value) > 0.0001,
    );
    this.pendingValues = undefined;
    this.pendingRequestId = undefined;
    if (this.parameterTimer) window.clearTimeout(this.parameterTimer);
    this.update({ pendingParameters: false });

    if (ack.rejected.length > 0) {
      this.addLog('warning', `设备拒绝部分参数：${ack.rejected.map((item) => `${item.key}（${item.reason}）`).join('、')}`);
    }
    if (mismatched.length > 0) {
      this.addLog('warning', `设备按自身安全限幅调整了参数：${mismatched.map(([key, value]) => `${key} 请求 ${value}，实际 ${ack.applied[key] ?? '未采用'}`).join('；')}`);
      return;
    }
    this.addLog('info', `设备已确认参数生效（${ack.requestId}）`);
  }

  /** 把设备当前参数写进设备 Flash：重启后仍生效，适合现场标定后固化。 */
  async commitParameters(): Promise<void> {
    if (!this.transport || this.snapshot.connection.state !== 'connected') throw new Error('设备未连接，参数未保存');
    const values: Record<string, number> = {};
    const source = this.snapshot.frame?.parameters ?? {};
    for (const definition of PARAMETER_DEFINITIONS) {
      const value = source[definition.key];
      if (typeof value === 'number' && Number.isFinite(value)) values[definition.key] = value;
    }
    const requestId = `commit-${Date.now().toString(36)}`;
    this.commitRequestId = requestId;
    this.update({ commit: { state: 'pending', detail: '已下发保存命令，等待设备回执' } });
    await this.transport.send({ type: 'parameter.commit', requestId, payload: values });
    if (this.commitTimer) window.clearTimeout(this.commitTimer);
    this.commitTimer = window.setTimeout(() => {
      if (this.commitRequestId !== requestId) return;
      this.update({ commit: { state: 'error', detail: '2 秒内没有收到保存回执，固件可能未实现 parameter.commit' } });
      this.addLog('warning', '参数保存未收到设备回执；请检查固件是否支持 parameter.commit');
    }, 2200);
  }

  /** 设备保存回执：只认本次请求，避免旧回执把新状态标成已保存。 */
  private handleCommit(ack: ParameterCommitAck): void {
    if (this.commitRequestId !== undefined && ack.requestId !== this.commitRequestId) return;
    this.commitRequestId = undefined;
    if (this.commitTimer) window.clearTimeout(this.commitTimer);
    this.update({
      commit: {
        state: 'saved',
        detail: `${ack.address}${ack.detail ? ` · ${ack.detail}` : ''}`,
      },
    });
    this.addLog('info', `设备已把参数写入 Flash（${ack.address}），断电重启后仍生效`);
  }

  clearLogs(): void {
    this.update({ logs: [] });
  }

  getBridgeTransport(): BridgeTransport | undefined {
    return this.transport instanceof BridgeTransport ? this.transport : undefined;
  }

  async startRecording(label: string): Promise<{ recordingId: string; label: string }> {
    const transport = this.getBridgeTransport();
    if (!transport) throw new Error('只有通过硬件桥连接时才能录制；请先在连接窗口选择「硬件桥」');
    return transport.startRecording(label);
  }

  async stopRecording(): Promise<{ recordingId: string; frameCount: number }> {
    const transport = this.getBridgeTransport();
    if (!transport) throw new Error('当前没有可停止的录制');
    return transport.stopRecording();
  }

  async controlReplay(action: 'pause' | 'resume' | 'rate' | 'seek' | 'stop', value?: number): Promise<void> {
    const transport = this.getBridgeTransport();
    if (!transport) throw new Error('当前不是回放会话');
    await transport.controlReplay(action, value);
  }

  async addBookmark(recordingId: string, timestamp: number, label: string): Promise<void> {
    const transport = this.getBridgeTransport();
    if (!transport) throw new Error('书签需要硬件桥写入记录库');
    await transport.addBookmark(recordingId, timestamp, label);
  }

  private receiveFrame(frame: TelemetryFrame): void {
    const now = Date.now();
    this.lastReceivedAt = now;
    this.latestFrame = frame;
    this.history.push(frame);
    if (this.history.length > 3600) this.history.splice(0, this.history.length - 3600);

    let dropped = this.snapshot.dropped;
    if (this.lastSequence !== undefined && frame.sequence > this.lastSequence + 1) {
      dropped += frame.sequence - this.lastSequence - 1;
    }
    this.lastSequence = frame.sequence;
    this.arrivalTimes.push(now);
    this.arrivalTimes = this.arrivalTimes.filter((time) => now - time <= 1000);

    const diagnostics = runDiagnostics(frame, this.history, false, this.pinPlan);
    const previousIds = new Set(this.snapshot.diagnostics.map((item) => item.id));
    for (const diagnostic of diagnostics) {
      if (!previousIds.has(diagnostic.id)) this.addLog(diagnostic.severity === 'info' ? 'info' : diagnostic.severity === 'warning' ? 'warning' : 'error', diagnostic.title);
    }

    if (this.pendingValues) {
      const acknowledged = Object.entries(this.pendingValues).every(([key, value]) => Math.abs((frame.parameters[key] ?? Number.NaN) - value) < 0.0001);
      if (acknowledged) {
        this.pendingValues = undefined;
        if (this.parameterTimer) window.clearTimeout(this.parameterTimer);
        this.update({ pendingParameters: false });
        this.addLog('info', '设备已回显全部参数，确认生效');
      }
    }

    this.update({
      frame: this.snapshot.paused ? this.snapshot.frame : frame,
      diagnostics,
      dropped,
      rate: this.arrivalTimes.length,
    });
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    this.watchdog = window.setInterval(() => {
      if (!this.latestFrame || this.snapshot.connection.state !== 'connected') return;
      const stale = Date.now() - this.lastReceivedAt > 750;
      if (stale) this.update({ diagnostics: runDiagnostics(this.latestFrame, this.history, true, this.pinPlan), rate: 0 });
    }, 250);
  }

  private stopWatchdog(): void {
    if (this.watchdog) window.clearInterval(this.watchdog);
    this.watchdog = undefined;
  }

  private addLog(level: LogEntry['level'], message: string): void {
    const entry: LogEntry = { id: ++this.logId, timestamp: Date.now(), level, message };
    const logs = [...this.snapshot.logs, entry].slice(-120);
    this.update({ logs });
  }

  private update(patch: Partial<EngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.scheduleEmit();
  }

  private scheduleEmit(): void {
    if (this.emitTimer !== undefined) return;
    this.emitTimer = window.setTimeout(() => {
      this.emitTimer = undefined;
      this.snapshot = { ...this.snapshot };
      this.listeners.forEach((listener) => listener());
    }, 32);
  }

  private labelFor(kind: ConnectionConfig['kind']): string {
    return {
      simulation: '数字样机',
      serial: '串口设备',
      bluetooth: 'Bluetooth LE',
      websocket: 'Wi-Fi 设备',
      bridge: '硬件桥',
    }[kind];
  }
}

export const telemetryEngine = new TelemetryEngine();
