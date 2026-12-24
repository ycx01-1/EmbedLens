interface SerialPortLike {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface Navigator {
  serial?: {
    requestPort: () => Promise<SerialPortLike>;
  };
  bluetooth?: {
    requestDevice: (options: {
      filters?: Array<{ services: string[] }>;
      optionalServices?: string[];
      acceptAllDevices?: boolean;
    }) => Promise<BluetoothDeviceLike>;
  };
}

interface BluetoothDeviceLike {
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<BluetoothServerLike>;
    disconnect: () => void;
  };
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

interface BluetoothServerLike {
  getPrimaryService: (service: string) => Promise<BluetoothServiceLike>;
}

interface BluetoothServiceLike {
  getCharacteristic: (characteristic: string) => Promise<BluetoothCharacteristicLike>;
}

interface BluetoothCharacteristicLike {
  startNotifications: () => Promise<BluetoothCharacteristicLike>;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  writeValueWithoutResponse?: (value: Uint8Array) => Promise<void>;
  writeValue: (value: Uint8Array) => Promise<void>;
}

interface Window {
  embedlensDesktop?: {
    isDesktop: boolean;
    platform: string;
    versions: { electron?: string; chrome?: string };
  };
}
