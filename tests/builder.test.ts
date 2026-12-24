import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBuildOutput, resolveBuildPlan, runBuild } from '../bridge/builder.mjs';

const directories: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-build-'));
  directories.push(root);
  return root;
}

function writeConfig(root: string, config: Record<string, unknown>): void {
  writeFileSync(path.join(root, 'embedlens.build.json'), JSON.stringify(config));
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('构建配置解析', () => {
  it('优先使用 embedlens.build.json', () => {
    const root = tempRoot();
    writeConfig(root, { command: 'make', args: ['all'], cwd: '.' });
    const plan = resolveBuildPlan(root);
    expect(plan.source).toBe('embedlens.build.json');
    expect(plan.command).toBe('make');
    expect(plan.args).toEqual(['all']);
    expect(plan.cwd).toBe(root);
  });

  it('配置写坏时给出可读原因', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.build.json'), '{oops');
    expect(resolveBuildPlan(root).error).toMatch(/不是合法 JSON/);
    writeConfig(root, { args: [] });
    expect(resolveBuildPlan(root).error).toMatch(/必须写 command/);
  });

  it('没有配置但有 Makefile 时走 make', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'Makefile'), 'all:\n\t@echo hi\n');
    const plan = resolveBuildPlan(root);
    expect(plan.command).toBe('make');
    expect(plan.source).toBe('Makefile');
  });

  it('CMake 缺少 build 目录时提示先生成工程', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'CMakeLists.txt'), 'project(demo)\n');
    expect(resolveBuildPlan(root).error).toMatch(/build 目录/);
    mkdirSync(path.join(root, 'build'));
    const plan = resolveBuildPlan(root);
    expect(plan.command).toBe('cmake');
    expect(plan.args).toEqual(['--build', path.join(root, 'build')]);
  });

  it('什么都没有时说明怎么补配置', () => {
    expect(resolveBuildPlan(tempRoot()).error).toMatch(/embedlens.build.json/);
  });
});

describe('编译输出解析', () => {
  it('提取可跳转的错误与警告', () => {
    const parsed = parseBuildOutput([
      'arm-none-eabi-gcc -c src/pid.c',
      'src/pid.c:42:9: error: unknown type name "pid_t"',
      'src/pid.c:50:3: warning: unused variable "ki"',
      'undefined reference to `HAL_GPIO_WritePin`',
    ]);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]).toMatchObject({ file: 'src/pid.c', line: 42, column: 9, severity: 'error' });
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0].message).toContain('unused variable');
  });

  it('Windows 绝对路径也能解析', () => {
    const parsed = parseBuildOutput(['D:\\proj\\main.c:7:1: error: expected ";"']);
    expect(parsed.errors[0].file).toBe('D:\\proj\\main.c');
    expect(parsed.errors[0].line).toBe(7);
  });
});

describe('执行编译', () => {
  it('把日志逐行回传，并按退出码判断成败', async () => {
    const root = tempRoot();
    writeConfig(root, {
      command: 'node',
      args: ['-e', 'console.log("src/main.c:3:1: error: boom"); process.exit(1)'],
    });
    const logs: string[] = [];
    const result = await runBuild({ root, onLog: (line: string) => { logs.push(line); } });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toMatchObject({ file: 'src/main.c', line: 3 });
    expect(logs.some((line) => line.includes('编译命令'))).toBe(true);
    expect(logs.some((line) => line.includes('boom'))).toBe(true);
  });

  it('成功编译返回 ok 且没有错误条目', async () => {
    const root = tempRoot();
    writeConfig(root, { command: 'node', args: ['-e', 'console.log("build ok")'] });
    const result = await runBuild({ root });
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('启动失败时给出原因而不是抛异常', async () => {
    const root = tempRoot();
    writeConfig(root, { command: 'definitely-not-a-real-tool-xyz', args: [] });
    const result = await runBuild({ root });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/无法启动/);
  });
});
