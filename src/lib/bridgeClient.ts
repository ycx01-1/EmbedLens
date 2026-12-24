import type { BridgePort, RecordingBookmark, RecordingSummary } from '../types/telemetry';
import { normalizeBridgeUrl } from './bridgeTransport';

export interface BridgeProbe {
  protocol: string;
  version: string;
  capabilities: string[];
  dbPath: string;
}

export interface FlashToolInfo {
  id: string;
  name: string;
  path: string;
  version: string;
  install: string;
  families: string[];
}

export interface FlashToolList {
  tools: FlashToolInfo[];
  summary: string;
}

export interface FlashResult {
  ok: boolean;
  tool?: string;
  exitCode?: number | null;
  durationMs?: number;
  command?: string;
  error?: string;
}

export interface FlashRequest {
  file: string;
  address?: string;
  tool?: string;
  /** stcgal 烧录 STC89C52 时必填 CH340 串口，例如 COM5。 */
  port?: string;
  onLog?: (line: string) => void;
}

export interface ProjectFileInfo {
  path: string;
  size: number;
}

export interface ProjectTree {
  root: string;
  files: ProjectFileInfo[];
  truncated: boolean;
}

export interface ProjectFileContent {
  path: string;
  content: string;
  size: number;
  modifiedAt: number;
}

export interface ChangeLogEntry {
  id: string;
  at: number;
  path: string;
  reason: string;
  created: boolean;
  added: number;
  removed: number;
  linesBefore: number;
  linesAfter: number;
  bytesBefore: number;
  bytesAfter: number;
  backup: string | null;
}

export interface GitSummary {
  available: boolean;
  detail?: string;
  branch?: string;
  entries: Array<{ status: string; path: string }>;
  stat: string;
  commits: Array<{ hash: string; at: string; subject: string }>;
}

export interface LlmStatus {
  configured: boolean;
  baseUrl: string;
  model: string;
  detail: string;
  tools: string[];
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface KnowledgeEntry {
  id: string;
  at: number;
  thread: 'main' | 'side';
  source: string;
  question: string;
  answer: string;
  tags: string[];
}

/**
 * 短连接式桥查询：打开 → 握手 → 一次请求 → 关闭。
 * 只用于「列串口、列录制、列书签」这类低频操作，实时数据仍走常驻会话。
 */
function queryBridge<T>(url: string, payload: Record<string, unknown>, expectType: string, timeoutMs = 4000): Promise<T> {
  const endpoint = normalizeBridgeUrl(url);
  return new Promise<T>((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const requestId = `q${Date.now().toString(36)}`;
    let settled = false;
    let timer = 0;

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // 忽略关闭异常
      }
      action();
    };

    timer = window.setTimeout(() => finish(() => reject(new Error('硬件桥无响应，请确认桥进程仍在运行'))), timeoutMs);
    socket.onerror = () => finish(() => reject(new Error(`无法连接硬件桥 ${endpoint}`)));
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', requestId }));
    socket.onmessage = (event) => {
      let message: { type?: string; requestId?: string; message?: string };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === 'welcome') {
        socket.send(JSON.stringify({ ...payload, requestId }));
        return;
      }
      if (message.type === 'error') {
        finish(() => reject(new Error(message.message ?? '硬件桥返回错误')));
        return;
      }
      if (message.type === expectType) finish(() => resolve(message as T));
    };
  });
}

export function probeBridge(url: string): Promise<BridgeProbe> {
  const endpoint = normalizeBridgeUrl(url);
  return new Promise<BridgeProbe>((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.close();
      reject(new Error('硬件桥无响应'));
    }, 3500);
    socket.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error(`无法连接硬件桥 ${endpoint}`));
    };
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', requestId: 'probe' }));
    socket.onmessage = (event) => {
      if (settled) return;
      let message: BridgeProbe & { type?: string };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type !== 'welcome') return;
      settled = true;
      window.clearTimeout(timer);
      socket.close();
      resolve({ protocol: message.protocol, version: message.version, capabilities: message.capabilities ?? [], dbPath: message.dbPath });
    };
  });
}

