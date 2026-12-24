import { describe, expect, it } from 'vitest';
import { parseKiCadNetlist } from '../src/lib/kicad';

const NETLIST = `(export (version D)
  (components
    (comp (ref "U1") (value "STM32F103C8T6") (footprint "bluepill"))
    (comp (ref "M1") (value "HC-05") (footprint "Module"))
    (comp (ref "D1") (value "TB6612FNG") (footprint "Driver"))
    (comp (ref "X9") (value "UNKNOWN-PART") (footprint "Misc")))
  (nets
    (net (code 1) (name "NET_BT_RX") (node (ref "U1") (pin "pa9")) (node (ref "M1") (pin "RXD")))
    (net (code 2) (name "NET_PWM_L") (node (ref "U1") (pin "PA8")) (node (ref "D1") (pin "PWMA")))
    (net (code 3) (name "GND") (node (ref "U1") (pin "G")) (node (ref "M1") (pin "GND")) (node (ref "D1") (pin "GND")))
    (net (code 4) (name "NET_BAD") (node (ref "U1") (pin "ZZ")) (node (ref "M1") (pin "RXD")))
    (net (code 5) (name "NET_MISC") (node (ref "X9") (pin "1")) (node (ref "U1") (pin "PA0")))
  ))`;

describe('KiCad 网络表导入', () => {
  const result = parseKiCadNetlist(NETLIST);

  it('把两端网络转成接线，并按网络名推断类型', () => {
    expect(result.packByRef).toEqual({ U1: 'bluepill', M1: 'hc05', D1: 'tb6612' });
    const uart = result.connections.find((item) => item.net === 'NET_BT_RX')!;
    expect(uart.kind).toBe('uart');
    expect(uart.from).toEqual({ packId: 'bluepill', pin: 'pa9' });
    expect(uart.to).toEqual({ packId: 'hc05', pin: 'RXD' });
    const pwm = result.connections.find((item) => item.net === 'NET_PWM_L')!;
    expect(pwm.kind).toBe('pwm');
  });

  it('引脚匹配忽略大小写，未知引脚会提示而不是静默丢线', () => {
    expect(result.connections).toHaveLength(2);
    expect(result.issues.some((issue) => issue.includes('没有引脚 ZZ'))).toBe(true);
  });

  it('多节点网络不自动拆分，列出节点让人工处理', () => {
    expect(result.connections.some((item) => item.net === 'GND')).toBe(false);
    expect(result.issues.some((issue) => issue.includes('GND') && issue.includes('3 个节点'))).toBe(true);
  });

  it('未匹配到板卡的位号会提示一次，相关网络跳过', () => {
    expect(result.issues.filter((issue) => issue.startsWith('位号 X9'))).toHaveLength(1);
    expect(result.issues.some((issue) => issue.includes('跳过'))).toBe(true);
  });

  it('5V 与 GND 网络推断为电源 / 地', () => {
    const small = parseKiCadNetlist(`(export (components
      (comp (ref "U1") (value "STM32F103C8T6"))
      (comp (ref "B1") (value "LM2596 BUCK")))
      (nets
      (net (name "NET_5V") (node (ref "U1") (pin "5V")) (node (ref "B1") (pin "OUT+")))
      (net (name "NET_GND") (node (ref "U1") (pin "G")) (node (ref "B1") (pin "OUT-")))))`);
    expect(small.connections.map((item) => item.kind)).toEqual(['power', 'ground']);
    expect(small.connections[0].voltage).toBe(5);
  });

  it('空输入给出可读错误', () => {
    const empty = parseKiCadNetlist('(not a netlist)');
    expect(empty.connections).toEqual([]);
    expect(empty.issues[0]).toContain('没有 nets 段');
  });
});
