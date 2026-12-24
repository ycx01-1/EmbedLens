import { useSyncExternalStore } from 'react';
import { telemetryEngine } from '../lib/TelemetryEngine';

export function useTelemetry() {
  return useSyncExternalStore(
    telemetryEngine.subscribe,
    telemetryEngine.getSnapshot,
    telemetryEngine.getSnapshot,
  );
}