export async function listBridgePorts(url: string): Promise<BridgePort[]> {
  const response = await queryBridge<{ ports: BridgePort[] }>(url, { type: 'ports.list' }, 'ports');
  return response.ports ?? [];
}

export async function listBridgeRecordings(url: string, limit = 30): Promise<RecordingSummary[]> {
  const response = await queryBridge<{ recordings: RecordingSummary[] }>(url, { type: 'recordings.list', limit }, 'recordings');
  return response.recordings ?? [];
}

export async function listBridgeBookmarks(url: string, recordingId: string): Promise<RecordingBookmark[]> {
  const response = await queryBridge<{ bookmarks: RecordingBookmark[] }>(url, { type: 'bookmarks.list', recordingId }, 'bookmarks');
  return response.bookmarks ?? [];
}

/** 探测桥所在机器上的 st-flash / OpenOCD；未安装时由桥返回安装提示，前端只负责展示。 */export async function listBridgeFlashTools(url: string): Promise<FlashToolList> {
  const response = await queryBridge<{ tools?: FlashToolInfo[]; summary?: string }>(url, { type: 'flash.tools' }, 'flash.tools', 15_000);
  return {
    tools: Array.isArray(response.tools)
      ? response.tools.map((tool) => ({
        id: String(tool.id ?? ''),
        name: String(tool.name ?? tool.id ?? '未知工具'),
        path: String(tool.path ?? ''),
        version: String(tool.version ?? ''),
        install: String(tool.install ?? ''),
        families: Array.isArray(tool.families) ? tool.families : [],
      }))
      : [],
    summary: String(response.summary ?? ''),
  };
}

/**
 * 需要边执行边看日志的长任务（烧录、编译）共用一条专用连接：
 * 进程输出逐行以 logType 推送，结束时以 doneType 返回结构化结果。
 */
function streamBridge(
  url: string,
  options: {
    start: Record<string, unknown>;
    logType: string;
    doneType: string;
    timeoutMs: number;
    timeoutMessage: string;
    onLog?: (line: string) => void;
  },
): Promise<Record<string, unknown>> {
  const endpoint = normalizeBridgeUrl(url);
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const requestId = `s${Date.now().toString(36)}`;
    let settled = false;
    let timer = 0;

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // 忽略关闭异常
      }
      action();
    };

    timer = window.setTimeout(() => finish(() => reject(new Error(options.timeoutMessage))), options.timeoutMs);
    socket.onerror = () => finish(() => reject(new Error(`无法连接硬件桥 ${endpoint}`)));
    socket.onclose = () => finish(() => reject(new Error('任务执行过程中硬件桥连接已关闭')));
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', requestId }));
    socket.onmessage = (event) => {
      let message: { type?: string; message?: string; line?: string; [key: string]: unknown };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === 'welcome') {
        socket.send(JSON.stringify({ ...options.start, requestId }));
        return;
      }
      if (message.type === options.logType) {
        options.onLog?.(String(message.line ?? ''));
        return;
      }
      if (message.type === options.doneType) {
        finish(() => resolve(message as Record<string, unknown>));
        return;
      }
      if (message.type === 'error') finish(() => reject(new Error(message.message ?? '硬件桥返回错误')));
    };
  });
}

export function flashFirmware(url: string, request: FlashRequest): Promise<FlashResult> {
  return streamBridge(url, {
    start: { type: 'flash.write', file: request.file, address: request.address, tool: request.tool, port: request.port },
    logType: 'flash.log',
    doneType: 'flash.done',
    timeoutMs: 180_000,
    timeoutMessage: '烧录在 3 分钟内没有结束，请检查 ST-Link 连接后重试',
    onLog: request.onLog,
  }).then((message) => ({
    ok: Boolean(message.ok),
    tool: typeof message.tool === 'string' ? message.tool : undefined,
    exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
    durationMs: typeof message.durationMs === 'number' ? message.durationMs : undefined,
    command: typeof message.command === 'string' ? message.command : undefined,
    error: typeof message.error === 'string' ? message.error : undefined,
  }));
}

