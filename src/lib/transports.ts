import { DEFAULT_PARAMETERS, PIN_DEFINITIONS } from '../data/hardware';
import type {
  ConnectionConfig,
  HostCommand,
  Scenario,
  TelemetryFrame,
  TelemetryTransport,
  TransportHandlers,
} from '../types/telemetry';
import { LineTransport } from './lineTransport';
import { BridgeTransport } from './bridgeTransport';

export class SimulatorTransport implements TelemetryTransport {
  private handlers?: TransportHandlers;
  private timer: number | null = null;
  private sequence = 0;
  private scenario: Scenario;
  private parameters: Record<string, number> = { ...DEFAULT_PARAMETERS };

  constructor(scenario: Scenario = 'normal') {
    this.scenario = scenario;
  }

  async connect(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
    handlers.onState('connecting', '正在启动 STM32 数字样机');
    this.emit();
    this.timer = window.setInterval(() => this.emit(), 50);
    handlers.onState('connected', 'STM32F103 仿真器 · 20 Hz');
    handlers.onLog('info', '数字样机已连接；所有数据均明确标记为仿真');
  }

  async disconnect(): Promise<void> {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.handlers?.onState('disconnected', '仿真器已停止');
  }

  async send(command: HostCommand): Promise<void> {
    if (command.type === 'parameter.set') {
      for (const key of Object.keys(this.parameters)) {
        const value = command.payload[key];
        if (typeof value === 'number' && Number.isFinite(value)) this.parameters[key] = value;
      }
      this.handlers?.onLog('info', `参数请求 ${command.requestId} 已由仿真器接收`);
      return;
    }
    if (command.type === 'parameter.commit') {
      // 仿真器不写真实 Flash，但仍然按设备回执格式答复，界面流程与实机一致。
      window.setTimeout(() => {
        this.handlers?.onCommit?.({
          requestId: command.requestId,
          saved: { ...this.parameters },
          address: '0x0800FC00（仿真）',
          detail: '仿真器仅模拟保存流程，未写入真实 Flash',
        });
      }, 120);
    }
  }

  setScenario(scenario: Scenario): void {
    this.scenario = scenario;
    this.handlers?.onLog('warning', `故障场景切换为 ${scenario}`);
  }

  private emit(): void {
    if (!this.handlers) return;
    this.sequence += 1;
    if (this.scenario === 'packet-loss' && this.sequence % 7 < 2) return;

    const time = this.sequence / 20;
    const target = this.parameters.targetSpeed;
    const lineError = Math.sin(time * 0.9) * 0.42 + Math.sin(time * 2.3) * 0.07;
    const noise = Math.sin(this.sequence * 1.73) * 0.008;
    const correction = lineError * this.parameters.kp * 0.08;
    const leftSpeed = this.scenario === 'motor-stalled' ? 0.002 : Math.max(0, target - correction + noise);
    const rightSpeedRaw = Math.max(0, target + correction - noise);
    // 编码器 A/B 接反：轮子照常正转，速度读数符号为负。
    const rightSpeed = this.scenario === 'encoder-reversed' ? -rightSpeedRaw : rightSpeedRaw;
    const irValues = Array.from({ length: 5 }, (_, index) =>
      Math.round(2350 + (index - 2) * lineError * 780 + Math.sin(time * 3 + index) * 130),
    );
    if (this.scenario === 'ir-disconnected') irValues[2] = -1;
    // 供电/地断开时模拟输入被拉到 0，五路一起贴轨。
    if (this.scenario === 'ir-railed') irValues.fill(0);

    const pins = PIN_DEFINITIONS.map((pin) => ({
      id: pin.id,
      mode: pin.id === 'PA1' && this.scenario === 'pin-mismatch' ? 'GPIO_OUT_PP' : pin.expectedMode,
      level: pin.id.startsWith('PA') && Number(pin.id.slice(2)) < 5 ? irValues[Number(pin.id.slice(2))] ?? 0 : 0,
    }));

    const frame: TelemetryFrame = {
      protocol: 'embedlens/1',
      type: 'telemetry',
      deviceId: 'sim-stm32-line-car',
      timestamp: Date.now(),
      sequence: this.sequence,
      signals: {
        'line.error': lineError,
        'sensor.ir1': irValues[0],
        'sensor.ir2': irValues[1],
        'sensor.ir3': irValues[2],
        'sensor.ir4': irValues[3],
        'sensor.ir5': irValues[4],
        'motor.leftSpeed': leftSpeed,
        'motor.rightSpeed': rightSpeed,
        'motor.leftPwm': this.scenario === 'motor-stalled' ? 72 : Math.min(100, 58 - correction * 90),
        'motor.rightPwm': Math.min(100, 58 + correction * 90),
        'power.voltage': this.scenario === 'low-battery' ? 9.68 + Math.sin(time) * 0.03 : 11.82 - time * 0.0002,
        'mcu.temperature': 43.2 + Math.sin(time * 0.15) * 1.8,
        'mcu.loopTime': 720 + Math.abs(Math.sin(time * 1.9)) * 160,
        'link.rssi': this.scenario === 'packet-loss' ? -88 + Math.sin(time) * 3 : -54 + Math.sin(time * 0.7) * 4,
        'link.latency': this.scenario === 'packet-loss' ? 160 + Math.abs(noise) * 1000 : 18 + Math.abs(noise) * 500,
      },
      parameters: { ...this.parameters },
      pins,
    };
    this.handlers.onFrame(frame);
  }
}

