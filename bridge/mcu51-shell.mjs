/**
 * mcu51 / AI51 调试 Shell 协议适配器。
 *
 * STC89C52 固件（mcu51/src/shell.c）没有 SWD/JTAG，也不跑 embedlens/1 JSON，
 * 而是 9600 8N1 的文本命令 shell：? / i / p / l / s n v / w ms。
 * 适配器在硬件桥内把 shell 文本双向翻译成 EmbedLens 的统一行协议：
 *   - 上行：i/p 的响应 → embedlens/1 telemetry；写入结果 → parameter.ack
 *   - 下行：parameter.set / parameter.commit / capture.trigger → shell 文本命令
 *
 * 这样前端示波器、参数面板、录制与回放不需要为 8051 单独写一套逻辑。
 */
export const AI51_PROTOCOL = 'mcu51-shell';
export const AI51_BANNER = '=== AI51 debug shell v0.1 ===';
export const MCU51_DEVICE_ID = 'stc89c52-mcu51';

const BANNER_RE = /^===\s*AI51 debug shell v(\d+\.\d+)\s*===$/;
const INFO_RE = /^FOSC=(\d+)\s+BAUD=(\d+)\s+UPTIME=(\d+)\s+ms$/;
const PORTS_RE = /^P0=([0-9A-Fa-f]{2})\s+P1=([0-9A-Fa-f]{2})\s+P2=([0-9A-Fa-f]{2})\s+P3=([0-9A-Fa-f]{2})$/;
const LED_RE = /^LED=([01])$/;
const SET_RE = /^P1=([0-9A-Fa-f]{2})$/;
const WAIT_RE = /^waited\s+(\d+)\s+ms$/;

const MAX_ECHO_HISTORY = 16;
const MAX_PENDING = 64;

/** 解析一行 AI51 shell 输出；无法识别的行原样保留给日志。 */
export function parseAi51Line(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed === '>') return { kind: 'prompt' };
  let match = BANNER_RE.exec(trimmed);
  if (match) return { kind: 'banner', version: match[1] };
  match = INFO_RE.exec(trimmed);
  if (match) return { kind: 'info', fosc: Number(match[1]), baud: Number(match[2]), uptimeMs: Number(match[3]) };
  match = PORTS_RE.exec(trimmed);
  if (match) {
    return {
      kind: 'ports',
      ports: {
        P0: parseInt(match[1], 16),
        P1: parseInt(match[2], 16),
        P2: parseInt(match[3], 16),
        P3: parseInt(match[4], 16),
      },
    };
  }
  match = LED_RE.exec(trimmed);
  if (match) return { kind: 'led', led: Number(match[1]) };
  match = SET_RE.exec(trimmed);
  if (match) return { kind: 'set', p1: parseInt(match[1], 16) };
  match = WAIT_RE.exec(trimmed);
  if (match) return { kind: 'wait', waitedMs: Number(match[1]) };
  if (trimmed.startsWith('?') || trimmed.startsWith('usage:') || trimmed === 'unknown, ? for help') {
    return { kind: 'notice', text: trimmed };
  }
  return { kind: 'other', text: trimmed };
}

/**
 * 把 EmbedLens 的主机命令翻译成 AI51 shell 行。
 *
 * 支持的 payload 键：
 *   LED / P1_0..P1_7：0 或 1，映射到 `s n v`（P1.0 就是板载 LED）
 *   waitMs：0..9999，映射到 `w ms`
 *   poll：任意值，映射到 `p`，主动采一次端口
 */
export function translateAi51Command(command) {
  const lines = [];
  const pending = [];
  if (!command || typeof command !== 'object') return { lines, pending, immediate: [] };

  const pushPin = (key, bit, value) => {
    const n = Number(bit);
    const v = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 7 || (v !== 0 && v !== 1)) {
      pending.push({ expect: 'reject', key, reason: 'AI51 仅支持 P1_0..P1_7 或 LED，取值 0/1' });
      return;
    }
    lines.push(`s ${n} ${v}`);
    pending.push({ expect: 'set', key, bit: n, value: v });
  };

  if (command.type === 'parameter.commit') {
    const requestId = String(command.requestId ?? '');
    return {
      lines: [],
      pending: [],
      immediate: [JSON.stringify({
        protocol: 'embedlens/1',
        type: 'parameter.persisted',
        requestId,
        saved: {},
        address: '0x0000',
        detail: 'AI51 shell 参数即时生效，51 固件无 Flash 参数区',
      })],
    };
  }

  if (command.type !== 'parameter.set' && command.type !== 'capture.trigger') {
    return { lines, pending, immediate: [] };
  }

  const payload = command.payload && typeof command.payload === 'object' ? command.payload : {};
  for (const [key, raw] of Object.entries(payload)) {
    if (key === 'poll') {
      lines.push('p');
      pending.push({ expect: 'ports', key: 'poll' });
      continue;
    }
    if (key === 'waitMs') {
      const ms = Number(raw);
      if (!Number.isInteger(ms) || ms < 0 || ms > 9999) {
        pending.push({ expect: 'reject', key, reason: 'waitMs 必须是 0..9999 的整数' });
        continue;
      }
      lines.push(`w ${ms}`);
      pending.push({ expect: 'wait', key, value: ms });
      continue;
    }
    if (key === 'LED') {
      pushPin(key, 0, raw);
      continue;
    }
    const pin = /^P1_([0-7])$/.exec(key);
    if (pin) {
      pushPin(key, pin[1], raw);
      continue;
    }
    pending.push({ expect: 'reject', key, reason: 'AI51 shell 不支持该参数，仅支持 LED / P1_0..P1_7 / waitMs / poll' });
  }

  if (command.type === 'capture.trigger' && lines.length === 0) {
    lines.push('p');
    pending.push({ expect: 'ports', key: 'poll' });
  }
  return { lines, pending, immediate: [] };
}