export interface BuildIssue {
  file: string;
  line: number;
  column?: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface BuildToolList {
  tools: Array<{ id: string; name: string; version: string; install: string }>;
  summary: string;
  plan: { source: string | null; command: string | null; args: string[]; error: string | null };
}

export interface BuildResult {
  ok: boolean;
  command?: string;
  source?: string;
  exitCode?: number | null;
  durationMs?: number;
  errors: BuildIssue[];
  warnings: BuildIssue[];
  error?: string;
}

export async function listBuildTools(url: string): Promise<BuildToolList> {
  const response = await queryBridge<Partial<BuildToolList>>(url, { type: 'build.tools' }, 'build.tools', 15000);
  return {
    tools: Array.isArray(response.tools) ? response.tools : [],
    summary: String(response.summary ?? ''),
    plan: {
      source: response.plan?.source ?? null,
      command: response.plan?.command ?? null,
      args: Array.isArray(response.plan?.args) ? response.plan!.args : [],
      error: response.plan?.error ?? null,
    },
  };
}

export function runProjectBuild(url: string, onLog?: (line: string) => void): Promise<BuildResult> {  return streamBridge(url, {
    start: { type: 'build.run' },
    logType: 'build.log',
    doneType: 'build.done',
    timeoutMs: 200_000,
    timeoutMessage: '编译在 3 分钟内没有结束，请检查构建脚本',
    onLog,
  }).then((message) => ({
    ok: Boolean(message.ok),
    command: typeof message.command === 'string' ? message.command : undefined,
    source: typeof message.source === 'string' ? message.source : undefined,
    exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
    durationMs: typeof message.durationMs === 'number' ? message.durationMs : undefined,
    errors: Array.isArray(message.errors) ? (message.errors as BuildIssue[]) : [],
    warnings: Array.isArray(message.warnings) ? (message.warnings as BuildIssue[]) : [],
    error: typeof message.error === 'string' ? message.error : undefined,
  }));
}

export interface DebugRttPlan {
  address: string;
  size: string;
  port: number;
  channel: number;
  telnetPort: number;
}

export interface McuTargetInfo {
  id: string;
  label: string;
  family: string;
  flashAddress: string;
  defaultProbe: string;
}

export interface DebugProbeInfo {
  id: string;
  label: string;
  families: string[];
  mode: string;
}

export interface DebugPlan {
  source: string | null;
  target: string | null;
  targetLabel: string | null;
  family: string | null;
  probe: string | null;
  probeLabel: string | null;
  mode: string | null;
  openocdArgs: string[];
  gdbPort: number | null;
  gdbTarget: string | null;
  flashAddress: string | null;
  overridden: boolean;
  rtt: DebugRttPlan | null;
  error: string | null;
}

export interface DebugToolStatus {
  tools: { openocd: { command: string; version: string } | null; gdb: { command: string; version: string } | null };
  summary: string;
  plan: DebugPlan;
  targets: McuTargetInfo[];
  probes: DebugProbeInfo[];
  active: boolean;
}

export interface TargetSelection {
  targets: McuTargetInfo[];
  probes: DebugProbeInfo[];
  plan: DebugPlan;
}

function parsePlan(raw: Partial<DebugPlan> | undefined): DebugPlan {
  return {
    source: raw?.source ?? null,
    target: raw?.target ?? null,
    targetLabel: raw?.targetLabel ?? null,
    family: raw?.family ?? null,
    probe: raw?.probe ?? null,
    probeLabel: raw?.probeLabel ?? null,
    mode: raw?.mode ?? null,
    openocdArgs: Array.isArray(raw?.openocdArgs) ? raw!.openocdArgs : [],
    gdbPort: raw?.gdbPort ?? null,
    gdbTarget: raw?.gdbTarget ?? null,
    flashAddress: raw?.flashAddress ?? null,
    overridden: Boolean(raw?.overridden),
    rtt: raw?.rtt ?? null,
    error: raw?.error ?? null,
  };
}

export interface DebugRegisters {
  registers: Record<string, string>;
  stoppedReason: string;
}

export interface DebugFrame {
  level: number;
  address: string;
  function: string;
  file: string;
  line?: number;
}

export interface DebugBreakpoint {
  id: number;
  type: string;
  enabled: boolean;
  address: string;
  function: string;
  file: string;
  line: number;
  hits: number;
  pending: boolean;
  pendingAt?: string;
}

export interface DebugRttStatus {
  active: boolean;
  address: string;
  size: string;
  port: number;
  channel: number;
  bytes: number;
  lines: number;
}

export interface DebugEvent {
  kind: string;
  reason?: string;
  breakpointId?: number | null;
  frame?: DebugFrame | null;
}

export interface SvdPeripheralInfo {
  name: string;
  baseAddress: string;
  description: string;
  groupName: string;
  registerCount: number;
}

export interface SvdSummary {
  file: string;
  device: { name: string; vendor: string; description: string };
  peripherals: SvdPeripheralInfo[];
  source: string;
  summary: string;
}

export interface PeripheralFieldValue {
  name: string;
  offset: number;
  width: number;
  value: number;
  label: string;
  description: string;
}

export interface PeripheralRegisterValue {
  name: string;
  address: string;
  size: number;
  raw: string;
  hex?: string;
  fields: PeripheralFieldValue[];
  description?: string;
  note?: string;
}

export interface PeripheralReadResult {
  peripheral: { name: string; baseAddress: string; description: string };
  registers: PeripheralRegisterValue[];
}

/** 读取项目的 SVD 外设摘要（不需要调试会话，桥只解析文件）。 */
export async function readSvd(url: string): Promise<SvdSummary> {
  const response = await queryBridge<Partial<SvdSummary>>(url, { type: 'debug.svd' }, 'debug.svd', 10000);
  return {
    file: String(response.file ?? ''),
    device: {
      name: String(response.device?.name ?? ''),
      vendor: String(response.device?.vendor ?? ''),
      description: String(response.device?.description ?? ''),
    },
    peripherals: Array.isArray(response.peripherals) ? response.peripherals : [],
    source: String(response.source ?? ''),
    summary: String(response.summary ?? ''),
  };
}

/** 面板内调试的读写接口：启动/停止会话、读寄存器现场、取调用栈、暂停与继续。 */
export async function readDebugTools(url: string): Promise<DebugToolStatus> {
  const response = await queryBridge<Partial<DebugToolStatus>>(url, { type: 'debug.tools' }, 'debug.tools', 15000);
  return {
    tools: {
      openocd: response.tools?.openocd ?? null,
      gdb: response.tools?.gdb ?? null,
    },
    summary: String(response.summary ?? ''),
    plan: parsePlan(response.plan),
    targets: Array.isArray(response.targets) ? response.targets : [],
    probes: Array.isArray(response.probes) ? response.probes : [],
    active: Boolean(response.active),
  };
}

/** 只读当前主控/探针解析结果（不探测 OpenOCD/GDB，打开面板就能显示）。 */
export async function readMcuTargets(url: string): Promise<TargetSelection> {
  const response = await queryBridge<Partial<TargetSelection>>(url, { type: 'debug.targets' }, 'debug.targets', 6000);
  return {
    targets: Array.isArray(response.targets) ? response.targets : [],
    probes: Array.isArray(response.probes) ? response.probes : [],
    plan: parsePlan(response.plan),
  };
}

/** 切换主控/探针：桥会写进项目的 embedlens.debug.json，调试与烧录同时生效。 */
export async function setMcuTarget(
  url: string,
  selection: { target: string; probe: string; gdbPort?: number; gdbTarget?: string },
): Promise<TargetSelection> {
  const response = await queryBridge<Partial<TargetSelection>>(url, { type: 'debug.target', ...selection }, 'debug.target', 8000);
  return {
    targets: Array.isArray(response.targets) ? response.targets : [],
    probes: Array.isArray(response.probes) ? response.probes : [],
    plan: parsePlan(response.plan),
  };
}

export async function startDebugSession(url: string): Promise<{ detail: string }> {
  const response = await queryBridge<{ detail?: string }>(url, { type: 'debug.start' }, 'debug.started', 30000);
  return { detail: String(response.detail ?? '调试会话已启动') };
}

/**
 * 调试会话是有状态的：OpenOCD 与 GDB 都挂在同一条连接上，
 * 因此这里保持一条长连接，逐条请求复用，关闭时桥会连带停掉调试进程。
 */
export class DebugClient {
  private socket?: WebSocket;
  private pending = new Map<string, { resolve: (message: Record<string, unknown>) => void; reject: (error: Error) => void; timer: number }>();
  private counter = 0;
  private closedByUs = false;

