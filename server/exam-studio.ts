import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { Type, type GoogleGenAI } from '@google/genai';

export type ExamProvider = 'gemini' | 'weiss';
export type ExamFormat = 'mcq' | 'written';
export type ExamDifficulty = 'Easy' | 'Medium' | 'Hard' | 'Mixed';
export type ExpectedLength = 'short' | 'medium' | 'long';

export interface PageText {
  page: number;
  text: string;
}

export interface SecretMcqQuestion {
  id: string;
  number: number;
  type: 'mcq';
  question: string;
  options: [string, string, string, string];
  answer: number; // 0..3
  explanation: string;
  marks: number;
  topic: string;
  chapter: string;
  page: number | null;
}

export interface SecretWrittenQuestion {
  id: string;
  number: number;
  type: 'written';
  question: string;
  maxMarks: number;
  expectedLength: ExpectedLength;
  topic: string;
  chapter: string;
  page: number | null;
  markingCriteria: string[];
  modelAnswer: string;
}

export type SecretExamQuestion = SecretMcqQuestion | SecretWrittenQuestion;

export interface SanitizedMcqQuestion {
  id: string;
  number: number;
  type: 'mcq';
  question: string;
  options: [string, string, string, string];
  marks: number;
  topic: string;
  chapter: string;
  page: number | null;
}

export interface SanitizedWrittenQuestion {
  id: string;
  number: number;
  type: 'written';
  question: string;
  maxMarks: number;
  expectedLength: ExpectedLength;
  topic: string;
  chapter: string;
  page: number | null;
}

export type SanitizedExamQuestion = SanitizedMcqQuestion | SanitizedWrittenQuestion;

interface StoredExamSession {
  examId: string;
  ownerUid: string | null;
  provider: ExamProvider;
  model: string | null;
  title: string;
  docId: string | null;
  docTitle: string;
  format: ExamFormat;
  difficulty: ExamDifficulty;
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking: boolean;
  negativeMarksPerWrong: number;
  totalMarks: number;
  selectedTopics: string[];
  questions: SecretExamQuestion[];
  createdAt: number;
  result: Record<string, unknown> | null;
}

export interface ExamStudioRouterOptions {
  getAiClient: () => GoogleGenAI;
  generateWithRetry: (
    ai: GoogleGenAI,
    params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  ) => Promise<{ text?: string }>;
  buildSourceContext: (
    sources: Array<{ id?: string; title: string; subject?: string; tags?: string[]; pages?: PageText[] }>,
    maxChars?: number,
  ) => { context: string; hasPdfText: boolean };
  formatError: (err: unknown) => { status: number; detail: string };
  modelName: string;
  weissBaseUrl?: string;
  weissApiKey?: string;
  weissTimeoutMs?: number;
}

const DEFAULT_WEISS_URL = 'http://127.0.0.1:8010';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 400;

function resolveWeissConfig(options: Pick<ExamStudioRouterOptions, 'weissBaseUrl' | 'weissApiKey'>): {
  baseUrl: string;
  apiKey: string;
} {
  const rawUrl = (options.weissBaseUrl ?? process.env.WEISS_AI_URL ?? DEFAULT_WEISS_URL).trim();
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WEISS_AI_URL must use http or https protocol.');
  }
  return {
    baseUrl: parsed.toString().replace(/\/+$/, ''),
    apiKey: (options.weissApiKey ?? process.env.WEISS_AI_API_KEY ?? '').trim(),
  };
}

