import { PACK_BY_ID, type AssemblyConnection, type ConnectionKind } from '../data/boardPacks';

/**
 * 极简 S 表达式解析：只保留字符串与列表，足够读 KiCad .net 里的 components / nets。
 * 遇到括号不配对时返回空数组，由调用方给出可读错误。
 */
type Sexp = string | Sexp[];

function parseSexp(text: string): Sexp {
  const tokens = text.match(/\(|\)|"(?:[^"\\]|\\.)*"|[^\s()]+/g) ?? [];
  let index = 0;
  const walk = (): Sexp => {
    const token = tokens[index];
    index += 1;
    if (token === '(') {
      const list: Sexp[] = [];
      while (index < tokens.length && tokens[index] !== ')') list.push(walk());
      if (tokens[index] === ')') index += 1;
      return list;
    }
    if (token.startsWith('"')) return token.slice(1, -1).replace(/\\"/g, '"');
    return token;
  };
  if (tokens[0] !== '(') return [];
  return walk();
}

function head(node: Sexp): string {
  return Array.isArray(node) && typeof node[0] === 'string' ? node[0] : '';
}

function findList(node: Sexp, name: string): Sexp | null {
  if (!Array.isArray(node)) return null;
  if (head(node) === name) return node;
  for (const child of node) {
    const found = findList(child, name);
    if (found) return found;
  }
  return null;
}

function childrenOf(node: Sexp, name: string): Sexp[] {
  return Array.isArray(node) ? node.filter((child) => head(child) === name) : [];
}

/** 组件值 / 封装关键字 → 模型库板卡 id。顺序有意义，越具体的放前面。 */
const PACK_HINTS: Array<[RegExp, string]> = [
  [/STM32F103|BLUE ?PILL/i, 'bluepill'],
  [/NUCLEO/i, 'nucleo-f103rb'],
  [/ESP32/i, 'esp32-devkit'],
  [/TB6612/i, 'tb6612'],
  [/L298/i, 'l298n'],
  [/HC-?05/i, 'hc05'],
  [/TCRT5000|TRACKING/i, 'ir5-tcrt5000'],
  [/MPU ?6050|GY-?521/i, 'mpu6050'],
  [/HC-?SR04/i, 'hc-sr04'],
  [/SSD1306|OLED/i, 'oled-096'],
  [/LM2596|BUCK/i, 'buck-lm2596'],
  [/18650|3S|BATTERY/i, 'battery-3s'],
  [/SG90|SERVO/i, 'sg90'],
  [/TT ?MOTOR/i, 'motor-tt'],
  [/GA25/i, 'motor-ga25'],
];

function guessPack(text: string): string | null {
  for (const [pattern, packId] of PACK_HINTS) {
    if (pattern.test(text)) return packId;
  }
  return null;
}

function inferKind(name: string): { kind: ConnectionKind; voltage?: number } {
  const upper = name.toUpperCase();
  if (/GND|VSS|GROUND/.test(upper)) return { kind: 'ground' };
  if (/3V3|3\.3V|VDD/.test(upper)) return { kind: 'power', voltage: 3.3 };
  if (/5V|VCC|VBUS/.test(upper)) return { kind: 'power', voltage: 5 };
  if (/VIN|VM\b|VBAT/.test(upper)) return { kind: 'power' };
  if (/PWM/.test(upper)) return { kind: 'pwm' };
  if (/TXD|RXD|UART|(^|[^A-Z])TX|(^|[^A-Z])RX/.test(upper)) return { kind: 'uart' };
  if (/ADC|ANALOG|SENSE/.test(upper)) return { kind: 'analog' };
  return { kind: 'digital' };
}

export interface KiCadImportResult {
  connections: AssemblyConnection[];
  /** 位号 → 模型库板卡 id，便于核对映射是否符合实物。 */
  packByRef: Record<string, string>;
  issues: string[];
}

/**
 * 把 KiCad 导出的 .net（S 表达式）转成 EmbedLens 的接线表。
 * 只自动导入“两端 + 两个引脚都能在模型库里找到”的网络；多节点网络（GND、5V 等）列出来由用户手动分组，
 * 避免自动拆线时把电源网络拆成一堆重复连接。
 */