  constructor(
    private readonly url: string,
    private readonly handlers: {
      onLog: (line: string) => void;
      onClose?: (reason: string) => void;
      onRtt?: (line: string) => void;
      onEvent?: (event: DebugEvent) => void;
    },
  ) {}

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    const endpoint = normalizeBridgeUrl(this.url);
    const socket = new WebSocket(endpoint);
    this.socket = socket;
    this.closedByUs = false;
    socket.onmessage = (event) => this.handleMessage(String(event.data));
    socket.onclose = () => {
      this.rejectPending(new Error('调试连接已关闭'));
      if (!this.closedByUs) this.handlers.onClose?.('调试连接已关闭，会话已随之停止');
    };
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        socket.close();
        reject(new Error(`连接硬件桥 ${endpoint} 超时`));
      }, 8000);
      socket.onopen = () => {
        window.clearTimeout(timer);
        socket.send(JSON.stringify({ type: 'hello', requestId: 'debug-hello' }));
        resolve();
      };
      socket.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error(`无法连接硬件桥 ${endpoint}，请确认桥进程仍在运行`));
      };
    });
  }

  async start(): Promise<string> {
    const response = await this.request({ type: 'debug.start' }, 'debug.started', 40000);
    return String(response.detail ?? '调试会话已启动');
  }

  async registers(): Promise<DebugRegisters> {
    const response = await this.request({ type: 'debug.registers' }, 'debug.registers', 25000);
    const registers: Record<string, string> = {};
    for (const [key, value] of Object.entries((response.registers as Record<string, unknown>) ?? {})) registers[key] = String(value);
    return { registers, stoppedReason: String(response.stoppedReason ?? '') };
  }

  async stack(): Promise<DebugFrame[]> {
    const response = await this.request({ type: 'debug.backtrace' }, 'debug.stack', 25000);
    return Array.isArray(response.frames) ? (response.frames as DebugFrame[]) : [];
  }

  /** 按 SVD 读一个外设的寄存器并解码位域；需要调试会话已连接。 */
  async readPeripheral(name: string): Promise<PeripheralReadResult> {
    const response = await this.request({ type: 'debug.peripheral', name }, 'debug.peripheral', 30000);
    return {
      peripheral: (response.peripheral as PeripheralReadResult['peripheral'] | undefined) ?? { name, baseAddress: '', description: '' },
      registers: Array.isArray(response.registers) ? (response.registers as PeripheralRegisterValue[]) : [],
    };
  }

  async breakpoints(): Promise<DebugBreakpoint[]> {
    const response = await this.request({ type: 'debug.breakpoints' }, 'debug.breakpoints', 15000);
    return Array.isArray(response.breakpoints) ? (response.breakpoints as DebugBreakpoint[]) : [];
  }

  async addBreakpoint(file: string, line: number): Promise<DebugBreakpoint[]> {
    const response = await this.request({ type: 'debug.breakpoint.add', file, line }, 'debug.breakpoints', 20000);
    return Array.isArray(response.breakpoints) ? (response.breakpoints as DebugBreakpoint[]) : [];
  }

  async removeBreakpoint(id: number): Promise<DebugBreakpoint[]> {
    const response = await this.request({ type: 'debug.breakpoint.remove', id }, 'debug.breakpoints', 15000);
    return Array.isArray(response.breakpoints) ? (response.breakpoints as DebugBreakpoint[]) : [];
  }

  async addWatchpoint(expression: string, kind: 'write' | 'read' | 'access' = 'write'): Promise<DebugBreakpoint[]> {
    const response = await this.request({ type: 'debug.breakpoint.watch', expression, kind }, 'debug.breakpoints', 20000);
    return Array.isArray(response.breakpoints) ? (response.breakpoints as DebugBreakpoint[]) : [];
  }

  async step(action: 'next' | 'step' | 'finish'): Promise<void> {
    await this.request({ type: 'debug.step', action }, 'debug.step', 20000);
  }

  async startRtt(options: { address?: string; size?: string; port?: number; channel?: number } = {}): Promise<DebugRttStatus> {
    const response = await this.request({ type: 'debug.rtt.start', ...options }, 'debug.rtt.started', 45000);
    return (response.rtt as DebugRttStatus | undefined) ?? { active: true, address: '', size: '', port: 0, channel: 0, bytes: 0, lines: 0 };
  }

  async stopRtt(): Promise<DebugRttStatus | null> {
    const response = await this.request({ type: 'debug.rtt.stop' }, 'debug.rtt.stopped', 15000);
    return (response.rtt as DebugRttStatus | undefined) ?? null;
  }

  async control(action: 'resume' | 'halt'): Promise<void> {
    await this.request({ type: action === 'resume' ? 'debug.resume' : 'debug.halt' }, 'debug.control', 15000);
  }

  async stop(): Promise<void> {
    if (!this.connected) return;
    await this.request({ type: 'debug.stop' }, 'debug.stopped', 10000).catch(() => undefined);
  }

  close(): void {
    this.closedByUs = true;
    this.rejectPending(new Error('调试会话已关闭'));
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }

  private request(payload: Record<string, unknown>, expectType: string, timeoutMs: number): Promise<Record<string, unknown>> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('调试连接未建立'));
    const requestId = `d${++this.counter}`;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`桥未在 ${timeoutMs / 1000}s 内响应「${expectType}」`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify({ ...payload, requestId }));
    });
  }

  private handleMessage(raw: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const type = String(message.type ?? '');
    if (type === 'debug.log') {
      this.handlers.onLog(String(message.line ?? ''));
      return;
    }
    if (type === 'debug.rtt') {
      this.handlers.onRtt?.(String(message.line ?? ''));
      return;
    }
    if (type === 'debug.event') {
      this.handlers.onEvent?.((message.event ?? { kind: 'unknown' }) as DebugEvent);
      return;
    }
    const requestId = typeof message.requestId === 'string' ? message.requestId : undefined;
    if (!requestId) return;
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    window.clearTimeout(entry.timer);
    if (type === 'error') entry.reject(new Error(String(message.message ?? '调试请求失败')));
    else entry.resolve(message);
  }

  private rejectPending(error: Error): void {
    for (const [requestId, entry] of this.pending) {
      window.clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(requestId);
    }
  }
}