async function callWeissExamEndpoint(
  options: Pick<ExamStudioRouterOptions, 'weissBaseUrl' | 'weissApiKey' | 'weissTimeoutMs'>,
  endpointPath: string,
  payload: unknown,
): Promise<{ status: number; data: Record<string, unknown>; error?: { status: number; body: Record<string, unknown> } }> {
  let cfg: { baseUrl: string; apiKey: string };
  try {
    cfg = resolveWeissConfig(options);
  } catch (err) {
    return {
      status: 500,
      data: {},
      error: {
        status: 500,
        body: {
          code: 'WEISS_AI_CONFIG_ERROR',
          provider: 'weiss',
          detail: err instanceof Error ? err.message : 'Invalid WEISS_AI_URL configuration.',
        },
      },
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const timeoutMs = options.weissTimeoutMs ?? 180_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${cfg.baseUrl}${endpointPath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { detail: text };
      }
    }
    if (!response.ok) {
      const detail =
        typeof parsed.detail === 'string' && parsed.detail
          ? parsed.detail
          : `MINDORA AI (Ollama + Qwen) returned HTTP ${response.status}. Gemini AI was NOT used as a fallback.`;
      return {
        status: response.status,
        data: parsed,
        error: {
          status: response.status,
          body: {
            code: typeof parsed.code === 'string' ? parsed.code : 'WEISS_AI_ERROR',
            provider: 'weiss',
            detail,
          },
        },
      };
    }
    return { status: response.status, data: parsed };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: 503,
      data: {},
      error: {
        status: 503,
        body: {
          code: isAbort ? 'WEISS_AI_TIMEOUT' : 'WEISS_AI_UNAVAILABLE',
          provider: 'weiss',
          detail: isAbort
            ? 'MINDORA AI (Ollama + Qwen) timed out while processing the exam request. Gemini AI was NOT used as a fallback.'
            : 'MINDORA AI (local Ollama + Qwen) is not running or unreachable. Start the local MINDORA AI Python service (or check WEISS_AI_URL). Gemini AI was NOT used as a fallback.',
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeProvider(raw: unknown): ExamProvider | null {
  if (raw === 'gemini' || raw === 'weiss') return raw;
  return null;
}

function normalizeFormat(raw: unknown): ExamFormat | null {
  if (raw === 'mcq' || raw === 'written') return raw;
  return null;
}

function normalizeDifficulty(raw: unknown): ExamDifficulty {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'easy') return 'Easy';
  if (val === 'medium') return 'Medium';
  if (val === 'hard') return 'Hard';
  return 'Mixed';
}

function normalizePages(raw: unknown): PageText[] {
  if (!Array.isArray(raw)) return [];
  const out: PageText[] = [];
  let totalChars = 0;
  for (let i = 0; i < raw.length && i < 200; i += 1) {
    const entry = raw[i] as Record<string, unknown>;
    const text = String(entry?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const clipped = text.slice(0, 12_000);
    if (totalChars + clipped.length > 160_000) {
      const rem = 160_000 - totalChars;
      if (rem > 200) {
        out.push({ page: Math.max(1, Number(entry?.page) || i + 1), text: clipped.slice(0, rem) });
      }
      break;
    }
    out.push({ page: Math.max(1, Number(entry?.page) || i + 1), text: clipped });
    totalChars += clipped.length;
  }
  return out;
}

function totalTextChars(pages: PageText[]): number {
  return pages.reduce((sum, p) => sum + p.text.length, 0);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function roundMarks(value: number): number {
  return Math.round(value * 100) / 100;
}

function stemKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 160);
}

function safeJsonParse(raw: string | undefined): Record<string, unknown> {
  const text = String(raw ?? '').trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('The AI engine returned unreadable JSON.');
  }
}

function normalizeAnalysisPayload(raw: Record<string, unknown>, docTitle: string, hasPdfText: boolean) {
  const topics = Array.isArray(raw.topics)
    ? raw.topics
        .map((t) => {
          if (typeof t === 'string') return { name: t.trim().slice(0, 120), summary: '', pageRefs: [] as number[] };
          const obj = (t ?? {}) as Record<string, unknown>;
          return {
            name: String(obj.name ?? obj.title ?? '').trim().slice(0, 120),
            summary: String(obj.summary ?? '').trim().slice(0, 320),
            pageRefs: Array.isArray(obj.pageRefs)
              ? obj.pageRefs.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0).slice(0, 12)
              : [],
          };
        })
        .filter((t) => t.name)
        .slice(0, 20)
    : [];

  const chapters = Array.isArray(raw.chapters)
    ? raw.chapters
        .map((c) => {
          const obj = (c ?? {}) as Record<string, unknown>;
          return {
            title: String(obj.title ?? obj.name ?? '').trim().slice(0, 140),
            summary: String(obj.summary ?? '').trim().slice(0, 360),
            pageRefs: Array.isArray(obj.pageRefs)
              ? obj.pageRefs.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0).slice(0, 12)
              : [],
          };
        })
        .filter((c) => c.title)
        .slice(0, 16)
    : [];

  const definitions = Array.isArray(raw.definitions)
    ? raw.definitions
        .map((d) => {
          const obj = (d ?? {}) as Record<string, unknown>;
          return {
            term: String(obj.term ?? '').trim().slice(0, 100),
            definition: String(obj.definition ?? '').trim().slice(0, 420),
            page: Number.isInteger(Number(obj.page)) && Number(obj.page) > 0 ? Number(obj.page) : null,
          };
        })
        .filter((d) => d.term && d.definition)
        .slice(0, 18)
    : [];

  const concepts = Array.isArray(raw.concepts)
    ? raw.concepts.map((s) => String(s ?? '').trim().slice(0, 200)).filter(Boolean).slice(0, 20)
    : [];

  const formulas = Array.isArray(raw.formulas)
    ? raw.formulas.map((s) => String(s ?? '').trim().slice(0, 260)).filter(Boolean).slice(0, 16)
    : [];

  const explanations = Array.isArray(raw.explanations)
    ? raw.explanations
        .map((e) => {
          const obj = (e ?? {}) as Record<string, unknown>;
          return {
            title: String(obj.title ?? '').trim().slice(0, 120),
            summary: String(obj.summary ?? '').trim().slice(0, 460),
            page: Number.isInteger(Number(obj.page)) && Number(obj.page) > 0 ? Number(obj.page) : null,
          };
        })
        .filter((e) => e.title && e.summary)
        .slice(0, 14)
    : [];

  const examFacts = Array.isArray(raw.examFacts)
    ? raw.examFacts.map((s) => String(s ?? '').trim().slice(0, 300)).filter(Boolean).slice(0, 20)
    : [];

  return {
    docTitle,
    overview: String(raw.overview ?? '').trim().slice(0, 700),
    topics,
    chapters,
    definitions,
    concepts,
    formulas,
    explanations,
    examFacts,
    hasPdfText,
  };
}

function normalizeMcqQuestions(rawList: unknown, marksPerQuestion: number, maxCount: number): SecretMcqQuestion[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: SecretMcqQuestion[] = [];

  for (const item of rawList) {
    if (out.length >= maxCount) break;
    const obj = (item ?? {}) as Record<string, unknown>;
    const question = String(obj.question ?? '').trim();
    const rawOpts = Array.isArray(obj.options) ? obj.options.map((o) => String(o ?? '').trim()).filter(Boolean) : [];
    if (!question || rawOpts.length < 4) continue;
    const options = rawOpts.slice(0, 4) as [string, string, string, string];
    const key = stemKey(question);
    if (!key || seen.has(key)) continue;

    let answerIdx = -1;
    if (typeof obj.answer === 'number' && Number.isInteger(obj.answer) && obj.answer >= 0 && obj.answer <= 3) {
      answerIdx = obj.answer;
    } else if (typeof obj.answer === 'string') {
      const trimmed = obj.answer.trim();
      const letterIdx = ['a', 'b', 'c', 'd'].indexOf(trimmed.toLowerCase().replace(/[^a-z]/g, ''));
      if (letterIdx >= 0) answerIdx = letterIdx;
      else {
        const asNum = Number(trimmed);
        if (Number.isInteger(asNum) && asNum >= 0 && asNum <= 3) answerIdx = asNum;
        else {
          const matchIdx = options.findIndex((o) => o.toLowerCase() === trimmed.toLowerCase());
          if (matchIdx >= 0) answerIdx = matchIdx;
        }
      }
    }
    if (answerIdx < 0 || answerIdx > 3) continue;

    seen.add(key);
    out.push({
      id: `q-${out.length + 1}`,
      number: out.length + 1,
      type: 'mcq',
      question,
      options,
      answer: answerIdx,
      explanation: String(obj.explanation ?? obj.explain ?? '').trim().slice(0, 800),
      marks: roundMarks(marksPerQuestion),
      topic: String(obj.topic ?? 'General').trim().slice(0, 100) || 'General',
      chapter: String(obj.chapter ?? '').trim().slice(0, 120),
      page: Number.isInteger(Number(obj.page)) && Number(obj.page) > 0 ? Number(obj.page) : null,
    });
  }
  return out;
}

