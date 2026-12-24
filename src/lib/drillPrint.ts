import type { AssemblyLayout } from './assembly';
import { buildDrillSvg } from './drillSvg';

/**
 * 把 1:1 钻孔 SVG 包成可直接打印的 HTML。
 * 打印时选“另存为 PDF / 实际大小”，得到的就是 1:1 的 PDF 图纸；
 * 中文标题无需额外嵌入字体，交给浏览器排版即可。
 */
export function buildDrillPrintHtml(layout: AssemblyLayout): string {
  const svg = buildDrillSvg(layout);
  const width = layout.plate.width + 40;
  const height = layout.plate.depth + 40;
  const title = `EmbedLens 钻孔模板 · ${layout.preset.name}`;
  const safeTitle = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  @page { size: ${width}mm ${height}mm; margin: 0; }
  html, body { margin: 0; padding: 0; background: #ffffff; }
  .sheet { width: ${width}mm; height: ${height}mm; }
  .sheet svg { display: block; width: ${width}mm; height: ${height}mm; }
  .hint { position: fixed; right: 6mm; bottom: 4mm; font: 3mm/1.4 'Microsoft YaHei UI', sans-serif; color: #888; }
  @media print { .hint { display: none; } }
</style>
</head>
<body>
<div class="sheet">${svg}</div>
<p class="hint">打印对话框里选“实际大小 / 100%”，或“另存为 PDF”。</p>
</body>
</html>
`;
}

/** 在新窗口打开打印页并唤起打印对话框；弹窗被拦截时返回 false。 */
export function printDrillSheet(layout: AssemblyLayout): boolean {
  const html = buildDrillPrintHtml(layout);
  const win = window.open('', '_blank');
  if (!win) return false;
  win.opener = null;
  win.document.write(html);
  win.document.close();
  win.focus();
  // 等浏览器完成排版再唤起打印，否则可能打出半张空白纸。
  window.setTimeout(() => win.print(), 200);
  return true;
}
