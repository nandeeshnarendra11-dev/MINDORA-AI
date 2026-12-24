import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/dom.js';
import { subjectChip, timeAgo, plural } from '../utils/format.js';
import {
  getNotebook,
  getNotebookDocs,
  updateNotebook,
  deleteNotebook,
  getNotebooks,
  getThreads,
} from '../data/store.js';
import { openNotebookModal, openNotebookWorkspace } from './notebook-modal.js';
import { confirmModal } from './modal.js';
import { toast } from './toast.js';

const SUBJECT_EMOJI_MAP = {
  dbms: '🗄️',
  micro: '🔌',
  algo: '🧩',
  bio: '🧬',
};

const KEYWORD_EMOJI_RULES = [
  [/\b(dbms|sql|database|relational|acid|normalization)\b/i, '🗄️'],
  [/\b(microcontroller|embedded|gpio|uart|spi|i2c|arduino|circuit|iot|hardware)\b/i, '🔌'],
  [/\b(algorithm|complexity|sorting|greedy|dynamic programming|recurrence|dsa|graph|tree)\b/i, '🧩'],
  [/\b(biology|dna|enzyme|biosensor|biomimetic|gene|cell|anatomy)\b/i, '🧬'],
  [/\b(machine learning|deep learning|neural|artificial intelligence|\bai\b|\bml\b|nlp|llm)\b/i, '🤖'],
  [/\b(operating system|kernel|process|thread|scheduling|linux|\bos\b)\b/i, '💻'],
  [/\b(network|cyber|security|crypto|tcp|http|cloud|distributed)\b/i, '🌐'],
  [/\b(math|calculus|algebra|probability|statistics|discrete|matrix)\b/i, '📐'],
  [/\b(physics|quantum|optics|mechanics|thermo|electro)\b/i, '⚛️'],
  [/\b(chemistry|chemical|organic|molecule|reaction)\b/i, '🧪'],
  [/\b(finance|economics|accounting|business|market)\b/i, '💹'],
  [/\b(law|legal|constitution|policy|tax)\b/i, '⚖️'],
  [/\b(medicine|medical|health|clinical|pharma)\b/i, '🩺'],
  [/\b(history|literature|philosophy|english|writing)\b/i, '📜'],
];

export function notebookEmoji(nb) {
  if (nb?.emoji && String(nb.emoji).trim()) return String(nb.emoji).trim();
  const subj = String(nb?.subject || '').trim().toLowerCase();
  if (subj && SUBJECT_EMOJI_MAP[subj]) return SUBJECT_EMOJI_MAP[subj];

  const haystack = [nb?.title, nb?.subject, nb?.description, ...(Array.isArray(nb?.tags) ? nb.tags : [])]
    .filter(Boolean)
    .join(' ');
  for (const [pattern, emoji] of KEYWORD_EMOJI_RULES) {
    if (pattern.test(haystack)) return emoji;
  }
  return '📘';
}

