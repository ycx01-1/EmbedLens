import { describe, expect, it } from 'vitest';
import type { AssemblyPreset } from '../src/data/boardPacks';
import { buildLayout, buildLayoutFromPreset } from '../src/lib/assembly';
import { buildBom, buildDrillTemplate, formatBomCsv, formatDrillCsv } from '../src/lib/bom';

function preset(overrides: Partial<AssemblyPreset>): AssemblyPreset {
  return {
    id: 'test',
    name: '测试装配',
    description: '',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [],
    connections: [],
    notes: [],
    ...overrides,
  };
}

describe('装配物料清单', () => {
  const layout = buildLayout('stm32-2wd');

  it('同型号部件合并数量并保留各自位置', () => {
    const bom = buildBom(layout);
    expect(bom).toHaveLength(7);
    const motor = bom.find((row) => row.packId === 'motor-ga25')!;
    expect(motor.quantity).toBe(2);
    expect(motor.positions).toHaveLength(2);
    expect(motor.positions[0]).toContain('下层');
    expect(motor.moduleIds).toEqual(['motor-left', 'motor-right']);
    expect(bom.find((row) => row.packId === 'bluepill')?.source).toBe('厂商图纸');
  });

  it('物料尺寸取实测覆盖后的占位', () => {
    const bom = buildBom(buildLayout('stm32-2wd', { packs: { bluepill: { size: { width: 30 } } }, placements: {} }));
    const mcu = bom.find((row) => row.packId === 'bluepill')!;
    expect(mcu.size.width).toBe(30);
    expect(mcu.source).toBe('本机实测');
  });

  it('四驱预设把四台电机合并成一行数量 4', () => {
    const bom = buildBom(buildLayout('stm32-4wd'));
    const motor = bom.find((row) => row.packId === 'motor-ga25')!;
    expect(motor.quantity).toBe(4);
    expect(motor.positions).toHaveLength(4);
    expect(motor.positions.filter((position) => position.includes('下层'))).toHaveLength(4);
  });

  it('TT 四驱底盘按 190 × 130 汇总，电机数量 4', () => {
    const bom = buildBom(buildLayout('stm32-4wd-tt'));
    const motor = bom.find((row) => row.packId === 'motor-tt')!;
    expect(motor.quantity).toBe(4);
    const holes = buildDrillTemplate(buildLayout('stm32-4wd-tt'));
    expect(holes.filter((hole) => hole.packId === 'chassis-4wd-tt')).toHaveLength(6);
  });

  it('导出 CSV 含表头且行数与物料种类一致', () => {
    const csv = formatBomCsv(buildBom(layout));
    const lines = csv.split('\n');
    expect(lines[0]).toBe('序号,部件,型号,数量,外形(mm),尺寸来源,安装位置,模块');
    expect(lines).toHaveLength(8);
    expect(lines[1].startsWith('1,')).toBe(true);
    expect(csv).toContain('STM32F103C8T6');
  });

  it('含逗号的字段会被引号包裹', () => {
    const csv = formatBomCsv([{
      packId: 'x',
      name: '姿态传感器',
      model: 'GY-521, MPU6050',
      category: 'sensor',
      quantity: 1,
      size: { width: 21, depth: 16, height: 3 },
      source: '常见实测',
      positions: ['0 / 20 mm · 0° · 上层'],
      moduleIds: [],
    }]);
    expect(csv.split('\n')[1]).toContain('"GY-521, MPU6050"');
  });
});

describe('钻孔模板', () => {
  it('底板孔与部件孔都换算到底板坐标系', () => {
    const holes = buildDrillTemplate(buildLayout('stm32-2wd'));
    expect(holes).toHaveLength(10);
    expect(holes[0]).toMatchObject({ packId: 'chassis-2wd', x: -48, z: -68, diameter: 3.2 });
    const driverHoles = holes.filter((hole) => hole.packId === 'tb6612');
    expect(driverHoles).toHaveLength(4);
    expect(driverHoles[0]).toMatchObject({ x: 29, z: 36, diameter: 2 });
  });

  it('部件旋转后孔位跟着旋转', () => {
    const holes = buildDrillTemplate(buildLayoutFromPreset(preset({
      placements: [{ packId: 'tb6612', x: 10, z: 20, rotation: 90 }],
    })));
    const driverHoles = holes.filter((hole) => hole.packId === 'tb6612');
    expect(driverHoles.map((hole) => [hole.x, hole.z])).toEqual([[16, 29], [16, 11], [4, 29], [4, 11]]);
  });

  it('钻孔 CSV 表头与行数正确', () => {
    const holes = buildDrillTemplate(buildLayout('stm32-2wd'));
    const lines = formatDrillCsv(holes).split('\n');
    expect(lines[0]).toBe('序号,板卡,孔序号,直径(mm),x(mm),z(mm),层');
    expect(lines).toHaveLength(holes.length + 1);
  });
});
