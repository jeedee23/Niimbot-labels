export const labelSize = { width: 50, height: 30, margin: 1.5 };

export function labelCount(drawer) {
  return drawer.storageType === 'video_box' ? 2 : 1;
}

export function fitLabelText(value, { width, height, maximumSize, minimumSize = 2.5 }, measure, field) {
  const paragraphs = value.replace(/\r\n?/g, '\n').split('\n');
  for (let step = 0; step <= Math.round((maximumSize - minimumSize) * 10); step++) {
    const size = maximumSize - step / 10;
    const lines = [];
    let tooWide = false;
    for (const paragraph of paragraphs) {
      let line = '';
      const words = paragraph.trim().split(/\s+/).filter(Boolean);
      for (const word of words) {
        if (measure(word, size) > width) { tooWide = true; break; }
        const candidate = line ? `${line} ${word}` : word;
        if (measure(candidate, size) > width) { lines.push(line); line = word; }
        else line = candidate;
      }
      lines.push(line);
      if (tooWide) break;
    }
    const lineHeight = size * 1.35;
    if (!tooWide && lines.length * lineHeight <= height) return { lines, size, lineHeight };
  }
  throw new Error(`${field} does not fit at the minimum readable font size. Shorten the text or the longest word; nothing was truncated.`);
}

export function labelLayouts(drawer, measure) {
  const legacy = labelContent(drawer);
  if (['closet_drawer', 'closed_plank'].includes(drawer.storageType)) {
    throw new Error(`Drawer ${drawer.number}: the label layout for this storage type has not been designed yet.`);
  }
  const text = (value, x, y, size, weight = 400, align = 'left') => ({ value, x, y, size, weight, align });
  if (drawer.storageType !== 'video_box') {
    return [{
      number: drawer.number, width: 50, height: 30, border: { x: 2, y: 2, width: 46, height: 9 },
      texts: [
        ...legacy.title.map((line, index) => text(line, 25, 6 + index * 4, 4.233333, 700, 'center')),
        ...legacy.description.map((line, index) => text(line, 2, 16 + index * 3, 2.8)),
        text(legacy.number, 2, 28, 8.466667, 700),
        text(legacy.position, 48, 27, 3, 400, 'right')
      ]
    }];
  }
  const fit = (value, area, field, weight = 400) =>
    fitLabelText(value, area, (word, size) => measure(word, size, weight), `Drawer ${drawer.number} ${field}`);
  const title = fit(drawer.title, { width: 24, height: 27, maximumSize: 4.5 }, 'title');
  const description = fit(drawer.description, { width: 24, height: 36, maximumSize: 4 }, 'description');
  const number = fit(drawer.number, { width: 24, height: 15, maximumSize: 12, minimumSize: 8 }, 'number', 700);
  const border = { x: 1.7, y: 1.7, width: 26.6, height: 46.6, radius: 4 };
  return [
    {
      number: drawer.number, width: 30, height: 50, border,
      texts: [
        text(drawer.number, 15, 3 + number.size, number.size, 700, 'center'),
        ...title.lines.map((line, index) => text(line, 3, 20 + title.size + index * title.lineHeight, title.size))
      ]
    },
    {
      number: drawer.number, width: 30, height: 50, border,
      texts: description.lines.map((line, index) => text(line, 3, 6 + description.size + index * description.lineHeight, description.size))
    }
  ];
}

function xml(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character]);
}

function wrap(value, columns, maximumLines) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const characters = Array.from(word);
    if (line && Array.from(line).length + characters.length + 1 > columns) {
      lines.push(line);
      line = '';
    }
    while (characters.length > columns) lines.push(characters.splice(0, columns).join(''));
    const tail = characters.join('');
    if (tail) line = line ? `${line} ${tail}` : tail;
  }
  if (line) lines.push(line);
  if (lines.length > maximumLines) {
    lines.length = maximumLines;
    lines[maximumLines - 1] = `${Array.from(lines[maximumLines - 1]).slice(0, columns - 3).join('')}...`;
  }
  return lines;
}

export function labelContent(drawer) {
  if (!drawer || typeof drawer.number !== 'string' || !/^\d{3}$/.test(drawer.number) ||
      typeof drawer.position !== 'string' || !/^L\d+\/[1-5]$/.test(drawer.position) ||
      typeof drawer.title !== 'string' || typeof drawer.description !== 'string') {
    throw new Error('Select a valid drawer to create a label.');
  }
  for (const value of [drawer.title, drawer.description]) {
    if (/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)) {
      throw new Error('Label text contains a character that SVG cannot represent.');
    }
  }
  return {
    number: drawer.number,
    position: drawer.position,
    title: wrap(drawer.title, 18, 2),
    description: wrap(drawer.description.toUpperCase(), 27, 2)
  };
}

export function createLabelSvg(drawer) {
  const { title, description } = labelContent(drawer);
  if (drawer.storageType === 'video_box' || ['closet_drawer', 'closed_plank'].includes(drawer.storageType)) {
    throw new Error('This SVG template is only for mini/long drawers. Use the live preview, USB print or PDF export for storage-specific labels.');
  }
  const spans = (lines, x, y, step) => lines.map((line, index) => `      <tspan x="${x}" y="${y + index * step}">${xml(line)}</tspan>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="30mm" viewBox="0 0 50 30">
  <title>Drawer ${xml(drawer.number)} - ${xml(drawer.title)}</title>
  <desc>50 x 30 mm, white background, Noto Sans Mono, 1.5 mm clipping margin. Long text is wrapped and truncated with three dots.</desc>
  <defs>
    <clipPath id="print-area"><rect x="1.5" y="1.5" width="47" height="27"/></clipPath>
  </defs>
  <rect id="background" x="0" y="0" width="50" height="30" fill="#ffffff"/>
  <g id="label" clip-path="url(#print-area)" fill="#000" font-family="Noto Sans Mono">
    <rect id="title-border" x="2" y="2" width="46" height="9" fill="none" stroke="#000" stroke-width="0.088194"/>
    <text id="drawer-title" font-size="4.233333" font-weight="bold" text-anchor="middle">
${spans(title, 25, 6, 4)}
    </text>
    <text id="drawer-description" font-size="2.8">
${spans(description, 2, 16, 3)}
    </text>
    <text id="drawer-number" x="2" y="28" font-size="8.466667" font-weight="bold">${xml(drawer.number)}</text>
    <text id="drawer-position" x="48" y="27" text-anchor="end" font-size="3">${xml(drawer.position)}</text>
  </g>
</svg>
`;
}
