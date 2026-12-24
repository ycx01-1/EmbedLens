import type { ScopeChannel, TelemetryFrame } from '../types/telemetry';

export interface ScopeCsvOptions {
  /** 窗口起点（毫秒时间戳）；缺省取该批数据的第一帧。 */
  start?: number;
  /** 窗口终点（毫秒时间戳）；缺省取该批数据的最后一帧。 */
  end?: number;
  /** 最多导出的行数，避免长时间录制生成过大的文件。 */
  limit?: number;
}

const MAX_ROWS = 20_000;

function cell(value: number | undefined, precision: number): string {
  return Number.isFinite(value) ? (value as number).toFixed(precision) : '';
}

/**
 * 把示波器窗口内的采样导出为 CSV：第一列是相对窗口起点的时间（秒），其余列是各通道的原始值。
 * 表头用 `key (标签)`，Excel 打开后仍能看出每列含义；缺失通道留空而不是填 0，避免看起来像真实读数。
 */
export function buildScopeCsv(
  frames: readonly TelemetryFrame[],
  channels: readonly ScopeChannel[],
  options: ScopeCsvOptions = {},
): string {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const start = options.start ?? sorted[0]?.timestamp ?? 0;
  const end = options.end ?? sorted.at(-1)?.timestamp ?? start;
  const limit = Math.max(1, options.limit ?? MAX_ROWS);
  const window = sorted.filter((frame) => frame.timestamp >= start && frame.timestamp <= end).slice(-limit);

  const header = ['time_s', ...channels.map((channel) => `${channel.key} (${channel.label})`)];
  const lines = [header.join(',')];
  for (const frame of window) {
    const seconds = ((frame.timestamp - start) / 1000).toFixed(3);
    lines.push([seconds, ...channels.map((channel) => cell(frame.signals[channel.key], channel.precision))].join(','));
  }
  return lines.join('\n');
}

/** 用于文件名的时间戳后缀：2026-01-02-03-04-05。 */
export function scopeFileStamp(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}
