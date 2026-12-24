import { create } from 'zustand';
import type { Scenario } from '../types/telemetry';

interface WorkbenchState {
  selectedModuleId: string;
  scenario: Scenario;
  viewMode: 'assembly' | 'electrical' | 'pins';
  leftTab: 'modules' | 'pins' | 'assembly';
  rightTab: 'diagnostics' | 'parameters' | 'records' | 'flash';
  visibleChannels: string[];
  bridgeUrl: string;
  presetId: string;
  /** 引脚视图里选中的引脚，三维模型上会点亮对应排针位置 */
  focusedPin: { packId: string; pinId: string } | null;
  setSelectedModule: (id: string) => void;
  setScenario: (scenario: Scenario) => void;
  setViewMode: (mode: WorkbenchState['viewMode']) => void;
  setLeftTab: (tab: WorkbenchState['leftTab']) => void;
  setRightTab: (tab: WorkbenchState['rightTab']) => void;
  toggleChannel: (key: string) => void;
  setBridgeUrl: (url: string) => void;
  setPresetId: (id: string) => void;
  setFocusedPin: (pin: WorkbenchState['focusedPin']) => void;
}

export const useWorkbench = create<WorkbenchState>((set) => ({
  selectedModuleId: 'mcu',
  scenario: 'normal',
  viewMode: 'assembly',
  leftTab: 'modules',
  rightTab: 'diagnostics',
  visibleChannels: ['line.error', 'motor.leftSpeed', 'motor.rightSpeed'],
  bridgeUrl: 'ws://127.0.0.1:8787/control',
  presetId: 'stm32-2wd',
  focusedPin: null,
  setSelectedModule: (selectedModuleId) => set({ selectedModuleId }),
  setScenario: (scenario) => set({ scenario }),
  setViewMode: (viewMode) => set({ viewMode }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setRightTab: (rightTab) => set({ rightTab }),
  setBridgeUrl: (bridgeUrl) => set({ bridgeUrl }),
  setPresetId: (presetId) => set({ presetId }),
  setFocusedPin: (focusedPin) => set({ focusedPin }),
  toggleChannel: (key) => set((state) => ({
    visibleChannels: state.visibleChannels.includes(key)
      ? state.visibleChannels.filter((channel) => channel !== key)
      : [...state.visibleChannels, key],
  })),
}));
