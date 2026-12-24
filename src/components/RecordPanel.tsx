import { useCallback, useEffect, useState } from 'react';
import { BookmarkSimple, ClockCounterClockwise, Database, Pause, Play, Record, Refresh, Stop } from './icons';
import { telemetryEngine } from '../lib/TelemetryEngine';
import { listBridgeBookmarks, listBridgeRecordings } from '../lib/bridgeClient';
import { useTelemetry } from '../store/useTelemetry';
import { useWorkbench } from '../store/useWorkbench';
import type { RecordingBookmark, RecordingSummary } from '../types/telemetry';

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

function targetLabel(recording: RecordingSummary): string {
  const target = recording.target;
  if (!target) return '未知链路';
  if (target.kind === 'serial') return `${target.path} · ${target.baudRate} baud`;
  return `${target.kind.toUpperCase()} ${target.host}:${target.port}`;
}

export function RecordPanel() {
  const { connection, replay, frame } = useTelemetry();
  const { bridgeUrl } = useWorkbench();
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [bookmarks, setBookmarks] = useState<RecordingBookmark[]>([]);
  const [label, setLabel] = useState('循迹小车路测');
  const [bookmarkLabel, setBookmarkLabel] = useState('');
  const [activeRecordingId, setActiveRecordingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState('');
  const [rate, setRate] = useState(1);

  const bridgeConnected = connection.kind === 'bridge' && connection.state === 'connected';

  const loadRecordings = useCallback(async () => {
    setState('loading');
    setError('');
    try {
      setRecordings(await listBridgeRecordings(bridgeUrl));
      setState('ready');
    } catch (reason) {
      setState('error');
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [bridgeUrl]);

  useEffect(() => {
    void loadRecordings();
  }, [loadRecordings]);

  useEffect(() => {
    if (!replay) {
      setBookmarks([]);
      return;
    }
    let cancelled = false;
    listBridgeBookmarks(bridgeUrl, replay.recordingId)
      .then((items) => { if (!cancelled) setBookmarks(items); })
      .catch(() => { if (!cancelled) setBookmarks([]); });
    return () => { cancelled = true; };
  }, [bridgeUrl, replay?.recordingId, replay?.state]);

  const startRecording = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await telemetryEngine.startRecording(label.trim() || '未命名录制');
      setActiveRecordingId(result.recordingId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const stopRecording = async () => {
    setBusy(true);
    setError('');
    try {
      await telemetryEngine.stopRecording();
      setActiveRecordingId('');
      await loadRecordings();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const startReplay = async (recording: RecordingSummary) => {
    setBusy(true);
    setError('');
    try {
      await telemetryEngine.connect({
        kind: 'bridge',
        url: bridgeUrl,
        mode: 'replay',
        replayId: recording.id,
        rate,
        label: recording.label,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const addBookmark = async () => {
    if (!replay) return;
    setBusy(true);
    try {
      await telemetryEngine.addBookmark(replay.recordingId, frame?.timestamp ?? replay.position, bookmarkLabel.trim() || '书签');
      setBookmarkLabel('');
      setBookmarks(await listBridgeBookmarks(bridgeUrl, replay.recordingId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const progress = replay && replay.total > 0 ? Math.min(100, (replay.index / replay.total) * 100) : 0;

  return (
    <div className="records-panel">
      <div className="record-summary">
        <div>
          <span className="eyebrow">SESSION RECORDER</span>
          <strong>{activeRecordingId ? '正在录制设备数据' : bridgeConnected ? '已连接，可开始录制' : '需要硬件桥连接'}</strong>
        </div>
        <span className={`record-chip ${activeRecordingId ? 'live' : ''}`}>
          <Record size={12} weight={activeRecordingId ? 'fill' : 'regular'} />{activeRecordingId ? 'REC' : 'IDLE'}
        </span>
      </div>

      <div className="record-controls">
        <label htmlFor="record-label">录制名称</label>
        <div className="field-row">
          <input id="record-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} disabled={Boolean(activeRecordingId)} />
          {activeRecordingId
            ? <button className="primary-button" disabled={busy} onClick={stopRecording}><Stop size={14} weight="fill" />停止并入库</button>
            : <button className="primary-button" disabled={busy || !bridgeConnected} onClick={startRecording}><Record size={14} weight="fill" />开始录制</button>}
        </div>
        <p className="record-hint">录制内容为原始设备数据行与主机命令，时间戳统一由桥写入 SQLite；停止后可直接回放比对。</p>
      </div>

      <div className="record-list-header">
        <span><Database size={14} />录制库</span>
        <button className="secondary-button small" onClick={() => { void loadRecordings(); }} disabled={state === 'loading'}><Refresh size={14} />刷新</button>
      </div>

      {state === 'error' && <div className="inline-error" role="alert"><strong>录制库不可用</strong><span>{error}</span></div>}

      <div className="record-list">
        {recordings.length === 0 && state !== 'loading' && (
          <div className="record-empty">
            <ClockCounterClockwise size={30} weight="thin" />
            <strong>还没有录制</strong>
            <p>通过硬件桥连接设备后，点击「开始录制」，桥会把每一帧与每一条参数命令写入本地记录库。</p>
          </div>
        )}
        {recordings.map((recording) => (
          <article className="record-item" key={recording.id}>
            <div className="record-item-main">
              <strong>{recording.label}</strong>
              <small>{formatTime(recording.startedAt)} · {targetLabel(recording)}</small>
            </div>
            <div className="record-item-meta">
              <span>{recording.frameCount.toLocaleString()} 帧</span>
              <span>{(recording.byteCount / 1024).toFixed(1)} KB</span>
              <span>{recording.deviceId ?? '未识别设备'}</span>
            </div>
            <div className="record-item-actions">
              <label htmlFor={`rate-${recording.id}`}>倍速</label>
              <select id={`rate-${recording.id}`} value={rate} onChange={(event) => setRate(Number(event.target.value))}>
                {[0.5, 1, 2, 4, 8].map((item) => <option key={item} value={item}>{item}×</option>)}
              </select>
              <button className="secondary-button small" disabled={busy || replay?.recordingId === recording.id} onClick={() => { void startReplay(recording); }}>
                <Play size={14} weight="fill" />回放
              </button>
            </div>
          </article>
        ))}
      </div>

      {replay && (
        <div className="replay-panel">
          <div className="replay-head">
            <strong>回放 · {replay.label}</strong>
            <span className={`replay-state ${replay.state}`}>{replay.state === 'paused' ? '已暂停' : replay.state === 'finished' ? '回放结束' : '播放中'}</span>
          </div>
          <div className="replay-progress" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${progress}%` }} />
          </div>
          <div className="replay-meta">
            <span>{replay.index} / {replay.total} 帧</span>
            <span>{replay.rate}× 倍速</span>
            <span>{new Date(replay.position).toLocaleTimeString('zh-CN')}</span>
          </div>
          <div className="replay-actions">
            <button className="secondary-button small" onClick={() => { void telemetryEngine.controlReplay(replay.state === 'paused' ? 'resume' : 'pause'); }}>
              {replay.state === 'paused' ? <><Play size={14} />继续</> : <><Pause size={14} />暂停</>}
            </button>
            <label className="rate-slider" htmlFor="replay-rate">速度
              <input
                id="replay-rate"
                type="range"
                min={0.5}
                max={8}
                step={0.5}
                value={replay.rate}
                onChange={(event) => { void telemetryEngine.controlReplay('rate', Number(event.target.value)); }}
              />
            </label>
            <button className="secondary-button small" onClick={() => { void telemetryEngine.disconnect(); }}><Stop size={14} />停止回放</button>
          </div>
          <div className="bookmark-controls">
            <input value={bookmarkLabel} onChange={(event) => setBookmarkLabel(event.target.value)} placeholder="书签备注，例如「开始跑偏」" maxLength={40} />
            <button className="secondary-button small" disabled={busy} onClick={addBookmark}><BookmarkSimple size={14} />标记当前帧</button>
          </div>
          {bookmarks.length > 0 && (
            <ul className="bookmark-list">
              {bookmarks.map((bookmark) => (
                <li key={bookmark.id}>
                  <button onClick={() => { void telemetryEngine.controlReplay('seek', bookmark.ts); }}>
                    <BookmarkSimple size={13} weight="fill" />
                    <span>{bookmark.label}</span>
                    <small>{new Date(bookmark.ts).toLocaleTimeString('zh-CN')}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error && state !== 'error' && <div className="inline-error" role="alert">{error}</div>}
    </div>
  );
}
