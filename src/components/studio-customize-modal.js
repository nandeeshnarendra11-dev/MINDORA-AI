import { openModal } from './modal.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { plural } from '../utils/format.js';
import { getAiProvider } from '../data/store.js';

export const STUDIO_LANGUAGES = [
  { id: 'English', label: 'English' },
  { id: 'Kannada', label: 'Kannada (ಕನ್ನಡ)' },
  { id: 'Hindi', label: 'Hindi (हिन्दी)' },
];

export const STUDIO_LENGTHS = [
  { id: 'Short', label: 'Short' },
  { id: 'Default', label: 'Default' },
  { id: 'Long', label: 'Long' },
];

export const STUDIO_DIFFICULTIES = [
  { id: 'Easy', label: 'Easy' },
  { id: 'Medium', label: 'Medium' },
  { id: 'Hard', label: 'Hard' },
];

const AUDIO_FORMATS = [
  {
    id: 'Deep Dive',
    label: 'Deep Dive',
    desc: 'A lively conversation between two hosts, unpacking and connecting topics in your sources',
  },
  {
    id: 'Brief',
    label: 'Brief',
    desc: 'A bite-sized overview to help you grasp the core ideas from your sources quickly',
  },
  {
    id: 'Critique',
    label: 'Critique',
    desc: 'An expert review of your sources, offering constructive feedback to help you improve your material',
  },
  {
    id: 'Debate',
    label: 'Debate',
    desc: 'A thoughtful debate between two hosts, illuminating different perspectives on your sources',
  },
];

export const TOOL_FORMATS = {
  audio: AUDIO_FORMATS,
  notes: [
    {
      id: 'Structured Guide',
      label: 'Structured Guide',
      desc: 'Organized topic headings with definitions, equations, and clear study takeaways',
    },
    {
      id: 'Brief',
      label: 'Brief Cheat Sheet',
      desc: 'Compact last-minute revision formulas, key terms, and essential facts',
    },
    {
      id: 'Step-by-Step',
      label: 'Deep Dive',
      desc: 'Detailed walkthrough of derivations, worked reasoning, and conceptual links',
    },
    {
      id: 'Exam Prep',
      label: 'Exam Prep',
      desc: 'High-yield points, common mistakes, and likely exam questions from your sources',
    },
  ],
  slides: [
    {
      id: 'Presenter Deck',
      label: 'Presenter Deck',
      desc: 'Balanced slides with crisp titles and concise bullets built for clear study review',
    },
    {
      id: 'Brief',
      label: 'Brief',
      desc: 'Short high-level deck hitting only the essential takeaways from your sources',
    },
    {
      id: 'Deep Dive',
      label: 'Deep Dive',
      desc: 'Detailed slides covering mechanisms, equations, and step-by-step concepts',
    },
    {
      id: 'Lecture Style',
      label: 'Lecture Style',
      desc: 'Teaching progression moving cleanly from core definitions to real applications',
    },
  ],
  summary: [
    {
      id: 'Executive',
      label: 'Executive',
      desc: 'Complete overview of main themes, key definitions, equations, and takeaways',
    },
    {
      id: 'Brief',
      label: 'Brief',
      desc: 'Bite-sized summary capturing the highest-priority ideas in seconds',
    },
    {
      id: 'Critique',
      label: 'Critique',
      desc: 'Analytical review highlighting key claims, assumptions, and knowledge gaps',
    },
    {
      id: 'Chapter Breakdown',
      label: 'Breakdown',
      desc: 'Section-by-section summary preserving the exact flow of your sources',
    },
  ],
  video: [
    {
      id: 'Explainer',
      label: 'Explainer',
      desc: 'Balanced narrated scenes with clear diagrams, voiceover, and key takeaways',
    },
    {
      id: 'Brief',
      label: 'Brief',
      desc: 'Fast, focused visual overview summarizing only the core concepts',
    },
    {
      id: 'Deep Dive',
      label: 'Deep Dive',
      desc: 'Detailed visual walkthrough unpacking equations, architecture, and nuance',
    },
    {
      id: 'Debate',
      label: 'Compare',
      desc: 'Side-by-side perspectives highlighting contrasts, pros, and trade-offs',
    },
  ],
  mindmap: [
    {
      id: 'Concept Web',
      label: 'Concept Web',
      desc: 'Balanced hierarchy mapping major themes and subtopics cleanly',
    },
    {
      id: 'Brief',
      label: 'Brief',
      desc: 'Streamlined branch map focused only on top-level concepts',
    },
    {
      id: 'Deep Dive',
      label: 'Deep Dive',
      desc: 'Detailed concept tree capturing sub-mechanisms, terms, and formulas',
    },
    {
      id: 'Exam Flow',
      label: 'Exam Flow',
      desc: 'Revision-oriented topic clusters organized around testable syllabus themes',
    },
  ],
  flashcards: [
    {
      id: 'Active Recall',
      label: 'Active Recall',
      desc: 'Balanced Q&A cards testing definitions, concepts, and equations from your notes',
    },
    {
      id: 'Brief',
      label: 'Quick Terms',
      desc: 'Short definition-and-formula pairs built for rapid memory drills',
    },
    {
      id: 'Deep Dive',
      label: 'Conceptual',
      desc: 'Why-and-how prompt cards that check deeper understanding beyond memorization',
    },
    {
      id: 'Exam Prep',
      label: 'Exam Prep',
      desc: 'High-yield revision questions and formula checks prioritized for tests',
    },
  ],
  quiz: [
    {
      id: 'Mixed Check',
      label: 'Mixed Check',
      desc: 'Balanced multiple-choice questions across concepts, facts, and applications',
    },
    {
      id: 'Brief',
      label: 'Quick Quiz',
      desc: 'Shorter checkpoint quiz covering the core ideas from your selected sources',
    },
    {
      id: 'Deep Dive',
      label: 'Challenging',
      desc: 'Deeper reasoning and equation-based questions with detailed explanations',
    },
    {
      id: 'Exam Prep',
      label: 'Exam Style',
      desc: 'Test-focused questions modeled on typical university & competitive assessments',
    },
  ],
  report: [
    {
      id: 'Structured Report',
      label: 'Structured',
      desc: 'Formal study report synthesizing evidence, concepts, and conclusions cleanly',
    },
    {
      id: 'Brief',
      label: 'Brief',
      desc: 'Concise executive report summarizing only the key findings',
    },
    {
      id: 'Critique',
      label: 'Critique',
      desc: 'Critical evaluation examining strengths, limitations, and open questions',
    },
    {
      id: 'Deep Dive',
      label: 'Deep Dive',
      desc: 'Comprehensive multi-section report with detailed analysis and equations',
    },
  ],
  infographic: [
    {
      id: 'Visual Overview',
      label: 'Visual Overview',
      desc: 'Key stats, core pillars, and a clear exam takeaway laid out visually',
    },
    {
      id: 'Brief',
      label: 'Brief Snapshot',
      desc: 'Minimalist one-glance summary highlighting essential metrics and facts',
    },
    {
      id: 'Deep Dive',
      label: 'Concept Poster',
      desc: 'Rich breakdown of core pillars, equations, and technical highlights',
    },
    {
      id: 'Compare',
      label: 'Comparison',
      desc: 'Contrasting pillars comparing methods, tradeoffs, and key takeaways',
    },
  ],
};

