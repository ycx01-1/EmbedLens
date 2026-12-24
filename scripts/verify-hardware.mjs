#!/usr/bin/env node
/**
 * EmbedLens 真机自检。
 *
 * 目的：把「文档里的回归清单」变成一条可执行的命令。接上板子后跑：
 *   npm run verify:hardware -- --port COM4 --firmware build/line_car.bin
 *
 * 没有板子时也会跑工具链与配置检查，并把依赖硬件的项目如实标成 SKIP，
 * 不会把「没测」写成「通过」。检查项与 research/milestone-plan.json 的 remaining 对应：
 *   串口/BLE 遥测 → 参数写入确认 → 参数落盘（--persist）→ 烧录 → 调试 → RTT（--rtt）
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDebugSession, detectDebugTools } from '../bridge/debugger.mjs';
import { createLineAssembler, encodeCommandLine } from '../bridge/frame-lines.mjs';
import { detectFlashTools, flashFirmware } from '../bridge/flasher.mjs';
import { SerialLink, listSerialPorts } from '../bridge/transports/serial.mjs';
import { buildMcuPlan } from '../bridge/targets.mjs';

const DEFAULT_TIMEOUT_MS = 6000;

/** 参数里只放一个安全的 kp 值：设备端还有自己的限幅，这里不越权。 */
const TEST_PARAMETER = { kp: 1.2 };

export function parseHardwareArgs(argv) {
  const options = {
    port: '',
    baudRate: 115200,
    firmware: '',
    address: '',
    target: '',
    probe: '',
    timeout: DEFAULT_TIMEOUT_MS,
    persist: false,
    debug: false,
    rtt: false,
    list: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const readValue = () => {
      const value = argv[index + 1];
      index += 1;
      return typeof value === 'string' ? value : '';
    };
    if (argument === '--port' || argument === '-p') options.port = readValue().trim();
    else if (argument === '--baud' || argument === '-b') options.baudRate = Number(readValue()) || 115200;
    else if (argument === '--firmware' || argument === '-f') options.firmware = readValue().trim();
    else if (argument === '--address' || argument === '-a') options.address = readValue().trim();
    else if (argument === '--target' || argument === '-t') options.target = readValue().trim();
    else if (argument === '--probe') options.probe = readValue().trim();
    else if (argument === '--timeout') options.timeout = Math.max(1000, Number(readValue()) || DEFAULT_TIMEOUT_MS);
    else if (argument === '--persist') options.persist = true;
    else if (argument === '--debug') options.debug = true;
    else if (argument === '--rtt') options.rtt = true;
    else if (argument === '--list') options.list = true;
  }
  return options;
}

/**
 * 清单是固定的：每一项写清楚「依赖什么」和「缺什么时给出什么动作」。
 * 脚本会按依赖决定 PASS / FAIL / SKIP，而不是笼统地报一个总数。
 */
export function buildHardwareChecklist(options) {
  const hardware = [];
  hardware.push({
    id: 'serial',
    name: `串口链路（${options.port || '未指定'} · ${options.baudRate} baud）`,
    needs: options.port ? [] : ['--port COM4（或蓝牙串口 COM 号）'],
    action: '接上板子并用设备管理器确认 COM 号；HC-05/06 会显示为「蓝牙链接上的标准串行」',
  });
  hardware.push({
    id: 'telemetry',
    name: '实时遥测帧（embedlens/1 telemetry）',
    needs: ['串口链路'],
    action: '确认固件按行输出 {"protocol":"embedlens/1","type":"telemetry",...}，波特率一致',
  });
  hardware.push({
    id: 'parameter',
    name: '参数写入并收到 parameter.ack',
    needs: ['串口链路'],
    action: '确认固件实现了 parameter.set 并回复 parameter.ack（仓库里的 stm32f103_line_car.c 已实现）',
  });
  hardware.push({
    id: 'persist',
    name: '参数保存到 Flash 并收到 parameter.persisted',
    needs: options.persist ? ['串口链路'] : ['--persist'],
    action: '固件需要实现 parameter.commit → 写入末页 → 回 parameter.persisted；当前仓库固件尚未实现',
  });
  hardware.push({
    id: 'flash',
    name: '烧录固件到真实芯片',
    needs: [
      options.firmware ? null : '--firmware build/line_car.bin',
      '本机 st-flash 或 OpenOCD',
    ].filter(Boolean),
    action: '先 npm run build，再传 --firmware；烧录前架空小车或断开电机电源',
  });
  hardware.push({
    id: 'debug',
    name: '调试探针连接、读寄存器',
    needs: options.debug ? ['OpenOCD + arm-none-eabi-gdb', '探针与目标板'] : ['--debug'],
    action: '装好 OpenOCD 与 Arm GNU Toolchain，确认主控/探针选择正确后加 --debug',
  });
  hardware.push({
    id: 'rtt',
    name: 'RTT 日志通道',
    needs: options.rtt ? ['调试会话', '固件包含 SEGGER RTT 控制块'] : ['--rtt'],
    action: '固件里加入 SEGGER RTT 并 printf；再加 --rtt 验证控制块扫描与日志流',
  });
  return hardware;
}

