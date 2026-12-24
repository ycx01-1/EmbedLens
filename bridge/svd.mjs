import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * CMSIS-SVD 外设描述解析。
 *
 * 芯片厂商把「外设地址、寄存器偏移、位域名」写在 .svd（XML）里，调试器据此把
 * 一个 32 位数值拆成可读的位域。这里只解析嵌入式调试真正用到的子集：
 * peripheral / register / field / enumeratedValues，外加 derivedFrom 继承。
 * 不追求完整覆盖 SVD 规范（数组寄存器 dim、cluster、cpu 等暂不支持），
 * 遇到不认识的结构直接跳过，而不是把整份文件判为无效。
 */

const DEFAULT_SIZE = 32;
const ACCESS_INHERIT = 'read-write';

function parseAttributes(text) {
  const attributes = {};
  for (const match of String(text ?? '').matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]] = match[2];
  }
  return attributes;
}

/** 取同名块的内部文本；SVD 里同名块不会互相嵌套，正则足够。 */
function extractBlocks(xml, tag) {
  const pattern = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  return Array.from(String(xml ?? '').matchAll(pattern), (match) => ({
    attributes: parseAttributes(match[1] ?? ''),
    body: match[2] ?? '',
  }));
}

function firstBlock(xml, tag) {
  return extractBlocks(xml, tag)[0] ?? null;
}

function textOf(xml, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(String(xml ?? ''));
  if (!match) return '';
  return decodeText(match[1]);
}

