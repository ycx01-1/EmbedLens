import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle, Chip, ListBullets, Lightning, Play, Refresh, Warning, X } from './icons';
import {
  DebugClient,
  listBuildTools,
  listProjectChangeLog,
  listProjectTree,
  readDebugTools,
  readGitSummary,
  readProjectFile,
  readSvd,
  runProjectBuild,
  setMcuTarget,
  writeProjectFile,
  type BuildIssue,
  type BuildResult,
  type BuildToolList,
  type ChangeLogEntry,
  type DebugBreakpoint,
  type DebugFrame,
  type DebugRttStatus,
  type DebugToolStatus,
  type GitSummary,
  type PeripheralReadResult,
  type ProjectFileInfo,
  type SvdSummary,
} from '../lib/bridgeClient';
import { analyzeFault, type FaultReport } from '../lib/faultAnalysis';
import { summarizeDiff } from '../lib/textDiff';
import { useWorkbench } from '../store/useWorkbench';

interface CodeWorkbenchProps {
  open: boolean;
  onClose: () => void;
  onFlash: () => void;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function CodeWorkbench({ open, onClose, onFlash }: CodeWorkbenchProps) {
  const { bridgeUrl } = useWorkbench();
  const [root, setRoot] = useState('');
  const [files, setFiles] = useState<ProjectFileInfo[]>([]);
  const [selected, setSelected] = useState('');
  const [diskContent, setDiskContent] = useState('');
  const [draft, setDraft] = useState('');
  const [reason, setReason] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [changeLog, setChangeLog] = useState<ChangeLogEntry[]>([]);
  const [git, setGit] = useState<GitSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [buildTools, setBuildTools] = useState<BuildToolList | null>(null);
  const [buildResult, setBuildResult] = useState<BuildResult | null>(null);
  const [buildLogs, setBuildLogs] = useState<string[]>([]);
  const [building, setBuilding] = useState(false);
  const [jumpLine, setJumpLine] = useState(0);
  const [strip, setStrip] = useState<'build' | 'debug'>('build');
  const [debugTools, setDebugTools] = useState<DebugToolStatus | null>(null);
  const [debugActive, setDebugActive] = useState(false);
  const [debugLogs, setDebugLogs] = useState<string[]>([]);
  const [registers, setRegisters] = useState<Record<string, string>>({});
  const [fault, setFault] = useState<FaultReport | null>(null);
  const [frames, setFrames] = useState<DebugFrame[]>([]);
  const [debugBusy, setDebugBusy] = useState(false);
  const [breakpoints, setBreakpoints] = useState<DebugBreakpoint[]>([]);
  const [watchExpr, setWatchExpr] = useState('');
  const [rttLines, setRttLines] = useState<string[]>([]);
  const [rtt, setRtt] = useState<DebugRttStatus | null>(null);
  const [targetDraft, setTargetDraft] = useState('');
  const [probeDraft, setProbeDraft] = useState('');
  const [gdbTargetDraft, setGdbTargetDraft] = useState('');
  const [svd, setSvd] = useState<SvdSummary | null>(null);
  const [svdError, setSvdError] = useState('');
  const [peripheralName, setPeripheralName] = useState('');
  const [peripheralData, setPeripheralData] = useState<PeripheralReadResult | null>(null);
  const [stopToken, setStopToken] = useState(0);
  const logRef = useRef<HTMLPreElement>(null);
  const debugLogRef = useRef<HTMLPreElement>(null);
  const rttRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const debugRef = useRef<DebugClient | null>(null);

  const loadTree = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const tree = await listProjectTree(bridgeUrl);
      setRoot(tree.root);
      setFiles(tree.files);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [bridgeUrl]);

  const loadPanels = useCallback(async () => {
    try {
      const [log, summary, tools, debug] = await Promise.all([
        listProjectChangeLog(bridgeUrl),
        readGitSummary(bridgeUrl),
        listBuildTools(bridgeUrl),
        readDebugTools(bridgeUrl),
      ]);
      setChangeLog(log.entries);
      setGit(summary);
      setBuildTools(tools);
      setDebugTools(debug);
      setTargetDraft(debug.plan.target ?? '');
      setProbeDraft(debug.plan.probe ?? '');
      readSvd(bridgeUrl)
        .then((data) => {
          setSvd(data);
          setSvdError('');
        })
        .catch((cause) => {
          setSvd(null);
          setSvdError(cause instanceof Error ? cause.message : String(cause));
        });
      if (!root && log.root) setRoot(log.root);
    } catch {
      // 变更记录、仓库摘要、编译与调试工具都是辅助信息，失败时不打断编辑
    }
  }, [bridgeUrl, root]);