function normalizeExpectedLength(raw: unknown): ExpectedLength {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'short' || val === 'long') return val;
  return 'medium';
}

function normalizeWrittenQuestions(rawList: unknown, marksPerQuestion: number, maxCount: number): SecretWrittenQuestion[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: SecretWrittenQuestion[] = [];

  for (const item of rawList) {
    if (out.length >= maxCount) break;
    const obj = (item ?? {}) as Record<string, unknown>;
    const question = String(obj.question ?? '').trim();
    if (!question) continue;
    const key = stemKey(question);
    if (!key || seen.has(key)) continue;

    const criteria = Array.isArray(obj.markingCriteria)
      ? obj.markingCriteria.map((c) => String(c ?? '').trim().slice(0, 260)).filter(Boolean).slice(0, 8)
      : [];
    const modelAnswer = String(obj.modelAnswer ?? '').trim().slice(0, 3000);
    if (!modelAnswer) continue;

    seen.add(key);
    out.push({
      id: `q-${out.length + 1}`,
      number: out.length + 1,
      type: 'written',
      question,
      maxMarks: roundMarks(marksPerQuestion),
      expectedLength: normalizeExpectedLength(obj.expectedLength),
      topic: String(obj.topic ?? 'General').trim().slice(0, 100) || 'General',
      chapter: String(obj.chapter ?? '').trim().slice(0, 120),
      page: Number.isInteger(Number(obj.page)) && Number(obj.page) > 0 ? Number(obj.page) : null,
      markingCriteria: criteria.length ? criteria : ['Conceptual accuracy and relevance to the source material', 'Clear explanation with supporting details'],
      modelAnswer,
    });
  }
  return out;
}

export function sanitizeQuestionForClient(q: SecretExamQuestion): SanitizedExamQuestion {
  if (q.type === 'mcq') {
    return {
      id: q.id,
      number: q.number,
      type: 'mcq',
      question: q.question,
      options: q.options,
      marks: q.marks,
      topic: q.topic,
      chapter: q.chapter,
      page: q.page,
    };
  }
  return {
    id: q.id,
    number: q.number,
    type: 'written',
    question: q.question,
    maxMarks: q.maxMarks,
    expectedLength: q.expectedLength,
    topic: q.topic,
    chapter: q.chapter,
    page: q.page,
  };
}

function computeTopicPerformance(
  items: Array<{ topic: string; marksAwarded: number; maxMarks: number; correct?: boolean; status: string }>,
) {
  const map = new Map<string, { topic: string; obtained: number; maxMarks: number; total: number; correct: number; needsWork: number }>();
  for (const item of items) {
    const key = item.topic || 'General';
    const cur = map.get(key) ?? { topic: key, obtained: 0, maxMarks: 0, total: 0, correct: 0, needsWork: 0 };
    cur.obtained += item.marksAwarded;
    cur.maxMarks += item.maxMarks;
    cur.total += 1;
    if (item.status === 'correct' || (item.maxMarks > 0 && item.marksAwarded / item.maxMarks >= 0.75)) {
      cur.correct += 1;
    } else {
      cur.needsWork += 1;
    }
    map.set(key, cur);
  }
  return [...map.values()].map((entry) => ({
    topic: entry.topic,
    marksObtained: roundMarks(Math.max(0, entry.obtained)),
    rawMarksObtained: roundMarks(entry.obtained),
    maxMarks: roundMarks(entry.maxMarks),
    percentage: entry.maxMarks > 0 ? Math.max(0, Math.min(100, Math.round((entry.obtained / entry.maxMarks) * 100))) : 0,
    totalQuestions: entry.total,
    strongCount: entry.correct,
    needsWorkCount: entry.needsWork,
  }));
}

function deriveStrengthsWeaknesses(
  topicPerf: Array<{ topic: string; percentage: number; totalQuestions: number }>,
): { strengths: string[]; weaknesses: string[] } {
  const sorted = [...topicPerf].sort((a, b) => b.percentage - a.percentage);
  const strengths = sorted.filter((t) => t.percentage >= 70).map((t) => `${t.topic} (${t.percentage}%)`).slice(0, 5);
  const weaknesses = sorted.filter((t) => t.percentage < 60).sort((a, b) => a.percentage - b.percentage).map((t) => `${t.topic} (${t.percentage}%)`).slice(0, 5);
  return { strengths, weaknesses };
}