export async function listProjectTree(url: string): Promise<ProjectTree> {
  const response = await queryBridge<Partial<ProjectTree>>(url, { type: 'project.tree' }, 'project.tree', 8000);
  return {
    root: String(response.root ?? ''),
    files: Array.isArray(response.files) ? response.files : [],
    truncated: Boolean(response.truncated),
  };
}

export async function readProjectFile(url: string, file: string): Promise<ProjectFileContent> {
  const response = await queryBridge<Partial<ProjectFileContent>>(url, { type: 'file.read', path: file }, 'file.content', 8000);
  return {
    path: String(response.path ?? file),
    content: String(response.content ?? ''),
    size: Number(response.size ?? 0),
    modifiedAt: Number(response.modifiedAt ?? 0),
  };
}

export async function writeProjectFile(
  url: string,
  file: string,
  content: string,
  reason: string,
): Promise<{ path: string; backup: string | null; entry: ChangeLogEntry }> {
  const response = await queryBridge<{ path?: string; backup?: string | null; entry?: ChangeLogEntry }>(
    url,
    { type: 'file.write', path: file, content, reason },
    'file.written',
    12000,
  );
  return {
    path: String(response.path ?? file),
    backup: response.backup ?? null,
    entry: response.entry as ChangeLogEntry,
  };
}