export const TOOL_CONTROLS = {
  summary: {
    formatLabel: 'Summary format',
    lengthLabel: 'Summary length',
    lengthChoices: { Short: 'Quick brief', Default: 'Balanced', Long: 'Comprehensive' },
    focusLabel: (ai) => `What should ${ai} highlight in this PDF Summary?`,
    focusPlaceholder: 'Focus on executive takeaways, key definitions, theorems, or specific chapters to summarize.',
  },
  notes: {
    formatLabel: 'Note style',
    lengthLabel: 'Detail level',
    lengthChoices: { Short: 'Quick sheet', Default: 'Standard notes', Long: 'Full study guide' },
    focusLabel: (ai) => `Which topics or formulas should ${ai} emphasize in these Study Notes?`,
    focusPlaceholder: 'Organize by topic with clear definitions, derivations, and formulas to revise before exams.',
  },
  audio: {
    formatLabel: 'Format',
    lengthLabel: 'Episode length',
    lengthChoices: { Short: 'Short (~2 min)', Default: 'Default (~4 min)', Long: 'Long (~7 min)' },
    focusLabel: () => 'What should the AI hosts focus on in this episode?',
    focusPlaceholder: 'Adopt the perspective of a student exploring key concepts, equations, and practical applications.',
  },
  video: {
    formatLabel: 'Visual style',
    lengthLabel: 'Scene pacing',
    lengthChoices: { Short: 'Short (3–4 scenes)', Default: 'Default (5–6 scenes)', Long: 'Long (7–8 scenes)' },
    focusLabel: () => 'What should the AI narrator focus on in this video?',
    focusPlaceholder: 'Specify which step-by-step diagrams, derivations, or core mechanisms to animate across scenes.',
  },
  slides: {
    formatLabel: 'Deck format',
    lengthLabel: 'Slide count',
    lengthChoices: { Short: 'Fewer (4–5 slides)', Default: 'Default (6–8 slides)', Long: 'More (9–12 slides)' },
    focusLabel: (ai) => `What should ${ai} structure this Slide Deck around?`,
    focusPlaceholder: 'Emphasize clear visual takeaways, key formulas, and exam-ready slide structure.',
  },
  mindmap: {
    formatLabel: 'Map layout',
    lengthLabel: 'Map depth',
    lengthChoices: { Short: 'Focused (4 branches)', Default: 'Default (6 branches)', Long: 'Expanded (8 branches)' },
    focusLabel: (ai) => `Which central concept or hierarchy should ${ai} map out?`,
    focusPlaceholder: 'Map the main architecture first, then branch out into algorithms, formulas, and sub-cases.',
  },
  flashcards: {
    formatLabel: 'Card style',
    lengthLabel: 'Number of cards',
    lengthChoices: { Short: 'Fewer (6 cards)', Default: 'Default (12 cards)', Long: 'More (18 cards)' },
    hasDifficulty: true,
    focusLabel: () => 'What should the Flashcards focus on testing?',
    focusPlaceholder: 'Focus on key definitions, formulas, edge cases, and compare-and-contrast recall prompts.',
  },
  quiz: {
    formatLabel: 'Question style',
    lengthLabel: 'Number of questions',
    lengthChoices: { Short: 'Fewer (5)', Default: 'Default (8)', Long: 'More (10)' },
    hasDifficulty: true,
    focusLabel: () => 'Which topics should this Quiz test?',
    focusPlaceholder: 'Prioritize conceptual reasoning, numerical/formula problems, and common exam traps.',
  },
  report: {
    formatLabel: 'Report format',
    lengthLabel: 'Report depth',
    lengthChoices: { Short: 'Short brief', Default: 'Default report', Long: 'Comprehensive paper' },
    focusLabel: (ai) => `What analytical angle should ${ai} take in this Report?`,
    focusPlaceholder: 'Synthesize evidence, compare approaches, and highlight technical findings and conclusions.',
  },
  infographic: {
    formatLabel: 'Visual layout',
    lengthLabel: 'Level of detail',
    lengthChoices: { Short: 'Concise', Default: 'Standard', Long: 'Detailed' },
    focusLabel: (ai) => `Which metrics, pillars, and highlights should ${ai} feature in this Infographic?`,
    focusPlaceholder: 'Pull out standout numbers, core topic pillars, and a high-impact revision takeaway.',
  },
};

