import { describe, expect, it } from 'vitest';
import { buildLiveEvidence, formatEvidenceValue } from '../src/lib/evidence';
import type { Diagnostic, TelemetryFrame } from '../src/types/telemetry';

const FRAME: TelemetryFrame = {
  protocol: 'embedlens/1',
  type: 'telemetry',
  deviceId: 'stm32f103-car',
  timestamp: 1700000000000,
  sequence: 42,
  signals: { speed: 1.234, current: 0.5, leftPwm: 620, rightPwm: 610 },
  parameters: { kp: 1.2, ki: 0.05, targetSpeed: 1.1 },
  pins: [
    { id: 'PA0', mode: 'ADC', level: 0.42 },
    { id: 'PB5', mode: 'GPIO', level: 1 },
  ],
};

const DIAGNOSTIC: Diagnostic = {
  id: 'd1',
  ruleId: 'tracking.lost',
  moduleId: 'sensor',
  severity: 'critical',
  title: '循迹传感器丢线',
  summary: '连续 12 帧所有探头为高电平',
  evidence: ['left=1', 'right=1'],
  confidence: 0.9,
  nextSteps: ['检查传感器高度'],
  timestamp: 1700000000000,
};

describe('现场证据', () => {
  it('把链路、遥测、参数、引脚与诊断压成可引用条目', () => {
    const evidence = buildLiveEvidence({
      frame: FRAME,
      diagnostics: [DIAGNOSTIC],
      connection: '串口（connected）',
      scenario: 'normal',
    });
    expect(evidence.map((item) => item.kind)).toEqual(['connection', 'telemetry', 'parameter', 'pins', 'diagnostic']);
    expect(evidence[0].detail).toContain('normal');
    expect(evidence[1].title).toContain('#42');
    expect(evidence[1].detail).toContain('speed=1.23');
    expect(evidence[2].detail).toContain('kp=1.2');
    expect(evidence[3].detail).toContain('PA0(ADC)=0.42');
    expect(evidence[4].title).toContain('严重');
    expect(evidence[4].detail).toContain('依据：left=1；right=1');
  });

  it('没有帧和诊断时不会塞空条目', () => {
    expect(buildLiveEvidence({ frame: null, diagnostics: [] })).toEqual([]);
    expect(buildLiveEvidence({ frame: null, diagnostics: [], connection: '' })).toEqual([]);
  });

  it('条数与总字数都封顶', () => {
    const manyDiagnostics = Array.from({ length: 8 }, (_, index) => ({
      ...DIAGNOSTIC,
      id: `d${index}`,
      ruleId: `rule-${index}`,
      title: `诊断 ${index}`,
    }));
    const capped = buildLiveEvidence({ frame: FRAME, diagnostics: manyDiagnostics, max: 3 });
    expect(capped).toHaveLength(3);

    const budgeted = buildLiveEvidence({ frame: FRAME, diagnostics: [], connection: '串口', budget: 40 });
    expect(budgeted.length).toBeLessThan(4);
    const chars = budgeted.reduce((total, item) => total + item.title.length + item.detail.length, 0);
    expect(chars).toBeLessThanOrEqual(40);
  });

  it('超长条目跳过，但不挡住后面更短的条目', () => {
    const diagnostics = [
      { ...DIAGNOSTIC, id: 'long', title: '超长诊断', summary: 'x'.repeat(2000) },
      { ...DIAGNOSTIC, id: 'short', title: '短诊断', summary: '一句话' },
    ];
    const evidence = buildLiveEvidence({ frame: null, diagnostics, budget: 260 });
    expect(evidence.some((item) => item.title.includes('短诊断'))).toBe(true);
  });

  it('数值格式统一四舍五入到两位，非有限值写明无数据', () => {
    expect(formatEvidenceValue(1.2345)).toBe('1.23');
    expect(formatEvidenceValue(Number.NaN)).toBe('无数据');
    expect(formatEvidenceValue(Number.POSITIVE_INFINITY)).toBe('无数据');
  });
});
