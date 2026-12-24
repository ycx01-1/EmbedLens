/**
 * 回放器：按录制时的原始时间戳（可按倍速缩放）把原始 JSON 行重新推给界面，
 * 因此回放与实时链路共用同一套解析、诊断和波形渲染路径。
 */
export class Replayer {
  constructor({ store, emit }) {
    this.store = store;
    this.emit = emit;
    this.frames = [];
    this.index = 0;
    this.rate = 1;
    this.paused = false;
    this.timer = null;
    this.lastTs = 0;
    this.recording = null;
    this.finished = false;
  }

  open({ recordingId, rate = 1, requestId }) {
    const recording = this.store.getRecording(recordingId);
    if (!recording) throw new Error('找不到该录制，可能已被删除');
    const frames = this.store.readFrames(recordingId);
    if (frames.length === 0) throw new Error('该录制没有任何数据帧');
    this.close();

    this.recording = recording;
    this.frames = frames;
    this.index = 0;
    this.rate = clampRate(rate);
    this.paused = false;
    this.finished = false;
    this.lastTs = frames[0].ts;

    this.emit({
      type: 'replay.opened',
      requestId,
      recordingId,
      label: recording.label,
      frameCount: frames.length,
      rate: this.rate,
      startedAt: frames[0].ts,
      endedAt: frames[frames.length - 1].ts,
      bookmarks: this.store.listBookmarks(recordingId),
      commands: this.store.readCommands(recordingId),
    });
    this.emit({ type: 'state', state: 'connected', detail: `回放 · ${recording.label} · ${this.rate}×` });
    this.schedule();
    return { recordingId, frameCount: frames.length, label: recording.label };
  }

  schedule() {
    if (this.paused || this.finished) return;
    const frame = this.frames[this.index];
    if (!frame) {
      this.finished = true;
      this.emit({ type: 'replay.state', state: 'finished', position: this.lastTs, index: this.index, total: this.frames.length });
      return;
    }
    const delay = Math.min(5000, Math.max(0, (frame.ts - this.lastTs) / this.rate));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.emit({ type: 'line', data: frame.line });
      this.lastTs = frame.ts;
      this.index += 1;
      if (this.index % 10 === 0) {
        this.emit({ type: 'replay.state', state: 'playing', position: frame.ts, index: this.index, total: this.frames.length });
      }
      this.schedule();
    }, delay);
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.emit({ type: 'replay.state', state: 'paused', position: this.lastTs, index: this.index, total: this.frames.length });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.emit({ type: 'replay.state', state: 'playing', position: this.lastTs, index: this.index, total: this.frames.length });
    this.schedule();
  }

  setRate(rate) {
    this.rate = clampRate(rate);
    this.emit({ type: 'replay.state', state: this.paused ? 'paused' : 'playing', rate: this.rate, position: this.lastTs, index: this.index, total: this.frames.length });
  }

  seek({ ts }) {
    if (!Number.isFinite(ts)) return;
    const index = this.frames.findIndex((frame) => frame.ts >= ts);
    const next = index === -1 ? this.frames.length : index;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.finished = false;
    this.index = next;
    this.lastTs = this.frames[next]?.ts ?? this.lastTs;
    this.emit({ type: 'replay.state', state: this.paused ? 'paused' : 'playing', position: this.lastTs, index: this.index, total: this.frames.length });
    this.schedule();
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.frames = [];
    this.recording = null;
    this.index = 0;
  }
}

function clampRate(rate) {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(16, Math.max(0.1, rate));
}
