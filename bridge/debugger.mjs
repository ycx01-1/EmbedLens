import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createLineRelay } from './flasher.mjs';
import { DEFAULT_RTT_PLAN, createRttSession } from './rtt.mjs';
import { decodeRegisterFields, findPeripheral, loadSvd } from './svd.mjs';
import { buildMcuPlan } from './targets.mjs';

/**
 * 调试会话：OpenOCD 负责连探针，GDB（MI 接口）负责读写内核状态。
 * 只做「读现场 + 暂停/继续 + 调用栈」，不强杀进程、不改固件内存；
 * 所有输出都转发给前端，寄存器解读放在前端库里做。
 *
 * 主控/探针参数由 targets.mjs 统一解析：STM32 是首个主控，
 * ESP32 / RP2040 共用同一条 OpenOCD+GDB 路径；自带 GDB 服务的探针
 * （Black Magic Probe）跳过 OpenOCD，直接连探针。
 */
const FAULT_REGISTERS = { cfsr: '0xE000ED28', hfsr: '0xE000ED2C', mmfar: '0xE000ED34', bfar: '0xE000ED38' };
const COMMAND_TIMEOUT_MS = 6000;

function probe(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 4000, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, output: `${stdout ?? ''}${stderr ?? ''}`.trim().split(/\r?\n/).filter(Boolean)[0] ?? '' });
    });
  });
}

export async function detectDebugTools() {
  const openocd = await probe('openocd', ['--version']);
  let gdb = await probe('arm-none-eabi-gdb', ['--version']);
  let gdbCommand = 'arm-none-eabi-gdb';
  if (!gdb.ok) {
    gdb = await probe('gdb', ['--version']);
    gdbCommand = 'gdb';
  }
  return {
    openocd: openocd.ok ? { command: 'openocd', version: openocd.output.slice(0, 120) } : null,
    gdb: gdb.ok ? { command: gdbCommand, version: gdb.output.slice(0, 120) } : null,
  };
}

export function describeDebugTools(tools, { mode = 'openocd' } = {}) {
  // 8051 只有串口 shell，没有 SWD/JTAG，也就没有 OpenOCD/GDB 这套调试工具。
  if (mode === 'serial-isp') {
    return 'STC89C52 使用 USB-TTL 串口 Shell 调试与 stcgal 烧录（无 OpenOCD / GDB）';
  }
  const missing = [];
  // Black Magic Probe 这类探针自带 GDB 服务，不需要 OpenOCD。
  if (mode !== 'gdb-server' && !tools.openocd) {
    missing.push('安装 OpenOCD（需要所选主控的 interface/*.cfg 与 target/*.cfg）');
  }
  if (!tools.gdb) missing.push('安装 arm-none-eabi-gdb（Arm GNU Toolchain 自带）');
  if (missing.length === 0) {
    const openocd = tools.openocd ? `OpenOCD ${tools.openocd.version} · ` : '';
    return `${openocd}${tools.gdb.command} ${tools.gdb.version}`;
  }
  return `调试工具不完整：${missing.join('；')}`;
}

function parseNumber(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return fallback;
}

function hex(value) {
  return `0x${Math.max(0, value).toString(16)}`;
}

/** RTT 配置：地址 / 扫描长度 / 本地端口 / 通道 / OpenOCD telnet 端口。 */
export function resolveRttPlan(config, defaults = {}) {
  const rtt = config && typeof config === 'object' ? config.rtt ?? {} : {};
  const defaultAddress = parseNumber(defaults.address, 0x20000000);
  const defaultSize = parseNumber(defaults.size, 0x2000);
  return {
    address: hex(parseNumber(rtt.address, defaultAddress)),
    size: hex(parseNumber(rtt.size, defaultSize)),
    port: parseNumber(rtt.port, DEFAULT_RTT_PLAN.port),
    channel: parseNumber(rtt.channel, DEFAULT_RTT_PLAN.channel),
    telnetPort: parseNumber(rtt.telnetPort ?? config?.telnetPort, DEFAULT_RTT_PLAN.telnetPort),
  };
}

