import type { Diagnostic, TelemetryFrame } from '../types/telemetry';

/**
 * 把当前面板上的只读现场压成几条给模型看的证据。
 * 原则：只放实测值、链路状态和规则诊断，不把推断写进证据；
 * 条数与字数都封顶，避免一次把整段历史塞进上下文。
 */
export type LiveEvidenceKind = 'connection' | 'telemetry' | 'parameter' | 'pins' | 'diagnostic';

export interface LiveEvidence {
  kind: LiveEvidenceKind;
  title: string;
  detail: string;
}

interface BuildEvidenceOptions {
  frame: TelemetryFrame | null;
  diagnostics: Diagnostic[];
  connection?: string;
  scenario?: string;
  max?: number;
  budget?: number;
}

const DEFAULT_MAX_ITEMS = 8;
const DEFAULT_BUDGET = 1600;

export function formatEvidenceValue(value: number): string {
  if (!Number.isFinite(value)) return '无数据';
  return String(Math.round(value * 100) / 100);
}

export function buildLiveEvidence({
  frame,
  diagnostics,
  connection,
  scenario,
  max = DEFAULT_MAX_ITEMS,
  budget = DEFAULT_BUDGET,
}: BuildEvidenceOptions): LiveEvidence[] {
  const items: LiveEvidence[] = [];

  if (connection) {
    items.push({
      kind: 'connection',
      title: '当前链路',
      detail: `${connection}${scenario ? ` · 场景 ${scenario}` : ''}`,
    });
  }

  if (frame) {
    const signals = Object.entries(frame.signals).slice(0, 8).map(([key, value]) => `${key}=${formatEvidenceValue(value)}`);
    items.push({
      kind: 'telemetry',
      title: `遥测序列 #${frame.sequence}`,
      detail: `${frame.deviceId || '未知设备'} · ${signals.join('，') || '没有信号字段'}`,
    });

    const parameters = Object.entries(frame.parameters).slice(0, 6).map(([key, value]) => `${key}=${formatEvidenceValue(value)}`);
    if (parameters.length > 0) {
      items.push({ kind: 'parameter', title: '当前参数', detail: parameters.join('，') });
    }

    const pins = frame.pins.slice(0, 6).map((pin) => `${pin.id}${pin.mode ? `(${pin.mode})` : ''}=${formatEvidenceValue(pin.level)}`);
    if (pins.length > 0) {
      items.push({ kind: 'pins', title: '引脚采样', detail: pins.join('，') });
    }
  }

  for (const diagnostic of diagnostics.slice(0, 4)) {
    items.push({
      kind: 'diagnostic',
      title: `${diagnostic.severity === 'critical' ? '严重' : '提示'} · ${diagnostic.title}`,
      detail: `${diagnostic.summary}${diagnostic.evidence.length > 0 ? ` 依据：${diagnostic.evidence.slice(0, 2).join('；')}` : ''}`,
    });
  }

  const selected: LiveEvidence[] = [];
  let used = 0;
  for (const item of items) {
    if (selected.length >= max) break;
    const title = item.title.slice(0, 80);
    const detail = item.detail.slice(0, 300);
    if (used + title.length + detail.length > budget) continue;
    used += title.length + detail.length;
    selected.push({ kind: item.kind, title, detail });
  }
  return selected;
}
