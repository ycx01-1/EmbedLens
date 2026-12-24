import { create } from 'zustand';
import { PRESET_BY_ID, type AssemblyConnection, type DimensionSource, type PackSize, type Placement } from '../data/boardPacks';
import {
  applyPlacementOverride,
  clampOffset,
  clampSize,
  placementKey,
  type PackOverrideState,
  type PlacementOverride,
} from '../lib/packOverrides';

const STORAGE_KEY = 'embedlens.pack-overrides.v1';
const ROTATIONS: Array<0 | 90 | 180 | 270> = [0, 90, 180, 270];
/** 历史最多保留的步数，够回溯一轮装配调整即可。 */
const HISTORY_LIMIT = 50;
/** 同一目标的连续输入（拖拽、连点数字框）在这个时间窗内合并成一步。 */
const COALESCE_MS = 700;

type Snapshot = Required<PackOverrideState>;

let lastTag = '';
let lastTime = 0;

function emptyState(): Snapshot {
  return { packs: {}, placements: {}, connections: {}, placementLists: {} };
}

function readState(): Snapshot {
  if (typeof localStorage === 'undefined') return emptyState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<PackOverrideState>;
    return {
      packs: parsed.packs ?? {},
      placements: parsed.placements ?? {},
      connections: parsed.connections ?? {},
      placementLists: parsed.placementLists ?? {},
    };
  } catch {
    return emptyState();
  }
}

interface HistoryStore extends Snapshot {
  past: Snapshot[];
  future: Snapshot[];
}