/**
 * 读取项目里的调试配置。
 * 优先按 target/probe 解析（多主控），旧的 openocdArgs 显式覆盖仍然保留，
 * 保证已有工程不用改配置就能继续调试。返回结构始终包含全部字段，error 非空表示配置有误。
 */
export function resolveDebugPlan(root) {
  const configPath = path.join(root, 'embedlens.debug.json');
  if (!existsSync(configPath)) {
    const plan = buildMcuPlan({});
    return {
      ...plan,
      rtt: resolveRttPlan(null, plan.rttDefaults),
      overridden: false,
      source: `默认（${plan.targetLabel} + ${plan.probeLabel}）`,
    };
  }
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const plan = buildMcuPlan({
      target: config.target,
      probe: config.probe,
      gdbPort: config.gdbPort,
      gdbTarget: config.gdbTarget,
    });
    if (plan.error) {
      return {
        ...plan,
        rtt: resolveRttPlan(config, plan.rttDefaults),
        overridden: false,
        source: 'embedlens.debug.json（主控/探针配置有误）',
      };
    }
    const explicitArgs = Array.isArray(config.openocdArgs) && config.openocdArgs.length > 0
      ? config.openocdArgs.filter((item) => typeof item === 'string')
      : null;
    return {
      ...plan,
      openocdArgs: explicitArgs ?? plan.openocdArgs,
      rtt: resolveRttPlan(config, plan.rttDefaults),
      overridden: Boolean(explicitArgs),
      source: explicitArgs
        ? 'embedlens.debug.json（openocdArgs 手动覆盖）'
        : `embedlens.debug.json · ${plan.targetLabel} + ${plan.probeLabel}`,
    };
  } catch (error) {
    const plan = buildMcuPlan({});
    return {
      ...plan,
      error: `embedlens.debug.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      rtt: resolveRttPlan(null, plan.rttDefaults),
      overridden: false,
      source: 'embedlens.debug.json（解析失败）',
    };
  }
}

/**
 * 把「主控 + 探针」写进项目的 embedlens.debug.json。
 * 旧的 openocdArgs 会被移除：主控/探针已经表达得更明确，保留旧覆盖会让用户改不动。
 */
export function writeDebugTarget(root, { target, probe, gdbPort, gdbTarget } = {}) {
  const plan = buildMcuPlan({ target, probe, gdbPort, gdbTarget });
  if (plan.error) return { plan, error: plan.error };
  const configPath = path.join(root, 'embedlens.debug.json');
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      return {
        plan,
        error: `embedlens.debug.json 不是合法 JSON，先修好再切换主控：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const next = { ...config, target: plan.target, probe: plan.probe };
  delete next.openocdArgs;
  if (Number.isInteger(Number(gdbPort)) && Number(gdbPort) > 0) next.gdbPort = Number(gdbPort);
  if (typeof gdbTarget === 'string' && gdbTarget.trim()) next.gdbTarget = gdbTarget.trim();
  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return {
    error: '',
    plan: {
      ...plan,
      rtt: resolveRttPlan(next, plan.rttDefaults),
      overridden: false,
      source: `embedlens.debug.json · ${plan.targetLabel} + ${plan.probeLabel}`,
    },
  };
}

function splitMiArray(text, key) {
  const marker = `${key}=[`;
  const index = text.indexOf(marker);
  if (index < 0) return null;
  const start = index + marker.length;
  let depth = 1;
  for (let position = start; position < text.length; position += 1) {
    if (text[position] === '[') depth += 1;
    else if (text[position] === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, position);
    }
  }
  return null;
}

/** gdb MI：-data-list-register-names → ["","","r0","r1",...]，索引必须保留。 */
export function parseRegisterNames(line) {
  const inner = splitMiArray(line, 'register-names');
  if (inner === null) return [];
  return Array.from(inner.matchAll(/"((?:[^"\\]|\\.)*)"/g), (match) => match[1]);
}

/** gdb MI：-data-list-register-values x → [{number="0",value="0x..."}] */
export function parseRegisterValues(line) {
  const inner = splitMiArray(line, 'register-values');
  if (inner === null) return [];
  return Array.from(inner.matchAll(/\{number="(\d+)",value="([^"]*)"\}/g), (match) => ({
    number: Number(match[1]),
    value: match[2],
  }));
}

