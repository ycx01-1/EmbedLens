import { execFile, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildMcuPlan } from './targets.mjs';

/** Windows 上 stcgal 常装在用户 Python Scripts 里而不在 PATH，先找已知位置再退回裸命令。 */
function resolveStcgal() {
  if (process.platform === 'win32') {
    const candidates = [
      process.env.APPDATA && path.join(process.env.APPDATA, 'Python', 'Python312', 'Scripts', 'stcgal.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'Scripts', 'stcgal.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'stcgal';
}

/**
 * 烧录工具探测与调用。
 * 只接受明确的工具 id 与参数数组，避免把用户输入拼进 shell 命令。
 * OpenOCD 的 interface/target 配置由主控与探针决定，st-flash 只适用于 STM32，
 * stcgal 负责 STC89C52 经 CH340 USB-TTL 的 ISP 烧录。
 */
const TOOLS = [
  {
    id: 'st-flash',
    name: 'st-flash（stlink-tools）',
    command: 'st-flash',
    versionArgs: ['--version'],
    families: ['stm32'],
    install: '安装 stlink-tools（Windows 可用 STM32CubeProgrammer 或 stlink 官方包），并把 st-flash 加入 PATH',
    buildArgs: (file, address) => ['write', file, address],
  },
  {
    id: 'openocd',
    name: 'OpenOCD',
    command: 'openocd',
    versionArgs: ['--version'],
    families: ['stm32', 'esp', 'rp'],
    install: '安装 OpenOCD，并确保所选主控的 interface/*.cfg 与 target/*.cfg 可用',
    buildArgs: (file, address, plan) => [
      ...plan.openocdArgs,
      '-c', `program ${file} ${address} verify reset exit`,
    ],
  },
  {
    id: 'stcgal',
    name: 'stcgal（STC ISP）',
    command: 'stcgal',
    resolve: resolveStcgal,
    versionArgs: ['--help'],
    families: ['mcs51'],
    install: '安装 stcgal 1.10（pip install stcgal），并把 Scripts 目录加入 PATH',
    buildArgs: (file, _address, _plan, options = {}) => {
      const port = typeof options.port === 'string' && options.port.trim()
        ? options.port.trim()
        : (typeof options.gdbTarget === 'string' ? options.gdbTarget.trim() : '');
      return ['-P', 'auto', '-p', port, file];
    },
  },
];

const FLASH_TIMEOUT_MS = 120000;

/**
 * 把子进程输出切成整行。
 * Windows 控制台工具通常按 GBK 输出，遇到中文路径时若按 UTF-8 解码会变成乱码，
 * 因此这里的解码器按平台选择；不是中文 Windows 的工具输出基本是 ASCII，两种解码都一致。
 */
export function createLineRelay(onLine) {  let decoder;
  try {
    decoder = new TextDecoder(process.platform === 'win32' ? 'gbk' : 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  let buffer = '';
  const emit = (text) => {
    const line = text.trim();
    if (line) onLine(line);
  };
  return {
    push(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) emit(line);
    },
    flush() {
      buffer += decoder.decode();
      if (buffer.trim()) emit(buffer);
      buffer = '';
    },
  };
}

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        output: `${stdout ?? ''}${stderr ?? ''}`.trim().split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | '),
      });
    });
  });
}

/** 探测本机可用的烧录工具；找不到时返回空数组与安装提示。 */
export async function detectFlashTools() {
  const results = [];
  for (const tool of TOOLS) {
    const command = tool.resolve ? tool.resolve() : tool.command;
    const probe = await run(command, tool.versionArgs, 4000);
    if (!probe.ok) continue;
    results.push({
      id: tool.id,
      name: tool.name,
      path: command,
      version: probe.output.slice(0, 120),
      install: tool.install,
      families: tool.families,
    });
  }
  return results;
}

export function validateFlashFile(file) {
  if (typeof file !== 'string' || !file.trim()) return '请填写固件文件路径（.bin / .hex / .elf）';
  const target = path.resolve(file.trim());
  if (!/\.(bin|hex|elf)$/i.test(target)) return '只支持 .bin / .hex / .elf 固件';
  if (!existsSync(target)) return `找不到固件文件：${target}`;
  let size = 0;
  try {
    size = statSync(target).size;
  } catch {
    return `无法读取固件文件：${target}`;
  }
  if (size === 0) return '固件文件为空';
  if (size > 8 * 1024 * 1024) return '固件超过 8 MB，请确认是不是选错了文件';
  return null;
}

