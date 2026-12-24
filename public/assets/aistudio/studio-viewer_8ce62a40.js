// Opens a saved Studio output: report, data table, mind map, slides or audio.
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { ui } from '../utils/events.js';

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safeName = (title) => title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'weiss-os';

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
  const { sections, markdown, title } = item.payload;
  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <article class="report">
        <p class="notice notice--info">${icon('info', 18)}<span>Made from your PDFs by text analysis. It reuses their own sentences and is not AI-written.</span></p>
        ${sections.map((s) => `<h3>${escapeHtml(s.heading)}</h3><ul>${s.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`).join('')}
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
          <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>`,
    footer: `
      <button type="button" class="btn btn--soft" data-download>${icon('download', 16)}Download CSV</button>
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el) => $('[data-download]', el).addEventListener('click', () => download(`${safeName(item.title)}.csv`, csv, 'text/csv')),
  });
}

/* -------------------------------- Mind map ----------------------------- */
const clip = (t, n = 20) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function mindMapSVG({ center, branches }) {
  const W = 780;
  const H = 480;
  const cx = W / 2;
  const cy = H / 2;
  let lines = '';
  let nodes = '';
  branches.forEach((b, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / branches.length;
    const bx = cx + Math.cos(angle) * 150;
    const by = cy + Math.sin(angle) * 105;
    lines += `<line class="mm-line" x1="${cx}" y1="${cy}" x2="${bx}" y2="${by}"/>`;
    b.children.forEach((child, j) => {
      const a2 = angle + (j - (b.children.length - 1) / 2) * 0.36;
      const px = cx + Math.cos(a2) * 285;
      const py = cy + Math.sin(a2) * 190;
      const right = px >= cx;
      lines += `<line class="mm-line mm-line--thin" x1="${bx}" y1="${by}" x2="${px}" y2="${py}"/>`;
      nodes += `<text class="mm-child" x="${px + (right ? 6 : -6)}" y="${py + 4}" text-anchor="${right ? 'start' : 'end'}">${escapeHtml(clip(child, 16))}</text>`;
    });
    const w = Math.max(70, clip(b.label).length * 8 + 24);
    nodes += `<rect class="mm-branch" x="${bx - w / 2}" y="${by - 16}" width="${w}" height="32" rx="16"/><text class="mm-branch-text" x="${bx}" y="${by + 5}" text-anchor="middle">${escapeHtml(clip(b.label))}</text>`;
  });
  const cw = Math.max(110, clip(center, 22).length * 8.5 + 30);
  nodes += `<rect class="mm-center" x="${cx - cw / 2}" y="${cy - 22}" width="${cw}" height="44" rx="22"/><text class="mm-center-text" x="${cx}" y="${cy + 5}" text-anchor="middle">${escapeHtml(clip(center, 22))}</text>`;
  return `<svg class="mindmap" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mind map of ${escapeHtml(center)}">${lines}${nodes}</svg>`;
}

function openMindMap(item) {
  openModal({
    title: item.title,
    size: 'lg',
    body: `<p class="muted small">Branches are the most repeated terms in your PDFs. Smaller labels are terms that often appear in the same sentences.</p>${mindMapSVG(item.payload)}`,
    footer: '<button type="button" class="btn btn--primary" data-close>Close</button>',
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
        $('.slide', el).innerHTML = `<h3 class="slide__title">${escapeHtml(s.title)}</h3><ul class="slide__list">${s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`;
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

/* -------------------------------- Audio -------------------------------- */
function openAudio(item) {
  const lines = item.payload.script;
  const supported = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
  openModal({
    title: item.title,
    size: 'lg',
    body: `
      <p class="notice notice--info">${icon('info', 18)}<span>${supported ? 'Your browser reads this summary aloud with its built-in voice. It is a read-aloud of text made from your PDFs, not a generated podcast.' : 'This browser cannot read text aloud. You can still read the script below.'}</span></p>
      <ol class="script">${lines.map((l, i) => `<li data-line="${i}">${escapeHtml(l)}</li>`).join('')}</ol>`,
    footer: `
      <button type="button" class="btn btn--primary" data-play ${supported ? '' : 'disabled'}>${icon('play', 16)}Play</button>
      <button type="button" class="btn btn--soft" data-pause disabled>${icon('pause', 16)}Pause</button>
      <button type="button" class="btn btn--ghost" data-stop disabled>${icon('stop', 16)}Stop</button>
      <button type="button" class="btn btn--ghost" data-close>Close</button>`,
    onMount: (el, modal) => {
      if (!supported) return;
      const synth = window.speechSynthesis;
      let token = 0;
      let paused = false;
      const mark = (i) => $$('.script li', el).forEach((li, n) => li.classList.toggle('is-speaking', n === i));
      const setButtons = (playing) => {
        $('[data-play]', el).disabled = playing && !paused;
        $('[data-pause]', el).disabled = !playing;
        $('[data-stop]', el).disabled = !playing;
        $('[data-pause]', el).innerHTML = paused ? `${icon('play', 16)}Resume` : `${icon('pause', 16)}Pause`;
      };
      const stop = () => {
        token += 1;
        paused = false;
        synth.cancel();
        mark(-1);
        setButtons(false);
      };
      const speak = (i, mine) => {
        if (mine !== token) return;
        if (i >= lines.length) {
          stop();
          return;
        }
        const u = new window.SpeechSynthesisUtterance(lines[i]);
        u.onstart = () => mark(i);
        u.onend = () => speak(i + 1, mine);
        u.onerror = () => mine === token && stop();
        synth.speak(u);
      };
      $('[data-play]', el).addEventListener('click', () => {
        if (paused) {
          paused = false;
          synth.resume();
          setButtons(true);
          return;
        }
        stop();
        token += 1;
        setButtons(true);
        speak(0, token);
      });
      $('[data-pause]', el).addEventListener('click', () => {
        paused = !paused;
        if (paused) synth.pause();
        else synth.resume();
        setButtons(true);
      });
      $('[data-stop]', el).addEventListener('click', stop);
      modal.whenClosed.then(stop);
    },
  });
}

/** Open any saved Studio item. Quiz and flashcards live on their own pages. */
export function openStudioItem(item) {
  if (item.type === 'report') openReport(item);
  else if (item.type === 'table') openTable(item);
  else if (item.type === 'mindmap') openMindMap(item);
  else if (item.type === 'slides') openSlides(item);
  else if (item.type === 'audio') openAudio(item);
  else if (item.type === 'quiz') {
    ui.startQuiz = item.payload.quizId;
    location.hash = '#/quizzes';
  } else if (item.type === 'flashcards') {
    location.hash = '#/flashcards';
  }
}
