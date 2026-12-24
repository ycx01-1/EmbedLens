import { describe, expect, it } from 'vitest';
import { buildDiagnosticReport } from '../src/lib/report';
import type { Diagnostic, TelemetryFrame } from '../src/types/telemetry';

const frame: TelemetryFrame = {
  protocol: 'embedlens/1',
  type: 'telemetry',
  deviceId: 'test-car',
  timestamp: 1_000_000,
  sequence: 42,
  signals: { 'line.error': 0.12, 'motor.leftPwm': 55, 'power.voltage': 11.8 },
  parameters: { kp: 1.8, targetSpeed: 0.65 },
  pins: [],
};

const diagnostic: Diagnostic = {
  id: 'ir-array-railed',
  timestamp: 1_000_000,
  ruleId: 'sensor.array-railed',
  moduleId: 'ir-array',
  severity: 'warning',
  title: '五路红外读数同时贴在零位',
  summary: '供电断开或整车离轨都会这样。',
  evidence: ['最近 16 帧五路采样均在 150 以下'],
  nextSteps: ['先把小车抬离赛道再观察读数'],
  confidence: 0.74,
};

const layoutIssue = {
  id: 'ASSEMBLY-OVERLAP-a-b',
  ruleId: 'ASSEMBLY-OVERLAP',
  severity: 'critical' as const,
  title: '主控板与驱动板占位重叠',
  summary: '两块板占用同一空间。',
  evidence: ['重叠区域 5 × 5 mm'],
  nextSteps: ['把其中一个部件沿 x 方向平移'],
  moduleIds: [],
};

const baseInput = {
  presetId: 'stm32-2wd',
  presetName: 'STM32 二驱循迹小车',
  plate: { width: 120, depth: 160, thickness: 3 },
  parts: 8,
  wires: 16,
  layoutIssues: [layoutIssue],
  diagnostics: [diagnostic],
  frame,
  parameters: frame.parameters,
  connection: '本地仿真（normal）',
  generatedAt: new Date(2026, 0, 2, 3, 4, 5).getTime(),
};

describe('调试报告导出', () => {
  const report = buildDiagnosticReport(baseInput);

  it('包含装配与连接的基本信息', () => {
    expect(report.startsWith('# EmbedLens 调试报告')).toBe(true);
    expect(report).toContain('2026-01-02 03:04:05');
    expect(report).toContain('STM32 二驱循迹小车（stm32-2wd）');
    expect(report).toContain('120 × 160 × 3 mm，8 个部件，16 条接线');
    expect(report).toContain('本地仿真（normal）');
    expect(report).toContain('#42');
  });

  it('阻断问题排在警告之前，并统计两类来源', () => {
    const criticalIndex = report.indexOf('### [阻断] 主控板与驱动板占位重叠');
    const warningIndex = report.indexOf('### [警告] 五路红外读数同时贴在零位');
    expect(criticalIndex).toBeGreaterThan(-1);
    expect(warningIndex).toBeGreaterThan(criticalIndex);
    expect(report).toContain('阻断 1 项 · 警告 1 项 · 提示 0 项');
    expect(report).toContain('装配校验问题 1 条，运行诊断 1 条');
  });

  it('证据与排查步骤按列表展开，并标注规则推断', () => {
    expect(report).toContain('- 重叠区域 5 × 5 mm');
    expect(report).toContain('1. 把其中一个部件沿 x 方向平移');
    expect(report).toContain('1. 先把小车抬离赛道再观察读数');
    expect(report).toContain('置信度：74%（规则推断，非物理测量结论）');
    expect(report).toContain('万用表');
  });

  it('信号与参数按定义格式化单位', () => {
    expect(report).toContain('| motor.leftPwm | 左侧 PWM | 55.0 % |');
    expect(report).toContain('| power.voltage | 电池电压 | 11.80 V |');
    expect(report).toContain('| kp | 比例增益 Kp | 1.8 |');
  });

  it('没有遥测与问题时给出明确空状态', () => {
    const empty = buildDiagnosticReport({
      ...baseInput,
      frame: null,
      parameters: {},
      diagnostics: [],
      layoutIssues: [],
      parts: 0,
      wires: 0,
    });
    expect(empty).toContain('尚未收到遥测帧');
    expect(empty).toContain('未收到遥测帧。');
    expect(empty).toContain('未发现超出底板、重叠、间隙不足');
    expect(empty).toContain('尚未从设备读到参数');
    expect(empty).toContain('当前已接入信号均通过规则检查');
  });
});
