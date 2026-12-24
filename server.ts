import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, type Part } from '@google/genai';
import { createWeissAiRouter } from './server/weiss-ai-proxy.ts';
import { createResourceGetterRouter } from './server/resource-getter.ts';
import { createExamStudioRouter } from './server/exam-studio.ts';
import { createRequireFirebaseAuth } from './server/firebase-auth.ts';
import { createWelcomeEmailRouter } from './server/welcome-email.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

let cachedTtsClient: GoogleGenAI | null = null;
function getTtsClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  if (!cachedTtsClient) {
    cachedTtsClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsClient;
}

async function generateWithRetry(ai: GoogleGenAI, params: Parameters<GoogleGenAI['models']['generateContent']>[0]) {
  try {
    return await ai.models.generateContent(params);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const anyErr = err as { status?: number };
    const transient = anyErr?.status === 503 || anyErr?.status === 429 || msg.includes('503') || msg.includes('UNAVAILABLE');
    if (!transient) throw err;
    await new Promise((r) => setTimeout(r, 450));
    return ai.models.generateContent({ ...params, model: FALLBACK_MODEL });
  }
}

interface PageText {
  page: number;
  text: string;
}

interface SourcePayload {
  id?: string;
  title: string;
  subject?: string;
  tags?: string[];
  source?: string;
  pages?: PageText[];
}

function buildSourceContext(sources: SourcePayload[], maxChars = 90000): { context: string; hasPdfText: boolean } {
  let remaining = maxChars;
  let hasPdfText = false;
  const blocks: string[] = [];

  for (const src of sources) {
    const tagList = Array.isArray(src.tags) && src.tags.length ? src.tags.join(', ') : '';
    const meta = [src.subject ? `Subject: ${src.subject}` : '', tagList ? `Tags: ${tagList}` : ''].filter(Boolean).join(' | ');
    const header = `=== SOURCE: ${src.title}${meta ? ` (${meta})` : ''} ===`;
    if (Array.isArray(src.pages) && src.pages.length > 0) {
      hasPdfText = true;
      const pageLines: string[] = [header];
      for (const p of src.pages) {
        const clean = String(p.text || '').replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        const entry = `[Page ${p.page}] ${clean}`;
        if (entry.length > remaining) {
          if (remaining > 200) {
            pageLines.push(entry.slice(0, remaining) + '...');
            remaining = 0;
          }
          break;
        }
        pageLines.push(entry);
        remaining -= entry.length;
      }
      blocks.push(pageLines.join('\n'));
    } else {
      const tagText = tagList ? `Topics/Tags: ${tagList}` : 'No extracted PDF text (sample entry)';
      blocks.push(`${header}\n${tagText}`);
    }
    if (remaining <= 0) break;
  }

  return { context: blocks.join('\n\n'), hasPdfText };
}

