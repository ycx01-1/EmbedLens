import {
  PACK_BY_ID,
  PRESET_BY_ID,
  type AssemblyConnection,
  type AssemblyPreset,
  type BoardPack,
  type PackPin,
  type Placement,
} from '../data/boardPacks';
import {
  EMPTY_OVERRIDES,
  applyPackOverride,
  applyPlacementOverride,
  clampOffset,
  placementKey,
  type PackOverrideState,
} from './packOverrides';

/** 三维场景约定：1 个场景单位 = 40 mm。 */
export const MILLIMETERS_PER_UNIT = 40;
/** 装配间隙下限（mm），小于该值给出警告。 */
export const MIN_CLEARANCE_MM = 2;
/** 每叠一层的高度（mm），用于把支架上的部件画到上一层。 */
export const STACK_HEIGHT_MM = 15;

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface AssemblyPart {
  key: string;
  /** 在装配清单中的序号，用于关联位置覆盖。 */
  index: number;
  pack: BoardPack;
  placement: Placement;
  moduleId: string | null;
  /** 该部件使用的轮子板卡；电机的默认轮子可被装配位置覆盖 */
  wheelPackId: string | null;
  /** 叠层，0 为贴底板；不同层之间不参与重叠判定 */
  stackLevel: number;
  rotation: 0 | 90 | 180 | 270;
  layer: 'top' | 'bottom';
  footprint: { width: number; depth: number };
  center: Point3;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface AssemblyIssue {
  id: string;
  ruleId: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  summary: string;
  evidence: string[];
  nextSteps: string[];
  moduleIds: string[];
}

export interface AssemblyWire {
  connection: AssemblyConnection;
  from: Point3;
  to: Point3;
}

export interface AssemblyLayout {
  preset: AssemblyPreset;
  plate: { width: number; depth: number; thickness: number };
  parts: AssemblyPart[];
  wires: AssemblyWire[];
  issues: AssemblyIssue[];
  stats: {
    parts: number;
    onPlate: number;
    wires: number;
    critical: number;
    warning: number;
    info: number;
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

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

function footprintOf(pack: BoardPack, rotation: number): { width: number; depth: number } {
  return rotation === 90 || rotation === 270
    ? { width: pack.size.depth, depth: pack.size.width }
    : { width: pack.size.width, depth: pack.size.depth };
}

function localPinPoint(pack: BoardPack, pin: PackPin): Point3 {
  const halfWidth = pack.size.width / 2;
  const halfDepth = pack.size.depth / 2;
  const y = pack.size.height / 2;
  switch (pin.side) {
    case 'left':
      return { x: -halfWidth, y, z: pin.offset };
    case 'right':
      return { x: halfWidth, y, z: pin.offset };
    case 'front':
      return { x: pin.offset, y, z: -halfDepth };
    case 'back':
      return { x: pin.offset, y, z: halfDepth };
    default:
      return { x: pin.offset, y, z: 0 };
  }
}

function pinPoint(part: AssemblyPart, pinId: string): Point3 | null {
  const pin = part.pack.pins.find((item) => item.id === pinId);
  if (!pin) return null;
  const local = localPinPoint(part.pack, pin);
  const rotated = rotateXZ(local.x, local.z, part.rotation);
  return {
    x: part.placement.x + rotated.x,
    y: part.center.y + local.y,
    z: part.placement.z + rotated.z,
  };
}

/** 引脚在装配坐标系里的位置（mm），引脚视图与三维高亮共用同一套换算。 */
export function pinPosition(layout: AssemblyLayout, packId: string, pinId: string): Point3 | null {
  const part = layout.parts.find((item) => item.pack.id === packId);
  return part ? pinPoint(part, pinId) : null;
}

function buildParts(preset: AssemblyPreset, overrides: PackOverrideState): { parts: AssemblyPart[]; issues: AssemblyIssue[] } {
  const issues: AssemblyIssue[] = [];
  const parts: AssemblyPart[] = [];
  const placements = overrides.placementLists?.[preset.id] ?? preset.placements;
  placements.forEach((sourcePlacement, index) => {
    const basePack = PACK_BY_ID.get(sourcePlacement.packId);
    if (!basePack) {
      issues.push({
        id: `ASSEMBLY-PACK-MISSING-${index}`,
        ruleId: 'ASSEMBLY-PACK-MISSING',
        severity: 'critical',
        title: `模型库缺少 ${sourcePlacement.packId}`,
        summary: '装配清单引用了模型库里不存在的板卡，三维视图无法生成该部件。',
        evidence: [`placement #${index} → ${sourcePlacement.packId}`],
        nextSteps: ['在 src/data/boardPacks.ts 补齐该板卡的尺寸与引脚', '或从装配清单中移除该条目'],
        moduleIds: sourcePlacement.moduleId ? [sourcePlacement.moduleId] : [],
      });
      return;
    }
    const pack = applyPackOverride(basePack, overrides.packs[sourcePlacement.packId]);
    const placement = applyPlacementOverride(
      sourcePlacement,
      overrides.placements[placementKey(preset.id, index, sourcePlacement.packId)],
    );
    const rotation = placement.rotation ?? 0;
    const layer = placement.layer ?? 'top';
    const stackLevel = Math.max(0, Math.round(placement.stackLevel ?? 0));
    const footprint = footprintOf(pack, rotation);
    const size = { width: footprint.width, depth: footprint.depth, height: pack.size.height };
    const stackOffset = stackLevel * STACK_HEIGHT_MM;
    const center: Point3 = {
      x: placement.x,
      y: layer === 'top' ? preset.plate.thickness + stackOffset + size.height / 2 : -stackOffset - size.height / 2,
      z: placement.z,
    };
    parts.push({
      key: `${placement.packId}-${index}`,
      index,
      pack,
      placement,
      moduleId: placement.moduleId ?? pack.moduleId ?? null,
      wheelPackId: placement.wheelPackId ?? pack.wheelPackId ?? null,
      stackLevel,
      rotation,
      layer,
      footprint,
      center,
      bounds: {
        minX: placement.x - footprint.width / 2,
        maxX: placement.x + footprint.width / 2,
        minZ: placement.z - footprint.depth / 2,
        maxZ: placement.z + footprint.depth / 2,
      },
    });
  });
  return { parts, issues };
}

function checkBounds(part: AssemblyPart, preset: AssemblyPreset): AssemblyIssue | null {
  if (part.placement.allowOffPlate) return null;
  const halfWidth = preset.plate.width / 2;
  const halfDepth = preset.plate.depth / 2;
  const outside: string[] = [];
  if (part.bounds.minX < -halfWidth) outside.push(`左边超出 ${round(-halfWidth - part.bounds.minX)} mm`);
  if (part.bounds.maxX > halfWidth) outside.push(`右边超出 ${round(part.bounds.maxX - halfWidth)} mm`);
  if (part.bounds.minZ < -halfDepth) outside.push(`后边超出 ${round(-halfDepth - part.bounds.minZ)} mm`);
  if (part.bounds.maxZ > halfDepth) outside.push(`前边超出 ${round(part.bounds.maxZ - halfDepth)} mm`);
  if (outside.length === 0) return null;
  return {
    id: `ASSEMBLY-BOUNDS-${part.key}`,
    ruleId: 'ASSEMBLY-BOUNDS',
    severity: 'critical',
    title: `${part.pack.name} 超出底板范围`,
    summary: '部件几何尺寸按毫米换算后落在底板之外，实物装配时会压到车轮或无法固定。',
    evidence: [
      `部件尺寸 ${part.footprint.width} × ${part.footprint.depth} mm，旋转 ${part.rotation}°`,
      `底板可用区域 ${preset.plate.width} × ${preset.plate.depth} mm`,
      ...outside,
    ],
    nextSteps: [
      '向内移动该部件或旋转 90° 改变占位方向',
      '确认底板尺寸是否与手上的底板一致（模型库标记 typical 的尺寸建议卡尺复核）',
    ],
    moduleIds: part.moduleId ? [part.moduleId] : [],
  };
}

function checkOverlap(a: AssemblyPart, b: AssemblyPart): AssemblyIssue[] {
  if (a.layer !== b.layer) return [];
  if (a.stackLevel !== b.stackLevel) return [];
  const overlapX = Math.min(a.bounds.maxX, b.bounds.maxX) - Math.max(a.bounds.minX, b.bounds.minX);
  const overlapZ = Math.min(a.bounds.maxZ, b.bounds.maxZ) - Math.max(a.bounds.minZ, b.bounds.minZ);
  if (overlapX > 0 && overlapZ > 0) {
    return [{
      id: `ASSEMBLY-OVERLAP-${a.key}-${b.key}`,
      ruleId: 'ASSEMBLY-OVERLAP',
      severity: 'critical',
      title: `${a.pack.name} 与 ${b.pack.name} 占位重叠`,
      summary: `两块板在${a.layer === 'top' ? '底板上面' : '底板下面'}占用同一空间，实物无法同时安装。`,
      evidence: [
        `重叠区域 ${round(overlapX)} × ${round(overlapZ)} mm`,
        `${a.pack.name} 中心 (${a.center.x}, ${a.center.z}) mm，尺寸 ${a.footprint.width} × ${a.footprint.depth} mm`,
        `${b.pack.name} 中心 (${b.center.x}, ${b.center.z}) mm，尺寸 ${b.footprint.width} × ${b.footprint.depth} mm`,
      ],
      nextSteps: ['把其中一个部件沿 x 或 z 方向平移，直到间隙不小于 2 mm', '或换用更小的板卡 / 更大底板'],
      moduleIds: [a.moduleId, b.moduleId].filter((id): id is string => id !== null),
    }];
  }
  const gapX = Math.max(a.bounds.minX - b.bounds.maxX, b.bounds.minX - a.bounds.maxX);
  const gapZ = Math.max(a.bounds.minZ - b.bounds.maxZ, b.bounds.minZ - a.bounds.maxZ);
  const gap = Math.max(gapX, gapZ);
  if (gap >= 0 && gap < MIN_CLEARANCE_MM) {
    return [{
      id: `ASSEMBLY-CLEARANCE-${a.key}-${b.key}`,
      ruleId: 'ASSEMBLY-CLEARANCE',
      severity: 'warning',
      title: `${a.pack.name} 与 ${b.pack.name} 间隙不足`,
      summary: `当前最小间隙 ${round(gap)} mm，低于 ${MIN_CLEARANCE_MM} mm，排针、杜邦线或焊点容易互相顶住。`,
      evidence: [
        `间隙 ${round(gap)} mm（下限 ${MIN_CLEARANCE_MM} mm）`,
        `${a.pack.name} x ${a.bounds.minX}–${a.bounds.maxX} mm，z ${a.bounds.minZ}–${a.bounds.maxZ} mm`,
        `${b.pack.name} x ${b.bounds.minX}–${b.bounds.maxX} mm，z ${b.bounds.minZ}–${b.bounds.maxZ} mm`,
      ],
      nextSteps: ['把两个部件各退开 2–3 mm', '或改用 90° 排针降低高度'],
      moduleIds: [a.moduleId, b.moduleId].filter((id): id is string => id !== null),
    }];
  }
  return [];
}

interface WireResolution {
  wires: AssemblyWire[];
  issues: AssemblyIssue[];
  duplicatePins: Map<string, string[]>;
  connectedPacks: Set<string>;
  hasGround: boolean;
  powerEdges: Array<[string, string]>;
}

function resolveWires(preset: AssemblyPreset, parts: AssemblyPart[]): WireResolution {
  const wires: AssemblyWire[] = [];
  const issues: AssemblyIssue[] = [];
  const duplicatePins = new Map<string, string[]>();
  const connectedPacks = new Set<string>();
  const powerEdges: Array<[string, string]> = [];
  const controllerPacks = new Set(parts.filter((part) => part.pack.category === 'controller').map((part) => part.pack.id));
  const partByPack = new Map<string, AssemblyPart>();
  for (const part of parts) {
    if (!partByPack.has(part.pack.id)) partByPack.set(part.pack.id, part);
  }
  let hasGround = false;

  for (const connection of preset.connections) {
    const fromPart = partByPack.get(connection.from.packId);
    const toPart = partByPack.get(connection.to.packId);
    if (!fromPart || !toPart) {
      const missingParts = [fromPart ? null : connection.from.packId, toPart ? null : connection.to.packId].filter(
        (id): id is string => id !== null,
      );
      issues.push({
        id: `PIN-PACK-MISSING-${connection.id}`,
        ruleId: 'PIN-PACK-MISSING',
        severity: 'critical',
        title: `接线 ${connection.net} 指向未安装的板卡`,
        summary: '装配清单里有接线，但对应板卡没有放进这份装配。',
        evidence: [`${connection.id}：${connection.from.packId}.${connection.from.pin} → ${connection.to.packId}.${connection.to.pin}`, `缺少：${missingParts.join('、')}`],
        nextSteps: ['把缺失板卡加入 placements', '或删除这条接线'],
        moduleIds: [],
      });
      continue;
    }
    const fromPin = fromPart.pack.pins.find((pin) => pin.id === connection.from.pin);
    const toPin = toPart.pack.pins.find((pin) => pin.id === connection.to.pin);
    if (!fromPin || !toPin) {
      const details: string[] = [];
      if (!fromPin) details.push(`${fromPart.pack.name} 没有引脚 ${connection.from.pin}`);
      if (!toPin) details.push(`${toPart.pack.name} 没有引脚 ${connection.to.pin}`);
      issues.push({
        id: `PIN-UNKNOWN-${connection.id}`,
        ruleId: 'PIN-UNKNOWN',
        severity: 'critical',
        title: `接线 ${connection.net} 使用了不存在的引脚`,
        summary: '模型库中没有这个引脚，说明接线表与板卡定义不一致，实物上通常表现为插错排针或焊错位置。',
        evidence: details,
        nextSteps: ['对照板卡丝印修正引脚编号', '如板卡确实有该引脚，补进模型库的 pins 列表'],
        moduleIds: [fromPart.moduleId, toPart.moduleId].filter((id): id is string => id !== null),
      });
      continue;
    }
    const from = pinPoint(fromPart, connection.from.pin);
    const to = pinPoint(toPart, connection.to.pin);
    if (from && to) wires.push({ connection, from, to });
    connectedPacks.add(connection.from.packId);
    connectedPacks.add(connection.to.packId);
    if (connection.kind === 'ground') hasGround = true;
    if (connection.kind === 'power' || connection.kind === 'ground') {
      powerEdges.push([connection.from.packId, connection.to.packId]);
    }
    if (controllerPacks.has(connection.from.packId)) {
      const used = duplicatePins.get(connection.from.pin) ?? [];
      used.push(connection.net);
      duplicatePins.set(connection.from.pin, used);
    }
  }

  return { wires, issues, duplicatePins, connectedPacks, hasGround, powerEdges };
}

function checkPinReuse(parts: AssemblyPart[], duplicatePins: Map<string, string[]>): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  for (const [pin, nets] of duplicatePins) {
    if (nets.length < 2) continue;
    const owner = parts.find((part) => part.pack.category === 'controller');
    issues.push({
      id: `PIN-DUPLICATE-${pin}`,
      ruleId: 'PIN-DUPLICATE',
      severity: 'critical',
      title: `主控引脚 ${pin} 被 ${nets.length} 条网络占用`,
      summary: '一个引脚同一时间只能承担一个功能，重复分配会导致两路信号互相干扰或其中一路完全失效。',
      evidence: [`引脚 ${pin} ← ${nets.join('、')}`],
      nextSteps: ['把其中一路改到其他可用引脚并同步修改固件初始化', '如需复用，确认复用功能不冲突（例如 ADC 与 TIM 可共享引脚但不建议同时启用）'],
      moduleIds: owner ? [owner.moduleId ?? 'mcu'] : [],
    });
  }
  return issues;
}

function checkLevels(preset: AssemblyPreset, parts: AssemblyPart[]): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  const partByPack = new Map<string, AssemblyPart>();
  for (const part of parts) if (!partByPack.has(part.pack.id)) partByPack.set(part.pack.id, part);
  for (const connection of preset.connections) {
    if (connection.kind === 'power' || connection.kind === 'ground') continue;
    const source = partByPack.get(connection.from.packId);
    const target = partByPack.get(connection.to.packId);
    if (!source || !target) continue;
    const analog = connection.kind === 'analog';
    const targetPin = target.pack.pins.find((pin) => pin.id === connection.to.pin);
    const limit = analog
      ? target.pack.analogInputMax
      : targetPin?.analog
        ? Math.min(target.pack.digitalInputMax, target.pack.analogInputMax)
        : target.pack.digitalInputMax;
    if (limit <= 0) continue;
    // 线上串了分压/电平转换时按衰减后的电压判断，避免“已经分压却仍报超压”的误报。
    const attenuation = connection.attenuation !== undefined && connection.attenuation > 0 && connection.attenuation <= 1
      ? connection.attenuation
      : 1;
    const effective = source.pack.logicVoltage * attenuation;
    if (effective > limit + 0.01) {
      issues.push({
        id: `LEVEL-MISMATCH-${connection.id}`,
        ruleId: 'LEVEL-MISMATCH',
        severity: 'warning',
        title: attenuation < 1
          ? `${source.pack.name} 经分压后仍有 ${round(effective)} V 直连 ${target.pack.name}`
          : `${source.pack.name} 的 ${round(source.pack.logicVoltage)} V 电平直连 ${target.pack.name}`,
        summary: `接收端${analog ? '模拟输入' : '输入'}耐压 ${round(limit)} V，长期超压会损坏主控引脚。`,
        evidence: [
          `信号 ${connection.net}：${source.pack.name}.${connection.from.pin} → ${target.pack.name}.${connection.to.pin}`,
          `发送端逻辑电平 ${round(source.pack.logicVoltage)} V${attenuation < 1 ? ` × 衰减 ${round(attenuation)}` : ''} / 接收端耐压 ${round(limit)} V`,
          ...(targetPin?.analog && !analog ? [`${connection.to.pin} 属于模拟引脚，不具备 5 V 耐受`] : []),
        ],
        nextSteps: ['改用 3.3 V 给传感器供电（若模块支持）', '或加电阻分压 / 电平转换芯片后再接入'],
        moduleIds: [source.moduleId, target.moduleId].filter((id): id is string => id !== null),
      });
    }
  }
  return issues;
}

function checkPower(preset: AssemblyPreset, parts: AssemblyPart[], hasGround: boolean, powerEdges: Array<[string, string]>): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  const partByPack = new Map<string, AssemblyPart>();
  for (const part of parts) if (!partByPack.has(part.pack.id)) partByPack.set(part.pack.id, part);
  for (const connection of preset.connections) {
    if (connection.kind !== 'power') continue;
    const source = partByPack.get(connection.from.packId);
    const target = partByPack.get(connection.to.packId);
    if (!source?.pack.supply || !target?.pack.supply) continue;
    const nominal = connection.voltage ?? source.pack.supply.nominal;
    const range = target.pack.supply;
    if (nominal > range.max + 0.01) {
      issues.push({
        id: `POWER-OVERVOLTAGE-${connection.id}`,
        ruleId: 'POWER-OVERVOLTAGE',
        severity: 'critical',
        title: `${target.pack.name} 供电超过耐压上限`,
        summary: `${source.pack.name} 标称 ${round(nominal)} V，而 ${target.pack.name} 上限只有 ${round(range.max)} V，直接接通可能立刻损坏。`,
        evidence: [`${connection.from.packId}.${connection.from.pin} → ${connection.to.packId}.${connection.to.pin}`, `供电 ${round(nominal)} V / 允许 ${round(range.min)}–${round(range.max)} V`],
        nextSteps: ['中间串入匹配的降压模块', '或更换耐压更高的驱动/主控板'],
        moduleIds: [target.moduleId].filter((id): id is string => id !== null),
      });
      continue;
    }
    if (nominal < range.min - 0.01) {
      issues.push({
        id: `POWER-UNDERVOLTAGE-${connection.id}`,
        ruleId: 'POWER-UNDERVOLTAGE',
        severity: 'warning',
        title: `${target.pack.name} 供电低于工作下限`,
        summary: `${source.pack.name} 标称 ${round(nominal)} V，低于 ${target.pack.name} 的最低 ${round(range.min)} V。`,
        evidence: [`供电 ${round(nominal)} V / 允许 ${round(range.min)}–${round(range.max)} V`],
        nextSteps: ['换更高电压的电池组或串数', '确认目标板是否有升压需求'],
        moduleIds: [target.moduleId].filter((id): id is string => id !== null),
      });
      continue;
    }
    if (nominal > range.nominal * 1.2 + 0.01) {
      const duty = Math.round((range.nominal / nominal) * 100);
      issues.push({
        id: `POWER-DERATING-${connection.id}`,
        ruleId: 'POWER-DERATING',
        severity: 'info',
        title: `${target.pack.name} 需要限制占空比`,
        summary: `母线 ${round(nominal)} V 高于该部件额定 ${round(range.nominal)} V，固件应把最大占空比限制在 ${duty}% 左右。`,
        evidence: [`母线 ${round(nominal)} V / 额定 ${round(range.nominal)} V`, `建议占空比上限 ${duty}%`],
        nextSteps: ['在参数里设置 PWM 上限', '或更换额定电压匹配的电机'],
        moduleIds: [target.moduleId].filter((id): id is string => id !== null),
      });
    }
  }

  const hasSignalWire = preset.connections.some((connection) => connection.kind !== 'ground');
  if (hasSignalWire && !hasGround) {
    issues.push({
      id: 'POWER-NO-GROUND',
      ruleId: 'POWER-NO-GROUND',
      severity: 'warning',
      title: '有接线但缺少共地',
      summary: '接线表里没有任何地线连接。主控与驱动/传感器没有共同参考地时，信号电平会漂移，典型现象是串口乱码、ADC 读数乱跳。',
      evidence: ['接线表中有信号或电源连接，但 ground 类型连接为 0'],
      nextSteps: ['把电池负极、驱动 GND、主控 GND 接到同一点', '信号线尽量与地线成对走线'],
      moduleIds: ['mcu'],
    });
  }

  // 供电路径可达性：从电池出发沿 power/ground 边遍历，主控必须可达。
  const adjacency = new Map<string, Set<string>>();
  for (const [from, to] of powerEdges) {
    if (!adjacency.has(from)) adjacency.set(from, new Set());
    if (!adjacency.has(to)) adjacency.set(to, new Set());
    adjacency.get(from)!.add(to);
    adjacency.get(to)!.add(from);
  }
  const batteries = parts.filter((part) => part.pack.supply !== undefined && part.pack.category === 'power');
  const controllers = parts.filter((part) => part.pack.category === 'controller');
  for (const controller of controllers) {
    const reachable = new Set<string>();
    const queue = batteries.map((part) => part.pack.id);
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (reachable.has(current)) continue;
      reachable.add(current);
      for (const next of adjacency.get(current) ?? []) queue.push(next);
    }
    if (batteries.length > 0 && !reachable.has(controller.pack.id)) {
      issues.push({
        id: `POWER-UNREACHABLE-${controller.key}`,
        ruleId: 'POWER-UNREACHABLE',
        severity: 'warning',
        title: `${controller.pack.name} 没有供电路径`,
        summary: '电池到主控之间没有电连接，通电后主控不会启动。',
        evidence: [`电池：${batteries.map((part) => part.pack.name).join('、')}`, `主控：${controller.pack.name}（${controller.pack.id}）`],
        nextSteps: ['补一条电池 → 降压模块 → 主控的 power 连接', '确认降压模块的输出端连着主控的 5V / VIN 引脚'],
        moduleIds: [controller.moduleId ?? 'mcu'],
      });
    }
  }
  return issues;
}

