import { useMemo } from 'react';
import { buildLayout, type AssemblyLayout } from '../lib/assembly';
import { buildPinPlan, type PinExpectation } from '../lib/pinPlan';
import { usePackOverrides } from './usePackOverrides';
import { useWorkbench } from './useWorkbench';

/** 当前装配方案 + 用户实测覆盖后的布局，全应用共用同一份结果。 */
export function useAssemblyLayout(): AssemblyLayout {
  const presetId = useWorkbench((state) => state.presetId);
  const packs = usePackOverrides((state) => state.packs);
  const placements = usePackOverrides((state) => state.placements);
  const connections = usePackOverrides((state) => state.connections);
  const placementLists = usePackOverrides((state) => state.placementLists);
  return useMemo(
    () => buildLayout(presetId, { packs, placements, connections, placementLists }),
    [presetId, packs, placements, connections, placementLists],
  );
}

/** 由布局推导出的主控引脚期望，诊断与引脚视图共用。 */
export function usePinPlan(layout: AssemblyLayout): PinExpectation[] {
  return useMemo(() => buildPinPlan(layout), [layout]);
}