/**
 * 有状态的 shell 适配器：跟踪回显、端口快照与待确认命令，输出统一的 embedlens/1 行。
 */
export class Mcu51ShellAdapter {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.sequence = 0;
    this.deviceId = MCU51_DEVICE_ID;
    this.version = '';
    this.lastPorts = null;
    this.lastInfo = null;
    this.echoHistory = [];
    this.pending = [];
    this.currentAck = null;
  }

  /** 记录已发出的命令文本，用于过滤固件逐字符回显。 */
  rememberSent(lines) {
    for (const line of lines) {
      this.echoHistory.push(line.trim());
      if (this.echoHistory.length > MAX_ECHO_HISTORY) this.echoHistory.shift();
    }
  }

  /** 注册一条命令对应的期望响应；返回需要写入串口的 shell 行。 */
  prepareCommand(command) {
    const { lines, pending, immediate } = translateAi51Command(command);
    if (lines.length > 0) this.rememberSent(lines);
    for (const item of pending) {
      if (this.pending.length >= MAX_PENDING) break;
      this.pending.push({ ...item, requestId: String(command.requestId ?? '') });
    }
    return { lines, immediate };
  }

  /** 主动轮询端口状态。 */
  preparePoll() {
    const line = 'p';
    this.rememberSent([line]);
    return line;
  }

  telemetry({ signals = {}, parameters = {}, pins = [] } = {}) {
    this.sequence += 1;
    return JSON.stringify({
      protocol: 'embedlens/1',
      type: 'telemetry',
      deviceId: this.deviceId,
      timestamp: this.now(),
      sequence: this.sequence,
      signals,
      parameters,
      pins,
    });
  }

  ackFrame(requestId, applied, rejected) {
    return JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.ack',
      requestId,
      applied,
      rejected,
    });
  }

  /** 处理一行 shell 输出，返回要送给前端的 embedlens/1 行（可能为空）。 */
  handleLine(line) {
    const trimmed = String(line ?? '').trim();
    if (!trimmed) return [];
    if (trimmed === '>') return [];
    const echoAt = this.echoHistory.indexOf(trimmed);
    if (echoAt !== -1) {
      this.echoHistory.splice(echoAt, 1);
      return [];
    }

    const parsed = parseAi51Line(trimmed);
    const output = [];

    if (parsed.kind === 'banner') {
      this.version = parsed.version;
      return output;
    }
    if (parsed.kind === 'info') {
      this.lastInfo = { fosc: parsed.fosc, baud: parsed.baud, uptimeMs: parsed.uptimeMs };
      output.push(this.telemetry({
        signals: { FOSC: parsed.fosc, BAUD: parsed.baud, UPTIME: parsed.uptimeMs },
      }));
      this.consumePending({ kind: 'info', value: parsed.uptimeMs }, output);
      return output;
    }
    if (parsed.kind === 'ports') {
      this.lastPorts = parsed.ports;
      const pins = [];
      const parameters = {};
      for (let bit = 0; bit < 8; bit += 1) {
        const level = (parsed.ports.P1 >> bit) & 1;
        pins.push({ id: `P1.${bit}`, mode: 'GPIO', level });
        parameters[`P1_${bit}`] = level;
      }
      parameters.LED = pins[0].level;
      output.push(this.telemetry({
        signals: { ...parsed.ports },
        parameters,
        pins,
      }));
      this.consumePending({ kind: 'ports', value: parsed.ports }, output);
      return output;
    }
    this.consumePending(parsed, output);
    return output;
  }

  consumePending(parsed, output) {
    if (this.pending.length === 0) return;
    const item = this.pending[0];

    if (item.expect === 'reject') {
      this.pending.shift();
      this.currentAck ??= { requestId: item.requestId, applied: {}, rejected: [] };
      this.currentAck.rejected.push({ key: item.key, reason: item.reason });
      this.flushAck(output);
      return;
    }
    const matched = (item.expect === 'set' && parsed.kind === 'set')
      || (item.expect === 'wait' && parsed.kind === 'wait')
      || (item.expect === 'ports' && parsed.kind === 'ports')
      || (item.expect === 'led' && parsed.kind === 'led');
    if (!matched) return;

    this.pending.shift();
    this.currentAck ??= { requestId: item.requestId, applied: {}, rejected: [] };
    if (item.expect === 'set') {
      const bit = (parsed.p1 >> item.bit) & 1;
      this.currentAck.applied[item.key] = bit;
      if (item.key === 'LED') this.currentAck.applied.LED = bit;
    } else if (item.expect === 'wait') {
      this.currentAck.applied[item.key] = parsed.waitedMs;
    } else if (item.expect === 'ports' && item.key !== 'poll') {
      this.currentAck.applied[item.key] = parsed.ports.P1;
    }
    this.flushAck(output);
  }

  flushAck(output) {
    if (this.pending.length > 0 && this.pending[0].requestId === this.currentAck?.requestId) return;
    if (!this.currentAck) return;
    output.push(this.ackFrame(this.currentAck.requestId, this.currentAck.applied, this.currentAck.rejected));
    this.currentAck = null;
  }
}
