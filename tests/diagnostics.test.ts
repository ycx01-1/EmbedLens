import { describe, expect, it } from 'vitest';
import { PIN_DEFINITIONS } from '../src/data/hardware';
import { runDiagnostics } from '../src/lib/diagnostics';
import type { TelemetryFrame } from '../src/types/telemetry';

function makeFrame(sequence = 1): TelemetryFrame {
  return {
    protocol: 'embedlens/1',
    type: 'telemetry',
    deviceId: 'test-car',
    timestamp: 1_000_000 + sequence * 50,
    sequence,
    signals: {
      'sensor.ir1': 2200,
      'sensor.ir2': 2300,
      'sensor.ir3': 2400,
      'sensor.ir4': 2500,
      'sensor.ir5': 2600,
      'line.error': 0.1,
      'motor.leftPwm': 55,
      'motor.rightPwm': 56,
      'motor.leftSpeed': 0.62,
      'motor.rightSpeed': 0.63,
      'power.voltage': 11.8,
      'mcu.temperature': 44,
      'mcu.loopTime': 800,
      'link.rssi': -55,
      'link.latency': 20,
    },
    parameters: { kp: 1.8, ki: 0.08, kd: 0.32, targetSpeed: 0.65 },
    pins: PIN_DEFINITIONS.map((pin) => ({ id: pin.id, mode: pin.expectedMode, level: 0 })),
  };
}

describe('证据规则引擎', () => {
  it('正常数据不产生误报', () => {
    const frame = makeFrame();
    expect(runDiagnostics(frame, [frame])).toEqual([]);
  });

  it('把无效红外采样映射到具体模块和引脚', () => {
    const frame = makeFrame();
    frame.signals['sensor.ir3'] = -1;
    const result = runDiagnostics(frame, [frame]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'ir-3-invalid', moduleId: 'ir-array', pinId: 'PA2', severity: 'critical' });
    expect(result[0].summary).toContain('不能唯一确定物理原因');
  });

  it('确认引脚模式冲突但不冒充物理错连', () => {
    const frame = makeFrame();
    frame.pins[1].mode = 'GPIO_OUT_PP';
    const result = runDiagnostics(frame, [frame]);
    expect(result[0]).toMatchObject({ id: 'pin-PA1-mode', pinId: 'PA1', confidence: 0.99 });
    expect(result[0].summary).toContain('不等同于已确认物理错连');
  });

  it('只有持续有驱动无转速才报告堵转', () => {
    const history = Array.from({ length: 12 }, (_, index) => {
      const frame = makeFrame(index + 1);
      frame.signals['motor.leftPwm'] = 72;
      frame.signals['motor.leftSpeed'] = 0.002;
      return frame;
    });
    expect(runDiagnostics(history[3], history.slice(0, 4)).some((item) => item.id === 'motor-left-stall')).toBe(false);
    expect(runDiagnostics(history[11], history).some((item) => item.id === 'motor-left-stall')).toBe(true);
  });

  it('右电机堵转同样能定位到右侧模块', () => {
    const history = Array.from({ length: 12 }, (_, index) => {
      const frame = makeFrame(index + 1);
      frame.signals['motor.rightPwm'] = 70;
      frame.signals['motor.rightSpeed'] = 0.003;
      return frame;
    });
    const issue = runDiagnostics(history[11], history).find((item) => item.id === 'motor-right-stall');
    expect(issue).toMatchObject({ moduleId: 'motor-right', severity: 'critical' });
    expect(issue?.evidence.join(' ')).toContain('PB8');
  });

  it('速度符号与驱动相反时判为编码器接反，而不是堵转', () => {
    const history = Array.from({ length: 12 }, (_, index) => {
      const frame = makeFrame(index + 1);
      frame.signals['motor.leftPwm'] = 70;
      frame.signals['motor.leftSpeed'] = -0.5;
      return frame;
    });
    const result = runDiagnostics(history[11], history);
    const reversed = result.find((item) => item.id === 'motor-left-reversed');
    expect(reversed).toMatchObject({ ruleId: 'encoder.polarity-reversed', severity: 'warning' });
    expect(result.some((item) => item.id === 'motor-left-stall')).toBe(false);
  });

  it('五路红外同时贴轨时提示共性供电问题，而不是五条单路故障', () => {
    const history = Array.from({ length: 12 }, (_, index) => {
      const frame = makeFrame(index + 1);
      for (let channel = 1; channel <= 5; channel += 1) frame.signals[`sensor.ir${channel}`] = 0;
      return frame;
    });
    const result = runDiagnostics(history[11], history);
    const railed = result.find((item) => item.id === 'ir-array-railed');
    expect(railed).toMatchObject({ ruleId: 'sensor.array-railed', severity: 'warning' });
    expect(railed?.summary).toContain('无法区分');
    expect(result.filter((item) => item.ruleId === 'sensor.invalid-sample')).toHaveLength(0);

    const high = Array.from({ length: 12 }, (_, index) => {
      const frame = makeFrame(index + 1);
      for (let channel = 1; channel <= 5; channel += 1) frame.signals[`sensor.ir${channel}`] = 4095;
      return frame;
    });
    expect(runDiagnostics(high[11], high).some((item) => item.id === 'ir-array-railed')).toBe(true);
  });

  it('区分低电压警告和严重低压', () => {
    const warning = makeFrame();
    warning.signals['power.voltage'] = 10.1;
    const critical = makeFrame(2);
    critical.signals['power.voltage'] = 9.7;
    expect(runDiagnostics(warning, [warning])[0].severity).toBe('warning');
    expect(runDiagnostics(critical, [critical])[0].severity).toBe('critical');
  });

  it('链路看门狗只判断遥测停止，不武断定位断线', () => {
    const frame = makeFrame();
    const result = runDiagnostics(frame, [frame], true);
    expect(result[0]).toMatchObject({ id: 'telemetry-stale', moduleId: 'wireless' });
    expect(result[0].summary).toContain('不能仅凭此现象');
  });
});
