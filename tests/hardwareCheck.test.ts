import { describe, expect, it } from 'vitest';
import { buildHardwareChecklist, parseHardwareArgs, summarizeChecks } from '../scripts/verify-hardware.mjs';

describe('真机自检参数', () => {
  it('解析串口、波特率、固件与开关项', () => {
    const options = parseHardwareArgs(['--port', 'COM4', '--baud', '921600', '--firmware', 'build/line_car.bin', '--target', 'stm32f1', '--persist', '--debug', '--rtt']);
    expect(options).toMatchObject({
      port: 'COM4',
      baudRate: 921600,
      firmware: 'build/line_car.bin',
      target: 'stm32f1',
      persist: true,
      debug: true,
      rtt: true,
    });
  });

  it('短参数也认，缺值不崩', () => {
    expect(parseHardwareArgs(['-p', 'COM9', '-b', ''])).toMatchObject({ port: 'COM9', baudRate: 115200 });
    expect(parseHardwareArgs(['--timeout', '0']).timeout).toBe(6000);
    expect(parseHardwareArgs(['--timeout', '3000']).timeout).toBe(3000);
  });

  it('默认不启动调试与落盘测试，避免抢探针或误写 Flash', () => {
    const options = parseHardwareArgs([]);
    expect(options).toMatchObject({ port: '', firmware: '', persist: false, debug: false, rtt: false });
  });
});

describe('回归清单', () => {
  it('没有 --port / --firmware / --debug / --rtt 时对应项目都写明缺什么', () => {
    const checklist = buildHardwareChecklist(parseHardwareArgs([]));
    const byId = Object.fromEntries(checklist.map((item) => [item.id, item]));
    expect(byId.serial.needs.join()).toContain('--port');
    expect(byId.flash.needs.join()).toContain('--firmware');
    expect(byId.persist.needs.join()).toContain('--persist');
    expect(byId.debug.needs.join()).toContain('--debug');
    expect(byId.rtt.needs.join()).toContain('--rtt');
    expect(byId.persist.action).toContain('parameter.commit');
  });

  it('给了参数后依赖项随之减少', () => {
    const checklist = buildHardwareChecklist(parseHardwareArgs(['--port', 'COM4', '--firmware', 'a.bin', '--debug', '--rtt', '--persist']));
    const byId = Object.fromEntries(checklist.map((item) => [item.id, item]));
    expect(byId.serial.needs).toEqual([]);
    expect(byId.persist.needs).toEqual(['串口链路']);
    expect(byId.debug.needs).toContain('探针与目标板');
    expect(byId.rtt.needs).toContain('固件包含 SEGGER RTT 控制块');
  });
});

describe('结果汇总', () => {
  it('SKIP 不算通过，只有 FAIL 让整体失败', () => {
    const skipped = summarizeChecks([
      { status: 'PASS' },
      { status: 'SKIP' },
      { status: 'SKIP' },
    ]);
    expect(skipped).toMatchObject({ passed: 1, failed: 0, skipped: 2, ok: true });

    const failed = summarizeChecks([{ status: 'PASS' }, { status: 'FAIL' }]);
    expect(failed.ok).toBe(false);
    expect(failed.failed).toBe(1);
  });
});
