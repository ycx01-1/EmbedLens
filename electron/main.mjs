import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
let bridgeInfo = null;

/**
 * 桌面版把硬件桥放在主进程里启动：串口句柄只被一个进程持有，
 * 渲染进程通过回环 WebSocket 访问，浏览器版仍可单独运行 npm run bridge。
 */
async function startBridge() {
  try {
    const { createBridgeServer } = await import('../bridge/server.mjs');
    const bridge = createBridgeServer({
      port: Number(process.env.EMBEDLENS_BRIDGE_PORT ?? 8787),
      dbPath: path.join(app.getPath('userData'), 'recordings.db'),
    });
    const info = await bridge.start();
    bridgeInfo = { running: true, url: `ws://${info.host}:${info.port}/control`, dbPath: info.dbPath };
  } catch (error) {
    bridgeInfo = {
      running: false,
      error: error instanceof Error ? error.message : String(error),
    };
    console.error('[embedlens] 硬件桥启动失败：', bridgeInfo.error);
  }
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1560,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#111817',
    title: 'EmbedLens',
    icon: path.join(directory, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(directory, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (process.env.ELECTRON_START_URL) {
    void window.loadURL(process.env.ELECTRON_START_URL);
  } else {
    void window.loadFile(path.join(directory, '..', 'dist', 'index.html'));
  }
}

ipcMain.handle('bridge:status', () => bridgeInfo);

app.whenReady().then(async () => {
  await startBridge();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
