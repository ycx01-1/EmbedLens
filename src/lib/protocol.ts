import type { ParameterAck, ParameterCommitAck, TelemetryFrame } from '../types/telemetry';

export type ParseResult = { frame: TelemetryFrame } | { error: string };
export type DeviceMessage = { frame: TelemetryFrame } | { ack: ParameterAck } | { commit: ParameterCommitAck } | { error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validNumberMap(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'number' && Number.isFinite(item));
}

export function parseTelemetryLine(line: string): ParseResult {
  let input: unknown;
  try {
    input = JSON.parse(line);
  } catch {
    return { error: '数据行不是有效 JSON' };
  }

  if (!isRecord(input)) return { error: '遥测帧必须是 JSON 对象' };
  if (input.protocol !== 'embedlens/1') return { error: '协议版本不是 embedlens/1' };
  if (input.type !== 'telemetry') return { error: '消息类型不是 telemetry' };
  if (typeof input.deviceId !== 'string' || input.deviceId.length === 0) return { error: '缺少 deviceId' };
  if (typeof input.timestamp !== 'number' || !Number.isInteger(input.timestamp) || input.timestamp < 0) return { error: 'timestamp 无效' };
  if (typeof input.sequence !== 'number' || !Number.isInteger(input.sequence) || input.sequence < 0) return { error: 'sequence 无效' };
  if (!validNumberMap(input.signals)) return { error: 'signals 必须只包含有限数值' };
  if (!validNumberMap(input.parameters)) return { error: 'parameters 必须只包含有限数值' };
  if (!Array.isArray(input.pins)) return { error: 'pins 必须是数组' };

  const validPins = input.pins.every((pin) =>
    isRecord(pin) && typeof pin.id === 'string' && typeof pin.mode === 'string' &&
    typeof pin.level === 'number' && Number.isFinite(pin.level),
  );
  if (!validPins) return { error: 'pins 中存在无效引脚记录' };

  return { frame: input as unknown as TelemetryFrame };
}

export function parseParameterAck(input: Record<string, unknown>): ParameterAck | null {  if (typeof input.requestId !== 'string' || input.requestId.length === 0) return null;
  if (!validNumberMap(input.applied)) return null;
  if (!Array.isArray(input.rejected)) return null;
  const rejected: ParameterAck['rejected'] = [];
  for (const item of input.rejected) {
    if (!isRecord(item) || typeof item.key !== 'string' || typeof item.reason !== 'string') return null;
    rejected.push({ key: item.key, reason: item.reason });
  }
  return { requestId: input.requestId, applied: input.applied, rejected };
}

/** 解析设备保存回执：必须带 requestId、写入地址与保存后的实际数值。 */
export function parseCommitAck(input: Record<string, unknown>): ParameterCommitAck | null {
  if (typeof input.requestId !== 'string' || input.requestId.length === 0) return null;
  if (!validNumberMap(input.saved)) return null;
  if (typeof input.address !== 'string' || input.address.length === 0) return null;
  const detail = typeof input.detail === 'string' ? input.detail : '';
  return { requestId: input.requestId, saved: input.saved, address: input.address, detail };
}

/**
 * 设备上行消息统一入口：既可能是遥测帧，也可能是参数确认。
 * 参数确认必须带 requestId，主机据此判定「哪一次写入被设备接受」。
 */
export function parseDeviceLine(line: string): DeviceMessage {
  let input: unknown;
  try {
    input = JSON.parse(line);
  } catch {
    return { error: '数据行不是有效 JSON' };
  }
  if (isRecord(input) && input.type === 'parameter.persisted') {
    if (input.protocol !== 'embedlens/1') return { error: '保存回执协议版本不是 embedlens/1' };
    const commit = parseCommitAck(input);
    return commit ? { commit } : { error: '保存回执结构不完整' };
  }
  if (isRecord(input) && input.type === 'parameter.ack') {
    if (input.protocol !== 'embedlens/1') return { error: '确认消息协议版本不是 embedlens/1' };
    const ack = parseParameterAck(input);
    return ack ? { ack } : { error: '参数确认消息结构不完整' };
  }
  return parseTelemetryLine(line);
}
