import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildWatchCommand,
  createDebugSession,
  describeDebugTools,
  parseBreakpoint,
  parseBreakpoints,
  parseFrames,
  parseMiValue,
  parseRegisterNames,
  parseRegisterValues,
  resolveDebugPlan,
  resolveRttPlan,
  writeDebugTarget,
} from '../bridge/debugger.mjs';

const directories: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-debug-'));
  directories.push(root);
  return root;
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('GDB MI 输出解析', () => {
  it('寄存器名保留索引，空名不丢位', () => {
    const names = parseRegisterNames('1^done,register-names=["","","r0","r1","r2"]');
    expect(names).toEqual(['', '', 'r0', 'r1', 'r2']);
    expect(names[2]).toBe('r0');
  });

  it('寄存器值按 number 对齐', () => {
    const values = parseRegisterValues('2^done,register-values=[{number="2",value="0x20005000"},{number="3",value="0x08000123"}]');
    expect(values).toEqual([
      { number: 2, value: '0x20005000' },
      { number: 3, value: '0x08000123' },
    ]);
  });

  it('调用栈带上文件与行号', () => {
    const frames = parseFrames('3^done,stack=[frame={level="0",addr="0x08000abc",func="HardFault_Handler",file="src/stm32f1xx_it.c",line="42"},frame={level="1",addr="0x08000123",func="main",file="firmware/main.c",line="18"}]');
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ level: 0, function: 'HardFault_Handler', line: 42 });
    expect(frames[1].file).toContain('main.c');
  });

  it('读取 SCB 寄存器返回十六进制值', () => {
    expect(parseMiValue('4^done,value="0x400"')).toBe('0x400');
    expect(parseMiValue('4^error,msg="no symbol"')).toBeNull();
  });
});

describe('断点解析', () => {
  const listLine = '5^done,BreakpointTable={nr_rows="2",nr_cols="6",hdr=[{width="7",alignment="-1",col_name="number",colhdr="Num"}],body=[bkpt={number="1",type="breakpoint",disp="keep",enabled="y",addr="0x08001234",func="control_loop",file="stm32f103_line_car.c",fullname="D:\\\\fw\\\\stm32f103_line_car.c",line="128",thread-groups=["i1"],times="3",original-location="stm32f103_line_car.c:128"},bkpt={number="2",type="breakpoint",disp="keep",enabled="n",addr="<PENDING>",pending="main.c:40",times="0"}]}';

  it('列出断点：编号、文件、行号、命中次数与 pending 都要在', () => {
    const breakpoints = parseBreakpoints(listLine);
    expect(breakpoints).toHaveLength(2);
    expect(breakpoints[0]).toMatchObject({
      id: 1,
      enabled: true,
      function: 'control_loop',
      line: 128,
      hits: 3,
      pending: false,
    });
    expect(breakpoints[0].file).toContain('stm32f103_line_car.c');
    expect(breakpoints[1]).toMatchObject({ id: 2, enabled: false, pending: true, line: 0 });
  });

  it('空断点表返回空数组而不是抛错', () => {
    expect(parseBreakpoints('1^done,BreakpointTable={nr_rows="0",nr_cols="6",hdr=[],body=[]}')).toEqual([]);
    expect(parseBreakpoints('1^done')).toEqual([]);
  });

  it('插入断点的回包也能解析', () => {
    const added = parseBreakpoint('2^done,bkpt={number="3",type="breakpoint",disp="keep",enabled="y",addr="0x08000100",func="setup",file="stm32f103_line_car.c",fullname="D:\\\\fw\\\\stm32f103_line_car.c",line="42",thread-groups=["i1"],times="0"}');
    expect(added).toMatchObject({ id: 3, function: 'setup', line: 42, enabled: true });
    expect(parseBreakpoint('2^error,msg="No symbol table"')).toBeNull();
  });

  it('监视点按类型带上 -r / -a 标志，空表达式不下发', () => {
    expect(buildWatchCommand('speedLeft')).toBe('-break-watch "speedLeft"');
    expect(buildWatchCommand('speedLeft', 'read')).toBe('-break-watch -r "speedLeft"');
    expect(buildWatchCommand('*(int*)0x20000000', 'access')).toBe('-break-watch -a "*(int*)0x20000000"');
    expect(buildWatchCommand('  ')).toBeNull();
  });

  it('监视点出现在断点表里时保留 type 与命中次数', () => {
    const breakpoints = parseBreakpoints('2^done,BreakpointTable={nr_rows="1",nr_cols="6",hdr=[],body=[bkpt={number="4",type="watchpoint",disp="keep",enabled="y",addr="<MULTIPLE>",what="speedLeft",times="0"},bkpt={number="4.1",type="watchpoint",disp="keep",enabled="y",addr="0x20000004",func="control_loop",line="128",times="0"}]}');
    expect(breakpoints).toHaveLength(2);
    expect(breakpoints[0]).toMatchObject({ id: 4, type: 'watchpoint', enabled: true });
  });
});