export function notebookCardHTML(nb, { activeId = null } = {}) {
  const docs = getNotebookDocs(nb.id);
  const threads = getThreads(nb.id);
  const msgCount = threads.reduce((sum, t) => sum + (t.messages?.length ?? 0), 0);
  const title = escapeHtml(nb.title);
  const isActive = activeId && nb.id === activeId;
  const accessed = nb.lastAccessedAt || nb.updatedAt || nb.createdAt;
  const emoji = notebookEmoji(nb);

  return `
    <article class="nb-card glass lift ${isActive ? 'is-active' : ''}" data-notebook-id="${escapeHtml(nb.id)}">
      <div class="nb-card__head">
        <button type="button" class="nb-card__open-area" data-nb-open="${escapeHtml(nb.id)}" aria-label="Open notebook ${title}">
          <span class="nb-card__symbol" aria-hidden="true"><span class="nb-card__emoji">${escapeHtml(emoji)}</span></span>
        </button>
        <div class="nb-card__head-meta">
          ${nb.pinned ? `<span class="nb-pin-tag" title="Pinned notebook">${icon('pin', 13)}Pinned</span>` : ''}
          <div class="nb-menu-wrap">
            <button type="button" class="btn btn--icon btn--ghost btn--sm nb-menu-btn" data-nb-menu-btn="${escapeHtml(nb.id)}" aria-label="Notebook actions for ${title}" aria-expanded="false" aria-haspopup="true">
              ${icon('moreVertical', 18)}
            </button>
            <div class="popover glass nb-card__menu" data-nb-menu="${escapeHtml(nb.id)}">
              <button type="button" class="popover__item" data-nb-action="open" data-nb-id="${escapeHtml(nb.id)}">${icon('bookOpen', 16)}Open workspace</button>
              <button type="button" class="popover__item" data-nb-action="rename" data-nb-id="${escapeHtml(nb.id)}">${icon('edit', 16)}Rename notebook</button>
              <button type="button" class="popover__item" data-nb-action="pin" data-nb-id="${escapeHtml(nb.id)}">${icon('pin', 16)}${nb.pinned ? 'Unpin notebook' : 'Pin notebook'}</button>
              <button type="button" class="popover__item nb-menu-danger" data-nb-action="delete" data-nb-id="${escapeHtml(nb.id)}">${icon('trash', 16)}Delete notebook</button>
            </div>
          </div>
        </div>
      </div>

      <button type="button" class="nb-card__body" data-nb-open="${escapeHtml(nb.id)}">
        <h3 class="nb-card__title">${title}</h3>
        ${nb.description ? `<p class="nb-card__desc">${escapeHtml(nb.description)}</p>` : ''}
      </button>

      <div class="nb-card__foot">
        <div class="nb-card__stats">
          ${nb.subject ? subjectChip(nb.subject) : ''}
          ${(nb.tags || []).slice(0, 2).map((t) => `<span class="nb-card__tag">#${escapeHtml(t)}</span>`).join('')}
          <span class="nb-card__meta-text">${plural(docs.length, 'source')}</span>
          ${msgCount ? `<span class="nb-card__meta-text">&middot; ${plural(threads.length, 'chat')}</span>` : ''}
        </div>
        <span class="nb-card__date">Accessed ${timeAgo(accessed)}</span>
      </div>
    </article>`;
}

export function wireNotebookCards(container) {
  const closeMenus = () => {
    container.querySelectorAll('.nb-card__menu.is-open').forEach((menu) => {
      menu.classList.remove('is-open');
      menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
      menu.closest('.nb-card')?.classList.remove('has-open-menu');
    });
  };

  const onDocClick = (event) => {
    if (!event.target.closest('.nb-menu-wrap')) closeMenus();
  };
  const onDocKey = (event) => {
    if (event.key === 'Escape') closeMenus();
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);

  container.addEventListener('click', async (event) => {
    const menuBtn = event.target.closest('[data-nb-menu-btn]');
    if (menuBtn) {
      event.stopPropagation();
      const menu = menuBtn.nextElementSibling;
      const willOpen = !menu.classList.contains('is-open');
      closeMenus();
      if (willOpen) {
        menu.classList.add('is-open');
        menuBtn.setAttribute('aria-expanded', 'true');
        menu.closest('.nb-card')?.classList.add('has-open-menu');
      }
      return;
    }

    const actionBtn = event.target.closest('[data-nb-action]');
    if (actionBtn) {
      event.stopPropagation();
      closeMenus();
      const id = actionBtn.dataset.nbId;
      const action = actionBtn.dataset.nbAction;
      const nb = getNotebook(id);
      if (!nb) return;

      if (action === 'open') {
        openNotebookWorkspace(id);
      } else if (action === 'rename') {
        openNotebookModal({ notebook: nb });
      } else if (action === 'pin') {
        updateNotebook(id, { pinned: !nb.pinned });
        toast(nb.pinned ? 'Notebook unpinned' : 'Notebook pinned');
      } else if (action === 'delete') {
        if (getNotebooks().length <= 1) {
          toast('Keep at least one notebook in your workspace.', { type: 'info' });
          return;
        }
        const ok = await confirmModal({
          title: 'Delete notebook?',
          message: `"${nb.title}" and its conversation history will be removed. Your uploaded PDFs remain safe in Knowledge Library.`,
          confirmLabel: 'Delete notebook',
          danger: true,
        });
        if (ok) {
          deleteNotebook(id);
          toast('Notebook deleted');
        }
      }
      return;
    }

    const openTrigger = event.target.closest('[data-nb-open]');
    if (openTrigger) {
      openNotebookWorkspace(openTrigger.dataset.nbOpen);
    }
  });

  return () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKey);
  };
}