  useEffect(() => {
    if (!open) return;
    void loadTree();
    void loadPanels();
  }, [open, loadTree, loadPanels]);

  const openFile = async (file: string) => {
    setError('');
    setNotice('');
    setReason('');
    setShowDiff(false);
    try {
      const loaded = await readProjectFile(bridgeUrl, file);
      setSelected(loaded.path);
      setDiskContent(loaded.content);
      setDraft(loaded.content);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const dirty = selected !== '' && draft !== diskContent;
  const diff = useMemo(() => (dirty ? summarizeDiff(diskContent, draft) : null), [dirty, diskContent, draft]);
  const canSave = dirty && reason.trim().length >= 2;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await writeProjectFile(bridgeUrl, selected, draft, reason.trim());
      setDiskContent(draft);
      setReason('');
      setShowDiff(false);
      setNotice(`已写入 ${result.path}${result.backup ? `，旧版本备份在 ${result.backup}` : ''}`);
      await loadPanels();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const revert = () => {
    setDraft(diskContent);
    setReason('');
    setNotice('已放弃未保存的修改');
  };

  const build = async () => {
    setBuilding(true);
    setError('');
    setBuildResult(null);
    setBuildLogs(['正在调用桥执行编译…']);
    try {
      const result = await runProjectBuild(bridgeUrl, (line) => {
        setBuildLogs((current) => [...current, line].slice(-300));
      });
      setBuildResult(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBuilding(false);
    }
  };

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [buildLogs]);

  useEffect(() => {
    if (!svd) return;
    setPeripheralName((current) => (
      current && svd.peripherals.some((item) => item.name === current)
        ? current
        : (svd.peripherals.find((item) => item.name === 'GPIOA')?.name ?? svd.peripherals[0]?.name ?? '')
    ));
  }, [svd]);

  const ensureDebug = async (): Promise<DebugClient | null> => {
    if (debugRef.current?.connected) return debugRef.current;
    const client = new DebugClient(bridgeUrl, {
      onLog: (line) => setDebugLogs((current) => [...current, line].slice(-300)),
      onRtt: (line) => setRttLines((current) => [...current, line].slice(-400)),
      onEvent: (event) => {
        const where = event.frame
          ? ` · ${event.frame.function || '??'}${event.frame.file ? ` (${event.frame.file.split(/[\\/]/).pop()}:${event.frame.line ?? '?'})` : ''}`
          : '';
        setDebugLogs((current) => [...current, `目标已暂停：${event.reason ?? event.kind}${event.breakpointId ? ` · 断点 ${event.breakpointId}` : ''}${where}`].slice(-300));
        // 断点命中后自动把现场读出来，省得再点一次「读现场」
        if (event.kind === 'stopped') setStopToken((value) => value + 1);
      },
      onClose: (reason) => {
        setDebugActive(false);
        setDebugLogs((current) => [...current, reason].slice(-300));
      },
    });
    await client.connect();
    debugRef.current = client;
    return client;
  };

  const startDebug = async () => {
    setDebugBusy(true);
    setError('');
    setStrip('debug');
    try {
      const client = await ensureDebug();
      if (!client) return;
      const detail = await client.start();
      setDebugActive(true);
      setDebugLogs((current) => [...current, detail].slice(-300));
      setBreakpoints(await client.breakpoints().catch(() => []));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const stopDebug = async () => {
    setDebugBusy(true);
    try {
      await debugRef.current?.stop();
    } catch {
      // 停止失败也要断开连接
    }
    debugRef.current?.close();
    debugRef.current = null;
    setDebugActive(false);
    setRegisters({});
    setFault(null);
    setFrames([]);
    setBreakpoints([]);
    setRtt(null);
    setRttLines([]);
    setPeripheralData(null);
    setDebugBusy(false);
  };

  // 主控/探针：列表来自桥的注册表，切换会写进项目的 embedlens.debug.json，
  // 调试与烧录一起生效；会话运行中不允许切换，避免半路换了参数对不上。
  const currentTarget = debugTools?.targets.find((item) => item.id === (targetDraft || debugTools?.plan.target)) ?? null;
  const availableProbes = (debugTools?.probes ?? []).filter(
    (probe) => !currentTarget || probe.families.includes(currentTarget.family),
  );
  const currentProbe = debugTools?.probes.find((item) => item.id === (probeDraft || debugTools?.plan.probe)) ?? null;

  // 换主控时探针回到该主控的默认值，用户再手动换成别的探针。
  const changeTarget = (id: string) => {
    setTargetDraft(id);
    const next = debugTools?.targets.find((item) => item.id === id);
    const probes = (debugTools?.probes ?? []).filter((probe) => !next || probe.families.includes(next.family));
    if (probes.length > 0) {
      const preferred = probes.find((probe) => probe.id === next?.defaultProbe) ?? probes[0];
      setProbeDraft(preferred.id);
    }
  };

  const applyTarget = async () => {
    setDebugBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await setMcuTarget(bridgeUrl, {
        target: targetDraft || debugTools?.plan.target || 'stm32f1',
        probe: probeDraft || debugTools?.plan.probe || 'stlink',
        ...(gdbTargetDraft.trim() ? { gdbTarget: gdbTargetDraft.trim() } : {}),
      });
      setDebugTools((current) => (current ? { ...current, plan: result.plan, targets: result.targets, probes: result.probes } : current));
      setTargetDraft(result.plan.target ?? '');
      setProbeDraft(result.plan.probe ?? '');
      setGdbTargetDraft('');
      setNotice(`调试目标已切换：${result.plan.targetLabel} + ${result.plan.probeLabel}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const readPeripheral = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    if (!peripheralName) {
      setError('先选一个外设，例如 GPIOA');
      return;
    }
    setDebugBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await debugRef.current.readPeripheral(peripheralName);
      setPeripheralData(result);
      setNotice(`已读 ${result.peripheral.name} · ${result.registers.length} 个寄存器`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const addBreakpoint = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    if (!selected) {
      setError('先在左侧选一个源文件，再把光标放到要停的那一行');
      return;
    }
    const node = textareaRef.current;
    const caret = node ? node.value.slice(0, node.selectionStart).split('\n').length : 1;
    setDebugBusy(true);
    setError('');
    setNotice('');
    try {
      setBreakpoints(await debugRef.current.addBreakpoint(selected, caret));
      setNotice(`已在 ${selected}:${caret} 下断点`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const removeBreakpoint = async (id: number) => {
    if (!debugRef.current) return;
    setDebugBusy(true);
    setError('');
    try {
      setBreakpoints(await debugRef.current.removeBreakpoint(id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const addWatchpoint = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    const expression = watchExpr.trim();
    if (!expression) {
      setError('先写上要监视的变量或地址，例如 speedLeft 或 *(int*)0x20000000');
      return;
    }
    setDebugBusy(true);
    setError('');
    setNotice('');
    try {
      setBreakpoints(await debugRef.current.addWatchpoint(expression, 'write'));
      setNotice(`正在监视 ${expression} 的写入`);
      setWatchExpr('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const step = async (action: 'next' | 'step' | 'finish') => {
    if (!debugRef.current) return;
    setDebugBusy(true);
    setError('');
    try {
      await debugRef.current.step(action);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const toggleRtt = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    setDebugBusy(true);
    setError('');
    try {
      if (rtt?.active) {
        setRtt(await debugRef.current.stopRtt());
      } else {
        setRtt(await debugRef.current.startRtt());
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  useEffect(() => {
    if (!stopToken || !debugRef.current) return;
    void readScene();
    void debugRef.current.breakpoints().then(setBreakpoints).catch(() => undefined);
  }, [stopToken]);

  const readScene = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    setDebugBusy(true);
    setError('');
    try {
      const snapshot = await debugRef.current.registers();
      setRegisters(snapshot.registers);
      setFault(analyzeFault(snapshot.registers));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const readStack = async () => {
    if (!debugRef.current) {
      setError('请先启动调试会话');
      return;
    }
    setDebugBusy(true);
    setError('');
    try {
      setFrames(await debugRef.current.stack());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  const debugControl = async (action: 'resume' | 'halt') => {
    if (!debugRef.current) return;
    setDebugBusy(true);
    try {
      await debugRef.current.control(action);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDebugBusy(false);
    }
  };

  useEffect(() => {
    if (open) return;
    debugRef.current?.close();
    debugRef.current = null;
    setDebugActive(false);
  }, [open]);

  useEffect(() => {
    const node = debugLogRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [debugLogs]);

  useEffect(() => {
    const node = rttRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [rttLines]);

  // 编译器给的是磁盘路径，转成项目内相对路径再交给桥读取
  const jumpToIssue = async (issue: BuildIssue) => {
    const normalized = issue.file.split('\\').join('/');
    const relative = normalized.startsWith(root.replace(/\\/g, '/'))
      ? normalized.slice(root.replace(/\\/g, '/').length).replace(/^\//, '')
      : normalized;
    await openFile(relative);
    setJumpLine(issue.line);
  };

  useEffect(() => {
    const node = textareaRef.current;
    if (!jumpLine || !node) return;
    const lines = node.value.split('\n');
    const index = Math.min(Math.max(jumpLine - 1, 0), Math.max(lines.length - 1, 0));
    const start = lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
    node.focus();
    node.setSelectionRange(start, start + lines[index].length);
    node.scrollTop = Math.max(0, index * 19 - 80);
    setJumpLine(0);
  }, [jumpLine, selected, draft]);

  if (!open) return null;

  return (
    <div className="code-workbench" role="dialog" aria-label="开发者工作台">
      <header className="code-head">
        <div>
          <span className="eyebrow">DEVELOPER WORKBENCH</span>
          <strong>看代码 · 改代码 · 记录为什么改</strong>
          <small>{root || '正在读取项目目录…'}</small>
        </div>
        <div className="code-actions">
          <button className="secondary-button small" onClick={() => { void loadTree(); void loadPanels(); }} disabled={busy}><Refresh size={14} />刷新</button>
          <button className="secondary-button small" onClick={() => { void build(); }} disabled={building}><Play size={14} weight="fill" />{building ? '编译中' : '编译'}</button>
          <button className="secondary-button small" onClick={onFlash}><Lightning size={14} />去烧录</button>
          <button className="secondary-button small" onClick={onClose}><X size={14} />关闭</button>
        </div>
      </header>

      <div className="code-body">
        <aside className="code-files" aria-label="项目文件">
          <span className="list-caption">项目文件 <b>{files.length}</b></span>
          {files.length === 0 && !busy && <p className="code-hint">没有可编辑的文本文件。桥默认读取 firmware/ 目录，可用 EMBEDLENS_PROJECT_ROOT 指定别的固件工程。</p>}
          <ul>
            {files.map((file) => (
              <li key={file.path}>
                <button className={selected === file.path ? 'active' : ''} onClick={() => { void openFile(file.path); }} title={`${file.path} · ${file.size} 字节`}>
                  <Chip size={13} />
                  <span>{file.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <section className="code-editor" aria-label="代码编辑">
          {selected === '' ? (
            <div className="code-empty">
              <ListBullets size={28} weight="thin" />
              <strong>从左侧选一个文件</strong>
              <p>面板里看到的就是磁盘上的真实内容；保存前会先备份旧版本，并记录原因。</p>
            </div>
          ) : (
            <>
              <div className="code-editor-head">
                <strong>{selected}</strong>
                {dirty && <span className="dirty-chip">未保存 · {diff ? `+${diff.added} / -${diff.removed}` : ''}</span>}
                <button className="secondary-button small" onClick={() => setShowDiff((value) => !value)} disabled={!dirty}>
                  {showDiff ? '隐藏改动' : '查看改动'}
                </button>
              </div>
              {showDiff && diff && (
                <pre className="code-diff">
                  {diff.rows.map((row, index) => (
                    <span key={`${row.kind}-${index}`} className={row.kind}>
                      {row.kind === 'add' ? '+ ' : row.kind === 'remove' ? '- ' : '  '}
                      {row.text}
                      {'\n'}
                    </span>
                  ))}
                  {diff.truncated && <span className="same">{'⋯ 只显示前 160 行改动\n'}</span>}
                </pre>
              )}
              <textarea
                className="code-textarea"
                ref={textareaRef}
                value={draft}
                spellCheck={false}
                onChange={(event) => setDraft(event.target.value)}
                aria-label={`${selected} 源码`}
              />
            </>
          )}

          <div className="code-strip">
            <div className="code-strip-tabs">
              <button className={strip === 'build' ? 'active' : ''} onClick={() => setStrip('build')}>编译</button>
              <button className={strip === 'debug' ? 'active' : ''} onClick={() => setStrip('debug')}>调试</button>
            </div>
            {error && <p className="code-error code-strip-error" role="alert"><Warning size={13} weight="fill" />{error}</p>}
            {strip === 'debug' ? (
              <div className="code-debug">
                <div className="code-build-head">
                  <span><Chip size={13} />调试</span>
                  <small>{debugActive ? '会话已连接' : debugTools?.summary ?? '正在检测调试工具…'}</small>
                  <div className="code-debug-actions">
                    {debugActive
                      ? <button className="secondary-button small" onClick={() => { void stopDebug(); }} disabled={debugBusy}>停止</button>
                      : <button className="secondary-button small" onClick={() => { void startDebug(); }} disabled={debugBusy}>启动调试</button>}
                    <button className="secondary-button small" onClick={() => { void readScene(); }} disabled={debugBusy || !debugActive}>读现场</button>
                    <button className="secondary-button small" onClick={() => { void readStack(); }} disabled={debugBusy || !debugActive}>调用栈</button>
                    <button className="secondary-button small" onClick={() => { void debugControl('halt'); }} disabled={debugBusy || !debugActive}>暂停</button>
                    <button className="secondary-button small" onClick={() => { void debugControl('resume'); }} disabled={debugBusy || !debugActive}>继续</button>
                    <button className="secondary-button small" onClick={() => { void step('next'); }} disabled={debugBusy || !debugActive}>下一步</button>
                    <button className="secondary-button small" onClick={() => { void step('step'); }} disabled={debugBusy || !debugActive}>步入</button>
                    <button className="secondary-button small" onClick={() => { void step('finish'); }} disabled={debugBusy || !debugActive}>跳出</button>
                    <button className="secondary-button small" onClick={() => { void addBreakpoint(); }} disabled={debugBusy || !debugActive || !selected}>光标行下断点</button>
                    <button className="secondary-button small" onClick={() => { void toggleRtt(); }} disabled={debugBusy || !debugActive}>
                      {rtt?.active ? '停止 RTT' : '启动 RTT'}
                    </button>
                  </div>
                </div>
                {debugTools && debugTools.targets.length > 0 && (
                  <div className="code-target">
                    <label>
                      主控
                      <select
                        value={targetDraft || debugTools.plan.target || ''}
                        onChange={(event) => changeTarget(event.target.value)}
                        disabled={debugActive || debugBusy}
                        aria-label="主控"
                      >
                        {debugTools.targets.map((item) => (
                          <option key={item.id} value={item.id}>{item.label}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      探针
                      <select
                        value={probeDraft || debugTools.plan.probe || ''}
                        onChange={(event) => setProbeDraft(event.target.value)}
                        disabled={debugActive || debugBusy}
                        aria-label="探针"
                      >
                        {availableProbes.map((item) => (
                          <option key={item.id} value={item.id}>{item.label}</option>
                        ))}
                      </select>
                    </label>
                    {currentProbe?.mode === 'gdb-server' && (
                      <label>
                        探针地址
                        <input
                          value={gdbTargetDraft}
                          placeholder={debugTools.plan.gdbTarget ?? 'COM5 或 127.0.0.1:2000'}
                          onChange={(event) => setGdbTargetDraft(event.target.value)}
                          disabled={debugActive || debugBusy}
                          aria-label="探针地址"
                        />
                      </label>
                    )}
                    <button className="secondary-button small" onClick={() => { void applyTarget(); }} disabled={debugActive || debugBusy}>
                      应用
                    </button>
                    <small className="code-target-plan">
                      {debugTools.plan.error
                        ? debugTools.plan.error
                        : `${debugTools.plan.openocdArgs.join(' ') || '探针自带 GDB 服务'} · GDB ${debugTools.plan.gdbTarget ?? '—'} · 写入 ${debugTools.plan.flashAddress ?? '—'}`}
                    </small>
                  </div>
                )}
                <div className="code-watch">
                  <input
                    value={watchExpr}
                    placeholder="监视变量或地址，例如 speedLeft 或 *(int*)0x20000000"
                    onChange={(event) => setWatchExpr(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') void addWatchpoint(); }}
                    aria-label="监视表达式"
                  />
                  <button className="secondary-button small" onClick={() => { void addWatchpoint(); }} disabled={debugBusy || !debugActive}>加监视点</button>
                </div>
                {notice && <p className="code-notice" role="status"><CheckCircle size={13} weight="fill" />{notice}</p>}
                {breakpoints.length > 0 && (
                  <ul className="code-breakpoints">
                    {breakpoints.map((breakpoint) => (
                      <li key={breakpoint.id}>
                        <b>#{breakpoint.id}</b>
                        <span>{breakpoint.file ? `${breakpoint.file.split(/[\\/]/).pop()}:${breakpoint.line}` : breakpoint.pending ? `等待符号：${breakpoint.pendingAt || '—'}` : breakpoint.address}</span>
                        <small>{breakpoint.function || (breakpoint.pending ? 'pending' : '')}{breakpoint.hits > 0 ? ` · 命中 ${breakpoint.hits} 次` : ''}</small>
                        <button className="code-link" onClick={() => { void removeBreakpoint(breakpoint.id); }} disabled={debugBusy}>删除</button>
                      </li>
                    ))}
                  </ul>
                )}
                {fault && (
                  <div className={`code-fault ${fault.severity}`}>
                    <strong>{fault.title}</strong>
                    <p>{fault.summary}</p>
                    <ul>{fault.evidence.slice(0, 6).map((item) => <li key={item}>{item}</li>)}</ul>
                    <ol>{fault.nextSteps.slice(0, 4).map((item) => <li key={item}>{item}</li>)}</ol>
                  </div>
                )}
                {Object.keys(registers).length > 0 && (
                  <div className="code-registers">
                    {Object.entries(registers).slice(0, 20).map(([name, value]) => (
                      <span key={name}><b>{name}</b>{value}</span>
                    ))}
                  </div>
                )}
                <div className="code-svd">
                  <div className="code-svd-head">
                    <span>外设寄存器{svd ? ` · ${svd.device.name}` : ''}</span>
                    {svd && (
                      <>
                        <select
                          value={peripheralName}
                          onChange={(event) => setPeripheralName(event.target.value)}
                          disabled={debugBusy}
                          aria-label="外设"
                        >
                          {svd.peripherals.map((item) => (
                            <option key={item.name} value={item.name}>
                              {item.name}{item.description ? ` · ${item.description.slice(0, 24)}` : ''}
                            </option>
                          ))}
                        </select>
                        <button className="secondary-button small" onClick={() => { void readPeripheral(); }} disabled={debugBusy || !debugActive || !peripheralName}>
                          读外设
                        </button>
                        <small>{svd.peripherals.find((item) => item.name === peripheralName)?.baseAddress ?? ''}</small>
                      </>
                    )}
                  </div>
                  {!svd && <p className="code-hint">{svdError || '没有找到 SVD，无法把外设寄存器拆成位域。'}</p>}
                  {peripheralData && (
                    <ul className="code-svd-registers">
                      {peripheralData.registers.map((register) => (
                        <li key={register.name}>
                          <b>{register.name}</b>
                          <code>{register.hex ?? register.raw ?? '—'}</code>
                          <small>{register.address}{register.note ? ` · ${register.note}` : ''}</small>
                          {register.fields.length > 0 && (
                            <span className="code-svd-fields">
                              {register.fields.slice(0, 8).map((field) => (
                                <em key={field.name}>{field.name}={field.value}{field.label ? `（${field.label}）` : ''}</em>
                              ))}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {frames.length > 0 && (
                  <ul className="code-frames">
                    {frames.slice(0, 10).map((frame) => (
                      <li key={`${frame.level}-${frame.address}`}>
                        <b>#{frame.level}</b>
                        <span>{frame.function}</span>
                        <small>{frame.file ? `${frame.file.split(/[\\/]/).pop()}:${frame.line ?? '?'}` : frame.address}</small>
                      </li>
                    ))}
                  </ul>
                )}
                <pre className="code-build-log" ref={debugLogRef}>{debugLogs.length > 0 ? debugLogs.join('\n') : '还没有调试输出；启动会话后 OpenOCD 与 GDB 的日志会显示在这里。'}</pre>
                <div className="code-rtt">
                  <div className="code-rtt-head">
                    <span>
                      RTT 日志
                      {rtt?.active ? ` · 通道 ${rtt.channel} · ${rtt.lines} 行 / ${rtt.bytes} 字节 · 本地 :${rtt.port}` : '（未启动，固件里的 printf 可走探测器的内存通道）'}
                    </span>
                    {rttLines.length > 0 && <button className="code-link" onClick={() => setRttLines([])}>清空</button>}
                  </div>
                  <pre ref={rttRef}>{rttLines.length > 0 ? rttLines.join('\n') : '启动 RTT 后，固件通过 SEGGER RTT 打印的内容会逐行出现在这里。'}</pre>
                </div>
              </div>
            ) : (
            <div className="code-build">
            <div className="code-build-head">
              <span><Play size={13} weight="fill" />编译</span>
              {buildTools && (
                <small>
                  {buildTools.plan.error
                    ? buildTools.plan.error
                    : `${buildTools.plan.source} · ${buildTools.plan.command} ${buildTools.plan.args.join(' ')}`.trim()}
                </small>
              )}
              {buildResult && (
                <span className={`code-build-state ${buildResult.ok ? 'ok' : 'bad'}`}>
                  {buildResult.ok ? `编译通过 · ${((buildResult.durationMs ?? 0) / 1000).toFixed(1)}s` : buildResult.error ?? '编译失败'}
                </span>
              )}
            </div>
            {buildResult && buildResult.errors.length > 0 && (
              <ul className="code-issues">
                {buildResult.errors.slice(0, 12).map((issue, index) => (
                  <li key={`${issue.file}-${issue.line}-${index}`}>
                    <button onClick={() => { void jumpToIssue(issue); }}>
                      <b>{issue.file.split(/[\\/]/).pop()}:{issue.line}{issue.column ? `:${issue.column}` : ''}</b>
                      <span>{issue.message}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {buildResult && buildResult.errors.length === 0 && buildResult.warnings.length > 0 && (
              <p className="code-hint">没有错误，但有 {buildResult.warnings.length} 条警告，日志里可以看到原文。</p>
            )}
            {!buildTools?.tools.length && buildTools && <p className="code-hint">{buildTools.summary}</p>}
            <pre className="code-build-log" ref={logRef}>{buildLogs.length > 0 ? buildLogs.join('\n') : '还没有编译；点右上角「编译」会把工具输出逐行显示在这里。'}</pre>
            </div>
            )}
          </div>
        </section>

        <aside className="code-log" aria-label="改动与原因">
          <span className="list-caption">改动与原因 <b>{changeLog.length}</b></span>
          {selected !== '' && (
            <div className="code-save">
              <label htmlFor="code-reason">为什么这样改</label>
              <textarea
                id="code-reason"
                value={reason}
                placeholder="例如：把转向死区从 60 调到 90，因为低速时左右轮抖动"
                onChange={(event) => setReason(event.target.value)}
                rows={2}
              />
              <div className="code-save-actions">
                <button className="primary-button" disabled={!canSave || busy} onClick={save}>
                  {busy ? '写入中' : '保存到磁盘'}
                </button>
                <button className="secondary-button small" disabled={!dirty} onClick={revert}>放弃修改</button>
              </div>
              {!canSave && dirty && <p className="code-hint">填了原因才能保存：这条记录会出现在下面的变更列表里。</p>}
              {notice && <p className="code-notice" role="status"><CheckCircle size={13} weight="fill" />{notice}</p>}
            </div>
          )}

          <div className="code-section">
            <span className="list-caption">面板写入记录</span>
            {changeLog.length === 0 && <p className="code-hint">还没有通过面板写入过文件。</p>}
            <ul className="code-log-list">
              {changeLog.map((entry) => (
                <li key={entry.id}>
                  <button onClick={() => { void openFile(entry.path); }}>
                    <span className="code-log-path">{entry.path}</span>
                    <small>{formatTime(entry.at)} · +{entry.added}/-{entry.removed}{entry.created ? ' · 新建' : ''}</small>
                    <span className="code-log-reason">{entry.reason}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="code-section">
            <span className="list-caption">仓库改动（含代理编辑）</span>
            {git === null && <p className="code-hint">正在读取 git 状态…</p>}
            {git && !git.available && <p className="code-hint">{git.detail || '当前目录不是 git 仓库'}</p>}
            {git && git.available && (
              <>
                <p className="code-hint">分支 {git.branch || '未知'} · 未提交 {git.entries.length} 个文件</p>
                <ul className="code-git-list">
                  {git.entries.map((entry) => (
                    <li key={`${entry.status}-${entry.path}`}><b>{entry.status || '·'}</b><span>{entry.path}</span></li>
                  ))}
                </ul>
                {git.commits.length > 0 && (
                  <ul className="code-commit-list">
                    {git.commits.map((commit) => (
                      <li key={commit.hash}><b>{commit.hash}</b><span>{commit.subject}</span><small>{commit.at}</small></li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