/** gdb MI：-stack-list-frames → stack=[frame={level="0",addr="0x...",func="main",file="...",line="12"}] */
export function parseFrames(line) {
  const frames = [];
  for (const match of line.matchAll(/frame=\{([^}]*)\}/g)) {
    const fields = {};
    for (const pair of match[1].matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) fields[pair[1]] = pair[2];
    frames.push({
      level: Number(fields.level ?? frames.length),
      address: fields.addr ?? '',
      function: fields.func ?? '??',
      file: fields.file ?? fields.fullname ?? '',
      line: fields.line ? Number(fields.line) : undefined,
    });
  }
  return frames;
}

/** gdb MI：^done,value="0x..." */
export function parseMiValue(line) {
  const match = /value="([^"]*)"/.exec(line);
  return match ? match[1] : null;
}

function miFields(body) {
  const fields = {};
  for (const pair of body.matchAll(/([\w-]+)="((?:[^"\\]|\\.)*)"/g)) fields[pair[1]] = pair[2];
  return fields;
}

function toBreakpoint(body) {
  const fields = miFields(body);
  // 未解析到符号的断点：gdb 用 pending="文件:行" 或 addr="<PENDING>" 表示
  const pending = Boolean(fields.pending) || /PENDING/i.test(fields.addr ?? '');
  return {
    id: Number(fields.number ?? 0),
    type: fields.type ?? 'breakpoint',
    enabled: (fields.enabled ?? 'y') === 'y',
    address: /PENDING/i.test(fields.addr ?? '') ? '' : fields.addr ?? '',
    function: fields.func ?? '',
    file: fields.fullname || fields.file || '',
    line: fields.line ? Number(fields.line) : 0,
    hits: Number(fields.times ?? 0),
    pending,
    pendingAt: pending ? (fields.pending || fields['original-location'] || '') : '',
  };
}

/** 一条 bkpt={...} → 断点对象；-break-insert 与 -break-list 共用同一份字段。 */
export function parseBreakpoint(text) {
  const match = /bkpt=\{([^}]*)\}/.exec(String(text ?? ''));
  return match ? toBreakpoint(match[1]) : null;
}

/** gdb MI：-break-list → BreakpointTable={...,body=[bkpt={...},bkpt={...}]} */
export function parseBreakpoints(line) {
  const inner = splitMiArray(String(line ?? ''), 'body');
  if (inner === null) return [];
  return Array.from(inner.matchAll(/bkpt=\{([^}]*)\}/g), (match) => toBreakpoint(match[1]));
}

function miMessage(body, fallback) {
  const match = /msg="((?:[^"\\]|\\.)*)"/.exec(String(body ?? ''));
  return match ? match[1] : fallback;
}

const WATCH_FLAGS = { write: '', read: '-r ', access: '-a ' };
export const WATCH_KINDS = Object.keys(WATCH_FLAGS);
export const STEP_ACTIONS = { next: '-exec-next', step: '-exec-step', finish: '-exec-finish' };

/** 监视点用 gdb 的 -break-watch：读、写、读写三种，表达式原样交给 gdb 求值。 */
export function buildWatchCommand(expression, kind = 'write') {
  const text = String(expression ?? '').trim();
  if (!text) return null;
  const flag = WATCH_FLAGS[kind] ?? '';
  return `-break-watch ${flag}"${text.replace(/"/g, '\\"')}"`;
}

class GdbSession {
  constructor(command, onLog, onEvent = (_event) => {}) {
    this.command = command;
    this.onLog = onLog;
    this.onEvent = onEvent;
    this.child = null;
    this.pending = new Map();
    this.token = 0;
    this.buffer = '';
    this.stoppedReason = '';
  }