export function parseKiCadNetlist(text: string): KiCadImportResult {
  const issues: string[] = [];
  const packByRef: Record<string, string> = {};
  const root = parseSexp(text);
  if (!Array.isArray(root) || root.length === 0) {
    return { connections: [], packByRef, issues: ['无法解析：请粘贴 KiCad 导出的 .net（以 “(export” 开头）'] };
  }

  const components = findList(root, 'components');
  for (const comp of childrenOf(components ?? [], 'comp')) {
    const ref = String(childrenOf(comp, 'ref')[0]?.[1] ?? '').trim();
    if (!ref) continue;
    const description = [
      ...childrenOf(comp, 'value').map((node) => String(node[1] ?? '')),
      ...childrenOf(comp, 'footprint').map((node) => String(node[1] ?? '')),
    ].join(' ');
    const packId = guessPack(description);
    if (packId) packByRef[ref] = packId;
    else issues.push(`位号 ${ref}（${description || '无值/封装'}）没有匹配到模型库板卡，相关网络已跳过`);
  }

  const netsNode = findList(root, 'nets');
  if (!netsNode) return { connections: [], packByRef, issues: [...issues, '网络表里没有 nets 段'] };

  const connections: AssemblyConnection[] = [];
  const skippedRefs = new Set<string>();
  let skippedNets = 0;

  for (const net of childrenOf(netsNode, 'net')) {
    const name = String(childrenOf(net, 'name')[0]?.[1] ?? `NET_${connections.length + 1}`).trim();
    const nodes = childrenOf(net, 'node').map((node) => ({
      ref: String(childrenOf(node, 'ref')[0]?.[1] ?? '').trim(),
      pin: String(childrenOf(node, 'pin')[0]?.[1] ?? '').trim(),
    }));
    const mapped = nodes
      .filter((node) => {
        if (packByRef[node.ref]) return true;
        if (!skippedRefs.has(node.ref)) {
          skippedRefs.add(node.ref);
          issues.push(`网络 ${name} 里的位号 ${node.ref} 未映射到板卡，已跳过`);
        }
        return false;
      })
      .map((node) => ({ packId: packByRef[node.ref], pin: node.pin }));

    if (mapped.length < 2) {
      skippedNets += 1;
      continue;
    }
    if (mapped.length > 2) {
      skippedNets += 1;
      issues.push(`网络 ${name} 有 ${mapped.length} 个节点（${mapped.map((node) => `${node.packId}.${node.pin}`).join('、')}），先在 KiCad 里拆成两端网络再导入`);
      continue;
    }
    const [from, to] = mapped;
    const fromPack = PACK_BY_ID.get(from.packId);
    const toPack = PACK_BY_ID.get(to.packId);
    if (!fromPack || !toPack) {
      skippedNets += 1;
      issues.push(`网络 ${name} 的板卡不在模型库里`);
      continue;
    }
    const matchPin = (pack: typeof fromPack, pin: string) =>
      pack.pins.find((item) => item.id.toUpperCase() === pin.toUpperCase());
    if (!matchPin(fromPack, from.pin)) {
      skippedNets += 1;
      issues.push(`网络 ${name}：${fromPack.name} 没有引脚 ${from.pin}（模型库用的是丝印名，如 PA9 / G）`);
      continue;
    }
    if (!matchPin(toPack, to.pin)) {
      skippedNets += 1;
      issues.push(`网络 ${name}：${toPack.name} 没有引脚 ${to.pin}`);
      continue;
    }
    const { kind, voltage } = inferKind(name);
    connections.push({
      id: `kicad-${connections.length + 1}`,
      net: name,
      kind,
      from,
      to,
      color: kind === 'ground' ? '#6f7c79' : kind === 'power' ? '#d66f62' : '#65d6c2',
      voltage,
      note: '由 KiCad 网络表导入',
    });
  }

  if (connections.length === 0 && issues.length === 0) {
    issues.push('网络表里没有可导入的两端网络');
  } else if (skippedNets > 0) {
    issues.push(`共跳过 ${skippedNets} 个网络，请按上面的提示在 KiCad 或接线表里手动补充`);
  }
  return { connections, packByRef, issues };
}
