// Opens saved Studio outputs: report, data table, interactive mind map, slides,
// downloadable audio overview, HD 16:9 animated video overview, and infographic.
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { renderMathHtml, formatMathForCanvas, equationToSpokenText } from '../utils/math.js';
import { ui } from '../utils/events.js';
import { api } from '../services/api.js';
import { getAiProvider } from '../data/store.js';

function download(filename, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const safeName = (title) => String(title || 'mindora-ai').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'mindora-ai';

function base64ToBlob(base64, mimeType = 'audio/wav') {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
  } catch {
    toast('Could not copy. Select the text and copy it manually.', { type: 'error' });
  }
}

/* -------------------------------- Report ------------------------------- */
function openReport(item) {
  const { sections, markdown, title, provider } = item.payload;
  const engineName = (provider || getAiProvider()) === 'weiss' ? 'MINDORA AI' : 'Gemini AI';
  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <article class="report">
        <p class="notice notice--info">${icon('sparkles', 18)}<span>Synthesized by ${escapeHtml(engineName)} from your selected PDF sources.</span></p>
        ${sections.map((s) => `<h3>${renderMathHtml(s.heading)}</h3><ul>${s.items.map((i) => `<li>${renderMathHtml(i)}</li>`).join('')}</ul>`).join('')}
      </article>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-copy>${icon('copy', 16)}Copy</button>
      <button type="button" class="btn btn--soft" data-download>${icon('download', 16)}Download .md</button>
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el) => {
      $('[data-copy]', el).addEventListener('click', () => copyText(markdown));
      $('[data-download]', el).addEventListener('click', () => download(`${safeName(title)}-report.md`, markdown, 'text/markdown'));
    },
  });
}

/* ------------------------------- Data table ---------------------------- */
function openTable(item) {
  const { columns, rows } = item.payload;
  const csv = [columns, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderMathHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>`,
    footer: `
      <button type="button" class="btn btn--soft" data-download>${icon('download', 16)}Download CSV</button>
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el) => $('[data-download]', el).addEventListener('click', () => download(`${safeName(item.title)}.csv`, csv, 'text/csv')),
  });
}