function formatError(err: unknown): { status: number; detail: string } {
  const message = err instanceof Error ? err.message : 'Unexpected server error';
  if (message.includes('GEMINI_API_KEY')) {
    return { status: 503, detail: message };
  }
  const anyErr = err as { status?: number };
  const status = typeof anyErr?.status === 'number' && anyErr.status >= 400 ? anyErr.status : 500;
  return { status, detail: message };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '40mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      aiReady: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  const requireAuth = createRequireFirebaseAuth();

  // Transactional one-time welcome email service (Resend / Brevo, backend-only secrets)
  app.use('/api/email', requireAuth, createWelcomeEmailRouter());

  // Independent WEISS AI backend proxy (local laptop or cloud GPU; never falls back to Gemini)
  app.use('/api/weiss', requireAuth, createWeissAiRouter());

  // Independent Resource Getter (real web & open-access PDF discovery, verification, and safe downloads)
  app.use('/api/resources', createResourceGetterRouter());

  // AI Exam Studio (separate exam workflow with pre-submission answer-key protection and strict engine routing)
  app.use(
    '/api/exam',
    requireAuth,
    createExamStudioRouter({
      getAiClient,
      generateWithRetry,
      buildSourceContext,
      formatError,
      modelName: MODEL,
    }),
  );

  app.post('/api/chat', requireAuth, async (req, res) => {
    try {
      const { question, history = [], sources = [], mode = 'notebook' } = req.body ?? {};
      if (!question || typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ detail: 'Please provide a question.' });
        return;
      }

      const isGeneralMode = mode === 'general';
      const ai = getAiClient();
      const { context, hasPdfText } = isGeneralMode
        ? { context: '', hasPdfText: false }
        : buildSourceContext(Array.isArray(sources) ? sources : []);

      const historyText = Array.isArray(history)
        ? history
            .slice(-6)
            .map((m: { role?: string; content?: string }) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '')}`)
            .join('\n')
        : '';

      const diagramGuide =
        'OPTIONAL DIAGRAM/FLOWCHART: Include a "diagram" object ONLY when the user requests a diagram/flowchart OR when a multi-step process, algorithm, decision branch, architecture, lifecycle, or hierarchy is much clearer visually. Use 3-to-9 concise nodes (id, short 2-5 word label, kind: start|process|decision|end) and directed edges (from, to, optional short label). Omit diagram (or leave nodes empty) for simple direct questions.';

      const systemInstruction = isGeneralMode
        ? [
            'You are MINDORA AI, a helpful general-purpose AI assistant.',
            'Answer general questions clearly, accurately, and concisely using your general knowledge.',
            'Format any mathematical, physics, or chemical equations clearly in LaTeX using $...$ for inline formulas and $$...$$ for standalone equations.',
            diagramGuide,
            'Do not reference uploaded PDFs or notebook documents unless the user pasted content directly into their question.',
            'Always return sources as an empty array [].',
          ].join(' ')
        : hasPdfText
          ? [
              'You are MINDORA AI, a focused academic study assistant.',
              'Answer the student question using the provided PDF source text whenever relevant.',
              'Cite exact document titles and page numbers in the sources array with short verbatim snippets.',
              'Format mathematical, physics, electrical, and chemical equations cleanly in LaTeX ($...$ inline, $$...$$ display) while preserving exact coefficients and symbols from the sources.',
              diagramGuide,
              'If the uploaded PDFs do not contain the answer, state that clearly rather than inventing citations.',
              'Keep answers clear, concise, and helpful for studying.',
            ].join(' ')
          : [
              'You are MINDORA AI, a focused study and knowledge assistant.',
              'The currently selected sources are library entries without full PDF text.',
              'Give a clear, accurate educational explanation tailored to the selected document title(s), tags, and topic.',
              'Format equations and formulas cleanly in LaTeX ($...$ inline, $$...$$ display).',
              diagramGuide,
              'Remind the student briefly in one sentence if helpful that uploading a PDF enables exact page-cited answers.',
              'Do not invent fake page snippets when no PDF text is provided; leave sources empty unless PDF text is present.',
            ].join(' ');

      const prompt = isGeneralMode
        ? [historyText ? `Recent conversation:\n${historyText}` : '', `Question: ${question.trim()}`]
            .filter(Boolean)
            .join('\n\n')
        : [
            context ? `Selected study sources:\n${context}` : 'No sources selected.',
            historyText ? `Recent conversation:\n${historyText}` : '',
            `Student question: ${question.trim()}`,
          ]
            .filter(Boolean)
            .join('\n\n');

      const response = await generateWithRetry(ai, {
        model: MODEL,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              heading: {
                type: Type.STRING,
                description: 'A concise 3-to-7 word heading summarizing the response.',
              },
              answer: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '1 to 3 concise paragraphs answering the question.',
              },
              bullets: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Optional key bullet points supporting the answer.',
              },
              sources: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    doc: { type: Type.STRING },
                    page: { type: Type.INTEGER },
                    snippet: { type: Type.STRING },
                  },
                  required: ['doc', 'page', 'snippet'],
                },
                description: 'Citations from PDFs that have page text. Empty in general mode.',
              },
              diagram: {
                type: Type.OBJECT,
                nullable: true,
                description: 'Optional flowchart or architecture diagram when requested or helpful for workflows/processes.',
                properties: {
                  title: { type: Type.STRING },
                  type: { type: Type.STRING, description: 'One of: flowchart, hierarchy, cycle, architecture' },
                  nodes: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        label: { type: Type.STRING },
                        kind: { type: Type.STRING, description: 'One of: start, process, decision, end' },
                      },
                      required: ['id', 'label', 'kind'],
                    },
                  },
                  edges: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        from: { type: Type.STRING },
                        to: { type: Type.STRING },
                        label: { type: Type.STRING },
                      },
                      required: ['from', 'to'],
                    },
                  },
                },
                required: ['title', 'type', 'nodes', 'edges'],
              },
            },
            required: ['heading', 'answer', 'bullets', 'sources'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const rawDiag = parsed.diagram && typeof parsed.diagram === 'object' ? parsed.diagram : null;
      const diagNodes = Array.isArray(rawDiag?.nodes) ? rawDiag.nodes.filter((n: { label?: string }) => n && n.label) : [];
      const diagram =
        diagNodes.length >= 2
          ? {
              title: String(rawDiag.title || parsed.heading || 'Flowchart'),
              type: String(rawDiag.type || 'flowchart'),
              nodes: diagNodes.slice(0, 12),
              edges: Array.isArray(rawDiag.edges) ? rawDiag.edges : [],
            }
          : null;

      res.json({
        heading: typeof parsed.heading === 'string' ? parsed.heading : '',
        answer: Array.isArray(parsed.answer) && parsed.answer.length ? parsed.answer : ['No answer generated.'],
        bullets: Array.isArray(parsed.bullets) ? parsed.bullets : [],
        sources: isGeneralMode ? [] : Array.isArray(parsed.sources) ? parsed.sources : [],
        diagram,
        hasPdfText: isGeneralMode ? false : hasPdfText,
      });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  app.post('/api/ocr/extract', requireAuth, async (req, res) => {
    try {
      const { docTitle = 'Document', pages = [], handwritten = false } = req.body ?? {};
      if (!Array.isArray(pages) || pages.length === 0) {
        res.status(400).json({ detail: 'Please provide page images for OCR extraction.' });
        return;
      }

      const batch = pages.slice(0, 6);
      const parts: Part[] = [];
      const expectedPageNumbers: number[] = [];

      for (const item of batch) {
        const pageNum = Math.max(1, Math.round(Number(item?.page) || 1));
        const raw = String(item?.imageBase64 || '').trim();
        if (!raw) continue;
        const match = raw.match(/^data:([^;]+);base64,(.+)$/);
        const mimeType = match ? match[1] : 'image/jpeg';
        const data = match ? match[2] : raw;
        if (!data) continue;
        expectedPageNumbers.push(pageNum);
        parts.push({ text: `Page ${pageNum}:` });
        parts.push({ inlineData: { mimeType, data } });
      }

      if (!parts.length) {
        res.status(400).json({ detail: 'No valid page image data was provided for OCR.' });
        return;
      }

      parts.push({
        text: [
          `Transcribe ALL visible text, handwritten notes, printed text, and mathematical/scientific equations from these ${expectedPageNumbers.length} page(s) of "${docTitle}".`,
          handwritten ? 'Pay special attention to handwritten notes, derivations, diagrams, labels, subscripts, and superscripts.' : '',
          'Write every mathematical, physics, engineering, or chemical equation using valid LaTeX delimiters: $...$ for inline formulas and $$...$$ for display/multi-line equations (use \\frac{}{}, \\sqrt{}, \\sum, \\int, \\lim, matrices \\begin{bmatrix}...\\end{bmatrix}, Greek letters, exponents, and subscripts accurately).',
          'Preserve logical reading order, headings, bullet points, derivations, and table rows.',
          `Return one entry per page number (${expectedPageNumbers.join(', ')}). If a page has no legible text, return an empty string for that page.`,
        ]
          .filter(Boolean)
          .join(' '),
      });

      const ai = getAiClient();
      const response = await generateWithRetry(ai, {
        model: MODEL,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction:
            'You are a precision OCR transcription engine for printed scans, handwritten student notes, and mathematical/scientific equations. Transcribe accurately verbatim without inventing unseen content, convert equations accurately into $...$ or $$...$$ LaTeX, and keep exact page numbers.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              pages: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    page: { type: Type.INTEGER },
                    text: { type: Type.STRING },
                    isHandwritten: { type: Type.BOOLEAN },
                  },
                  required: ['page', 'text'],
                },
              },
            },
            required: ['pages'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const outPages = (Array.isArray(parsed.pages) ? parsed.pages : []).map((p: { page?: unknown; text?: unknown; isHandwritten?: unknown }, idx: number) => ({
        page: Number.isInteger(Number(p?.page)) ? Number(p.page) : (expectedPageNumbers[idx] ?? idx + 1),
        text: String(p?.text ?? '').trim(),
        isHandwritten: Boolean(p?.isHandwritten),
      }));

      res.json({
        provider: 'gemini',
        pages: outPages,
        ocrPages: outPages.filter((p: { text: string }) => p.text.length > 0).length,
        hasHandwritten: outPages.some((p: { isHandwritten: boolean }) => p.isHandwritten),
      });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  app.post('/api/ai/topics', requireAuth, async (req, res) => {
    try {
      const { docTitle = 'Document', pages = [] } = req.body ?? {};
      const ai = getAiClient();
      const { context, hasPdfText } = buildSourceContext([{ title: docTitle, pages }], 18000);
      const prompt = hasPdfText
        ? `Identify 3 to 5 concise, useful study topic tags (1 to 3 words each, lowercase, hyphen or space separated) summarizing the main themes of this document:\n\n${context}`
        : `Suggest 3 to 4 concise study topic tags (1 to 3 words each, lowercase) based on the document title "${docTitle}".`;

      const response = await generateWithRetry(ai, {
        model: MODEL,
        contents: prompt,
        config: {
          systemInstruction:
            'You extract concise, accurate topic tags from study documents. Return clean lowercase tags without leading # characters.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tags: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['tags'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const cleanTags = (Array.isArray(parsed.tags) ? parsed.tags : [])
        .map((t: unknown) =>
          String(t ?? '')
            .trim()
            .replace(/^#+/, '')
            .toLowerCase(),
        )
        .filter(Boolean)
        .slice(0, 5);
      res.json({ tags: [...new Set(cleanTags)] });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  app.post('/api/ai/quiz', requireAuth, async (req, res) => {
    try {
      const { docTitle = 'Document', subject = null, pages = [], tags = [], format = '', language = 'English', length = 'Default', difficulty = '', focus = '' } = req.body ?? {};
      if (!Array.isArray(pages) || pages.length === 0) {
        res.status(400).json({ detail: 'No PDF pages were provided for quiz generation.' });
        return;
      }

      const ai = getAiClient();
      const { context } = buildSourceContext([{ title: docTitle, subject: subject || undefined, tags, pages }]);
      const cleanLang = ['English', 'Kannada', 'Hindi'].includes(String(language)) ? String(language) : 'English';
      const cleanDifficulty = ['Easy', 'Medium', 'Hard'].includes(String(difficulty)) ? String(difficulty) : '';
      const qCount = length === 'Short' ? 5 : length === 'Long' ? 10 : 8;
      const difficultyNote = cleanDifficulty
        ? `Difficulty level: ${cleanDifficulty} (${
            cleanDifficulty === 'Easy'
              ? 'focus on direct recall and foundational concepts'
              : cleanDifficulty === 'Hard'
                ? 'require multi-step reasoning, subtle distinctions, and applied problem-solving'
                : 'balance foundational checks with conceptual application'
          }).`
        : '';
      const customNote = [
        cleanLang === 'Kannada'
          ? 'Write all questions, 4 options, explanations, and keyTerms strictly in Kannada (ಕನ್ನಡ script), keeping math/LaTeX equations intact.'
          : cleanLang === 'Hindi'
            ? 'Write all questions, 4 options, explanations, and keyTerms strictly in Hindi (हिन्दी Devanagari script), keeping math/LaTeX equations intact.'
            : 'Write in clear English.',
        format ? `Question style: ${String(format).slice(0, 60)}.` : '',
        difficultyNote,
        focus ? `User focus: ${String(focus).slice(0, 400)}.` : '',
      ]
        .filter(Boolean)
        .join(' ');

      const response = await generateWithRetry(ai, {
        model: MODEL,
        contents: `Generate up to ${qCount} multiple-choice revision questions and up to 6 key terms from this document. ${customNote}\n\n${context}`,
        config: {
          systemInstruction:
            `You are an academic quiz author. Write clear, unambiguous multiple-choice questions strictly grounded in the provided document pages. ${customNote} Format any equations, fractions, exponents, or symbols in questions, options, and explanations using inline LaTeX $...$. Each question must have exactly 4 distinct options, a 0-based answer index (0-3), the exact source page number, and a short explanation citing the page.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              keyTerms: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    question: { type: Type.STRING },
                    options: { type: Type.ARRAY, items: { type: Type.STRING } },
                    answer: { type: Type.INTEGER },
                    explain: { type: Type.STRING },
                    page: { type: Type.INTEGER },
                  },
                  required: ['question', 'options', 'answer', 'explain', 'page'],
                },
              },
            },
            required: ['keyTerms', 'questions'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).filter(
        (q: { question?: string; options?: string[]; answer?: number }) =>
          Boolean(q.question) &&
          Array.isArray(q.options) &&
          q.options.length === 4 &&
          typeof q.answer === 'number' &&
          Number.isInteger(q.answer) &&
          q.answer >= 0 &&
          q.answer <= 3,
      );
      if (questions.length === 0) {
        res.status(422).json({ detail: 'Could not generate valid questions from this document.' });
        return;
      }
      res.json({
        questions,
        keyTerms: Array.isArray(parsed.keyTerms) ? parsed.keyTerms.slice(0, 6) : [],
      });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  app.post('/api/ai/studio', requireAuth, async (req, res) => {
    try {
      const { type, title = 'Study Notes', entries = [], format = '', language = 'English', length = 'Default', difficulty = '', focus = '' } = req.body ?? {};
      if (!Array.isArray(entries) || entries.length === 0) {
        res.status(400).json({ detail: 'Select at least one source first.' });
        return;
      }

      const cleanLang = ['English', 'Kannada', 'Hindi'].includes(String(language)) ? String(language) : 'English';
      const cleanLength = ['Short', 'Default', 'Long'].includes(String(length)) ? String(length) : 'Default';
      const cleanDifficulty = ['Easy', 'Medium', 'Hard'].includes(String(difficulty)) ? String(difficulty) : '';
      const cleanFormat = String(format || '').trim().slice(0, 60);
      const cleanFocus = String(focus || '').trim().slice(0, 500);

      const ai = getAiClient();
      const { context, hasPdfText } = buildSourceContext(entries);

      const mindmapBranches = cleanLength === 'Short' ? 4 : cleanLength === 'Long' ? 8 : 6;
      const slideRange = cleanLength === 'Short' ? '4-to-5' : cleanLength === 'Long' ? '9-to-12' : '6-to-8';
      const audioSentences = cleanLength === 'Short' ? '5-to-6' : cleanLength === 'Long' ? '14-to-18' : '8-to-12';
      const videoScenes = cleanLength === 'Short' ? '3-to-4' : cleanLength === 'Long' ? '7-to-8' : '5-to-6';
      const flashcardCount = cleanLength === 'Short' ? 6 : cleanLength === 'Long' ? 18 : 12;
      const infoStatsCount = cleanLength === 'Short' ? 2 : cleanLength === 'Long' ? 4 : 3;
      const infoPillarCount = cleanLength === 'Short' ? 3 : cleanLength === 'Long' ? 5 : 4;

      let schema;
      let prompt;
      if (type === 'report' || type === 'notes' || type === 'summary') {
        prompt =
          type === 'summary'
            ? `Create a concise executive PDF & source summary titled "${title}" grouped into clear sections (Overview, Core Concepts, Key Definitions, Takeaways) from:\n\n${context}`
            : type === 'notes'
              ? `Create well-organized study notes and a revision guide titled "${title}" grouped by clear topic headings and bullet points from:\n\n${context}`
              : `Create a structured study report titled "${title}" from these sources:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  items: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['heading', 'items'],
              },
            },
          },
          required: ['sections'],
        };
      } else if (type === 'table') {
        prompt = `Extract a structured glossary/comparison table of key terms, clear definitions, source title, and page number from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            rows: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  term: { type: Type.STRING },
                  definition: { type: Type.STRING },
                  source: { type: Type.STRING },
                  page: { type: Type.STRING },
                },
                required: ['term', 'definition', 'source', 'page'],
              },
            },
          },
          required: ['rows'],
        };
      } else if (type === 'mindmap') {
        prompt = `Create a ${mindmapBranches}-branch concept mind map centered on "${title}" with up to 3 sub-concepts per branch from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            center: { type: Type.STRING },
            branches: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  children: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['label', 'children'],
              },
            },
          },
          required: ['center', 'branches'],
        };
      } else if (type === 'slides') {
        prompt = `Create a ${slideRange} slide study deck summarizing "${title}" with concise bullets per slide from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            slides: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['title', 'bullets'],
              },
            },
          },
          required: ['slides'],
        };
      } else if (type === 'audio') {
        prompt = `Write a clear ${audioSentences} sentence spoken audio study overview script of "${title}" suitable for text-to-speech playback from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            script: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['script'],
        };
      } else if (type === 'video') {
        prompt = `Create a ${videoScenes} scene narrated video study overview for "${title}". For each scene write: a crisp 3-to-6 word slide title, a natural 2-to-3 sentence voiceover narration, a clear visual diagram description (visualCue), and 3 concise punchy visual bullets (max 8 words each) from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            durationLabel: { type: Type.STRING },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  narration: { type: Type.STRING },
                  visualCue: { type: Type.STRING },
                  keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['title', 'narration', 'visualCue', 'keyPoints'],
              },
            },
          },
          required: ['title', 'durationLabel', 'scenes'],
        };
      } else if (type === 'infographic') {
        prompt = `Design a structured visual study infographic summarizing "${title}". Include a crisp subtitle, ${infoStatsCount} key highlight metrics/facts (label + short value), ${infoPillarCount} core concept pillars (title, 1-sentence summary, and 2-3 crisp points), and a final exam takeaway from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            stats: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  value: { type: Type.STRING },
                },
                required: ['label', 'value'],
              },
            },
            pillars: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  points: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['title', 'summary', 'points'],
              },
            },
            takeaway: { type: Type.STRING },
          },
          required: ['title', 'subtitle', 'stats', 'pillars', 'takeaway'],
        };
      } else if (type === 'flashcards') {
        prompt = `Create up to ${flashcardCount} concise study flashcards (question on front, clear answer on back) from:\n\n${context}`;
        schema = {
          type: Type.OBJECT,
          properties: {
            cards: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  front: { type: Type.STRING },
                  back: { type: Type.STRING },
                },
                required: ['front', 'back'],
              },
            },
          },
          required: ['cards'],
        };
      } else {
        res.status(400).json({ detail: `Unsupported studio tool: ${String(type)}` });
        return;
      }

      const spokenStudioType = type === 'audio';
      const langInstruction =
        cleanLang === 'Kannada'
          ? 'LANGUAGE REQUIREMENT: Generate ALL user-facing titles, headings, bullets, labels, dialogue, and explanations strictly in natural Kannada (ಕನ್ನಡ script). Keep standard technical terms and LaTeX math symbols clear.'
          : cleanLang === 'Hindi'
            ? 'LANGUAGE REQUIREMENT: Generate ALL user-facing titles, headings, bullets, labels, dialogue, and explanations strictly in natural Hindi (हिन्दी Devanagari script). Keep standard technical terms and LaTeX math symbols clear.'
            : 'LANGUAGE: Write in clear, natural English.';

      const audioStyleMap: Record<string, string> = {
        'Deep Dive': 'Format as a lively conversation between two hosts (label lines Host 1: / Host 2:) unpacking and connecting concepts across the sources.',
        Brief: 'Format as a crisp, bite-sized overview summarizing the core ideas quickly.',
        Critique: 'Format as an expert constructive review highlighting strengths, assumptions, and improvements.',
        Debate: 'Format as a thoughtful debate between two hosts (Host 1: / Host 2:) illuminating contrasting perspectives.',
      };

      const formatInstruction = cleanFormat
        ? (spokenStudioType && audioStyleMap[cleanFormat]) || `FORMAT STYLE: ${cleanFormat}.`
        : '';

      const toolLengthMap: Record<string, Record<string, string>> = {
        summary: {
          Short: 'LENGTH: Write a quick executive brief (2-3 crisp sections with concise bullet points).',
          Default: 'LENGTH: Write a balanced 4-section summary covering core concepts, definitions, and takeaways.',
          Long: 'LENGTH: Write a comprehensive, thorough multi-section summary with rich technical coverage.',
        },
        notes: {
          Short: 'LENGTH: Write a compact quick-reference cheat sheet of essential definitions and formulas.',
          Default: 'LENGTH: Write standard topic-organized study notes with key equations and explanations.',
          Long: 'LENGTH: Write a full, in-depth study guide covering derivations, examples, and exam checkpoints.',
        },
        audio: {
          Short: 'LENGTH: Keep the episode short (~2 minutes, 5-6 tight spoken sentences).',
          Default: 'LENGTH: Keep the episode standard (~4 minutes, 8-12 spoken sentences).',
          Long: 'LENGTH: Create a rich long-form episode (~7 minutes, 14-18 detailed spoken sentences).',
        },
        video: {
          Short: 'LENGTH: Keep pacing tight with 3-4 focused visual scenes.',
          Default: 'LENGTH: Structure 5-6 well-paced scenes covering the key narrative arc.',
          Long: 'LENGTH: Structure 7-8 thorough scenes unpacking mechanisms and examples.',
        },
        slides: {
          Short: 'LENGTH: Build a concise 4-5 slide deck hitting only top takeaways.',
          Default: 'LENGTH: Build a balanced 6-8 slide study deck.',
          Long: 'LENGTH: Build an expanded 9-12 slide study deck covering full details.',
        },
        mindmap: {
          Short: 'LENGTH: Keep the mind map focused with 4 top-level branches.',
          Default: 'LENGTH: Build a balanced 6-branch mind map.',
          Long: 'LENGTH: Build an expanded 8-branch mind map with rich sub-concepts.',
        },
        flashcards: {
          Short: 'LENGTH: Generate 6 focused flashcards.',
          Default: 'LENGTH: Generate 12 balanced flashcards.',
          Long: 'LENGTH: Generate 18 thorough flashcards.',
        },
        report: {
          Short: 'LENGTH: Write a short executive brief report.',
          Default: 'LENGTH: Write a balanced structured study report.',
          Long: 'LENGTH: Write a comprehensive, in-depth analytical paper.',
        },
        infographic: {
          Short: 'LENGTH: Keep infographic concise with 2 key stats and 3 short pillars.',
          Default: 'LENGTH: Keep infographic standard with 3 key stats and 4 core pillars.',
          Long: 'LENGTH: Make infographic detailed with 4 key stats and 5 comprehensive pillars.',
        },
      };

      const lengthInstruction = toolLengthMap[String(type)]?.[cleanLength] || (
        cleanLength === 'Short'
          ? 'LENGTH: Keep output compact and brief (shorter than default).'
          : cleanLength === 'Long'
            ? 'LENGTH: Provide a comprehensive, detailed output with thorough coverage.'
            : ''
      );

      const difficultyInstruction = cleanDifficulty
        ? `DIFFICULTY LEVEL: ${cleanDifficulty} (${
            cleanDifficulty === 'Easy'
              ? 'focus on direct recall, clear definitions, and foundational concepts'
              : cleanDifficulty === 'Hard'
                ? 'emphasize deeper reasoning, subtle distinctions, derivations, and complex applications'
                : 'balance core recall with conceptual understanding'
          }).`
        : '';

      const focusInstruction = cleanFocus ? `USER FOCUS INSTRUCTION: ${cleanFocus}` : '';

      const studioInstruction = [
        hasPdfText
          ? 'You are MINDORA AI, a study and knowledge assistant. Ground all output strictly in the provided source text.'
          : 'You are MINDORA AI, a study and knowledge assistant. The selected sources do not have extracted PDF text; create accurate, well-structured educational study material matching those source titles, topics, and tags.',
        spokenStudioType
          ? 'Write equations as natural spoken words suitable for text-to-speech.'
          : 'Format mathematical, physics, and chemical equations cleanly using LaTeX ($...$ inline, $$...$$ display; for video scenes keep spoken narration in natural words and formulas inside keyPoints).',
        langInstruction,
        formatInstruction,
        lengthInstruction,
        difficultyInstruction,
        focusInstruction,
      ]
        .filter(Boolean)
        .join(' ');

      const response = await generateWithRetry(ai, {
        model: MODEL,
        contents: [prompt, focusInstruction, langInstruction].filter(Boolean).join('\n\n'),
        config: {
          systemInstruction: studioInstruction,
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({ ...parsed, hasPdfText });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  app.post('/api/ai/tts', requireAuth, async (req, res) => {
    try {
      const { text, voice = 'Kore', style = 'Clear, warm, well-paced educational narrator' } = req.body ?? {};
      const cleanText = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 4800) : '';
      if (!cleanText) {
        res.status(400).json({ detail: 'Please provide script text to synthesize.' });
        return;
      }

      const allowedVoices = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
      const voiceName = typeof voice === 'string' && allowedVoices.has(voice) ? voice : 'Kore';
      const ttsAi = getTtsClient();

      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: String(style || 'Clear educational narrator').slice(0, 120),
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const part = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = part?.data;
      if (!base64Audio) {
        res.status(502).json({ detail: 'Gemini TTS did not return an audio track.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: part?.mimeType || 'audio/wav',
        provider: 'gemini',
        voice: voiceName,
      });
    } catch (err) {
      const { status, detail } = formatError(err);
      res.status(status).json({ detail });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MINDORA AI server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
