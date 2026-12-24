/**
 * 主控与探针注册表。
 *
 * EmbedLens 以 STM32 为首个主控，但调试/烧录参数（OpenOCD 的 interface/target 配置、
 * GDB 端口、Flash 基地址、RTT 扫描窗口）不该写死在代码里。这里把「选哪个主控 + 哪个探针」
 * 翻译成一组明确的参数，新增主控只要加一条记录，桥与面板都不用改。
 *
 * 说明：这里的地址来自各厂公开的内存映射，但只在 STM32F1 上做过设计核对；
 * 其它主控未在真实板卡上验证，面板会把「配置解析」与「实机连通」分开说明。
 */
export const MCU_TARGETS = [
  {
    id: 'stm32f1',
    label: 'STM32F1（F103 循迹小车）',
    family: 'stm32',
    targetCfg: 'target/stm32f1x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x5000,
    aliases: ['stm32f103', 'stm32f10x', 'f103', 'stm32f1'],
  },
  {
    id: 'stm32f4',
    label: 'STM32F4（F407 等）',
    family: 'stm32',
    targetCfg: 'target/stm32f4x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x20000,
    aliases: ['stm32f407', 'stm32f405', 'f407', 'stm32f4'],
  },
  {
    id: 'stm32g0',
    label: 'STM32G0',
    family: 'stm32',
    targetCfg: 'target/stm32g0x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x9000,
    aliases: ['stm32g030', 'stm32g071', 'stm32g0'],
  },
  {
    id: 'stm32g4',
    label: 'STM32G4',
    family: 'stm32',
    targetCfg: 'target/stm32g4x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x20000,
    aliases: ['stm32g431', 'stm32g474', 'stm32g4'],
  },
  {
    id: 'stm32l4',
    label: 'STM32L4（低功耗）',
    family: 'stm32',
    targetCfg: 'target/stm32l4x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x18000,
    aliases: ['stm32l431', 'stm32l476', 'stm32l4'],
  },
  {
    id: 'stm32h7',
    label: 'STM32H7（双核大 RAM）',
    family: 'stm32',
    targetCfg: 'target/stm32h7x.cfg',
    flashAddress: '0x08000000',
    ramBase: 0x20000000,
    ramSize: 0x20000,
    aliases: ['stm32h743', 'stm32h750', 'stm32h7'],
  },
  {
    id: 'esp32',
    label: 'ESP32（经典，XTensa）',
    family: 'esp',
    targetCfg: 'target/esp32.cfg',
    flashAddress: '0x10000',
    ramBase: 0x3ffb0000,
    ramSize: 0x40000,
    aliases: ['esp32wroom', 'esp32dev'],
  },
  {
    id: 'esp32s3',
    label: 'ESP32-S3（USB-JTAG）',
    family: 'esp',
    targetCfg: 'target/esp32s3.cfg',
    flashAddress: '0x0',
    ramBase: 0x3fc88000,
    ramSize: 0x40000,
    aliases: ['esp32s3'],
  },
  {
    id: 'esp32c3',
    label: 'ESP32-C3（RISC-V）',
    family: 'esp',
    targetCfg: 'target/esp32c3.cfg',
    flashAddress: '0x0',
    ramBase: 0x3fc80000,
    ramSize: 0x40000,
    aliases: ['esp32c3'],
  },
  {
    id: 'rp2040',
    label: 'RP2040（Pico）',
    family: 'rp',
    targetCfg: 'target/rp2040.cfg',
    flashAddress: '0x10000000',
    ramBase: 0x20000000,
    ramSize: 0x42000,
    aliases: ['raspberrypi', 'pico', 'rp2040'],
  },
  {
    id: 'stc89c52',
    label: 'STC89C52（mcu51 / AI51 Shell）',
    family: 'mcs51',
    targetCfg: null,
    flashAddress: '0x0000',
    ramBase: 0x00,
    ramSize: 0x100,
    aliases: ['stc89c52rc', 'stc89c52', 'stc89c51', 'ai51', 'mcu51', '8051'],
  },
];

