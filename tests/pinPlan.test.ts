import { describe, expect, it } from 'vitest';
import { buildLayout } from '../src/lib/assembly';
import { buildPinPlan } from '../src/lib/pinPlan';
import { runDiagnostics } from '../src/lib/diagnostics';
import type { PinExpectation } from '../src/lib/pinPlan';
import type { TelemetryFrame } from '../src/types/telemetry';

function frameFor(plan: PinExpectation[], sequence = 1): TelemetryFrame {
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
      'link.rssi': -55,
      'link.latency': 20,
    },
    parameters: { kp: 1.8, ki: 0.08, kd: 0.32, targetSpeed: 0.65 },
    pins: plan.map((pin) => ({ id: pin.id, mode: pin.expectedMode ?? 'UNKNOWN', level: 0 })),
  };
}

const stm32Plan = buildPinPlan(buildLayout('stm32-2wd'));
const esp32Plan = buildPinPlan(buildLayout('esp32-2wd'));

describe('装配引脚计划', () => {
  it('STM32 预设的计划与接线表一致：12 路、网络与预期模式齐全', () => {
    expect(stm32Plan).toHaveLength(12);
    expect(stm32Plan.find((pin) => pin.id === 'PA1')).toMatchObject({
      net: 'NET_IR_2',
      moduleId: 'ir-array',
      expectedMode: 'ADC1_IN1',
      signal: 'sensor.ir2',
    });
    expect(stm32Plan.filter((pin) => pin.expectedMode !== null)).toHaveLength(12);
  });

  it('ESP32 预设会自动换成 GPIO 引脚与 ESP32 外设模式', () => {
    const ids = esp32Plan.map((pin) => pin.id);
    expect(ids).toContain('32');
    expect(ids).not.toContain('PA0');
    expect(esp32Plan.find((pin) => pin.id === '32')?.expectedMode).toBe('ADC1_CH4');
    expect(esp32Plan.find((pin) => pin.id === '26')?.expectedMode).toBe('LEDC_CH1');
  });

  it('诊断按当前计划的引脚编号定位红外通道', () => {
    const frame = frameFor(esp32Plan);
    frame.signals['sensor.ir3'] = -1;
    const result = runDiagnostics(frame, [frame], false, esp32Plan);
    expect(result.find((item) => item.id === 'ir-3-invalid')?.pinId).toBe('34');
  });

  it('固件上报的模式与装配预期不符时给出配置冲突', () => {
    const frame = frameFor(stm32Plan);
    const pin = frame.pins.find((item) => item.id === 'PA2')!;
    pin.mode = 'GPIO_OUT_PP';
    const result = runDiagnostics(frame, [frame], false, stm32Plan);
    const issue = result.find((item) => item.id === 'pin-PA2-mode');
    expect(issue?.severity).toBe('critical');
    expect(issue?.summary).toContain('循迹传感器');
  });

  it('装配要求上报的引脚缺失时给出未上报告警', () => {
    const frame = frameFor(stm32Plan);
    frame.pins = frame.pins.filter((item) => item.id !== 'PA1');
    const result = runDiagnostics(frame, [frame], false, stm32Plan);
    expect(result.find((item) => item.id === 'pin-PA1-missing')?.severity).toBe('warning');
  });

  it('装配要求的遥测信号缺失时给出提示而不是误判为断线', () => {
    const frame = frameFor(stm32Plan);
    delete frame.signals['power.voltage'];
    const result = runDiagnostics(frame, [frame], false, stm32Plan);
    const issue = result.find((item) => item.id === 'signal-power.voltage-missing');
    expect(issue?.severity).toBe('info');
    expect(issue?.summary).toContain('尚未实现该遥测');
  });

  it('装配主控与实际上报引脚完全不同时只给一条提示，不刷屏', () => {
    const frame = frameFor(stm32Plan);
    const result = runDiagnostics(frame, [frame], false, esp32Plan);
    const planIssues = result.filter((item) => item.ruleId.startsWith('pin.'));
    expect(planIssues).toHaveLength(1);
    expect(planIssues[0].ruleId).toBe('pin.plan-unmatched');
    expect(planIssues[0].summary).toContain('装配方案');
  });

  it('恢复正常上报后不再产生计划相关告警', () => {
    const frame = frameFor(esp32Plan);
    expect(runDiagnostics(frame, [frame], false, esp32Plan)).toEqual([]);
  });
});
