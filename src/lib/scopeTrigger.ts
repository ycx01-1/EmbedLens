import type { TelemetryFrame } from '../types/telemetry';

export interface TriggerConfig {
  channel: string;
  threshold: number;
  direction: 'rising' | 'falling';
}

/**
 * 在相邻两帧之间找第一次跨过阈值的采样。
 * - 两帧都必须有该通道的有限值，缺数据不算触发；
 * - rising：前值 <= 阈值 < 当前值；falling：前值 >= 阈值 > 当前值；
 * - 只返回第一处，符合“单次触发”语义。
 */
export function findCrossing(frames: readonly TelemetryFrame[], config: TriggerConfig): TelemetryFrame | null {
  for (let index = 1; index < frames.length; index += 1) {
    const previous = frames[index - 1].signals[config.channel];
    const current = frames[index].signals[config.channel];
    if (!Number.isFinite(previous) || !Number.isFinite(current)) continue;
    if (config.direction === 'rising' && previous <= config.threshold && current > config.threshold) return frames[index];
    if (config.direction === 'falling' && previous >= config.threshold && current < config.threshold) return frames[index];
  }
  return null;
}

/** 当前帧是否刚刚触发（与上一帧比较），供实时循环使用。 */
export function crossesBetween(previous: TelemetryFrame | null, current: TelemetryFrame, config: TriggerConfig): boolean {
  if (!previous) return false;
  const before = previous.signals[config.channel];
  const after = current.signals[config.channel];
  if (!Number.isFinite(before) || !Number.isFinite(after)) return false;
  return config.direction === 'rising'
    ? before <= config.threshold && after > config.threshold
    : before >= config.threshold && after < config.threshold;
}
