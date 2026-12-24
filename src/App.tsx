import { useEffect, useState } from 'react';
import { ChatSidebar } from './components/ChatSidebar';
import { CodeWorkbench } from './components/CodeWorkbench';
import { ConnectionDialog } from './components/ConnectionDialog';
import { HardwareScene } from './components/HardwareScene';
import { LeftPanel } from './components/LeftPanel';
import { Oscilloscope } from './components/Oscilloscope';
import { RightPanel } from './components/RightPanel';
import { TopBar } from './components/TopBar';
import { telemetryEngine } from './lib/TelemetryEngine';
import { WEB_DEMO } from './lib/webDemo';
import { useAssemblyLayout, usePinPlan } from './store/useLayout';
import { usePackOverrides } from './store/usePackOverrides';
import { useTelemetry } from './store/useTelemetry';
import { useWorkbench } from './store/useWorkbench';

function exportHistory(): void {
  const history = telemetryEngine.getHistory();
  if (history.length === 0) return;
  const keys = Array.from(new Set(history.flatMap((frame) => Object.keys(frame.signals)))).sort();
  const rows = [
    ['timestamp', 'deviceId', 'sequence', ...keys].join(','),
    ...history.map((frame) => [
      new Date(frame.timestamp).toISOString(),
      frame.deviceId,
      frame.sequence,
      ...keys.map((key) => frame.signals[key] ?? ''),
    ].join(',')),
  ];
  const blob = new Blob([`\uFEFF${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `embedlens-${new Date().toISOString().replaceAll(':', '-').slice(0, 19)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const { connection, frame, rate, dropped, logs } = useTelemetry();
  const layout = useAssemblyLayout();
  const pinPlan = usePinPlan(layout);

  useEffect(() => {
    telemetryEngine.setPinPlan(pinPlan);
  }, [pinPlan]);

  useEffect(() => {
    void telemetryEngine.connect({ kind: 'simulation', scenario: 'normal' }).catch(() => undefined);
  }, []);

  // 装配编辑的撤销 / 重做：输入框内交给浏览器原生撤销，避免抢掉文字编辑。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        usePackOverrides.getState().undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        usePackOverrides.getState().redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const latestLog = logs.at(-1);
  return (
    <div className={`app-shell${WEB_DEMO ? ' web-demo' : ''}`}>
      {WEB_DEMO && (
        <div className="web-demo-banner" role="note">
          <strong>网页演示版 · 模拟数据</strong>
          <span>浏览器内数字样机以 20 Hz 模拟 STM32 循迹小车遥测，可试故障注入、诊断、示波器与参数下发；AI 对话、代码、录制、烧录与真实硬件连接在桌面版。</span>
        </div>
      )}
      <TopBar
        onConnect={() => setConnectionOpen(true)}
        onExport={exportHistory}
        onOpenCode={() => setCodeOpen(true)}
        onOpenChat={() => setChatOpen(true)}
      />
      <main className="workspace">
        <LeftPanel />
        <HardwareScene />
        <RightPanel />
      </main>
      <Oscilloscope />
      <ChatSidebar open={chatOpen} onClose={() => setChatOpen(false)} />
      <CodeWorkbench
        open={codeOpen}
        onClose={() => setCodeOpen(false)}
        onFlash={() => {
          useWorkbench.getState().setRightTab('flash');
          setCodeOpen(false);
        }}
      />
      <footer className="status-bar">
        <span className="status-device"><i className={`status-dot ${connection.state === 'connected' ? 'ok' : 'warning'}`} />{frame?.deviceId ?? '等待设备'}</span>
        <span>协议 <b>embedlens/1</b></span>
        <span>采样 <b>{rate} Hz</b></span>
        <span>丢帧 <b className={dropped > 0 ? 'text-warning' : ''}>{dropped}</b></span>
        <span>缓存 <b>{telemetryEngine.getHistory().length.toLocaleString()} 帧</b></span>
        <span className={`latest-log ${latestLog?.level ?? ''}`} title={latestLog?.message}>{latestLog?.message ?? '本地就绪 · 尚未连接真实硬件'}</span>
        <span className="status-right">{WEB_DEMO ? '网页演示版 · 模拟数据 · 数据不上传' : '本地处理 · 数据不上传'}</span>
      </footer>
      <ConnectionDialog open={connectionOpen} onOpenChange={setConnectionOpen} />
    </div>
  );
}