/* -------------------------- Interactive Mind Map ----------------------- */
function wrapTextLines(text, maxChars = 28) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      line = word;
    } else if (line.length + 1 + word.length <= maxChars) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function buildStandaloneMindMapSvg(center, branches) {
  const padX = 48;
  const padY = 40;
  const rootW = 220;
  const branchW = 250;
  const childW = 290;
  const gap1 = 76;
  const gap2 = 70;
  const childGap = 14;
  const branchGap = 24;

  const branchLayouts = branches.map((b) => {
    const bLabel = formatMathForCanvas(b.label);
    const bLines = wrapTextLines(bLabel, 28);
    const bH = Math.max(44, bLines.length * 18 + 20);
    const children = (b.children || []).map((c) => {
      const cText = formatMathForCanvas(c);
      const cLines = wrapTextLines(cText, 34);
      const cH = Math.max(38, cLines.length * 17 + 16);
      return { text: cText, lines: cLines, h: cH };
    });
    const childrenH = children.length
      ? children.reduce((sum, c) => sum + c.h, 0) + childGap * (children.length - 1)
      : bH;
    const blockH = Math.max(bH, childrenH);
    return { label: bLabel, lines: bLines, h: bH, children, childrenH, blockH };
  });

  const totalH = Math.max(
    260,
    padY * 2 + branchLayouts.reduce((s, b) => s + b.blockH, 0) + Math.max(0, branchLayouts.length - 1) * branchGap,
  );
  const totalW = padX * 2 + rootW + gap1 + branchW + gap2 + childW;

  const rootLines = wrapTextLines(formatMathForCanvas(center), 22);
  const rootH = Math.max(54, rootLines.length * 20 + 24);
  const rootX = padX;
  const rootY = totalH / 2 - rootH / 2;
  const branchX = rootX + rootW + gap1;
  const childX = branchX + branchW + gap2;

  let wires = '';
  let nodes = '';

  let curY = padY;
  for (const b of branchLayouts) {
    const bY = curY + b.blockH / 2 - b.h / 2;
    const x1 = rootX + rootW;
    const y1 = totalH / 2;
    const x2 = branchX;
    const y2 = bY + b.h / 2;
    const cx1 = x1 + gap1 * 0.5;
    const cx2 = x2 - gap1 * 0.5;
    wires += `<path d="M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}" fill="none" stroke="#93c5fd" stroke-width="2.2"/>`;

    let cY = curY + (b.blockH - b.childrenH) / 2;
    for (const c of b.children) {
      const bx2 = branchX + branchW;
      const by2 = bY + b.h / 2;
      const cxEnd = childX;
      const cyEnd = cY + c.h / 2;
      const ccx1 = bx2 + gap2 * 0.5;
      const ccx2 = cxEnd - gap2 * 0.5;
      wires += `<path d="M ${bx2} ${by2} C ${ccx1} ${by2}, ${ccx2} ${cyEnd}, ${cxEnd} ${cyEnd}" fill="none" stroke="#bfdbfe" stroke-width="1.6"/>`;
      nodes += `<rect x="${childX}" y="${cY}" width="${childW}" height="${c.h}" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2"/>`;
      c.lines.forEach((ln, li) => {
        const ty = cY + 21 + li * 17;
        nodes += `<text x="${childX + 14}" y="${ty}" fill="#334155" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="13" font-weight="600">${escapeHtml(ln)}</text>`;
      });
      cY += c.h + childGap;
    }

    nodes += `<rect x="${branchX}" y="${bY}" width="${branchW}" height="${b.h}" rx="10" fill="#ffffff" stroke="#60a5fa" stroke-width="1.6"/>`;
    b.lines.forEach((ln, li) => {
      const ty = bY + 22 + li * 18;
      nodes += `<text x="${branchX + 14}" y="${ty}" fill="#0f172a" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="13.5" font-weight="700">${escapeHtml(ln)}</text>`;
    });

    curY += b.blockH + branchGap;
  }

  nodes += `<rect x="${rootX}" y="${rootY}" width="${rootW}" height="${rootH}" rx="14" fill="#1d4ed8"/>`;
  rootLines.forEach((ln, li) => {
    const ty = rootY + 25 + li * 20;
    nodes += `<text x="${rootX + 16}" y="${ty}" fill="#ffffff" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="14.5" font-weight="800">${escapeHtml(ln)}</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}"><rect width="100%" height="100%" fill="#f8fbff"/>${wires}${nodes}</svg>`;
}

function openMindMap(item) {
  const center = String(item.payload?.center || item.title || 'Concept Map');
  const branches = Array.isArray(item.payload?.branches) ? item.payload.branches : [];
  const totalChildren = branches.reduce((sum, b) => sum + (b.children?.length || 0), 0);
  const expanded = new Set(branches.map((_, i) => i));
  let zoom = 1;
  let selectedText = center;
  let selectedId = 'root';

  openModal({
    title: item.title,
    size: 'xl',
    body: `
      <div class="mm-shell">
        <div class="mm-toolbar">
          <span class="mm-meta">${branches.length} main branches &middot; ${totalChildren} subtopics &middot; Click any branch to expand or collapse</span>
          <div class="mm-controls">
            <button type="button" class="btn btn--soft btn--sm" data-mm-expand>Expand all</button>
            <button type="button" class="btn btn--ghost btn--sm" data-mm-collapse>Collapse all</button>
            <button type="button" class="btn btn--ghost btn--sm" data-mm-zoom="-0.1" aria-label="Zoom out">&minus;</button>
            <span class="mm-zoom-label" id="mmZoomLabel">100%</span>
            <button type="button" class="btn btn--ghost btn--sm" data-mm-zoom="0.1" aria-label="Zoom in">+</button>
            <button type="button" class="btn btn--ghost btn--sm" data-mm-reset>Reset</button>
          </div>
        </div>

        <div class="mm-viewport" id="mmViewport">
          <div class="mm-stage" id="mmStage">
            <svg class="mm-wires" id="mmWires" aria-hidden="true"></svg>
            <div class="mm-tree" id="mmTree"></div>
          </div>
        </div>

        <div class="mm-inspector">
          <span class="mm-inspector__text" id="mmInspectorText">${renderMathHtml(center)}</span>
          <button type="button" class="btn btn--ghost btn--sm" data-mm-copy>${icon('copy', 14)}Copy node</button>
        </div>
      </div>`,
    footer: `
      <button type="button" class="btn btn--soft" data-mm-download>${icon('download', 16)}Download SVG</button>
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el, modal) => {
      const stage = $('#mmStage', el);
      const tree = $('#mmTree', el);
      const wires = $('#mmWires', el);
      const zoomLabel = $('#mmZoomLabel', el);
      const inspector = $('#mmInspectorText', el);

      const drawWires = () => {
        const treeRect = tree.getBoundingClientRect();
        if (!treeRect.width || !treeRect.height) return;
        const w = Math.ceil(tree.scrollWidth);
        const h = Math.ceil(tree.scrollHeight);
        wires.setAttribute('viewBox', `0 0 ${w} ${h}`);
        wires.style.width = `${w}px`;
        wires.style.height = `${h}px`;

        const stageRect = stage.getBoundingClientRect();
        const rel = (node) => {
          const r = node.getBoundingClientRect();
          return {
            left: (r.left - stageRect.left) / zoom,
            right: (r.right - stageRect.left) / zoom,
            cy: (r.top + r.height / 2 - stageRect.top) / zoom,
          };
        };

        const rootNode = $('[data-node-id="root"]', tree);
        if (!rootNode) return;
        const rootPos = rel(rootNode);
        const paths = [];

        branches.forEach((b, bi) => {
          const bNode = $(`[data-node-id="b-${bi}"]`, tree);
          if (!bNode) return;
          const bPos = rel(bNode);
          const dx = Math.max(24, (bPos.left - rootPos.right) * 0.5);
          const branchActive = selectedId === `b-${bi}` || selectedId.startsWith(`c-${bi}-`);
          paths.push(
            `<path class="mm-wire ${branchActive ? 'is-active' : ''}" d="M ${rootPos.right} ${rootPos.cy} C ${rootPos.right + dx} ${rootPos.cy}, ${bPos.left - dx} ${bPos.cy}, ${bPos.left} ${bPos.cy}" />`,
          );

          if (expanded.has(bi)) {
            (b.children || []).forEach((_, ci) => {
              const cNode = $(`[data-node-id="c-${bi}-${ci}"]`, tree);
              if (!cNode) return;
              const cPos = rel(cNode);
              const cdx = Math.max(22, (cPos.left - bPos.right) * 0.5);
              const childActive = selectedId === `c-${bi}-${ci}` || selectedId === `b-${bi}`;
              paths.push(
                `<path class="mm-wire mm-wire--child ${childActive ? 'is-active' : ''}" d="M ${bPos.right} ${bPos.cy} C ${bPos.right + cdx} ${bPos.cy}, ${cPos.left - cdx} ${cPos.cy}, ${cPos.left} ${cPos.cy}" />`,
              );
            });
          }
        });
        wires.innerHTML = paths.join('');
      };

      const renderTree = () => {
        tree.innerHTML = `
          <button type="button" class="mm-root-node ${selectedId === 'root' ? 'is-selected' : ''}" data-node-id="root" data-label="${escapeHtml(center)}">
            ${renderMathHtml(center)}
          </button>
          <div class="mm-branches">
            ${
              branches.length
                ? branches
                    .map((b, bi) => {
                      const isOpen = expanded.has(bi);
                      const children = Array.isArray(b.children) ? b.children : [];
                      return `
                        <div class="mm-branch-row">
                          <button type="button" class="mm-branch-node ${selectedId === `b-${bi}` ? 'is-selected' : ''}" data-node-id="b-${bi}" data-branch="${bi}" data-label="${escapeHtml(b.label)}" aria-expanded="${isOpen}">
                            <span>${renderMathHtml(b.label)}</span>
                            ${
                              children.length
                                ? `<span class="mm-branch-count"><span>${children.length}</span><span class="mm-branch-chev">${icon('chevronRight', 14)}</span></span>`
                                : ''
                            }
                          </button>
                          <div class="mm-children" ${isOpen && children.length ? '' : 'hidden'}>
                            ${children
                              .map(
                                (c, ci) => `
                                  <button type="button" class="mm-child-node ${selectedId === `c-${bi}-${ci}` ? 'is-selected' : ''}" data-node-id="c-${bi}-${ci}" data-parent-branch="${bi}" data-label="${escapeHtml(c)}">
                                    ${renderMathHtml(c)}
                                  </button>`,
                              )
                              .join('')}
                          </div>
                        </div>`;
                    })
                    .join('')
                : '<p class="muted">No concept branches were returned for this document.</p>'
            }
          </div>`;

        stage.style.transform = `scale(${zoom})`;
        zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
        inspector.innerHTML = renderMathHtml(selectedText);
        requestAnimationFrame(drawWires);
      };

      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => requestAnimationFrame(drawWires)) : null;
      ro?.observe(tree);
      modal.whenClosed.then(() => ro?.disconnect());

      tree.addEventListener('click', (event) => {
        const branchBtn = event.target.closest('[data-branch]');
        if (branchBtn) {
          const idx = Number(branchBtn.dataset.branch);
          if (expanded.has(idx)) expanded.delete(idx);
          else expanded.add(idx);
          selectedId = branchBtn.dataset.nodeId;
          selectedText = branchBtn.dataset.label || center;
          renderTree();
          return;
        }
        const nodeBtn = event.target.closest('[data-node-id]');
        if (nodeBtn) {
          selectedId = nodeBtn.dataset.nodeId;
          const parentIdx = nodeBtn.dataset.parentBranch;
          const prefix = parentIdx !== undefined && branches[parentIdx] ? `${branches[parentIdx].label} -> ` : '';
          selectedText = `${prefix}${nodeBtn.dataset.label || center}`;
          renderTree();
        }
      });

      $('[data-mm-expand]', el).addEventListener('click', () => {
        branches.forEach((_, i) => expanded.add(i));
        renderTree();
      });
      $('[data-mm-collapse]', el).addEventListener('click', () => {
        expanded.clear();
        renderTree();
      });
      $$('[data-mm-zoom]', el).forEach((btn) =>
        btn.addEventListener('click', () => {
          zoom = Math.min(1.35, Math.max(0.65, Number((zoom + Number(btn.dataset.mmZoom)).toFixed(2))));
          renderTree();
        }),
      );
      $('[data-mm-reset]', el).addEventListener('click', () => {
        zoom = 1;
        branches.forEach((_, i) => expanded.add(i));
        selectedId = 'root';
        selectedText = center;
        renderTree();
      });
      $('[data-mm-copy]', el).addEventListener('click', () => copyText(selectedText));
      $('[data-mm-download]', el).addEventListener('click', () => {
        const svg = buildStandaloneMindMapSvg(center, branches);
        download(`${safeName(item.title)}.svg`, svg, 'image/svg+xml');
      });

      renderTree();
    },
  });
}

/* -------------------------------- Slides ------------------------------- */
function openSlides(item) {
  const { slides } = item.payload;
  let index = 0;
  openModal({
    title: item.title,
    size: 'lg',
    body: '<div class="slide" aria-live="polite"></div>',
    footer: `
      <span class="slide-count muted small"></span>
      <button type="button" class="btn btn--ghost" data-prev>${icon('chevronLeft', 18)}Previous</button>
      <button type="button" class="btn btn--primary" data-next>Next${icon('chevronRight', 18)}</button>`,
    onMount: (el, modal) => {
      const render = () => {
        const s = slides[index];
        $('.slide', el).innerHTML = `<h3 class="slide__title">${renderMathHtml(s.title)}</h3><ul class="slide__list">${s.bullets.map((b) => `<li>${renderMathHtml(b)}</li>`).join('')}</ul>`;
        $('.slide-count', el).textContent = `Slide ${index + 1} of ${slides.length}`;
        $('[data-prev]', el).disabled = index === 0;
        $('[data-next]', el).disabled = index === slides.length - 1;
      };
      const go = (d) => {
        index = Math.min(slides.length - 1, Math.max(0, index + d));
        render();
      };
      const onKey = (e) => {
        if (e.key === 'ArrowRight') go(1);
        if (e.key === 'ArrowLeft') go(-1);
      };
      $('[data-prev]', el).addEventListener('click', () => go(-1));
      $('[data-next]', el).addEventListener('click', () => go(1));
      document.addEventListener('keydown', onKey);
      modal.whenClosed.then(() => document.removeEventListener('keydown', onKey));
      render();
    },
  });
}

function speechLangCode(language) {
  if (language === 'Kannada') return 'kn-IN';
  if (language === 'Hindi') return 'hi-IN';
  return 'en-US';
}

/* -------------------------------- Audio -------------------------------- */
function openAudio(item) {
  const lines = Array.isArray(item.payload?.script) ? item.payload.script : [];
  const audioFormat = item.payload?.format || '';
  const audioLanguage = item.payload?.language || 'English';
  const audioLength = item.payload?.length || '';
  const metaTags = [audioFormat, audioLanguage, audioLength && audioLength !== 'Default' ? audioLength : ''].filter(Boolean).join(' · ');
  const supported = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
  const scriptText = lines.map((l, idx) => `${idx + 1}. ${l}`).join('\n\n');
  const fullNarration = lines.join(' ');
  const activeEngineLabel = (item.payload?.provider || getAiProvider()) === 'weiss' ? 'MINDORA AI' : 'Gemini AI';

  let cachedWavBlob = null;
  let cachedWavVoice = null;
  let cachedObjectUrl = null;
  let backendTtsUnavailable = false;

  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <div class="audio-toolbar">
        <p class="muted small">${icon('audio', 15)} <span>Play live in your browser or generate a downloadable WAV audio file (${escapeHtml(activeEngineLabel)}${metaTags ? ` · ${escapeHtml(metaTags)}` : ''}).</span></p>
        <label class="audio-voice">
          <span>Voice</span>
          <select id="audioVoiceSelect">
            <option value="Kore" selected>Kore (Clear)</option>
            <option value="Puck">Puck (Bright)</option>
            <option value="Charon">Charon (Deep)</option>
            <option value="Fenrir">Fenrir (Warm)</option>
            <option value="Zephyr">Zephyr (Calm)</option>
          </select>
        </label>
      </div>
      <div class="audio-player-box" id="audioPlayerBox" hidden>
        <span class="muted small" id="audioPlayerLabel">Generated WAV Audio</span>
        <audio id="audioEl" controls></audio>
      </div>
      <ol class="script">${lines.map((l, i) => `<li data-line="${i}">${renderMathHtml(l)}</li>`).join('')}</ol>`,
    footer: `
      <button type="button" class="btn btn--primary" data-play ${lines.length ? '' : 'disabled'}>${icon('play', 16)}Play</button>
      <button type="button" class="btn btn--soft" data-pause disabled>${icon('pause', 16)}Pause</button>
      <button type="button" class="btn btn--ghost" data-stop disabled>${icon('stop', 16)}Stop</button>
      <button type="button" class="btn btn--soft" data-download-wav ${lines.length ? '' : 'disabled'}>${icon('download', 16)}Download Audio (.wav)</button>
      <button type="button" class="btn btn--ghost" data-download-txt ${lines.length ? '' : 'disabled'}>${icon('file', 16)}Script (.txt)</button>
      <button type="button" class="btn btn--ghost" data-close>Close</button>`,
    onMount: (el, modal) => {
      const voiceSelect = $('#audioVoiceSelect', el);
      const playerBox = $('#audioPlayerBox', el);
      const playerLabel = $('#audioPlayerLabel', el);
      const audioEl = $('#audioEl', el);
      const wavBtn = $('[data-download-wav]', el);
      const playBtn = $('[data-play]', el);
      const pauseBtn = $('[data-pause]', el);
      const stopBtn = $('[data-stop]', el);

      const synth = supported ? window.speechSynthesis : null;
      let token = 0;
      let paused = false;
      let mode = 'none'; // 'none' | 'wav' | 'speech'
      let speechDelayTimer = 0;
      let speechKeepaliveTimer = 0;

      const mark = (i) => $$('.script li', el).forEach((li, n) => li.classList.toggle('is-speaking', n === i));
      const setButtons = (playing) => {
        playBtn.disabled = playing && !paused;
        pauseBtn.disabled = !playing;
        stopBtn.disabled = !playing;
        pauseBtn.innerHTML = paused ? `${icon('play', 16)}Resume` : `${icon('pause', 16)}Pause`;
      };

      const ensureWavForVoice = async (chosenVoice) => {
        if (cachedWavBlob && cachedWavVoice === chosenVoice && cachedObjectUrl) {
          return { blob: cachedWavBlob, url: cachedObjectUrl };
        }
        const res = await api.generateSpeech({
          text: equationToSpokenText(fullNarration),
          voice: chosenVoice,
          style: audioFormat,
          language: audioLanguage,
        });
        if (!res?.audioBase64) throw new Error('Audio synthesis returned no audio data.');
        const blob = base64ToBlob(res.audioBase64, res.mimeType || 'audio/wav');
        if (cachedObjectUrl) URL.revokeObjectURL(cachedObjectUrl);
        cachedWavBlob = blob;
        cachedWavVoice = chosenVoice;
        cachedObjectUrl = URL.createObjectURL(blob);
        audioEl.src = cachedObjectUrl;
        playerLabel.textContent = `Audio ready (${res.provider === 'weiss' ? 'MINDORA AI' : 'Gemini TTS'} · ${res.voice || chosenVoice})`;
        playerBox.hidden = false;
        return { blob, url: cachedObjectUrl };
      };

      $('[data-download-txt]', el).addEventListener('click', () => {
        download(`${safeName(item.title)}-script.txt`, `${item.title}\n\n${scriptText}\n`, 'text/plain');
      });

      wavBtn.addEventListener('click', async () => {
        const chosenVoice = voiceSelect.value || 'Kore';
        if (cachedWavBlob && cachedWavVoice === chosenVoice) {
          download(`${safeName(item.title)}.wav`, cachedWavBlob, 'audio/wav');
          return;
        }
        wavBtn.disabled = true;
        wavBtn.innerHTML = `${icon('audio', 16)}Generating WAV...`;
        try {
          const { blob } = await ensureWavForVoice(chosenVoice);
          backendTtsUnavailable = false;
          download(`${safeName(item.title)}.wav`, blob, 'audio/wav');
          toast('Audio (.wav) ready and downloaded');
        } catch (err) {
          toast(err.message || 'Could not generate downloadable audio.', { type: 'error' });
        } finally {
          wavBtn.disabled = false;
          wavBtn.innerHTML = `${icon('download', 16)}Download Audio (.wav)`;
        }
      });

      const stop = () => {
        token += 1;
        paused = false;
        mode = 'none';
        clearTimeout(speechDelayTimer);
        clearInterval(speechKeepaliveTimer);
        try {
          if (synth && (synth.speaking || synth.pending)) synth.cancel();
        } catch {
          /* ignore */
        }
        try {
          audioEl.pause();
          audioEl.currentTime = 0;
        } catch {
          /* ignore */
        }
        mark(-1);
        setButtons(false);
      };

      const speakLineChunks = (lineIdx, chunks, chunkIdx, mine) => {
        if (!synth || mine !== token) return;
        if (chunkIdx >= chunks.length) {
          speakLine(lineIdx + 1, mine);
          return;
        }
        const u = new window.SpeechSynthesisUtterance(chunks[chunkIdx]);
        u.lang = speechLangCode(audioLanguage);
        u.onstart = () => mark(lineIdx);
        u.onend = () => speakLineChunks(lineIdx, chunks, chunkIdx + 1, mine);
        u.onerror = () => mine === token && speakLineChunks(lineIdx, chunks, chunkIdx + 1, mine);
        synth.speak(u);
      };

      const speakLine = (i, mine) => {
        if (!synth || mine !== token) return;
        if (i >= lines.length) {
          stop();
          return;
        }
        const chunks = splitSpeechChunks(equationToSpokenText(lines[i]));
        if (!chunks.length) {
          speakLine(i + 1, mine);
          return;
        }
        mark(i);
        speakLineChunks(i, chunks, 0, mine);
      };

      audioEl.addEventListener('ended', () => {
        if (mode === 'wav') stop();
      });

      playBtn.addEventListener('click', async () => {
        if (paused) {
          paused = false;
          if (mode === 'wav') {
            audioEl.play().catch(() => {});
          } else if (synth) {
            synth.resume();
          }
          setButtons(true);
          return;
        }

        // Preserve browser speech activation synchronously inside user click handler
        try {
          synth?.resume();
        } catch {
          /* ignore */
        }

        stop();
        const mine = ++token;
        const chosenVoice = voiceSelect.value || 'Kore';

        // Prefer generated WAV audio first so playback is reliable and crisp
        if (!backendTtsUnavailable) {
          playBtn.disabled = true;
          try {
            await ensureWavForVoice(chosenVoice);
            if (mine !== token) return;
            mode = 'wav';
            setButtons(true);
            await audioEl.play();
            return;
          } catch {
            backendTtsUnavailable = true;
          }
        }

        if (mine !== token) return;
        if (synth) {
          mode = 'speech';
          setButtons(true);
          clearInterval(speechKeepaliveTimer);
          speechKeepaliveTimer = setInterval(() => {
            if (mine === token && !paused && synth.paused) {
              try {
                synth.resume();
              } catch {
                /* ignore */
              }
            }
          }, 5000);
          const delay = synth.speaking || synth.pending ? 45 : 0;
          speechDelayTimer = setTimeout(() => {
            if (mine === token) speakLine(0, mine);
          }, delay);
        } else {
          setButtons(false);
          toast('Speech playback is not available in this browser.', { type: 'error' });
        }
      });

      pauseBtn.addEventListener('click', () => {
        paused = !paused;
        if (mode === 'wav') {
          if (paused) audioEl.pause();
          else audioEl.play().catch(() => {});
        } else if (synth) {
          if (paused) synth.pause();
          else synth.resume();
        }
        setButtons(true);
      });

      stopBtn.addEventListener('click', stop);
      modal.whenClosed.then(() => {
        stop();
        if (cachedObjectUrl) URL.revokeObjectURL(cachedObjectUrl);
      });
    },
  });
}

/* --------------------- HD 16:9 Animated Video Overview ----------------- */
function canvasWrapText(ctx, text, maxWidth) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let line = '';
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const safeW = Math.max(0, Number(w) || 0);
  const safeH = Math.max(0, Number(h) || 0);
  if (safeW < 0.5 || safeH < 0.5) {
    ctx.beginPath();
    return;
  }
  const radius = Math.max(0, Math.min(Number(r) || 0, safeW / 2, safeH / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + safeW, y, x + safeW, y + safeH, radius);
  ctx.arcTo(x + safeW, y + safeH, x, y + safeH, radius);
  ctx.arcTo(x, y + safeH, x, y, radius);
  ctx.arcTo(x, y, x + safeW, y, radius);
  ctx.closePath();
}

function easeOutCubic(t) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  return 1 - (1 - clamped) ** 3;
}

function normalizeVideoScene(rawScene, index = 0) {
  const title = String(rawScene?.title || `Scene ${index + 1}`).trim();
  const narration = String(rawScene?.narration || '').trim();
  const visualCue = String(rawScene?.visualCue || '').trim();
  let keyPoints = [];
  if (Array.isArray(rawScene?.keyPoints)) {
    keyPoints = rawScene.keyPoints.map((p) => String(p ?? '').trim()).filter(Boolean);
  } else if (typeof rawScene?.keyPoints === 'string' && rawScene.keyPoints.trim()) {
    keyPoints = rawScene.keyPoints
      .split(/[;\n•]+/)
      .map((p) => p.trim())
      .filter(Boolean);
  }
  if (!keyPoints.length && narration) {
    keyPoints = narration
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3);
  }
  return { title, narration, visualCue, keyPoints };
}

