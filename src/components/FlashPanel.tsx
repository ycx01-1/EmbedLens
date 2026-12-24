import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle, Lightning, Refresh, Warning, XCircle } from './icons';
import {
  flashFirmware,
  listBridgeFlashTools,
  readMcuTargets,
  setMcuTarget,
  type DebugPlan,
  type FlashResult,
  type FlashToolInfo,
  type McuTargetInfo,
  type DebugProbeInfo,
} from '../lib/bridgeClient';
import { useWorkbench } from '../store/useWorkbench';

const ADDRESS_PRESETS = [
  { value: '0x08000000', label: 'STM32 主 Flash' },
  { value: '0x0800FC00', label: 'STM32 末页（参数区）' },
  { value: '0x10000000', label: 'RP2040 Flash' },
  { value: '0x00000000', label: 'ESP32-S3/C3 固件起始' },
];

function previewCommand(toolId: string, file: string, address: string, plan: DebugPlan | null, port = ''): string {
  const target = file.trim() || '<固件路径>';
  if (!toolId) return `当前主控（${plan?.targetLabel ?? '未解析'}）没有可用的烧录工具`;
  if (toolId === 'openocd') {
    const args = plan && plan.openocdArgs.length > 0
      ? plan.openocdArgs.join(' ')
      : '-f interface/stlink.cfg -f target/stm32f1x.cfg';
    return `openocd ${args} -c "program ${target} ${address} verify reset exit"`;
  }
  if (toolId === 'stcgal') return `stcgal -P auto -p ${port.trim() || '<COM口>'} ${target}`;
  return `st-flash write ${target} ${address}`;
}

