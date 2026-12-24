import { describe, expect, it } from 'vitest';
import { analyzeFault, describeException, describeStack, parseRegisterValue } from '../src/lib/faultAnalysis';

describe('寄存器值解析', () => {
  it('接受十六进制字符串与数字', () => {
    expect(parseRegisterValue('0x08000123')).toBe(0x08000123);
    expect(parseRegisterValue('08000123')).toBe(0x08000123);
    expect(parseRegisterValue(42)).toBe(42);
    expect(parseRegisterValue('')).toBeNull();
    expect(parseRegisterValue('zz')).toBeNull();
  });
});

describe('异常与栈描述', () => {
  it('把异常号翻成名字', () => {
    expect(describeException(3)).toContain('HardFault');
    expect(describeException(0)).toContain('线程模式');
    expect(describeException(20)).toContain('IRQ4');
  });

  it('EXC_RETURN 说明用的是哪个栈', () => {
    expect(describeStack(0xfffffffd)?.text).toContain('PSP');
    expect(describeStack(0xfffffff1)?.text).toContain('MSP');
    expect(describeStack(0x08000123)).toBeNull();
  });
});

describe('故障现场解读', () => {
  it('没有故障标志时明确说这不是硬件故障', () => {
    const report = analyzeFault({ pc: '0x08000abc', lr: '0x08000a11', sp: '0x20005000', xpsr: '0x01000000', cfsr: '0x0', hfsr: '0x0' });
    expect(report.severity).toBe('info');
    expect(report.summary).toContain('不是由硬件故障触发');
    expect(report.evidence.some((item) => item.includes('主 Flash 区'))).toBe(true);
  });

  it('HardFault + 精确总线错误时给出 BFAR 与排查顺序', () => {
    const report = analyzeFault({
      pc: '0x08001234',
      lr: '0xfffffff9',
      xpsr: '0x01000003',
      cfsr: '0x00008200',
      hfsr: '0x40000000',
      bfar: '0xdeadbeef',
    });
    expect(report.severity).toBe('critical');
    expect(report.title).toContain('HardFault');
    expect(report.flags).toEqual(expect.arrayContaining(['BFSR.PRECISERR', 'BFSR.BFARVALID']));
    expect(report.evidence.some((item) => item.includes('BFAR = 0xDEADBEEF'))).toBe(true);
    expect(report.nextSteps.length).toBeGreaterThan(0);
  });

  it('除零与未定义指令单独成条', () => {
    const report = analyzeFault({ xpsr: '0x01000003', cfsr: '0x02000000' });
    expect(report.flags).toContain('UFSR.DIVBYZERO');
    const undefinedInstruction = analyzeFault({ cfsr: '0x00010000' });
    expect(undefinedInstruction.flags).toContain('UFSR.UNDEFINSTR');
    expect(undefinedInstruction.nextSteps.some((step) => step.includes('PC 是否跑飞'))).toBe(true);
  });

  it('xPSR 的 T 位为 0 时提示 Thumb 状态错误', () => {
    const report = analyzeFault({ xpsr: '0x00000000', cfsr: '0x0' });
    expect(report.flags).toContain('xPSR.T=0');
    expect(report.nextSteps.some((step) => step.includes('Thumb'))).toBe(true);
  });

  it('MMFAR 有效时把地址带进证据', () => {
    const report = analyzeFault({ cfsr: '0x00000082', mmfar: '0x20001000' });
    expect(report.flags).toEqual(expect.arrayContaining(['MMFSR.DACCVIOL', 'MMFSR.MMARVALID']));
    expect(report.evidence.some((item) => item.includes('MMFAR = 0x20001000'))).toBe(true);
  });

  it('寄存器缺失时不编造结论', () => {
    const report = analyzeFault({});
    expect(report.stopped).toBe(true);
    expect(report.severity).toBe('info');
    expect(report.evidence).toHaveLength(0);
  });
});