export function summarizeChecks(results) {
  const summary = { passed: 0, failed: 0, skipped: 0, total: results.length, ok: true };
  for (const result of results) {
    if (result.status === 'PASS') summary.passed += 1;
    else if (result.status === 'FAIL') summary.failed += 1;
    else summary.skipped += 1;
  }
  summary.ok = summary.failed === 0;
  return summary;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 打开串口并收集行；返回 { link, waitFor, close }，waitFor 超时返回 null。 */
async function openSerial(port, baudRate) {
  const queue = [];
  let notify = null;
  const assembler = createLineAssembler({
    onLine: (line) => {
      queue.push(line);
      notify?.();
    },
  });
  const link = new SerialLink(
    { path: port, baudRate },
    {
      onData: (text) => assembler.push(text),
      onClose: () => undefined,
      onError: () => undefined,
    },
  );
  await link.open();

  function waitFor(predicate, timeoutMs) {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const check = () => {
        const index = queue.findIndex((line) => predicate(line));
        if (index >= 0) {
          resolve(queue.splice(index, 1)[0]);
          return true;
        }
        return false;
      };
      if (check()) return;
      const timer = setInterval(() => {
        if (check()) {
          clearInterval(timer);
          clearTimeout(deadline);
          return;
        }
        if (Date.now() - startedAt > timeoutMs) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve(null);
        }
      }, 40);
      const deadline = setTimeout(() => {
        clearInterval(timer);
        resolve(null);
      }, timeoutMs + 200);
      notify = () => {
        if (check()) {
          clearInterval(timer);
          clearTimeout(deadline);
        }
      };
    });
  }

  return { link, queue, waitFor, close: () => link.close() };
}