/**
 * 探针注册表。
 * mode=openocd：由桥拉起 OpenOCD，再让 gdb 连 OpenOCD 的 GDB 端口。
 * mode=gdb-server：探针自带 GDB 服务（例如 Black Magic Probe 的串口），桥只连 gdb。
 */
export const DEBUG_PROBES = [
  {
    id: 'stlink',
    label: 'ST-Link',
    interfaceCfg: 'interface/stlink.cfg',
    families: ['stm32'],
    gdbPort: 3333,
    mode: 'openocd',
  },
  {
    id: 'cmsis-dap',
    label: 'CMSIS-DAP',
    interfaceCfg: 'interface/cmsis-dap.cfg',
    families: ['stm32', 'rp', 'esp'],
    gdbPort: 3333,
    mode: 'openocd',
  },
  {
    id: 'jlink',
    label: 'J-Link',
    interfaceCfg: 'interface/jlink.cfg',
    families: ['stm32', 'rp', 'esp'],
    gdbPort: 3333,
    mode: 'openocd',
  },
  {
    id: 'esp-prog',
    label: 'ESP-Prog（FTDI）',
    interfaceCfg: 'interface/ftdi/esp32_devkitj_v1.cfg',
    families: ['esp'],
    gdbPort: 3333,
    mode: 'openocd',
  },
  {
    id: 'esp-usb-jtag',
    label: 'ESP32 内置 USB-JTAG',
    interfaceCfg: 'interface/esp_usb_jtag.cfg',
    families: ['esp'],
    gdbPort: 3333,
    mode: 'openocd',
  },
  {
    id: 'blackmagic',
    label: 'Black Magic Probe（自带 GDB 服务）',
    interfaceCfg: null,
    families: ['stm32', 'rp', 'esp'],
    gdbPort: null,
    mode: 'gdb-server',
  },
  {
    id: 'stcgal',
    label: 'stcgal（CH340 USB-TTL / ISP 串口）',
    interfaceCfg: null,
    families: ['mcs51'],
    gdbPort: null,
    mode: 'serial-isp',
  },
];

const DEFAULT_TARGET = 'stm32f1';
const GDB_PORT_FALLBACK = 3333;
const RTT_WINDOW_BYTES = 0x2000;

