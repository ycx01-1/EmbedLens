import type { AssemblyConnection, BoardPack, DimensionSource, PackSize, Placement } from '../data/boardPacks';

/** 用户对单个板卡的实测尺寸覆盖（可只改某一维）。 */
export interface PackOverride {
  size?: Partial<PackSize>;
  source?: DimensionSource;
}

/** 用户对某个装配位置的覆盖。 */
export interface PlacementOverride {
  x?: number;
  z?: number;
  rotation?: 0 | 90 | 180 | 270;
}

export interface PackOverrideState {
  packs: Record<string, PackOverride>;
  placements: Record<string, PlacementOverride>;
  /** 按预设保存的自定义接线表；不存在时使用预设自带的接线。 */
  connections?: Record<string, AssemblyConnection[]>;
  /** 按预设保存的自定义装配清单；不存在时使用预设自带的 placements。 */
  placementLists?: Record<string, Placement[]>;
}

export const EMPTY_OVERRIDES: PackOverrideState = {
  packs: {},
  placements: {},
  connections: {},
  placementLists: {},
};

const MIN_SIZE_MM = 4;
const MAX_SIZE_MM = 400;
const MAX_OFFSET_MM = 300;

function clamp(value: number, minimum: number, maximum: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, value));
}

export function clampSize(value: number, fallback: number): number {
  return clamp(value, MIN_SIZE_MM, MAX_SIZE_MM, fallback);
}

export function clampOffset(value: number, fallback: number): number {
  return clamp(value, -MAX_OFFSET_MM, MAX_OFFSET_MM, fallback);
}

/** 装配位置的覆盖键：预设 + 序号 + 板卡，保证同一板卡放两次也互不影响。 */
export function placementKey(presetId: string, index: number, packId: string): string {
  return `${presetId}:${index}:${packId}`;
}

export function applyPackOverride(pack: BoardPack, override?: PackOverride): BoardPack {
  if (!override) return pack;
  const size: PackSize = {
    width: clampSize(override.size?.width ?? pack.size.width, pack.size.width),
    depth: clampSize(override.size?.depth ?? pack.size.depth, pack.size.depth),
    height: clampSize(override.size?.height ?? pack.size.height, pack.size.height),
  };
  const unchanged = size.width === pack.size.width && size.depth === pack.size.depth && size.height === pack.size.height;
  return {
    ...pack,
    size,
    dimensionSource: override.source ?? (unchanged ? pack.dimensionSource : 'measured'),
  };
}

export function applyPlacementOverride(placement: Placement, override?: PlacementOverride): Placement {
  if (!override) return placement;
  return {
    ...placement,
    x: clampOffset(override.x ?? placement.x, placement.x),
    z: clampOffset(override.z ?? placement.z, placement.z),
    rotation: override.rotation ?? placement.rotation ?? 0,
  };
}

export function countPackOverrides(state: PackOverrideState): number {
  return Object.keys(state.packs).length + Object.keys(state.placements).length;
}
