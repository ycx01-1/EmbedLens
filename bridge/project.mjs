import { execFile } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * 面板内开发环境的文件层。
 *
 * 只在桥进程里读写磁盘：渲染进程给出相对路径，这里负责路径收敛、大小限制、
 * 写前备份与变更记录。任何越界路径、二进制文件、超大文件都会被明确拒绝。
 */
const ALLOWED_EXTENSIONS = new Set([
  '.c', '.h', '.cpp', '.hpp', '.cc', '.ino', '.s', '.ld', '.py', '.js', '.mjs', '.ts', '.tsx',
  '.json', '.md', '.txt', '.csv', '.cmake', '.mk', '.yaml', '.yml', '.gitignore',
]);
const SKIP_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'build', '.embedlens', '.vite', 'release', 'coverage']);
const MAX_FILES = 500;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_DEPTH = 6;
const MAX_LOG_ENTRIES = 200;

export function createProjectWorkspace({ root = process.cwd() } = {}) {
  const projectRoot = path.resolve(root);
  const stateDirectory = path.join(projectRoot, '.embedlens');
  const backupDirectory = path.join(stateDirectory, 'backups');
  const logPath = path.join(stateDirectory, 'change-log.json');

  /** 把前端给的路径收敛到项目目录内，越界一律拒绝。 */
  function resolveProjectPath(requested) {
    if (typeof requested !== 'string' || !requested.trim()) return { error: '请提供项目内的文件路径' };
    const candidate = path.resolve(projectRoot, requested.trim());
    const relative = path.relative(projectRoot, candidate);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return { error: `文件不在项目目录内：${requested}` };
    const extension = path.extname(candidate).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) return { error: `不支持的文本类型：${extension || '无扩展名'}` };
    return { absolute: candidate, relative: relative.split(path.sep).join('/'), extension };
  }

  function listFiles() {
    const files = [];
    const walk = (directory, depth) => {
      if (depth > MAX_DEPTH || files.length >= MAX_FILES) return;
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files.length >= MAX_FILES) return;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) continue;
          walk(absolute, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        let size = 0;
        try {
          size = statSync(absolute).size;
        } catch {
          continue;
        }
        if (size > MAX_FILE_BYTES) continue;
        files.push({
          path: path.relative(projectRoot, absolute).split(path.sep).join('/'),
          size,
        });
      }
    };
    walk(projectRoot, 0);
    files.sort((left, right) => left.path.localeCompare(right.path));
    return { root: projectRoot, files, truncated: files.length >= MAX_FILES };
  }

  function readFile(requested) {
    const resolved = resolveProjectPath(requested);
    if (resolved.error) return { error: resolved.error };
    if (!existsSync(resolved.absolute) || !statSync(resolved.absolute).isFile()) return { error: `找不到文件：${resolved.relative}` };
    const size = statSync(resolved.absolute).size;
    if (size > MAX_FILE_BYTES) return { error: `文件超过 ${MAX_FILE_BYTES / 1024} KB，面板不加载` };
    const buffer = readFileSync(resolved.absolute);
    if (buffer.includes(0)) return { error: '这是二进制文件，面板只编辑文本' };
    return {
      path: resolved.relative,
      content: buffer.toString('utf8'),
      size,
      modifiedAt: statSync(resolved.absolute).mtimeMs,
    };
  }

  function readChangeLog() {
    if (!existsSync(logPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(logPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** 写入前先备份，再把「改了什么、为什么改」记进变更记日志。 */
  function writeFile({ filePath, content, reason }) {
    const resolved = resolveProjectPath(filePath);
    if (resolved.error) return { error: resolved.error };
    if (typeof content !== 'string') return { error: '文件内容必须是文本' };
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) return { error: `内容超过 ${MAX_FILE_BYTES / 1024} KB，已拒绝写入` };
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (note.length < 2) return { error: '请在「为什么这样改」里写清楚原因（至少 2 个字），变更记录需要它' };

    const exists = existsSync(resolved.absolute);
    const before = exists ? readFileSync(resolved.absolute).toString('utf8') : '';
    if (exists && statSync(resolved.absolute).isDirectory()) return { error: '目标是目录，不能写入' };
    if (!exists) {
      const parent = path.dirname(resolved.absolute);
      if (!existsSync(parent)) return { error: `目标目录不存在：${path.relative(projectRoot, parent)}` };
    }

    let backup = null;
    if (exists) {
      mkdirSync(backupDirectory, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDirectory, `${stamp}-${path.basename(resolved.absolute)}`);
      writeFileSync(backupPath, before, 'utf8');
      backup = path.relative(projectRoot, backupPath).split(path.sep).join('/');
    }

    const temporary = `${resolved.absolute}.embedlens-tmp`;
    writeFileSync(temporary, content, 'utf8');
    renameSync(temporary, resolved.absolute);

    const stats = lineStats(before, content);
    const entry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      path: resolved.relative,
      reason: note,
      created: !exists,
      added: stats.added,
      removed: stats.removed,
      linesBefore: stats.linesBefore,
      linesAfter: stats.linesAfter,
      bytesBefore: Buffer.byteLength(before, 'utf8'),
      bytesAfter: Buffer.byteLength(content, 'utf8'),
      backup,
    };
    const entries = [entry, ...readChangeLog()].slice(0, MAX_LOG_ENTRIES);
    mkdirSync(stateDirectory, { recursive: true });
    writeFileSync(logPath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
    return { ok: true, entry, backup, path: resolved.relative };
  }

  /**
   * 仓库改动：代理编辑和面板编辑都会落在这里。
   * 没有 git 或不是仓库时返回可读的原因，而不是抛错。
   */
  async function readGitSummary() {
    const git = (args) => new Promise((resolve) => {
      execFile('git', args, { cwd: projectRoot, timeout: 8000, windowsHide: true }, (error, stdout, stderr) => {
        resolve({ ok: !error, output: `${stdout ?? ''}`.trim(), error: error ? `${stderr ?? error.message}`.trim() : '' });
      });
    });

    const status = await git(['status', '--short']);
    if (!status.ok) {
      return { available: false, detail: status.error.split(/\r?\n/)[0] || '未找到 git 仓库', entries: [], stat: '', commits: [] };
    }
    const stat = await git(['diff', '--stat']);
    const commits = await git(['log', '-5', '--pretty=%h\t%ad\t%s', '--date=format:%m-%d %H:%M']);
    return {
      available: true,
      branch: (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).output,
      entries: status.output
        ? status.output.split(/\r?\n/).filter(Boolean).slice(0, 60).map((line) => ({ status: line.slice(0, 2).trim(), path: line.slice(3) }))
        : [],
      stat: stat.ok ? stat.output : '',
      commits: commits.ok
        ? commits.output.split(/\r?\n/).filter(Boolean).map((line) => {
          const [hash, at, ...rest] = line.split('\t');
          return { hash, at, subject: rest.join(' ') };
        })
        : [],
    };
  }

  return {
    root: projectRoot,
    listFiles,
    readFile,
    writeFile,
    readChangeLog,
    readGitSummary,
  };
}

/** 行级增删统计：用多重集合匹配相同行，够用来描述「改了多少」。 */
function lineStats(before, after) {
  const beforeLines = before ? before.split(/\r?\n/) : [];
  const afterLines = after ? after.split(/\r?\n/) : [];
  const pool = new Map();
  for (const line of beforeLines) pool.set(line, (pool.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of afterLines) {
    const remaining = pool.get(line) ?? 0;
    if (remaining > 0) pool.set(line, remaining - 1);
    else added += 1;
  }
  let removed = 0;
  for (const remaining of pool.values()) removed += remaining;
  return { added, removed, linesBefore: beforeLines.length, linesAfter: afterLines.length };
}