function decodeText(raw) {
  return String(raw ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function toNumber(value, fallback = 0) {
  const text = String(value ?? '').trim().replace(/_/g, '');
  if (!text) return fallback;
  if (/^#([01]+)$/.test(text)) return Number.parseInt(text.slice(1), 2);
  if (/^0x[0-9a-f]+$/i.test(text)) return Number.parseInt(text.slice(2), 16);
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10);
  return fallback;
}

function parseEnumeratedValues(body) {
  return extractBlocks(body, 'enumeratedValue')
    .map((block) => ({
      name: textOf(block.body, 'name') || textOf(block.body, 'value'),
      description: textOf(block.body, 'description'),
      value: toNumber(textOf(block.body, 'value'), Number.NaN),
    }))
    .filter((item) => item.name && Number.isFinite(item.value));
}

function parseFields(body) {
  const fieldsBody = /<fields\b[^>]*>([\s\S]*?)<\/fields>/.exec(body)?.[1] ?? '';
  return extractBlocks(fieldsBody, 'field')
    .map((block) => {
      const offset = toNumber(textOf(block.body, 'bitOffset'), toNumber(textOf(block.body, 'lsb'), Number.NaN));
      const width = toNumber(
        textOf(block.body, 'bitWidth'),
        Number.isFinite(toNumber(textOf(block.body, 'msb'), Number.NaN))
          ? toNumber(textOf(block.body, 'msb')) - offset + 1
          : Number.NaN,
      );
      return {
        name: textOf(block.body, 'name'),
        description: textOf(block.body, 'description'),
        offset: Number.isFinite(offset) ? offset : 0,
        width: Number.isFinite(width) && width > 0 ? width : 1,
        access: textOf(block.body, 'access') || '',
        enumeratedValues: parseEnumeratedValues(block.body),
      };
    })
    .filter((field) => field.name);
}

function parseRegisters(peripheralBody, baseAddress) {
  return extractBlocks(peripheralBody, 'register').map((block) => {
    const offset = toNumber(textOf(block.body, 'addressOffset'), 0);
    return {
      name: textOf(block.body, 'name'),
      description: textOf(block.body, 'description'),
      addressOffset: offset,
      address: baseAddress + offset,
      size: toNumber(textOf(block.body, 'size'), DEFAULT_SIZE),
      access: textOf(block.body, 'access') || ACCESS_INHERIT,
      fields: parseFields(block.body),
    };
  }).filter((register) => register.name);
}

function parsePeripheral(block) {
  const body = block.body;
  const baseAddress = toNumber(textOf(body, 'baseAddress'), 0);
  const groupName = textOf(body, 'groupName');
  return {
    name: textOf(body, 'name') || block.attributes.name || '',
    baseAddress,
    description: textOf(body, 'description'),
    groupName,
    derivedFrom: block.attributes.derivedFrom || '',
    registers: parseRegisters(body, baseAddress),
  };
}

/**
 * @param {string} xml SVD 文件内容
 * @returns {{ device: { name: string, description: string, vendor: string }, peripherals: Array<any> }}
 */
export function parseSvdXml(xml) {
  const text = String(xml ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const deviceBlock = firstBlock(text, 'device');
  const deviceBody = deviceBlock?.body ?? text;
  const peripherals = extractBlocks(deviceBody, 'peripheral').map(parsePeripheral).filter((item) => item.name);

  // derivedFrom：按名字继承寄存器，GPIOB/C 这类外设通常只写一行地址。
  const byName = new Map(peripherals.map((item) => [item.name, item]));
  for (const peripheral of peripherals) {
    if (!peripheral.derivedFrom || peripheral.derivedFrom.includes('.')) continue;
    const parent = byName.get(peripheral.derivedFrom);
    if (!parent) continue;
    if (peripheral.registers.length === 0) {
      peripheral.registers = parent.registers.map((register) => ({
        ...register,
        address: peripheral.baseAddress + register.addressOffset,
        fields: register.fields.map((field) => ({ ...field })),
      }));
    }
    if (!peripheral.description) peripheral.description = parent.description;
    if (!peripheral.groupName) peripheral.groupName = parent.groupName;
  }

  return {
    device: {
      name: textOf(deviceBody, 'name') || '未命名设备',
      vendor: textOf(deviceBody, 'vendor'),
      description: textOf(deviceBody, 'description'),
    },
    peripherals,
  };
}

/** 面板先拿摘要，寄存器按外设点读，避免一条消息塞进上百个外设。 */
export function summarizeSvd(parsed, file) {
  return {
    file,
    device: parsed.device,
    peripherals: parsed.peripherals.map((peripheral) => ({
      name: peripheral.name,
      baseAddress: `0x${peripheral.baseAddress.toString(16)}`,
      description: peripheral.description,
      groupName: peripheral.groupName,
      registerCount: peripheral.registers.length,
    })),
  };
}

export function findPeripheral(parsed, name) {
  return parsed.peripherals.find((peripheral) => peripheral.name === name) ?? null;
}

export function describeSvd(parsed, file) {
  return `${parsed.device.name}（${path.basename(file)}）· ${parsed.peripherals.length} 个外设`;
}

function readConfig(root) {
  const configPath = path.join(root, 'embedlens.debug.json');
  if (!existsSync(configPath)) return {};
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 找 SVD：优先 embedlens.debug.json 的 `svd`，否则用项目根目录下第一个 .svd。
 * 返回的 error 直接给用户看，不静默退化成「没有外设」。
 */
export function resolveSvdFile(root) {
  const config = readConfig(root);
  const configured = typeof config.svd === 'string' ? config.svd.trim() : '';
  if (configured) {
    const candidate = path.isAbsolute(configured) ? configured : path.join(root, configured);
    if (!existsSync(candidate)) return { file: '', source: '', error: `embedlens.debug.json 里的 svd 指向不存在的文件：${candidate}` };
    return { file: candidate, source: 'embedlens.debug.json', error: '' };
  }
  let entries = [];
  try {
    entries = readdirSync(root);
  } catch {
    entries = [];
  }
  const found = entries.find((entry) => entry.toLowerCase().endsWith('.svd'));
  if (found) return { file: path.join(root, found), source: '项目根目录自动发现', error: '' };
  return {
    file: '',
    source: '',
    error: '没有找到 SVD 文件：把芯片的 .svd 放进项目根目录，或在 embedlens.debug.json 里写 {"svd":"STM32F103.svd"}',
  };
}

const EMPTY_DEVICE = { name: '', vendor: '', description: '' };

export function loadSvd(root) {
  const resolved = resolveSvdFile(root);
  if (resolved.error) {
    return { error: resolved.error, file: '', source: '', device: EMPTY_DEVICE, peripherals: [] };
  }
  let xml = '';
  try {
    xml = readFileSync(resolved.file, 'utf8');
  } catch (error) {
    return {
      error: `读不了 SVD 文件：${error instanceof Error ? error.message : String(error)}`,
      file: resolved.file,
      source: resolved.source,
      device: EMPTY_DEVICE,
      peripherals: [],
    };
  }
  let parsed;
  try {
    parsed = parseSvdXml(xml);
  } catch (error) {
    return {
      error: `SVD 解析失败：${error instanceof Error ? error.message : String(error)}`,
      file: resolved.file,
      source: resolved.source,
      device: EMPTY_DEVICE,
      peripherals: [],
    };
  }
  if (parsed.peripherals.length === 0) {
    return {
      error: `SVD 里没有可识别的 peripheral：${path.basename(resolved.file)}`,
      file: resolved.file,
      source: resolved.source,
      device: parsed.device,
      peripherals: [],
    };
  }
  return { ...parsed, file: resolved.file, source: resolved.source, error: '' };
}

function hex32(value) {
  return `0x${(Number(value) >>> 0).toString(16)}`;
}

/**
 * 把一个寄存器原始值按 SVD 位域拆开；枚举值命中时给出名字。
 * @param {{ fields: Array<any> }} register
 * @param {number|string} raw
 */
export function decodeRegisterFields(register, raw) {
  let value;
  try {
    value = typeof raw === 'string' && raw.trim().startsWith('0x') ? BigInt(raw.trim()) : BigInt(Number(raw));
  } catch {
    return { raw: String(raw ?? ''), hex: '—', fields: [] };
  }
  const fields = (register.fields ?? []).map((field) => {
    const mask = (1n << BigInt(field.width)) - 1n;
    const fieldValue = Number((value >> BigInt(field.offset)) & mask);
    const enumerated = (field.enumeratedValues ?? []).find((item) => item.value === fieldValue);
    return {
      name: field.name,
      offset: field.offset,
      width: field.width,
      value: fieldValue,
      label: enumerated?.name ?? '',
      description: field.description ?? '',
    };
  });
  return { raw: `0x${value.toString(16)}`, hex: hex32(Number(value & 0xffffffffn)), fields };
}
