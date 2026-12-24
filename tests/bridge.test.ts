import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLineAssembler, encodeCommandLine } from '../bridge/frame-lines.mjs';
import { RecordingStore } from '../bridge/store.mjs';

const directories: string[] = [];

function tempDatabase(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'embedlens-test-'));
  directories.push(directory);
  return path.join(directory, 'recordings.db');
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('协议拼帧', () => {
  it('跨数据块拼出完整行', () => {
    const lines: string[] = [];
    const assembler = createLineAssembler({ onLine: (line: string) => lines.push(line) });
    assembler.push('{"a":1}\n{"b"');
    assembler.push(':2}\r\n{"c":3}');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    assembler.flush();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });

  it('超长无换行数据触发溢出保护', () => {
    let overflowed = false;
    const lines: string[] = [];
    const assembler = createLineAssembler({
      onLine: (line: string) => lines.push(line),
      onOverflow: () => { overflowed = true; },
      maxBytes: 16,
    });
    assembler.push('x'.repeat(32));
    expect(overflowed).toBe(true);
    assembler.push('{"ok":1}\n');
    expect(lines).toEqual(['{"ok":1}']);
  });

  it('命令始终以单个换行结尾', () => {
    const command = { type: 'parameter.set', requestId: 'req-1', payload: { kp: 1.5 } };
    expect(encodeCommandLine(command)).toBe(`${JSON.stringify(command)}\n`);
  });
});

describe('SQLite 记录库', () => {
  it('写入帧、命令与书签并可回读', () => {
    const store = new RecordingStore(tempDatabase());
    const recordingId = store.createRecording({ label: '测试录制', target: { kind: 'tcp', host: '127.0.0.1', port: 9000 } });
    store.setDeviceId(recordingId, 'stm32-test');
    store.appendFrames(recordingId, [
      { seq: 0, ts: 1000, line: '{"protocol":"embedlens/1","type":"telemetry","sequence":1}' },
      { seq: 1, ts: 1050, line: '{"protocol":"embedlens/1","type":"telemetry","sequence":2}' },
    ]);
    store.appendCommand(recordingId, { requestId: 'req-9', type: 'parameter.set', payload: { kp: 2 }, ts: 1020 });
    store.finishRecording(recordingId, { frameCount: 2, byteCount: 120 });
    const bookmark = store.addBookmark(recordingId, { ts: 1030, label: '开始跑偏' });

    expect(store.countFrames(recordingId)).toBe(2);
    expect(store.readFrames(recordingId).map((frame) => frame.seq)).toEqual([0, 1]);
    expect(store.readCommands(recordingId)[0]).toMatchObject({ requestId: 'req-9', payload: { kp: 2 } });

    const recordings = store.listRecordings();
    expect(recordings).toHaveLength(1);
    expect(recordings[0]).toMatchObject({ id: recordingId, deviceId: 'stm32-test', frameCount: 2, label: '测试录制' });
    expect(recordings[0].endedAt).not.toBeNull();

    expect(store.listBookmarks(recordingId)).toEqual([bookmark]);
    store.deleteBookmark(bookmark.id);
    expect(store.listBookmarks(recordingId)).toEqual([]);
    store.close();
  });
});
