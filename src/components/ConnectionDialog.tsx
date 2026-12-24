import { useCallback, useEffect, useRef, useState } from 'react';
import { Bluetooth, Bridge, Cpu, PlugsConnected, Refresh, SerialPort, WifiHigh, X } from './icons';
import { SCENARIOS } from '../data/hardware';
import { telemetryEngine } from '../lib/TelemetryEngine';
import { listBridgePorts, probeBridge, type BridgeProbe } from '../lib/bridgeClient';
import { WEB_DEMO } from '../lib/webDemo';
import { useWorkbench } from '../store/useWorkbench';
import type { BridgePort, BridgeTarget, ConnectionKind } from '../types/telemetry';

type BridgeMode = 'serial' | 'tcp' | 'udp';

export function ConnectionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<ConnectionKind>(WEB_DEMO ? 'simulation' : 'bridge');
  const [baudRate, setBaudRate] = useState(115200);
  const [url, setUrl] = useState('ws://192.168.4.1:81');
  const [bridgeMode, setBridgeMode] = useState<BridgeMode>('serial');
  const [portPath, setPortPath] = useState('');
  const [portBaud, setPortBaud] = useState(115200);
  const [serialProtocol, setSerialProtocol] = useState<'embedlens/1' | 'mcu51-shell'>('embedlens/1');
  const [tcpHost, setTcpHost] = useState('192.168.4.1');
  const [tcpPort, setTcpPort] = useState(8266);
  const [udpHost, setUdpHost] = useState('192.168.4.1');
  const [udpPort, setUdpPort] = useState(9000);
  const [udpLocalPort, setUdpLocalPort] = useState(0);
  const [ports, setPorts] = useState<BridgePort[]>([]);
  const [bridgeState, setBridgeState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [bridgeError, setBridgeError] = useState('');
  const [probe, setProbe] = useState<BridgeProbe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { scenario, setScenario, bridgeUrl, setBridgeUrl } = useWorkbench();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const refreshPorts = useCallback(async () => {
    setBridgeState('loading');
    setBridgeError('');
    try {
      const [listed, info] = await Promise.all([listBridgePorts(bridgeUrl), probeBridge(bridgeUrl)]);
      setPorts(listed);
      setProbe(info);
      setBridgeState('ready');
      setPortPath((current) => current || listed[0]?.path || '');
    } catch (reason) {
      setBridgeState('error');
      setProbe(null);
      setBridgeError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [bridgeUrl]);

  useEffect(() => {
    if (open && kind === 'bridge') void refreshPorts();
  }, [open, kind, refreshPorts]);

  const buildTarget = (): BridgeTarget => {
    if (bridgeMode === 'serial') return { kind: 'serial', path: portPath, baudRate: portBaud, protocol: serialProtocol };
    if (bridgeMode === 'tcp') return { kind: 'tcp', host: tcpHost.trim(), port: tcpPort };
    return { kind: 'udp', host: udpHost.trim(), port: udpPort, localPort: udpLocalPort };
  };

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      if (kind === 'simulation') await telemetryEngine.connect({ kind, scenario });
      else if (kind === 'serial') await telemetryEngine.connect({ kind, baudRate });
      else if (kind === 'bluetooth') await telemetryEngine.connect({ kind });
      else if (kind === 'websocket') await telemetryEngine.connect({ kind, url });
      else {
        setBridgeUrl(bridgeUrl);
        await telemetryEngine.connect({ kind: 'bridge', url: bridgeUrl, mode: 'live', target: buildTarget() });
      }
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const allOptions = [
    { id: 'bridge' as const, title: '硬件桥（推荐）', detail: '桌面桥独占串口 / TCP / UDP', icon: <Bridge size={22} /> },
    { id: 'simulation' as const, title: '数字样机', detail: '无需硬件，复现典型故障', icon: <Cpu size={22} /> },
    { id: 'serial' as const, title: '浏览器串口', detail: 'Web Serial · 仅开发者备选', icon: <SerialPort size={22} /> },
    { id: 'bluetooth' as const, title: '浏览器 BLE', detail: 'Nordic UART · 仅开发者备选', icon: <Bluetooth size={22} /> },
    { id: 'websocket' as const, title: '设备 Wi-Fi', detail: '直连设备 WebSocket', icon: <WifiHigh size={22} /> },
  ];
  // 网页演示版不依赖桌面硬件桥，只提供浏览器内数字样机。
  const options = WEB_DEMO ? allOptions.filter((option) => option.id === 'simulation') : allOptions;

  const disabled = busy
    || (kind === 'websocket' && !url.trim())
    || (kind === 'bridge' && bridgeMode === 'serial' && !portPath)
    || (kind === 'bridge' && bridgeMode !== 'serial' && !(bridgeMode === 'tcp' ? tcpHost : udpHost).trim());

  return (
    <dialog ref={dialogRef} className="connection-dialog" aria-labelledby="connection-title">
      <div className="dialog-content">
        <header className="dialog-header">
          <div><span className="eyebrow">DATA LINK</span><h2 id="connection-title">连接调试目标</h2><p>所有连接共用同一份遥测协议、诊断规则与波形记录。</p></div>
          <button className="icon-button" aria-label="关闭连接窗口" onClick={() => onOpenChange(false)}><X size={20} /></button>
        </header>
        <div className="transport-grid">
          {options.map((option) => (
            <button key={option.id} className={`transport-option ${kind === option.id ? 'selected' : ''}`} onClick={() => { setKind(option.id); setError(''); }} aria-pressed={kind === option.id}>
              {option.icon}<span><strong>{option.title}</strong><small>{option.detail}</small></span>
            </button>
          ))}
        </div>

        <div className="connection-settings">
          {kind === 'bridge' && <>
            <label htmlFor="bridge-url">硬件桥地址</label>
            <input
              id="bridge-url"
              type="text"
              value={bridgeUrl}
              spellCheck={false}
              onChange={(event) => setBridgeUrl(event.target.value)}
              onBlur={() => { void refreshPorts(); }}
              placeholder="ws://127.0.0.1:8787/control"
            />
            <div className="bridge-status">
              <span className={`status-dot ${bridgeState === 'ready' ? 'ok' : bridgeState === 'error' ? 'critical' : 'warning'}`} />
              <span>
                {bridgeState === 'loading' && '正在探测硬件桥…'}
                {bridgeState === 'ready' && probe && `桥 v${probe.version} 已就绪 · 能力 ${probe.capabilities.join(' / ')}`}
                {bridgeState === 'error' && `桥未运行：${bridgeError}`}
                {bridgeState === 'idle' && '尚未探测'}
              </span>
              <button className="secondary-button small" onClick={() => { void refreshPorts(); }}><Refresh size={14} />重新探测</button>
            </div>

            <div className="bridge-mode">
              {([
                { id: 'serial' as const, label: '串口 / 经典蓝牙 COM' },
                { id: 'tcp' as const, label: 'TCP' },
                { id: 'udp' as const, label: 'UDP' },
              ]).map((item) => (
                <button key={item.id} className={bridgeMode === item.id ? 'active' : ''} onClick={() => setBridgeMode(item.id)}>{item.label}</button>
              ))}
            </div>

            {bridgeMode === 'serial' && <>
              <label htmlFor="bridge-port">串口</label>
              <select id="bridge-port" value={portPath} onChange={(event) => setPortPath(event.target.value)}>
                {ports.length === 0 && <option value="">未发现串口，请检查连接后重新探测</option>}
                {ports.map((port) => (
                  <option key={port.path} value={port.path}>
                    {port.path} · {port.label}{port.kind === 'bluetooth' ? '（经典蓝牙）' : ''}
                  </option>
                ))}
              </select>
              <label htmlFor="bridge-protocol">串口协议</label>
              <select
                id="bridge-protocol"
                value={serialProtocol}
                onChange={(event) => {
                  const next = event.target.value as 'embedlens/1' | 'mcu51-shell';
                  setSerialProtocol(next);
                  if (next === 'mcu51-shell') setPortBaud(9600);
                }}
              >
                <option value="embedlens/1">EmbedLens 原生 JSON 遥测（STM32 / ESP32 等）</option>
                <option value="mcu51-shell">AI51 文本 Shell（STC89C52 / mcu51）</option>
              </select>
              <label htmlFor="bridge-baud">波特率</label>
              <select id="bridge-baud" value={portBaud} onChange={(event) => setPortBaud(Number(event.target.value))}>
                {[9600, 57600, 115200, 230400, 460800, 921600].map((rate) => <option key={rate} value={rate}>{rate.toLocaleString()} baud</option>)}
              </select>
              <p>
                {serialProtocol === 'mcu51-shell'
                  ? '桥会把 AI51 的 i / p / l / s / w 命令与响应双向翻译成统一遥测帧，固件无需改动；波特率固定 9600 8N1。'
                  : '桥进程独占 COM 口，浏览器不再与其它程序争抢句柄。HC-05 需先在 Windows 配对形成 COM 口。'}
              </p>
            </>}

            {bridgeMode === 'tcp' && <>
              <label htmlFor="bridge-tcp-host">设备 IP</label>
              <input id="bridge-tcp-host" value={tcpHost} spellCheck={false} onChange={(event) => setTcpHost(event.target.value)} placeholder="192.168.4.1" />
              <label htmlFor="bridge-tcp-port">TCP 端口</label>
              <input id="bridge-tcp-port" type="number" min={1} max={65535} value={tcpPort} onChange={(event) => setTcpPort(Number(event.target.value))} />
              <p>适用于 ESP32 / 树莓派等自带 TCP 透传服务的设备，链路断开后桥会自动重连。</p>
            </>}

            {bridgeMode === 'udp' && <>
              <label htmlFor="bridge-udp-host">设备 IP</label>
              <input id="bridge-udp-host" value={udpHost} spellCheck={false} onChange={(event) => setUdpHost(event.target.value)} placeholder="192.168.4.1" />
              <div className="field-row">
                <div><label htmlFor="bridge-udp-port">设备端口</label>
                  <input id="bridge-udp-port" type="number" min={1} max={65535} value={udpPort} onChange={(event) => setUdpPort(Number(event.target.value))} /></div>
                <div><label htmlFor="bridge-udp-local">本地端口（0 为随机）</label>
                  <input id="bridge-udp-local" type="number" min={0} max={65535} value={udpLocalPort} onChange={(event) => setUdpLocalPort(Number(event.target.value))} /></div>
              </div>
              <p>UDP 延迟最低但不保证送达，适合高频单向遥测；参数写入建议改用 TCP 或串口。</p>
            </>}
          </>}

          {kind === 'simulation' && <>
            <label htmlFor="connection-scenario">初始故障场景</label>
            <select id="connection-scenario" value={scenario} onChange={(event) => setScenario(event.target.value as typeof scenario)}>
              {SCENARIOS.map((item) => <option value={item.id} key={item.id}>{item.label} · {item.description}</option>)}
            </select>
            <p>仿真仅用于验证软件与诊断规则，界面始终显示“数字样机”，不会冒充真实硬件数据。</p>
          </>}
          {kind === 'serial' && <>
            <label htmlFor="serial-baud">波特率</label>
            <select id="serial-baud" value={baudRate} onChange={(event) => setBaudRate(Number(event.target.value))}>
              {[9600, 57600, 115200, 230400, 460800, 921600].map((rate) => <option key={rate} value={rate}>{rate.toLocaleString()} baud</option>)}
            </select>
            <p>浏览器将请求串口权限，且会独占该端口；桌面使用请优先选择「硬件桥」。</p>
          </>}
          {kind === 'bluetooth' && <>
            <div className="setting-title"><Bluetooth size={20} /><strong>低功耗蓝牙遥测</strong></div>
            <p>适用于支持 Nordic UART Service 的 BLE 模块。HC-05 是经典蓝牙，请使用「硬件桥 → 串口」。</p>
          </>}
          {kind === 'websocket' && <>
            <label htmlFor="websocket-url">设备 WebSocket 地址</label>
            <input id="websocket-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="ws://192.168.4.1:81" spellCheck={false} />
            <p>设备与电脑需处于同一网络。需要桥自动重连、录制与回放时请改用「硬件桥 → TCP/UDP」。</p>
          </>}
        </div>

        {error && <div className="inline-error" role="alert"><strong>连接未完成</strong><span>{error}</span></div>}
        <div className="protocol-note"><PlugsConnected size={18} /><span>
          {serialProtocol === 'mcu51-shell' && kind === 'bridge' && bridgeMode === 'serial'
            ? 'AI51 Shell 桥接：固件行原样显示在日志中，桥同时生成 <code>embedlens/1</code> 遥测帧与 <code>parameter.ack</code>，支持示波器、录制与回放。'
            : '帧格式：每行一个 JSON 对象，协议字段 <code>embedlens/1</code>。参数写入带请求 ID，设备用 <code>parameter.ack</code> 显式确认。'}
        </span></div>
        <footer className="dialog-footer">
          {telemetryEngine.getSnapshot().connection.state === 'connected' && <button className="secondary-button" onClick={() => { void telemetryEngine.disconnect(); onOpenChange(false); }}>断开当前连接</button>}
          <span />
          <button className="secondary-button" onClick={() => onOpenChange(false)}>取消</button>
          <button className="primary-button" disabled={disabled} onClick={connect}>{busy ? '正在连接' : '连接并开始采集'}</button>
        </footer>
      </div>
    </dialog>
  );
}