export class WebSerialTransport extends LineTransport {
  private port?: SerialPortLike;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private readTask?: Promise<void>;
  private active = false;

  constructor(private readonly baudRate: number) {
    super();
  }

  async connect(handlers: TransportHandlers): Promise<void> {
    if (!navigator.serial) throw new Error('当前环境不支持 Web Serial。请使用桌面版 Chrome/Edge，或通过本地硬件桥连接');
    this.handlers = handlers;
    handlers.onState('connecting', '请选择 STM32 串口或已配对的蓝牙串口');
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    this.active = true;
    handlers.onState('connected', `串口已连接 · ${this.baudRate} baud`);
    this.readTask = this.readLoop();
  }

  private async readLoop(): Promise<void> {
    if (!this.port?.readable) return;
    this.reader = this.port.readable.getReader();
    const decoder = new TextDecoder();
    try {
      while (this.active) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) this.ingestText(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (this.active) this.handlers?.onState('error', '串口读取失败', error instanceof Error ? error.message : String(error));
    } finally {
      this.reader?.releaseLock();
      this.reader = undefined;
    }
  }

  async disconnect(): Promise<void> {
    this.active = false;
    await this.reader?.cancel();
    await this.readTask;
    this.readTask = undefined;
    await this.port?.close();
    this.handlers?.onState('disconnected', '串口已断开');
  }

  async send(command: HostCommand): Promise<void> {
    if (!this.port?.writable) throw new Error('串口不可写，请重新连接');
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(`${JSON.stringify(command)}\n`));
    } finally {
      writer.releaseLock();
    }
  }
}

const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export class WebBluetoothTransport extends LineTransport {
  private device?: BluetoothDeviceLike;
  private rx?: BluetoothCharacteristicLike;
  private readonly onDisconnect = () => this.handlers?.onState('disconnected', 'Bluetooth LE 设备已断开');

  async connect(handlers: TransportHandlers): Promise<void> {
    if (!navigator.bluetooth) throw new Error('当前环境不支持 Web Bluetooth。请使用 Chrome/Edge；HC-05 经典蓝牙请改用串口方式');
    this.handlers = handlers;
    handlers.onState('connecting', '请选择支持 Nordic UART Service 的 BLE 设备');
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS_SERVICE] }],
      optionalServices: [NUS_SERVICE],
    });
    const server = await this.device.gatt?.connect();
    if (!server) throw new Error('设备没有可用的 GATT 服务');
    const service = await server.getPrimaryService(NUS_SERVICE);
    this.rx = await service.getCharacteristic(NUS_RX);
    const tx = await service.getCharacteristic(NUS_TX);
    tx.addEventListener('characteristicvaluechanged', (event: Event) => {
      const target = event.target as EventTarget & { value?: DataView };
      if (target.value) {
        const bytes = new Uint8Array(target.value.buffer, target.value.byteOffset, target.value.byteLength);
        this.ingestText(new TextDecoder().decode(bytes));
      }
    });
    await tx.startNotifications();
    this.device.addEventListener('gattserverdisconnected', this.onDisconnect);
    handlers.onState('connected', `${this.device.name || 'BLE 设备'} · Nordic UART`);
  }

  async disconnect(): Promise<void> {
    this.device?.removeEventListener('gattserverdisconnected', this.onDisconnect);
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    this.handlers?.onState('disconnected', 'Bluetooth LE 已断开');
  }

  async send(command: HostCommand): Promise<void> {
    if (!this.rx) throw new Error('BLE 写入特征未连接');
    const data = new TextEncoder().encode(`${JSON.stringify(command)}\n`);
    if (this.rx.writeValueWithoutResponse) await this.rx.writeValueWithoutResponse(data);
    else await this.rx.writeValue(data);
  }
}

export class WebSocketTransport extends LineTransport {
  private socket?: WebSocket;

  constructor(private readonly url: string) {
    super();
  }

  async connect(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
    handlers.onState('connecting', `正在连接 ${this.url}`);
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.url);
      this.socket = socket;
      const timeout = window.setTimeout(() => {
        socket.close();
        reject(new Error('连接超时。请确认设备与电脑在同一网络，并检查 WebSocket 地址和端口'));
      }, 6000);
      socket.onopen = () => {
        window.clearTimeout(timeout);
        handlers.onState('connected', `${this.url} · WebSocket`);
        resolve();
      };
      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('无法建立 WebSocket 连接。请检查设备热点、IP 地址和固件服务'));
      };
      socket.onmessage = (event) => this.ingestText(String(event.data));
      socket.onclose = () => {
        window.clearTimeout(timeout);
        handlers.onState('disconnected', 'Wi-Fi 数据链路已关闭');
      };
    });
  }

  async disconnect(): Promise<void> {
    this.socket?.close();
  }

  async send(command: HostCommand): Promise<void> {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('Wi-Fi 数据链路未连接');
    this.socket.send(`${JSON.stringify(command)}\n`);
  }
}

export function createTransport(config: ConnectionConfig): TelemetryTransport {
  switch (config.kind) {
    case 'simulation': return new SimulatorTransport(config.scenario);
    case 'serial': return new WebSerialTransport(config.baudRate);
    case 'bluetooth': return new WebBluetoothTransport();
    case 'websocket': return new WebSocketTransport(config.url);
    case 'bridge': return new BridgeTransport(config.url, config);
  }
}
