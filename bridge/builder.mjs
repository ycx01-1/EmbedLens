import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createLineRelay } from './flasher.mjs';

/**
 * 面板内编译：探测工具链、读构建配置、执行并把输出切回前端。
 * 错误行会被解析成「文件:行:列」，前端点一下就能跳到源码那一行。
 */
const TOOLS = [
  { id: 'arm-none-eabi-gcc', name: 'arm-none-eabi-gcc', args: ['--version'], install: '安装 Arm GNU Toolchain 并把 bin 目录加入 PATH' },
  { id: 'make', name: 'make', args: ['--version'], install: '安装 make（Windows 可用 MSYS2 或 mingw32-make 后重命名为 make）' },
  { id: 'cmake', name: 'cmake', args: ['--version'], install: '安装 CMake 并加入 PATH' },
  { id: 'ninja', name: 'ninja', args: ['--version'], install: '安装 Ninja 并加入 PATH' },
];
const BUILD_TIMEOUT_MS = 180_000;
const ERROR_LINE = /^\s*(?<file>[A-Za-z]:[\\/][^:]+|[^:\s][^:]*?):(?<line>\d+)(?::(?<column>\d+))?:\s*(?<severity>fatal error|error|warning|note)\s*:\s*(?<message>.+)$/i;

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        output: `${stdout ?? ''}${stderr ?? ''}`.trim().split(/\r?\n/).filter(Boolean).slice(0, 2).join(' | '),
      });
    });
  });
}

export async function detectBuildTools() {
  const found = [];
  for (const tool of TOOLS) {
    const probe = await run(tool.id, tool.args, 4000);
    if (!probe.ok) continue;
    found.push({ id: tool.id, name: tool.name, version: probe.output.slice(0, 120), install: tool.install });
  }
  return found;
}

export function describeBuildTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) {
    return `未找到编译工具。${TOOLS.map((tool) => tool.install).join('；')}`;
  }
  return tools.map((tool) => `${tool.name} · ${tool.version}`).join('；');
}

/** 构建配置：优先 embedlens.build.json，其次 Makefile，最后 CMakeLists。 */
export function resolveBuildPlan(root) {
  const configPath = path.join(root, 'embedlens.build.json');
  if (existsSync(configPath)) {
    let config;
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      return { error: `embedlens.build.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}` };
    }
    if (!config || typeof config.command !== 'string' || !config.command.trim()) {
      return { error: 'embedlens.build.json 里必须写 command，例如 "make"' };
    }
    const args = Array.isArray(config.args) ? config.args.filter((item) => typeof item === 'string') : [];
    return {
      source: 'embedlens.build.json',
      command: config.command.trim(),
      args,
      cwd: typeof config.cwd === 'string' && config.cwd ? path.resolve(root, config.cwd) : root,
    };
  }
  if (existsSync(path.join(root, 'Makefile')) || existsSync(path.join(root, 'makefile'))) {
    return { source: 'Makefile', command: 'make', args: [], cwd: root };
  }
  if (existsSync(path.join(root, 'CMakeLists.txt'))) {
    const buildDirectory = path.join(root, 'build');
    if (!existsSync(buildDirectory)) {
      return { error: '检测到 CMakeLists.txt，但没有 build 目录：先运行 cmake -S . -B build 生成工程' };
    }
    return { source: 'CMakeLists.txt', command: 'cmake', args: ['--build', buildDirectory], cwd: root };
  }
  return {
    error: '未找到构建配置：在项目根目录放 Makefile，或写一个 embedlens.build.json（{"command":"make","args":[]}）',
  };
}

/** 从编译器输出里提取可跳转的问题行。 */
export function parseBuildOutput(lines) {
  const errors = [];
  const warnings = [];
  for (const line of lines) {
    const match = ERROR_LINE.exec(line);
    if (!match?.groups) continue;
    const item = {
      file: match.groups.file.trim(),
      line: Number(match.groups.line),
      column: match.groups.column ? Number(match.groups.column) : undefined,
      message: match.groups.message.trim(),
      severity: match.groups.severity.toLowerCase().includes('warning') ? 'warning' : 'error',
    };
    if (item.severity === 'warning') warnings.push(item);
    else errors.push(item);
  }
  return { errors: errors.slice(0, 50), warnings: warnings.slice(0, 50) };
}

/**
 * 执行一次编译，逐行回传日志并返回结构化结果。
 * 与烧录一致：只用参数数组启动进程，不经过 shell。
 */
export async function runBuild({ root, onLog = (_line) => {} }) {
  const plan = resolveBuildPlan(root);
  if (plan.error) return { ok: false, error: plan.error };
  if (plan.cwd && (!existsSync(plan.cwd) || !statSync(plan.cwd).isDirectory())) {
    return { ok: false, error: `构建目录不存在：${plan.cwd}` };
  }

  onLog(`编译命令：${plan.command} ${plan.args.join(' ')}（${plan.source}）`);
  const startedAt = Date.now();
  const collected = [];
  return await new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const child = spawn(plan.command, plan.args, { cwd: plan.cwd, windowsHide: true });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const parsed = parseBuildOutput(collected);
      resolve({
        ...parsed,
        ...result,
        command: `${plan.command} ${plan.args.join(' ')}`.trim(),
        source: plan.source,
        durationMs: Date.now() - startedAt,
      });
    };
    timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: `编译超过 ${BUILD_TIMEOUT_MS / 1000}s 未结束，已中止` });
    }, BUILD_TIMEOUT_MS);

    const relay = createLineRelay((line) => {
      collected.push(line);
      onLog(line);
    });
    child.stdout?.on('data', (chunk) => relay.push(chunk));
    child.stderr?.on('data', (chunk) => relay.push(chunk));
    child.on('error', (error) => finish({ ok: false, error: `无法启动 ${plan.command}：${error.message}。请确认工具链已安装并在 PATH 中` }));
    child.on('close', (code) => {
      relay.flush();
      finish({ ok: code === 0, exitCode: code, error: code === 0 ? undefined : `编译工具退出码 ${code}` });
    });
  });
}
