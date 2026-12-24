export type ConnectionKind = 'simulation' | 'serial' | 'bluetooth' | 'websocket' | 'bridge';
export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';
export type Severity = 'info' | 'warning' | 'critical';
export type Scenario = 'normal' | 'ir-disconnected' | 'ir-railed' | 'motor-stalled' | 'encoder-reversed' | 'low-battery' | 'pin-mismatch' | 'packet-loss';

export type BridgeTarget =
  | { kind: 'serial'; path: string; baudRate: number; protocol?: 'embedlens/1' | 'mcu51-shell' }
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'udp'; host: string; port: number; localPort?: number };

export interface BridgePort {
  path: string;
  label: string;
  kind: 'usb' | 'bluetooth';
  manufacturer?: string;
  hint?: string;
}

export interface RecordingSummary {
  id: string;
  label: string;
  target: BridgeTarget | null;
  deviceId: string | null;
  startedAt: number;
  endedAt: number | null;
  frameCount: number;
  byteCount: number;
}

export interface RecordingBookmark {
  id: number;
  recordingId: string;
  ts: number;
  label: string;
  createdAt: number;
}

export interface ReplayStatus {
  state: 'playing' | 'paused' | 'finished' | 'stopped';
  position: number;
  index: number;
  total: number;
  rate: number;
  recordingId: string;
  label: string;
}

export interface PinSample {
  id: string;
  mode: string;
  level: number;
}

export interface TelemetryFrame {
  protocol: 'embedlens/1';
  type: 'telemetry';
  deviceId: string;
  timestamp: number;
  sequence: number;
  signals: Record<string, number>;
  parameters: Record<string, number>;
  pins: PinSample[];
}

export type ConnectionConfig =
  | { kind: 'simulation'; scenario: Scenario }
  | { kind: 'serial'; baudRate: number }
  | { kind: 'bluetooth' }
  | { kind: 'websocket'; url: string }
  | { kind: 'bridge'; url: string; mode: 'live'; target: BridgeTarget }
  | { kind: 'bridge'; url: string; mode: 'replay'; replayId: string; rate: number; label?: string };

export interface ConnectionInfo {
  kind: ConnectionKind;
  state: ConnectionState;
  label: string;
  detail: string;
  error?: string;
}

export interface Diagnostic {
  id: string;
  ruleId: string;
  moduleId: string;
  pinId?: string;
  severity: Severity;
  title: string;
  summary: string;
  evidence: string[];
  confidence: number;
  nextSteps: string[];
  timestamp: number;
}

export interface LogEntry {
  id: number;
  timestamp: number;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface HostCommand {
  type: 'parameter.set' | 'parameter.commit' | 'capture.trigger';
  requestId: string;
  payload: Record<string, number | string>;
}

/** 设备端对 parameter.set 的显式确认；applied 为设备实际采用的数值（可能被设备端限幅）。 */
export interface ParameterAck {
  requestId: string;
  applied: Record<string, number>;
  rejected: Array<{ key: string; reason: string }>;
}

/** 设备把当前参数写进自己的 Flash 后的回执；保存成功重启后仍生效。 */
export interface ParameterCommitAck {
  requestId: string;
  saved: Record<string, number>;
  address: string;
  detail: string;
}

export interface TransportHandlers {
  onFrame: (frame: TelemetryFrame) => void;
  onState: (state: ConnectionState, detail: string, error?: string) => void;
  onLog: (level: LogEntry['level'], message: string) => void;
  onAck?: (ack: ParameterAck) => void;
  onCommit?: (ack: ParameterCommitAck) => void;
  onReplay?: (status: ReplayStatus) => void;
}

export interface TelemetryTransport {
  connect: (handlers: TransportHandlers) => Promise<void>;
  disconnect: () => Promise<void>;
  send: (command: HostCommand) => Promise<void>;
}

export interface EngineSnapshot {
  frame: TelemetryFrame | null;
  connection: ConnectionInfo;
  diagnostics: Diagnostic[];
  logs: LogEntry[];
  rate: number;
  dropped: number;
  paused: boolean;
  pendingParameters: boolean;
  /** 参数保存到设备 Flash 的状态 */
  commit: ParameterCommitState;
  replay: ReplayStatus | null;
}

export interface ParameterCommitState {
  state: 'idle' | 'pending' | 'saved' | 'error';
  detail: string;
}

export interface ParameterDefinition {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  description: string;
}

export interface ScopeChannel {
  key: string;
  label: string;
  unit: string;
  color: string;
  precision: number;
}