function normalizeKey(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function publicTarget(target) {
  return {
    id: target.id,
    label: target.label,
    family: target.family,
    flashAddress: target.flashAddress,
    // 面板换主控时用这个默认探针，避免选中第一个恰好兼容但很少用的探针。
    defaultProbe: defaultProbeFor(target)?.id ?? '',
  };
}

function publicProbe(probe) {
  return {
    id: probe.id,
    label: probe.label,
    families: probe.families,
    mode: probe.mode,
  };
}

export function listMcuTargets() {
  return MCU_TARGETS.map(publicTarget);
}

export function listDebugProbes() {
  return DEBUG_PROBES.map(publicProbe);
}

/** 认 id、别名，也认 `STM32F103C8T6` 这种整型号前缀。 */
export function findMcuTarget(name) {
  if (name === undefined || name === null || String(name).trim() === '') {
    return MCU_TARGETS.find((target) => target.id === DEFAULT_TARGET) ?? null;
  }
  const key = normalizeKey(name);
  const exact = MCU_TARGETS.find((target) => [target.id, ...(target.aliases ?? [])].some((alias) => normalizeKey(alias) === key));
  if (exact) return exact;
  return MCU_TARGETS.find((target) => [target.id, ...(target.aliases ?? [])].some((alias) => key.length >= 4 && key.startsWith(normalizeKey(alias)))) ?? null;
}

export function findDebugProbe(name) {
  const key = normalizeKey(name);
  if (!key) return null;
  return DEBUG_PROBES.find((probe) => normalizeKey(probe.id) === key) ?? null;
}

/** 没指定探针时按主控家族给个最常用默认值。 */
export function defaultProbeFor(target) {
  if (!target) return DEBUG_PROBES[0];
  if (target.family === 'mcs51') return DEBUG_PROBES.find((probe) => probe.id === 'stcgal') ?? DEBUG_PROBES[0];
  if (target.family === 'esp') return DEBUG_PROBES.find((probe) => probe.id === 'esp-usb-jtag') ?? DEBUG_PROBES[0];
  if (target.family === 'rp') return DEBUG_PROBES.find((probe) => probe.id === 'cmsis-dap') ?? DEBUG_PROBES[0];
  return DEBUG_PROBES[0];
}

function hex(value) {
  return `0x${Math.max(0, value).toString(16)}`;
}

function emptyPlan(error) {
  return {
    error,
    target: '',
    targetLabel: '',
    family: '',
    probe: '',
    probeLabel: '',
    mode: 'openocd',
    openocdArgs: [],
    gdbPort: GDB_PORT_FALLBACK,
    gdbTarget: '',
    flashAddress: '',
    rttDefaults: { address: '0x20000000', size: '0x2000' },
  };
}

/**
 * 把「主控 + 探针」算成一份可执行计划。
 * 所有字段始终存在，失败时用 error 说明原因，调用方不必区分两套形状。
 *
 * @param {{ target?: string, probe?: string, gdbPort?: number|string, gdbTarget?: string }} [options]
 */
export function buildMcuPlan({ target = DEFAULT_TARGET, probe, gdbPort, gdbTarget } = {}) {
  const mcu = findMcuTarget(target);
  if (!mcu) {
    return emptyPlan(`不认识的主控「${target}」，可选：${MCU_TARGETS.map((item) => item.id).join(' / ')}`);
  }
  const chosenProbe = probe ? findDebugProbe(probe) : defaultProbeFor(mcu);
  if (!chosenProbe) {
    return emptyPlan(`不认识的探针「${probe}」，可选：${DEBUG_PROBES.map((item) => item.id).join(' / ')}`);
  }
  if (!chosenProbe.families.includes(mcu.family)) {
    return emptyPlan(`探针「${chosenProbe.label}」不支持 ${mcu.label}（支持家族：${chosenProbe.families.join(' / ')}）`);
  }

  const explicitTarget = typeof gdbTarget === 'string' && gdbTarget.trim() ? gdbTarget.trim() : '';
  if (chosenProbe.mode === 'gdb-server' && !explicitTarget) {
    return emptyPlan(`${chosenProbe.label} 自带 GDB 服务，请填写它对应的串口或地址（例如 COM5 或 127.0.0.1:2000）`);
  }
  // 8051 经 USB-TTL 烧录 + 串口 shell 调试，不走 OpenOCD / GDB / RTT。
  if (chosenProbe.mode === 'serial-isp') {
    return {
      error: '',
      target: mcu.id,
      targetLabel: mcu.label,
      family: mcu.family,
      probe: chosenProbe.id,
      probeLabel: chosenProbe.label,
      mode: chosenProbe.mode,
      openocdArgs: [],
      gdbPort: 0,
      gdbTarget: explicitTarget,
      flashAddress: mcu.flashAddress,
      rttDefaults: { address: hex(mcu.ramBase), size: hex(mcu.ramSize) },
    };
  }

  const port = Number.isInteger(Number(gdbPort)) && Number(gdbPort) > 0
    ? Number(gdbPort)
    : chosenProbe.gdbPort ?? GDB_PORT_FALLBACK;

  const openocdArgs = chosenProbe.interfaceCfg
    ? ['-f', chosenProbe.interfaceCfg, '-f', mcu.targetCfg]
    : [];

  return {
    error: '',
    target: mcu.id,
    targetLabel: mcu.label,
    family: mcu.family,
    probe: chosenProbe.id,
    probeLabel: chosenProbe.label,
    mode: chosenProbe.mode,
    openocdArgs,
    gdbPort: port,
    gdbTarget: explicitTarget || `localhost:${port}`,
    flashAddress: mcu.flashAddress,
    rttDefaults: {
      address: hex(mcu.ramBase),
      size: hex(Math.min(mcu.ramSize, RTT_WINDOW_BYTES)),
    },
  };
}

export { DEFAULT_TARGET, GDB_PORT_FALLBACK };
