import { PACK_BY_ID } from '../data/boardPacks';
import type { AssemblyLayout } from './assembly';

/** 装配物料清单的一行：同一型号合并数量，位置逐条列出。 */
export interface BomRow {
  packId: string;
  name: string;
  model: string;
  category: string;
  quantity: number;
  size: { width: number; depth: number; height: number };
  source: string;
  positions: string[];
  moduleIds: string[];
}

export interface DrillHole {
  packId: string;
  name: string;
  /** 同一块板内的孔序号（从 1 开始）。 */
  index: number;
  x: number;
  z: number;
  diameter: number;
  layer: 'top' | 'bottom';
}

const SOURCE_LABEL: Record<string, string> = {
  datasheet: '厂商图纸',
  typical: '常见实测',
  measured: '本机实测',
};

const LAYER_LABEL = { top: '上层', bottom: '下层' } as const;

function rotateXZ(x: number, z: number, rotation: number): { x: number; z: number } {
  switch (rotation) {
    case 90:
      return { x: z, z: -x };
    case 180:
      return { x: -x, z: -z };
    case 270:
      return { x: -z, z: x };
    default:
      return { x, z };
  }
}

/** 按装配清单汇总物料；尺寸用实测覆盖后的值，和三维模型完全一致。 */
export function buildBom(layout: AssemblyLayout): BomRow[] {
  const rows = new Map<string, BomRow>();
  for (const part of layout.parts) {
    const existing = rows.get(part.pack.id);
    const position = `${part.center.x} / ${part.center.z} mm · ${part.rotation}° · ${LAYER_LABEL[part.layer]}`;
    if (existing) {
      existing.quantity += 1;
      existing.positions.push(position);
      if (part.moduleId && !existing.moduleIds.includes(part.moduleId)) existing.moduleIds.push(part.moduleId);
      continue;
    }
    rows.set(part.pack.id, {
      packId: part.pack.id,
      name: part.pack.name,
      model: part.pack.model,
      category: part.pack.category,
      quantity: 1,
      size: {
        width: part.footprint.width,
        depth: part.footprint.depth,
        height: part.pack.size.height,
      },
      source: SOURCE_LABEL[part.pack.dimensionSource] ?? part.pack.dimensionSource,
      positions: [position],
      moduleIds: part.moduleId ? [part.moduleId] : [],
    });
  }
  return [...rows.values()];
}

/**
 * 钻孔模板：底板孔 + 所有带安装孔的部件孔，全部换算到底板坐标系（mm）。
 * 直接打印贴在亚克力板上，按中心点打孔即可复现当前装配。
 */
export function buildDrillTemplate(layout: AssemblyLayout): DrillHole[] {
  const holes: DrillHole[] = [];
  const platePack = PACK_BY_ID.get(layout.preset.plate.packId);
  (platePack?.mountingHoles ?? []).forEach((hole, index) => {
    holes.push({
      packId: platePack!.id,
      name: platePack!.name,
      index: index + 1,
      x: hole.x,
      z: hole.z,
      diameter: hole.diameter,
      layer: 'top',
    });
  });
  for (const part of layout.parts) {
    part.pack.mountingHoles.forEach((hole, index) => {
      const rotated = rotateXZ(hole.x, hole.z, part.rotation);
      holes.push({
        packId: part.pack.id,
        name: part.pack.name,
        index: index + 1,
        x: Math.round((part.placement.x + rotated.x) * 10) / 10,
        z: Math.round((part.placement.z + rotated.z) * 10) / 10,
        diameter: hole.diameter,
        layer: part.layer,
      });
    });
  }
  return holes;
}

function cell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows: Array<Array<string | number>>): string {
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}

/** 导出为 Excel 可直接打开的 CSV；位置用“·”分段，避免额外引号。 */
export function formatBomCsv(rows: BomRow[]): string {
  const header = ['序号', '部件', '型号', '数量', '外形(mm)', '尺寸来源', '安装位置', '模块'];
  const body = rows.map((row, index) => [
    index + 1,
    row.name,
    row.model,
    row.quantity,
    `${row.size.width} × ${row.size.depth} × ${row.size.height}`,
    row.source,
    row.positions.join(' | '),
    row.moduleIds.length > 0 ? row.moduleIds.join(' / ') : '—',
  ]);
  return toCsv([header, ...body]);
}

export function formatDrillCsv(holes: DrillHole[]): string {
  const header = ['序号', '板卡', '孔序号', '直径(mm)', 'x(mm)', 'z(mm)', '层'];
  const body = holes.map((hole, index) => [
    index + 1,
    hole.name,
    hole.index,
    hole.diameter,
    hole.x,
    hole.z,
    LAYER_LABEL[hole.layer],
  ]);
  return toCsv([header, ...body]);
}