function checkUnwired(parts: AssemblyPart[], connectedPacks: Set<string>): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  for (const part of parts) {
    if (part.pack.category === 'chassis' || part.pack.pins.length === 0) continue;
    if (connectedPacks.has(part.pack.id)) continue;
    issues.push({
      id: `MODULE-UNWIRED-${part.key}`,
      ruleId: 'MODULE-UNWIRED',
      severity: 'info',
      title: `${part.pack.name} 尚未接线`,
      summary: '该部件已放入装配清单，但接线表里没有任何网络连接到它。',
      evidence: [`${part.pack.name}（${part.pack.model}）没有出现在 connections 中`],
      nextSteps: ['补齐电源与信号连接', '若只是占位，忽略本条即可'],
      moduleIds: part.moduleId ? [part.moduleId] : [],
    });
  }
  return issues;
}

const POWER_PIN_ID = /^(VB|5V|3V3|VCC|VIN|VM|GND|G|B\+|B-|IN\+|IN-|OUT\+|OUT-)$/i;

/** 电源 / 地引脚：按常见丝印 id 与角色描述双重判断。 */
function isPowerPin(pin: PackPin): boolean {
  return POWER_PIN_ID.test(pin.id) || /电源|接地|地线|供电|正极|负极/.test(pin.role);
}