function controlsFor(tool) {
  return TOOL_CONTROLS[tool.id] || TOOL_CONTROLS.summary;
}

/**
 * Opens the NotebookLM-style "Customize <Tool>" modal before generating any AI Studio tool.
 * @returns {Promise<{ format: string, language: string, length: string, difficulty: string, focus: string, selectedDocIds: string[] } | null>}
 */
export function openStudioCustomizeModal({ tool, docs }) {
  const formats = TOOL_FORMATS[tool.id] || TOOL_FORMATS.summary;
  const ctrl = controlsFor(tool);
  const activeEngine = getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI';
  let selectedFormat = formats[0].id;
  let selectedLanguage = STUDIO_LANGUAGES[0].id;
  let selectedLength = 'Default';
  let selectedDifficulty = 'Medium';
  let selectedIds = new Set(docs.map((d) => d.id));
  let showSourcesDrawer = false;

  const lengthOptions = STUDIO_LENGTHS.map((ln) => ({
    id: ln.id,
    label: ctrl.lengthChoices?.[ln.id] || ln.label,
  }));

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    openModal({
      title: `Customize ${tool.label}`,
      size: 'lg',
      body: `
        <form class="studio-cust" id="studioCustomizeForm" novalidate>
          <div class="studio-cust__section">
            <p class="studio-cust__label">${escapeHtml(ctrl.formatLabel || 'Format')}</p>
            <div class="studio-fmt-grid" role="radiogroup" aria-label="${escapeHtml(tool.label)} format">
              ${formats
                .map(
                  (fmt, idx) => `
                <button type="button" class="studio-fmt-card ${idx === 0 ? 'is-selected' : ''}" role="radio" aria-checked="${idx === 0}" data-fmt="${escapeHtml(fmt.id)}">
                  <div class="studio-fmt-card__top">
                    <span class="studio-fmt-card__title">${escapeHtml(fmt.label)}</span>
                    <span class="studio-fmt-card__radio" aria-hidden="true">${icon('check', 12)}</span>
                  </div>
                  <p class="studio-fmt-card__desc">${escapeHtml(fmt.desc)}</p>
                </button>`,
                )
                .join('')}
            </div>
          </div>

          <div class="studio-cust__row ${ctrl.hasDifficulty ? 'studio-cust__row--4' : ''}">
            <div class="studio-cust__field">
              <label for="custLangSelect">Choose language</label>
              <div class="studio-pill-select">
                <select id="custLangSelect" aria-label="Choose language">
                  ${STUDIO_LANGUAGES.map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.label)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="studio-cust__field">
              <label for="custLengthSelect">${escapeHtml(ctrl.lengthLabel || 'Length')}</label>
              <div class="studio-pill-select">
                <select id="custLengthSelect" aria-label="${escapeHtml(ctrl.lengthLabel || 'Length')}">
                  ${lengthOptions
                    .map(
                      (ln) => `<option value="${escapeHtml(ln.id)}" ${ln.id === 'Default' ? 'selected' : ''}>${escapeHtml(ln.label)}</option>`,
                    )
                    .join('')}
                </select>
              </div>
            </div>

            ${
              ctrl.hasDifficulty
                ? `
            <div class="studio-cust__field">
              <label for="custDiffSelect">Level of difficulty</label>
              <div class="studio-pill-select">
                <select id="custDiffSelect" aria-label="Level of difficulty">
                  ${STUDIO_DIFFICULTIES.map(
                    (d) => `<option value="${escapeHtml(d.id)}" ${d.id === 'Medium' ? 'selected' : ''}>${escapeHtml(d.label)}</option>`,
                  ).join('')}
                </select>
              </div>
            </div>`
                : ''
            }

            <div class="studio-cust__field">
              <label>Sources</label>
              <button type="button" class="studio-pill-btn" id="custSourcesToggle" aria-expanded="false">
                <span id="custSourcesLabel">${escapeHtml(plural(selectedIds.size, 'source'))}</span>
                ${icon('chevronRight', 15)}
              </button>
            </div>
          </div>

          <div class="studio-sources-drawer" id="custSourcesDrawer" hidden>
            <p class="muted small">Choose which selected PDFs to include in this ${escapeHtml(tool.label)}:</p>
            <div class="studio-sources-list">
              ${docs
                .map(
                  (d) => `
                <label class="studio-source-item">
                  <input type="checkbox" data-cust-doc="${escapeHtml(d.id)}" checked />
                  <span>${escapeHtml(d.title)}</span>
                </label>`,
                )
                .join('')}
            </div>
          </div>

          <div class="studio-cust__section">
            <label class="studio-cust__label" for="custFocusInput">${escapeHtml(ctrl.focusLabel(activeEngine))}</label>
            <textarea class="textarea studio-cust__focus" id="custFocusInput" rows="3" maxlength="500" placeholder="${escapeHtml(ctrl.focusPlaceholder)}"></textarea>
          </div>
        </form>`,
      footer: `
        <button type="button" class="btn btn--ghost" data-close>Cancel</button>
        <button type="submit" form="studioCustomizeForm" class="btn btn--primary" id="custGenerateBtn">${icon('sparkles', 16)}Generate</button>`,
      onMount: (el, modal) => {
        const langSelect = $('#custLangSelect', el);
        const lenSelect = $('#custLengthSelect', el);
        const diffSelect = $('#custDiffSelect', el);
        const srcToggle = $('#custSourcesToggle', el);
        const srcDrawer = $('#custSourcesDrawer', el);
        const srcLabel = $('#custSourcesLabel', el);
        const focusInput = $('#custFocusInput', el);
        const genBtn = $('#custGenerateBtn', el);

        $$('[data-fmt]', el).forEach((card) => {
          card.addEventListener('click', () => {
            selectedFormat = card.dataset.fmt;
            $$('[data-fmt]', el).forEach((c) => {
              const active = c === card;
              c.classList.toggle('is-selected', active);
              c.setAttribute('aria-checked', String(active));
            });
          });
        });

        langSelect.addEventListener('change', () => {
          selectedLanguage = langSelect.value;
        });
        lenSelect.addEventListener('change', () => {
          selectedLength = lenSelect.value;
        });
        diffSelect?.addEventListener('change', () => {
          selectedDifficulty = diffSelect.value;
        });

        srcToggle.addEventListener('click', () => {
          showSourcesDrawer = !showSourcesDrawer;
          srcDrawer.hidden = !showSourcesDrawer;
          srcToggle.setAttribute('aria-expanded', String(showSourcesDrawer));
          srcToggle.classList.toggle('is-open', showSourcesDrawer);
        });

        srcDrawer.addEventListener('change', (e) => {
          const box = e.target.closest('[data-cust-doc]');
          if (!box) return;
          const docId = box.dataset.custDoc;
          if (box.checked) selectedIds.add(docId);
          else selectedIds.delete(docId);
          srcLabel.textContent = plural(selectedIds.size, 'source');
          genBtn.disabled = selectedIds.size === 0;
        });

        $('#studioCustomizeForm', el).addEventListener('submit', (e) => {
          e.preventDefault();
          if (selectedIds.size === 0) return;
          finish({
            format: selectedFormat,
            language: selectedLanguage,
            length: selectedLength,
            difficulty: ctrl.hasDifficulty ? selectedDifficulty : '',
            focus: focusInput.value.trim(),
            selectedDocIds: [...selectedIds],
          });
          modal.close();
        });

        modal.whenClosed.then(() => finish(null));
      },
    });
  });
}
