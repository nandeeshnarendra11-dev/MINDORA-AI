import { escapeHtml } from './dom.js';
import { formatMathForCanvas } from './math.js';
import { icon } from './icons.js';

const VALID_TYPES = new Set(['flowchart', 'hierarchy', 'cycle', 'architecture']);
const VALID_KINDS = new Set(['start', 'process', 'decision', 'end']);

const TYPE_LABELS = {
  flowchart: 'Flowchart',
  hierarchy: 'Hierarchy',
  cycle: 'Cycle',
  architecture: 'Architecture',
};

function wrapDiagramLabel(text, maxChars = 20, maxLines = 3) {
  const clean = formatMathForCanvas(String(text || '').replace(/\s+/g, ' ').trim());
  if (!clean) return ['Step'];
  const words = clean.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = w;
      if (lines.length === maxLines - 1) break;
    } else {
      line = next;
    }
  }
  const usedWords = lines.join(' ').split(' ').filter(Boolean).length;
  const remaining = lines.length === maxLines - 1 ? words.slice(usedWords).join(' ') : line;
  if (remaining) {
    lines.push(remaining.length > maxChars + 3 ? `${remaining.slice(0, maxChars + 1)}…` : remaining);
  }
  return lines.slice(0, maxLines);
}

/**
 * Normalizes a chat diagram payload from either Gemini AI or MINDORA AI.
 * Returns null if fewer than 2 valid nodes are present.
 */
export function normalizeChatDiagram(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const nodes = [];
  const seenIds = new Set();

  for (let i = 0; i < rawNodes.length && nodes.length < 12; i += 1) {
    const item = rawNodes[i];
    if (typeof item === 'string') {
      const label = item.trim();
      if (!label) continue;
      const id = `n${nodes.length + 1}`;
      seenIds.add(id);
      nodes.push({ id, label, kind: nodes.length === 0 ? 'start' : 'process' });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label ?? item.title ?? item.name ?? item.text ?? '').trim();
    if (!label) continue;
    let id = String(item.id || `n${i + 1}`).trim() || `n${i + 1}`;
    if (seenIds.has(id)) id = `${id}_${i + 1}`;
    seenIds.add(id);
    const rawKind = String(item.kind || item.type || 'process').toLowerCase();
    const kind = VALID_KINDS.has(rawKind) ? rawKind : 'process';
    nodes.push({ id, label, kind });
  }

  if (nodes.length < 2) return null;

  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const edges = [];
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const from = String(edge.from ?? edge.source ?? '').trim();
    const to = String(edge.to ?? edge.target ?? '').trim();
    if (!from || !to || from === to) continue;
    if (!seenIds.has(from) || !seenIds.has(to)) continue;
    edges.push({
      from,
      to,
      label: String(edge.label ?? edge.condition ?? '').trim().slice(0, 32),
    });
  }

  if (!edges.length) {
    for (let i = 0; i < nodes.length - 1; i += 1) {
      edges.push({ from: nodes[i].id, to: nodes[i + 1].id, label: '' });
    }
  }

  const rawType = String(raw.type || 'flowchart').toLowerCase();
  const type = VALID_TYPES.has(rawType) ? rawType : 'flowchart';
  const title = formatMathForCanvas(String(raw.title || TYPE_LABELS[type]).trim()).slice(0, 80) || TYPE_LABELS[type];

  return { title, type, nodes, edges };
}

let diagramSeq = 0;

/**
 * Renders a self-contained vector SVG flowchart/diagram with automatic layered DAG layout.
 */
