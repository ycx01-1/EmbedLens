import { afterEach, describe, expect, it, vi } from 'vitest';
import { SimulatorTransport } from '../src/lib/transports';
import { runDiagnostics } from '../src/lib/diagnostics';
import type { TelemetryFrame } from '../src/types/telemetry';

// 网页演示版靠浏览器内 SimulatorTransport 跑模拟数据，不依赖硬件桥。
// 这里在 Node 里把 window 指向 globalThis，验证同一份模拟逻辑：
// 能出帧、数据在变、故障注入能触发诊断。
describe('web demo simulator', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('emits changing telemetry frames and fault injection triggers diagnostics', async () => {
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
    const frames: TelemetryFrame[] = [];
    const transport = new SimulatorTransport('normal');
    await transport.connect({
      onFrame: (frame) => frames.push(frame),
      onState: () => undefined,
      onLog: () => undefined,
    });
    vi.advanceTimersByTime(1000);
    expect(frames.length).toBeGreaterThan(10);
    expect(frames[0].deviceId).toBe('sim-stm32-line-car');
    const speeds = new Set(frames.map((frame) => frame.signals['motor.leftSpeed']));
    expect(speeds.size).toBeGreaterThan(1);

    transport.setScenario('motor-stalled');
    const before = frames.length;
    vi.advanceTimersByTime(1000);
    const stalled = frames.slice(before);
    expect(stalled.length).toBeGreaterThan(10);
    expect(stalled.at(-1)?.signals['motor.leftSpeed']).toBeLessThan(0.01);
    const diagnostics = runDiagnostics(stalled.at(-1)!, stalled, false);
    expect(diagnostics.length).toBeGreaterThan(0);

    await transport.disconnect();
  });
});
