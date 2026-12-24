import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createOpenOcdConsole,
  createRttSession,
  isOpenOcdError,
  stripTelnetSequences,
  summarizeOpenOcdReply,
} from '../bridge/rtt.mjs';

const servers: Array<{ close: () => Promise<void> }> = [];
const sessions: Array<{ stop: () => Promise<unknown> }> = [];

function track<T extends { close: () => Promise<void> }>(item: T): T {
  servers.push(item);
  return item;
}

/** 假 OpenOCD telnet：回显命令、返回 handler 的文本、最后补提示符。 */
function startFakeOpenOcd(handler: (command: string) => string | { text?: string; delayMs?: number } | undefined) {
  const received: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('\nOpen On-Chip Debugger (假)\n> ');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const command = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
        if (!command) continue;
        received.push(command);
        const reply = handler(command);
        const text = typeof reply === 'string' ? reply : reply?.text ?? '';
        const delay = typeof reply === 'object' ? reply?.delayMs ?? 0 : 0;
        setTimeout(() => socket.write(`${command}\r\n${text ? `${text}\r\n` : ''}> `), delay);
      }
    });
    socket.on('error', () => undefined);
  });
  return new Promise<{ port: number; received: string[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        received,
        close: () => new Promise((done) => {
          for (const socket of sockets) socket.destroy();
          sockets.clear();
          server.close(() => done());
        }),
      });
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

afterEach(async () => {
  while (sessions.length > 0) await sessions.pop()?.stop();
  while (servers.length > 0) await servers.pop()?.close();
});

describe('telnet 与 OpenOCD 回复解析', () => {
  it('剥掉 IAC 协商字节，块尾半个序列留到下一块', () => {
    const first = stripTelnetSequences(Buffer.from([0xff, 0xfd, 0x03, 0x61, 0x62, 0xff]));
    expect(first.text.toString('utf8')).toBe('ab');
    expect(first.rest).toEqual(Buffer.from([0xff]));
    const second = stripTelnetSequences(Buffer.concat([first.rest, Buffer.from([0xfd, 0x01, 0x63])]));
    expect(second.text.toString('utf8')).toBe('c');
    expect(second.rest).toHaveLength(0);
  });

  it('转义的 0xFF 要保留成普通字节', () => {
    const result = stripTelnetSequences(Buffer.from([0xff, 0xff, 0x41]));
    expect([...result.text]).toEqual([0xff, 0x41]);
  });

  it('OpenOCD 的 Error 行被判成失败并优先展示', () => {
    expect(isOpenOcdError('Error: rtt: control block not found!')).toBe(true);
    expect(isOpenOcdError('rtt start')).toBe(false);
    expect(summarizeOpenOcdReply('rtt setup 0x20000000 0x2000\nError: no memory')).toBe('Error: no memory');
    expect(summarizeOpenOcdReply('RTT Control Block detected at 0x20000000')).toContain('0x20000000');
  });
});

describe('OpenOCD 控制口', () => {
  it('一问一答，回显不会串到下一条命令', async () => {
    const fake = track(await startFakeOpenOcd((command) => (command === 'rtt start' ? 'Error: no control block' : 'RTT Control Block detected')));
    const control = createOpenOcdConsole({ port: fake.port });
    await control.connect();
    try {
      const ok = await control.command('rtt setup 0x20000000 0x2000');
      expect(ok).toContain('RTT Control Block detected');
      const bad = await control.command('rtt start');
      expect(isOpenOcdError(bad)).toBe(true);
      expect(fake.received).toEqual(['rtt setup 0x20000000 0x2000', 'rtt start']);
    } finally {
      control.close();
    }
  });

  it('连不上端口时给出明确原因', async () => {
    const port = await freePort();
    const control = createOpenOcdConsole({ port });
    await expect(control.connect(800)).rejects.toThrow(/无法连接|连不上/);
  });
});

describe('RTT 会话', () => {
  it('启动后把 up-channel 的数据按行交出来，停止时回收', async () => {
    const dataPort = await freePort();
    const dataSockets = new Set<net.Socket>();
    let dataServer: net.Server | null = null;
    const fake = track(await startFakeOpenOcd((command) => {
      if (command.startsWith('rtt server start')) {
        dataServer = net.createServer((socket) => {
          dataSockets.add(socket);
          socket.on('close', () => dataSockets.delete(socket));
          socket.write('boot ok\n');
          setTimeout(() => socket.write('kp=2.10 target=0.70\r\n'), 20);
        });
        dataServer.listen(dataPort, '127.0.0.1');
        return '';
      }
      if (command.startsWith('rtt setup')) return 'RTT Control Block detected at 0x20000000';
      return '';
    }));

    const lines: string[] = [];
    const logs: string[] = [];
    const session = createRttSession({ onLine: (line: string) => lines.push(line), onLog: (line: string) => logs.push(line) });
    sessions.push(session);
    const result = await session.start({ port: dataPort, telnetPort: fake.port, address: '0x20000000', size: '0x2000' });
    expect(result.error).toBeUndefined();
    expect(session.active).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(lines).toEqual(['boot ok', 'kp=2.10 target=0.70']);
    expect(session.status().bytes).toBeGreaterThan(0);
    expect(session.status().lines).toBe(2);

    await session.stop();
    expect(session.active).toBe(false);
    expect(fake.received.some((command) => command.startsWith('rtt server stop'))).toBe(true);
    expect(fake.received).toContain('rtt stop');
    if (dataServer) {
      const running = dataServer as net.Server;
      for (const socket of dataSockets) socket.destroy();
      dataSockets.clear();
      await new Promise((done) => running.close(done));
    }
  });

  it('控制块找不到时如实报错，不假装已启动', async () => {
    const fake = track(await startFakeOpenOcd((command) => (command.startsWith('rtt setup') ? 'Error: rtt: control block not found!' : '')));
    const logs: string[] = [];
    const session = createRttSession({ onLog: (line: string) => logs.push(line) });
    sessions.push(session);
    const result = await session.start({ port: await freePort(), telnetPort: fake.port });
    expect(result.error).toMatch(/RTT 初始化失败/);
    expect(result.error).toContain('control block');
    expect(session.active).toBe(false);
  });

  it('OpenOCD 没开控制口时说清依赖关系', async () => {
    const session = createRttSession();
    sessions.push(session);
    const result = await session.start({ port: await freePort(), telnetPort: await freePort() });
    expect(result.error).toMatch(/RTT 依赖调试会话|无法连接|连不上/);
  });
});
