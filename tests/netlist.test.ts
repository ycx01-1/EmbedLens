import { describe, expect, it } from 'vitest';
import { buildLayout } from '../src/lib/assembly';
import { buildPinPlan } from '../src/lib/pinPlan';
import { formatNetlist, parseNetlist } from '../src/lib/netlist';
import type { PackOverrideState } from '../src/lib/packOverrides';

const SAMPLE = JSON.stringify([
  {
    net: 'NET_IR_1',
    from: { packId: 'bluepill', pin: 'PA0' },
    to: { packId: 'ir5-tcrt5000', pin: 'OUT1' },
    kind: 'analog',
    mode: 'ADC1_IN0',
    signal: 'sensor.ir1',
  },
  {
    net: 'NET_VM',
    from: { packId: 'battery-3s', pin: 'B+' },
    to: { packId: 'tb6612', pin: 'VM' },
    kind: 'power',
    voltage: 11.1,
  },
]);

describe('接线表导入导出', () => {
  it('解析合法接线表并补齐默认颜色', () => {
    const result = parseNetlist(SAMPLE);
    expect(result.issues).toEqual([]);
    expect(result.connections).toHaveLength(2);
    expect(result.connections[0]).toMatchObject({
      net: 'NET_IR_1',
      kind: 'analog',
      mode: 'ADC1_IN0',
      signal: 'sensor.ir1',
      color: '#65d6c2',
    });
    expect(result.connections[1].voltage).toBe(11.1);
  });

  it('支持 { connections: [...] } 结构', () => {
    const result = parseNetlist(`{"connections":${SAMPLE}}`);
    expect(result.issues).toEqual([]);
    expect(result.connections).toHaveLength(2);
  });

  it('拒绝未知板卡与未知引脚，并说明是哪一条', () => {
    const missingPack = parseNetlist(JSON.stringify([
      { net: 'NET_X', from: { packId: 'ghost-board', pin: 'PA0' }, to: { packId: 'bluepill', pin: 'PA1' } },
    ]));
    expect(missingPack.connections).toHaveLength(0);
    expect(missingPack.issues[0]).toContain('模型库没有板卡 ghost-board');

    const missingPin = parseNetlist(JSON.stringify([
      { net: 'NET_Y', from: { packId: 'bluepill', pin: 'PZ9' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' } },
    ]));
    expect(missingPin.issues[0]).toContain('没有引脚 PZ9');
  });

  it('拒绝非法 kind 与损坏的 JSON', () => {
    const badKind = parseNetlist(JSON.stringify([
      { net: 'NET_Z', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, kind: 'magic' },
    ]));
    expect(badKind.issues[0]).toContain('kind 只能是');
    expect(parseNetlist('{oops').issues[0]).toContain('JSON 解析失败');
    expect(parseNetlist('[]').issues[0]).toContain('接线表为空');
  });

  it('自定义接线表会驱动三维走线与引脚计划', () => {
    const parsed = parseNetlist(SAMPLE);
    const overrides: PackOverrideState = {
      packs: {},
      placements: {},
      connections: { 'stm32-2wd': parsed.connections },
    };
    const layout = buildLayout('stm32-2wd', overrides);
    expect(layout.preset.connections).toHaveLength(2);
    expect(layout.stats.wires).toBe(2);

    const plan = buildPinPlan(layout);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ id: 'PA0', net: 'NET_IR_1', expectedMode: 'ADC1_IN0' });
  });

  it('自定义接线表缺少共地时由装配规则报出来', () => {
    const parsed = parseNetlist(SAMPLE);
    const layout = buildLayout('stm32-2wd', { packs: {}, placements: {}, connections: { 'stm32-2wd': parsed.connections } });
    expect(layout.issues.some((issue) => issue.ruleId === 'POWER-NO-GROUND')).toBe(true);
  });

  it('导出后可再次导入，网络与端点保持一致', () => {
    const layout = buildLayout('stm32-2wd');
    const exported = formatNetlist(layout.preset.connections);
    const reparsed = parseNetlist(exported);
    expect(reparsed.issues).toEqual([]);
    expect(reparsed.connections).toHaveLength(layout.preset.connections.length);
    expect(reparsed.connections.map((item) => `${item.net}:${item.from.packId}.${item.from.pin}->${item.to.packId}.${item.to.pin}`))
      .toEqual(layout.preset.connections.map((item) => `${item.net}:${item.from.packId}.${item.from.pin}->${item.to.packId}.${item.to.pin}`));
    expect(reparsed.connections.map((item) => item.mode)).toEqual(layout.preset.connections.map((item) => item.mode));
  });
});
