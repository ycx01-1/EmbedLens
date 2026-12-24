import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProjectWorkspace } from '../bridge/project.mjs';

const directories: string[] = [];

function workspace(): { root: string; api: ReturnType<typeof createProjectWorkspace> } {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-project-'));
  directories.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  writeFileSync(path.join(root, 'main.c'), 'int main(void) {\n  return 0;\n}\n');
  writeFileSync(path.join(root, 'src', 'control.h'), '#pragma once\nfloat pid(float target);\n');
  writeFileSync(path.join(root, 'node_modules', 'ignored.js'), 'module.exports = 1;\n');
  writeFileSync(path.join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { root, api: createProjectWorkspace({ root }) };
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('项目文件树', () => {
  it('只列出允许的文本文件并跳过依赖目录', () => {
    const { api } = workspace();
    const tree = api.listFiles();
    const paths = tree.files.map((file: { path: string }) => file.path);
    expect(paths).toEqual(['main.c', 'src/control.h']);
    expect(tree.root).toBeTruthy();
    expect(tree.truncated).toBe(false);
  });
});

describe('读取文件', () => {
  it('返回文本内容与修改时间', () => {
    const { api } = workspace();
    const result = api.readFile('main.c');
    expect(result.error).toBeUndefined();
    expect(result.content).toContain('int main(void)');
    expect(result.size).toBeGreaterThan(0);
    expect(result.modifiedAt).toBeGreaterThan(0);
  });

  it('拒绝项目目录之外的路径', () => {
    const { api } = workspace();
    expect(api.readFile('../escape.c').error).toMatch(/项目目录/);
  });

  it('拒绝二进制与非文本扩展名', () => {
    const { api } = workspace();
    expect(api.readFile('logo.png').error).toMatch(/不支持的文本类型/);
    writeFileSync(path.join(api.root, 'raw.c'), Buffer.from([0x00, 0x01, 0x02]));
    expect(api.readFile('raw.c').error).toMatch(/二进制/);
  });
});

describe('写入文件与变更记录', () => {
  it('没有原因时拒绝写入', () => {
    const { api } = workspace();
    const result = api.writeFile({ filePath: 'main.c', content: 'x', reason: ' ' });
    expect(result.error).toMatch(/为什么这样改/);
    expect(readFileSync(path.join(api.root, 'main.c'), 'utf8')).toContain('int main(void)');
  });

  it('写入前备份旧内容并记录行级增删', () => {
    const { api } = workspace();
    const before = readFileSync(path.join(api.root, 'main.c'), 'utf8');
    const result = api.writeFile({
      filePath: 'main.c',
      content: 'int main(void) {\n  return 1;\n}\n',
      reason: '返回值改成 1，验证编译链路',
    });
    expect(result.error).toBeUndefined();
    expect(result.entry!.added).toBe(1);
    expect(result.entry!.removed).toBe(1);
    expect(readFileSync(path.join(api.root, 'main.c'), 'utf8')).toContain('return 1;');
    expect(readFileSync(path.join(api.root, result.backup!), 'utf8')).toBe(before);
    const log = api.readChangeLog();
    expect(log[0].reason).toBe('返回值改成 1，验证编译链路');
    expect(log[0].path).toBe('main.c');
  });

  it('变更记录新的在前', () => {
    const { api } = workspace();
    api.writeFile({ filePath: 'main.c', content: 'int main(void) {}\n', reason: '第一次修改' });
    api.writeFile({ filePath: 'src/control.h', content: '#pragma once\n', reason: '第二次修改' });
    const log = api.readChangeLog();
    expect(log.map((entry: { reason: string }) => entry.reason)).toEqual(['第二次修改', '第一次修改']);
    expect(log[0].path).toBe('src/control.h');
  });

  it('可以新建文件，但父目录必须存在', () => {
    const { api } = workspace();
    const created = api.writeFile({ filePath: 'src/pid.c', content: 'float pid(float t) { return t; }\n', reason: '新增 PID 实现' });
    expect(created.entry!.created).toBe(true);
    expect(created.backup).toBeNull();
    const missing = api.writeFile({ filePath: 'deep/missing/pid.c', content: 'x', reason: '父目录不存在' });
    expect(missing.error).toMatch(/目录不存在/);
  });
});
