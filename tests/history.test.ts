import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePackOverrides } from '../src/store/usePackOverrides';
import { placementKey } from '../src/lib/packOverrides';
import { buildLayout } from '../src/lib/assembly';

const store = () => usePackOverrides.getState();

beforeEach(() => {
  store().resetAll();
  usePackOverrides.setState({ past: [], future: [] });
});

describe('装配编辑撤销与重做', () => {
  it('尺寸修改可撤销并重做', () => {
    store().setPackSize('bluepill', 'width', 30, 22.5);
    expect(store().packs.bluepill?.size?.width).toBe(30);
    expect(store().past).toHaveLength(1);

    store().undo();
    expect(store().packs.bluepill).toBeUndefined();

    store().redo();
    expect(store().packs.bluepill?.size?.width).toBe(30);
  });

  it('位置编辑撤销后几何与校验一起恢复', () => {
    const key = placementKey('stm32-2wd', 2, 'tb6612');
    store().setPlacement(key, { x: -40, z: 26 });
    expect(buildLayout('stm32-2wd', store()).issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP')).toBe(true);

    store().undo();
    expect(buildLayout('stm32-2wd', store()).stats.critical).toBe(0);
  });

  it('新增部件一步撤销，重做后回到 9 件', () => {
    store().addPlacement('stm32-2wd', { packId: 'mpu6050', x: 0, z: 20 });
    expect(buildLayout('stm32-2wd', store()).stats.parts).toBe(9);

    store().undo();
    expect(buildLayout('stm32-2wd', store()).stats.parts).toBe(8);

    store().redo();
    expect(buildLayout('stm32-2wd', store()).stats.parts).toBe(9);
  });

  it('移除部件撤销后接线一并恢复', () => {
    store().removePlacement('stm32-2wd', 1);
    expect(buildLayout('stm32-2wd', store()).preset.connections.some((item) => item.to.packId === 'ir5-tcrt5000')).toBe(false);

    store().undo();
    const layout = buildLayout('stm32-2wd', store());
    expect(layout.stats.parts).toBe(8);
    expect(layout.preset.connections.some((item) => item.to.packId === 'ir5-tcrt5000')).toBe(true);
    expect(layout.stats.critical).toBe(0);
  });

  it('连续拖拽同一部件合并成一步', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    try {
      const key = placementKey('stm32-2wd', 0, 'bluepill');
      store().setPlacement(key, { x: -30 });
      store().setPlacement(key, { x: -20 });
      store().setPlacement(key, { x: -10 });
      expect(store().past).toHaveLength(1);

      store().undo();
      expect(store().placements[key]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('撤销后的新编辑会清空重做栈', () => {
    store().setPackSource('bluepill', 'measured');
    store().undo();
    expect(store().future).toHaveLength(1);

    store().setPackSize('tb6612', 'width', 30, 26);
    expect(store().future).toHaveLength(0);

    store().redo();
    expect(store().packs.bluepill).toBeUndefined();
    expect(store().packs.tb6612?.size?.width).toBe(30);
  });
});