function parseJsonLine(line) {
  if (!line.trim().startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function report(result) {
  const tag = result.status.padEnd(4, ' ');
  console.log(`  [${tag}] ${result.name}${result.detail ? ` · ${result.detail}` : ''}`);
  if (result.status !== 'PASS' && result.action) console.log(`           → ${result.action}`);
}

async function runChecks(options) {
  const results = [];

  // 1) 主控/探针配置：这是所有后续步骤的基础，解析错误要最先暴露。
  const plan = buildMcuPlan({ target: options.target || undefined, probe: options.probe || undefined });
  if (plan.error) {
    results.push({ id: 'plan', name: '主控/探针配置', status: 'FAIL', detail: plan.error, action: '检查 --target / --probe 的拼写' });
    return { results, plan: null };
  }
  results.push({
    id: 'plan',
    name: '主控/探针配置',
    status: 'PASS',
    detail: `${plan.targetLabel} + ${plan.probeLabel} · ${plan.openocdArgs.join(' ') || '自带 GDB 服务'} · GDB ${plan.gdbTarget} · 默认写入 ${plan.flashAddress}`,
  });

  // 2) 工具链：本机有没有烧录与调试工具。
  const [flashTools, debugTools] = await Promise.all([detectFlashTools(), detectDebugTools()]);
  results.push(
    flashTools.length > 0
      ? { id: 'flash-tools', name: '烧录工具', status: 'PASS', detail: flashTools.map((item) => `${item.name} ${item.version}`.trim()).join(' / ') }
      : {
        id: 'flash-tools',
        name: '烧录工具',
        status: 'FAIL',
        detail: '未找到 st-flash 或 OpenOCD',
        action: '安装 stlink-tools 或 OpenOCD 并加入 PATH；EmbedLens 不会自动下载工具',
      },
  );
  const needsOpenocd = plan.mode !== 'gdb-server';
  const debugReady = Boolean(debugTools.gdb) && (!needsOpenocd || Boolean(debugTools.openocd));
  results.push(
    debugReady
      ? {
        id: 'debug-tools',
        name: '调试工具',
        status: 'PASS',
        detail: `${debugTools.openocd ? `OpenOCD ${debugTools.openocd.version}` : '探针自带 GDB 服务'} · ${debugTools.gdb.command}`,
      }
      : {
        id: 'debug-tools',
        name: '调试工具',
        status: 'FAIL',
        detail: `缺少 ${[needsOpenocd && !debugTools.openocd ? 'OpenOCD' : '', !debugTools.gdb ? 'arm-none-eabi-gdb' : ''].filter(Boolean).join(' / ')}`,
        action: '安装 OpenOCD（含所选主控的 interface/target 配置）与 Arm GNU Toolchain',
      },
  );

  // 3) 串口与遥测：没有 --port 就如实 SKIP。
  if (!options.port) {
    results.push({ id: 'serial', name: '串口链路', status: 'SKIP', detail: '未指定 --port', action: '接上板子后加 --port COM4（蓝牙串口同样填 COM 号）' });
    results.push({ id: 'telemetry', name: '实时遥测帧', status: 'SKIP', detail: '依赖串口链路', action: '先让串口步骤通过' });
    results.push({ id: 'parameter', name: '参数写入确认', status: 'SKIP', detail: '依赖串口链路', action: '先让串口步骤通过' });
    results.push({ id: 'persist', name: '参数保存到 Flash', status: 'SKIP', detail: '依赖串口链路', action: '先让串口步骤通过' });
  } else {
    const ports = await listSerialPorts();
    const found = ports.find((item) => item.path.toLowerCase() === options.port.toLowerCase());
    let serial = null;
    try {
      serial = await openSerial(options.port, options.baudRate);
      results.push({
        id: 'serial',
        name: '串口链路',
        status: 'PASS',
        detail: `${options.port} · ${options.baudRate} baud${found ? ` · ${found.hint}` : '（端口列表里没找到这个名字，仍按指定路径打开了）'}`,
      });
    } catch (error) {
      results.push({
        id: 'serial',
        name: '串口链路',
        status: 'FAIL',
        detail: error instanceof Error ? error.message : String(error),
        action: `确认 ${options.port} 没被串口助手占用，且设备已上电`,
      });
      results.push({ id: 'telemetry', name: '实时遥测帧', status: 'SKIP', detail: '串口未打开', action: '先修好串口链路' });
      results.push({ id: 'parameter', name: '参数写入确认', status: 'SKIP', detail: '串口未打开', action: '先修好串口链路' });
      results.push({ id: 'persist', name: '参数保存到 Flash', status: 'SKIP', detail: '串口未打开', action: '先修好串口链路' });
    }

    if (serial) {
      const frameLine = await serial.waitFor((line) => {
        const parsed = parseJsonLine(line);
        return Boolean(parsed && parsed.protocol === 'embedlens/1' && parsed.type === 'telemetry');
      }, options.timeout);
      if (frameLine) {
        const frame = parseJsonLine(frameLine);
        results.push({
          id: 'telemetry',
          name: '实时遥测帧',
          status: 'PASS',
          detail: `${frame.deviceId ?? '未知设备'} · ${Object.keys(frame.signals ?? {}).length} 个信号 · ${Object.keys(frame.parameters ?? {}).length} 个参数`,
        });
      } else {
        results.push({
          id: 'telemetry',
          name: '实时遥测帧',
          status: 'FAIL',
          detail: `${options.timeout / 1000}s 内没有收到 embedlens/1 遥测帧`,
          action: '检查波特率、固件是否按行输出遥测 JSON，以及 TX/RX 是否接反',
        });
      }

      const requestId = `hw-${Date.now().toString(36)}`;
      await serial.link.write(encodeCommandLine({ protocol: 'embedlens/1', type: 'parameter.set', requestId, payload: TEST_PARAMETER }));
      const ackLine = await serial.waitFor((line) => {
        const parsed = parseJsonLine(line);
        return Boolean(parsed && parsed.type === 'parameter.ack' && parsed.requestId === requestId);
      }, options.timeout);
      if (ackLine) {
        const ack = parseJsonLine(ackLine);
        const kept = Object.keys(TEST_PARAMETER).filter((key) => ack.applied && key in ack.applied);
        results.push(
          kept.length > 0
            ? { id: 'parameter', name: '参数写入确认', status: 'PASS', detail: `applied ${JSON.stringify(ack.applied)} · 拒绝 ${Array.isArray(ack.rejected) ? ack.rejected.length : 0} 项` }
            : { id: 'parameter', name: '参数写入确认', status: 'FAIL', detail: `device 没有接受测试参数：${JSON.stringify(ack)}`, action: '确认固件里的参数名与面板一致（kp/ki/kd/targetSpeed）' },
        );
      } else {
        results.push({
          id: 'parameter',
          name: '参数写入确认',
          status: 'FAIL',
          detail: `${options.timeout / 1000}s 内没有收到匹配 requestId 的 parameter.ack`,
          action: '固件必须回 parameter.ack，否则面板无法知道真实生效值',
        });
      }

      if (options.persist) {
        const commitId = `hw-commit-${Date.now().toString(36)}`;
        await serial.link.write(encodeCommandLine({ protocol: 'embedlens/1', type: 'parameter.commit', requestId: commitId, payload: TEST_PARAMETER }));
        const persistedLine = await serial.waitFor((line) => {
          const parsed = parseJsonLine(line);
          return Boolean(parsed && parsed.type === 'parameter.persisted' && parsed.requestId === commitId);
        }, options.timeout);
        results.push(
          persistedLine
            ? { id: 'persist', name: '参数保存到 Flash', status: 'PASS', detail: persistedLine.slice(0, 160) }
            : {
              id: 'persist',
              name: '参数保存到 Flash',
              status: 'FAIL',
              detail: `${options.timeout / 1000}s 内没有收到 parameter.persisted`,
              action: '固件需要实现 parameter.commit → Flash 末页写入 → 回 parameter.persisted（仓库固件尚未实现）',
            },
        );
      } else {
        results.push({ id: 'persist', name: '参数保存到 Flash', status: 'SKIP', detail: '加 --persist 才会测试', action: '确认固件支持 parameter.commit 后加 --persist' });
      }

      await serial.close();
    }
  }

  // 4) 烧录：有固件、有工具、有探针才真正执行。
  if (!options.firmware) {
    results.push({ id: 'flash', name: '烧录固件', status: 'SKIP', detail: '未指定 --firmware', action: '先编译，再传 --firmware build/line_car.bin' });
  } else if (flashTools.length === 0) {
    results.push({ id: 'flash', name: '烧录固件', status: 'SKIP', detail: '本机没有烧录工具', action: '装好 st-flash 或 OpenOCD 后重跑' });
  } else {
    const outcome = await flashFirmware({
      file: options.firmware,
      address: options.address || plan.flashAddress,
      target: plan.target,
      probe: plan.probe,
      tool: flashTools[0].id,
      onLog: (line) => console.log(`           ${line}`),
    });
    results.push(
      outcome.ok
        ? { id: 'flash', name: '烧录固件', status: 'PASS', detail: `${outcome.tool} · ${((outcome.durationMs ?? 0) / 1000).toFixed(1)}s · ${outcome.command}` }
        : { id: 'flash', name: '烧录固件', status: 'FAIL', detail: outcome.error ?? '未知原因', action: '检查探针接线与目标板供电，确认固件文件与主控匹配' },
    );
  }

  // 5) 调试：只有显式 --debug 才启动会话，避免默认把探针抢走。
  if (!options.debug) {
    results.push({ id: 'debug', name: '调试探针连接', status: 'SKIP', detail: '加 --debug 才会启动', action: '确认主控/探针后加 --debug' });
    results.push({ id: 'rtt', name: 'RTT 日志通道', status: 'SKIP', detail: '加 --rtt 才会启动', action: '固件加入 SEGGER RTT 后加 --rtt' });
  } else if (!debugReady) {
    results.push({ id: 'debug', name: '调试探针连接', status: 'SKIP', detail: '调试工具不完整', action: '装好 OpenOCD 与 arm-none-eabi-gdb' });
    results.push({ id: 'rtt', name: 'RTT 日志通道', status: 'SKIP', detail: '调试工具不完整', action: '装好工具后再试' });
  } else {
    const session = createDebugSession({ root: process.cwd(), onLog: (line) => console.log(`           [debug] ${line}`) });
    const started = await session.start({ tools: debugTools });
    if (!started.ok) {
      results.push({ id: 'debug', name: '调试探针连接', status: 'FAIL', detail: started.error, action: '确认探针插好、目标板上电，且主控/探针参数匹配' });
      results.push({ id: 'rtt', name: 'RTT 日志通道', status: 'SKIP', detail: '调试会话未启动', action: '先修好调试连接' });
    } else {
      const scene = await session.registers();
      const registers = scene.registers ?? {};
      results.push(
        !scene.error && Object.keys(registers).length > 0
          ? { id: 'debug', name: '调试探针连接', status: 'PASS', detail: `${started.detail} · 读到 ${Object.keys(registers).length} 个寄存器` }
          : { id: 'debug', name: '调试探针连接', status: 'FAIL', detail: scene.error ?? '没有读到寄存器', action: '确认目标芯片处于可暂停状态，符号文件与固件一致' },
      );

      if (options.rtt) {
        const rtt = await session.rttStart({});
        if (rtt.error) {
          results.push({ id: 'rtt', name: 'RTT 日志通道', status: 'FAIL', detail: rtt.error, action: '确认固件包含 SEGGER RTT 控制块，必要时在 embedlens.debug.json 调整 rtt.address/size' });
        } else {
          await delay(1500);
          const status = session.status().rtt;
          results.push({
            id: 'rtt',
            name: 'RTT 日志通道',
            status: status && status.lines > 0 ? 'PASS' : 'FAIL',
            detail: status ? `${status.lines} 行 / ${status.bytes} 字节 · 通道 ${status.channel}` : '没有拿到 RTT 状态',
            action: status && status.lines > 0 ? undefined : 'RTT 已连上但没收到数据：确认固件用 SEGGER_RTT_printf 输出并调用了 SEGGER_RTT_Init',
          });
        }
        await session.rttStop();
      } else {
        results.push({ id: 'rtt', name: 'RTT 日志通道', status: 'SKIP', detail: '加 --rtt 才会启动', action: '固件加入 SEGGER RTT 后加 --rtt' });
      }
      session.stop();
    }
  }

  return { results, plan };
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseHardwareArgs(argv);
  console.log('EmbedLens 真机自检\n');
  if (options.list) {
    const checklist = buildHardwareChecklist(options);
    console.log('回归清单（接上板子后用 --port / --firmware / --debug / --rtt 逐项打开）：');
    for (const item of checklist) {
      console.log(`  - ${item.id.padEnd(10, ' ')} ${item.name}`);
      if (item.needs.length > 0) console.log(`      需要：${item.needs.join('、')}`);
      console.log(`      未通过时：${item.action}`);
    }
    console.log('\n没有硬件时，直接运行本命令也会检查主控配置与工具链，并把依赖硬件的项标成 SKIP。');
    return { results: [], summary: { passed: 0, failed: 0, skipped: 0, total: 0, ok: true } };
  }

  const { results } = await runChecks(options);
  console.log('检查结果：');
  for (const result of results) report(result);
  const summary = summarizeChecks(results);
  console.log(`\n汇总：PASS ${summary.passed} · FAIL ${summary.failed} · SKIP ${summary.skipped}`);
  if (summary.failed > 0) {
    console.log('有检查项失败：按上面的箭头逐项处理；未接硬件时工具链失败属于预期。');
  } else if (summary.skipped > 0) {
    console.log('没有失败项，但仍有 SKIP：这些项目前没有任何证据，不要当作已验证。');
  }
  // SKIP 记为未验证，只有 FAIL 影响退出码，便于把命令接进 CI 或脚本。
  return { results, summary };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath === thisPath) {
  main()
    .then(({ summary }) => {
      process.exitCode = summary.ok ? 0 : 1;
    })
    .catch((error) => {
      console.error(`真机自检异常退出：${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    });
}

export { runChecks };
