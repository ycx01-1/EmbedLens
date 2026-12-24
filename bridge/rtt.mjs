import net from 'node:net';

/**
 * SEGGER RTT（Real-Time Transfer）通道。
 *
 * 做法：OpenOCD 在调试时同时开着一个 telnet 控制口（默认 4444），
 * 我们用纯文本命令让它扫描 RAM 里的「SEGGER RTT」控制块、启动 RTT，
 * 再把 up-channel 0 通过 `rtt server start <port> <channel>` 变成一个本地 TCP 流。
 * 这样固件里的 printf 不用占用串口，面板直接收到日志行。
 *
 * 这里只在「OpenOCD 已由调试会话启动」的前提下工作；不自己拉 OpenOCD 进程。
 */
const IAC = 255;
const DEFAULT_TIMEOUT_MS = 8000;
const PROMPT = /(^|\n)[^>\n]*>\s*$/;

export const DEFAULT_RTT_PLAN = { address: '0x20000000', size: '0x2000', port: 9090, channel: 0, telnetPort: 4444 };

/**
 * telnet 协商字节（IAC 255 开头的三字节序列）要在解析文本前剥掉。
 * 返回 rest：块尾被截断的半个协商序列，留到下一块拼上。
 */
export function stripTelnetSequences(buffer) {
  const kept = [];
  let index = 0;
  while (index < buffer.length) {
    const byte = buffer[index];
    if (byte !== IAC) {
      kept.push(byte);
      index += 1;
      continue;
    }
    if (index + 1 >= buffer.length) return { text: Buffer.from(kept), rest: Buffer.from(buffer.subarray(index)) };
    const command = buffer[index + 1];
    if (command === IAC) {
      kept.push(IAC);
      index += 2;
      continue;
    }
    if (index + 2 >= buffer.length) return { text: Buffer.from(kept), rest: Buffer.from(buffer.subarray(index)) };
    index += 3;
  }
  return { text: Buffer.from(kept), rest: Buffer.alloc(0) };
}

/** OpenOCD 的命令回显与报错都以「Error:」开头，用最后一行判断成败。 */
export function isOpenOcdError(reply) {
  return /\bError\b/i.test(String(reply ?? ''));
}

export function summarizeOpenOcdReply(reply) {
  const lines = String(reply ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^>+$/.test(line));
  const error = lines.find((line) => /\bError\b/i.test(line));
  return (error ?? lines.at(-1) ?? '').slice(0, 200);
}

/** OpenOCD telnet 控制口：一问一答，靠末尾的「>」提示符切分回复。 */
export function createOpenOcdConsole({ host = '127.0.0.1', port = DEFAULT_RTT_PLAN.telnetPort, onLog = (_line) => {} } = {}) {
  let socket = null;
  let text = '';
  let rest = Buffer.alloc(0);
  let waiter = null;
  let connected = false;
  let readyResolve = null;

  function settle(reply) {
    const entry = waiter;
    waiter = null;
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.resolve(reply);
  }

  function handleData(chunk) {
    const stripped = stripTelnetSequences(Buffer.concat([rest, chunk]));
    rest = stripped.rest;
    if (stripped.text.length === 0) return;
    text += stripped.text.toString('utf8');
    const cleaned = text.replace(/\r/g, '');
    if (!PROMPT.test(cleaned)) return;
    const reply = cleaned.replace(/>\s*$/, '').trim();
    text = '';
    if (reply) onLog(`[openocd] ${reply.split('\n').slice(-3).join(' / ')}`);
    if (!waiter) {
      // 连接横幅或 OpenOCD 主动打印的日志：不算任何一条命令的回复
      const ready = readyResolve;
      readyResolve = null;
      ready?.();
      return;
    }
    settle(reply);
  }

  function failAll(reason) {
    connected = false;
    readyResolve = null;
    const entry = waiter;
    waiter = null;
    if (entry) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }

  return {
    get connected() {
      return connected;
    },
    connect(timeoutMs = 4000) {
      return new Promise((resolve, reject) => {
        const client = net.connect({ host, port });
        socket = client;
        const timer = setTimeout(() => {
          client.destroy();
          reject(new Error(`连不上 OpenOCD 控制口 ${host}:${port}`));
        }, timeoutMs);
        client.once('connect', () => {
          connected = true;
          // 等 OpenOCD 打出第一个「>」提示符再算连上：否则第一条命令会撞上横幅
          readyResolve = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        client.on('data', handleData);
        client.once('error', (error) => {
          clearTimeout(timer);
          failAll(`OpenOCD 控制口断开：${error.message}`);
          reject(new Error(`OpenOCD 控制口 ${host}:${port} 无法连接：${error.message}`));
        });
        client.once('close', () => failAll('OpenOCD 控制口已关闭'));
      });
    },
    command(commandText, timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (!connected || !socket) return Promise.reject(new Error('OpenOCD 控制口未连接'));
      if (waiter) return Promise.reject(new Error('上一个 OpenOCD 命令还没返回'));
      text = '';
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new Error(`OpenOCD 未在 ${Math.round(timeoutMs / 1000)}s 内回应「${commandText}」`));
        }, timeoutMs);
        waiter = { resolve, reject, timer };
        socket.write(`${commandText}\n`);
      });
    },
    close() {
      failAll('OpenOCD 控制口已关闭');
      socket?.destroy();
      socket = null;
      connected = false;
    },
  };
}

