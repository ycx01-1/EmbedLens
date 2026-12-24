import dgram from 'node:dgram';
import net from 'node:net';

/** TCP 链路：适用于 ESP32 / 树莓派等自带 Wi-Fi 透传服务的设备。 */
export class TcpLink {
  constructor(target, { onData, onClose, onError }) {
    this.host = target.host;
    this.port = target.port;
    this.onData = onData;
    this.onClose = onClose;
    this.onError = onError;
    this.closedByUs = false;
    this.description = `TCP ${this.host}:${this.port}`;
  }

  async open() {
    const socket = net.connect({ host: this.host, port: this.port });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 2000);
    socket.on('data', (buffer) => this.onData(buffer.toString('utf8')));
    socket.on('error', (error) => this.onError(error));
    socket.on('close', () => {
      if (!this.closedByUs) this.onClose('TCP 连接被对端关闭');
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`连接 ${this.host}:${this.port} 超时，请检查设备 IP、端口与防火墙`));
      }, 6000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  async write(text) {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new Error('TCP 连接已断开');
    await new Promise((resolve, reject) => socket.write(text, (error) => (error ? reject(error) : resolve())));
  }

  async close() {
    this.closedByUs = true;
    this.socket?.destroy();
  }
}

/**
 * UDP 链路：低延迟单向遥测常用方案。UDP 无连接语义，
 * 因此桥绑定本地端口后连接远端，把收到的报文当作设备数据。
 */
export class UdpLink {
  constructor(target, { onData, onClose, onError }) {
    this.host = target.host;
    this.port = target.port;
    this.localPort = target.localPort ?? 0;
    this.onData = onData;
    this.onClose = onClose;
    this.onError = onError;
    this.closedByUs = false;
    this.description = `UDP ${this.host}:${this.port}${this.localPort ? ` · 本地 ${this.localPort}` : ''}`;
  }

  async open() {
    const socket = dgram.createSocket('udp4');
    this.socket = socket;
    socket.on('message', (buffer, rinfo) => { if (rinfo.port === this.port) this.onData(buffer.toString('utf8')); });
    socket.on('error', (error) => {
      this.onError(error);
      if (!this.closedByUs) this.onClose('UDP 套接字错误');
    });
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(this.localPort, '0.0.0.0', () => {
        socket.off('error', reject);
        resolve();
      });
    });
    // 不调用 socket.connect：Linux 上 connect 后的 UDP 套接字会因对端未就绪时
    // 产生的 ICMP port unreachable 进入 ECONNREFUSED 并丢弃后续报文，
    // 设备先于桥发遥测是常态。改为显式按地址发送，接收端按来源过滤。
    this.localPort = socket.address().port;
    this.description = `UDP ${this.host}:${this.port} · 本地 ${this.localPort}`;
  }

  async write(text) {
    const socket = this.socket;
    if (!socket) throw new Error('UDP 套接字未就绪');
    await new Promise((resolve, reject) => socket.send(text, this.port, this.host, (error) => (error ? reject(error) : resolve())));
  }

  async close() {
    this.closedByUs = true;
    const socket = this.socket;
    if (!socket) return;
    await new Promise((resolve) => {
      try {
        socket.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}