function renderVideoFrame(ctx, { deckTitle, scenes, sceneIndex, progress, showCaptions, engineLabel }) {
  const W = 1280;
  const H = 720;
  const scene = normalizeVideoScene(scenes[sceneIndex], sceneIndex);
  const safeDeckTitle = String(deckTitle || scene.title || 'Study Overview');
  const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;

  // 1. Crisp deep-slate/cobalt backdrop + subtle architectural blueprint grid
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#09142b');
  bg.addColorStop(0.55, '#0f234c');
  bg.addColorStop(1, '#102d63');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(940, 210, 20, 940, 210, 420);
  glow.addColorStop(0, 'rgba(59, 130, 246, 0.28)');
  glow.addColorStop(1, 'rgba(59, 130, 246, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  for (let gx = 40; gx < W; gx += 48) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, H);
    ctx.stroke();
  }
  for (let gy = 40; gy < H; gy += 48) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(W, gy);
    ctx.stroke();
  }

  // 2. Top metadata bar
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  drawRoundedRect(ctx, 56, 36, W - 112, 44, 10);
  ctx.fill();

  ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#93c5fd';
  ctx.fillText(`SCENE ${String(sceneIndex + 1).padStart(2, '0')} / ${String(Math.max(1, scenes.length)).padStart(2, '0')}`, 78, 63);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
  ctx.font = '600 14px "Plus Jakarta Sans", system-ui, sans-serif';
  const headerRight = `${safeDeckTitle}  ·  ${engineLabel}`;
  const rw = ctx.measureText(headerRight).width;
  ctx.fillText(headerRight, Math.max(240, W - 78 - rw), 63);

  // 3. Left content panel (animated slide title + staggered key points, immediately visible at p=0)
  const entryT = easeOutCubic(Math.min(1, 0.25 + p * 3.8));
  const slideOffset = (1 - entryT) * 18;

  ctx.save();
  ctx.globalAlpha = entryT;
  ctx.font = '800 38px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  const titleLines = canvasWrapText(ctx, scene.title || safeDeckTitle, 640).slice(0, 2);
  titleLines.forEach((ln, li) => {
    ctx.fillText(ln, 64, 152 + slideOffset + li * 46);
  });

  // Animated blue rule below headline
  const ruleY = 152 + titleLines.length * 46 + 10;
  ctx.fillStyle = '#3b82f6';
  drawRoundedRect(ctx, 64, ruleY, Math.max(24, 92 * entryT), 5, 3);
  ctx.fill();
  ctx.restore();

  const points = scene.keyPoints.slice(0, 4);
  let py = ruleY + 40;
  points.forEach((pt, idx) => {
    const startAt = idx * 0.14;
    const ptAnim = easeOutCubic(Math.max(0.18, (p - startAt) / 0.24));
    ctx.save();
    ctx.globalAlpha = ptAnim;
    const dx = (1 - ptAnim) * 24;

    drawRoundedRect(ctx, 64 + dx, py, 640, 74, 14);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(147, 197, 253, 0.26)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Number badge
    drawRoundedRect(ctx, 82 + dx, py + 19, 36, 36, 10);
    ctx.fillStyle = '#2563eb';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 15px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(`0${idx + 1}`, 90 + dx, py + 43);

    ctx.fillStyle = '#f1f5f9';
    ctx.font = '600 19px "Plus Jakarta Sans", system-ui, sans-serif';
    const ptLines = canvasWrapText(ctx, pt, 540).slice(0, 2);
    ptLines.forEach((ln, li) => {
      ctx.fillText(ln, 134 + dx, py + (ptLines.length === 1 ? 44 : 33 + li * 24));
    });
    ctx.restore();
    py += 88;
  });

  // 4. Right column: Dynamic Visual Diagram Card
  const cardX = 744;
  const cardY = 114;
  const cardW = 472;
  const cardH = showCaptions ? 444 : 520;

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(191, 219, 254, 0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Diagram header
  ctx.fillStyle = '#1e3a8a';
  ctx.font = '800 13px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('VISUAL DIAGRAM', cardX + 24, cardY + 34);

  const diagCX = cardX + cardW / 2;
  const diagCY = cardY + (cardH - 96) / 2 + 12;
  const mode = sceneIndex % 4;

  if (mode === 0) {
    // Hub-and-spoke diagram
    const labels = points.length ? points : [scene.title || 'Core Concept'];
    labels.slice(0, 4).forEach((lbl, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, Math.min(4, labels.length));
      const nx = diagCX + Math.cos(ang) * 144;
      const ny = diagCY + Math.sin(ang) * 98;
      ctx.strokeStyle = '#93c5fd';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(diagCX, diagCY);
      ctx.lineTo(nx, ny);
      ctx.stroke();

      // Animated pulse dot traveling out
      const pulse = (p * 2 + i * 0.25) % 1;
      ctx.fillStyle = '#2563eb';
      ctx.beginPath();
      ctx.arc(diagCX + (nx - diagCX) * pulse, diagCY + (ny - diagCY) * pulse, 4.5, 0, Math.PI * 2);
      ctx.fill();

      const boxW = 160;
      const boxH = 44;
      drawRoundedRect(ctx, nx - boxW / 2, ny - boxH / 2, boxW, boxH, 10);
      ctx.fillStyle = '#eff6ff';
      ctx.fill();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#1e40af';
      ctx.font = '700 11.5px "Plus Jakarta Sans", system-ui, sans-serif';
      const spokeLines = canvasWrapText(ctx, lbl, boxW - 18).slice(0, 2);
      spokeLines.forEach((ln, li) => {
        const sw = ctx.measureText(ln).width;
        const baseY = spokeLines.length === 1 ? ny + 4 : ny - 3 + li * 14;
        ctx.fillText(ln, nx - sw / 2, baseY);
      });
    });

    drawRoundedRect(ctx, diagCX - 82, diagCY - 28, 164, 56, 14);
    ctx.fillStyle = '#1d4ed8';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 12.5px "Plus Jakarta Sans", system-ui, sans-serif';
    const rootLines = canvasWrapText(ctx, scene.title || safeDeckTitle, 144).slice(0, 2);
    rootLines.forEach((ln, li) => {
      const rw2 = ctx.measureText(ln).width;
      const ry = rootLines.length === 1 ? diagCY + 4 : diagCY - 3 + li * 15;
      ctx.fillText(ln, diagCX - rw2 / 2, ry);
    });
  } else if (mode === 1) {
    // Sequential Process Flow
    const steps = (points.length ? points : ['Input', 'Process', 'Outcome']).slice(0, 3);
    steps.forEach((st, i) => {
      const sy = cardY + 66 + i * 94;
      const active = p >= i * 0.25;
      drawRoundedRect(ctx, cardX + 44, sy, cardW - 88, 60, 12);
      ctx.fillStyle = active ? '#eff6ff' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = active ? '#2563eb' : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = active ? '#2563eb' : '#64748b';
      ctx.font = '800 13px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(`STEP 0${i + 1}`, cardX + 64, sy + 24);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
      const txt = st.length > 36 ? `${st.slice(0, 35)}…` : st;
      ctx.fillText(txt, cardX + 64, sy + 45);

      if (i < steps.length - 1) {
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(diagCX, sy + 60);
        ctx.lineTo(diagCX, sy + 94);
        ctx.stroke();
      }
    });
  } else if (mode === 2) {
    // Comparative Pillars
    const colW = (cardW - 80) / 2;
    [0, 1].forEach((col) => {
      const cx = cardX + 30 + col * (colW + 20);
      drawRoundedRect(ctx, cx, cardY + 64, colW, cardH - 170, 14);
      ctx.fillStyle = col === 0 ? '#eff6ff' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = col === 0 ? '#3b82f6' : '#94a3b8';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = col === 0 ? '#1d4ed8' : '#334155';
      ctx.font = '800 14px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(col === 0 ? 'CORE MECHANISM' : 'KEY IMPLICATION', cx + 16, cardY + 94);

      const sample = points[col] || points[0] || scene.title;
      ctx.fillStyle = '#1e293b';
      ctx.font = '600 14px "Plus Jakarta Sans", system-ui, sans-serif';
      canvasWrapText(ctx, sample, colW - 32).slice(0, 4).forEach((ln, li) => {
        ctx.fillText(ln, cx + 16, cardY + 128 + li * 22);
      });
    });
  } else {
    // Layered Concept Architecture Bars
    const layers = (points.length ? points : [scene.title]).slice(0, 4);
    layers.forEach((ly, i) => {
      const bw = (cardW - 72) * (0.72 + (i % 2) * 0.24);
      const bx = diagCX - bw / 2;
      const by = cardY + 64 + i * 64;
      const fillRatio = Math.min(1, Math.max(0.2, p * 1.4 - i * 0.15));
      drawRoundedRect(ctx, bx, by, bw, 46, 12);
      ctx.fillStyle = '#eff6ff';
      ctx.fill();
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawRoundedRect(ctx, bx, by, bw * fillRatio, 46, 12);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.14)';
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
      const txt = ly.length > 34 ? `${ly.slice(0, 33)}…` : ly;
      ctx.fillText(txt, bx + 16, by + 28);
    });
  }

  // Visual cue footer strip inside diagram card
  const cueBoxY = cardY + cardH - 86;
  drawRoundedRect(ctx, cardX + 20, cueBoxY, cardW - 40, 68, 12);
  ctx.fillStyle = '#eff6ff';
  ctx.fill();
  ctx.fillStyle = '#1e3a8a';
  ctx.font = '600 13px "Plus Jakarta Sans", system-ui, sans-serif';
  const cueLines = canvasWrapText(ctx, scene.visualCue || `Visual summary of ${scene.title}`, cardW - 72).slice(0, 2);
  cueLines.forEach((ln, li) => {
    ctx.fillText(ln, cardX + 34, cueBoxY + 26 + li * 20);
  });

  // 5. Measured dark scrim caption bar (up to 3 full lines so narration is never clipped mid-sentence)
  if (showCaptions && scene.narration) {
    drawRoundedRect(ctx, 56, H - 128, W - 112, 100, 14);
    ctx.fillStyle = 'rgba(9, 14, 28, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 16.5px "Plus Jakarta Sans", system-ui, sans-serif';
    const capLines = canvasWrapText(ctx, scene.narration, W - 168).slice(0, 3);
    const lineH = 24;
    const totalTextH = (capLines.length - 1) * lineH;
    const startY = H - 78 - totalTextH / 2 + 5;
    capLines.forEach((ln, li) => {
      const lw = ctx.measureText(ln).width;
      ctx.fillText(ln, (W - lw) / 2, startY + li * lineH);
    });
  }
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function splitSpeechChunks(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const raw = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks = [];
  for (const part of raw) {
    if (part.length <= 130) {
      chunks.push(part);
    } else {
      const words = part.split(' ');
      let cur = '';
      for (const w of words) {
        if (cur && cur.length + 1 + w.length > 130) {
          chunks.push(cur);
          cur = w;
        } else {
          cur = cur ? `${cur} ${w}` : w;
        }
      }
      if (cur) chunks.push(cur);
    }
  }
  return chunks;
}