  start() {
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, ['-q', '--interpreter=mi2'], { windowsHide: true });
      this.child = child;
      const relay = createLineRelay((line) => this.handleLine(line));
      child.stdout?.on('data', (chunk) => relay.push(chunk));
      child.stderr?.on('data', (chunk) => relay.push(chunk));
      child.on('error', (error) => reject(new Error(`无法启动 ${this.command}：${error.message}`)));
      child.on('close', (code) => {
        relay.flush();
        for (const [, entry] of this.pending) entry.reject(new Error(`gdb 已退出（${code}）`));
        this.pending.clear();
        this.child = null;
      });
      setTimeout(resolve, 300);
    });
  }

  handleLine(line) {
    if (!line.trim()) return;
    if (!line.startsWith('=') && !line.startsWith('~')) this.onLog(line);
    if (line.startsWith('*stopped')) {
      this.stoppedReason = line.includes('reason="') ? /reason="([^"]*)"/.exec(line)?.[1] ?? 'stopped' : 'stopped';
      const breakpointId = /bkptno="(\d+)"/.exec(line)?.[1];
      this.onLog(`目标已暂停：${this.stoppedReason}${breakpointId ? `（断点 ${breakpointId}）` : ''}`);
      this.onEvent({
        kind: 'stopped',
        reason: this.stoppedReason,
        breakpointId: breakpointId ? Number(breakpointId) : null,
        frame: parseFrames(line)[0] ?? null,
      });
    }
    const result = /^(\d*)\^(done|error|running|connected)(?:,(.*))?$/.exec(line);
    if (!result) return;
    const token = result[1];
    const body = result[3] ?? '';
    if (result[2] === 'error') this.onLog(`命令失败：${/msg="([^"]*)"/.exec(body)?.[1] ?? body}`);
    const entry = this.pending.get(token);
    if (!entry) return;
    this.pending.delete(token);
    clearTimeout(entry.timer);
    entry.resolve({ body, state: result[2] });
  }

  send(command, timeoutMs = COMMAND_TIMEOUT_MS) {
    if (!this.child) return Promise.reject(new Error('调试会话未启动'));
    const token = String(++this.token);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(token);
        reject(new Error(`gdb 未在 ${timeoutMs / 1000}s 内响应「${command}」`));
      }, timeoutMs);
      this.pending.set(token, { resolve, reject, timer });
      this.child.stdin?.write(`${token}${command}\n`);
    });
  }

  async connect(gdbTarget) {
    await this.send(`-target-select extended-remote ${gdbTarget}`, 12000);
    await this.send('-gdb-set confirm off');
    await this.send('-interpreter-exec console "monitor halt"', 8000).catch(() => undefined);
    return true;
  }

  /**
   * Black Magic Probe 自带 GDB 服务：连上后要先扫描目标再 attach，
   * 不像 OpenOCD 那样后台已经连好了芯片。
   */
  async attachProbe() {
    const scan = await this.send('-interpreter-exec console "monitor swdp_scan"', 15000);
    if (scan.state === 'error') throw new Error(`探针扫描失败：${miMessage(scan.body, 'monitor swdp_scan 被拒绝')}`);
    const attach = await this.send('-interpreter-exec console "attach 1"', 15000);
    if (attach.state === 'error') throw new Error(`无法附加到目标：${miMessage(attach.body, 'attach 1 被拒绝')}`);
    return true;
  }

  async readRegisters() {
    const names = parseRegisterNames((await this.send('-data-list-register-names')).body);
    const values = parseRegisterValues((await this.send('-data-list-register-values x')).body);
    const registers = {};
    for (const item of values) {
      const name = names[item.number];
      if (name) registers[name] = item.value;
    }
    return registers;
  }

  async readFaultRegisters() {
    const result = {};
    for (const [name, address] of Object.entries(FAULT_REGISTERS)) {
      try {
        const response = await this.send(`-data-evaluate-expression "*(unsigned int*)${address}"`);
        const value = parseMiValue(response.body);
        if (value) result[name] = value;
      } catch {
        // 单个 SCB 寄存器读失败不影响其余现场
      }
    }
    return result;
  }

  stop() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('调试会话已关闭'));
    }
    this.pending.clear();
    this.child?.kill();
    this.child = null;
  }

  /** 断点：gdb 侧的软件断点，插在「文件:行」上，命中会通过 *stopped 事件回到面板。 */
  async listBreakpoints() {
    return parseBreakpoints((await this.send('-break-list')).body);
  }

  async addBreakpoint(location) {
    const response = await this.send(`-break-insert "${location}"`, 10000);
    if (response.state === 'error') throw new Error(miMessage(response.body, `无法在 ${location} 下断点`));
    return parseBreakpoint(response.body);
  }

  async removeBreakpoint(id) {
    const response = await this.send(`-break-delete ${Number(id)}`, 10000);
    if (response.state === 'error') throw new Error(miMessage(response.body, `无法删除断点 ${id}`));
    return this.listBreakpoints();
  }

  async addWatchpoint(expression, kind = 'write') {
    const command = buildWatchCommand(expression, kind);
    if (!command) throw new Error('监视表达式不能为空');
    const response = await this.send(command, 10000);
    if (response.state === 'error') throw new Error(miMessage(response.body, `无法监视「${expression}」`));
    return parseBreakpoint(response.body);
  }

  /** 单步：源码级下一步 / 进入函数 / 跳出当前函数；停下仍走 *stopped → debug.event。 */
  async step(action) {
    const command = STEP_ACTIONS[action];
    if (!command) throw new Error(`不支持的单步动作「${action}」`);
    const response = await this.send(command, 15000);
    if (response.state === 'error') throw new Error(miMessage(response.body, `${action} 失败`));
    return { ok: true, action };
  }

  get alive() {
    return Boolean(this.child);
  }
}

