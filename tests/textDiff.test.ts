import { describe, expect, it } from 'vitest';
import { diffLines, summarizeDiff } from '../src/lib/textDiff';

describe('行级差异预览', () => {
  it('相同内容没有增删', () => {
    const rows = diffLines('a\nb\nc\n', 'a\nb\nc\n');
    expect(rows.every((row) => row.kind === 'same')).toBe(true);
  });

  it('改动行分别标成删除与新增', () => {
    const rows = diffLines('int a = 1;\nint b = 2;\n', 'int a = 1;\nint b = 3;\n');
    expect(rows.filter((row) => row.kind === 'remove').map((row) => row.text)).toEqual(['int b = 2;']);
    expect(rows.filter((row) => row.kind === 'add').map((row) => row.text)).toEqual(['int b = 3;']);
  });

  it('新增文件时整份内容都是新增行', () => {
    const summary = summarizeDiff('', 'line one\nline two\n');
    expect(summary.added).toBe(3);
    expect(summary.removed).toBe(0);
  });

  it('只保留改动附近的上下文并用省略号折叠', () => {
    const before = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const after = before.replace('line 5', 'line five').replace('line 35', 'line thirty-five');
    const summary = summarizeDiff(before, after);
    expect(summary.added).toBe(2);
    expect(summary.removed).toBe(2);
    expect(summary.rows.length).toBeLessThan(16);
    expect(summary.rows.some((row) => row.text === '⋯')).toBe(true);
    expect(summary.rows.some((row) => row.text === 'line thirty-five')).toBe(true);
  });

  it('超大文件退回概要提示而不是卡死', () => {
    const big = Array.from({ length: 2500 }, (_, index) => `row ${index}`).join('\n');
    const rows = diffLines(big, `${big}\nrow 2500`);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toMatch(/文件过大/);
  });
});
