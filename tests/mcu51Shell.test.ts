import { describe, expect, it } from 'vitest';
import {
  AI51_PROTOCOL,
  Mcu51ShellAdapter,
  parseAi51Line,
  translateAi51Command,
} from '../bridge/mcu51-shell.mjs';
import { describeTarget, validateTarget } from '../bridge/session.mjs';
import { buildMcuPlan, findMcuTarget } from '../bridge/targets.mjs';
import { buildFlashCommand } from '../bridge/flasher.mjs';

describe('AI51 Shell 行解析', () => {
  it('识别 banner、info、ports、led、set 与 wait', () => {
    expect(parseAi51Line('=== AI51 debug shell v0.1 ===')).toMatchObject({ kind: 'banner', version: '0.1' });
    expect(parseAi51Line('FOSC=11059200 BAUD=9600 UPTIME=1234 ms')).toMatchObject({ kind: 'info', uptimeMs: 1234 });
    expect(parseAi51Line('P0=12 P1=AB P2=00 P3=FF')).toMatchObject({ kind: 'ports', ports: { P0: 0x12, P1: 0xab, P2: 0, P3: 0xff } });
    expect(parseAi51Line('LED=1')).toMatchObject({ kind: 'led', led: 1 });
    expect(parseAi51Line('P1=05')).toMatchObject({ kind: 'set', p1: 5 });
    expect(parseAi51Line('waited 500 ms')).toMatchObject({ kind: 'wait', waitedMs: 500 });
    expect(parseAi51Line('> ').kind).toBe('prompt');
  });
});

describe('主机命令到 shell 行的映射', () => {
  it('把 LED 与 P1_n 映射成 s n v，waitMs 映射成 w', () => {
    const result = translateAi51Command({
      type: 'parameter.set',
      requestId: 'req-1',
      payload: { LED: 1, P1_3: 0, waitMs: 250 },
    });
    expect(result.lines).toEqual(['s 0 1', 's 3 0', 'w 250']);
    expect(result.pending).toHaveLength(3);
  });

  it('拒绝超出范围的引脚与参数', () => {
    const result = translateAi51Command({
      type: 'parameter.set',
      requestId: 'req-2',
      payload: { P1_9: 1, kp: 2.5 },
    });
    expect(result.lines).toEqual([]);
    expect(result.pending.map((item) => item.expect)).toEqual(['reject', 'reject']);
  });

  it('parameter.commit 返回即时回执，不写串口', () => {
    const result = translateAi51Command({ type: 'parameter.commit', requestId: 'req-3', payload: {} });
    expect(result.lines).toEqual([]);
    expect(JSON.parse(result.immediate[0])).toMatchObject({ type: 'parameter.persisted', requestId: 'req-3' });
  });
});

describe('Mcu51ShellAdapter 双向翻译', () => {
  it('过滤回显与提示符，把端口读数转成统一遥测帧', () => {
    const adapter = new Mcu51ShellAdapter({ now: () => 1000 });
    const sent = adapter.preparePoll();
    expect(sent).toBe('p');
    expect(adapter.handleLine('=== AI51 debug shell v0.1 ===')).toEqual([]);
    expect(adapter.handleLine('p')).toEqual([]);
    expect(adapter.handleLine('> ')).toEqual([]);
    const frames = adapter.handleLine('P0=01 P1=03 P2=00 P3=00');
    expect(frames).toHaveLength(1);
    const frame = JSON.parse(frames[0]);
    expect(frame).toMatchObject({
      protocol: 'embedlens/1',
      type: 'telemetry',
      deviceId: 'stc89c52-mcu51',
      sequence: 1,
      signals: { P0: 1, P1: 3, P2: 0, P3: 0 },
      parameters: { LED: 1, P1_0: 1, P1_1: 1 },
    });
    expect(frame.pins).toHaveLength(8);
  });

  it('多条写入按 FIFO 汇总成一次 parameter.ack', () => {
    const adapter = new Mcu51ShellAdapter({ now: () => 1000 });
    const { lines } = adapter.prepareCommand({
      type: 'parameter.set',
      requestId: 'req-7',
      payload: { LED: 1, P1_2: 1 },
    });
    expect(lines).toEqual(['s 0 1', 's 2 1']);
    expect(adapter.handleLine('s 0 1')).toEqual([]);
    expect(adapter.handleLine('s 2 1')).toEqual([]);
    expect(adapter.handleLine('P1=05')).toEqual([]);
    const acks = adapter.handleLine('P1=05');
    expect(acks).toHaveLength(1);
    expect(JSON.parse(acks[0])).toEqual({
      protocol: 'embedlens/1',
      type: 'parameter.ack',
      requestId: 'req-7',
      applied: { LED: 1, P1_2: 1 },
      rejected: [],
    });
  });
});

describe('STC89C52 接入桥目标与工具链', () => {
  it('校验 AI51 Shell 必须是 9600 串口', () => {
    const target = { kind: 'serial', path: 'COM5', baudRate: 9600, protocol: AI51_PROTOCOL };
    expect(validateTarget(target)).toBeNull();
    expect(describeTarget(target)).toContain('AI51 Shell');
    expect(validateTarget({ ...target, baudRate: 115200 })).toMatch(/9600/);
    expect(validateTarget({ ...target, protocol: 'mystery' })).toMatch(/不支持的串口协议/);
  });

  it('主控注册表包含 STC89C52 且默认使用 stcgal', () => {
    expect(findMcuTarget('STC89C52RC')?.id).toBe('stc89c52');
    const plan = buildMcuPlan({ target: 'stc89c52' });
    expect(plan).toMatchObject({ target: 'stc89c52', probe: 'stcgal', mode: 'serial-isp', flashAddress: '0x0000' });
    expect(plan.openocdArgs).toEqual([]);
  });

  it('stcgal 烧录命令带串口且缺串口时明确报错', () => {
    const ok = buildFlashCommand('stcgal', 'D:/mcu51/build/main.hex', '', { target: 'stc89c52', port: 'COM5' })!;
    expect(ok.args.slice(0, 3)).toEqual(['-P', 'auto', '-p']);
    expect(ok.args[3]).toBe('COM5');
    expect(ok.args.at(-1)).toContain('main.hex');
    const missing = buildFlashCommand('stcgal', 'D:/mcu51/build/main.hex', '', { target: 'stc89c52' })!;
    expect(missing.error).toMatch(/CH340 串口/);
  });
});
