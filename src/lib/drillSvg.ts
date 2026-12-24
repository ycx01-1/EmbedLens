import type { AssemblyLayout } from './assembly';
import { buildDrillTemplate } from './bom';

/** 图纸四周留白（mm），顶部留给标题、底部留给比例说明。 */
const PADDING_MM = 20;
const RULER_MM = 100;

function mm(value: number): number {
  return Math.round(value * 10) / 10;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 生成 1:1 钻孔图（SVG，宽高直接用毫米标注）。
 * 浏览器打印时选择“实际大小 / 100%”即可铺在底板上对孔，不需要再换算比例。
 */
export function buildDrillSvg(layout: AssemblyLayout): string {
  const plateWidth = layout.plate.width;
  const plateDepth = layout.plate.depth;
  const width = plateWidth + PADDING_MM * 2;
  const height = plateDepth + PADDING_MM * 2;
  const holes = buildDrillTemplate(layout);
  const title = `EmbedLens 钻孔模板 · ${layout.preset.name}`;
  const subtitle = `底板 ${plateWidth} × ${plateDepth} mm · ${holes.length} 个孔 · 单位 mm · 打印请选 100%`;
  const originX = PADDING_MM + plateWidth / 2;
  const originY = PADDING_MM + plateDepth / 2;

  const holeMarkup = holes.map((hole) => {
    const cx = mm(originX + hole.x);
    const cy = mm(originY + hole.z);
    const radius = Math.max(0.4, hole.diameter / 2);
    return [
      `    <circle cx="${cx}" cy="${cy}" r="${mm(radius)}" fill="none" stroke="#c0392b" stroke-width="0.25" />`,
      `    <circle cx="${cx}" cy="${cy}" r="0.25" fill="#c0392b" />`,
    ].join('\n');
  }).join('\n');

  const rulerY = height - 8;
  const ticks = Array.from({ length: RULER_MM / 10 + 1 }, (_, index) => {
    const x = mm(PADDING_MM + index * 10);
    return `    <line x1="${x}" y1="${rulerY - 2}" x2="${x}" y2="${rulerY}" stroke="#111" stroke-width="0.2" />`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${mm(width)}mm" height="${mm(height)}mm" viewBox="0 0 ${mm(width)} ${mm(height)}">
  <desc>${escapeXml(title)}</desc>
  <rect x="0" y="0" width="${mm(width)}" height="${mm(height)}" fill="#ffffff" />
  <g font-family="'Microsoft YaHei UI', 'PingFang SC', sans-serif" fill="#111111">
    <text x="${PADDING_MM}" y="${PADDING_MM - 11}" font-size="4.2" font-weight="600">${escapeXml(title)}</text>
    <text x="${PADDING_MM}" y="${PADDING_MM - 5.6}" font-size="2.6" fill="#555555">${escapeXml(subtitle)}</text>
    <rect x="${PADDING_MM}" y="${PADDING_MM}" width="${mm(plateWidth)}" height="${mm(plateDepth)}" fill="#fafafa" stroke="#111111" stroke-width="0.4" />
    <line x1="${mm(originX - plateWidth / 2)}" y1="${mm(originY)}" x2="${mm(originX + plateWidth / 2)}" y2="${mm(originY)}" stroke="#bbbbbb" stroke-width="0.15" stroke-dasharray="1.2 1.2" />
    <line x1="${mm(originX)}" y1="${mm(originY - plateDepth / 2)}" x2="${mm(originX)}" y2="${mm(originY + plateDepth / 2)}" stroke="#bbbbbb" stroke-width="0.15" stroke-dasharray="1.2 1.2" />
${holeMarkup}
    <line x1="${PADDING_MM}" y1="${rulerY}" x2="${mm(PADDING_MM + RULER_MM)}" y2="${rulerY}" stroke="#111111" stroke-width="0.2" />
${ticks}
    <text x="${mm(PADDING_MM + RULER_MM + 3)}" y="${rulerY + 1}" font-size="2.6" fill="#555555">100 mm 校准尺（打印后量一下，误差 &gt; 1 mm 请重新设置缩放）</text>
    <text x="${PADDING_MM}" y="${height - 3}" font-size="2.4" fill="#777777">坐标原点在底板中心，x 向右、z 向前（图纸向下）；红色圆为孔位，中心点为钻头定位点。</text>
  </g>
</svg>
`;
}
