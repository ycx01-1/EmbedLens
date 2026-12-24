import { Aperture, Chip, DownloadSimple, ListBullets, Plug, Record } from './icons';
import { useTelemetry } from '../store/useTelemetry';
import { WEB_DEMO } from '../lib/webDemo';

export function TopBar({ onConnect, onExport, onOpenCode, onOpenChat }: { onConnect: () => void; onExport: () => void; onOpenCode: () => void; onOpenChat: () => void }) {
  const { connection, rate } = useTelemetry();
  return (
    <header className="top-bar">
      <div className="brand"><Aperture size={24} weight="duotone" /><h1>EmbedLens</h1><span>嵌入式智能调试台</span></div>
      <div className="project-breadcrumb"><span>工作空间</span><b>STM32 循迹小车</b><span className="version-tag">v0.1</span></div>
      <div className="top-actions">
        {connection.state === 'connected' && <span className="live-rate"><Record size={14} weight="fill" />{rate} Hz</span>}
        {!WEB_DEMO && <button className="secondary-button" onClick={onOpenChat}><ListBullets size={16} />对话</button>}
        {!WEB_DEMO && <button className="secondary-button" onClick={onOpenCode}><Chip size={16} />代码</button>}
        <button className="secondary-button" onClick={onExport}><DownloadSimple size={16} />导出数据</button>
        <button className={`connection-button ${connection.state}`} onClick={onConnect}>
          <i className={`status-dot ${connection.state === 'connected' ? 'ok' : connection.state === 'error' ? 'critical' : 'warning'}`} />
          <span><strong>{connection.label}</strong><small>{connection.detail}</small></span>
          <Plug size={17} />
        </button>
      </div>
    </header>
  );
}
