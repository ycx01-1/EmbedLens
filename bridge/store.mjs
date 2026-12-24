import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  target TEXT NOT NULL,
  device_id TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  frame_count INTEGER NOT NULL DEFAULT 0,
  byte_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS frames (
  recording_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  line TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS frames_by_recording ON frames (recording_id, seq);
CREATE TABLE IF NOT EXISTS commands (
  recording_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS commands_by_recording ON commands (recording_id, ts);
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recording_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookmarks_by_recording ON bookmarks (recording_id, ts);
`;

/**
 * 记录库：使用 Node 内置 node:sqlite（无需本地编译），单文件落盘。
 * 帧以原始 JSON 文本入库，回放时与实时链路走完全相同的解析路径。
 */
export class RecordingStore {
  constructor(file) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec(SCHEMA);
    this.statements = {
      insertRecording: this.db.prepare(
        'INSERT INTO recordings (id, label, target, device_id, started_at, frame_count, byte_count) VALUES (?, ?, ?, ?, ?, 0, 0)',
      ),
      finishRecording: this.db.prepare('UPDATE recordings SET ended_at = ?, frame_count = ?, byte_count = ? WHERE id = ?'),
      setDeviceId: this.db.prepare('UPDATE recordings SET device_id = ? WHERE id = ?'),
      insertFrame: this.db.prepare('INSERT INTO frames (recording_id, seq, ts, line) VALUES (?, ?, ?, ?)'),
      insertCommand: this.db.prepare('INSERT INTO commands (recording_id, ts, request_id, type, payload) VALUES (?, ?, ?, ?, ?)'),
      listRecordings: this.db.prepare(
        'SELECT id, label, target, device_id, started_at, ended_at, frame_count, byte_count FROM recordings ORDER BY started_at DESC LIMIT ?',
      ),
      getRecording: this.db.prepare(
        'SELECT id, label, target, device_id, started_at, ended_at, frame_count, byte_count FROM recordings WHERE id = ?',
      ),
      listFrames: this.db.prepare('SELECT seq, ts, line FROM frames WHERE recording_id = ? ORDER BY seq ASC LIMIT ? OFFSET ?'),
      countFrames: this.db.prepare('SELECT COUNT(*) AS total FROM frames WHERE recording_id = ?'),
      listCommands: this.db.prepare('SELECT ts, request_id, type, payload FROM commands WHERE recording_id = ? ORDER BY ts ASC LIMIT ?'),
      insertBookmark: this.db.prepare('INSERT INTO bookmarks (recording_id, ts, label, created_at) VALUES (?, ?, ?, ?)'),
      listBookmarks: this.db.prepare('SELECT id, recording_id, ts, label, created_at FROM bookmarks WHERE recording_id = ? ORDER BY ts ASC'),
      deleteBookmark: this.db.prepare('DELETE FROM bookmarks WHERE id = ?'),
    };
  }

  createRecording({ label, target }) {
    const id = `rec-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    this.statements.insertRecording.run(id, label, JSON.stringify(target), null, Date.now());
    return id;
  }

  setDeviceId(recordingId, deviceId) {
    this.statements.setDeviceId.run(deviceId, recordingId);
  }

  appendFrames(recordingId, rows) {
    if (rows.length === 0) return;
    this.transaction(() => {
      for (const row of rows) this.statements.insertFrame.run(recordingId, row.seq, row.ts, row.line);
    });
  }

  appendCommand(recordingId, { requestId, type, payload, ts }) {
    this.statements.insertCommand.run(recordingId, ts ?? Date.now(), requestId, type, JSON.stringify(payload));
  }

  finishRecording(recordingId, { frameCount, byteCount }) {
    this.statements.finishRecording.run(Date.now(), frameCount, byteCount, recordingId);
  }

  listRecordings(limit = 50) {
    return this.statements.listRecordings.all(limit).map(mapRecording);
  }

  getRecording(recordingId) {
    const row = this.statements.getRecording.get(recordingId);
    return row ? mapRecording(row) : null;
  }

  countFrames(recordingId) {
    return this.statements.countFrames.get(recordingId)?.total ?? 0;
  }

  readFrames(recordingId, limit = 100_000) {
    return this.statements.listFrames.all(recordingId, limit, 0);
  }

  readCommands(recordingId, limit = 500) {
    return this.statements.listCommands.all(recordingId, limit).map((row) => ({
      ts: row.ts,
      requestId: row.request_id,
      type: row.type,
      payload: safeParse(row.payload),
    }));
  }

  addBookmark(recordingId, { ts, label }) {
    const createdAt = Date.now();
    const result = this.statements.insertBookmark.run(recordingId, ts, label, createdAt);
    return { id: Number(result.lastInsertRowid), recordingId, ts, label, createdAt };
  }

  listBookmarks(recordingId) {
    return this.statements.listBookmarks.all(recordingId).map((row) => ({
      id: row.id,
      recordingId: row.recording_id,
      ts: row.ts,
      label: row.label,
      createdAt: row.created_at,
    }));
  }

  deleteBookmark(id) {
    this.statements.deleteBookmark.run(id);
  }

  transaction(callback) {
    this.db.exec('BEGIN');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}

function mapRecording(row) {
  return {
    id: row.id,
    label: row.label,
    target: safeParse(row.target),
    deviceId: row.device_id ?? null,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    frameCount: row.frame_count,
    byteCount: row.byte_count,
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
