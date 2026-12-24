import { describe, expect, it } from 'vitest';
import { buildLayout } from '../src/lib/assembly';
import { buildDrillPrintHtml } from '../src/lib/drillPrint';

describe('钻孔图打印页', () => {
  const layout = buildLayout('stm32-2wd');

  it('页面尺寸按底板加留白换算成毫米，并关闭默认页边距', () => {
    const html = buildDrillPrintHtml(layout);
    expect(html).toContain('@page { size: 160mm 200mm; margin: 0; }');
    expect(html).toContain('.sheet { width: 160mm; height: 200mm; }');
  });

  it('内嵌 1:1 SVG 与打印提示，避免用户按百分比缩放', () => {
    const html = buildDrillPrintHtml(layout);
    expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="160mm" height="200mm"');
    expect(html).toContain('100%');
    expect(html).toContain('另存为 PDF');
  });

  it('标题里的特殊字符会被转义，不会破坏 HTML 结构', () => {
    const html = buildDrillPrintHtml({
      ...layout,
      preset: { ...layout.preset, name: 'A & B <tag>' },
    });
    expect(html).toContain('<title>EmbedLens 钻孔模板 · A &amp; B &lt;tag&gt;</title>');
    expect(html).not.toContain('<tag>');
  });
});
