export interface DiffRow {
  kind: 'same' | 'add' | 'remove';
  text: string;
  beforeLine?: number;
  afterLine?: number;
}

export interface DiffSummary {
  added: number;
  removed: number;
  rows: DiffRow[];
  truncated: boolean;
}

const MAX_CELLS = 4_000_000;

/** 行级差异：用最长公共子序列描述「改了什么」，用于保存前的预览。 */
export function diffLines(before: string, after: string): DiffRow[] {
  const left = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const right = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n');
  if (left.length * right.length > MAX_CELLS) {
    return [{ kind: 'same', text: `（文件过大：${left.length} 行 → ${right.length} 行，请在外部编辑器里对比）` }];
  }

  const width = right.length + 1;
  const table = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = left[i] === right[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      rows.push({ kind: 'same', text: left[i], beforeLine: i + 1, afterLine: j + 1 });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      rows.push({ kind: 'remove', text: left[i], beforeLine: i + 1 });
      i += 1;
    } else {
      rows.push({ kind: 'add', text: right[j], afterLine: j + 1 });
      j += 1;
    }
  }
  while (i < left.length) {
    rows.push({ kind: 'remove', text: left[i], beforeLine: i + 1 });
    i += 1;
  }
  while (j < right.length) {
    rows.push({ kind: 'add', text: right[j], afterLine: j + 1 });
    j += 1;
  }
  return rows;
}

/** 只保留改动行及其上下文，避免面板被整份文件撑满。 */
export function summarizeDiff(before: string, after: string, context = 2, maxRows = 160): DiffSummary {
  const rows = diffLines(before, after);
  const added = rows.filter((row) => row.kind === 'add').length;
  const removed = rows.filter((row) => row.kind === 'remove').length;
  const keep = new Set<number>();
  rows.forEach((row, index) => {
    if (row.kind === 'same') return;
    for (let offset = -context; offset <= context; offset += 1) {
      const target = index + offset;
      if (target >= 0 && target < rows.length) keep.add(target);
    }
  });
  const focused: DiffRow[] = [];
  let gap = false;
  for (let index = 0; index < rows.length; index += 1) {
    if (!keep.has(index)) {
      gap = true;
      continue;
    }
    if (gap && focused.length > 0) focused.push({ kind: 'same', text: '⋯' });
    gap = false;
    focused.push(rows[index]);
  }
  return {
    added,
    removed,
    rows: focused.slice(0, maxRows),
    truncated: focused.length > maxRows,
  };
}
