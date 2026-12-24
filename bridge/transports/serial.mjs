import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * 串口链路：由硬件桥独占 COM 口，浏览器与其它页面不再争抢句柄。
 * HC-05 / HC-06 等经典蓝牙模块在 Windows 上会呈现为 COM 口，因此同一条路径即可覆盖。
 */
export async function listSerialPorts() {
  const { SerialPort } = require('serialport');
  const ports = await SerialPort.list();
  return ports
    .filter((port) => typeof port.path === 'string' && port.path.length > 0)
    .map((port) => {
      const pnpId = port.pnpId ?? '';
      const isBluetooth = /^BTHENUM/i.test(pnpId) || /蓝牙|Bluetooth/i.test(port.friendlyName ?? '');
      return {
        path: port.path,
        label: port.friendlyName || port.path,
        kind: isBluetooth ? 'bluetooth' : 'usb',
        manufacturer: port.manufacturer ?? '',
        vendorId: port.vendorId ?? '',
        productId: port.productId ?? '',
        pnpId,
        hint: isBluetooth ? '经典蓝牙串口' : 'USB 串口',
      };
    });
}

export class SerialLink {
  constructor(target, { onData, onClose, onError }) {
    this.path = target.path;
    this.baudRate = target.baudRate ?? 115200;
    this.onData = onData;
    this.onClose = onClose;
    this.onError = onError;
    this.closedByUs = false;
    this.description = `${this.path} · ${this.baudRate} baud`;
  }

  async open() {
    const { SerialPort } = require('serialport');
    const port = new SerialPort({ path: this.path, baudRate: this.baudRate, autoOpen: false });
    this.port = port;
    port.on('data', (buffer) => this.onData(buffer.toString('utf8')));
    port.on('error', (error) => this.onError(error));
    port.on('close', () => {
      if (!this.closedByUs) this.onClose('串口被关闭或设备被拔出');
    });
    await new Promise((resolve, reject) => port.open((error) => (error ? reject(error) : resolve())));
  }

  async write(text) {
    const port = this.port;
    if (!port?.isOpen) throw new Error('串口未打开');
    await new Promise((resolve, reject) => port.write(text, (error) => (error ? reject(error) : resolve())));
    await new Promise((resolve) => port.drain(() => resolve()));
  }

  async close() {
    this.closedByUs = true;
    const port = this.port;
    if (!port?.isOpen) return;
    await new Promise((resolve) => port.close(() => resolve()));
  }
}
