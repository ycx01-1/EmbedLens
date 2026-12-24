import type { HostCommand, TransportHandlers } from '../types/telemetry';
import { parseDeviceLine } from './protocol';
import type { TelemetryTransport } from '../types/telemetry';

/**
 * 所有链路共用的逐行解析基类：
 * 完整行才进入协议解析，半行数据留到下一次数据块，避免高频遥测被截断。
 */
export abstract class LineTransport implements TelemetryTransport {
  protected handlers?: TransportHandlers;
  private buffer = '';

  abstract connect(handlers: TransportHandlers): Promise<void>;
  abstract disconnect(): Promise<void>;
  abstract send(command: HostCommand): Promise<void>;

  protected ingestText(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? '';
    for (const line of lines) this.ingestLine(line);
    if (this.buffer.length > 1_000_000) {
      this.buffer = '';
      this.handlers?.onLog('error', '接收缓冲区超过 1 MB，已丢弃无效数据；请检查波特率和帧换行符');
    }
  }

  protected ingestLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('{')) {
      this.handlers?.onLog('info', trimmed);
      return;
    }
    const result = parseDeviceLine(trimmed);
    if ('frame' in result) this.handlers?.onFrame(result.frame);
    else if ('ack' in result) this.handlers?.onAck?.(result.ack);
    else if ('commit' in result) this.handlers?.onCommit?.(result.commit);
    else this.handlers?.onLog('warning', `设备消息已忽略：${result.error}`);
  }
}