/** UART 收发方向：TX 为输出、RX 为输入；不是串口脚返回 null。 */
function uartDirection(pin: PackPin): 'tx' | 'rx' | null {
  const text = `${pin.id} ${pin.role}`.toUpperCase();
  if (/RX/.test(text)) return 'rx';
  if (/TX/.test(text)) return 'tx';
  return null;
}

/** I2C 两根线，用于发现 SDA / SCL 接反。 */
function i2cLine(pin: PackPin): 'sda' | 'scl' | null {
  const text = `${pin.id} ${pin.role}`.toUpperCase();
  if (/SDA/.test(text)) return 'sda';
  if (/SCL/.test(text)) return 'scl';
  return null;
}

/**
 * 接线语义检查：几何与供电都对，但“接错脚”时给出提示。
 * 覆盖信号接电源、电源接信号、UART TX↔TX / RX↔RX、I2C SDA↔SCL、模拟量接非 ADC 脚。
 */
function checkNetSemantics(parts: AssemblyPart[], connections: AssemblyConnection[]): AssemblyIssue[] {
  const issues: AssemblyIssue[] = [];
  const partByPack = new Map<string, AssemblyPart>();
  for (const part of parts) if (!partByPack.has(part.pack.id)) partByPack.set(part.pack.id, part);

  for (const connection of connections) {
    const fromPart = partByPack.get(connection.from.packId);
    const toPart = partByPack.get(connection.to.packId);
    if (!fromPart || !toPart) continue;
    const fromPin = fromPart.pack.pins.find((pin) => pin.id === connection.from.pin);
    const toPin = toPart.pack.pins.find((pin) => pin.id === connection.to.pin);
    if (!fromPin || !toPin) continue;

    const label = `${connection.from.packId}.${connection.from.pin} → ${connection.to.packId}.${connection.to.pin}`;
    const moduleIds = [fromPart.moduleId, toPart.moduleId].filter((id): id is string => id !== null);

    if (connection.kind !== 'power' && connection.kind !== 'ground') {
      const powerPin = isPowerPin(fromPin) ? fromPin : isPowerPin(toPin) ? toPin : null;
      if (powerPin) {
        issues.push({
          id: `NET-SIGNAL-TO-POWER-${connection.id}`,
          ruleId: 'NET-SIGNAL-TO-POWER',
          severity: 'critical',
          title: `信号 ${connection.net} 接到了电源/地脚`,
          summary: `${powerPin.id}（${powerPin.role}）是电源或地脚，信号接上去会被钳在电源轨上，甚至把电流倒灌进信号源。`,
          evidence: [label, `${powerPin.id}：${powerPin.role}`, `连接类型 ${connection.kind}`],
          nextSteps: ['把信号改接到 OUT / GPIO / ADC 引脚', '电源脚只保留供电网络'],
          moduleIds,
        });
        continue;
      }
    }

    if (connection.kind === 'power') {
      const signalPin = !isPowerPin(fromPin) ? fromPin : !isPowerPin(toPin) ? toPin : null;
      if (signalPin) {
        issues.push({
          id: `NET-POWER-TO-SIGNAL-${connection.id}`,
          ruleId: 'NET-POWER-TO-SIGNAL',
          severity: 'critical',
          title: `电源 ${connection.net} 接到了信号脚`,
          summary: `${signalPin.id}（${signalPin.role}）是信号脚，直接接电源会立刻损坏主控或模块。`,
          evidence: [label, `${signalPin.id}：${signalPin.role}`],
          nextSteps: ['改接到模块的 VCC / VIN / 5V 等供电脚', '确认电源电压与目标板耐压一致'],
          moduleIds,
        });
        continue;
      }
    }

    if (connection.kind === 'uart') {
      const fromDirection = uartDirection(fromPin);
      const toDirection = uartDirection(toPin);
      if (fromDirection && fromDirection === toDirection) {
        const bothTx = fromDirection === 'tx';
        issues.push({
          id: `NET-UART-${bothTx ? 'TX-TX' : 'RX-RX'}-${connection.id}`,
          ruleId: bothTx ? 'NET-UART-TX-TX' : 'NET-UART-RX-RX',
          severity: bothTx ? 'critical' : 'warning',
          title: bothTx ? `UART ${connection.net} 两端都在发送` : `UART ${connection.net} 两端都在接收`,
          summary: bothTx
            ? '两个输出端对接会互相驱动，轻则乱码，重则烧坏其中一端的驱动级。'
            : '两个输入端对接谁也收不到数据，表现为“接了线但完全没反应”。',
          evidence: [label, `发送端 / 接收端识别：${fromPin.id}（${fromPin.role}）与 ${toPin.id}（${toPin.role}）`],
          nextSteps: ['把主控 TX 接到模块 RXD，主控 RX 接到模块 TXD', '交叉后重新上电确认串口有数据'],
          moduleIds,
        });
      }
    }

    const fromLine = i2cLine(fromPin);
    const toLine = i2cLine(toPin);
    if (fromLine && toLine && fromLine !== toLine) {
      issues.push({
        id: `NET-I2C-SWAP-${connection.id}`,
        ruleId: 'NET-I2C-SWAP',
        severity: 'warning',
        title: `I2C ${connection.net} 的 SDA / SCL 接反了`,
        summary: 'I2C 两根线接反时总线拉不起来，扫描地址会得到 0 个设备。',
        evidence: [label, `${fromPin.id}（${fromPin.role}）↔ ${toPin.id}（${toPin.role}）`],
        nextSteps: ['把 SDA 与 SCL 对调', '上拉电阻确认接在 3.3 V'],
        moduleIds,
      });
    }

    if (connection.kind === 'analog') {
      const controllerEnd = fromPart.pack.category === 'controller'
        ? fromPin
        : toPart.pack.category === 'controller'
          ? toPin
          : null;
      if (controllerEnd && controllerEnd.analog !== true) {
        issues.push({
          id: `NET-ADC-PIN-${connection.id}`,
          ruleId: 'NET-ADC-PIN',
          severity: 'warning',
          title: `模拟信号 ${connection.net} 接到了非 ADC 引脚`,
          summary: `${controllerEnd.id} 不是模拟输入通道，ADC 采样读不到这根线的电压变化，读数会一直是 0 或满量程。`,
          evidence: [label, `${controllerEnd.id}：${controllerEnd.role}`],
          nextSteps: ['改到带 ADC 的引脚（STM32 的 PA0–PA7 / PB0–PB1，ESP32 的 GPIO32–39）', '同步修改固件的 ADC 通道配置'],
          moduleIds,
        });
      }
    }
  }

  return issues;
}