function buildDeterministicSummary(params: {
  format: ExamFormat;
  percentage: number;
  totalMarks: number;
  maxMarks: number;
  strengths: string[];
  weaknesses: string[];
}): string {
  const band =
    params.percentage >= 85
      ? 'Excellent performance'
      : params.percentage >= 70
        ? 'Solid grasp of the material'
        : params.percentage >= 50
          ? 'Developing understanding'
          : 'Needs focused revision';
  const strengthText = params.strengths.length ? ` Strongest areas: ${params.strengths.slice(0, 2).join(', ')}.` : '';
  const weakText = params.weaknesses.length ? ` Priority topics to review: ${params.weaknesses.slice(0, 2).join(', ')}.` : '';
  return `${band}: you scored ${params.totalMarks} / ${params.maxMarks} (${params.percentage}%) on this ${params.format === 'mcq' ? 'MCQ' : 'Written'} examination.${strengthText}${weakText}`;
}

export function createExamStudioRouter(options: ExamStudioRouterOptions): Router {
  const router = express.Router();
  const sessions = new Map<string, StoredExamSession>();
  const inFlightEvaluations = new Set<string>();

  const pruneSessions = () => {
    const now = Date.now();
    for (const [id, session] of sessions.entries()) {
      if (now - session.createdAt > SESSION_TTL_MS) {
        sessions.delete(id);
      }
    }
    while (sessions.size > MAX_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (!oldestKey) break;
      sessions.delete(oldestKey);
    }
  };

  const reqUid = (req: Request): string | null => {
    const val = (req as Request & { authUid?: unknown }).authUid;
    return typeof val === 'string' && val ? val : null;
  };

  router.get('/session/:examId', (req: Request, res: Response) => {
    pruneSessions();
    const examId = String(req.params.examId ?? '').trim();
    const session = sessions.get(examId);
    if (!session) {
      res.json({ exists: false, evaluated: false });
      return;
    }
    const uid = reqUid(req);
    if (uid && session.ownerUid && session.ownerUid !== uid) {
      res.status(403).json({ code: 'FORBIDDEN', detail: 'You do not have access to this exam session.' });
      return;
    }
    res.json({
      exists: true,
      evaluated: Boolean(session.result),
      format: session.format,
      provider: session.provider,
      title: session.title,
    });
  });

  router.post('/discard', (req: Request, res: Response) => {
    const examId = String(req.body?.examId ?? '').trim();
    if (examId) {
      const session = sessions.get(examId);
      const uid = reqUid(req);
      if (session && uid && session.ownerUid && session.ownerUid !== uid) {
        res.status(403).json({ code: 'FORBIDDEN', detail: 'You cannot discard another user exam session.' });
        return;
      }
      sessions.delete(examId);
    }
    res.json({ ok: true });
  });

  router.post('/analyze', async (req: Request, res: Response) => {
    try {
      const provider = normalizeProvider(req.body?.provider);
      if (!provider) {
        res.status(400).json({ detail: 'Select an AI engine ("gemini" or "weiss").' });
        return;
      }
      const docTitle = String(req.body?.docTitle ?? 'Uploaded PDF').trim().slice(0, 180) || 'Uploaded PDF';
      const subject = String(req.body?.subject ?? '').trim().slice(0, 80);
      const pages = normalizePages(req.body?.pages);
      if (!pages.length || totalTextChars(pages) < 40) {
        res.status(400).json({ detail: 'This PDF does not contain enough extracted text to analyze. Try OCR or upload a text-readable PDF.' });
        return;
      }

      if (provider === 'weiss') {
        const result = await callWeissExamEndpoint(options, '/exam/analyze', { docTitle, subject, pages });
        if (result.error) {
          res.status(result.error.status).json(result.error.body);
          return;
        }
        const normalized = normalizeAnalysisPayload(result.data, docTitle, true);
        res.json({
          ...normalized,
          provider: 'weiss',
          model: (result.data.model as string | Record<string, unknown> | null) ?? null,
        });
        return;
      }

      const ai = options.getAiClient();
      const { context, hasPdfText } = options.buildSourceContext([{ title: docTitle, subject, pages }], 85_000);
      const systemInstruction = [
        'You are an expert academic examiner analyzing an uploaded PDF document.',
        'Extract ONLY concepts, chapters, topics, definitions, formulas, explanations, and exam-suitable facts strictly grounded in the provided document text.',
        'Do NOT invent facts or outside topics. Write mathematical, physics, or chemical formulas in clean LaTeX ($...$ inline).',
        'Return valid JSON matching the schema.',
      ].join(' ');

      const response = await options.generateWithRetry(ai, {
        model: options.modelName,
        contents: `Analyze the following PDF document for creating an academic examination.\n\n${context}`,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              overview: { type: Type.STRING, description: '2-3 sentence overview of what the PDF covers.' },
              topics: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    pageRefs: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                  },
                  required: ['name', 'summary'],
                },
              },
              chapters: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    pageRefs: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                  },
                  required: ['title', 'summary'],
                },
              },
              definitions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    term: { type: Type.STRING },
                    definition: { type: Type.STRING },
                    page: { type: Type.INTEGER, nullable: true },
                  },
                  required: ['term', 'definition'],
                },
              },
              concepts: { type: Type.ARRAY, items: { type: Type.STRING } },
              formulas: { type: Type.ARRAY, items: { type: Type.STRING } },
              explanations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    page: { type: Type.INTEGER, nullable: true },
                  },
                  required: ['title', 'summary'],
                },
              },
              examFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['overview', 'topics', 'chapters', 'definitions', 'concepts', 'formulas', 'explanations', 'examFacts'],
          },
        },
      });

      const parsed = safeJsonParse(response.text);
      const normalized = normalizeAnalysisPayload(parsed, docTitle, hasPdfText);
      res.json({
        ...normalized,
        provider: 'gemini',
        model: options.modelName,
      });
    } catch (err) {
      const { status, detail } = options.formatError(err);
      res.status(status).json({ provider: 'gemini', detail });
    }
  });

  router.post('/generate', async (req: Request, res: Response) => {
    try {
      pruneSessions();
      const provider = normalizeProvider(req.body?.provider);
      const format = normalizeFormat(req.body?.format);
      if (!provider) {
        res.status(400).json({ detail: 'Select an AI engine ("gemini" or "weiss").' });
        return;
      }
      if (!format) {
        res.status(400).json({ detail: 'Select an examination format ("mcq" or "written").' });
        return;
      }

      const pages = normalizePages(req.body?.pages);
      if (!pages.length || totalTextChars(pages) < 40) {
        res.status(400).json({ detail: 'Uploaded PDF text is required to generate a grounded examination.' });
        return;
      }

      const docId = req.body?.docId ? String(req.body.docId).slice(0, 120) : null;
      const docTitle = String(req.body?.docTitle ?? 'Uploaded PDF').trim().slice(0, 180) || 'Uploaded PDF';
      const title = String(req.body?.title ?? `${docTitle.replace(/\.pdf$/i, '')} Exam`).trim().slice(0, 160);
      const difficulty = normalizeDifficulty(req.body?.difficulty);
      const numQuestions = Math.round(clampNumber(req.body?.numQuestions, 1, 30, format === 'mcq' ? 10 : 5));
      const durationMinutes = Math.round(clampNumber(req.body?.durationMinutes, 5, 240, format === 'mcq' ? 20 : 45));
      const marksPerQuestion = roundMarks(clampNumber(req.body?.marksPerQuestion, 0.5, 50, format === 'mcq' ? 2 : 10));
      const negativeMarking = format === 'mcq' && Boolean(req.body?.negativeMarking);
      const negativeMarksPerWrong = negativeMarking
        ? roundMarks(clampNumber(req.body?.negativeMarksPerWrong, 0, marksPerQuestion, roundMarks(marksPerQuestion * 0.25)))
        : 0;
      const selectedTopics = Array.isArray(req.body?.selectedTopics)
        ? req.body.selectedTopics.map((t: unknown) => String(t ?? '').trim().slice(0, 100)).filter(Boolean).slice(0, 20)
        : [];

      let secretQuestions: SecretExamQuestion[] = [];
      let modelUsed: string | null = null;

      if (provider === 'weiss') {
        const result = await callWeissExamEndpoint(options, '/exam/generate', {
          title,
          docTitle,
          format,
          numQuestions,
          difficulty,
          selectedTopics,
          marksPerQuestion,
          pages,
        });
        if (result.error) {
          res.status(result.error.status).json(result.error.body);
          return;
        }
        modelUsed = typeof result.data.model === 'string'
          ? result.data.model
          : (result.data.model as { name?: string } | undefined)?.name || 'MINDORA AI (Ollama + Qwen)';
        secretQuestions =
          format === 'mcq'
            ? normalizeMcqQuestions(result.data.questions, marksPerQuestion, numQuestions)
            : normalizeWrittenQuestions(result.data.questions, marksPerQuestion, numQuestions);
      } else {
        const ai = options.getAiClient();
        const { context } = options.buildSourceContext([{ title: docTitle, pages }], 90_000);
        const topicFocus = selectedTopics.length
          ? `Focus specifically on these topics from the PDF: ${selectedTopics.join(', ')}.`
          : 'Cover a balanced selection of important topics across the entire PDF.';

        const difficultyGuide =
          difficulty === 'Easy'
            ? 'Direct recall, core definitions, and foundational facts from the PDF.'
            : difficulty === 'Medium'
              ? 'Balanced mix of conceptual understanding, explanations, and applied questions from the PDF.'
              : difficulty === 'Hard'
                ? 'Analytical reasoning, multi-step applications, edge cases, comparisons, and subtle distinctions grounded in the PDF.'
                : 'Mixed difficulty across Easy, Medium, and Hard questions grounded in the PDF.';

        if (format === 'mcq') {
          const response = await options.generateWithRetry(ai, {
            model: options.modelName,
            contents: [
              `Generate exactly ${numQuestions} unique, high-quality multiple-choice examination questions strictly grounded in the PDF content below.`,
              topicFocus,
              `Difficulty: ${difficulty} — ${difficultyGuide}`,
              'Requirements: Every question must have 4 plausible, distinct options (index 0..3), exactly 1 unambiguously correct answer, a clear concise explanation referencing the source, topic name, chapter/section name (if present), and page number. Do NOT repeat questions or invent facts not supported by the PDF. Use LaTeX ($...$) for formulas.',
              `PDF CONTENT:\n${context}`,
            ].join('\n\n'),
            config: {
              systemInstruction: 'You are an expert academic examiner. Output strictly valid JSON matching the requested schema. Every question and answer key must be factually supported by the provided PDF text.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING }, minItems: 4, maxItems: 4 },
                        answer: { type: Type.INTEGER, description: 'Zero-based index of the single correct option (0, 1, 2, or 3).' },
                        explanation: { type: Type.STRING },
                        topic: { type: Type.STRING },
                        chapter: { type: Type.STRING },
                        page: { type: Type.INTEGER, nullable: true },
                      },
                      required: ['question', 'options', 'answer', 'explanation', 'topic'],
                    },
                  },
                },
                required: ['questions'],
              },
            },
          });
          const parsed = safeJsonParse(response.text);
          secretQuestions = normalizeMcqQuestions(parsed.questions, marksPerQuestion, numQuestions);
        } else {
          const response = await options.generateWithRetry(ai, {
            model: options.modelName,
            contents: [
              `Generate exactly ${numQuestions} unique, high-quality descriptive written examination questions strictly grounded in the PDF content below.`,
              topicFocus,
              `Difficulty: ${difficulty} — ${difficultyGuide}`,
              `Each question carries ${marksPerQuestion} marks.`,
              'For each question include: clear descriptive question text, expectedLength ("short", "medium", or "long"), topic, chapter (if present), page number, 3-5 concrete markingCriteria points totaling the concept expectations, and a thorough accurate modelAnswer strictly grounded in the PDF. Do NOT repeat questions or invent facts. Use LaTeX ($...$) for equations.',
              `PDF CONTENT:\n${context}`,
            ].join('\n\n'),
            config: {
              systemInstruction: 'You are an expert university examiner designing descriptive written exams with fair, rigorous marking rubrics. Output strictly valid JSON matching the schema.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        expectedLength: { type: Type.STRING, description: 'One of: short, medium, long' },
                        topic: { type: Type.STRING },
                        chapter: { type: Type.STRING },
                        page: { type: Type.INTEGER, nullable: true },
                        markingCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
                        modelAnswer: { type: Type.STRING },
                      },
                      required: ['question', 'expectedLength', 'topic', 'markingCriteria', 'modelAnswer'],
                    },
                  },
                },
                required: ['questions'],
              },
            },
          });
          const parsed = safeJsonParse(response.text);
          secretQuestions = normalizeWrittenQuestions(parsed.questions, marksPerQuestion, numQuestions);
        }
        modelUsed = options.modelName;
      }

      if (!secretQuestions.length) {
        res.status(422).json({
          provider,
          detail: 'The selected AI engine could not produce valid unique questions from this PDF. Try adjusting topics or question count and retry.',
        });
        return;
      }

      const examId = `exam-${crypto.randomUUID()}`;
      const totalMarks = roundMarks(secretQuestions.length * marksPerQuestion);
      const createdAt = Date.now();

      sessions.set(examId, {
        examId,
        ownerUid: reqUid(req),
        provider,
        model: modelUsed,
        title,
        docId,
        docTitle,
        format,
        difficulty,
        durationMinutes,
        marksPerQuestion,
        negativeMarking,
        negativeMarksPerWrong,
        totalMarks,
        selectedTopics,
        questions: secretQuestions,
        createdAt,
        result: null,
      });

      // Return strictly sanitized questions — NO answers, explanations, model answers, or marking criteria.
      res.json({
        examId,
        provider,
        model: modelUsed,
        title,
        docId,
        docTitle,
        format,
        difficulty,
        durationMinutes,
        marksPerQuestion,
        negativeMarking,
        negativeMarksPerWrong,
        totalMarks,
        selectedTopics,
        createdAt,
        questionCount: secretQuestions.length,
        questions: secretQuestions.map(sanitizeQuestionForClient),
      });
    } catch (err) {
      const { status, detail } = options.formatError(err);
      res.status(status).json({ provider: normalizeProvider(req.body?.provider) ?? 'gemini', detail });
    }
  });

  router.post('/evaluate', async (req: Request, res: Response) => {
    const examId = String(req.body?.examId ?? '').trim();
    if (!examId) {
      res.status(400).json({ detail: 'Missing examId.' });
      return;
    }

    pruneSessions();
    const session = sessions.get(examId);
    if (!session) {
      res.status(404).json({
        code: 'EXAM_SESSION_EXPIRED',
        detail: 'This examination session is no longer available on the server (for example, after a server restart). Your answers are preserved locally; please generate a fresh exam to be graded.',
      });
      return;
    }
    const uid = reqUid(req);
    if (uid && session.ownerUid && session.ownerUid !== uid) {
      res.status(403).json({ code: 'FORBIDDEN', detail: 'You do not have permission to evaluate this exam session.' });
      return;
    }

    // Idempotent duplicate submission guard
    if (session.result) {
      res.json({ ...session.result, duplicate: true });
      return;
    }
    if (inFlightEvaluations.has(examId)) {
      res.status(409).json({
        code: 'EVALUATION_IN_PROGRESS',
        detail: 'This examination is already being evaluated. Please wait.',
      });
      return;
    }

    const rawAnswers = req.body?.answers && typeof req.body.answers === 'object' ? (req.body.answers as Record<string, unknown>) : {};
    const timeTakenSeconds = Math.max(0, Math.round(Number(req.body?.timeTakenSeconds) || 0));
    const providerOverride = normalizeProvider(req.body?.provider);
    // Allow explicit manual retry with chosen engine ONLY if client explicitly passes one; default to exam's engine.
    const evalProvider: ExamProvider = providerOverride ?? session.provider;

    inFlightEvaluations.add(examId);
    try {
      if (session.format === 'mcq') {
        const mcqs = session.questions as SecretMcqQuestion[];
        let correctCount = 0;
        let incorrectCount = 0;
        let unansweredCount = 0;
        let grossMarks = 0;
        let negativeDeduction = 0;

        const questionResults = mcqs.map((q) => {
          const submittedRaw = rawAnswers[q.id];
          const selected =
            submittedRaw !== undefined && submittedRaw !== null && submittedRaw !== ''
              ? Number(submittedRaw)
              : null;
          const isValidSelection = selected !== null && Number.isInteger(selected) && selected >= 0 && selected <= 3;

          if (!isValidSelection) {
            unansweredCount += 1;
            return {
              id: q.id,
              number: q.number,
              type: 'mcq' as const,
              question: q.question,
              options: q.options,
              topic: q.topic,
              chapter: q.chapter,
              page: q.page,
              maxMarks: q.marks,
              marksAwarded: 0,
              studentAnswer: null,
              correctAnswer: q.answer,
              explanation: q.explanation,
              status: 'unanswered' as const,
              feedback: 'Not attempted.',
            };
          }

          if (selected === q.answer) {
            correctCount += 1;
            grossMarks += q.marks;
            return {
              id: q.id,
              number: q.number,
              type: 'mcq' as const,
              question: q.question,
              options: q.options,
              topic: q.topic,
              chapter: q.chapter,
              page: q.page,
              maxMarks: q.marks,
              marksAwarded: q.marks,
              studentAnswer: selected,
              correctAnswer: q.answer,
              explanation: q.explanation,
              status: 'correct' as const,
              feedback: 'Correct answer.',
            };
          }

          incorrectCount += 1;
          const penalty = session.negativeMarking ? session.negativeMarksPerWrong : 0;
          negativeDeduction += penalty;
          return {
            id: q.id,
            number: q.number,
            type: 'mcq' as const,
            question: q.question,
            options: q.options,
            topic: q.topic,
            chapter: q.chapter,
            page: q.page,
            maxMarks: q.marks,
            marksAwarded: roundMarks(-penalty),
            studentAnswer: selected,
            correctAnswer: q.answer,
            explanation: q.explanation,
            status: 'incorrect' as const,
            feedback: penalty > 0 ? `Incorrect (${-penalty} negative mark applied).` : 'Incorrect answer.',
          };
        });

        const totalMarksObtained = roundMarks(Math.max(0, grossMarks - negativeDeduction));
        const rawScore = roundMarks(grossMarks - negativeDeduction);
        const percentage = session.totalMarks > 0 ? Math.max(0, Math.min(100, Math.round((totalMarksObtained / session.totalMarks) * 100))) : 0;
        const topicPerformance = computeTopicPerformance(questionResults);
        const { strengths, weaknesses } = deriveStrengthsWeaknesses(topicPerformance);
        const improvementQuestions = questionResults
          .filter((r) => r.status !== 'correct')
          .map((r) => ({ id: r.id, number: r.number, topic: r.topic, reason: r.status === 'unanswered' ? 'Unanswered' : 'Incorrect selection' }));

        const summary = buildDeterministicSummary({
          format: 'mcq',
          percentage,
          totalMarks: totalMarksObtained,
          maxMarks: session.totalMarks,
          strengths,
          weaknesses,
        });

        const report = {
          examId: session.examId,
          title: session.title,
          docId: session.docId,
          docTitle: session.docTitle,
          format: 'mcq',
          difficulty: session.difficulty,
          provider: evalProvider,
          model: session.model,
          evaluatedAt: Date.now(),
          timeTakenSeconds,
          durationMinutes: session.durationMinutes,
          totalMarks: totalMarksObtained,
          rawScore,
          maxMarks: session.totalMarks,
          percentage,
          negativeMarking: session.negativeMarking,
          negativeMarksPerWrong: session.negativeMarksPerWrong,
          negativeDeduction: roundMarks(negativeDeduction),
          correctCount,
          incorrectCount,
          unansweredCount,
          questionResults,
          topicPerformance,
          strengths,
          weaknesses,
          improvementQuestions,
          summary,
        };

        session.result = report;
        res.json(report);
        return;
      }

      // Written examination evaluation — strictly uses the selected AI engine (no silent fallback)
      const writtenQs = session.questions as SecretWrittenQuestion[];
      const payloadItems = writtenQs.map((q) => ({
        id: q.id,
        number: q.number,
        question: q.question,
        topic: q.topic,
        maxMarks: q.maxMarks,
        expectedLength: q.expectedLength,
        markingCriteria: q.markingCriteria,
        modelAnswer: q.modelAnswer,
        studentAnswer: String(rawAnswers[q.id] ?? '').trim().slice(0, 8000),
      }));

      let evalById = new Map<
        string,
        {
          marksAwarded: number;
          feedback: string;
          missingConcepts: string[];
          mistakes: string[];
        }
      >();
      let summary = '';
      let evalModel: string | null = session.model;

      const allBlank = payloadItems.every((it) => !it.studentAnswer);
      if (allBlank) {
        payloadItems.forEach((it) => {
          evalById.set(it.id, {
            marksAwarded: 0,
            feedback: 'No answer was submitted for this question.',
            missingConcepts: it.markingCriteria.slice(0, 3),
            mistakes: ['Question left unanswered.'],
          });
        });
        summary = `No written responses were submitted. Score: 0 / ${session.totalMarks} (0%). Review the model answers below and try again.`;
      } else if (evalProvider === 'weiss') {
        const result = await callWeissExamEndpoint(options, '/exam/evaluate', {
          title: session.title,
          docTitle: session.docTitle,
          items: payloadItems,
        });
        if (result.error) {
          res.status(result.error.status).json(result.error.body);
          return;
        }
        evalModel = typeof result.data.model === 'string'
          ? result.data.model
          : (result.data.model as { name?: string } | undefined)?.name || evalModel || 'MINDORA AI (Ollama + Qwen)';
        summary = String(result.data.summary ?? '').trim().slice(0, 1200);
        const rawResults = Array.isArray(result.data.results) ? result.data.results : [];
        for (const r of rawResults) {
          const obj = (r ?? {}) as Record<string, unknown>;
          const id = String(obj.id ?? '').trim();
          const matchQ = writtenQs.find((q) => q.id === id);
          if (!matchQ) continue;
          evalById.set(id, {
            marksAwarded: roundMarks(clampNumber(obj.marksAwarded, 0, matchQ.maxMarks, 0)),
            feedback: String(obj.feedback ?? '').trim().slice(0, 1200) || 'Evaluated against marking criteria.',
            missingConcepts: Array.isArray(obj.missingConcepts)
              ? obj.missingConcepts.map((s) => String(s ?? '').trim().slice(0, 220)).filter(Boolean).slice(0, 8)
              : [],
            mistakes: Array.isArray(obj.mistakes)
              ? obj.mistakes.map((s) => String(s ?? '').trim().slice(0, 220)).filter(Boolean).slice(0, 8)
              : [],
          });
        }
      } else {
        const ai = options.getAiClient();
        const evalPrompt = payloadItems
          .map((it) =>
            [
              `--- QUESTION ${it.number} (id: ${it.id}, maxMarks: ${it.maxMarks}, topic: ${it.topic}, expectedLength: ${it.expectedLength}) ---`,
              `Question: ${it.question}`,
              `Marking Criteria:\n${it.markingCriteria.map((c, idx) => `${idx + 1}. ${c}`).join('\n')}`,
              `Model Answer:\n${it.modelAnswer}`,
              `Student Answer:\n${it.studentAnswer || '[NO ANSWER SUBMITTED]'}`,
            ].join('\n'),
          )
          .join('\n\n');

        const response = await options.generateWithRetry(ai, {
          model: options.modelName,
          contents: [
            'Evaluate every student written response below fairly and strictly according to conceptual correctness, completeness, factual accuracy, and relevance to the question and model answer.',
            'Do NOT grade by simple keyword matching — accept accurate paraphrasing and equivalent explanations. Award 0 if blank or completely off-topic. Never exceed maxMarks.',
            'Provide constructive feedback, specific missingConcepts, and specific factual mistakes (if any) for each question, plus an overall performance summary.',
            evalPrompt,
          ].join('\n\n'),
          config: {
            systemInstruction: 'You are a fair, rigorous academic examiner evaluating descriptive written exam answers. Output strictly valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                results: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
                      marksAwarded: { type: Type.NUMBER },
                      feedback: { type: Type.STRING },
                      missingConcepts: { type: Type.ARRAY, items: { type: Type.STRING } },
                      mistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['id', 'marksAwarded', 'feedback', 'missingConcepts', 'mistakes'],
                  },
                },
                summary: { type: Type.STRING },
              },
              required: ['results', 'summary'],
            },
          },
        });

        const parsed = safeJsonParse(response.text);
        evalModel = options.modelName;
        summary = String(parsed.summary ?? '').trim().slice(0, 1200);
        const rawResults = Array.isArray(parsed.results) ? parsed.results : [];
        for (const r of rawResults) {
          const obj = (r ?? {}) as Record<string, unknown>;
          const id = String(obj.id ?? '').trim();
          const matchQ = writtenQs.find((q) => q.id === id);
          if (!matchQ) continue;
          evalById.set(id, {
            marksAwarded: roundMarks(clampNumber(obj.marksAwarded, 0, matchQ.maxMarks, 0)),
            feedback: String(obj.feedback ?? '').trim().slice(0, 1200) || 'Evaluated against marking criteria.',
            missingConcepts: Array.isArray(obj.missingConcepts)
              ? obj.missingConcepts.map((s) => String(s ?? '').trim().slice(0, 220)).filter(Boolean).slice(0, 8)
              : [],
            mistakes: Array.isArray(obj.mistakes)
              ? obj.mistakes.map((s) => String(s ?? '').trim().slice(0, 220)).filter(Boolean).slice(0, 8)
              : [],
          });
        }
      }

      const questionResults = writtenQs.map((q) => {
        const studentAnswer = String(rawAnswers[q.id] ?? '').trim();
        const ev = evalById.get(q.id);
        const marksAwarded = !studentAnswer ? 0 : ev ? roundMarks(clampNumber(ev.marksAwarded, 0, q.maxMarks, 0)) : 0;
        const ratio = q.maxMarks > 0 ? marksAwarded / q.maxMarks : 0;
        const status = !studentAnswer
          ? 'unanswered'
          : ratio >= 0.75
            ? 'correct'
            : ratio >= 0.4
              ? 'partial'
              : 'incorrect';
        return {
          id: q.id,
          number: q.number,
          type: 'written' as const,
          question: q.question,
          topic: q.topic,
          chapter: q.chapter,
          page: q.page,
          expectedLength: q.expectedLength,
          maxMarks: q.maxMarks,
          marksAwarded,
          studentAnswer,
          modelAnswer: q.modelAnswer,
          markingCriteria: q.markingCriteria,
          status,
          feedback: ev?.feedback || (studentAnswer ? 'Answer reviewed.' : 'Not attempted.'),
          missingConcepts: ev?.missingConcepts || [],
          mistakes: ev?.mistakes || [],
        };
      });

      const totalMarksObtained = roundMarks(questionResults.reduce((s, r) => s + r.marksAwarded, 0));
      const percentage = session.totalMarks > 0 ? Math.max(0, Math.min(100, Math.round((totalMarksObtained / session.totalMarks) * 100))) : 0;
      const topicPerformance = computeTopicPerformance(questionResults);
      const { strengths, weaknesses } = deriveStrengthsWeaknesses(topicPerformance);
      const improvementQuestions = questionResults
        .filter((r) => r.maxMarks > 0 && r.marksAwarded / r.maxMarks < 0.7)
        .map((r) => ({
          id: r.id,
          number: r.number,
          topic: r.topic,
          reason: r.status === 'unanswered' ? 'Unanswered' : `Scored ${r.marksAwarded}/${r.maxMarks}`,
        }));

      const finalSummary =
        summary ||
        buildDeterministicSummary({
          format: 'written',
          percentage,
          totalMarks: totalMarksObtained,
          maxMarks: session.totalMarks,
          strengths,
          weaknesses,
        });

      const report = {
        examId: session.examId,
        title: session.title,
        docId: session.docId,
        docTitle: session.docTitle,
        format: 'written',
        difficulty: session.difficulty,
        provider: evalProvider,
        model: evalModel,
        evaluatedAt: Date.now(),
        timeTakenSeconds,
        durationMinutes: session.durationMinutes,
        totalMarks: totalMarksObtained,
        maxMarks: session.totalMarks,
        percentage,
        questionResults,
        topicPerformance,
        strengths,
        weaknesses,
        improvementQuestions,
        summary: finalSummary,
      };

      session.result = report;
      res.json(report);
    } catch (err) {
      // Do NOT delete session or overwrite result so student can retry evaluation with answers intact
      const { status, detail } = options.formatError(err);
      res.status(status).json({
        provider: evalProvider,
        detail: `${detail} Your submitted answers have been preserved so you can retry.`,
      });
    } finally {
      inFlightEvaluations.delete(examId);
    }
  });

  return router;
}
