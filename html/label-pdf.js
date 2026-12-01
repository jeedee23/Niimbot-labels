import { PDFDocument, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, concatTransformationMatrix } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { labelContent, labelSize, labelLayouts } from './label.js';

const mm = value => value * 72 / 25.4;

async function loadFont(name) {
  const response = await fetch(new URL(`./fonts/${name}.ttf`, import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${name} font (HTTP ${response.status}). Reload and try again.`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function createLabelsPdf(drawers, fontBytes) {
  if (!Array.isArray(drawers) || drawers.length === 0) throw new Error('Select at least one drawer to create labels.');
  drawers.forEach(labelContent);
  const [regularBytes, boldBytes] = fontBytes || await Promise.all([
    loadFont('NotoSansMono-Regular'), loadFont('NotoSansMono-Bold')
  ]);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular = await pdf.embedFont(regularBytes, { subset: true });
  const bold = await pdf.embedFont(boldBytes, { subset: true });
  const supported = new Set(regular.getCharacterSet());
  const boldSupported = new Set(bold.getCharacterSet());
  const labels = drawers.flatMap(drawer => labelLayouts(drawer,
    (value, size, weight) => (weight === 700 ? bold : regular).widthOfTextAtSize(value, mm(size)) / mm(1)));
  pdf.setTitle('Drawer labels');
  pdf.setCreator('Workshop drawer inventory');
  for (const label of labels) {
    const page = pdf.addPage([mm(labelSize.width), mm(labelSize.height)]);
    page.drawRectangle({ x: 0, y: 0, width: mm(50), height: mm(30), color: rgb(1, 1, 1) });
    page.pushOperators(pushGraphicsState());
    if (label.height === 50) page.pushOperators(concatTransformationMatrix(0, -1, 1, 0, 0, mm(30)));
    page.pushOperators(rectangle(mm(1.5), mm(1.5), mm(label.width - 3), mm(label.height - 3)), clip(), endPath());
    const text = (value, x, baseline, size, font, align = 'left') => {
      for (const character of value) {
        const code = character.codePointAt(0);
        if (!(font === bold ? boldSupported : supported).has(code)) {
          throw new Error(`Drawer ${label.number}: Noto Sans Mono does not support "${character}". Edit the label text before exporting.`);
        }
      }
      const width = font.widthOfTextAtSize(value, mm(size));
      const offset = align === 'center' ? width / 2 : align === 'right' ? width : 0;
      page.drawText(value, { x: mm(x) - offset, y: mm(label.height - baseline), size: mm(size), font, color: rgb(0, 0, 0) });
    };
    const border = label.border;
    if (border?.radius) {
      const { width: w, height: h, radius: r } = border;
      page.drawSvgPath(`M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`, {
        x: mm(border.x), y: mm(label.height - border.y), scale: mm(1), borderColor: rgb(0, 0, 0), borderWidth: 0.088194
      });
    } else if (border) page.drawRectangle({ x: mm(border.x), y: mm(label.height - border.y - border.height),
      width: mm(border.width), height: mm(border.height), borderColor: rgb(0, 0, 0), borderWidth: 0.25 });
    label.texts.forEach(item => text(item.value, item.x, item.y, item.size, item.weight === 700 ? bold : regular, item.align));
    page.pushOperators(popGraphicsState());
  }
  return pdf.save();
}
