// AI Exam Studio: separate CBT examination workflow grounded in uploaded PDFs.
// Supports MCQ and Written formats across Gemini AI and MINDORA AI (local Ollama + Qwen)
// without replacing or altering the existing Quiz Center feature.

import { $, escapeHtml, hydrateProgress, progressBar } from '../utils/dom.js';
import { renderMathHtml } from '../utils/math.js';
import { icon } from '../utils/icons.js';
import { formatBytes } from '../utils/format.js';
import {
  getDocuments,
  getActiveExam,
  saveActiveExam,
  clearActiveExam,
  getExamHistory,
  upsertExamHistory,
  removeExamHistory,
  getExamAnalysisCache,
  saveExamAnalysisCache,
  logActivity,
} from '../data/store.js';
import { validateFile, ingestFile } from '../services/uploader.js';
import { openDocument, getLocalFile } from '../components/doc-viewer.js';
import { openModal, confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import {
  getEngineStatuses,
  extractDocumentPages,
  analyzeExamPdf,
  generateExam,
  evaluateExam,
  checkExamSession,
  discardExamSession,
  countWords,
  formatDurationClock,
  formatExamEngineName,
} from '../services/exam-studio.js';

const OPTION_LETTERS = ['A', 'B', 'C', 'D'];
const EXPECTED_LENGTH_HINT = {
  short: 'Short answer · ~40–80 words',
  medium: 'Medium answer · ~100–200 words',
  long: 'Long descriptive answer · ~200–350+ words',
};

function defaultConfig(docTitle = '') {
  const cleanTitle = docTitle ? `${docTitle.replace(/\.pdf$/i, '')} Examination` : 'PDF Examination';
  return {
    title: cleanTitle.slice(0, 120),
    format: 'mcq',
    numQuestions: 10,
    difficulty: 'Mixed',
    selectedTopics: [], // empty = all topics
    durationMinutes: 20,
    marksPerQuestion: 2,
    negativeMarking: false,
    negativeMarksPerWrong: 0.5,
  };
}

function scoreBand(pct) {
  if (pct >= 85) return { label: 'Distinction', tone: 'good' };
  if (pct >= 70) return { label: 'Strong Pass', tone: 'blue' };
  if (pct >= 50) return { label: 'Pass', tone: 'warn' };
  return { label: 'Needs Review', tone: 'bad' };
}

function formatClockTaken(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

function formatExamDate(ts) {
  const d = new Date(Number(ts) || Date.now());
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function renderHistoryRow(item) {
  const isPending = item.status === 'pending_evaluation';
  const engineLabel = item.provider === 'weiss' ? 'MINDORA AI' : 'Gemini AI';
  const formatLabel = item.format === 'written' ? 'Written' : 'MCQ';
  const pct = Number(item.percentage || 0);
  const band = scoreBand(pct);

  return `
    <article class="exam-history-item" data-history-id="${escapeHtml(item.examId)}">
      <div class="exam-history-item__main">
        <div class="exam-history-item__title-row">
          <h3>${escapeHtml(item.title || 'Examination')}</h3>
          <span class="exam-pill exam-pill--${item.format === 'written' ? 'violet' : 'blue'}">${formatLabel}</span>
          <span class="exam-pill exam-pill--${item.provider === 'weiss' ? 'slate' : 'teal'}">${engineLabel}</span>
          ${
            isPending
              ? '<span class="exam-pill exam-pill--warn">Pending Evaluation</span>'
              : `<span class="exam-pill exam-pill--${band.tone}">${pct}%</span>`
          }
        </div>
        <p class="exam-history-item__meta">
          <span>${icon('file', 13)}${escapeHtml(item.docTitle || 'PDF Document')}</span>
          <span>${icon('clock', 13)}${escapeHtml(formatExamDate(item.date || item.evaluatedAt || Date.now()))}</span>
          <span>${isPending ? 'Answers preserved' : `${escapeHtml(String(item.totalMarks ?? 0))} / ${escapeHtml(String(item.maxMarks ?? 0))} marks`}</span>
        </p>
        ${isPending && item.evalError ? `<p class="exam-history-item__err">${escapeHtml(item.evalError)}</p>` : ''}
      </div>
      <div class="exam-history-item__actions">
        ${
          isPending
            ? `<button type="button" class="btn btn--primary btn--sm" data-retry-eval="${escapeHtml(item.examId)}">${icon('retry', 14)}Retry Evaluation</button>`
            : `<button type="button" class="btn btn--soft btn--sm" data-open-result="${escapeHtml(item.examId)}">${icon('eye', 14)}View Report</button>`
        }
        <button type="button" class="btn btn--icon btn--ghost btn--sm" data-delete-history="${escapeHtml(item.examId)}" aria-label="Delete exam record">${icon('trash', 15)}</button>
      </div>
    </article>`;
}

export default {
  id: 'exam-studio',
  title: 'AI Exam Studio',
  skeleton: 'generic',

  mount(container) {
    let destroyed = false;
    let timerHandle = null;
    let autoSaveTimer = null;

    const existingActive = getActiveExam();
    const state = {
      view: 'hub', // 'hub' | 'exam' | 'results'
      hubTab: 'create', // 'create' | 'history'
      selectedDoc: null,
      selectedFile: null,
      pages: [],
      uploadBusy: false,
      uploadStatus: '',
      uploadError: '',
      provider: 'gemini',
      engines: null,
      enginesLoading: true,
      analyzing: false,
      analysisError: '',
      analysis: null,
      config: defaultConfig(),
      generating: false,
      generateError: '',
      activeExam: existingActive && existingActive.examId ? existingActive : null,
      currentIndex: existingActive?.currentIndex || 0,
      submitting: false,
      submitError: '',
      result: null,
      retryError: '',
      reviewFilter: 'all', // 'all' | 'review'
      pendingNotice: null,
    };

    const stopTimer = () => {
      if (timerHandle) {
        clearInterval(timerHandle);
        timerHandle = null;
      }
    };

    const clearAutoSave = () => {
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
    };

    const persistActive = () => {
      if (!state.activeExam) return;
      state.activeExam.currentIndex = state.currentIndex;
      saveActiveExam(state.activeExam);
    };

    const scheduleAutoSave = () => {
      clearAutoSave();
      autoSaveTimer = setTimeout(() => {
        persistActive();
      }, 250);
    };

    const remainingSeconds = () => {
      if (!state.activeExam?.endsAt) return 0;
      return Math.max(0, Math.ceil((state.activeExam.endsAt - Date.now()) / 1000));
    };

    const startTimer = () => {
      stopTimer();
      if (state.view !== 'exam' || !state.activeExam) return;

      const tick = () => {
        if (destroyed || state.view !== 'exam' || !state.activeExam) {
          stopTimer();
          return;
        }
        const rem = remainingSeconds();
        const timerEl = $('#examTimerValue', container);
        const timerBox = $('#examTimerBox', container);
        if (timerEl) timerEl.textContent = formatDurationClock(rem);
        if (timerBox) {
          timerBox.classList.toggle('is-warning', rem > 60 && rem <= 300);
          timerBox.classList.toggle('is-critical', rem <= 60);
        }
        if (rem <= 0 && !state.submitting) {
          stopTimer();
          toast.info('Time is up. Submitting your examination automatically...');
          void performSubmit({ autoSubmitted: true });
        }
      };

      tick();
      timerHandle = setInterval(tick, 1000);
    };

    const loadEngines = async () => {
      state.enginesLoading = true;
      try {
        const statuses = await getEngineStatuses();
        if (destroyed) return;
        state.engines = statuses;
        if (!statuses.gemini.available && statuses.weiss.available) {
          state.provider = 'weiss';
        }
      } catch {
        /* leave defaults */
      } finally {
        state.enginesLoading = false;
        if (!destroyed && state.view === 'hub') render();
      }
    };

    const handleFileUpload = async (file) => {
      if (!file || state.uploadBusy) return;
      const validationError = validateFile(file);
      if (validationError) {
        state.uploadError = validationError;
        render();
        return;
      }

      state.uploadBusy = true;
      state.uploadError = '';
      state.analysisError = '';
      state.generateError = '';
      state.uploadStatus = 'Uploading PDF...';
      render();

      try {
        const { doc, note } = await ingestFile(file, {
          generateQuiz: false,
          autoTopics: true,
          onStage: (stage, pct) => {
            if (destroyed) return;
            state.uploadStatus =
              stage === 'uploading'
                ? `Uploading PDF (${pct}%)...`
                : `Extracting text & structure (${pct}%)...`;
            const statusNode = $('#examUploadStatus', container);
            if (statusNode) statusNode.textContent = state.uploadStatus;
          },
        });
        if (destroyed) return;

        const { pages, numPages } = await extractDocumentPages(doc, file, {
          onProgress: (frac) => {
            if (destroyed) return;
            const pct = Math.round(frac * 100);
            const statusNode = $('#examUploadStatus', container);
            if (statusNode) statusNode.textContent = `Reading PDF content (${pct}%)...`;
          },
        });
        if (destroyed) return;

        const totalChars = pages.reduce((sum, p) => sum + String(p.text || '').trim().length, 0);
        if (totalChars < 40) {
          throw new Error(note || 'No readable text could be extracted from this PDF. Please upload a text-readable or clearer scanned PDF.');
        }

        state.selectedDoc = { ...doc, pages: numPages || doc.pages };
        state.selectedFile = file;
        state.pages = pages;
        state.analysis = getExamAnalysisCache(doc.id) || null;
        state.config = defaultConfig(doc.title);
        state.uploadStatus = '';
        toast.success(`Loaded "${doc.title}" (${pages.length} page${pages.length === 1 ? '' : 's'}).`);
      } catch (err) {
        if (!destroyed) {
          state.uploadError = err?.message || 'Could not process the PDF file.';
        }
      } finally {
        if (!destroyed) {
          state.uploadBusy = false;
          render();
        }
      }
    };

    const handleSelectLibraryDoc = async (docId) => {
      if (!docId) return;
      const doc = getDocuments().find((d) => d.id === docId);
      if (!doc) return;

      state.uploadBusy = true;
      state.uploadError = '';
      state.analysisError = '';
      state.generateError = '';
      state.uploadStatus = `Loading "${doc.title}"...`;
      render();

      try {
        const localFile = getLocalFile(doc.id);
        const { pages, numPages } = await extractDocumentPages(doc, localFile);
        if (destroyed) return;
        state.selectedDoc = { ...doc, pages: numPages || doc.pages };
        state.selectedFile = localFile;
        state.pages = pages;
        state.analysis = getExamAnalysisCache(doc.id) || null;
        state.config = defaultConfig(doc.title);
        state.uploadStatus = '';
        toast.success(`Selected "${doc.title}" for AI Exam Studio.`);
      } catch (err) {
        if (!destroyed) {
          state.uploadError = err?.message || 'Could not read text from this document.';
        }
      } finally {
        if (!destroyed) {
          state.uploadBusy = false;
          render();
        }
      }
    };

    const runAnalysis = async () => {
      if (!state.selectedDoc || !state.pages.length || state.analyzing) return;
      state.analyzing = true;
      state.analysisError = '';
      render();

      try {
        const data = await analyzeExamPdf({
          provider: state.provider,
          docTitle: state.selectedDoc.title,
          subject: state.selectedDoc.subject || '',
          pages: state.pages,
        });
        if (destroyed) return;
        state.analysis = data;
        state.config.selectedTopics = [];
        saveExamAnalysisCache(state.selectedDoc.id, data);
        toast.success(`PDF analyzed with ${formatExamEngineName(state.provider)}.`);
      } catch (err) {
        if (!destroyed) {
          state.analysisError = err?.message || 'Document analysis failed.';
        }
      } finally {
        if (!destroyed) {
          state.analyzing = false;
          render();
        }
      }
    };

    const syncConfigFromDom = () => {
      const titleEl = $('#examTitleInput', container);
      if (titleEl) state.config.title = titleEl.value.trim().slice(0, 120) || state.config.title;
      const numEl = $('#examNumQuestions', container);
      if (numEl) state.config.numQuestions = Math.max(1, Math.min(30, Number(numEl.value) || 10));
      const diffEl = $('#examDifficulty', container);
      if (diffEl) state.config.difficulty = diffEl.value || 'Mixed';
      const durEl = $('#examDuration', container);
      if (durEl) state.config.durationMinutes = Math.max(5, Math.min(240, Number(durEl.value) || 20));
      const marksEl = $('#examMarksPerQ', container);
      if (marksEl) state.config.marksPerQuestion = Math.max(0.5, Math.min(50, Number(marksEl.value) || 1));
      const negToggle = $('#examNegToggle', container);
      if (negToggle) state.config.negativeMarking = Boolean(negToggle.checked);
      const negVal = $('#examNegMarks', container);
      if (negVal) {
        state.config.negativeMarksPerWrong = Math.max(
          0,
          Math.min(state.config.marksPerQuestion, Number(negVal.value) || 0),
        );
      }
    };

    const runGenerateExam = async () => {
      if (!state.selectedDoc || !state.pages.length || state.generating) return;
      syncConfigFromDom();
      state.generating = true;
      state.generateError = '';
      render();

      try {
        const exam = await generateExam({
          provider: state.provider,
          title: state.config.title || `${state.selectedDoc.title.replace(/\.pdf$/i, '')} Exam`,
          docId: state.selectedDoc.id,
          docTitle: state.selectedDoc.title,
          pages: state.pages,
          format: state.config.format,
          numQuestions: state.config.numQuestions,
          difficulty: state.config.difficulty,
          selectedTopics: state.config.selectedTopics,
          durationMinutes: state.config.durationMinutes,
          marksPerQuestion: state.config.marksPerQuestion,
          negativeMarking: state.config.format === 'mcq' && state.config.negativeMarking,
          negativeMarksPerWrong: state.config.negativeMarksPerWrong,
        });
        if (destroyed) return;

        const now = Date.now();
        const activeSession = {
          ...exam,
          startedAt: now,
          endsAt: now + exam.durationMinutes * 60 * 1000,
          answers: {},
          markedForReview: {},
          currentIndex: 0,
        };
        state.activeExam = activeSession;
        state.currentIndex = 0;
        state.submitError = '';
        saveActiveExam(activeSession);
        state.view = 'exam';
        logActivity('exam', `Started ${exam.format.toUpperCase()} exam "${exam.title}"`);
        render();
        startTimer();
      } catch (err) {
        if (!destroyed) {
          state.generateError = err?.message || 'Could not generate examination.';
        }
      } finally {
        if (!destroyed) {
          state.generating = false;
          render();
          if (state.view === 'exam') startTimer();
        }
      }
    };

    const performSubmit = async ({ autoSubmitted = false, retryEntry = null, providerOverride = null } = {}) => {
      if (state.submitting) return;
      const targetExam = retryEntry || state.activeExam;
      if (!targetExam) return;

      state.submitting = true;
      state.submitError = '';
      state.retryError = '';
      stopTimer();
      clearAutoSave();
      render();

      const elapsedSeconds = retryEntry
        ? retryEntry.timeTakenSeconds || 0
        : Math.min(
            targetExam.durationMinutes * 60,
            Math.max(1, Math.round((Date.now() - (targetExam.startedAt || Date.now())) / 1000)),
          );
      const evalProvider = providerOverride || targetExam.provider;

      try {
        const report = await evaluateExam({
          examId: targetExam.examId,
          provider: evalProvider,
          answers: targetExam.answers || {},
          timeTakenSeconds: elapsedSeconds,
        });
        if (destroyed) return;

        upsertExamHistory({
          examId: report.examId,
          title: report.title,
          docId: report.docId,
          docTitle: report.docTitle,
          provider: report.provider,
          format: report.format,
          date: report.evaluatedAt,
          totalMarks: report.totalMarks,
          maxMarks: report.maxMarks,
          percentage: report.percentage,
          status: 'completed',
          report,
          evalError: '',
        });

        clearActiveExam();
        state.activeExam = null;
        state.result = report;
        state.reviewFilter = 'all';
        state.view = 'results';
        logActivity('exam', `Completed "${report.title}" — ${report.totalMarks}/${report.maxMarks} (${report.percentage}%)`);
        toast.success(
          autoSubmitted
            ? `Exam auto-submitted and graded: ${report.percentage}%.`
            : `Examination evaluated: ${report.totalMarks}/${report.maxMarks} (${report.percentage}%).`,
        );
      } catch (err) {
        if (destroyed) return;
        const message = err?.message || 'Evaluation failed.';
        // Preserve submitted answers in Exam History so the student never loses work
        upsertExamHistory({
          examId: targetExam.examId,
          title: targetExam.title,
          docId: targetExam.docId,
          docTitle: targetExam.docTitle,
          provider: targetExam.provider,
          format: targetExam.format,
          date: Date.now(),
          totalMarks: 0,
          maxMarks: targetExam.totalMarks || targetExam.maxMarks || 0,
          percentage: 0,
          status: 'pending_evaluation',
          answers: targetExam.answers || {},
          timeTakenSeconds: elapsedSeconds,
          evalError: message,
        });

        if (retryEntry) {
          state.retryError = message;
          toast.error('Evaluation failed again. Your answers remain safely saved.');
        } else {
          state.submitError = message;
          if (state.activeExam) {
            state.activeExam.submittedPending = true;
            persistActive();
          }
          toast.error('Evaluation failed, but your answers are saved safely.');
        }
      } finally {
        if (!destroyed) {
          state.submitting = false;
          render();
          if (state.view === 'exam' && !state.activeExam?.submittedPending) {
            startTimer();
          }
        }
      }
    };

    const openSubmitModal = () => {
      if (!state.activeExam || state.submitting) return;
      const questions = state.activeExam.questions || [];
      const answers = state.activeExam.answers || {};
      const marked = state.activeExam.markedForReview || {};
      const answeredCount = questions.filter((q) => {
        const val = answers[q.id];
        return q.type === 'mcq' ? val !== undefined && val !== null && val !== '' : String(val || '').trim().length > 0;
      }).length;
      const unansweredCount = questions.length - answeredCount;
      const reviewCount = questions.filter((q) => marked[q.id]).length;

      openModal({
        title: 'Submit Examination?',
        size: 'sm',
        body: `
          <div class="exam-submit-summary">
            <p class="muted small">Once submitted, your responses will be graded by <strong>${escapeHtml(formatExamEngineName(state.activeExam.provider))}</strong>.</p>
            <div class="exam-submit-stats">
              <div class="exam-submit-stat is-good"><strong>${answeredCount}</strong><span>Answered</span></div>
              <div class="exam-submit-stat ${unansweredCount ? 'is-warn' : ''}"><strong>${unansweredCount}</strong><span>Unanswered</span></div>
              <div class="exam-submit-stat is-review"><strong>${reviewCount}</strong><span>Marked</span></div>
            </div>
            ${
              unansweredCount > 0
                ? `<p class="notice notice--warn">${icon('alert', 16)}<span>You still have ${unansweredCount} unanswered question${unansweredCount === 1 ? '' : 's'}.</span></p>`
                : ''
            }
          </div>`,
        footer: `
          <button type="button" class="btn btn--ghost" data-close>Continue Exam</button>
          <button type="button" class="btn btn--primary" id="confirmExamSubmit">${icon('checkCircle', 16)}Submit Now</button>`,
        onMount: (el, modal) => {
          $('#confirmExamSubmit', el).addEventListener('click', () => {
            modal.close(true);
            void performSubmit();
          });
        },
      });
    };

    const renderAnalysisPanel = () => {
      if (state.analyzing) {
        return `
          <div class="exam-analysis-loading">
            <span class="spinner"></span>
            <div>
              <strong>Analyzing "${escapeHtml(state.selectedDoc?.title || 'PDF')}"...</strong>
              <p class="muted small">Identifying topics, chapters, definitions, formulas, and exam-worthy facts using ${escapeHtml(formatExamEngineName(state.provider))}.</p>
            </div>
          </div>`;
      }
      if (state.analysisError) {
        return `
          <div class="notice notice--error" role="alert">
            ${icon('alert', 18)}
            <div class="exam-error-body">
              <strong>Analysis failed</strong>
              <p>${escapeHtml(state.analysisError)}</p>
              <button type="button" class="btn btn--soft btn--sm" data-action="analyze">${icon('retry', 14)}Retry Analysis</button>
            </div>
          </div>`;
      }
      if (!state.analysis) {
        return `
          <div class="exam-analysis-empty">
            <div>
              <h4>Ready to inspect your PDF</h4>
              <p class="muted small">Run AI Document Analysis to map topics, definitions, formulas, and key sections before configuring your exam.</p>
            </div>
            <button type="button" class="btn btn--primary" data-action="analyze" ${!state.selectedDoc ? 'disabled' : ''}>${icon('sparkles', 16)}Analyze PDF</button>
          </div>`;
      }

      const a = state.analysis;
      const selectedSet = new Set(state.config.selectedTopics);
      const topics = Array.isArray(a.topics) ? a.topics : [];
      const chapters = Array.isArray(a.chapters) ? a.chapters : [];
      const defs = Array.isArray(a.definitions) ? a.definitions : [];
      const formulas = Array.isArray(a.formulas) ? a.formulas : [];
      const concepts = Array.isArray(a.concepts) ? a.concepts : [];
      const explanations = Array.isArray(a.explanations) ? a.explanations : [];
      const facts = Array.isArray(a.examFacts) ? a.examFacts : [];

      return `
        <div class="exam-analysis">
          <div class="exam-analysis__head">
            <div>
              <span class="exam-pill exam-pill--good">${icon('checkCircle', 13)}Analyzed</span>
              <span class="muted small">Engine: ${escapeHtml(formatExamEngineName(a.provider || state.provider))}</span>
            </div>
            <button type="button" class="btn btn--ghost btn--sm" data-action="analyze">${icon('retry', 14)}Re-analyze</button>
          </div>
          ${a.overview ? `<p class="exam-analysis__overview">${renderMathHtml(a.overview)}</p>` : ''}

          ${
            topics.length
              ? `<section class="exam-analysis__block">
                  <div class="exam-analysis__subhead">
                    <h4>Important Topics <span class="muted small">(click to scope your exam, or leave unselected for all topics)</span></h4>
                    ${selectedSet.size ? `<button type="button" class="link-btn" data-action="clear-topics">Select all</button>` : ''}
                  </div>
                  <div class="exam-topic-chips">
                    ${topics
                      .map((t) => {
                        const active = selectedSet.has(t.name);
                        return `<button type="button" class="exam-topic-chip ${active ? 'is-selected' : ''}" data-toggle-topic="${escapeHtml(t.name)}" title="${escapeHtml(t.summary || t.name)}">${escapeHtml(t.name)}${t.pageRefs?.length ? ` <small>p.${t.pageRefs.slice(0, 2).join(',')}</small>` : ''}</button>`;
                      })
                      .join('')}
                  </div>
                </section>`
              : ''
          }

          <div class="exam-analysis-grid">
            ${
              chapters.length
                ? `<div class="exam-mini-card">
                    <h5>Chapters &amp; Sections (${chapters.length})</h5>
                    <ul>${chapters.slice(0, 6).map((c) => `<li><strong>${escapeHtml(c.title)}</strong>${c.summary ? ` — ${renderMathHtml(c.summary)}` : ''}</li>`).join('')}</ul>
                  </div>`
                : ''
            }
            ${
              defs.length
                ? `<div class="exam-mini-card">
                    <h5>Definitions (${defs.length})</h5>
                    <ul>${defs.slice(0, 6).map((d) => `<li><strong>${escapeHtml(d.term)}:</strong> ${renderMathHtml(d.definition)}</li>`).join('')}</ul>
                  </div>`
                : ''
            }
            ${
              formulas.length
                ? `<div class="exam-mini-card">
                    <h5>Formulas &amp; Technical Terms (${formulas.length})</h5>
                    <ul>${formulas.slice(0, 8).map((f) => `<li>${renderMathHtml(f)}</li>`).join('')}</ul>
                  </div>`
                : ''
            }
            ${
              concepts.length
                ? `<div class="exam-mini-card">
                    <h5>Key Concepts (${concepts.length})</h5>
                    <div class="exam-concept-tags">${concepts.slice(0, 12).map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</div>
                  </div>`
                : ''
            }
            ${
              explanations.length
                ? `<div class="exam-mini-card">
                    <h5>Important Explanations (${explanations.length})</h5>
                    <ul>${explanations.slice(0, 5).map((e) => `<li><strong>${escapeHtml(e.title)}:</strong> ${renderMathHtml(e.summary)}</li>`).join('')}</ul>
                  </div>`
                : ''
            }
            ${
              facts.length
                ? `<div class="exam-mini-card">
                    <h5>Exam-Suitable Facts (${facts.length})</h5>
                    <ul>${facts.slice(0, 6).map((f) => `<li>${renderMathHtml(f)}</li>`).join('')}</ul>
                  </div>`
                : ''
            }
          </div>
        </div>`;
    };

    const renderEngineCards = () => {
      const gemini = state.engines?.gemini;
      const weiss = state.engines?.weiss;

      const card = (id, title, subtitle, info) => {
        const selected = state.provider === id;
        const available = info ? info.available : id === 'gemini';
        const statusText = state.enginesLoading ? 'Checking...' : info?.statusLabel || (available ? 'Ready' : 'Offline');
        const detailText = info?.detail || (id === 'weiss' ? 'Local Ollama + Qwen integration via your MINDORA AI Python backend.' : 'Existing server-side Gemini API integration.');
        return `
          <button type="button" class="exam-engine-card ${selected ? 'is-selected' : ''} ${!available && !state.enginesLoading ? 'is-offline' : ''}" data-select-engine="${id}" aria-pressed="${selected}">
            <div class="exam-engine-card__top">
              <div class="exam-engine-card__icon">${icon(id === 'weiss' ? 'server' : 'sparkles', 18)}</div>
              <span class="exam-pill exam-pill--${available ? 'good' : 'warn'}">${escapeHtml(statusText)}</span>
            </div>
            <strong>${escapeHtml(title)}</strong>
            <span class="exam-engine-card__sub">${escapeHtml(subtitle)}</span>
            <p class="exam-engine-card__detail">${escapeHtml(detailText)}</p>
          </button>`;
      };

      return `
        <div class="exam-engine-grid">
          ${card('weiss', 'MINDORA AI', 'Local Ollama + Qwen integration', weiss)}
          ${card('gemini', 'Gemini AI', 'Existing Gemini API integration', gemini)}
        </div>
        ${
          state.provider === 'weiss' && weiss && !weiss.available
            ? `<p class="notice notice--warn">${icon('alert', 16)}<span>Local Ollama + Qwen is currently unavailable. Start your local MINDORA AI backend to use this engine, or switch manually to Gemini AI. No silent fallback will occur.</span></p>`
            : ''
        }`;
    };

    const renderHub = () => {
      const docs = getDocuments();
      const history = getExamHistory();
      const totalMarksPreview = Math.round(state.config.numQuestions * state.config.marksPerQuestion * 100) / 100;
      const resumeBanner = state.activeExam
        ? `
          <div class="exam-resume-banner">
            <div>
              <strong>Active examination saved</strong>
              <p class="muted small">${escapeHtml(state.activeExam.title)} · ${escapeHtml(state.activeExam.format.toUpperCase())} · ${Object.keys(state.activeExam.answers || {}).length}/${(state.activeExam.questions || []).length} answered</p>
            </div>
            <div class="exam-resume-banner__actions">
              <button type="button" class="btn btn--ghost btn--sm" data-action="discard-active">Discard</button>
              <button type="button" class="btn btn--primary btn--sm" data-action="resume-active">${icon('play', 14)}Resume Exam</button>
            </div>
          </div>`
        : '';

      const createTabHtml = `
        <div class="exam-setup-stack">
          <section class="glass exam-section">
            <div class="exam-section__head">
              <div>
                <span class="exam-step">Step 1</span>
                <h2>Upload or Select PDF Document</h2>
                <p class="muted small">Upload study notes, textbook chapters, or research PDFs. Existing OCR and PDF text extraction are reused automatically.</p>
              </div>
              ${
                state.selectedDoc
                  ? `<div class="exam-doc-actions">
                      <button type="button" class="btn btn--soft btn--sm" data-action="preview-doc">${icon('eye', 14)}Preview PDF</button>
                      <button type="button" class="btn btn--ghost btn--sm" data-action="remove-doc">${icon('x', 14)}Remove</button>
                    </div>`
                  : ''
              }
            </div>

            ${
              state.selectedDoc
                ? `
                  <div class="exam-selected-doc">
                    <div class="exam-selected-doc__icon">${icon('file', 24)}</div>
                    <div class="exam-selected-doc__info">
                      <strong>${escapeHtml(state.selectedDoc.title)}</strong>
                      <p class="muted small">
                        ${formatBytes(state.selectedDoc.size)} · ${state.pages.length} readable page${state.pages.length === 1 ? '' : 's'}
                        ${state.analysis ? ' · AI analyzed' : ' · Ready for analysis'}
                      </p>
                    </div>
                    <label class="btn btn--soft btn--sm exam-replace-label">
                      ${icon('upload', 14)}Replace PDF
                      <input type="file" accept="application/pdf,.pdf" id="examFileInput" hidden />
                    </label>
                  </div>`
                : `
                  <label class="exam-dropzone" id="examDropzone" for="examFileInput">
                    <input type="file" accept="application/pdf,.pdf" id="examFileInput" hidden />
                    <div class="exam-dropzone__icon">${icon('upload', 28)}</div>
                    <strong>Drop a PDF here or click to browse</strong>
                    <span class="muted small">Strictly PDF-grounded questions · Max 25 MB</span>
                    ${state.uploadBusy ? `<span class="exam-upload-status" id="examUploadStatus">${escapeHtml(state.uploadStatus)}</span>` : ''}
                  </label>`
            }

            ${state.uploadBusy && state.selectedDoc ? `<p class="exam-upload-inline" id="examUploadStatus"><span class="spinner spinner--sm"></span>${escapeHtml(state.uploadStatus)}</p>` : ''}
            ${state.uploadError ? `<p class="notice notice--error" role="alert">${icon('alert', 16)}<span>${escapeHtml(state.uploadError)}</span></p>` : ''}

            ${
              docs.length
                ? `<div class="exam-library-pick">
                    <label class="label" for="examLibrarySelect">Or pick a document from your Knowledge Library</label>
                    <select class="select" id="examLibrarySelect">
                      <option value="">Choose a library PDF...</option>
                      ${docs
                        .map(
                          (d) =>
                            `<option value="${escapeHtml(d.id)}" ${state.selectedDoc?.id === d.id ? 'selected' : ''}>${escapeHtml(d.title)}${d.pages ? ` (${d.pages} pages)` : ''}</option>`,
                        )
                        .join('')}
                    </select>
                  </div>`
                : ''
            }
          </section>

          <section class="glass exam-section">
            <div class="exam-section__head">
              <div>
                <span class="exam-step">Step 2</span>
                <h2>Choose AI Engine</h2>
                <p class="muted small">The selected engine handles PDF analysis, exam generation, and written-answer evaluation. Engines never switch silently.</p>
              </div>
              <button type="button" class="btn btn--ghost btn--sm" data-action="refresh-engines">${icon('retry', 14)}Check Status</button>
            </div>
            ${renderEngineCards()}
          </section>

          <section class="glass exam-section">
            <div class="exam-section__head">
              <div>
                <span class="exam-step">Step 3</span>
                <h2>AI Document Analysis</h2>
                <p class="muted small">Extract topics, chapters, definitions, formulas, and exam-suitable concepts directly from your PDF.</p>
              </div>
            </div>
            ${renderAnalysisPanel()}
          </section>

          <section class="glass exam-section">
            <div class="exam-section__head">
              <div>
                <span class="exam-step">Step 4</span>
                <h2>Configure Examination</h2>
                <p class="muted small">Customize question count, format, difficulty, timing, and marking scheme before generating.</p>
              </div>
              <div class="exam-total-badge">
                <span>Total Marks</span>
                <strong id="examTotalMarksPreview">${totalMarksPreview}</strong>
              </div>
            </div>

            <div class="exam-config-grid">
              <div class="exam-field exam-field--full">
                <label class="label" for="examTitleInput">Examination Title</label>
                <input class="input" id="examTitleInput" maxlength="120" value="${escapeHtml(state.config.title)}" placeholder="e.g., Operating Systems Midterm" />
              </div>

              <div class="exam-field exam-field--full">
                <span class="label">Examination Format</span>
                <div class="exam-format-toggle" role="radiogroup" aria-label="Examination format">
                  <button type="button" class="exam-format-btn ${state.config.format === 'mcq' ? 'is-selected' : ''}" data-format="mcq">
                    ${icon('checkCircle', 18)}
                    <div>
                      <strong>MCQ Examination</strong>
                      <span>Multiple-choice with instant grading &amp; optional negative marking</span>
                    </div>
                  </button>
                  <button type="button" class="exam-format-btn ${state.config.format === 'written' ? 'is-selected' : ''}" data-format="written">
                    ${icon('notes', 18)}
                    <div>
                      <strong>Written Examination</strong>
                      <span>Descriptive editor with AI rubric evaluation &amp; detailed feedback</span>
                    </div>
                  </button>
                </div>
              </div>

              <div class="exam-field">
                <label class="label" for="examNumQuestions">Number of Questions</label>
                <input class="input" id="examNumQuestions" type="number" min="1" max="30" value="${state.config.numQuestions}" />
              </div>

              <div class="exam-field">
                <label class="label" for="examDifficulty">Difficulty</label>
                <select class="select" id="examDifficulty">
                  ${['Easy', 'Medium', 'Hard', 'Mixed']
                    .map((d) => `<option value="${d}" ${state.config.difficulty === d ? 'selected' : ''}>${d}</option>`)
                    .join('')}
                </select>
              </div>

              <div class="exam-field">
                <label class="label" for="examDuration">Duration (minutes)</label>
                <input class="input" id="examDuration" type="number" min="5" max="240" value="${state.config.durationMinutes}" />
              </div>

              <div class="exam-field">
                <label class="label" for="examMarksPerQ">Marks per Question</label>
                <input class="input" id="examMarksPerQ" type="number" min="0.5" max="50" step="0.5" value="${state.config.marksPerQuestion}" />
              </div>

              ${
                state.config.format === 'mcq'
                  ? `<div class="exam-field exam-field--full exam-neg-row">
                      <label class="exam-check">
                        <input type="checkbox" id="examNegToggle" ${state.config.negativeMarking ? 'checked' : ''} />
                        <span>Enable negative marking for incorrect MCQ answers</span>
                      </label>
                      <div class="exam-neg-input" ${state.config.negativeMarking ? '' : 'hidden'}>
                        <label class="small muted" for="examNegMarks">Deduction per wrong answer</label>
                        <input class="input" id="examNegMarks" type="number" min="0" max="${state.config.marksPerQuestion}" step="0.25" value="${state.config.negativeMarksPerWrong}" />
                      </div>
                    </div>`
                  : ''
              }

              <div class="exam-field exam-field--full">
                <span class="label">Topic Scope</span>
                <p class="small muted">
                  ${
                    state.config.selectedTopics.length
                      ? `Focused on <strong>${state.config.selectedTopics.length}</strong> selected topic${state.config.selectedTopics.length === 1 ? '' : 's'}: ${state.config.selectedTopics.map((t) => escapeHtml(t)).join(', ')}.`
                      : 'All important topics identified in the PDF will be covered.'
                  }
                </p>
              </div>
            </div>

            ${state.generateError ? `<p class="notice notice--error" role="alert">${icon('alert', 16)}<span>${escapeHtml(state.generateError)}</span></p>` : ''}

            <div class="exam-generate-bar">
              <p class="muted small">
                ${
                  state.selectedDoc
                    ? `Generating with <strong>${escapeHtml(formatExamEngineName(state.provider))}</strong> from <strong>${escapeHtml(state.selectedDoc.title)}</strong>.`
                    : 'Upload or select a PDF document in Step 1 to generate an examination.'
                }
              </p>
              <button type="button" class="btn btn--primary btn--lg" data-action="generate" ${!state.selectedDoc || state.generating || state.uploadBusy ? 'disabled' : ''}>
                ${state.generating ? '<span class="spinner spinner--sm"></span>Generating Exam...' : `${icon('exam', 18)}Generate Examination`}
              </button>
            </div>
          </section>
        </div>`;

      const historyTabHtml = `
        <section class="glass exam-section">
          <div class="exam-section__head">
            <div>
              <h2>Examination History</h2>
              <p class="muted small">Review completed AI Exam Studio reports or retry pending written evaluations.</p>
            </div>
          </div>
          ${state.retryError ? `<p class="notice notice--error" role="alert">${icon('alert', 16)}<span>${escapeHtml(state.retryError)}</span></p>` : ''}
          ${
            history.length
              ? `<div class="exam-history-list">${history.map(renderHistoryRow).join('')}</div>`
              : `<div class="empty">
                  <div class="empty__icon">${icon('exam', 28)}</div>
                  <h3>No examinations yet</h3>
                  <p>Upload a PDF in the Create Exam tab to generate your first AI-graded MCQ or Written examination.</p>
                  <button type="button" class="btn btn--primary btn--sm" data-hub-tab="create">Create First Exam</button>
                </div>`
          }
        </section>`;

      return `
        <div class="exam-studio">
          <header class="page-head exam-hero">
            <div>
              <h1 class="page-head__title">AI Exam Studio</h1>
              <p class="page-head__sub">Generate timed MCQ &amp; Written examinations directly from your PDFs with real AI evaluation and answer-key protection.</p>
            </div>
            <div class="exam-tabs" role="tablist" aria-label="AI Exam Studio sections">
              <button type="button" class="exam-tab ${state.hubTab === 'create' ? 'is-active' : ''}" role="tab" aria-selected="${state.hubTab === 'create'}" data-hub-tab="create">${icon('plus', 15)}Create Exam</button>
              <button type="button" class="exam-tab ${state.hubTab === 'history' ? 'is-active' : ''}" role="tab" aria-selected="${state.hubTab === 'history'}" data-hub-tab="history">${icon('clock', 15)}History ${history.length ? `<span class="exam-tab__count">${history.length}</span>` : ''}</button>
            </div>
          </header>

          ${resumeBanner}
          ${state.hubTab === 'create' ? createTabHtml : historyTabHtml}
        </div>`;
    };

    const renderExamRunner = () => {
      const exam = state.activeExam;
      if (!exam || !Array.isArray(exam.questions) || !exam.questions.length) {
        state.view = 'hub';
        return renderHub();
      }

      const questions = exam.questions;
      if (state.currentIndex >= questions.length) state.currentIndex = questions.length - 1;
      if (state.currentIndex < 0) state.currentIndex = 0;

      const q = questions[state.currentIndex];
      const answers = exam.answers || {};
      const marked = exam.markedForReview || {};
      const currentVal = answers[q.id];
      const isMarked = Boolean(marked[q.id]);
      const rem = remainingSeconds();

      const answeredCount = questions.filter((item) => {
        const v = answers[item.id];
        return item.type === 'mcq' ? v !== undefined && v !== null && v !== '' : String(v || '').trim().length > 0;
      }).length;
      const markedCount = questions.filter((item) => marked[item.id]).length;

      const answerAreaHtml =
        q.type === 'mcq'
          ? `
            <div class="exam-mcq-options" role="radiogroup" aria-label="Answer options">
              ${q.options
                .map((opt, idx) => {
                  const selected = currentVal !== undefined && currentVal !== null && Number(currentVal) === idx;
                  return `
                    <button type="button" class="exam-option ${selected ? 'is-selected' : ''}" role="radio" aria-checked="${selected}" data-select-option="${idx}" ${state.submitting ? 'disabled' : ''}>
                      <span class="exam-option__letter">${OPTION_LETTERS[idx] || idx + 1}</span>
                      <span class="exam-option__text">${renderMathHtml(opt)}</span>
                    </button>`;
                })
                .join('')}
            </div>`
          : `
            <div class="exam-written-box">
              <div class="exam-written-box__meta">
                <span>${escapeHtml(EXPECTED_LENGTH_HINT[q.expectedLength] || 'Write a clear, complete response')}</span>
                <span id="examWordCount">${countWords(currentVal)} words</span>
              </div>
              <textarea
                id="examWrittenInput"
                class="exam-written-editor"
                rows="10"
                placeholder="Type your detailed answer here..."
                ${state.submitting ? 'disabled' : ''}
              >${escapeHtml(currentVal || '')}</textarea>
              <p class="exam-written-box__hint">Answers are auto-saved as you type. Model answers and marking criteria remain hidden until after submission.</p>
            </div>`;

      return `
        <div class="exam-runner">
          <header class="glass exam-runner__bar">
            <div class="exam-runner__title-wrap">
              <h1>${escapeHtml(exam.title)}</h1>
              <div class="exam-runner__meta">
                <span class="exam-pill exam-pill--${exam.format === 'written' ? 'violet' : 'blue'}">${exam.format === 'written' ? 'Written' : 'MCQ'}</span>
                <span class="exam-pill exam-pill--slate">${escapeHtml(formatExamEngineName(exam.provider))}</span>
                <span class="muted small">${escapeHtml(String(exam.totalMarks))} marks</span>
              </div>
            </div>
            <div class="exam-runner__right">
              <div class="exam-timer ${rem <= 60 ? 'is-critical' : rem <= 300 ? 'is-warning' : ''}" id="examTimerBox" aria-live="polite">
                ${icon('clock', 16)}
                <span id="examTimerValue">${formatDurationClock(rem)}</span>
              </div>
              <button type="button" class="btn btn--primary" data-action="open-submit" ${state.submitting ? 'disabled' : ''}>
                ${state.submitting ? '<span class="spinner spinner--sm"></span>Grading...' : `${icon('checkCircle', 16)}Submit Exam`}
              </button>
            </div>
          </header>

          ${
            state.submitError
              ? `<div class="notice notice--error" role="alert">
                  ${icon('alert', 18)}
                  <div class="exam-error-body">
                    <strong>Submission evaluation failed</strong>
                    <p>${escapeHtml(state.submitError)}</p>
                    <div class="exam-error-actions">
                      <button type="button" class="btn btn--primary btn--sm" data-action="retry-submit">${icon('retry', 14)}Retry with ${escapeHtml(formatExamEngineName(exam.provider))}</button>
                      <button type="button" class="btn btn--soft btn--sm" data-action="back-hub">Save &amp; Return to Studio</button>
                    </div>
                  </div>
                </div>`
              : ''
          }

          <div class="exam-runner__grid">
            <main class="glass exam-question-card">
              <div class="exam-question-card__head">
                <span class="exam-q-index">Question ${state.currentIndex + 1} of ${questions.length}</span>
                <div class="exam-q-tags">
                  <span class="exam-pill exam-pill--blue">${escapeHtml(String(q.marks ?? q.maxMarks ?? 1))} mark${(q.marks ?? q.maxMarks ?? 1) === 1 ? '' : 's'}</span>
                  ${q.topic ? `<span class="exam-pill exam-pill--slate">${escapeHtml(q.topic)}</span>` : ''}
                  ${q.chapter ? `<span class="muted small">${escapeHtml(q.chapter)}</span>` : ''}
                  ${q.page ? `<span class="muted small">p.${q.page}</span>` : ''}
                </div>
              </div>

              <div class="exam-question-card__stem">${renderMathHtml(q.question)}</div>
              ${answerAreaHtml}

              <footer class="exam-question-card__foot">
                <div class="exam-foot-left">
                  <button type="button" class="btn btn--soft btn--sm" data-action="toggle-review" ${state.submitting ? 'disabled' : ''}>
                    ${icon('pin', 14)}${isMarked ? 'Unmark Review' : 'Mark for Review'}
                  </button>
                  <button type="button" class="btn btn--ghost btn--sm" data-action="clear-answer" ${state.submitting ? 'disabled' : ''}>Clear Answer</button>
                </div>
                <div class="exam-foot-right">
                  <button type="button" class="btn btn--soft" data-action="prev-q" ${state.currentIndex === 0 || state.submitting ? 'disabled' : ''}>${icon('chevronLeft', 16)}Previous</button>
                  ${
                    state.currentIndex < questions.length - 1
                      ? `<button type="button" class="btn btn--primary" data-action="next-q" ${state.submitting ? 'disabled' : ''}>Next${icon('chevronRight', 16)}</button>`
                      : `<button type="button" class="btn btn--primary" data-action="open-submit" ${state.submitting ? 'disabled' : ''}>Review &amp; Submit</button>`
                  }
                </div>
              </footer>
            </main>

            <aside class="glass exam-palette">
              <h3>Question Palette</h3>
              <div class="exam-palette__stats">
                <span><strong>${answeredCount}</strong> Answered</span>
                <span><strong>${questions.length - answeredCount}</strong> Left</span>
                <span><strong>${markedCount}</strong> Review</span>
              </div>
              <div class="exam-palette__grid">
                ${questions
                  .map((item, idx) => {
                    const v = answers[item.id];
                    const isAns = item.type === 'mcq' ? v !== undefined && v !== null && v !== '' : String(v || '').trim().length > 0;
                    const isRev = Boolean(marked[item.id]);
                    const cls = [
                      'exam-palette__btn',
                      idx === state.currentIndex ? 'is-current' : '',
                      isAns && isRev ? 'is-answered-review' : isRev ? 'is-review' : isAns ? 'is-answered' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return `<button type="button" class="${cls}" data-jump-q="${idx}" aria-label="Question ${idx + 1}">${idx + 1}</button>`;
                  })
                  .join('')}
              </div>
              <div class="exam-palette__legend">
                <span><i class="is-answered"></i>Answered</span>
                <span><i class="is-review"></i>Marked</span>
                <span><i class="is-answered-review"></i>Answered + Review</span>
                <span><i></i>Unanswered</span>
              </div>
              <button type="button" class="btn btn--ghost btn--sm exam-palette__exit" data-action="back-hub" ${state.submitting ? 'disabled' : ''}>Save &amp; Exit to Studio</button>
            </aside>
          </div>
        </div>`;
    };

    const renderResults = () => {
      const r = state.result;
      if (!r) {
        state.view = 'hub';
        return renderHub();
      }

      const band = scoreBand(r.percentage || 0);
      const isMcq = r.format === 'mcq';
      const questions = Array.isArray(r.questionResults) ? r.questionResults : [];
      const topicPerf = Array.isArray(r.topicPerformance) ? r.topicPerformance : [];
      const strengths = Array.isArray(r.strengths) ? r.strengths : [];
      const weaknesses = Array.isArray(r.weaknesses) ? r.weaknesses : [];
      const improvementQs = Array.isArray(r.improvementQuestions) ? r.improvementQuestions : [];

      const reviewHtml = questions
        .map((q) => {
          if (isMcq) {
            const badgeClass =
              q.status === 'correct' ? 'good' : q.status === 'unanswered' ? 'warn' : 'bad';
            const statusLabel =
              q.status === 'correct' ? 'Correct' : q.status === 'unanswered' ? 'Unanswered' : 'Incorrect';
            return `
              <article class="glass exam-review-item" id="review-${escapeHtml(q.id)}">
                <header class="exam-review-item__head">
                  <div class="exam-review-item__meta">
                    <span class="exam-q-index">Q${q.number}</span>
                    <span class="exam-pill exam-pill--${badgeClass}">${statusLabel}</span>
                    <span class="exam-pill exam-pill--slate">${escapeHtml(q.topic || 'General')}</span>
                    ${q.page ? `<span class="muted small">p.${q.page}</span>` : ''}
                  </div>
                  <strong class="exam-review-score">${q.marksAwarded > 0 ? '+' : ''}${q.marksAwarded} / ${q.maxMarks}</strong>
                </header>
                <div class="exam-review-item__q">${renderMathHtml(q.question)}</div>
                <div class="exam-review-options">
                  ${(q.options || [])
                    .map((opt, idx) => {
                      const isCorrect = idx === q.correctAnswer;
                      const isChosen = q.studentAnswer !== null && q.studentAnswer !== undefined && Number(q.studentAnswer) === idx;
                      const cls = isCorrect ? 'is-correct' : isChosen ? 'is-wrong' : '';
                      return `
                        <div class="exam-review-opt ${cls}">
                          <strong>${OPTION_LETTERS[idx]}.</strong>
                          <span>${renderMathHtml(opt)}</span>
                          ${isCorrect ? '<em>Correct</em>' : isChosen ? '<em>Your answer</em>' : ''}
                        </div>`;
                    })
                    .join('')}
                </div>
                ${q.explanation ? `<p class="exam-review-explain"><strong>Explanation:</strong> ${renderMathHtml(q.explanation)}</p>` : ''}
              </article>`;
          }

          const pct = q.maxMarks > 0 ? Math.round((q.marksAwarded / q.maxMarks) * 100) : 0;
          const badgeClass = pct >= 75 ? 'good' : pct >= 40 ? 'warn' : 'bad';
          return `
            <article class="glass exam-review-item" id="review-${escapeHtml(q.id)}">
              <header class="exam-review-item__head">
                <div class="exam-review-item__meta">
                  <span class="exam-q-index">Q${q.number}</span>
                  <span class="exam-pill exam-pill--${badgeClass}">${pct}%</span>
                  <span class="exam-pill exam-pill--slate">${escapeHtml(q.topic || 'General')}</span>
                  ${q.page ? `<span class="muted small">p.${q.page}</span>` : ''}
                </div>
                <strong class="exam-review-score">${q.marksAwarded} / ${q.maxMarks} marks</strong>
              </header>
              <div class="exam-review-item__q">${renderMathHtml(q.question)}</div>

              <div class="exam-review-cols">
                <div class="exam-answer-box">
                  <h5>Your Answer</h5>
                  <p>${q.studentAnswer ? renderMathHtml(q.studentAnswer).replace(/\n/g, '<br />') : '<em class="muted">Not attempted</em>'}</p>
                </div>
                <div class="exam-answer-box exam-answer-box--model">
                  <h5>Model Answer</h5>
                  <p>${renderMathHtml(q.modelAnswer || '').replace(/\n/g, '<br />')}</p>
                </div>
              </div>

              <div class="exam-feedback-box">
                <p><strong>AI Feedback:</strong> ${renderMathHtml(q.feedback || '')}</p>
                ${
                  q.missingConcepts?.length
                    ? `<div class="exam-feedback-list"><strong>Missing concepts:</strong><ul>${q.missingConcepts.map((m) => `<li>${renderMathHtml(m)}</li>`).join('')}</ul></div>`
                    : ''
                }
                ${
                  q.mistakes?.length
                    ? `<div class="exam-feedback-list is-warn"><strong>Corrections / mistakes:</strong><ul>${q.mistakes.map((m) => `<li>${renderMathHtml(m)}</li>`).join('')}</ul></div>`
                    : ''
                }
                ${
                  q.markingCriteria?.length
                    ? `<div class="exam-feedback-list"><strong>Marking criteria used:</strong><ul>${q.markingCriteria.map((c) => `<li>${renderMathHtml(c)}</li>`).join('')}</ul></div>`
                    : ''
                }
              </div>
            </article>`;
        })
        .join('');

      return `
        <div class="exam-results">
          <section class="glass exam-results-hero">
            <div class="exam-results-ring-wrap">
              <svg class="ring" viewBox="0 0 120 120" width="128" height="128" aria-label="${r.percentage}% score">
                <circle class="ring__track" cx="60" cy="60" r="52" />
                <circle class="ring__fill ring__fill--${band.tone}" cx="60" cy="60" r="52" data-ring="${r.percentage}" />
              </svg>
              <div class="exam-results-ring-label">
                <strong>${r.percentage}%</strong>
                <span>${escapeHtml(band.label)}</span>
              </div>
            </div>

            <div class="exam-results-hero__info">
              <div class="exam-runner__meta">
                <span class="exam-pill exam-pill--${isMcq ? 'blue' : 'violet'}">${isMcq ? 'MCQ Exam' : 'Written Exam'}</span>
                <span class="exam-pill exam-pill--teal">${escapeHtml(formatExamEngineName(r.provider))}</span>
                <span class="muted small">${icon('clock', 13)}Time: ${formatClockTaken(r.timeTakenSeconds)}</span>
              </div>
              <h1>${escapeHtml(r.title)}</h1>
              <p class="exam-results-scoreline">
                <strong>${r.totalMarks}</strong> / ${r.maxMarks} marks obtained
                ${isMcq && r.negativeDeduction > 0 ? `<span class="exam-neg-note">(${r.negativeDeduction} negative deduction)</span>` : ''}
              </p>
              <p class="exam-results-summary">${renderMathHtml(r.summary || '')}</p>
              <div class="exam-results-actions">
                <button type="button" class="btn btn--primary" data-action="scroll-review">${icon('eye', 16)}Review Answers</button>
                <button type="button" class="btn btn--soft" data-action="same-pdf-new">${icon('plus', 16)}New Exam (Same PDF)</button>
                <button type="button" class="btn btn--soft" data-action="retry-exam">${icon('retry', 16)}Retry Exam</button>
                <button type="button" class="btn btn--ghost" data-action="back-hub">Back to Studio</button>
              </div>
            </div>
          </section>

          <div class="exam-results-stats">
            ${
              isMcq
                ? `
                  <div class="glass exam-stat-card"><span>Correct</span><strong class="is-good">${r.correctCount ?? 0}</strong></div>
                  <div class="glass exam-stat-card"><span>Incorrect</span><strong class="is-bad">${r.incorrectCount ?? 0}</strong></div>
                  <div class="glass exam-stat-card"><span>Unanswered</span><strong class="is-warn">${r.unansweredCount ?? 0}</strong></div>
                  <div class="glass exam-stat-card"><span>Negative Deducted</span><strong>${r.negativeDeduction ?? 0}</strong></div>`
                : questions
                    .map(
                      (q) =>
                        `<div class="glass exam-stat-card"><span>Q${q.number} · ${escapeHtml((q.topic || '').slice(0, 18))}</span><strong>${q.marksAwarded}/${q.maxMarks}</strong>${progressBar(q.maxMarks > 0 ? (q.marksAwarded / q.maxMarks) * 100 : 0, { label: `Question ${q.number}` })}</div>`,
                    )
                    .join('')
            }
          </div>

          <div class="exam-results-insights">
            <section class="glass exam-section">
              <h3>Performance by Topic</h3>
              <div class="exam-topic-bars">
                ${topicPerf
                  .map(
                    (t) => `
                      <div class="exam-topic-bar">
                        <div class="exam-topic-bar__row">
                          <strong>${escapeHtml(t.topic)}</strong>
                          <span>${t.marksObtained}/${t.maxMarks} (${t.percentage}%)</span>
                        </div>
                        ${progressBar(t.percentage, { label: t.topic, tone: t.percentage >= 70 ? 'progress--good' : t.percentage < 50 ? 'progress--warn' : '' })}
                      </div>`,
                  )
                  .join('')}
              </div>
            </section>

            <section class="glass exam-section">
              <h3>Strengths &amp; Focus Areas</h3>
              <div class="exam-sw-grid">
                <div>
                  <h4 class="is-good">Strengths</h4>
                  ${strengths.length ? `<ul>${strengths.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : '<p class="muted small">Keep practicing to build strong high-scoring topics.</p>'}
                </div>
                <div>
                  <h4 class="is-warn">Needs Improvement</h4>
                  ${weaknesses.length ? `<ul>${weaknesses.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : '<p class="muted small">No weak topics flagged in this attempt.</p>'}
                </div>
              </div>
              ${
                improvementQs.length
                  ? `<div class="exam-improve-jumps">
                      <span class="small muted">Jump to review:</span>
                      ${improvementQs.map((iq) => `<button type="button" class="exam-jump-chip" data-scroll-q="${escapeHtml(iq.id)}">Q${iq.number} · ${escapeHtml(iq.reason)}</button>`).join('')}
                    </div>`
                  : ''
              }
            </section>
          </div>

          <section class="exam-review-section" id="examReviewSection">
            <h2>Detailed Question-by-Question Review</h2>
            <div class="exam-review-list">${reviewHtml}</div>
          </section>
        </div>`;
    };

    const render = () => {
      if (destroyed) return;
      if (state.view === 'exam') {
        container.innerHTML = renderExamRunner();
      } else if (state.view === 'results') {
        container.innerHTML = renderResults();
        hydrateProgress(container);
      } else {
        container.innerHTML = renderHub();
      }
      bindDynamicInputs();
    };

    const bindDynamicInputs = () => {
      const fileInput = $('#examFileInput', container);
      if (fileInput) {
        fileInput.addEventListener('change', (e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileUpload(file);
          fileInput.value = '';
        });
      }

      const dropzone = $('#examDropzone', container);
      if (dropzone) {
        ['dragenter', 'dragover'].forEach((evt) => {
          dropzone.addEventListener(evt, (e) => {
            e.preventDefault();
            dropzone.classList.add('is-dragover');
          });
        });
        ['dragleave', 'drop'].forEach((evt) => {
          dropzone.addEventListener(evt, (e) => {
            e.preventDefault();
            dropzone.classList.remove('is-dragover');
          });
        });
        dropzone.addEventListener('drop', (e) => {
          const file = e.dataTransfer?.files?.[0];
          if (file) void handleFileUpload(file);
        });
      }

      const libSelect = $('#examLibrarySelect', container);
      if (libSelect) {
        libSelect.addEventListener('change', () => {
          if (libSelect.value) void handleSelectLibraryDoc(libSelect.value);
        });
      }

      const updateTotalPreview = () => {
        const num = Number($('#examNumQuestions', container)?.value) || 0;
        const marks = Number($('#examMarksPerQ', container)?.value) || 0;
        const preview = $('#examTotalMarksPreview', container);
        if (preview) preview.textContent = String(Math.round(num * marks * 100) / 100);
      };

      ['#examNumQuestions', '#examMarksPerQ'].forEach((sel) => {
        const el = $(sel, container);
        if (el) el.addEventListener('input', updateTotalPreview);
      });

      const negToggle = $('#examNegToggle', container);
      if (negToggle) {
        negToggle.addEventListener('change', () => {
          state.config.negativeMarking = negToggle.checked;
          const wrap = $('.exam-neg-input', container);
          if (wrap) wrap.hidden = !negToggle.checked;
        });
      }

      const writtenEditor = $('#examWrittenInput', container);
      if (writtenEditor && state.activeExam) {
        const q = state.activeExam.questions[state.currentIndex];
        writtenEditor.addEventListener('input', () => {
          if (!state.activeExam || !q) return;
          state.activeExam.answers = state.activeExam.answers || {};
          state.activeExam.answers[q.id] = writtenEditor.value;
          const wc = $('#examWordCount', container);
          if (wc) wc.textContent = `${countWords(writtenEditor.value)} words`;
          scheduleAutoSave();
        });
      }
    };

    const onClick = async (event) => {
      const target = event.target.closest('button, [data-action]');
      if (!target || !container.contains(target)) return;

      if (target.dataset.hubTab) {
        state.hubTab = target.dataset.hubTab;
        render();
        return;
      }

      if (target.dataset.selectEngine) {
        state.provider = target.dataset.selectEngine;
        state.analysisError = '';
        state.generateError = '';
        render();
        return;
      }

      if (target.dataset.format) {
        syncConfigFromDom();
        state.config.format = target.dataset.format;
        if (target.dataset.format === 'written') {
          state.config.numQuestions = Math.min(state.config.numQuestions, 6);
          state.config.marksPerQuestion = 10;
          state.config.durationMinutes = Math.max(state.config.durationMinutes, 30);
          state.config.negativeMarking = false;
        } else {
          state.config.marksPerQuestion = 2;
          state.config.numQuestions = Math.max(state.config.numQuestions, 5);
        }
        render();
        return;
      }

      if (target.dataset.toggleTopic) {
        syncConfigFromDom();
        const topic = target.dataset.toggleTopic;
        const set = new Set(state.config.selectedTopics);
        if (set.has(topic)) set.delete(topic);
        else set.add(topic);
        state.config.selectedTopics = [...set];
        render();
        return;
      }

      if (target.dataset.selectOption !== undefined && state.activeExam) {
        const q = state.activeExam.questions[state.currentIndex];
        if (!q || q.type !== 'mcq') return;
        state.activeExam.answers = state.activeExam.answers || {};
        state.activeExam.answers[q.id] = Number(target.dataset.selectOption);
        persistActive();
        render();
        return;
      }

      if (target.dataset.jumpQ !== undefined && state.activeExam) {
        state.currentIndex = Number(target.dataset.jumpQ);
        persistActive();
        render();
        return;
      }

      if (target.dataset.scrollQ) {
        const node = document.getElementById(`review-${target.dataset.scrollQ}`);
        if (node) node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      if (target.dataset.openResult) {
        const entry = getExamHistory().find((h) => h.examId === target.dataset.openResult);
        if (entry?.report) {
          state.result = entry.report;
          state.view = 'results';
          render();
          window.scrollTo({ top: 0 });
        }
        return;
      }

      if (target.dataset.retryEval) {
        const entry = getExamHistory().find((h) => h.examId === target.dataset.retryEval);
        if (entry) void performSubmit({ retryEntry: entry });
        return;
      }

      if (target.dataset.deleteHistory) {
        const id = target.dataset.deleteHistory;
        const ok = await confirmModal({
          title: 'Delete Exam Record?',
          message: 'This removes the saved exam report from your local history.',
          confirmLabel: 'Delete',
          danger: true,
        });
        if (ok) {
          removeExamHistory(id);
          render();
        }
        return;
      }

      const action = target.dataset.action;
      if (!action) return;

      if (action === 'refresh-engines') {
        void loadEngines();
        return;
      }
      if (action === 'preview-doc' && state.selectedDoc) {
        void openDocument(state.selectedDoc);
        return;
      }
      if (action === 'remove-doc') {
        state.selectedDoc = null;
        state.selectedFile = null;
        state.pages = [];
        state.analysis = null;
        state.analysisError = '';
        state.generateError = '';
        state.config = defaultConfig();
        render();
        return;
      }
      if (action === 'clear-topics') {
        state.config.selectedTopics = [];
        render();
        return;
      }
      if (action === 'analyze') {
        void runAnalysis();
        return;
      }
      if (action === 'generate') {
        void runGenerateExam();
        return;
      }
      if (action === 'resume-active' && state.activeExam) {
        state.view = 'exam';
        render();
        startTimer();
        return;
      }
      if (action === 'discard-active' && state.activeExam) {
        const ok = await confirmModal({
          title: 'Discard Active Exam?',
          message: 'Your saved answers for this in-progress exam will be cleared.',
          confirmLabel: 'Discard',
          danger: true,
        });
        if (ok) {
          const oldId = state.activeExam.examId;
          clearActiveExam();
          state.activeExam = null;
          void discardExamSession(oldId);
          render();
        }
        return;
      }
      if (action === 'prev-q' && state.activeExam && state.currentIndex > 0) {
        state.currentIndex -= 1;
        persistActive();
        render();
        return;
      }
      if (action === 'next-q' && state.activeExam && state.currentIndex < state.activeExam.questions.length - 1) {
        state.currentIndex += 1;
        persistActive();
        render();
        return;
      }
      if (action === 'toggle-review' && state.activeExam) {
        const q = state.activeExam.questions[state.currentIndex];
        state.activeExam.markedForReview = state.activeExam.markedForReview || {};
        state.activeExam.markedForReview[q.id] = !state.activeExam.markedForReview[q.id];
        persistActive();
        render();
        return;
      }
      if (action === 'clear-answer' && state.activeExam) {
        const q = state.activeExam.questions[state.currentIndex];
        if (state.activeExam.answers) delete state.activeExam.answers[q.id];
        persistActive();
        render();
        return;
      }
      if (action === 'open-submit') {
        openSubmitModal();
        return;
      }
      if (action === 'retry-submit') {
        void performSubmit();
        return;
      }
      if (action === 'back-hub') {
        stopTimer();
        clearAutoSave();
        persistActive();
        state.view = 'hub';
        render();
        window.scrollTo({ top: 0 });
        return;
      }
      if (action === 'scroll-review') {
        const el = $('#examReviewSection', container);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      if (action === 'same-pdf-new' || action === 'retry-exam') {
        stopTimer();
        const docId = state.result?.docId;
        state.view = 'hub';
        state.hubTab = 'create';
        if (docId && (!state.selectedDoc || state.selectedDoc.id !== docId)) {
          await handleSelectLibraryDoc(docId);
        }
        render();
        window.scrollTo({ top: 0 });
        toast.info(
          action === 'retry-exam'
            ? 'Configure or generate a fresh attempt from the same PDF.'
            : 'Ready to generate another examination from this PDF.',
        );
      }
    };

    container.addEventListener('click', onClick);

    // Check if there is an active exam whose server session expired
    if (state.activeExam) {
      void checkExamSession(state.activeExam.examId)
        .then((info) => {
          if (destroyed) return;
          if (!info.exists) {
            state.pendingNotice = 'Previous active exam session expired on the server.';
          }
        })
        .catch(() => {});
    }

    render();
    void loadEngines();

    return () => {
      destroyed = true;
      stopTimer();
      clearAutoSave();
      container.removeEventListener('click', onClick);
    };
  },
};
