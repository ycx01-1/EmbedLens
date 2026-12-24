import { MODULE_BY_ID, PIN_DEFINITIONS } from '../data/hardware';
import type { AssemblyLayout, AssemblyPart } from './assembly';

/**
 * 当前装配对主控引脚的期望：哪一路网络接在哪里、应该处于什么外设模式。
 * 诊断与引脚视图都从这里取数据，切换主控或调整装配时会一起变化。
 */
export interface PinExpectation {
  id: string;
  net: string;
  moduleId: string;
  moduleName: string;
  function: string;
  expectedMode: string | null;
  signal?: string;
  connectionId: string;
  color: string;
  /** 该引脚所属的主控板卡 id，用于在三维模型上定位 */
  controllerPackId: string;
}

export function buildPinPlan(layout: AssemblyLayout): PinExpectation[] {
  const partByPack = new Map<string, AssemblyPart>();
  for (const part of layout.parts) {
    if (!partByPack.has(part.pack.id)) partByPack.set(part.pack.id, part);
  }
  const plan: PinExpectation[] = [];
  for (const connection of layout.preset.connections) {
    const from = partByPack.get(connection.from.packId);
    const to = partByPack.get(connection.to.packId);
    if (!from || !to || from.pack.category !== 'controller') continue;
    const pin = from.pack.pins.find((item) => item.id === connection.from.pin);
    plan.push({
      id: connection.from.pin,
      net: connection.net,
      moduleId: to.moduleId ?? to.pack.id,
      moduleName: to.pack.name,
      function: pin?.role ?? connection.net,
      expectedMode: connection.mode ?? null,
      signal: connection.signal,
      connectionId: connection.id,
      color: connection.color,
      controllerPackId: from.pack.id,
    });
  }
  return plan;
}

/** 没有装配上下文时回退到内置 STM32 引脚表，旧录制仍然可以解释。 */
export function fallbackPinPlan(): PinExpectation[] {
  return PIN_DEFINITIONS.map((pin) => ({
    id: pin.id,
    net: pin.net,
    moduleId: pin.moduleId,
    moduleName: MODULE_BY_ID.get(pin.moduleId)?.name ?? pin.moduleId,
    function: pin.function,
    expectedMode: pin.expectedMode,
    signal: pin.signal,
    connectionId: pin.id,
    color: '#65d6c2',
    controllerPackId: 'bluepill',
  }));
}

export function indexPinPlan(plan: PinExpectation[]): Map<string, PinExpectation> {
  return new Map(plan.map((pin) => [pin.id, pin]));
}

export function indexSignals(plan: PinExpectation[]): Map<string, PinExpectation> {
  return new Map(plan.filter((pin) => pin.signal).map((pin) => [pin.signal!, pin]));
}