function openVideo(item) {
  const { title, durationLabel } = item.payload || {};
  const rawScenes = Array.isArray(item.payload?.scenes) ? item.payload.scenes : [];
  const scenes = rawScenes.map((s, idx) => normalizeVideoScene(s, idx));
  const canvasScenes = scenes.map((sc) => ({
    title: formatMathForCanvas(sc.title),
    narration: formatMathForCanvas(sc.narration),
    visualCue: formatMathForCanvas(sc.visualCue),
    keyPoints: (sc.keyPoints || []).map((pt) => formatMathForCanvas(pt)),
  }));
  const supportedSpeech = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
  const supportedAudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  const supportedRecord = typeof window.MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  const engineLabel = (item.payload?.provider || getAiProvider()) === 'weiss' ? 'MINDORA AI' : 'Gemini AI';

  let index = 0;
  let playing = false;
  let showCaptions = true;
  let speed = 1;
  let sceneProgress = 0;
  let token = 0;
  let rafId = 0;
  let fallbackTimer = 0;
  let speechTimer = 0;
  let speechKeepaliveTimer = 0;
  let liveAudioCtx = null;
  let activeSourceNode = null;
  let modalClosed = false;
  let exporting = false;
  let ttsBackendUnavailable = false;
  const sceneAudioCache = new Map();

  const getSceneAudioBuffer = (sceneIdx) => {
    if (ttsBackendUnavailable) return Promise.resolve(null);
    if (sceneAudioCache.has(sceneIdx)) return sceneAudioCache.get(sceneIdx);
    const sc = scenes[sceneIdx];
    const spoken = equationToSpokenText(`${sc?.title || ''}. ${sc?.narration || ''}`);
    if (!spoken) {
      const emptyP = Promise.resolve(null);
      sceneAudioCache.set(sceneIdx, emptyP);
      return emptyP;
    }
    const reqP = api
      .generateSpeech({
        text: spoken,
        voice: 'Kore',
        style: item.payload?.format || '',
        language: item.payload?.language || 'English',
      })
      .then((res) => (res?.audioBase64 ? base64ToArrayBuffer(res.audioBase64) : null))
      .catch(() => {
        ttsBackendUnavailable = true;
        sceneAudioCache.set(sceneIdx, Promise.resolve(null));
        return null;
      });
    sceneAudioCache.set(sceneIdx, reqP);
    return reqP;
  };

  openModal({
    title: item.title,
    size: 'xl',
    body: `
      <div class="video-player">
        <div class="video-cinema">
          <div class="video-canvas-wrap">
            <canvas class="video-canvas" id="videoCanvas" width="1280" height="720" aria-label="Animated video presentation"></canvas>
          </div>
          <div class="video-controls">
            <div class="video-scrubber" id="videoScrubber" role="slider" aria-label="Video timeline" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
              <div class="video-scrubber__fill" id="videoScrubFill"></div>
            </div>
            <div class="video-controls__row">
              <div class="video-controls__group">
                <button type="button" class="video-ctrl-btn video-ctrl-btn--primary" data-play ${scenes.length ? '' : 'disabled'}>${icon('play', 15)}<span>Play</span></button>
                <button type="button" class="video-ctrl-btn" data-prev>${icon('chevronLeft', 15)}<span>Prev</span></button>
                <button type="button" class="video-ctrl-btn" data-next><span>Next</span>${icon('chevronRight', 15)}</button>
                <span class="video-time" id="videoTimeLabel">Scene 1 / ${Math.max(1, scenes.length)}</span>
              </div>
              <div class="video-controls__group">
                <button type="button" class="video-ctrl-btn" data-speed>1x</button>
                <button type="button" class="video-ctrl-btn" data-captions>Captions: On</button>
                <button type="button" class="video-ctrl-btn" data-export-video ${supportedRecord && scenes.length ? '' : 'disabled'}>${icon('download', 15)}<span>Download Video (.webm)</span></button>
              </div>
            </div>
          </div>
        </div>
        <div class="video-timeline" id="videoTimeline"></div>
        <div class="video-notes" id="videoNotes"></div>
      </div>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Close</button>`,
    onMount: (el, modal) => {
      const canvas = $('#videoCanvas', el);
      const ctx = canvas.getContext('2d');
      const scrubFill = $('#videoScrubFill', el);
      const scrubber = $('#videoScrubber', el);
      const timeLabel = $('#videoTimeLabel', el);
      const playBtn = $('[data-play]', el);
      const prevBtn = $('[data-prev]', el);
      const nextBtn = $('[data-next]', el);
      const speedBtn = $('[data-speed]', el);
      const captionsBtn = $('[data-captions]', el);
      const exportBtn = $('[data-export-video]', el);
      const synth = supportedSpeech ? window.speechSynthesis : null;

      const sceneDurationMs = (s) => {
        const words = String(s?.narration || '').split(/\s+/).filter(Boolean).length;
        return Math.max(5000, Math.min(16000, words * 420)) / speed;
      };

      const drawCurrent = () => {
        if (!scenes.length) {
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, 1280, 720);
          return;
        }
        try {
          renderVideoFrame(ctx, {
            deckTitle: formatMathForCanvas(title || item.title),
            scenes: canvasScenes,
            sceneIndex: index,
            progress: playing ? sceneProgress : 1,
            showCaptions,
            engineLabel,
          });
        } catch (err) {
          console.error('[WEISS Video] frame render error:', err);
        }
        const overallPct = ((index + (playing ? sceneProgress : 1)) / Math.max(1, scenes.length)) * 100;
        scrubFill.style.width = `${Math.min(100, overallPct)}%`;
        scrubber.setAttribute('aria-valuenow', String(Math.round(overallPct)));
      };

      const renderMeta = (statusSuffix = '') => {
        const s = scenes[index];
        const baseLabel = `Scene ${index + 1} / ${Math.max(1, scenes.length)}${durationLabel ? ` · ${durationLabel}` : ''}`;
        timeLabel.textContent = statusSuffix ? `${baseLabel} · ${statusSuffix}` : baseLabel;
        playBtn.innerHTML = playing ? `${icon('pause', 15)}<span>Pause</span>` : `${icon('play', 15)}<span>Play</span>`;
        prevBtn.disabled = index === 0;
        nextBtn.disabled = index >= scenes.length - 1;
        captionsBtn.textContent = `Captions: ${showCaptions ? 'On' : 'Off'}`;
        speedBtn.textContent = `${speed}x`;

        $('#videoTimeline', el).innerHTML = scenes
          .map(
            (sc, idx) => `
          <button type="button" class="video-dot ${idx === index ? 'is-active' : ''}" data-scene="${idx}" title="${escapeHtml(formatMathForCanvas(sc.title))}">
            <span>${idx + 1}. ${renderMathHtml(sc.title)}</span>
          </button>`,
          )
          .join('');

        $('#videoNotes', el).innerHTML = s
          ? `<span class="video-notes__cue">Visual direction: ${renderMathHtml(s.visualCue || s.title)}</span>
             <span class="video-notes__narration">${renderMathHtml(s.narration || '')}</span>`
          : '<span class="muted">No scenes generated.</span>';
        drawCurrent();
      };

      const clearTimers = () => {
        cancelAnimationFrame(rafId);
        clearInterval(fallbackTimer);
        clearTimeout(speechTimer);
        clearInterval(speechKeepaliveTimer);
        if (activeSourceNode) {
          try {
            activeSourceNode.onended = null;
            activeSourceNode.stop();
            activeSourceNode.disconnect();
          } catch {
            /* already stopped */
          }
          activeSourceNode = null;
        }
      };

      const stopPlayback = () => {
        token += 1;
        playing = false;
        clearTimers();
        try {
          if (synth && (synth.speaking || synth.pending)) synth.cancel();
        } catch {
          /* ignore */
        }
        renderMeta();
      };

      const advanceFromScene = (mine) => {
        if (mine !== token || !playing) return;
        if (index < scenes.length - 1) {
          playFrom(index + 1, mine);
        } else {
          stopPlayback();
        }
      };

      const startLoop = (mine, durationMs, autoAdvance = true) => {
        clearInterval(fallbackTimer);
        cancelAnimationFrame(rafId);
        const sceneStartWallTime = performance.now();

        const tick = () => {
          if (mine !== token || !playing) return;
          const now = performance.now();
          sceneProgress = Math.max(0, Math.min(1, (now - sceneStartWallTime) / Math.max(1500, durationMs)));
          drawCurrent();

          if (sceneProgress >= 1) {
            if (autoAdvance) {
              advanceFromScene(mine);
              return;
            }
          }
          rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
        fallbackTimer = setInterval(() => {
          if (mine !== token || !playing) {
            clearInterval(fallbackTimer);
            return;
          }
          tick();
        }, 100);
      };

      // Speaks sentence-by-sentence so Chromium never hits its 15-second utterance cutoff bug
      const speakFallbackChunks = (chunks, chunkIdx, mine) => {
        if (!synth || mine !== token || !playing || chunkIdx >= chunks.length) return;
        try {
          const u = new window.SpeechSynthesisUtterance(chunks[chunkIdx]);
          u.lang = speechLangCode(item.payload?.language || 'English');
          u.rate = speed;
          u.onend = () => {
            if (mine === token && playing) speakFallbackChunks(chunks, chunkIdx + 1, mine);
          };
          u.onerror = () => {
            if (mine === token && playing) speakFallbackChunks(chunks, chunkIdx + 1, mine);
          };
          synth.speak(u);
        } catch {
          /* ignore */
        }
      };

      const playFrom = async (startIndex, mine) => {
        if (mine !== token || modalClosed) return;
        if (startIndex >= scenes.length) {
          stopPlayback();
          return;
        }
        clearTimers();
        const hadSpeech = Boolean(synth && (synth.speaking || synth.pending));
        try {
          if (hadSpeech) synth.cancel();
        } catch {
          /* ignore */
        }

        index = startIndex;
        sceneProgress = 0;
        renderMeta(ttsBackendUnavailable ? '' : 'Loading voice...');

        // Prefetch next scene voiceover in background so scene switches stay seamless
        if (!ttsBackendUnavailable && startIndex + 1 < scenes.length) {
          getSceneAudioBuffer(startIndex + 1);
        }

        let decodedBuffer = null;
        if (supportedAudioCtx && !ttsBackendUnavailable) {
          try {
            if (!liveAudioCtx) {
              const AudioCtx = window.AudioContext || window.webkitAudioContext;
              liveAudioCtx = new AudioCtx();
            }
            if (liveAudioCtx.state === 'suspended') {
              await liveAudioCtx.resume();
            }
            const rawBuf = await getSceneAudioBuffer(startIndex);
            if (mine !== token || !playing || modalClosed) return;
            if (rawBuf) {
              decodedBuffer = await liveAudioCtx.decodeAudioData(rawBuf.slice(0));
            }
          } catch {
            decodedBuffer = null;
          }
        }

        if (mine !== token || !playing || modalClosed) return;

        if (decodedBuffer && liveAudioCtx) {
          const durationMs = Math.max(2000, (decodedBuffer.duration * 1000) / speed);
          renderMeta();
          const src = liveAudioCtx.createBufferSource();
          src.buffer = decodedBuffer;
          src.playbackRate.value = speed;
          src.connect(liveAudioCtx.destination);
          activeSourceNode = src;
          let handledEnd = false;
          src.onended = () => {
            if (handledEnd || mine !== token || !playing) return;
            handledEnd = true;
            advanceFromScene(mine);
          };
          // Safety autoAdvance slightly after audio end in case onended is delayed
          startLoop(mine, durationMs + 450, true);
          src.start(0);
          return;
        }

        // Fallback if backend TTS is unavailable: sentence-chunked Web Speech + deterministic timer
        const fallbackMs = sceneDurationMs(scenes[startIndex]);
        renderMeta();
        startLoop(mine, fallbackMs, true);
        if (synth) {
          const chunks = splitSpeechChunks(equationToSpokenText(`${scenes[startIndex].title}. ${scenes[startIndex].narration}`));
          if (chunks.length) {
            clearInterval(speechKeepaliveTimer);
            speechKeepaliveTimer = setInterval(() => {
              if (mine === token && playing && synth.paused) {
                try {
                  synth.resume();
                } catch {
                  /* ignore */
                }
              }
            }, 5000);
            speechTimer = setTimeout(() => {
              if (mine === token && playing) speakFallbackChunks(chunks, 0, mine);
            }, hadSpeech ? 60 : 10);
          }
        }
      };

      playBtn.addEventListener('click', () => {
        if (playing) {
          stopPlayback();
          return;
        }
        try {
          synth?.resume();
        } catch {
          /* ignore */
        }
        if (supportedAudioCtx && !liveAudioCtx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          liveAudioCtx = new AudioCtx();
          liveAudioCtx.resume().catch(() => {});
        }
        token += 1;
        playing = true;
        playFrom(index, token);
      });

      prevBtn.addEventListener('click', () => {
        stopPlayback();
        index = Math.max(0, index - 1);
        sceneProgress = 1;
        renderMeta();
      });

      nextBtn.addEventListener('click', () => {
        stopPlayback();
        index = Math.min(scenes.length - 1, index + 1);
        sceneProgress = 1;
        renderMeta();
      });

      speedBtn.addEventListener('click', () => {
        const speeds = [1, 1.25, 1.5];
        speed = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
        renderMeta();
        if (playing) {
          token += 1;
          playFrom(index, token);
        }
      });

      captionsBtn.addEventListener('click', () => {
        showCaptions = !showCaptions;
        renderMeta();
      });

      scrubber.addEventListener('click', (e) => {
        if (!scenes.length) return;
        const rect = scrubber.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
        const nextIndex = Math.floor(ratio * scenes.length);
        stopPlayback();
        index = nextIndex;
        sceneProgress = 1;
        renderMeta();
      });

      $('#videoTimeline', el).addEventListener('click', (e) => {
        const btn = e.target.closest('[data-scene]');
        if (!btn) return;
        stopPlayback();
        index = Number(btn.dataset.scene);
        sceneProgress = 1;
        renderMeta();
      });

      exportBtn.addEventListener('click', async () => {
        if (!supportedRecord || !scenes.length || exporting) return;
        exporting = true;
        stopPlayback();
        exportBtn.disabled = true;
        playBtn.disabled = true;
        if (ttsBackendUnavailable) {
          sceneAudioCache.clear();
          ttsBackendUnavailable = false;
        }

        let exportAudioCtx = null;
        let keepAliveOsc = null;
        let recorder = null;

        try {
          // 1. Synthesize & decode full voiceover for every scene
          const decodedBuffers = new Array(scenes.length).fill(null);
          if (supportedAudioCtx) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            exportAudioCtx = new AudioCtx();
            if (exportAudioCtx.state === 'suspended') {
              await exportAudioCtx.resume();
            }

            let doneCount = 0;
            const updatePrepLabel = () => {
              exportBtn.innerHTML = `${icon('audio', 15)}<span>Preparing audio ${doneCount}/${scenes.length}...</span>`;
            };
            updatePrepLabel();

            // Synthesize in pairs for fast turnaround without flooding
            for (let i = 0; i < scenes.length && !modalClosed; i += 2) {
              const pair = [i, i + 1].filter((idx) => idx < scenes.length);
              await Promise.all(
                pair.map(async (idx) => {
                  const raw = await getSceneAudioBuffer(idx);
                  if (raw && !modalClosed) {
                    try {
                      decodedBuffers[idx] = await exportAudioCtx.decodeAudioData(raw.slice(0));
                    } catch {
                      decodedBuffers[idx] = null;
                    }
                  }
                  doneCount += 1;
                  updatePrepLabel();
                }),
              );
            }
          }

          if (modalClosed) return;

          const hasAnyAudio = decodedBuffers.some(Boolean);
          const canvasStream = canvas.captureStream(30);
          const tracks = [...canvasStream.getVideoTracks()];
          let dest = null;

          if (exportAudioCtx && hasAnyAudio) {
            dest = exportAudioCtx.createMediaStreamDestination();
            // Silent keepalive keeps audio stream timestamps continuous across all scenes
            keepAliveOsc = exportAudioCtx.createOscillator();
            const silentGain = exportAudioCtx.createGain();
            silentGain.gain.value = 0;
            keepAliveOsc.connect(silentGain);
            silentGain.connect(dest);
            keepAliveOsc.start();
            tracks.push(...dest.stream.getAudioTracks());
          }

          const combinedStream = new MediaStream(tracks);
          const mimeCandidates = hasAnyAudio
            ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
            : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
          const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

          recorder = new MediaRecorder(combinedStream, {
            mimeType,
            videoBitsPerSecond: 3_000_000,
            audioBitsPerSecond: hasAnyAudio ? 128_000 : undefined,
          });
          const chunks = [];
          recorder.ondataavailable = (ev) => ev.data?.size && chunks.push(ev.data);
          const done = new Promise((resolve) => {
            recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
          });

          recorder.start(250);

          for (let si = 0; si < scenes.length && !modalClosed; si += 1) {
            index = si;
            exportBtn.innerHTML = `${icon('video', 15)}<span>Recording ${si + 1}/${scenes.length}...</span>`;
            const buf = decodedBuffers[si];
            const sceneMs = buf ? Math.max(2500, buf.duration * 1000) : Math.max(4000, sceneDurationMs(scenes[si]));

            let sceneSrc = null;
            if (buf && exportAudioCtx && dest) {
              sceneSrc = exportAudioCtx.createBufferSource();
              sceneSrc.buffer = buf;
              sceneSrc.connect(dest);
              sceneSrc.start();
            }

            const startT = performance.now();
            while (!modalClosed) {
              const elapsed = performance.now() - startT;
              const p = Math.min(1, elapsed / sceneMs);
              renderVideoFrame(ctx, {
                deckTitle: formatMathForCanvas(title || item.title),
                scenes: canvasScenes,
                sceneIndex: si,
                progress: p,
                showCaptions,
                engineLabel,
              });
              if (elapsed >= sceneMs) break;
              await new Promise((r) => setTimeout(r, 33));
            }
            if (sceneSrc) {
              try {
                sceneSrc.stop();
                sceneSrc.disconnect();
              } catch {
                /* ignore */
              }
            }
          }

          if (recorder.state !== 'inactive') recorder.stop();
          const webmBlob = await done;
          if (!modalClosed) {
            download(`${safeName(item.title)}.webm`, webmBlob, 'video/webm');
            toast(hasAnyAudio ? 'Full HD video with audio (.webm) exported' : 'Video (.webm) exported (no TTS audio available)');
          }
        } catch (err) {
          if (!modalClosed) {
            toast(err?.message || 'Could not export video.', { type: 'error' });
          }
        } finally {
          try {
            keepAliveOsc?.stop();
            keepAliveOsc?.disconnect();
          } catch {
            /* ignore */
          }
          try {
            await exportAudioCtx?.close();
          } catch {
            /* ignore */
          }
          exporting = false;
          if (!modalClosed) {
            exportBtn.disabled = false;
            playBtn.disabled = false;
            exportBtn.innerHTML = `${icon('download', 15)}<span>Download Video (.webm)</span>`;
            renderMeta();
          }
        }
      });

      modal.whenClosed.then(() => {
        modalClosed = true;
        stopPlayback();
        try {
          liveAudioCtx?.close();
        } catch {
          /* ignore */
        }
      });
      renderMeta();
    },
  });
}

