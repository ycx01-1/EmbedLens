import { useEffect, useRef, useState } from 'react';
import { DownloadSimple, Pause, Play, Waveform } from './icons';
import { SCOPE_CHANNELS } from '../data/hardware';
import { downloadText } from '../lib/download';
import { buildScopeCsv, scopeFileStamp } from '../lib/scopeCsv';
import { crossesBetween } from '../lib/scopeTrigger';
import { telemetryEngine } from '../lib/TelemetryEngine';
import { useTelemetry } from '../store/useTelemetry';
import { useWorkbench } from '../store/useWorkbench';

export function Oscilloscope() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [timeWindow, setTimeWindow] = useState(10);
  const { visibleChannels, toggleChannel } = useWorkbench();
  const { frame, paused, connection } = useTelemetry();
  const frameRef = useRef(frame);
  const pausedRef = useRef(paused);
  frameRef.current = frame;
  pausedRef.current = paused;
  const channels = SCOPE_CHANNELS.filter((channel) => visibleChannels.includes(channel.key));
  const channelKey = channels.map((channel) => channel.key).join(',');
  const [triggerChannel, setTriggerChannel] = useState('line.error');
  const [triggerThreshold, setTriggerThreshold] = useState(0.1);
  const [armed, setArmed] = useState(false);
  const [triggerAt, setTriggerAt] = useState<number | null>(null);
  const previousFrame = useRef(frame);
  const triggerAtRef = useRef(triggerAt);
  triggerAtRef.current = triggerAt;

  useEffect(() => {
    const before = previousFrame.current;
    previousFrame.current = frame;
    if (!armed || paused || !frame) return;
    if (crossesBetween(before, frame, { channel: triggerChannel, threshold: triggerThreshold, direction: 'rising' })) {
      setTriggerAt(frame.timestamp);
      setArmed(false);
      telemetryEngine.setPaused(true);
    }
  }, [frame, armed, paused, triggerChannel, triggerThreshold]);

  const exportCsv = () => {
    const history = telemetryEngine.getHistory();
    const end = paused && frame ? frame.timestamp : (history.at(-1)?.timestamp ?? Date.now());
    const start = end - timeWindow * 1000;
    const csv = buildScopeCsv(history, channels, { start, end });
    downloadText(`embedlens-scope-${scopeFileStamp(end)}.csv`, csv, 'text/csv;charset=utf-8');
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    let animation = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = bounds.width;
      height = bounds.height;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const draw = () => {
      context.clearRect(0, 0, width, height);
      const left = 48;
      const right = 20;
      const top = 12;
      const bottom = 24;
      const plotWidth = Math.max(1, width - left - right);
      const plotHeight = Math.max(1, height - top - bottom);
      const history = telemetryEngine.getHistory();
      const end = pausedRef.current && frameRef.current ? frameRef.current.timestamp : (history.at(-1)?.timestamp ?? Date.now());
      const start = end - timeWindow * 1000;
      const samples = history.filter((item) => item.timestamp >= start);

      context.lineWidth = 1;
      context.font = '10px "JetBrains Mono", monospace';
      context.fillStyle = '#71817e';
      context.strokeStyle = 'rgba(151, 177, 170, 0.11)';
      for (let row = 0; row <= 4; row += 1) {
        const y = top + (plotHeight * row) / 4;
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(width - right, y);
        context.stroke();
      }
      for (let column = 0; column <= 10; column += 1) {
        const x = left + (plotWidth * column) / 10;
        context.beginPath();
        context.moveTo(x, top);
        context.lineTo(x, height - bottom);
        context.stroke();
        if (column % 2 === 0) {
          const seconds = -timeWindow + (timeWindow * column) / 10;
          context.fillText(`${seconds}s`, x - 10, height - 7);
        }
      }
      context.fillText('AUTO', 8, top + 8);
      context.fillText(`${samples.length}`, 8, height - bottom);

      for (const channel of channels) {
        const values = samples.map((sample) => sample.signals[channel.key]).filter(Number.isFinite);
        if (values.length === 0) continue;
        let minimum = Math.min(...values);
        let maximum = Math.max(...values);
        const padding = Math.max((maximum - minimum) * 0.18, channel.key === 'line.error' ? 0.08 : 0.02);
        minimum -= padding;
        maximum += padding;
        const range = Math.max(0.0001, maximum - minimum);
        const stride = Math.max(1, Math.floor(samples.length / Math.max(1, plotWidth * 1.5)));
        context.strokeStyle = channel.color;
        context.lineWidth = 1.5;
        context.lineJoin = 'round';
        context.beginPath();
        let started = false;
        for (let index = 0; index < samples.length; index += stride) {
          const sample = samples[index];
          const value = sample.signals[channel.key];
          if (!Number.isFinite(value)) {
            started = false;
            continue;
          }
          const x = left + ((sample.timestamp - start) / (timeWindow * 1000)) * plotWidth;
          const y = top + (1 - (value - minimum) / range) * plotHeight;
          if (!started) context.moveTo(x, y);
          else context.lineTo(x, y);
          started = true;
        }
        context.stroke();
      }

      const trigger = triggerAtRef.current;
      if (trigger !== null && trigger >= start && trigger <= end) {
        const x = left + ((trigger - start) / (timeWindow * 1000)) * plotWidth;
        context.save();
        context.strokeStyle = '#e5b86b';
        context.setLineDash([4, 4]);
        context.beginPath();
        context.moveTo(x, top);
        context.lineTo(x, height - bottom);
        context.stroke();
        context.restore();
        context.fillStyle = '#e5b86b';
        context.fillText('T', x + 3, top + 9);
      }
      animation = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(animation);
      observer.disconnect();
    };
  }, [channelKey, timeWindow]);

  return (
    <section className="scope-panel" aria-label="实时示波器">
      <header className="panel-header scope-header">
        <div className="panel-title"><Waveform size={17} /><span>实时示波器</span><span className="subtle-label">独立自动量程</span></div>
        <div className="scope-actions">
          <div className="scope-trigger">
            <select aria-label="触发通道" value={triggerChannel} onChange={(event) => setTriggerChannel(event.target.value)}>
              {SCOPE_CHANNELS.map((channel) => <option key={channel.key} value={channel.key}>{channel.label}</option>)}
            </select>
            <input
              aria-label="触发阈值"
              type="number"
              step="0.1"
              value={triggerThreshold}
              onChange={(event) => setTriggerThreshold(Number(event.target.value))}
            />
            <button
              className={`scope-trigger-arm ${armed ? 'armed' : ''}`}
              onClick={() => { setTriggerAt(null); setArmed(!armed); }}
              title="通道上升到阈值时暂停并在波形上标出触发点"
            >
              {armed ? '等待触发' : '单次触发'}
            </button>
          </div>
          <select aria-label="波形时间窗口" value={timeWindow} onChange={(event) => setTimeWindow(Number(event.target.value))}>
            <option value={5}>5 秒</option>
            <option value={10}>10 秒</option>
            <option value={30}>30 秒</option>
          </select>
          <button className="icon-button" onClick={exportCsv} aria-label="导出波形 CSV" title="导出当前窗口的波形 CSV">
            <DownloadSimple size={17} />
          </button>
          <button className="icon-button" onClick={() => telemetryEngine.setPaused(!paused)} aria-label={paused ? '继续显示' : '暂停显示'} title={paused ? '继续显示' : '暂停显示'}>
            {paused ? <Play size={17} weight="fill" /> : <Pause size={17} />}
          </button>
        </div>
      </header>
      <div className="channel-strip">
        {SCOPE_CHANNELS.map((channel) => {
          const active = visibleChannels.includes(channel.key);
          const value = frame?.signals[channel.key];
          return (
            <button
              key={channel.key}
              className={`channel-toggle ${active ? 'active' : ''}`}
              onClick={() => toggleChannel(channel.key)}
              aria-pressed={active}
              style={{ '--channel-color': channel.color } as React.CSSProperties}
            >
              <span className="channel-line" />
              <span>{channel.label}</span>
              <strong>{value === undefined ? '—' : value.toFixed(channel.precision)} <small>{channel.unit}</small></strong>
            </button>
          );
        })}
      </div>
      <div className="scope-canvas-wrap">
        <canvas ref={canvasRef} aria-label="实时数据波形图" />
        {connection.state === 'disconnected' && <div className="scope-empty">连接设备后开始记录波形</div>}
        {paused && <span className="paused-indicator">显示已暂停 · 后台继续记录</span>}
      </div>
    </section>
  );
}
