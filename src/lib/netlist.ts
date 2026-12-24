import { PACK_BY_ID, type AssemblyConnection, type ConnectionKind } from '../data/boardPacks';

const KINDS: ConnectionKind[] = ['analog', 'digital', 'pwm', 'uart', 'power', 'ground'];
const DEFAULT_COLOR = '#65d6c2';

/** 对外交换的接线表格式：一条网络、两端板卡引脚，可选外设模式与遥测信号。 */
export interface NetlistEntry {
  net: string;
  from: { packId: string; pin: string };
  to: { packId: string; pin: string };
  kind?: ConnectionKind;
  mode?: string;
  signal?: string;
  color?: string;
  note?: string;
  voltage?: number;
}

export interface NetlistParseResult {
  connections: AssemblyConnection[];
  issues: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readEnd(value: unknown): { packId: string; pin: string } | null {
  if (!isRecord(value)) return null;
  const packId = typeof value.packId === 'string' ? value.packId.trim() : '';
  const pin = typeof value.pin === 'string' ? value.pin.trim() : '';
  if (!packId || !pin) return null;
  return { packId, pin };
}

/**
 * 解析用户粘贴/导入的接线表。只做结构性校验：板卡是否存在、引脚是否存在、kind 是否合法。
 * 装配层面的问题（未安装板卡、引脚冲突、供电超压）留给 assembly.ts 的规则统一报告。
 */
export function parseNetlist(text: string): NetlistParseResult {
  const issues: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      connections: [],
      issues: [`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`],
    };
  }
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.connections)
      ? raw.connections
      : null;
  if (!list) {
    return { connections: [], issues: ['需要 JSON 数组，或 { "connections": [...] } 结构'] };
  }

  const connections: AssemblyConnection[] = [];
  list.forEach((item, index) => {
    const label = `第 ${index + 1} 条`;
    if (!isRecord(item)) {
      issues.push(`${label} 不是对象`);
      return;
    }
    const net = typeof item.net === 'string' ? item.net.trim() : '';
    if (!net) {
      issues.push(`${label} 缺少 net`);
      return;
    }
    const from = readEnd(item.from);
    const to = readEnd(item.to);
    if (!from || !to) {
      issues.push(`${label}（${net}）两端都需要 packId 与 pin`);
      return;
    }
    const fromPack = PACK_BY_ID.get(from.packId);
    const toPack = PACK_BY_ID.get(to.packId);
    if (!fromPack) {
      issues.push(`${label}（${net}）模型库没有板卡 ${from.packId}`);
      return;
    }
    if (!toPack) {
      issues.push(`${label}（${net}）模型库没有板卡 ${to.packId}`);
      return;
    }
    if (!fromPack.pins.some((pin) => pin.id === from.pin)) {
      issues.push(`${label}（${net}）${fromPack.name} 没有引脚 ${from.pin}`);
      return;
    }
    if (!toPack.pins.some((pin) => pin.id === to.pin)) {
      issues.push(`${label}（${net}）${toPack.name} 没有引脚 ${to.pin}`);
      return;
    }
    const kind = item.kind === undefined ? 'digital' : item.kind;
    if (typeof kind !== 'string' || !KINDS.includes(kind as ConnectionKind)) {
      issues.push(`${label}（${net}）kind 只能是 ${KINDS.join(' / ')}`);
      return;
    }
    connections.push({
      id: `net-${index + 1}`,
      net,
      kind: kind as ConnectionKind,
      from,
      to,
      mode: typeof item.mode === 'string' && item.mode.trim() ? item.mode.trim() : undefined,
      signal: typeof item.signal === 'string' && item.signal.trim() ? item.signal.trim() : undefined,
      color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : DEFAULT_COLOR,
      note: typeof item.note === 'string' ? item.note : undefined,
      voltage: typeof item.voltage === 'number' && Number.isFinite(item.voltage) ? item.voltage : undefined,
    });
  });

  if (connections.length === 0 && issues.length === 0) {
    issues.push('接线表为空，至少需要一条连接');
  }
  return { connections, issues };
}

/** 导出为可再次导入的格式，便于版本管理与同学之间互传接线表。 */
export function formatNetlist(connections: AssemblyConnection[]): string {
  const entries: NetlistEntry[] = connections.map((connection) => ({
    net: connection.net,
    from: connection.from,
    to: connection.to,
    kind: connection.kind,
    ...(connection.mode ? { mode: connection.mode } : {}),
    ...(connection.signal ? { signal: connection.signal } : {}),
    color: connection.color,
    ...(connection.note ? { note: connection.note } : {}),
    ...(connection.voltage !== undefined ? { voltage: connection.voltage } : {}),
  }));
  return JSON.stringify(entries, null, 2);
}
