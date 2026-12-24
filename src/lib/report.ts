import { PARAMETER_DEFINITIONS, SCOPE_CHANNELS } from '../data/hardware';
import type { AssemblyIssue } from './assembly';
import type { Diagnostic, TelemetryFrame } from '../types/telemetry';

export interface DiagnosticReportInput {
  presetId: string;
  presetName: string;
  plate: { width: number; depth: number; thickness: number };
  parts: number;
  wires: number;
  layoutIssues: AssemblyIssue[];
  diagnostics: Diagnostic[];
  frame: TelemetryFrame | null;
  parameters: Record<string, number>;
  connection: string;
  generatedAt?: number;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };
const SEVERITY_LABEL: Record<string, string> = { critical: '阻断', warning: '警告', info: '提示' };

function when(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function signalValue(key: string, value: number): string {
  if (!Number.isFinite(value)) return '无数据';
  const channel = SCOPE_CHANNELS.find((item) => item.key === key);
  const digits = channel?.precision ?? 2;
  const unit = channel?.unit ? ` ${channel.unit}` : '';
  return `${value.toFixed(digits)}${unit}`;
}

function issueBlock(title: string, severity: string, lines: {
  meta?: string;
  summary: string;
  evidence: string[];
  nextSteps: string[];
  confidence?: number;
}): string[] {
  const heading = `### [${SEVERITY_LABEL[severity] ?? severity}] ${title}`;
  const body: string[] = [heading];
  if (lines.meta) body.push('', `- 规则：${lines.meta}`);
  if (lines.confidence !== undefined) body.push(`- 置信度：${Math.round(lines.confidence * 100)}%（规则推断，非物理测量结论）`);
  body.push('', lines.summary, '', '**证据**', ...lines.evidence.map((item) => `- ${item}`), '', '**建议按顺序检查**');
  lines.nextSteps.forEach((item, index) => body.push(`${index + 1}. ${item}`));
  body.push('');
  return body;
}

/**
 * 把当前装配、校验与运行诊断整理成一份可直接贴给队友的 Markdown 报告。
 * 报告明确标注“规则推断”，避免把遥测推断当成物理测量结论。
 */
export function buildDiagnosticReport(input: DiagnosticReportInput): string {
  const timestamp = input.generatedAt ?? Date.now();
  const layoutIssues = [...input.layoutIssues].sort(
    (a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9),
  );
  const diagnostics = [...input.diagnostics].sort(
    (a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9),
  );
  const count = (severity: string) =>
    layoutIssues.filter((item) => item.severity === severity).length + diagnostics.filter((item) => item.severity === severity).length;

  const lines: string[] = [
    '# EmbedLens 调试报告',
    '',
    `- 生成时间：${when(timestamp)}`,
    `- 装配方案：${input.presetName}（${input.presetId}）`,
    `- 底板：${input.plate.width} × ${input.plate.depth} × ${input.plate.thickness} mm，${input.parts} 个部件，${input.wires} 条接线`,
    `- 连接：${input.connection}`,
    `- 遥测序列：${input.frame ? `#${input.frame.sequence}（设备 ${input.frame.deviceId}）` : '尚未收到遥测帧'}`,
    '',
    '## 结论摘要',
    '',
    `- 阻断 ${count('critical')} 项 · 警告 ${count('warning')} 项 · 提示 ${count('info')} 项`,
    `- 装配校验问题 ${layoutIssues.length} 条，运行诊断 ${diagnostics.length} 条`,
    '',
  ];

  lines.push('## 装配校验（几何与电气）', '');
  if (layoutIssues.length === 0) {
    lines.push('未发现超出底板、重叠、间隙不足、电源越界或接线语义问题。', '');
  } else {
    for (const issue of layoutIssues) {
      lines.push(...issueBlock(issue.title, issue.severity, {
        meta: issue.ruleId,
        summary: issue.summary,
        evidence: issue.evidence,
        nextSteps: issue.nextSteps,
      }));
    }
  }

  lines.push('## 运行诊断', '');
  if (diagnostics.length === 0) {
    lines.push('当前已接入信号均通过规则检查，未发现异常。', '');
  } else {
    for (const diagnostic of diagnostics) {
      lines.push(...issueBlock(diagnostic.title, diagnostic.severity, {
        meta: diagnostic.ruleId,
        summary: diagnostic.summary,
        evidence: diagnostic.evidence,
        nextSteps: diagnostic.nextSteps,
        confidence: diagnostic.confidence,
      }));
    }
  }

  lines.push('## 关键信号快照', '');
  if (!input.frame) {
    lines.push('未收到遥测帧。', '');
  } else {
    lines.push('| 信号 | 含义 | 当前值 |', '| --- | --- | --- |');
    for (const channel of SCOPE_CHANNELS) {
      const value = input.frame.signals[channel.key];
      if (value === undefined) continue;
      lines.push(`| ${channel.key} | ${channel.label} | ${signalValue(channel.key, value)} |`);
    }
    lines.push('');
  }

  lines.push('## 当前参数', '');
  const parameterKeys = Object.keys(input.parameters);
  if (parameterKeys.length === 0) {
    lines.push('尚未从设备读到参数。', '');
  } else {
    lines.push('| 参数 | 含义 | 值 |', '| --- | --- | --- |');
    for (const definition of PARAMETER_DEFINITIONS) {
      const value = input.parameters[definition.key];
      if (value === undefined) continue;
      lines.push(`| ${definition.key} | ${definition.label} | ${value}${definition.unit ? ` ${definition.unit}` : ''} |`);
    }
    lines.push('');
  }

  lines.push(
    '## 说明',
    '',
    '- 本报告由 EmbedLens 规则引擎自动生成，结论来自遥测数据与装配模型，属于“规则推断”。',
    '- 供电、断路、短路等物理结论仍需万用表或示波器实测确认，报告中的建议步骤用于缩小测量范围。',
    '- 装配数据来自本地编辑与覆盖，若与实物不符，请先更新装配清单再重新生成。',
    '',
  );

  return lines.join('\n');
}