export function buildLayoutFromPreset(sourcePreset: AssemblyPreset, overrides: PackOverrideState = EMPTY_OVERRIDES): AssemblyLayout {
  // 自定义接线表优先于预设自带的接线，后续校验、三维走线和引脚计划都基于它。
  const customConnections = overrides.connections?.[sourcePreset.id];
  const preset = customConnections ? { ...sourcePreset, connections: customConnections } : sourcePreset;
  const built = buildParts(preset, overrides);
  const issues = [...built.issues];
  const parts = built.parts;

  for (const part of parts) {
    const issue = checkBounds(part, preset);
    if (issue) issues.push(issue);
  }
  for (let a = 0; a < parts.length; a += 1) {
    for (let b = a + 1; b < parts.length; b += 1) {
      issues.push(...checkOverlap(parts[a], parts[b]));
    }
  }

  const resolution = resolveWires(preset, parts);
  issues.push(...resolution.issues);
  issues.push(...checkPinReuse(parts, resolution.duplicatePins));
  issues.push(...checkLevels(preset, parts));
  issues.push(...checkPower(preset, parts, resolution.hasGround, resolution.powerEdges));
  issues.push(...checkUnwired(parts, resolution.connectedPacks));
  issues.push(...checkNetSemantics(parts, preset.connections));

  const order = { critical: 0, warning: 1, info: 2 } as const;
  issues.sort((left, right) => order[left.severity] - order[right.severity]);

  return {
    preset,
    plate: { width: preset.plate.width, depth: preset.plate.depth, thickness: preset.plate.thickness },
    parts,
    wires: resolution.wires,
    issues,
    stats: {
      parts: parts.length,
      onPlate: parts.filter((part) => !part.placement.allowOffPlate).length,
      wires: resolution.wires.length,
      critical: issues.filter((issue) => issue.severity === 'critical').length,
      warning: issues.filter((issue) => issue.severity === 'warning').length,
      info: issues.filter((issue) => issue.severity === 'info').length,
    },
  };
}

