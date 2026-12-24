import express, { type Request, type Response, type Router } from 'express';

export interface WeissProxyOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
}

const DEFAULT_WEISS_URL = 'http://127.0.0.1:8010';

function resolveWeissConfig(options?: WeissProxyOptions): {
  baseUrl: string;
  apiKey: string;
  endpointMode: 'local' | 'cloud';
} {
  const rawUrl = (options?.baseUrl ?? process.env.WEISS_AI_URL ?? DEFAULT_WEISS_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('WEISS_AI_URL must be a valid http or https URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WEISS_AI_URL must use http or https protocol.');
  }

  const normalized = parsed.toString().replace(/\/+$/, '');
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '0.0.0.0' || host === '::1';
  const apiKey = (options?.apiKey ?? process.env.WEISS_AI_API_KEY ?? '').trim();

  return {
    baseUrl: normalized,
    apiKey,
    endpointMode: isLocal ? 'local' : 'cloud',
  };
}

function buildHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function forwardJson(
  targetUrl: string,
  apiKey: string,
  method: 'GET' | 'POST',
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      method,
      headers: buildHeaders(apiKey),
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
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
    return { status: response.status, data: parsed };
  } finally {
    clearTimeout(timer);
  }
}

function unavailableHealthPayload(endpointMode: 'local' | 'cloud', reason: string) {
  return {
    status: 'unavailable',
    running: false,
    configured: false,
    endpointMode,
    provider: 'weiss',
    model: {
      name: 'MINDORA LLM (Qwen2.5-3B QLoRA)',
      baseModel: 'Qwen/Qwen2.5-3B-Instruct',
      version: 'not-running',
      trained: false,
      status: 'unavailable',
    },
    capabilities: {
      llm: { available: false, trained: false, status: 'unavailable' },
      ocrPrinted: { available: false, status: 'unavailable' },
      ocrHandwritten: { available: false, trained: false, status: 'not_configured' },
      pdfEngine: { available: false, status: 'unavailable' },
      knowledgeEngine: { available: false, status: 'unavailable' },
    },
    detail: reason,
  };
}

export function createWeissAiRouter(options?: WeissProxyOptions): Router {
  const router = express.Router();
  const inferenceTimeoutMs = options?.timeoutMs ?? 180_000;

  router.get('/health', async (_req: Request, res: Response) => {
    let cfg: ReturnType<typeof resolveWeissConfig>;
    try {
      cfg = resolveWeissConfig(options);
    } catch (err) {
      res.status(500).json(unavailableHealthPayload('local', err instanceof Error ? err.message : 'Invalid WEISS_AI_URL'));
      return;
    }

    try {
      const { status, data } = await forwardJson(`${cfg.baseUrl}/health`, cfg.apiKey, 'GET', undefined, 3000);
      const isWeissService =
        Boolean(data) &&
        (data.service === 'weiss-ai' || (typeof data.capabilities === 'object' && typeof data.model === 'object'));

      if (status >= 400 || !isWeissService) {
        const msg =
          typeof data.detail === 'string'
            ? data.detail
            : !isWeissService
              ? 'Service at WEISS_AI_URL did not identify as MINDORA AI backend.'
              : `MINDORA AI health check returned HTTP ${status}.`;
        res.status(200).json(unavailableHealthPayload(cfg.endpointMode, msg));
        return;
      }
      res.json({
        ...data,
        running: true,
        provider: 'weiss',
        endpointMode: cfg.endpointMode,
      });
    } catch {
      const hint =
        cfg.endpointMode === 'local'
          ? 'Local MINDORA AI server is not running. Start `uvicorn weiss_ai.app:app --host 127.0.0.1 --port 8010` on your machine, or set WEISS_AI_URL for a cloud GPU endpoint.'
          : 'Configured MINDORA AI cloud endpoint is unreachable. Check your server status and WEISS_AI_URL.';
      res.json(unavailableHealthPayload(cfg.endpointMode, hint));
    }
  });

  const proxyPost = (upstreamPath: string, requireNonEmptyBody = false) => {
    return async (req: Request, res: Response) => {
      if (requireNonEmptyBody && (!req.body || typeof req.body !== 'object')) {
        res.status(400).json({ detail: 'Request body must be a JSON object.' });
        return;
      }

      let cfg: ReturnType<typeof resolveWeissConfig>;
      try {
        cfg = resolveWeissConfig(options);
      } catch (err) {
        res.status(500).json({
          code: 'WEISS_AI_CONFIG_ERROR',
          detail: err instanceof Error ? err.message : 'Invalid WEISS_AI_URL configuration.',
        });
        return;
      }

      try {
        const { status, data } = await forwardJson(
          `${cfg.baseUrl}${upstreamPath}`,
          cfg.apiKey,
          'POST',
          req.body,
          inferenceTimeoutMs,
        );
        res.status(status).json(data);
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        res.status(503).json({
          code: isAbort ? 'WEISS_AI_TIMEOUT' : 'WEISS_AI_UNAVAILABLE',
          provider: 'weiss',
          detail: isAbort
            ? 'MINDORA AI request timed out waiting for the local or cloud GPU model.'
            : 'MINDORA AI backend is not running or unreachable. Start the local MINDORA AI Python service (or configure WEISS_AI_URL). Gemini AI was NOT used as a fallback.',
        });
      }
    };
  };

  router.post('/chat', proxyPost('/chat', true));
  router.post('/ai/topics', proxyPost('/ai/topics', true));
  router.post('/ai/quiz', proxyPost('/ai/quiz', true));
  router.post('/ai/studio', proxyPost('/ai/studio', true));
  router.post('/ai/tts', proxyPost('/ai/tts', true));
  router.post('/pdf/process', proxyPost('/pdf/process', true));
  router.post('/ocr/extract', proxyPost('/ocr/extract', true));
  router.post('/knowledge/index', proxyPost('/knowledge/index', true));
  router.post('/knowledge/query', proxyPost('/knowledge/query', true));
  router.post('/exam/analyze', proxyPost('/exam/analyze', true));
  router.post('/exam/generate', proxyPost('/exam/generate', true));
  router.post('/exam/evaluate', proxyPost('/exam/evaluate', true));

  return router;
}