export function FlashPanel() {
  const { bridgeUrl } = useWorkbench();
  const [tools, setTools] = useState<FlashToolInfo[] | null>(null);
  const [summary, setSummary] = useState('');
  const [tool, setTool] = useState('');
  const [file, setFile] = useState('');
  const [address, setAddress] = useState(ADDRESS_PRESETS[0].value);
  const [port, setPort] = useState('COM5');
  const [plan, setPlan] = useState<DebugPlan | null>(null);
  const [targets, setTargets] = useState<McuTargetInfo[]>([]);
  const [probes, setProbes] = useState<DebugProbeInfo[]>([]);
  const [targetDraft, setTargetDraft] = useState('');
  const [probeDraft, setProbeDraft] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [result, setResult] = useState<FlashResult | null>(null);
  const [error, setError] = useState('');
  const logRef = useRef<HTMLPreElement>(null);

  const detect = useCallback(async () => {
    setDetecting(true);
    setError('');
    try {
      const [list, selection] = await Promise.all([listBridgeFlashTools(bridgeUrl), readMcuTargets(bridgeUrl)]);
      setTools(list.tools);
      setSummary(list.summary);
      setTool((current) => (list.tools.some((item) => item.id === current) ? current : (list.tools[0]?.id ?? '')));
      setPlan(selection.plan);
      setTargets(selection.targets);
      setProbes(selection.probes);
      setTargetDraft(selection.plan.target ?? '');
      setProbeDraft(selection.plan.probe ?? '');
      // 换主控后默认地址跟着走，用户手动改过的地址不覆盖。
      if (selection.plan.flashAddress) {
        setAddress((current) => (current === ADDRESS_PRESETS[0].value ? selection.plan.flashAddress! : current));
      }
    } catch (reason) {
      setTools(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDetecting(false);
    }
  }, [bridgeUrl]);

  const currentTarget = targets.find((item) => item.id === targetDraft) ?? null;
  const availableProbes = probes.filter((probe) => !currentTarget || probe.families.includes(currentTarget.family));
  // 烧录工具也要跟主控家族匹配：st-flash 只能写 STM32，OpenOCD 才能覆盖 ESP32 / RP2040。
  const compatibleTools = (tools ?? []).filter((item) => !plan?.family || item.families.includes(plan.family));
  const effectiveTool = compatibleTools.some((item) => item.id === tool) ? tool : (compatibleTools[0]?.id ?? '');

  // 烧录面板没有会话状态：选主控/探针就直接写进配置，地址与命令预览同步刷新。
  const applyTarget = async (targetId: string, probeId: string) => {
    setError('');
    try {
      const selection = await setMcuTarget(bridgeUrl, { target: targetId, probe: probeId });
      setPlan(selection.plan);
      setTargets(selection.targets);
      setProbes(selection.probes);
      setTargetDraft(selection.plan.target ?? '');
      setProbeDraft(selection.plan.probe ?? '');
      if (selection.plan.flashAddress) setAddress(selection.plan.flashAddress);
      setSummary(`${selection.plan.targetLabel} + ${selection.plan.probeLabel} · 默认写入 ${selection.plan.flashAddress}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const changeTarget = (id: string) => {
    const next = targets.find((item) => item.id === id);
    const familyProbes = probes.filter((probe) => !next || probe.families.includes(next.family));
    const preferred = familyProbes.find((probe) => probe.id === next?.defaultProbe) ?? familyProbes[0];
    setTargetDraft(id);
    if (preferred) setProbeDraft(preferred.id);
    void applyTarget(id, preferred?.id ?? probeDraft);
  };

  const changeProbe = (id: string) => {
    setProbeDraft(id);
    void applyTarget(targetDraft, id);
  };

  useEffect(() => {
    void detect();
  }, [detect]);

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [logs]);

  const start = async () => {
    setFlashing(true);
    setError('');
    setResult(null);
    setLogs([`提交烧录任务 → ${previewCommand(effectiveTool, file, address, plan, port)}`]);
    try {
      const outcome = await flashFirmware(bridgeUrl, {
        file: file.trim(),
        address,
        tool: effectiveTool || undefined,
        port: effectiveTool === 'stcgal' ? port.trim() : undefined,
        onLog: (line) => setLogs((current) => [...current, line].slice(-240)),
      });
      setResult(outcome);
      setLogs((current) => [
        ...current,
        outcome.ok
          ? `烧录完成 · ${outcome.tool ?? '工具'} · ${((outcome.durationMs ?? 0) / 1000).toFixed(1)}s`
          : `烧录失败 · ${outcome.error ?? '未知原因'}`,
      ].slice(-240));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setFlashing(false);
    }
  };

  const needsPort = effectiveTool === 'stcgal';
  const ready = Boolean(effectiveTool) && file.trim().length > 0 && (!needsPort || /^COM\d+$/i.test(port.trim())) && !flashing;

  return (
    <div className="flash-panel">
      <div className="record-summary">
        <div>
          <span className="eyebrow">FLASH PROGRAMMER</span>
          <strong>{flashing ? '正在写入芯片，请勿断电' : effectiveTool ? '烧录工具就绪' : '当前主控没有可用烧录工具'}</strong>
        </div>
        <span className={`record-chip ${flashing ? 'live' : ''}`}>
          <Lightning size={12} weight={flashing ? 'fill' : 'regular'} />{flashing ? 'WRITE' : 'IDLE'}
        </span>
      </div>

      <div className="record-list-header">
        <span><Lightning size={14} />本机烧录工具</span>
        <button className="secondary-button small" onClick={() => { void detect(); }} disabled={detecting || flashing}>
          <Refresh size={14} />{detecting ? '检测中' : '重新检测'}
        </button>
      </div>

      {tools === null && !error && <p className="record-hint">正在通过硬件桥检测 st-flash、OpenOCD 与 stcgal（只在桥所在机器上查找）。</p>}

      {tools && tools.length === 0 && (
        <div className="inline-error" role="alert">
          <strong>未找到烧录工具</strong>
          <span>{summary || '请安装 st-flash（stlink-tools）、OpenOCD 或 stcgal，并确保它们在 PATH 中'}</span>
          <span className="flash-install">安装完成后点「重新检测」；EmbedLens 不会自动下载或安装工具链。</span>
        </div>
      )}

      {tools && tools.length > 0 && compatibleTools.length === 0 && (
        <p className="record-hint">已安装的烧录工具都不支持 {plan?.targetLabel ?? '当前主控'}：STM32 可以用 st-flash，ESP32 / RP2040 需要 OpenOCD，STC89C52 需要 stcgal。</p>
      )}

      {compatibleTools.length > 0 && (
        <ul className="flash-tool-list">
          {compatibleTools.map((item) => (
            <li key={item.id}>
              <label>
                <input
                  type="radio"
                  name="flash-tool"
                  checked={effectiveTool === item.id}
                  disabled={flashing}
                  onChange={() => setTool(item.id)}
                />
                <span>
                  <strong>{item.name}</strong>
                  <small>{item.version || item.path}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <div className="flash-form">
        {targets.length > 0 && (
          <div className="code-target">
            <label>
              主控
              <select value={targetDraft} onChange={(event) => changeTarget(event.target.value)} disabled={flashing} aria-label="烧录主控">
                {targets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label>
              探针
              <select value={probeDraft} onChange={(event) => changeProbe(event.target.value)} disabled={flashing} aria-label="烧录探针">
                {availableProbes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <small className="code-target-plan">{plan?.source ?? '默认 ST-Link + STM32F1'}</small>
          </div>
        )}

        <label htmlFor="flash-file">固件文件</label>
        <input
          id="flash-file"
          value={file}
          spellCheck={false}
          disabled={flashing}
          placeholder="D:\firmware\line_car.bin"
          onChange={(event) => setFile(event.target.value)}
        />
        <p className="record-hint">填桥进程能读到的绝对路径；只接受 .bin / .hex / .elf，且不超过 8 MB。</p>

        {needsPort && <>
          <label htmlFor="flash-port">CH340 串口</label>
          <input
            id="flash-port"
            value={port}
            spellCheck={false}
            disabled={flashing}
            placeholder="COM5"
            onChange={(event) => setPort(event.target.value.trim())}
          />
          <p className="record-hint">stcgal 通过 USB-TTL 烧录 Intel HEX（地址已写在文件里）；握手阶段需按提示给开发板断电重上电。</p>
        </>}

        {!needsPort && <>
          <label htmlFor="flash-address">烧录地址</label>
          <input
            id="flash-address"
            value={address}
            list="flash-address-presets"
            spellCheck={false}
            disabled={flashing}
            onChange={(event) => setAddress(event.target.value.trim())}
          />
          <datalist id="flash-address-presets">
            {ADDRESS_PRESETS.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
          </datalist>
        </>}
      </div>

      <p className="flash-command">{previewCommand(effectiveTool, file, address, plan, port)}</p>

      <button className="primary-button" disabled={!ready} onClick={start}>
        {flashing ? '正在烧录，请勿断电' : '烧录到芯片'}
      </button>

      {result && (
        <p className={`flash-result ${result.ok ? 'ok' : 'bad'}`} role="status">
          {result.ok ? <CheckCircle size={15} weight="fill" /> : <XCircle size={15} weight="fill" />}
          {result.ok
            ? `烧录成功 · ${result.tool ?? '工具'} · ${((result.durationMs ?? 0) / 1000).toFixed(1)}s`
            : `烧录失败：${result.error ?? '未知原因'}`}
        </p>
      )}
      {error && <div className="inline-error" role="alert">{error}</div>}

      <pre className="flash-log" ref={logRef}>{logs.length > 0 ? logs.join('\n') : '等待烧录日志…'}</pre>

      <p className="safety-note"><Warning size={13} /> 烧录会让芯片复位，遥测会短暂中断；请先断开驱动电机电源或架空小车。</p>
    </div>
  );
}
