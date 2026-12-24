import { describe, expect, it } from 'vitest';
import {
  buildMcuPlan,
  defaultProbeFor,
  findDebugProbe,
  findMcuTarget,
  listDebugProbes,
  listMcuTargets,
} from '../bridge/targets.mjs';

describe('主控注册表', () => {
  it('列出 STM32 与已接入的其它主控', () => {
    const targets = listMcuTargets();
    const ids = targets.map((item) => item.id);
    expect(ids).toContain('stm32f1');
    expect(ids).toContain('stm32f4');
    expect(ids).toContain('esp32s3');
    expect(ids).toContain('rp2040');
    expect(targets.every((item) => item.label && item.flashAddress.startsWith('0x'))).toBe(true);
    expect(targets.find((item) => item.id === 'esp32s3')?.defaultProbe).toBe('esp-usb-jtag');
    expect(targets.find((item) => item.id === 'stm32f1')?.defaultProbe).toBe('stlink');
  });

  it('认别名与整型号前缀', () => {
    expect(findMcuTarget('STM32F103C8T6')?.id).toBe('stm32f1');
    expect(findMcuTarget('stm32f407')?.id).toBe('stm32f4');
    expect(findMcuTarget('ESP32-S3')?.id).toBe('esp32s3');
    expect(findMcuTarget('')).toBe(findMcuTarget('stm32f1'));
    expect(findMcuTarget('nope-9000')).toBeNull();
  });

  it('ESP32 默认用内置 USB-JTAG，STM32 默认用 ST-Link', () => {
    expect(defaultProbeFor(findMcuTarget('stm32f1')).id).toBe('stlink');
    expect(defaultProbeFor(findMcuTarget('esp32s3')).id).toBe('esp-usb-jtag');
  });

  it('探针表包含 ST-Link / CMSIS-DAP / Black Magic Probe', () => {
    const ids = listDebugProbes().map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(['stlink', 'cmsis-dap', 'blackmagic']));
    expect(findDebugProbe('CMSIS-DAP')?.mode).toBe('openocd');
    expect(findDebugProbe('blackmagic')?.mode).toBe('gdb-server');
  });
});

describe('主控计划解析', () => {
  it('默认是 ST-Link + STM32F1，参数与 GDB 端口都齐', () => {
    const plan = buildMcuPlan({});
    expect(plan).toMatchObject({
      target: 'stm32f1',
      probe: 'stlink',
      mode: 'openocd',
      gdbPort: 3333,
      gdbTarget: 'localhost:3333',
      flashAddress: '0x08000000',
    });
    expect(plan.openocdArgs).toEqual(['-f', 'interface/stlink.cfg', '-f', 'target/stm32f1x.cfg']);
    expect(plan.rttDefaults).toEqual({ address: '0x20000000', size: '0x2000' });
  });

  it('换主控同时换 OpenOCD target、Flash 基址与 RTT 窗口', () => {
    const plan = buildMcuPlan({ target: 'stm32h7', probe: 'cmsis-dap' });
    expect(plan.openocdArgs).toEqual(['-f', 'interface/cmsis-dap.cfg', '-f', 'target/stm32h7x.cfg']);
    expect(plan.flashAddress).toBe('0x08000000');
    const esp = buildMcuPlan({ target: 'esp32' });
    expect(esp.flashAddress).toBe('0x10000');
    expect(esp.rttDefaults.address).toBe('0x3ffb0000');
  });

  it('GDB 端口可以显式指定', () => {
    expect(buildMcuPlan({ target: 'rp2040', gdbPort: 5000 }).gdbTarget).toBe('localhost:5000');
  });

  it('不认识的主控/探针与家族不匹配都返回 error', () => {
    expect(buildMcuPlan({ target: 'nope' }).error).toMatch(/不认识的主控/);
    expect(buildMcuPlan({ target: 'stm32f1', probe: 'nope' }).error).toMatch(/不认识的探针/);
    expect(buildMcuPlan({ target: 'stm32f1', probe: 'esp-usb-jtag' }).error).toMatch(/不支持/);
  });

  it('Black Magic Probe 不需要 OpenOCD，但必须给探针地址', () => {
    expect(buildMcuPlan({ target: 'stm32f1', probe: 'blackmagic' }).error).toMatch(/串口|地址|gdbTarget/);
    const plan = buildMcuPlan({ target: 'stm32f1', probe: 'blackmagic', gdbTarget: 'COM7' });
    expect(plan).toMatchObject({ mode: 'gdb-server', openocdArgs: [], gdbTarget: 'COM7' });
  });
});