export function createDebugSession({ root, onLog = (_line) => {}, onRtt = (_line) => {}, onEvent = (_event) => {} }) {
  let openocd = null;
  let gdb = null;
  let plan = null;
  let rtt = null;

  return {
    get active() {
      // 自带 GDB 服务的探针没有 OpenOCD 进程，只要求 gdb 还活着。
      return Boolean(gdb?.alive && (plan?.mode === 'gdb-server' || openocd));
    },
    async start({ tools } = {}) {
      if (gdb?.alive) return { ok: true, detail: '调试会话已在运行' };
      plan = resolveDebugPlan(root);
      if (plan.error) return { ok: false, error: plan.error };
      const detected = tools ?? (await detectDebugTools());
      const needsOpenocd = plan.mode !== 'gdb-server';
      if ((needsOpenocd && !detected.openocd) || !detected.gdb) {
        return { ok: false, error: describeDebugTools(detected, { mode: plan.mode }) };
      }

      if (needsOpenocd) {
        onLog(`启动 OpenOCD：openocd ${plan.openocdArgs.join(' ')}`);
        openocd = spawn('openocd', plan.openocdArgs, { windowsHide: true });
        const relay = createLineRelay((line) => onLog(`[openocd] ${line}`));
        openocd.stdout?.on('data', (chunk) => relay.push(chunk));
        openocd.stderr?.on('data', (chunk) => relay.push(chunk));
        openocd.on('error', (error) => onLog(`OpenOCD 启动失败：${error.message}`));
        await new Promise((resolve) => setTimeout(resolve, 1200));
      } else {
        onLog(`探针自带 GDB 服务：直接连接 ${plan.gdbTarget}（不经 OpenOCD）`);
      }

      gdb = new GdbSession(detected.gdb.command, onLog, onEvent);
      try {
        await gdb.start();
        await gdb.connect(plan.gdbTarget);
        if (plan.mode === 'gdb-server') await gdb.attachProbe();
        const via = needsOpenocd ? `OpenOCD :${plan.gdbPort}` : plan.gdbTarget;
        return { ok: true, detail: `已连接 ${detected.gdb.command} ↔ ${via}（${plan.source}）` };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        gdb.stop();
        gdb = null;
        if (openocd) {
          openocd.kill();
          openocd = null;
        }
        return { ok: false, error: `${message}。请确认探针已插好、目标板已上电` };
      }
    },
    async registers() {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      const core = await gdb.readRegisters();
      const fault = await gdb.readFaultRegisters();
      return { registers: { ...core, ...fault }, stoppedReason: gdb.stoppedReason };
    },
    /**
     * 按 SVD 读一个外设的全部寄存器，并按位域解码。
     * 只读 32 位及以内的寄存器；单个寄存器读失败不拖垮整张表。
     */
    async peripheralRegisters(name) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      const loaded = loadSvd(root);
      if (loaded.error) return { error: loaded.error };
      const peripheral = findPeripheral(loaded, String(name ?? ''));
      if (!peripheral) return { error: `SVD 里没有外设「${name}」` };
      const registers = [];
      for (const register of peripheral.registers) {
        const address = `0x${register.address.toString(16)}`;
        if (register.size > 32) {
          registers.push({ name: register.name, address, size: register.size, raw: '', fields: [], note: '暂只读 32 位以内的寄存器' });
          continue;
        }
        try {
          const response = await gdb.send(`-data-evaluate-expression "*(unsigned int*)${address}"`);
          const value = parseMiValue(response.body);
          if (!value) {
            registers.push({ name: register.name, address, size: register.size, raw: '', fields: [], note: '读不到值' });
            continue;
          }
          const decoded = decodeRegisterFields(register, value);
          registers.push({
            name: register.name,
            address,
            size: register.size,
            raw: decoded.raw,
            hex: decoded.hex,
            fields: decoded.fields,
            description: register.description,
          });
        } catch (error) {
          registers.push({
            name: register.name,
            address,
            size: register.size,
            raw: '',
            fields: [],
            note: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        peripheral: {
          name: peripheral.name,
          baseAddress: `0x${peripheral.baseAddress.toString(16)}`,
          description: peripheral.description,
        },
        registers,
      };
    },
    async backtrace() {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      const response = await gdb.send('-stack-list-frames');
      return { frames: parseFrames(response.body) };
    },
    async breakpoints() {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      return { breakpoints: await gdb.listBreakpoints() };
    },
    async addBreakpoint({ file, line } = {}) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      const location = `${file}:${line}`;
      try {
        const added = await gdb.addBreakpoint(location);
        onLog(`已下断点 ${location}${added?.pending ? '（等待加载符号后生效）' : ''}`);
        return { breakpoints: await gdb.listBreakpoints(), added };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    async removeBreakpoint(id) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      try {
        const breakpoints = await gdb.removeBreakpoint(id);
        onLog(`已删除断点 ${id}`);
        return { breakpoints };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    async addWatchpoint({ expression, kind } = {}) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      try {
        const added = await gdb.addWatchpoint(expression, kind);
        onLog(`已监视「${String(expression).trim()}」（${kind ?? 'write'}）`);
        return { breakpoints: await gdb.listBreakpoints(), added };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    async step(action) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      try {
        await gdb.step(action);
        return { ok: true, action };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    async rttStart(options = {}) {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      if (!rtt) rtt = createRttSession({ onLine: onRtt, onLog });
      const merged = { ...(plan?.rtt ?? DEFAULT_RTT_PLAN), ...options };
      const result = await rtt.start(merged);
      if (result.error) return { error: result.error };
      return { ok: true, rtt: result };
    },
    async rttStop() {
      if (!rtt) return { ok: true, rtt: { active: false, address: '', size: '', port: 0, channel: 0, bytes: 0, lines: 0 } };
      await rtt.stop();
      return { ok: true, rtt: rtt.status() };
    },
    async resume() {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      await gdb.send('-exec-continue');
      return { ok: true };
    },
    async halt() {
      if (!gdb?.alive) return { error: '调试会话未启动' };
      await gdb.send('-exec-interrupt').catch(() => undefined);
      return { ok: true };
    },
    stop() {
      void rtt?.stop();
      rtt = null;
      gdb?.stop();
      gdb = null;
      if (openocd) {
        openocd.kill();
        openocd = null;
        onLog('调试会话已停止');
      }
    },
    status() {
      return {
        active: Boolean(gdb?.alive && (plan?.mode === 'gdb-server' || openocd)),
        plan: plan?.source ?? null,
        target: plan?.target ?? null,
        probe: plan?.probe ?? null,
        gdbTarget: plan?.gdbTarget ?? null,
        rtt: rtt?.status() ?? null,
      };
    },
  };
}
