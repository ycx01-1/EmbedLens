#!/usr/bin/env node
/**
 * 假设备：用 TCP 模拟一台跑 embedlens/1 协议的 STM32 循迹小车。
 * 用于在没有实物时验证「硬件桥 → 实时遥测 → 录制 → 回放」整条链路。
 *
 * 用法：node bridge/fake-device.mjs --port 9911
 * 然后在 EmbedLens 连接窗口选择「硬件桥 → TCP 127.0.0.1:9911」。
 */
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const PARAMETER_LIMITS = { kp: [0, 5], ki: [0, 2], kd: [0, 2], targetSpeed: [0.1, 1.2] };

/** 生成一帧符合 embedlens/1 的遥测数据，供 TCP / UDP 假设备与验证脚本复用。 */
export function buildFrame(sequence, parameters, { deviceId = 'fake-stm32-line-car', intervalMs = 50 } = {}) {
  const time = sequence / (1000 / intervalMs);
  const lineError = Math.sin(time * 0.9) * 0.42 + Math.sin(time * 2.3) * 0.07;
  const noise = Math.sin(sequence * 1.73) * 0.008;
  const correction = lineError * parameters.kp * 0.08;
  const target = parameters.targetSpeed;
  const irValues = Array.from({ length: 5 }, (_, index) =>
    Math.round(2350 + (index - 2) * lineError * 780 + Math.sin(time * 3 + index) * 130),
  );

  return {
    protocol: 'embedlens/1',
    type: 'telemetry',
    deviceId,
    timestamp: Date.now(),
    sequence,
    signals: {
      'line.error': lineError,
      'sensor.ir1': irValues[0],
      'sensor.ir2': irValues[1],
      'sensor.ir3': irValues[2],
      'sensor.ir4': irValues[3],
      'sensor.ir5': irValues[4],
      'motor.leftSpeed': Math.max(0, target - correction + noise),
      'motor.rightSpeed': Math.max(0, target + correction - noise),
      'motor.leftPwm': Math.min(100, 58 - correction * 90),
      'motor.rightPwm': Math.min(100, 58 + correction * 90),
      'power.voltage': 11.82 - time * 0.0002,
      'mcu.temperature': 43.2 + Math.sin(time * 0.15) * 1.8,
      'mcu.loopTime': 720 + Math.abs(Math.sin(time * 1.9)) * 160,
      'link.rssi': -54 + Math.sin(time * 0.7) * 4,
      'link.latency': 18 + Math.abs(noise) * 500,
    },
    parameters: { ...parameters },
    pins: irValues.map((value, index) => ({ id: `PA${index}`, mode: `ADC1_IN${index}`, level: value }))
      .concat([
        { id: 'PA8', mode: 'TIM1_CH1', level: Math.min(100, 58 - correction * 90) },
        { id: 'PA11', mode: 'TIM1_CH4', level: Math.min(100, 58 + correction * 90) },
        { id: 'PB0', mode: 'ADC1_IN8', level: 11.82 - time * 0.0002 },
      ]),
  };
}

export class FakeDevice {
  constructor({ intervalMs = 50 } = {}) {
    this.intervalMs = intervalMs;
    this.sequence = 0;
    this.parameters = { kp: 1.8, ki: 0.08, kd: 0.32, targetSpeed: 0.65 };
    this.sockets = new Set();
    this.buffers = new Map();
    this.port = 0;
    this.timer = null;
    this.server = null;
    this.host = '127.0.0.1';
  }

  async start(port = 0) {
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      this.buffers.set(socket, '');
      socket.on('data', (buffer) => this.handleData(socket, buffer));
      socket.on('close', () => {
        this.sockets.delete(socket);
        this.buffers.delete(socket);
      });
      socket.on('error', () => {});
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, this.host, () => {
        this.port = this.server.address().port;
        resolve();
      });
    });
    this.timer = setInterval(() => this.emitFrame(), this.intervalMs);
    return this.port;
  }

  handleData(socket, buffer) {
    let text = (this.buffers.get(socket) ?? '') + buffer.toString('utf8');
    let index = text.indexOf('\n');
    while (index !== -1) {
      const line = text.slice(0, index).trim();
      text = text.slice(index + 1);
      if (line) this.handleCommand(socket, line);
      index = text.indexOf('\n');
    }
    this.buffers.set(socket, text);
  }

  handleCommand(socket, line) {
    let command;
    try {
      command = JSON.parse(line);
    } catch {
      return;
    }
    if (command?.type === 'parameter.commit' && typeof command.requestId === 'string') {
      // 模拟把参数写进最后一页 Flash，并回一条与实机相同的保存回执。
      this.persisted = { ...this.parameters };
      this.persistedAt = Date.now();
      socket.write(`${JSON.stringify({
        protocol: 'embedlens/1',
        type: 'parameter.persisted',
        requestId: command.requestId,
        saved: { ...this.persisted },
        address: '0x0800FC00',
        detail: '模拟设备：已写入最后一页 Flash',
      })}\n`);
      return;
    }
    if (command?.type !== 'parameter.set' || typeof command.requestId !== 'string') return;

    const applied = {};
    const rejected = [];
    for (const [key, value] of Object.entries(command.payload ?? {})) {
      const limits = PARAMETER_LIMITS[key];
      if (!limits || typeof value !== 'number' || !Number.isFinite(value)) {
        rejected.push({ key, reason: 'unknown-or-invalid' });
        continue;
      }
      const clamped = Math.min(limits[1], Math.max(limits[0], value));
      this.parameters[key] = clamped;
      applied[key] = clamped;
      if (clamped !== value) rejected.push({ key, reason: 'clamped' });
    }
    socket.write(`${JSON.stringify({ protocol: 'embedlens/1', type: 'parameter.ack', requestId: command.requestId, applied, rejected })}\n`);
  }

  emitFrame() {
    this.sequence += 1;
    const line = `${JSON.stringify(buildFrame(this.sequence, this.parameters))}\n`;
    for (const socket of this.sockets) socket.write(line);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const portArgument = process.argv.indexOf('--port');
  const port = portArgument >= 0 ? Number(process.argv[portArgument + 1]) : 9911;
  const device = new FakeDevice();
  const actual = await device.start(port);
  console.log(`假 STM32 已启动 · tcp://127.0.0.1:${actual} · 20 Hz`);
  console.log('在 EmbedLens 中选择「硬件桥 → TCP 127.0.0.1:%d」', actual);
  const shutdown = () => {
    void device.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