/* ----------------------------- Infographic ----------------------------- */
function openInfographic(item) {
  const { title, subtitle, stats = [], pillars = [], takeaway = '' } = item.payload;
  const markdown = [
    `# ${title}`,
    subtitle,
    '',
    '## Key Highlights',
    ...stats.map((s) => `- **${s.label}:** ${s.value}`),
    '',
    '## Core Pillars',
    ...pillars.flatMap((p) => [`### ${p.title}`, p.summary, ...p.points.map((pt) => `- ${pt}`), '']),
    takeaway ? `**Exam Takeaway:** ${takeaway}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <div class="infographic">
        <div class="infographic__banner">
          <p class="infographic__kicker">Study Infographic &middot; ${escapeHtml(String(item.sourceCount || 1))} source${item.sourceCount === 1 ? '' : 's'}</p>
          <h3 class="infographic__title">${renderMathHtml(title)}</h3>
          ${subtitle ? `<p class="infographic__sub">${renderMathHtml(subtitle)}</p>` : ''}
        </div>
        ${
          stats.length
            ? `<div class="infographic__stats">${stats
                .map((s) => `<div class="infographic__stat"><strong>${renderMathHtml(s.value)}</strong><span>${renderMathHtml(s.label)}</span></div>`)
                .join('')}</div>`
            : ''
        }
        <div class="infographic__pillars">
          ${pillars
            .map(
              (p, i) => `
            <article class="infographic__pillar">
              <span class="infographic__num">0${i + 1}</span>
              <h4>${renderMathHtml(p.title)}</h4>
              <p class="muted small">${renderMathHtml(p.summary)}</p>
              <ul>${(p.points || []).map((pt) => `<li>${renderMathHtml(pt)}</li>`).join('')}</ul>
            </article>`,
            )
            .join('')}
        </div>
        ${takeaway ? `<div class="infographic__takeaway">${icon('sparkles', 18)}<span><strong>Key Takeaway:</strong> ${renderMathHtml(takeaway)}</span></div>` : ''}
      </div>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-copy>${icon('copy', 16)}Copy summary</button>
      <button type="button" class="btn btn--soft" data-download>${icon('download', 16)}Download .md</button>
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el) => {
      $('[data-copy]', el).addEventListener('click', () => copyText(markdown));
      $('[data-download]', el).addEventListener('click', () => download(`${safeName(title)}-infographic.md`, markdown, 'text/markdown'));
    },
  });
}

export function openStudioItem(item) {
  if (item.type === 'report' || item.type === 'notes' || item.type === 'summary') openReport(item);
  else if (item.type === 'table') openTable(item);
  else if (item.type === 'mindmap') openMindMap(item);
  else if (item.type === 'slides') openSlides(item);
  else if (item.type === 'audio') openAudio(item);
  else if (item.type === 'video') openVideo(item);
  else if (item.type === 'infographic') openInfographic(item);
  else if (item.type === 'quiz') {
    ui.startQuiz = item.payload.quizId;
    location.hash = '#/quizzes';
  } else if (item.type === 'flashcards') {
    location.hash = '#/flashcards';
  }
}
