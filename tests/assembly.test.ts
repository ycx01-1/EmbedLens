import { describe, expect, it, beforeEach } from 'vitest';
import { ASSEMBLY_PRESETS, PACK_BY_ID, type AssemblyPreset } from '../src/data/boardPacks';
import { STACK_HEIGHT_MM, buildLayout, buildLayoutFromPreset, dragToPlacement, findFreeSpot, pinPosition } from '../src/lib/assembly';
import { PIN_DEFINITIONS } from '../src/data/hardware';
import { placementKey, type PackOverrideState } from '../src/lib/packOverrides';
import { usePackOverrides } from '../src/store/usePackOverrides';

const stm32 = ASSEMBLY_PRESETS.find((preset) => preset.id === 'stm32-2wd')!;
const esp32 = ASSEMBLY_PRESETS.find((preset) => preset.id === 'esp32-2wd')!;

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

describe('装配布局', () => {
  it('STM32 预设没有阻断级问题，所有接线都能落到引脚坐标', () => {
    const layout = buildLayout('stm32-2wd');
    expect(layout.stats.critical).toBe(0);
    expect(layout.stats.parts).toBe(stm32.placements.length);
    expect(layout.stats.wires).toBe(stm32.connections.length);
    for (const wire of layout.wires) {
      expect(Number.isFinite(wire.from.x)).toBe(true);
      expect(Number.isFinite(wire.to.y)).toBe(true);
    }
  });

  it('ESP32 预设同样通过校验，换主控不改底板', () => {
    const layout = buildLayout('esp32-2wd');
    expect(layout.stats.critical).toBe(0);
    expect(layout.plate).toEqual({ width: 120, depth: 160, thickness: 3 });
    const mcu = layout.parts.find((part) => part.pack.id === 'esp32-devkit');
    expect(mcu?.moduleId).toBe('mcu');
  });

  it('四驱预设：四台电机都在底板下方，接线与校验齐全', () => {
    const layout = buildLayout('stm32-4wd');
    const motors = layout.parts.filter((part) => part.pack.id === 'motor-ga25');
    expect(motors).toHaveLength(4);
    expect(motors.every((motor) => motor.layer === 'bottom')).toBe(true);
    expect(new Set(motors.map((motor) => motor.center.z)).size).toBe(2);
    expect(layout.stats.parts).toBe(10);
    expect(layout.stats.wires).toBe(16);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED')).toBe(false);
  });

  it('TT 四驱预设：190 × 130 底板、四台无编码器电机、0 阻断', () => {
    const layout = buildLayout('stm32-4wd-tt');
    expect(layout.plate).toEqual({ width: 190, depth: 130, thickness: 3 });
    const motors = layout.parts.filter((part) => part.pack.id === 'motor-tt');
    expect(motors).toHaveLength(4);
    expect(motors.every((motor) => motor.layer === 'bottom')).toBe(true);
    expect(motors.every((motor) => motor.pack.wheelPackId === 'wheel-65')).toBe(true);
    expect(layout.stats.parts).toBe(10);
    expect(layout.stats.wires).toBe(14);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED')).toBe(false);
  });

  it('云台预设：舵机、超声波、OLED 与蓝牙共用一块底板且校验通过', () => {
    const layout = buildLayout('stm32-pan-tilt');
    expect(layout.stats.parts).toBe(7);
    expect(layout.stats.wires).toBe(19);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED')).toBe(false);
    expect(layout.issues.filter((issue) => issue.ruleId.startsWith('NET-'))).toEqual([]);
    expect(layout.issues.some((issue) => issue.ruleId === 'LEVEL-MISMATCH')).toBe(false);
    const pan = layout.preset.connections.find((item) => item.id === 'pan-pwm');
    expect(pan).toMatchObject({ kind: 'pwm', mode: 'TIM1_CH1', signal: 'servo.pan' });
    expect(layout.parts.find((part) => part.pack.id === 'sg90')?.layer).toBe('top');
  });

  it('双轴云台：俯仰舵机叠在方位舵机上，不被判重叠且仍校验通过', () => {
    const layout = buildLayout('stm32-pan-tilt-2axis');
    expect(layout.stats.parts).toBe(7);
    expect(layout.stats.wires).toBe(18);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.filter((issue) => issue.ruleId.startsWith('ASSEMBLY-') || issue.ruleId.startsWith('NET-'))).toEqual([]);
    const pan = layout.parts.find((part) => part.pack.id === 'sg90')!;
    const tilt = layout.parts.find((part) => part.pack.id === 'sg90-b')!;
    expect(pan.stackLevel).toBe(0);
    expect(tilt.stackLevel).toBe(1);
    expect(tilt.center.y).toBeCloseTo(pan.center.y + STACK_HEIGHT_MM, 5);
    const tiltWires = layout.preset.connections.filter(
      (item) => item.to.packId === 'sg90-b' || item.from.packId === 'sg90-b',
    );
    expect(tiltWires).toHaveLength(3);
  });

  it('同一位置不同叠层不算重叠，同层仍拦下', () => {
    const build = (secondLevel: number) => buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 0 },
        { packId: 'oled-096', x: 0, z: 0, stackLevel: secondLevel },
      ],
      connections: [],
    }));
    expect(build(0).issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP')).toBe(true);
    expect(build(1).issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP')).toBe(false);
  });

  it('麦轮预设：四路独立驱动、四个电机都换成麦轮，校验通过', () => {
    const layout = buildLayout('stm32-mecanum');
    const motors = layout.parts.filter((part) => part.pack.id === 'motor-tt');
    expect(motors).toHaveLength(4);
    expect(motors.every((motor) => motor.wheelPackId === 'wheel-mecanum-60')).toBe(true);
    expect(layout.stats.parts).toBe(11);
    expect(layout.stats.wires).toBe(18);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED')).toBe(false);
    const drivers = layout.parts.filter((part) => part.pack.id.startsWith('tb6612'));
    expect(drivers).toHaveLength(2);
    const pwm = layout.preset.connections.filter((item) => item.kind === 'pwm');
    expect(pwm.map((item) => item.mode)).toEqual(['TIM1_CH1', 'TIM1_CH4', 'TIM3_CH1', 'TIM3_CH2']);
    expect(pwm.filter((item) => item.to.packId === 'tb6612-b')).toHaveLength(2);
  });

  it('分压系数让 5 V 传感器直连 3.3 V 主控不再误报超压', () => {
    const build = (attenuation?: number) => buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 40 },
        { packId: 'hc-sr04', x: 30, z: 40 },
      ],
      connections: [{
        id: 'echo',
        net: 'NET_SONAR_ECHO',
        kind: 'digital',
        from: { packId: 'hc-sr04', pin: 'ECHO' },
        to: { packId: 'bluepill', pin: 'PA6' },
        color: '#fff',
        ...(attenuation === undefined ? {} : { attenuation }),
      }],
    }));
    expect(build().issues.some((issue) => issue.ruleId === 'LEVEL-MISMATCH')).toBe(true);
    expect(build(0.6).issues.some((issue) => issue.ruleId === 'LEVEL-MISMATCH')).toBe(false);
  });

  it('引脚定位与三维排针一致：落在主控板边缘、高度为板厚加半高', () => {
    const layout = buildLayout('stm32-2wd');
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    const point = pinPosition(layout, 'bluepill', 'PA9')!;
    expect(Math.abs(point.x - mcu.center.x)).toBeCloseTo(mcu.pack.size.width / 2, 5);
    expect(point.y).toBeCloseTo(layout.plate.thickness + mcu.pack.size.height, 5);
    expect(Math.abs(point.z - mcu.center.z)).toBeLessThanOrEqual(mcu.pack.size.depth / 2 + 0.01);
    expect(pinPosition(layout, 'bluepill', 'NOPE')).toBeNull();
    expect(pinPosition(layout, 'no-such-pack', 'PA9')).toBeNull();
  });

  it('按毫米换算排布：Blue Pill 实际占位 22.5 × 53 mm，位于底板上方', () => {
    const layout = buildLayout('stm32-2wd');
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    expect(mcu.footprint).toEqual({ width: 22.5, depth: 53 });
    expect(mcu.center.y).toBeCloseTo(3 + 10.5 / 2, 5);
    expect(mcu.bounds.minX).toBeCloseTo(-51.25, 5);
    expect(mcu.bounds.maxZ).toBeCloseTo(52.5, 5);
  });

  it('装配接线的主控引脚与引脚视图使用同一套网络名', () => {
    const nets = new Map(PIN_DEFINITIONS.map((pin) => [pin.id, pin.net]));
    for (const connection of stm32.connections) {
      if (PACK_BY_ID.get(connection.from.packId)?.category !== 'controller') continue;
      const expected = nets.get(connection.from.pin);
      if (expected === undefined) continue;
      expect(connection.net).toBe(expected);
    }
  });

  it('部件重叠会报阻断问题', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 0 },
        { packId: 'tb6612', x: 0, z: 0 },
      ],
    }));
    const overlap = layout.issues.find((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP');
    expect(overlap?.severity).toBe('critical');
    expect(overlap?.evidence[0]).toMatch(/重叠区域/);
  });

  it('超出底板会报阻断问题，伸出底板的电机豁免', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'battery-3s', x: 0, z: 60 },
        { packId: 'motor-ga25', x: -60, z: 0, layer: 'bottom', allowOffPlate: true },
      ],
    }));
    const bounds = layout.issues.filter((issue) => issue.ruleId === 'ASSEMBLY-BOUNDS');
    expect(bounds).toHaveLength(1);
    expect(bounds[0].title).toContain('动力电池');
  });

  it('同一主控引脚被两路占用会报错', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 40 },
        { packId: 'ir5-tcrt5000', x: 0, z: 70 },
      ],
      connections: [
        { id: 'a', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, color: '#fff' },
        { id: 'b', net: 'NET_IR_2', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, color: '#fff' },
      ],
    }));
    const duplicate = layout.issues.find((issue) => issue.ruleId === 'PIN-DUPLICATE');
    expect(duplicate?.severity).toBe('critical');
    expect(duplicate?.evidence[0]).toContain('NET_IR_1');
  });

  it('5 V 传感器直连 3.3 V 模拟输入会告警', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 40 },
        { packId: 'hc-sr04', x: 0, z: 70 },
      ],
      connections: [
        { id: 'echo', net: 'NET_ECHO', kind: 'digital', from: { packId: 'hc-sr04', pin: 'ECHO' }, to: { packId: 'bluepill', pin: 'PA0' }, color: '#fff' },
      ],
    }));
    const level = layout.issues.find((issue) => issue.ruleId === 'LEVEL-MISMATCH');
    expect(level?.severity).toBe('warning');
    expect(level?.summary).toContain('3.3');
  });

  it('供电过压为阻断项，有接线但缺共地为警告', () => {
    const layout = buildLayoutFromPreset(preset({
      plate: { packId: 'chassis-2wd', width: 160, depth: 200, thickness: 3 },
      placements: [
        { packId: 'battery-3s', x: 0, z: -60 },
        { packId: 'esp32-devkit', x: 0, z: 40 },
      ],
      connections: [
        { id: 'p', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'esp32-devkit', pin: 'VIN' }, color: '#fff' },
      ],
    }));
    expect(layout.issues.some((issue) => issue.ruleId === 'POWER-OVERVOLTAGE' && issue.severity === 'critical')).toBe(true);
    expect(layout.issues.some((issue) => issue.ruleId === 'POWER-NO-GROUND' && issue.severity === 'warning')).toBe(true);
  });

  it('电池到主控没有供电路径时提示', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'battery-3s', x: 0, z: -50 },
        { packId: 'bluepill', x: 0, z: 40 },
      ],
      connections: [],
    }));
    expect(layout.issues.some((issue) => issue.ruleId === 'POWER-UNREACHABLE')).toBe(true);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED')).toBe(true);
  });

  it('两个预设的板卡尺寸都有明确来源标注', () => {
    for (const presetItem of ASSEMBLY_PRESETS) {
      for (const placement of presetItem.placements) {
        const pack = PACK_BY_ID.get(placement.packId);
        expect(pack).toBeDefined();
        expect(['datasheet', 'typical', 'measured']).toContain(pack!.dimensionSource);
        expect(pack!.size.width).toBeGreaterThan(0);
      }
    }
  });

  it('ESP32 与 STM32 预设的模拟通道都落在模拟引脚上', () => {
    for (const presetItem of [stm32, esp32]) {
      const layout = buildLayoutFromPreset(presetItem);
      const controller = layout.parts.find((part) => part.pack.category === 'controller')!;
      for (const connection of presetItem.connections) {
        if (connection.kind !== 'analog' || connection.from.packId !== controller.pack.id) continue;
        const pin = controller.pack.pins.find((item) => item.id === connection.from.pin);
        expect(pin?.analog).toBe(true);
      }
    }
  });
});

