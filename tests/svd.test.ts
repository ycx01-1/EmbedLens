import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeRegisterFields,
  findPeripheral,
  loadSvd,
  parseSvdXml,
  resolveSvdFile,
  summarizeSvd,
} from '../bridge/svd.mjs';

const directories: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-svd-'));
  directories.push(root);
  return root;
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

const FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<device schemaVersion="1.1">
  <name>DemoSTM32</name>
  <vendor>DemoVendor</vendor>
  <description>测试用精简 SVD</description>
  <peripherals>
    <peripheral>
      <name>GPIOA</name>
      <description>通用 IO A</description>
      <groupName>GPIO</groupName>
      <baseAddress>0x40010800</baseAddress>
      <registers>
        <register>
          <name>CRL</name>
          <description>配置低</description>
          <addressOffset>0x00</addressOffset>
          <fields>
            <field>
              <name>MODE0</name>
              <lsb>0</lsb>
              <msb>1</msb>
            </field>
          </fields>
        </register>
        <register>
          <name>ODR</name>
          <addressOffset>0x0C</addressOffset>
          <size>16</size>
          <access>read-write</access>
          <fields>
            <field>
              <name>OUT0</name>
              <bitOffset>0</bitOffset>
              <bitWidth>1</bitWidth>
              <enumeratedValues>
                <enumeratedValue><name>LOW</name><value>0</value></enumeratedValue>
                <enumeratedValue><name>HIGH</name><value>1</value></enumeratedValue>
              </enumeratedValues>
            </field>
            <field>
              <name>OUT1</name>
              <bitOffset>1</bitOffset>
              <bitWidth>1</bitWidth>
            </field>
          </fields>
        </register>
      </registers>
    </peripheral>
    <peripheral derivedFrom="GPIOA">
      <name>GPIOB</name>
      <baseAddress>0x40010C00</baseAddress>
    </peripheral>
  </peripherals>
</device>`;

describe('SVD 解析', () => {
  it('读出设备与外设地址、寄存器偏移和位域', () => {
    const parsed = parseSvdXml(FIXTURE);
    expect(parsed.device).toMatchObject({ name: 'DemoSTM32', vendor: 'DemoVendor' });
    expect(parsed.peripherals).toHaveLength(2);
    const gpioA = findPeripheral(parsed, 'GPIOA');
    expect(gpioA.baseAddress).toBe(0x40010800);
    expect(gpioA.registers.map((register: { name: string }) => register.name)).toEqual(['CRL', 'ODR']);
    expect(gpioA.registers[1]).toMatchObject({ address: 0x4001080c, size: 16, access: 'read-write' });
    expect(gpioA.registers[1].fields[0]).toMatchObject({ name: 'OUT0', offset: 0, width: 1 });
    // lsb/msb 写法要换算成 offset/width
    expect(gpioA.registers[0].fields[0]).toMatchObject({ name: 'MODE0', offset: 0, width: 2 });
  });

  it('derivedFrom 继承寄存器，但用外设自己的基地址', () => {
    const parsed = parseSvdXml(FIXTURE);
    const gpioB = findPeripheral(parsed, 'GPIOB');
    expect(gpioB.registers.map((register: { name: string }) => register.name)).toEqual(['CRL', 'ODR']);
    expect(gpioB.registers[1].address).toBe(0x40010c0c);
    expect(gpioB.description).toBe('通用 IO A');
  });

  it('缺省 size 按 32 位、access 按读写处理', () => {
    const parsed = parseSvdXml(FIXTURE);
    const crl = findPeripheral(parsed, 'GPIOA').registers[0];
    expect(crl).toMatchObject({ size: 32, access: 'read-write' });
  });

  it('注释与未知结构不影响解析', () => {
    const parsed = parseSvdXml(`<!-- 注释 -->${FIXTURE}<vendorExtensions><foo/></vendorExtensions>`);
    expect(parsed.peripherals).toHaveLength(2);
  });
});

describe('位域解码', () => {
  it('按位宽取值并匹配枚举名', () => {
    const register = findPeripheral(parseSvdXml(FIXTURE), 'GPIOA').registers[1];
    const decoded = decodeRegisterFields(register, '0x3');
    expect(decoded.hex).toBe('0x3');
    expect(decoded.fields.find((field) => field.name === 'OUT0')).toMatchObject({ value: 1, label: 'HIGH' });
    expect(decoded.fields.find((field) => field.name === 'OUT1')).toMatchObject({ value: 1, label: '' });
  });

  it('高位掩码不会越界串到别的位域', () => {
    const register = findPeripheral(parseSvdXml(FIXTURE), 'GPIOA').registers[0];
    const decoded = decodeRegisterFields(register, 0x80000000);
    expect(decoded.fields[0]).toMatchObject({ name: 'MODE0', value: 0 });
  });

  it('非法值不抛异常', () => {
    const register = findPeripheral(parseSvdXml(FIXTURE), 'GPIOA').registers[1];
    expect(decodeRegisterFields(register, 'not-a-number').fields).toEqual([]);
  });
});

describe('SVD 文件定位与加载', () => {
  it('优先用 embedlens.debug.json 的 svd 字段', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'device.svd'), FIXTURE);
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ svd: 'device.svd' }));
    expect(resolveSvdFile(root)).toMatchObject({ source: 'embedlens.debug.json' });
  });

  it('没写配置时自动发现项目根目录的 .svd', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'STM32F103.svd'), FIXTURE);
    expect(resolveSvdFile(root)).toMatchObject({ source: '项目根目录自动发现' });
  });

  it('什么都没有时给出可执行的指引', () => {
    expect(resolveSvdFile(tempRoot()).error).toMatch(/没有找到 SVD/);
  });

  it('配置指向不存在的文件时直接报错', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'embedlens.debug.json'), JSON.stringify({ svd: 'missing.svd' }));
    expect(resolveSvdFile(root).error).toMatch(/不存在/);
  });

  it('加载成功后给出摘要与文件路径', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'device.svd'), FIXTURE);
    const loaded = loadSvd(root);
    expect(loaded.error).toBe('');
    const summary = summarizeSvd(loaded, loaded.file);
    expect(summary.device.name).toBe('DemoSTM32');
    expect(summary.peripherals[0]).toMatchObject({ name: 'GPIOA', baseAddress: '0x40010800', registerCount: 2 });
  });

  it('没有 peripheral 的 XML 视为无效，而不是当成空设备', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'broken.svd'), '<device><name>x</name></device>');
    expect(loadSvd(root).error).toMatch(/没有可识别的 peripheral/);
  });
});