export async function listProjectChangeLog(url: string): Promise<{ root: string; entries: ChangeLogEntry[] }> {
  const response = await queryBridge<{ root?: string; entries?: ChangeLogEntry[] }>(url, { type: 'changelog.list' }, 'changelog', 8000);
  return { root: String(response.root ?? ''), entries: Array.isArray(response.entries) ? response.entries : [] };
}

export async function readGitSummary(url: string): Promise<GitSummary> {
  const response = await queryBridge<Partial<GitSummary>>(url, { type: 'git.summary' }, 'git.summary', 15000);
  return {
    available: Boolean(response.available),
    detail: response.detail,
    branch: response.branch,
    entries: Array.isArray(response.entries) ? response.entries : [],
    stat: String(response.stat ?? ''),
    commits: Array.isArray(response.commits) ? response.commits : [],
  };
}

/** 双对话：模型凭据在桥进程里，前端只问「配没配」和「答了什么」。 */
export async function readLlmStatus(url: string): Promise<LlmStatus> {
  const response = await queryBridge<Partial<LlmStatus>>(url, { type: 'llm.status' }, 'llm.status', 6000);
  return {
    configured: Boolean(response.configured),
    baseUrl: String(response.baseUrl ?? ''),
    model: String(response.model ?? ''),
    detail: String(response.detail ?? ''),
    tools: Array.isArray(response.tools) ? response.tools.map(String) : [],
  };
}