describe('调试工具说明', () => {
  it('缺工具时给出安装方向', () => {
    const text = describeDebugTools({ openocd: null, gdb: null });
    expect(text).toContain('OpenOCD');
    expect(text).toContain('arm-none-eabi-gdb');
  });

  it('工具齐全时列出两个版本', () => {
    const text = describeDebugTools({ openocd: { version: 'Open On-Chip Debugger 0.12' }, gdb: { command: 'arm-none-eabi-gdb', version: 'GNU gdb 13.2' } });
    expect(text).toContain('0.12');
    expect(text).toContain('13.2');
  });
});

describe('调试配置', () => {
  it('默认走 ST-Link + STM32F1', () => {
    const plan = resolveDebugPlan(tempRoot());
    expect(plan.openocdArgs).toContain('interface/stlink.cfg');
    expect(plan.gdbPort).toBe(3333);
  });

  it('可以用 embedlens.debug.json 覆盖', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ openocdArgs: ['-f', 'interface/cmsis-dap.cfg'], gdbPort: 3334 }));
    const plan = resolveDebugPlan(root);
    expect(plan.openocdArgs).toContain('interface/cmsis-dap.cfg');
    expect(plan.gdbPort).toBe(3334);
    expect(plan.source).toContain('embedlens.debug.json');
    expect(plan.overridden).toBe(true);
  });

  it('按主控与探针解析，而不是只有 STM32F1 默认值', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ target: 'esp32s3', probe: 'esp-usb-jtag' }));
    const plan = resolveDebugPlan(root);
    expect(plan.target).toBe('esp32s3');
    expect(plan.openocdArgs).toEqual(expect.arrayContaining(['interface/esp_usb_jtag.cfg', 'target/esp32s3.cfg']));
    expect(plan.flashAddress).toBe('0x0');
    expect(plan.rtt.address).toBe('0x3fc88000');
    expect(plan.source).toContain('ESP32-S3');
  });

  it('不认识的主控直接报错，不偷偷回退默认值', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ target: 'stm32f9' }));
    expect(resolveDebugPlan(root).error).toMatch(/不认识的主控/);
  });

  it('探针与主控家族不匹配时报错', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ target: 'stm32f1', probe: 'esp-usb-jtag' }));
    expect(resolveDebugPlan(root).error).toMatch(/不支持/);
  });

  it('自带 GDB 服务的探针必须给出探针地址', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ target: 'stm32f1', probe: 'blackmagic' }));
    expect(resolveDebugPlan(root).error).toMatch(/gdbTarget|串口|地址/);
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ target: 'stm32f1', probe: 'blackmagic', gdbTarget: 'COM5' }));
    const plan = resolveDebugPlan(root);
    expect(plan.mode).toBe('gdb-server');
    expect(plan.gdbTarget).toBe('COM5');
    expect(plan.openocdArgs).toEqual([]);
  });

  it('切换主控会写进配置并清掉旧的 openocdArgs 覆盖', () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, 'embedlens.debug.json'),
      JSON.stringify({ openocdArgs: ['-f', 'interface/stlink.cfg', '-f', 'target/stm32f1x.cfg'], rtt: { port: 9191 } }),
    );
    const written = writeDebugTarget(root, { target: 'stm32f4', probe: 'cmsis-dap' });
    expect(written.plan.target).toBe('stm32f4');
    const saved = JSON.parse(readFileSync(path.join(root, 'embedlens.debug.json'), 'utf8'));
    expect(saved).toMatchObject({ target: 'stm32f4', probe: 'cmsis-dap' });
    expect(saved.openocdArgs).toBeUndefined();
    expect(saved.rtt).toEqual({ port: 9191 });
    const plan = resolveDebugPlan(root);
    expect(plan.openocdArgs).toEqual(expect.arrayContaining(['interface/cmsis-dap.cfg', 'target/stm32f4x.cfg']));
    expect(plan.rtt.port).toBe(9191);
  });

  it('配置写坏时不清空也不覆盖', () => {
    const root = tempRoot();
    const configPath = path.join(root, 'embedlens.debug.json');
    writeFileSync(configPath, '{oops');
    const result = writeDebugTarget(root, { target: 'stm32f4', probe: 'stlink' });
    expect(result.error).toMatch(/不是合法 JSON/);
    expect(readFileSync(configPath, 'utf8')).toBe('{oops');
  });

  it('配置写坏时报错而不是静默用默认值', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), '{oops');
    expect(resolveDebugPlan(root).error).toMatch(/不是合法 JSON/);
  });

  it('RTT 默认扫 RAM 头部并通过 9090 暴露通道 0', () => {
    const plan = resolveDebugPlan(tempRoot());
    expect(plan.rtt).toMatchObject({ address: '0x20000000', size: '0x2000', port: 9090, channel: 0, telnetPort: 4444 });
  });

  it('RTT 地址与端口可以用 embedlens.debug.json 改，十进制也认', () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, 'embedlens.debug.json'),
      JSON.stringify({ rtt: { address: 0x20001000, size: 1024, port: 9191, channel: 1, telnetPort: 4445 } }),
    );
    const plan = resolveDebugPlan(root);
    expect(plan.rtt).toMatchObject({ address: '0x20001000', size: '0x400', port: 9191, channel: 1, telnetPort: 4445 });
  });

  it('没写 RTT 配置时退回默认值', () => {
    expect(resolveRttPlan({ openocdArgs: ['-f', 'board/x.cfg'] })).toMatchObject({ port: 9090, telnetPort: 4444 });
    expect(resolveRttPlan(null).address).toBe('0x20000000');
  });
});

describe('调试会话入口', () => {
  it('工具缺失时启动失败并说明缺什么', async () => {
    const session = createDebugSession({ root: tempRoot() });
    const result = await session.start({ tools: { openocd: null, gdb: null } });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('调试工具不完整');
    expect(session.active).toBe(false);
  });

  it('未启动时读取寄存器给出明确原因', async () => {
    const session = createDebugSession({ root: tempRoot() });
    expect((await session.registers()).error).toBe('调试会话未启动');
    expect((await session.backtrace()).error).toBe('调试会话未启动');
  });

  it('未启动时断点与 RTT 同样被拦下', async () => {
    const session = createDebugSession({ root: tempRoot() });
    expect((await session.breakpoints()).error).toBe('调试会话未启动');
    expect((await session.addBreakpoint({ file: 'main.c', line: 12 })).error).toBe('调试会话未启动');
    expect((await session.removeBreakpoint(1)).error).toBe('调试会话未启动');
    expect((await session.addWatchpoint({ expression: 'speedLeft' })).error).toBe('调试会话未启动');
    expect((await session.step('next')).error).toBe('调试会话未启动');
    expect((await session.rttStart()).error).toBe('调试会话未启动');
    expect((await session.rttStop()).ok).toBe(true);
  });
});
