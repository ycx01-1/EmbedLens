import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProjectWorkspace } from '../bridge/project.mjs';
import { createReadOnlyTools } from '../bridge/tools.mjs';

const directories: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-tools-'));
  directories.push(root);
  return root;
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const root = tempRoot();
  writeFileSync(path.join(root, 'main.c'), Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join('\n'));
  writeFileSync(path.join(root, 'notes.txt'), '调试笔记');
  writeFileSync(path.join(root, 'device.svd'), `<device><name>ToolSVD</name><peripherals>
    <peripheral><name>GPIOA</name><baseAddress>0x40010800</baseAddress><registers>
      <register><name>ODR</name><addressOffset>0x0C</addressOffset><fields>
        <field><name>OUT0</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth>
          <enumeratedValues><enumeratedValue><name>HIGH</name><value>1</value></enumeratedValue></enumeratedValues>
        </field>
      </fields></register>
    </registers></peripheral>
  </peripherals></device>`);
  const workspace = createProjectWorkspace({ root });
  return { root, tools: createReadOnlyTools({ workspace, projectRoot: root }) };
}

describe('只读工具', () => {
  it('只暴露五类只读能力，不含烧录或调试动作', () => {
    const { tools } = setup();
    expect(tools.names).toEqual([
      'list_project_files',
      'read_project_file',
      'toolchain_status',
      'svd_summary',
      'list_serial_ports',
    ]);
    expect(tools.specs.every((spec) => spec.type === 'function' && spec.function.name)).toBe(true);
  });

  it('列文件支持关键词过滤', async () => {
    const { tools } = setup();
    const all = await tools.run('list_project_files', {});
    expect(all.files).toEqual(expect.arrayContaining(['main.c', 'notes.txt']));
    const filtered = await tools.run('list_project_files', { keyword: 'main' });
    expect(filtered.files).toEqual(['main.c']);
  });

  it('读文件按行切片，并挡住越界路径', async () => {
    const { tools } = setup();
    const slice = await tools.run('read_project_file', { path: 'main.c', startLine: 10, lineCount: 3 });
    expect(slice).toMatchObject({ path: 'main.c', from: 10, to: 12, content: 'line 10\nline 11\nline 12' });
    expect(slice.totalLines).toBe(300);

    const outside = await tools.run('read_project_file', { path: '../secret.c' });
    expect(outside.error).toMatch(/不在项目目录内/);
    const missing = await tools.run('read_project_file', {});
    expect(missing.error).toMatch(/缺少 path/);
  });

  it('查工具链时返回当前主控与三类工具状态', async () => {
    const { tools } = setup();
    const status = await tools.run('toolchain_status', {});
    expect(status.target).toMatchObject({ current: 'stm32f1', probe: 'stlink' });
    expect(status.build).toHaveProperty('ready');
    expect(status.flash.summary).toBeTypeOf('string');
    expect(status.debug.summary).toBeTypeOf('string');
    expect(status.availableTargets.length).toBeGreaterThan(0);
  });

  it('SVD 摘要支持单个外设与未知外设提示', async () => {
    const { tools } = setup();
    const summary = await tools.run('svd_summary', {});
    expect(summary.device.name).toBe('ToolSVD');
    expect(summary.peripherals[0]).toMatchObject({ name: 'GPIOA', baseAddress: '0x40010800' });

    const gpioa = await tools.run('svd_summary', { peripheral: 'gpioa' });
    expect(gpioa.peripheral.registers[0]).toMatchObject({ name: 'ODR', addressOffset: '0xc' });
    expect(gpioa.peripheral.registers[0].fields[0].values).toEqual(['1=HIGH']);

    const unknown = await tools.run('svd_summary', { peripheral: 'UART9' });
    expect(unknown.error).toMatch(/没有外设/);
    expect(unknown.peripherals).toContain('GPIOA');
  });

  it('未注册的工具直接拒绝', async () => {
    const { tools } = setup();
    expect((await tools.run('flash_firmware', { file: 'x.bin' })).error).toMatch(/未知或不允许/);
  });
});