export function buildFlashCommand(toolId, file, address, options = {}) {
  const tool = TOOLS.find((item) => item.id === toolId);
  if (!tool) return null;
  const plan = buildMcuPlan({ target: options.target, probe: options.probe, gdbPort: options.gdbPort, gdbTarget: options.gdbTarget });
  if (plan.error) return { command: null, args: [], address: '', plan, error: plan.error };
  if (!tool.families.includes(plan.family)) {
    return { command: null, args: [], address: '', plan, error: `${tool.name} 不支持 ${plan.targetLabel}，请换用支持该主控的烧录工具` };
  }
  if (tool.id === 'openocd' && plan.mode === 'gdb-server') {
    return { command: null, args: [], address: '', plan, error: `${plan.probeLabel} 不能用于 OpenOCD 烧录，请换探针或改用其它烧录工具` };
  }
  if (tool.id === 'stcgal') {
    const port = typeof options.port === 'string' && options.port.trim()
      ? options.port.trim()
      : (typeof options.gdbTarget === 'string' ? options.gdbTarget.trim() : '');
    if (!/^COM\d+$/i.test(port) && !/^\/dev\//.test(port)) {
      return { command: null, args: [], address: '', plan, error: 'stcgal 需要 CH340 串口（例如 COM5），请在烧录面板填写端口' };
    }
  }
  const base = address && String(address).trim() ? String(address).trim() : plan.flashAddress;
  const command = tool.resolve ? tool.resolve() : tool.command;
  return { command, args: tool.buildArgs(path.resolve(file), base, plan, options), plan, address: base, error: '' };
}

export function describeFlashTools(tools, options = {}) {
  if (!Array.isArray(tools) || tools.length === 0) {
    return `未找到烧录工具。${TOOLS.map((tool) => tool.install).join('；')}`;
  }
  const plan = buildMcuPlan({ target: options.target, probe: options.probe });
  const list = tools.map((tool) => `${tool.name} · ${tool.path}`).join('；');
  if (plan.error) return list;
  return `${list} · 当前主控 ${plan.targetLabel} · 默认写入 ${plan.flashAddress}`;
}

/**
 * 执行烧录，逐行回调日志。
 * 返回结构固定为 { ok, tool, exitCode, durationMs, command }，方便前端直接展示。
 */
export async function flashFirmware({ file, address = '', tool = '', target = '', probe = '', port = '', onLog = (_line) => {} }) {
  const problem = validateFlashFile(file);
  if (problem) return { ok: false, error: problem };
  const detection = await detectFlashTools();
  if (detection.length === 0) {
    return { ok: false, error: describeFlashTools(detection, { target, probe }) };
  }
  const plan = buildMcuPlan({ target, probe });
  const preferred = tool || (plan.family === 'mcs51' ? 'stcgal' : 'st-flash');
  const chosen = detection.find((item) => item.id === preferred && item.families.includes(plan.family))
    ?? detection.find((item) => item.families.includes(plan.family))
    ?? detection.find((item) => item.id === preferred)
    ?? detection[0];
  const command = buildFlashCommand(chosen.id, file, address, { target, probe, port });
  if (!command) return { ok: false, error: `不支持的烧录工具：${chosen.id}` };
  if (command.error) return { ok: false, error: command.error };

  onLog(`准备烧录：${command.command} ${command.args.join(' ')}`);
  const startedAt = Date.now();
  return await new Promise((resolve) => {
    const child = spawn(command.command, command.args, { windowsHide: true });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...result,
        tool: chosen.id,
        address: command.address,
        target: command.plan?.target ?? null,
        durationMs: Date.now() - startedAt,
        command: `${command.command} ${command.args.join(' ')}`,
      });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: `烧录超过 ${FLASH_TIMEOUT_MS / 1000}s 未完成，已中止` });
    }, FLASH_TIMEOUT_MS);

    const stdoutRelay = createLineRelay(onLog);
    const stderrRelay = createLineRelay(onLog);
    child.stdout?.on('data', (chunk) => stdoutRelay.push(chunk));
    child.stderr?.on('data', (chunk) => stderrRelay.push(chunk));
    child.on('error', (error) => finish({ ok: false, error: `无法启动 ${command.command}：${error.message}` }));
    child.on('close', (code) => {
      stdoutRelay.flush();
      stderrRelay.flush();
      finish({ ok: code === 0, exitCode: code, error: code === 0 ? undefined : `烧录工具退出码 ${code}` });
    });
  });
}
