import { describe, expect, it } from 'vitest';
import { buildScopeCsv, scopeFileStamp } from '../src/lib/scopeCsv';
import type { ScopeChannel, TelemetryFrame } from '../src/types/telemetry';

const channels: ScopeChannel[] = [
  { key: 'line.error', label: '线路偏差', unit: '', color: '#65d6c2', precision: 3 },
  { key: 'motor.leftPwm', label: '左侧 PWM', unit: '%', color: '#d88b7e', precision: 1 },
];

function frameAt(offset: number, signals: Record<string, number>): TelemetryFrame {
  return {
    protocol: 'embedlens/1',
    type: 'telemetry',
    deviceId: 'test-car',
    timestamp: 1_000_000 + offset,
    sequence: Math.round(offset / 50) + 1,
    signals,
    parameters: {},
    pins: [],
  };
}

const frames = [
  frameAt(0, { 'line.error': 0.1234, 'motor.leftPwm': 55 }),
  frameAt(50, { 'line.error': -0.05, 'motor.leftPwm': 61.25 }),
  frameAt(100, { 'line.error': 0.2 }),
];

describe('示波器 CSV 导出', () => {
  it('第一列是相对时间，其余列带标签并按精度格式化', () => {
    const lines = buildScopeCsv(frames, channels).trim().split('\n');
    expect(lines[0]).toBe('time_s,line.error (线路偏差),motor.leftPwm (左侧 PWM)');
    expect(lines[1]).toBe('0.000,0.123,55.0');
    expect(lines[2]).toBe('0.050,-0.050,61.3');
  });

  it('缺失的通道留空而不是填 0', () => {
    const lines = buildScopeCsv(frames, channels).trim().split('\n');
    expect(lines[3]).toBe('0.100,0.200,');
  });

  it('按时间窗口裁剪，相对时间以窗口起点为 0', () => {
    const lines = buildScopeCsv(frames, channels, { start: 1_000_040, end: 1_000_060 }).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('0.010,-0.050,61.3');
  });

  it('超过上限时保留最新的采样', () => {
    const lines = buildScopeCsv(frames, channels, { limit: 2 }).trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('0.050');
    expect(lines[2]).toContain('0.100');
  });

  it('文件名时间戳按本地时间格式化', () => {
    expect(scopeFileStamp(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('2026-01-02-03-04-05');
  });
});
