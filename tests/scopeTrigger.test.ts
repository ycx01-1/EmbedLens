import { describe, expect, it } from 'vitest';
import { crossesBetween, findCrossing } from '../src/lib/scopeTrigger';
import type { TelemetryFrame } from '../src/types/telemetry';

function frameAt(sequence: number, signals: Record<string, number>): TelemetryFrame {
  return {
    protocol: 'embedlens/1',
    type: 'telemetry',
    deviceId: 'test-car',
    timestamp: 1_000_000 + sequence * 50,
    sequence,
    signals,
    parameters: {},
    pins: [],
  };
}

const rising = { channel: 'motor.leftSpeed', threshold: 0.5, direction: 'rising' as const };
const falling = { channel: 'motor.leftSpeed', threshold: 0.5, direction: 'falling' as const };

describe('示波器单次触发', () => {
  const frames = [
    frameAt(1, { 'motor.leftSpeed': 0.2 }),
    frameAt(2, { 'motor.leftSpeed': 0.42 }),
    frameAt(3, { 'motor.leftSpeed': 0.58 }),
    frameAt(4, { 'motor.leftSpeed': 0.61 }),
  ];

  it('上升沿只命中第一次跨过阈值的帧', () => {
    expect(findCrossing(frames, rising)?.sequence).toBe(3);
  });

  it('下降沿命中第一次跌破阈值的帧', () => {
    const down = [frameAt(5, { 'motor.leftSpeed': 0.9 }), frameAt(6, { 'motor.leftSpeed': 0.4 })];
    expect(findCrossing(down, falling)?.sequence).toBe(6);
  });

  it('缺数据的两帧不触发', () => {
    const sparse = [frameAt(1, {}), frameAt(2, { 'motor.leftSpeed': 0.9 })];
    expect(findCrossing(sparse, rising)).toBeNull();
  });

  it('没有跨越阈值时返回 null', () => {
    const flat = [frameAt(1, { 'motor.leftSpeed': 0.2 }), frameAt(2, { 'motor.leftSpeed': 0.3 })];
    expect(findCrossing(flat, rising)).toBeNull();
  });

  it('实时循环只比较相邻两帧', () => {
    expect(crossesBetween(frames[1], frames[2], rising)).toBe(true);
    expect(crossesBetween(frames[2], frames[3], rising)).toBe(false);
    expect(crossesBetween(null, frames[2], rising)).toBe(false);
  });
});