/**
 * RTT 会话：控制口负责 setup/start/server start，数据口负责把 up-channel 0 的字节流按行交出去。
 */
export function createRttSession({ host = '127.0.0.1', onLine = (_line) => {}, onLog = (_line) => {} } = {}) {
  let control = null;
  let stream = null;
  let pending = '';
  const decoder = new TextDecoder('utf-8');
  const state = { active: false, address: '', size: '', port: 0, channel: 0, bytes: 0, lines: 0 };

  function emit(line) {
    if (!line) return;
    state.lines += 1;
    onLine(line);
  }

  function push(chunk) {
    state.bytes += chunk.length;
    pending += decoder.decode(chunk, { stream: true });
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? '';
    for (const line of parts) emit(line);
    // 固件一直不换行时也要让人看见，不然面板像卡死
    if (pending.length > 4096) {
      emit(pending);
      pending = '';
    }
  }

  async function teardownCommands() {
    if (!control?.connected) return;
    if (state.port) await control.command(`rtt server stop ${state.port}`).catch(() => undefined);
    await control.command('rtt stop').catch(() => undefined);
  }

  return {
    get active() {
      return state.active;
    },
    status() {
      return { ...state };
    },
    async start(options = {}) {
      if (state.active) return { ok: true, ...state };
      const plan = { ...DEFAULT_RTT_PLAN, ...options };
      const address = String(plan.address || DEFAULT_RTT_PLAN.address);
      const size = String(plan.size || DEFAULT_RTT_PLAN.size);
      const port = Number(plan.port) || DEFAULT_RTT_PLAN.port;
      const channel = Number.isInteger(Number(plan.channel)) ? Number(plan.channel) : 0;

      control = createOpenOcdConsole({ host, port: Number(plan.telnetPort) || DEFAULT_RTT_PLAN.telnetPort, onLog });
      try {
        await control.connect();
      } catch (error) {
        control = null;
        return { error: `${error instanceof Error ? error.message : String(error)}。RTT 依赖调试会话打开的 OpenOCD 控制口` };
      }

      const setup = await control.command(`rtt setup ${address} ${size} "SEGGER RTT"`, 12000).catch((error) => ({ error: error.message }));
      let reply = typeof setup === 'string' ? setup : '';
      if (typeof setup !== 'string' || isOpenOcdError(reply)) {
        // 部分 OpenOCD 版本不接受按 ID 扫描，退回「控制块就在这个地址」
        reply = await control.command(`rtt setup ${address} ${size}`, 12000).catch((error) => {
          control?.close();
          control = null;
          return { error: error.message };
        });
        if (typeof reply !== 'string') {
          return { error: `RTT 初始化失败：${reply.error}` };
        }
      }
      if (isOpenOcdError(reply)) {
        await control.command('rtt stop').catch(() => undefined);
        control.close();
        control = null;
        return { error: `RTT 初始化失败：${summarizeOpenOcdReply(reply)}。请确认固件里包含 SEGGER RTT 控制块，或把地址改到 RAM 范围` };
      }

      const started = await control.command('rtt start', 10000).catch((error) => ({ error: error.message }));
      if (typeof started !== 'string' || isOpenOcdError(started)) {
        await teardownCommands();
        control?.close();
        control = null;
        return { error: `RTT 启动失败：${typeof started === 'string' ? summarizeOpenOcdReply(started) : started.error}` };
      }

      const served = await control.command(`rtt server start ${port} ${channel}`, 10000).catch((error) => ({ error: error.message }));
      if (typeof served !== 'string' || isOpenOcdError(served)) {
        await teardownCommands();
        control?.close();
        control = null;
        return {
          error: `RTT 数据口 ${port} 无法启动：${typeof served === 'string' ? summarizeOpenOcdReply(served) : served.error}。换个端口再试`,
        };
      }

      stream = await new Promise((resolve) => {
        const client = net.connect({ host, port });
        const timer = setTimeout(() => {
          client.destroy();
          resolve(null);
        }, 4000);
        client.once('connect', () => {
          clearTimeout(timer);
          resolve(client);
        });
        client.once('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
      });
      if (!stream) {
        await teardownCommands();
        control?.close();
        control = null;
        return { error: `RTT 数据口 ${port} 连不上：OpenOCD 可能拒绝了这个通道，确认通道号 ${channel} 存在` };
      }

      stream.on('data', (chunk) => push(chunk));
      stream.once('close', () => {
        if (state.active) onLog('RTT 数据流已断开');
      });
      stream.on('error', (error) => onLog(`RTT 数据流错误：${error.message}`));

      Object.assign(state, { active: true, address, size, port, channel, bytes: 0, lines: 0 });
      onLog(`RTT 已连接 · ${address} + ${size} · 通道 ${channel} · 本地端口 ${port}`);
      return { ok: true, ...state };
    },
    async stop() {
      const wasActive = state.active;
      state.active = false;
      stream?.destroy();
      stream = null;
      pending = '';
      await teardownCommands();
      control?.close();
      control = null;
      if (wasActive) onLog(`RTT 已停止 · 共 ${state.bytes} 字节 / ${state.lines} 行`);
      state.port = 0;
      return { ok: true };
    },
  };
}