export async function sendChat(
  url: string,
  messages: ChatMessage[],
  thread: 'main' | 'side',
  evidence: Array<{ kind: string; title: string; detail: string }> = [],
): Promise<{ reply: string; model: string; knowledgeUsed: number; evidenceUsed: number; toolUsed: number; tools: string[] }> {
  const response = await queryBridge<{ reply?: string; model?: string; knowledgeUsed?: number; evidenceUsed?: number; toolUsed?: number; tools?: string[] }>(
    url,
    { type: 'chat.complete', messages, thread, evidence },
    'chat.reply',
    95_000,
  );
  return {
    reply: String(response.reply ?? ''),
    model: String(response.model ?? ''),
    knowledgeUsed: Number.isFinite(response.knowledgeUsed) ? Number(response.knowledgeUsed) : 0,
    evidenceUsed: Number.isFinite(response.evidenceUsed) ? Number(response.evidenceUsed) : 0,
    toolUsed: Number.isFinite(response.toolUsed) ? Number(response.toolUsed) : 0,
    tools: Array.isArray(response.tools) ? response.tools.map(String) : [],
  };
}

export async function listKnowledge(url: string): Promise<KnowledgeEntry[]> {
  const response = await queryBridge<{ entries?: KnowledgeEntry[] }>(url, { type: 'knowledge.list' }, 'knowledge', 8000);
  return Array.isArray(response.entries) ? response.entries : [];
}

export async function addKnowledge(
  url: string,
  payload: { question: string; answer: string; thread: 'main' | 'side'; tags?: string[]; source?: string },
): Promise<KnowledgeEntry> {
  const response = await queryBridge<{ entry?: KnowledgeEntry }>(url, { type: 'knowledge.add', ...payload }, 'knowledge.added', 10000);
  if (!response.entry) throw new Error('知识条目写入失败');
  return response.entry;
}

export async function removeKnowledge(url: string, id: string): Promise<void> {
  await queryBridge<{ removed?: number }>(url, { type: 'knowledge.remove', id }, 'knowledge.removed', 10000);
}