export function buildLayout(presetId: string, overrides: PackOverrideState = EMPTY_OVERRIDES): AssemblyLayout {
  const preset = PRESET_BY_ID.get(presetId);
  if (!preset) throw new Error(`未知装配预设：${presetId}`);
  return buildLayoutFromPreset(preset, overrides);
}

const FREE_SPOT_STEP_MM = 10;

/**
 * 把三维拖拽的位移换算成新的装配坐标：按 1 mm 取整，并限制在覆盖允许的范围内。
 * 三维射线只负责给出位移，坐标规则全在这里，保证拖拽与输入框写入同一套数值。
 */
export function dragToPlacement(
  start: { x: number; z: number },
  delta: { x: number; z: number },
): { x: number; z: number } {
  return {
    x: clampOffset(Math.round(start.x + delta.x), start.x),
    z: clampOffset(Math.round(start.z + delta.z), start.z),
  };
}

/**
 * 为新加入装配的部件找一块空位：在底板内按 10 mm 网格扫描，
 * 选离底板中心最近、且与已有部件保持最小间隙的位置；都没有时退回底板中心（校验会提示重叠）。
 */
export function findFreeSpot(layout: AssemblyLayout, pack: BoardPack): { x: number; z: number } {
  const xLimit = Math.max(0, layout.plate.width / 2 - pack.size.width / 2);
  const zLimit = Math.max(0, layout.plate.depth / 2 - pack.size.depth / 2);
  const occupied = layout.parts.filter((part) => part.layer !== 'bottom');
  let best: { x: number; z: number } | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let x = -xLimit; x <= xLimit + 1e-6; x += FREE_SPOT_STEP_MM) {
    for (let z = -zLimit; z <= zLimit + 1e-6; z += FREE_SPOT_STEP_MM) {
      const bounds = {
        minX: x - pack.size.width / 2,
        maxX: x + pack.size.width / 2,
        minZ: z - pack.size.depth / 2,
        maxZ: z + pack.size.depth / 2,
      };
      const clash = occupied.some((part) => {
        const gapX = Math.max(bounds.minX - part.bounds.maxX, part.bounds.minX - bounds.maxX);
        const gapZ = Math.max(bounds.minZ - part.bounds.maxZ, part.bounds.minZ - bounds.maxZ);
        return Math.max(gapX, gapZ) < MIN_CLEARANCE_MM;
      });
      if (clash) continue;
      const score = Math.abs(x) + Math.abs(z);
      if (score < bestScore) {
        best = { x: round(x), z: round(z) };
        bestScore = score;
      }
    }
  }
  return best ?? { x: 0, z: 0 };
}
