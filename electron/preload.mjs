import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('embedlensDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
  getBridgeStatus: () => ipcRenderer.invoke('bridge:status'),
});