interface PackOverrideStore extends HistoryStore {
  setPackSize: (packId: string, axis: keyof PackSize, value: number, fallback: number) => void;
  setPackSource: (packId: string, source: DimensionSource) => void;
  clearPackSource: (packId: string) => void;
  setPlacement: (key: string, patch: PlacementOverride) => void;
  addPlacement: (presetId: string, placement: Placement) => void;
  removePlacement: (presetId: string, index: number) => void;
  resetPlacements: (presetId: string) => void;
  setConnections: (presetId: string, connections: AssemblyConnection[]) => void;
  resetConnections: (presetId: string) => void;
  resetPack: (packId: string) => void;
  resetPlacement: (key: string) => void;
  resetAll: () => void;
  undo: () => void;
  redo: () => void;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function snapshot(state: Snapshot): Snapshot {
  return {
    packs: state.packs,
    placements: state.placements,
    connections: state.connections,
    placementLists: state.placementLists,
  };
}

/** 去掉某个预设下按序号保存的位置覆盖。 */
function dropPresetPlacements(
  placements: Record<string, PlacementOverride>,
  presetId: string,
): Record<string, PlacementOverride> {
  const prefix = `${presetId}:`;
  const next: Record<string, PlacementOverride> = {};
  for (const [key, value] of Object.entries(placements)) {
    if (!key.startsWith(prefix)) next[key] = value;
  }
  return next;
}

function currentList(state: Snapshot, presetId: string): Placement[] {
  return state.placementLists[presetId] ?? PRESET_BY_ID.get(presetId)?.placements ?? [];
}

/**
 * 增删部件会改变序号，位置覆盖里的序号键随之失效。
 * 这里把现有位置覆盖按当前序号“烘焙”进清单本身，再清掉序号键，保证增删前后部件坐标不变。
 */
function bakeList(
  state: Snapshot,
  presetId: string,
): { list: Placement[]; placements: Record<string, PlacementOverride> } {
  const list = currentList(state, presetId).map((placement, index) =>
    applyPlacementOverride(placement, state.placements[placementKey(presetId, index, placement.packId)]),
  );
  return { list, placements: dropPresetPlacements(state.placements, presetId) };
}

/**
 * 把一次编辑并入历史。tag 相同且间隔很短时视为同一次操作（例如拖动或按住数字框箭头），
 * 只压入一次快照，避免撤销时退化成几十个 1 mm 的小步。
 */
function record(
  state: PackOverrideStore,
  next: Partial<Snapshot>,
  tag: string,
): Partial<PackOverrideStore> {
  const now = Date.now();
  const coalesced = tag !== '' && tag === lastTag && now - lastTime < COALESCE_MS;
  lastTag = tag;
  lastTime = now;
  if (coalesced) return next;
  return {
    ...next,
    past: [...state.past, snapshot(state)].slice(-HISTORY_LIMIT),
    future: [],
  };
}

function clearCoalesce(): void {
  lastTag = '';
  lastTime = 0;
}

export const usePackOverrides = create<PackOverrideStore>((set) => ({
  ...readState(),
  past: [],
  future: [],
  setPackSize: (packId, axis, value, fallback) => set((state) => {
    const pack = state.packs[packId] ?? {};
    return record(state, {
      packs: {
        ...state.packs,
        [packId]: { ...pack, size: { ...(pack.size ?? {}), [axis]: clampSize(value, fallback) } },
      },
    }, `size:${packId}:${axis}`);
  }),
  setPackSource: (packId, source) => set((state) => {
    const pack = state.packs[packId] ?? {};
    return record(state, { packs: { ...state.packs, [packId]: { ...pack, source } } }, `source:${packId}`);
  }),
  clearPackSource: (packId) => set((state) => {
    const pack = state.packs[packId];
    if (!pack || pack.source === undefined) return state;
    const nextPack = { ...pack };
    delete nextPack.source;
    const next = nextPack.size === undefined
      ? { packs: without(state.packs, packId) }
      : { packs: { ...state.packs, [packId]: nextPack } };
    return record(state, next, `source:${packId}`);
  }),
  setPlacement: (key, patch) => set((state) => {
    const current = state.placements[key] ?? {};
    const next: PlacementOverride = { ...current };
    if (patch.x !== undefined) next.x = clampOffset(patch.x, current.x ?? 0);
    if (patch.z !== undefined) next.z = clampOffset(patch.z, current.z ?? 0);
    if (patch.rotation !== undefined && ROTATIONS.includes(patch.rotation)) next.rotation = patch.rotation;
    return record(state, { placements: { ...state.placements, [key]: next } }, `placement:${key}`);
  }),
  addPlacement: (presetId, placement) => set((state) => {
    const baked = bakeList(state, presetId);
    return record(state, {
      placements: baked.placements,
      placementLists: { ...state.placementLists, [presetId]: [...baked.list, placement] },
    }, '');
  }),
  removePlacement: (presetId, index) => set((state) => {
    const baked = bakeList(state, presetId);
    const removed = baked.list[index];
    if (!removed) return state;
    const list = baked.list.filter((_, position) => position !== index);
    // 该型号已完全从装配中移除时，顺手删掉指向它的接线，避免留下一堆“指向未安装板卡”的假故障。
    const stillInstalled = list.some((placement) => placement.packId === removed.packId);
    let connections = state.connections;
    if (!stillInstalled) {
      const source = state.connections[presetId] ?? PRESET_BY_ID.get(presetId)?.connections ?? [];
      const kept = source.filter(
        (connection) => connection.from.packId !== removed.packId && connection.to.packId !== removed.packId,
      );
      if (kept.length !== source.length) connections = { ...state.connections, [presetId]: kept };
    }
    return record(state, {
      placements: baked.placements,
      connections,
      placementLists: { ...state.placementLists, [presetId]: list },
    }, '');
  }),
  resetPlacements: (presetId) => set((state) => record(state, {
    placements: dropPresetPlacements(state.placements, presetId),
    placementLists: without(state.placementLists, presetId),
    connections: without(state.connections, presetId),
  }, '')),
  setConnections: (presetId, connections) => set((state) => record(state, {
    connections: { ...state.connections, [presetId]: connections },
  }, '')),
  resetConnections: (presetId) => set((state) => record(state, {
    connections: without(state.connections, presetId),
  }, '')),
  resetPack: (packId) => set((state) => record(state, { packs: without(state.packs, packId) }, '')),
  resetPlacement: (key) => set((state) => record(state, { placements: without(state.placements, key) }, '')),
  resetAll: () => set((state) => record(state, emptyState(), '')),
  undo: () => set((state) => {
    const previous = state.past.at(-1);
    if (!previous) return state;
    clearCoalesce();
    return {
      ...previous,
      past: state.past.slice(0, -1),
      future: [...state.future, snapshot(state)],
    };
  }),
  redo: () => set((state) => {
    const next = state.future.at(-1);
    if (!next) return state;
    clearCoalesce();
    return {
      ...next,
      past: [...state.past, snapshot(state)],
      future: state.future.slice(0, -1),
    };
  }),
}));

usePackOverrides.subscribe((state) => {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      packs: state.packs,
      placements: state.placements,
      connections: state.connections,
      placementLists: state.placementLists,
    }));
  } catch {
    // 隐私模式下写入会失败，覆盖仍只作用于当前会话。
  }
});
