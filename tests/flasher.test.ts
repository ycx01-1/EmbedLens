import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFlashCommand, describeFlashTools, flashFirmware, validateFlashFile } from '../bridge/flasher.mjs';

const directories: string[] = [];

function tempFile(name: string, content: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'embedlens-flash-'));
  directories.push(directory);
  const target = path.join(directory, name);
  writeFileSync(target, content);
  return target;
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('烧录文件校验', () => {
  it('拒绝空路径', () => {
    expect(validateFlashFile('')).toMatch(/路径/);
    expect(validateFlashFile('   ')).toMatch(/路径/);
  });

  it('只接受 .bin / .hex / .elf', () => {
    expect(validateFlashFile('C:/firmware/notes.txt')).toMatch(/只支持/);
  });

  it('找不到文件时给出绝对路径', () => {
    const missing = path.join(tmpdir(), `embedlens-missing-${Date.now()}.bin`);
    expect(validateFlashFile(missing)).toContain(missing);
  });

  it('空文件与正常固件分开判断', () => {
    const empty = tempFile('empty.bin', '');
    expect(validateFlashFile(empty)).toMatch(/为空/);
    const firmware = tempFile('line_car.hex', ':020000040800F2\n');
    expect(validateFlashFile(firmware)).toBeNull();
  });
});

describe('烧录命令拼装', () => {
  it('st-flash 使用 write <文件> <地址>', () => {
    const firmware = tempFile('line_car.bin', 'demo');
    const command = buildFlashCommand('st-flash', firmware, '0x08000000');
    expect(command?.command).toBe('st-flash');
    expect(command?.args).toEqual(['write', firmware, '0x08000000']);
  });

  it('OpenOCD 使用 program/verify/reset/exit 一次执行', () => {
    const firmware = tempFile('line_car.bin', 'demo');
    const command = buildFlashCommand('openocd', firmware, '0x0800FC00');
    expect(command?.command).toBe('openocd');
    expect(command?.args).toContain('interface/stlink.cfg');
    expect(command?.args.at(-1)).toBe(`program ${firmware} 0x0800FC00 verify reset exit`);
  });

  it('未知工具不返回命令', () => {
    expect(buildFlashCommand('jlink', 'a.bin', '0x08000000')).toBeNull();
  });
});

describe('烧录工具提示', () => {
  it('没有工具时给出安装方向而不是静默失败', () => {
    const text = describeFlashTools([]);
    expect(text).toMatch(/未找到烧录工具/);
    expect(text).toContain('OpenOCD');
  });

  it('有工具时列出名称与路径', () => {
    const text = describeFlashTools([{ name: 'OpenOCD', path: 'openocd' }]);
    expect(text).toContain('OpenOCD · openocd');
    expect(text).toContain('STM32F1');
  });

  it('换主控后 OpenOCD 参数与默认写入地址跟着变', () => {
    const firmware = tempFile('line_car.bin', 'demo');
    const command = buildFlashCommand('openocd', firmware, '', { target: 'esp32s3', probe: 'esp-usb-jtag' });
    expect(command?.args).toContain('target/esp32s3.cfg');
    expect(command?.args).toContain('interface/esp_usb_jtag.cfg');
    expect(command?.address).toBe('0x0');
    expect(command?.args.at(-1)).toBe(`program ${firmware} 0x0 verify reset exit`);
  });

  it('st-flash 拒绝非 STM32 主控，OpenOCD 拒绝自带 GDB 服务的探针', () => {
    const firmware = tempFile('line_car.bin', 'demo');
    expect(buildFlashCommand('st-flash', firmware, '0x0', { target: 'rp2040' })?.error).toMatch(/不支持/);
    expect(buildFlashCommand('openocd', firmware, '', { target: 'stm32f1', probe: 'blackmagic', gdbTarget: 'COM5' })?.error).toMatch(/不能用于 OpenOCD/);
  });
});

describe('烧录入口', () => {
  it('文件校验失败时不启动任何子进程', async () => {
    const result = await flashFirmware({ file: 'missing-firmware.bin' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/找不到固件文件/);
    expect(result.command).toBeUndefined();
  });

  it('扩展名不对时同样直接返回失败', async () => {
    const wrong = tempFile('firmware.txt', 'demo');
    const result = await flashFirmware({ file: wrong });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/只支持/);
  });
});