describe('实测尺寸与位置覆盖', () => {
  it('覆盖板卡宽度后占位重算并自动标记为本机实测', () => {
    const overrides: PackOverrideState = { packs: { bluepill: { size: { width: 30 } } }, placements: {} };
    const layout = buildLayout('stm32-2wd', overrides);
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    expect(mcu.footprint.width).toBe(30);
    expect(mcu.pack.size.depth).toBe(53);
    expect(mcu.pack.dimensionSource).toBe('measured');
    expect(layout.stats.critical).toBe(0);
  });

  it('位置覆盖后校验使用的是覆盖后的坐标', () => {
    const overrides: PackOverrideState = {
      packs: {},
      placements: { [placementKey('stm32-2wd', 2, 'tb6612')]: { x: -40, z: 26 } },
    };
    const layout = buildLayout('stm32-2wd', overrides);
    const driver = layout.parts.find((part) => part.pack.id === 'tb6612')!;
    expect(driver.center).toMatchObject({ x: -40, z: 26 });
    expect(layout.issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP')).toBe(true);
  });

  it('旋转覆盖会交换宽深并触发新的越界检查', () => {
    const overrides: PackOverrideState = {
      packs: {},
      placements: { [placementKey('stm32-2wd', 0, 'bluepill')]: { rotation: 90 } },
    };
    const layout = buildLayout('stm32-2wd', overrides);
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    expect(mcu.footprint).toEqual({ width: 53, depth: 22.5 });
    expect(layout.issues.some((issue) => issue.ruleId === 'ASSEMBLY-BOUNDS')).toBe(true);
  });

  it('异常输入被限幅，不会生成荒谬的模型', () => {
    const overrides: PackOverrideState = {
      packs: { bluepill: { size: { width: 9999, height: Number.NaN } } },
      placements: { [placementKey('stm32-2wd', 0, 'bluepill')]: { x: -9999 } },
    };
    const layout = buildLayout('stm32-2wd', overrides);
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    expect(mcu.pack.size.width).toBe(400);
    expect(mcu.pack.size.height).toBe(10.5);
    expect(mcu.center.x).toBe(-300);
  });

  it('恢复覆盖后回到原始几何与来源标注', () => {
    const layout = buildLayout('stm32-2wd', { packs: {}, placements: {} });
    const mcu = layout.parts.find((part) => part.pack.id === 'bluepill')!;
    expect(mcu.footprint).toEqual({ width: 22.5, depth: 53 });
    expect(mcu.pack.dimensionSource).toBe('datasheet');
  });
});

describe('装配清单增删', () => {
  beforeEach(() => usePackOverrides.getState().resetAll());

  it('清单覆盖可直接加入模型库中的部件，并进入接线校验', () => {
    const layout = buildLayout('stm32-2wd', {
      packs: {},
      placements: {},
      placementLists: { 'stm32-2wd': [...stm32.placements, { packId: 'mpu6050', x: 0, z: 20 }] },
    });
    expect(layout.stats.parts).toBe(stm32.placements.length + 1);
    expect(layout.stats.critical).toBe(0);
    expect(layout.issues.some((issue) => issue.ruleId === 'MODULE-UNWIRED' && issue.title.includes('姿态传感器'))).toBe(true);
  });

  it('移除板卡后它不再参与布局，指向它的接线会报未安装', () => {
    const layout = buildLayout('stm32-2wd', {
      packs: {},
      placements: {},
      placementLists: { 'stm32-2wd': stm32.placements.filter((placement) => placement.packId !== 'ir5-tcrt5000') },
    });
    expect(layout.parts.some((part) => part.pack.id === 'ir5-tcrt5000')).toBe(false);
    expect(layout.stats.parts).toBe(stm32.placements.length - 1);
    expect(layout.issues.filter((issue) => issue.ruleId === 'PIN-PACK-MISSING')).toHaveLength(5);
  });

  it('findFreeSpot 选出的空位不会造成重叠或越界', () => {
    const layout = buildLayout('stm32-2wd');
    const pack = PACK_BY_ID.get('mpu6050')!;
    const spot = findFreeSpot(layout, pack);
    const next = buildLayout('stm32-2wd', {
      packs: {},
      placements: {},
      placementLists: { 'stm32-2wd': [...stm32.placements, { packId: 'mpu6050', x: spot.x, z: spot.z }] },
    });
    expect(next.stats.parts).toBe(stm32.placements.length + 1);
    expect(next.issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP' || issue.ruleId === 'ASSEMBLY-BOUNDS')).toBe(false);
  });

  it('加入部件时把位置覆盖烘焙进清单，避免序号变化后位置丢失', () => {
    const store = usePackOverrides.getState();
    store.setPlacement(placementKey('stm32-2wd', 0, 'bluepill'), { x: -30, z: 20 });
    store.addPlacement('stm32-2wd', { packId: 'mpu6050', x: 0, z: 20 });

    const state = usePackOverrides.getState();
    const list = state.placementLists['stm32-2wd'];
    expect(list).toHaveLength(stm32.placements.length + 1);
    expect(list[0]).toMatchObject({ packId: 'bluepill', x: -30, z: 20 });
    expect(state.placements[placementKey('stm32-2wd', 0, 'bluepill')]).toBeUndefined();

    const layout = buildLayout('stm32-2wd', state);
    expect(layout.parts.find((part) => part.pack.id === 'bluepill')?.center.x).toBe(-30);
    expect(layout.stats.parts).toBe(stm32.placements.length + 1);
  });

  it('移除部件时会清掉指向它的接线，其余部件保持原位', () => {
    const store = usePackOverrides.getState();
    store.removePlacement('stm32-2wd', 1);

    const state = usePackOverrides.getState();
    expect(state.placementLists['stm32-2wd']).toHaveLength(stm32.placements.length - 1);

    const layout = buildLayout('stm32-2wd', state);
    expect(layout.parts.some((part) => part.pack.id === 'ir5-tcrt5000')).toBe(false);
    expect(layout.preset.connections.some((connection) => connection.to.packId === 'ir5-tcrt5000')).toBe(false);
    expect(layout.issues.some((issue) => issue.ruleId === 'PIN-PACK-MISSING')).toBe(false);
    expect(layout.stats.critical).toBe(0);
    const driver = layout.parts.find((part) => part.pack.id === 'tb6612')!;
    expect(driver.center).toMatchObject({ x: 38, z: 30 });
  });

  it('同一型号还剩一件时不删接线，移除后恢复默认清单回到预设', () => {
    const store = usePackOverrides.getState();
    store.removePlacement('stm32-2wd', 6);
    let layout = buildLayout('stm32-2wd', usePackOverrides.getState());
    expect(layout.parts.filter((part) => part.pack.id === 'motor-ga25')).toHaveLength(1);
    expect(layout.preset.connections.some((connection) => connection.to.packId === 'motor-ga25')).toBe(true);

    usePackOverrides.getState().resetPlacements('stm32-2wd');
    layout = buildLayout('stm32-2wd', usePackOverrides.getState());
    expect(layout.stats.parts).toBe(stm32.placements.length);
    expect(layout.stats.critical).toBe(0);
    expect(usePackOverrides.getState().placementLists['stm32-2wd']).toBeUndefined();
  });
});

describe('接线语义检查', () => {
  const twoParts = (second: string, x = 40) => preset({
    placements: [
      { packId: 'bluepill', x: 0, z: 40 },
      { packId: second, x, z: 40 },
    ],
  });

  it('UART 两端都在发送时按阻断处理', () => {
    const layout = buildLayoutFromPreset({
      ...twoParts('hc05'),
      connections: [{ id: 'u', net: 'NET_BT', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'TXD' }, color: '#fff' }],
    });
    const issue = layout.issues.find((item) => item.ruleId === 'NET-UART-TX-TX');
    expect(issue?.severity).toBe('critical');
    expect(issue?.nextSteps[0]).toContain('RXD');
  });

  it('I2C 的 SDA / SCL 接反给出警告', () => {
    const layout = buildLayoutFromPreset({
      ...twoParts('oled-096'),
      connections: [{ id: 'i2c', net: 'NET_SCL', kind: 'digital', from: { packId: 'bluepill', pin: 'PB7' }, to: { packId: 'oled-096', pin: 'SCL' }, color: '#fff' }],
    });
    expect(layout.issues.some((item) => item.ruleId === 'NET-I2C-SWAP' && item.severity === 'warning')).toBe(true);
  });

  it('信号接到电源脚、电源接到信号脚都按阻断处理', () => {
    const signalToPower = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 40 },
        { packId: 'ir5-tcrt5000', x: 0, z: 0 },
      ],
      connections: [{ id: 's', net: 'NET_IR_1', kind: 'analog', from: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, to: { packId: 'bluepill', pin: '5V' }, color: '#fff' }],
    }));
    expect(signalToPower.issues.some((item) => item.ruleId === 'NET-SIGNAL-TO-POWER' && item.severity === 'critical')).toBe(true);

    const powerToSignal = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'battery-3s', x: 0, z: -45 },
        { packId: 'bluepill', x: 0, z: 40 },
      ],
      connections: [{ id: 'p', net: 'NET_5V', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'bluepill', pin: 'PA0' }, color: '#fff', voltage: 5 }],
    }));
    expect(powerToSignal.issues.some((item) => item.ruleId === 'NET-POWER-TO-SIGNAL' && item.severity === 'critical')).toBe(true);
  });

  it('模拟信号接到非 ADC 引脚给出警告', () => {
    const layout = buildLayoutFromPreset(preset({
      placements: [
        { packId: 'bluepill', x: 0, z: 40 },
        { packId: 'ir5-tcrt5000', x: 0, z: 0 },
      ],
      connections: [{ id: 'a', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, color: '#fff' }],
    }));
    expect(layout.issues.some((item) => item.ruleId === 'NET-ADC-PIN' && item.severity === 'warning')).toBe(true);
  });

  it('现有预设不会误报接线语义问题', () => {
    for (const presetItem of ASSEMBLY_PRESETS) {
      const layout = buildLayoutFromPreset(presetItem);
      expect(layout.issues.filter((item) => item.ruleId.startsWith('NET-'))).toEqual([]);
    }
  });
});

describe('三维拖拽位置换算', () => {
  it('按 1 mm 取整并叠加到原坐标', () => {
    expect(dragToPlacement({ x: -40, z: 26 }, { x: 12.4, z: -3.6 })).toEqual({ x: -28, z: 22 });
  });

  it('拖出允许范围时被限幅', () => {
    expect(dragToPlacement({ x: 0, z: 0 }, { x: 9999, z: -9999 })).toEqual({ x: 300, z: -300 });
  });

  it('拖拽结果可直接写入位置覆盖并驱动校验', () => {
    const start = buildLayout('stm32-2wd');
    const mcu = start.parts.find((part) => part.pack.id === 'bluepill')!;
    const next = dragToPlacement({ x: mcu.center.x, z: mcu.center.z }, { x: 40, z: -26 });
    const layout = buildLayout('stm32-2wd', {
      packs: {},
      placements: { [placementKey('stm32-2wd', mcu.index, 'bluepill')]: next },
    });
    expect(layout.parts.find((part) => part.pack.id === 'bluepill')?.center).toMatchObject(next);
    expect(layout.issues.some((issue) => issue.ruleId === 'ASSEMBLY-OVERLAP')).toBe(true);
  });
});
