import { describe, expect, it } from 'vitest';
import { buildLayout } from '../src/lib/assembly';
import { buildDrillTemplate } from '../src/lib/bom';
import { buildDrillSvg } from '../src/lib/drillSvg';

const layout = buildLayout('stm32-2wd');
const svg = buildDrillSvg(layout);

describe('1:1 钻孔图', () => {
  it('画布尺寸按毫米标注，底板留白一致', () => {
    expect(svg).toContain('width="160mm" height="200mm"');
    expect(svg).toContain('viewBox="0 0 160 200"');
    expect(svg).toContain('<rect x="20" y="20" width="120" height="160"');
  });

  it('每个孔都画在换算后的底板坐标上', () => {
    const circles = svg.match(/<circle /g) ?? [];
    expect(circles).toHaveLength(buildDrillTemplate(layout).length * 2);
    // 底板左后孔 (-48, -68) → 图上 (32, 32)
    expect(svg).toContain('cx="32" cy="32"');
  });

  it('带标题、比例说明与校准尺', () => {
    expect(svg).toContain('STM32 二驱循迹小车');
    expect(svg).toContain('打印请选 100%');
    expect(svg).toContain('100 mm 校准尺');
    expect(svg.split('\n').filter((line) => line.includes('<line ')).length).toBeGreaterThanOrEqual(13);
  });

  it('XML 特殊字符被转义', () => {
    const escaped = buildDrillSvg({
      ...layout,
      preset: { ...layout.preset, name: 'A & B <test>' },
    });
    expect(escaped).toContain('A &amp; B &lt;test&gt;');
  });
});