export function buildChatDiagramSvg(rawDiagram, { uid = '' } = {}) {
  const diag = normalizeChatDiagram(rawDiagram);
  if (!diag) return '';

  const markerId = `${uid || `cd_${++diagramSeq}`}_arrow`;
  const { nodes, edges, type } = diag;

  const inDegree = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }

  const level = new Map();
  const queue = nodes.filter((n) => (inDegree.get(n.id) || 0) === 0).map((n) => n.id);
  if (!queue.length) queue.push(nodes[0].id);
  for (const rootId of queue) level.set(rootId, 0);

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curLvl = level.get(cur) || 0;
    for (const nxt of adj.get(cur) || []) {
      if (!level.has(nxt)) {
        level.set(nxt, curLvl + 1);
        queue.push(nxt);
      }
    }
  }
  for (const n of nodes) {
    if (!level.has(n.id)) level.set(n.id, level.size);
  }

  // Group into visual rows (cap 3 columns per row for readability)
  const rawRows = new Map();
  for (const n of nodes) {
    const l = level.get(n.id) || 0;
    if (!rawRows.has(l)) rawRows.set(l, []);
    rawRows.get(l).push(n);
  }

  const rows = [];
  for (const key of [...rawRows.keys()].sort((a, b) => a - b)) {
    const group = rawRows.get(key);
    for (let i = 0; i < group.length; i += 3) {
      rows.push(group.slice(i, i + 3));
    }
  }

  const nodeW = 192;
  const nodeH = 66;
  const colGap = 34;
  const rowGap = 48;
  const padX = 28;
  const padY = 24;

  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const width = Math.max(380, padX * 2 + maxCols * nodeW + (maxCols - 1) * colGap);
  const height = padY * 2 + rows.length * nodeH + Math.max(0, rows.length - 1) * rowGap;

  const pos = new Map();
  rows.forEach((rowNodes, rowIdx) => {
    const rowWidth = rowNodes.length * nodeW + (rowNodes.length - 1) * colGap;
    const startX = (width - rowWidth) / 2;
    const y = padY + rowIdx * (nodeH + rowGap);
    rowNodes.forEach((n, colIdx) => {
      const x = startX + colIdx * (nodeW + colGap);
      pos.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2, rowIdx, colIdx, node: n });
    });
  });

  const edgeSvg = edges
    .map((e) => {
      const s = pos.get(e.from);
      const t = pos.get(e.to);
      if (!s || !t) return '';

      let pathD = '';
      let labelX = 0;
      let labelY = 0;

      if (s.rowIdx === t.rowIdx) {
        const right = t.cx > s.cx;
        const x1 = right ? s.x + nodeW : s.x;
        const x2 = right ? t.x : t.x + nodeW;
        const y1 = s.cy;
        const y2 = t.cy;
        if (Math.abs(s.colIdx - t.colIdx) > 1) {
          const arcY = s.y - 22;
          pathD = `M ${s.cx} ${s.y} C ${s.cx} ${arcY}, ${t.cx} ${arcY}, ${t.cx} ${t.y}`;
          labelX = (s.cx + t.cx) / 2;
          labelY = arcY + 4;
        } else {
          pathD = `M ${x1} ${y1} L ${x2} ${y2}`;
          labelX = (x1 + x2) / 2;
          labelY = y1 - 8;
        }
      } else if (t.rowIdx < s.rowIdx) {
        // Cycle / feedback back-edge routed cleanly along the right margin
        const loopX = Math.max(s.x + nodeW, t.x + nodeW) + 26;
        const x1 = s.x + nodeW;
        const y1 = s.cy;
        const x2 = t.x + nodeW;
        const y2 = t.cy;
        pathD = `M ${x1} ${y1} C ${loopX} ${y1}, ${loopX} ${y2}, ${x2} ${y2}`;
        labelX = loopX - 6;
        labelY = (y1 + y2) / 2;
      } else {
        const x1 = s.cx;
        const y1 = s.y + nodeH;
        const x2 = t.cx;
        const y2 = t.y;
        const midY = (y1 + y2) / 2;
        pathD = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = midY;
      }

      const labelHtml = e.label
        ? `<g transform="translate(${labelX}, ${labelY})">
             <rect x="${-Math.max(22, e.label.length * 3.8 + 8)}" y="-10" width="${Math.max(44, e.label.length * 7.6 + 16)}" height="18" rx="9" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
             <text x="0" y="3" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="700" font-family="Plus Jakarta Sans, Inter, sans-serif">${escapeHtml(e.label)}</text>
           </g>`
        : '';

      return `<path d="${pathD}" fill="none" stroke="#64748b" stroke-width="1.9" stroke-linecap="round" marker-end="url(#${markerId})" />${labelHtml}`;
    })
    .join('');

  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id);
      if (!p) return '';
      const lines = wrapDiagramLabel(n.label, 21, 3);
      const lineH = 14.5;
      const textStartY = p.cy - ((lines.length - 1) * lineH) / 2 + 4;

      const palette =
        n.kind === 'start'
          ? { fill: '#eff6ff', stroke: '#2563eb', text: '#1e3a8a', rx: 28, tag: '' }
          : n.kind === 'end'
            ? { fill: '#ecfdf5', stroke: '#10b981', text: '#065f46', rx: 28, tag: '' }
            : n.kind === 'decision'
              ? { fill: '#fffbeb', stroke: '#d97706', text: '#78350f', rx: 14, tag: 'Decision' }
              : { fill: '#ffffff', stroke: '#93c5fd', text: '#0f172a', rx: 14, tag: '' };

      const textEls = lines
        .map((ln, idx) => `<tspan x="${p.cx}" y="${textStartY + idx * lineH}">${escapeHtml(ln)}</tspan>`)
        .join('');

      const badgeEl = palette.tag
        ? `<rect x="${p.cx - 28}" y="${p.y - 8}" width="56" height="16" rx="8" fill="#fef3c7" stroke="#f59e0b" stroke-width="1"/>
           <text x="${p.cx}" y="${p.y + 3}" text-anchor="middle" fill="#92400e" font-size="9" font-weight="800" font-family="Plus Jakarta Sans, Inter, sans-serif">${palette.tag}</text>`
        : '';

      return `
        <g>
          <rect x="${p.x}" y="${p.y}" width="${nodeW}" height="${nodeH}" rx="${palette.rx}" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.8" />
          ${badgeEl}
          <text text-anchor="middle" fill="${palette.text}" font-size="12.2" font-weight="700" font-family="Plus Jakarta Sans, Inter, sans-serif">${textEls}</text>
        </g>`;
    })
    .join('');

  return `
    <svg class="chat-diagram__svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeHtml(diag.title)} (${escapeHtml(TYPE_LABELS[type] || 'Diagram')})">
      <defs>
        <marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#475569" />
        </marker>
      </defs>
      <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#f8fbff" />
      ${edgeSvg}
      ${nodeSvg}
    </svg>`;
}

export function renderChatDiagramHtml(rawDiagram, msgIndex) {
  const diag = normalizeChatDiagram(rawDiagram);
  if (!diag) return '';
  const typeLabel = TYPE_LABELS[diag.type] || 'Diagram';
  const svg = buildChatDiagramSvg(diag);
  return `
    <div class="chat-diagram">
      <div class="chat-diagram__head">
        <div class="chat-diagram__title-wrap">
          <span class="chat-diagram__badge">${escapeHtml(typeLabel)}</span>
          <span class="chat-diagram__title">${escapeHtml(diag.title)}</span>
        </div>
        <div class="chat-diagram__actions">
          <button type="button" class="chat-diagram__btn" data-expand-diagram="${msgIndex}" title="Expand diagram" aria-label="Expand diagram">${icon('eye', 13)}<span>Expand</span></button>
          <button type="button" class="chat-diagram__btn" data-download-diagram="${msgIndex}" title="Download SVG" aria-label="Download diagram SVG">${icon('download', 13)}<span>SVG</span></button>
        </div>
      </div>
      <div class="chat-diagram__canvas">${svg}</div>
    </div>`;
}
