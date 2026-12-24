import { describe, expect, it } from 'vitest';
import { parseDeviceLine, parseTelemetryLine } from '../src/lib/protocol';

const validFrame = {
  protocol: 'embedlens/1',
  type: 'telemetry',
  deviceId: 'stm32-test',
  timestamp: 123456,
  sequence: 7,
  signals: { 'line.error': 0.12 },
  parameters: { kp: 1.8 },
  pins: [{ id: 'PA0', mode: 'ADC1_IN0', level: 2345 }],
};

describe('embedlens/1 协议解析', () => {
  it('接受结构完整的遥测帧', () => {
    const result = parseTelemetryLine(JSON.stringify(validFrame));
    expect(result).toEqual({ frame: validFrame });
  });

  it('拒绝错误协议版本', () => {
    const result = parseTelemetryLine(JSON.stringify({ ...validFrame, protocol: 'other/1' }));
    expect(result).toEqual({ error: '协议版本不是 embedlens/1' });
  });

  it('拒绝非有限信号值', () => {
    const result = parseTelemetryLine(JSON.stringify({ ...validFrame, signals: { voltage: '11.8' } }));
    expect(result).toEqual({ error: 'signals 必须只包含有限数值' });
  });

  it('拒绝不完整引脚记录', () => {
    const result = parseTelemetryLine(JSON.stringify({ ...validFrame, pins: [{ id: 'PA0' }] }));
    expect(result).toEqual({ error: 'pins 中存在无效引脚记录' });
  });

  it('对普通日志返回可理解的错误', () => {
    expect(parseTelemetryLine('not json')).toEqual({ error: '数据行不是有效 JSON' });
  });
});

describe('设备参数确认', () => {
  it('解析 parameter.ack 并保留设备限幅后的数值', () => {
    const result = parseDeviceLine(JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.ack',
      requestId: 'req-abc',
      applied: { kp: 1.8, targetSpeed: 1.2 },
      rejected: [{ key: 'targetSpeed', reason: 'clamped' }],
    }));
    expect(result).toEqual({
      ack: { requestId: 'req-abc', applied: { kp: 1.8, targetSpeed: 1.2 }, rejected: [{ key: 'targetSpeed', reason: 'clamped' }] },
    });
  });

  it('拒绝缺少 requestId 的确认消息', () => {
    const result = parseDeviceLine(JSON.stringify({ protocol: 'embedlens/1', type: 'parameter.ack', applied: {}, rejected: [] }));
    expect(result).toEqual({ error: '参数确认消息结构不完整' });
  });

  it('仍然把遥测帧分派给遥测解析', () => {
    const result = parseDeviceLine(JSON.stringify(validFrame));
    expect(result).toEqual({ frame: validFrame });
  });
});

describe('参数保存回执', () => {
  it('解析 parameter.persisted，带写入地址与保存值', () => {
    const result = parseDeviceLine(JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.persisted',
      requestId: 'commit-1',
      saved: { kp: 2.1, targetSpeed: 0.6 },
      address: '0x0800FC00',
      detail: '已写入最后一页 Flash',
    }));
    expect(result).toEqual({
      commit: {
        requestId: 'commit-1',
        saved: { kp: 2.1, targetSpeed: 0.6 },
        address: '0x0800FC00',
        detail: '已写入最后一页 Flash',
      },
    });
  });

  it('拒绝缺少地址或保存值的回执，避免界面误报已保存', () => {
    expect(parseDeviceLine(JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.persisted',
      requestId: 'commit-2',
      saved: { kp: 2.1 },
    }))).toEqual({ error: '保存回执结构不完整' });
    expect(parseDeviceLine(JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.persisted',
      requestId: 'commit-3',
      saved: { kp: 'high' },
      address: '0x0800FC00',
    }))).toEqual({ error: '保存回执结构不完整' });
  });

  it('缺少 requestId 时同样不通过', () => {
    const result = parseDeviceLine(JSON.stringify({
      protocol: 'embedlens/1',
      type: 'parameter.persisted',
      saved: { kp: 2.1 },
      address: '0x0800FC00',
    }));
    expect(result).toEqual({ error: '保存回执结构不完整' });
  });
});
