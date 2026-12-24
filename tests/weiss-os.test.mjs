import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createWeissAiRouter } from '../server/weiss-ai-proxy.ts';

async function startExpressRouter(routerFactory) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/weiss', routerFactory);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('WEISS proxy reports unavailable cleanly and NEVER falls back to Gemini when local backend is down', async () => {
  // Port 1 on loopback refuses immediately
  const proxy = await startExpressRouter(createWeissAiRouter({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 }));
  try {
    const healthRes = await fetch(`${proxy.baseUrl}/api/weiss/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.running, false);
    assert.equal(health.status, 'unavailable');
    assert.equal(health.provider, 'weiss');

    for (const [endpoint, body] of [
      ['/api/weiss/chat', { question: 'Explain paging', sources: [] }],
      ['/api/weiss/ai/studio', { type: 'summary', title: 'Test', entries: [{ title: 'Notes' }] }],
      ['/api/weiss/ai/quiz', { docTitle: 'Notes', pages: [{ page: 1, text: 'Sample text' }] }],
    ]) {
      const res = await fetch(`${proxy.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 503);
      const payload = await res.json();
      assert.equal(payload.code, 'WEISS_AI_UNAVAILABLE');
      assert.equal(payload.provider, 'weiss');
      assert.match(payload.detail, /Gemini AI was NOT used as a fallback/i);
    }
  } finally {
    await proxy.close();
  }
});

test('WEISS proxy rejects invalid WEISS_AI_URL protocol (SSRF guard)', async () => {
  const proxy = await startExpressRouter(createWeissAiRouter({ baseUrl: 'file:///etc/passwd' }));
  try {
    const res = await fetch(`${proxy.baseUrl}/api/weiss/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'test', sources: [] }),
    });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.code, 'WEISS_AI_CONFIG_ERROR');
  } finally {
    await proxy.close();
  }
});

test('WEISS proxy forwards Bearer token and supports all 10 AI Studio tools + chat/quiz/topics/pdf against local or cloud server', async () => {
  const seenRequests = [];
  const mockUpstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const parsed = raw ? JSON.parse(raw) : {};
      seenRequests.push({
        url: req.url,
        method: req.method,
        auth: req.headers.authorization || '',
        body: parsed,
      });

      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/health') {
        res.end(
          JSON.stringify({
            service: 'weiss-ai',
            status: 'ok',
            model: { name: 'WEISS LLM (qwen2.5:3b)', version: 'ollama-local', trained: false },
          }),
        );
        return;
      }
      if (req.url === '/chat') {
        res.end(JSON.stringify({ heading: 'Paging Overview', answer: ['Uses page tables.'], bullets: [], sources: [], hasPdfText: true }));
        return;
      }
      if (req.url === '/ai/topics') {
        res.end(JSON.stringify({ tags: ['virtual-memory', 'paging'] }));
        return;
      }
      if (req.url === '/ai/quiz') {
        res.end(
          JSON.stringify({
            keyTerms: ['paging'],
            questions: [{ question: 'What maps pages?', options: ['MMU', 'ALU', 'DMA', 'GPU'], answer: 0, explain: 'Page 1', page: 1 }],
          }),
        );
        return;
      }
      if (req.url === '/ai/studio') {
        res.end(JSON.stringify({ tool: parsed.type, ok: true, hasPdfText: true }));
        return;
      }
      if (req.url === '/pdf/process') {
        res.end(JSON.stringify({ docId: parsed.docId, pages: [{ page: 1, text: 'OCR extracted line' }], ocrPages: 1 }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: 'Not found' }));
    });
  });

  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = mockUpstream.address().port;

  const proxy = await startExpressRouter(
    createWeissAiRouter({
      baseUrl: `http://127.0.0.1:${upstreamPort}`,
      apiKey: 'weiss-secret-token',
    }),
  );

  try {
    const health = await (await fetch(`${proxy.baseUrl}/api/weiss/health`)).json();
    assert.equal(health.running, true);
    assert.equal(health.model.name, 'WEISS LLM (qwen2.5:3b)');

    const chatRes = await (
      await fetch(`${proxy.baseUrl}/api/weiss/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'How does paging work?', sources: [] }),
      })
    ).json();
    assert.equal(chatRes.heading, 'Paging Overview');

    const studioTypes = [
      'summary',
      'notes',
      'report',
      'table',
      'mindmap',
      'slides',
      'audio',
      'video',
      'infographic',
      'flashcards',
    ];
    for (const type of studioTypes) {
      const studioRes = await fetch(`${proxy.baseUrl}/api/weiss/ai/studio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, title: 'OS Notes', entries: [{ title: 'OS.pdf' }] }),
      });
      assert.equal(studioRes.status, 200);
      const data = await studioRes.json();
      assert.equal(data.tool, type);
    }

    const pdfRes = await (
      await fetch(`${proxy.baseUrl}/api/weiss/pdf/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId: 'd1', docTitle: 'Scan.pdf', pdfBase64: 'JVBERi0xLjQK' }),
      })
    ).json();
    assert.equal(pdfRes.ocrPages, 1);

    // Every proxied request included the server-side Bearer header
    assert.ok(seenRequests.every((r) => r.auth === 'Bearer weiss-secret-token'));
  } finally {
    await proxy.close();
    await new Promise((resolve) => mockUpstream.close(resolve));
  }
});

test('Existing Gemini routes and frontend branching remain intact without cross-fallback', () => {
  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  for (const route of ["'/api/health'", "'/api/chat'", "'/api/ai/topics'", "'/api/ai/quiz'", "'/api/ai/studio'", "'/api/weiss'"]) {
    assert.ok(serverSource.includes(route), `Expected server.ts to preserve route ${route}`);
  }

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes("getAiProvider() === 'weiss'"), 'Expected src/services/api.js to branch on active AI provider');
  assert.ok(apiSource.includes("'/api/weiss/chat'"), 'Expected WEISS chat endpoint wiring');
  assert.ok(apiSource.includes("'/api/chat'"), 'Expected existing Gemini chat endpoint preserved');
});

test('WEISS proxy rejects unrelated HTTP servers that lack WEISS AI service identity', async () => {
  const unrelatedServer = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 'healthy' }));
  });
  await new Promise((resolve) => unrelatedServer.listen(0, '127.0.0.1', resolve));
  const proxy = await startExpressRouter(
    createWeissAiRouter({ baseUrl: `http://127.0.0.1:${unrelatedServer.address().port}` }),
  );
  try {
    const health = await (await fetch(`${proxy.baseUrl}/api/weiss/health`)).json();
    assert.equal(health.running, false);
    assert.equal(health.status, 'unavailable');
  } finally {
    await proxy.close();
    await new Promise((resolve) => unrelatedServer.close(resolve));
  }
});

test('Floating widget runs in General AI mode without PDF context while preserving PDF-grounded Study Workspace', () => {
  const widgetSource = fs.readFileSync(path.resolve('src/components/chat-widget.js'), 'utf8');
  assert.ok(widgetSource.includes("mode: 'general'"), 'Floating chat widget must mount in general mode');
  assert.ok(widgetSource.includes('clearGeneralChat'), 'Floating widget must clear only general chat');
  assert.ok(!widgetSource.includes('getActiveNotebook'), 'Floating widget should not depend on active notebook');

  const chatViewSource = fs.readFileSync(path.resolve('src/components/chat-view.js'), 'utf8');
  assert.ok(chatViewSource.includes("isGeneral ? ['badge--live', 'General AI'] : BADGES[m.kind]"));
  assert.ok(chatViewSource.includes("${isGeneral ? '' : sourceCards(m.sources, notebookId)}"));

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes('sources: isGeneral ? [] : sources'));
  assert.ok(apiSource.includes("mode: isGeneral ? 'general' : 'notebook'"));

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes("const isGeneralMode = mode === 'general'"));

  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('if req.mode == "general" or not req.sources:'));

  const workspaceSource = fs.readFileSync(path.resolve('src/pages/assistant.js'), 'utf8');
  assert.ok(!workspaceSource.includes("mode: 'general'"), 'Study Workspace must stay in PDF-grounded notebook mode');
});

test('Audio TTS proxy forwards Bearer token and rejects unavailable WEISS AI without Gemini fallback', async () => {
  const downProxy = await startExpressRouter(createWeissAiRouter({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 }));
  try {
    const downRes = await fetch(`${downProxy.baseUrl}/api/weiss/ai/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Virtual memory test', voice: 'Kore' }),
    });
    assert.equal(downRes.status, 503);
    const downBody = await downRes.json();
    assert.equal(downBody.code, 'WEISS_AI_UNAVAILABLE');
    assert.match(downBody.detail, /Gemini AI was NOT used as a fallback/i);
  } finally {
    await downProxy.close();
  }

  let seenAuth = '';
  const mockTtsServer = http.createServer((req, res) => {
    seenAuth = req.headers.authorization || '';
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/ai/tts') {
      res.end(JSON.stringify({ audioBase64: 'UklGRg==', mimeType: 'audio/wav', provider: 'weiss', voice: 'Kore' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ detail: 'Not found' }));
  });
  await new Promise((resolve) => mockTtsServer.listen(0, '127.0.0.1', resolve));
  const upProxy = await startExpressRouter(
    createWeissAiRouter({ baseUrl: `http://127.0.0.1:${mockTtsServer.address().port}`, apiKey: 'tts-secret' }),
  );
  try {
    const upRes = await fetch(`${upProxy.baseUrl}/api/weiss/ai/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Virtual memory test', voice: 'Kore' }),
    });
    assert.equal(upRes.status, 200);
    const body = await upRes.json();
    assert.equal(body.provider, 'weiss');
    assert.equal(body.mimeType, 'audio/wav');
    assert.equal(seenAuth, 'Bearer tts-secret');
  } finally {
    await upProxy.close();
    await new Promise((resolve) => mockTtsServer.close(resolve));
  }
});

test('Studio viewer provides non-truncated Mind Map, WAV/TXT Audio downloads, and HD 16:9 Canvas Video player', () => {
  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes("app.post('/api/ai/tts'"), 'server.ts must expose Gemini TTS route');
  assert.ok(serverSource.includes("gemini-3.8-flash-lite-tts"), 'server.ts must use gemini-3.8-flash-lite-tts');
  assert.ok(serverSource.includes("apiVersion: 'v1beta'"), 'Gemini TTS client must use v1beta');

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes('generateSpeech('), 'api.js must expose generateSpeech');
  assert.ok(apiSource.includes("'/api/weiss/ai/tts'"), 'api.js must route WEISS TTS to /api/weiss/ai/tts');
  assert.ok(apiSource.includes("'/api/ai/tts'"), 'api.js must route Gemini TTS to /api/ai/tts');

  const viewerSource = fs.readFileSync(path.resolve('src/components/studio-viewer.js'), 'utf8');
  assert.ok(viewerSource.includes('buildStandaloneMindMapSvg'), 'Mind map should export full-text SVG');
  assert.ok(!viewerSource.includes('function clip('), 'Mind map should not use ellipsis clip helper');
  assert.ok(viewerSource.includes('data-download-wav'), 'Audio viewer must include Download Audio (.wav)');
  assert.ok(viewerSource.includes('data-download-txt'), 'Audio viewer must include Script (.txt) download');
  assert.ok(viewerSource.includes('id="videoCanvas"'), 'Video viewer must use 16:9 Canvas player');
  assert.ok(viewerSource.includes('data-export-video'), 'Video viewer must support .webm export');
  assert.ok(viewerSource.includes('normalizeVideoScene'), 'Video viewer must normalize malformed/legacy scenes');
  assert.ok(serverSource.includes("from './server/weiss-ai-proxy.ts'"), 'server.ts must import weiss-ai-proxy.ts for node production start');
});

test('renderVideoFrame executes cleanly across all 4 diagram modes and draws title, keyPoints, diagram, and captions', () => {
  const viewerSource = fs.readFileSync(path.resolve('src/components/studio-viewer.js'), 'utf8');
  const snippet = viewerSource.slice(viewerSource.indexOf('function canvasWrapText'), viewerSource.indexOf('function openVideo'));
  const renderVideoFrame = new Function(`${snippet}\nreturn renderVideoFrame;`)();

  const sampleScenes = [0, 1, 2, 3].map((idx) => ({
    title: `Scene Title ${idx + 1}`,
    narration: `Narration explaining concept ${idx + 1} clearly for learners.`,
    visualCue: `Diagram for concept ${idx + 1}`,
    keyPoints: ['First key insight', 'Second core takeaway', 'Third practical rule'],
  }));

  for (let sceneIndex = 0; sceneIndex < sampleScenes.length; sceneIndex += 1) {
    for (const progress of [0, 0.5, 1]) {
      const drawnText = [];
      const fills = [];
      const ctx = {
        _alpha: 1,
        _stack: [],
        _fillStyle: '',
        set globalAlpha(v) { this._alpha = v; },
        get globalAlpha() { return this._alpha; },
        set fillStyle(v) { this._fillStyle = typeof v === 'string' ? v : 'grad'; },
        get fillStyle() { return this._fillStyle; },
        set strokeStyle(_) {},
        set lineWidth(_) {},
        set font(_) {},
        save() { this._stack.push(this._alpha); },
        restore() { this._alpha = this._stack.pop() ?? 1; },
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arcTo(...args) {
          assert.ok(args.every((n) => Number.isFinite(n)));
          assert.ok(args[4] >= 0);
        },
        arc() {},
        closePath() {},
        fill() { fills.push(this._fillStyle); },
        stroke() {},
        fillText(text) { drawnText.push(String(text)); },
        measureText(text) { return { width: String(text).length * 9 }; },
      };

      renderVideoFrame(ctx, {
        deckTitle: 'Software Project Management',
        scenes: sampleScenes,
        sceneIndex,
        progress,
        showCaptions: true,
        engineLabel: 'Gemini AI',
      });

      assert.ok(drawnText.some((t) => t.includes(`Scene Title ${sceneIndex + 1}`)), 'Must draw slide title');
      assert.ok(drawnText.includes('VISUAL DIAGRAM'), 'Must draw visual diagram card');
      assert.ok(drawnText.some((t) => t.includes('First key insight')), 'Must draw key point cards');
      assert.ok(fills.includes('rgba(9, 14, 28, 0.88)'), 'Must draw caption scrim');
    }
  }
});

test('Video player supports full-length per-scene AI voiceover and WebM audio stream muxing', () => {
  const viewerSource = fs.readFileSync(path.resolve('src/components/studio-viewer.js'), 'utf8');
  assert.ok(viewerSource.includes('getSceneAudioBuffer'), 'Video player should cache per-scene TTS audio buffers');
  assert.ok(viewerSource.includes('createMediaStreamDestination'), 'WebM export must mux decoded AI voiceover audio into video stream');
  assert.ok(viewerSource.includes('decodeAudioData'), 'Video player must decode WAV audio via Web Audio API');
  assert.ok(viewerSource.includes('splitSpeechChunks'), 'Fallback speech must split sentences to avoid browser cutoff');

  const snippet = viewerSource.slice(viewerSource.indexOf('function splitSpeechChunks'), viewerSource.indexOf('function openVideo'));
  const splitSpeechChunks = new Function(`${snippet}\nreturn splitSpeechChunks;`)();
  const chunks = splitSpeechChunks('First short sentence. ' + 'word '.repeat(45) + 'end.');
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => c.length <= 130));
});

test('Gemini and WEISS OCR pipelines support scanned and written PDFs without cross-fallback', async () => {
  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes("express.json({ limit: '40mb' })"), 'server.ts must allow base64 PDFs up to 40mb JSON');
  assert.ok(serverSource.includes("app.post('/api/ocr/extract'"), 'server.ts must expose /api/ocr/extract');
  assert.ok(serverSource.includes('inlineData: { mimeType, data }'), '/api/ocr/extract must send page images to Gemini multimodal');

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes('extractPdfWithOcr('), 'api.js must expose extractPdfWithOcr');
  assert.ok(apiSource.includes('ensureDocumentText('), 'api.js must expose ensureDocumentText');
  assert.ok(apiSource.includes('geminiExtractOcr('), 'api.js must expose geminiExtractOcr');
  assert.ok(apiSource.includes('weissOcrPage('), 'api.js must expose weissOcrPage');
  assert.ok(apiSource.includes("'/api/ocr/extract'"), 'api.js must call Gemini /api/ocr/extract when Gemini is active');
  assert.ok(apiSource.includes('api.weissProcessPdf(doc, file'), 'api.js must call WEISS PDF/OCR engine when WEISS is active');

  const pdfTextSource = fs.readFileSync(path.resolve('src/services/pdf-text.js'), 'utf8');
  assert.ok(pdfTextSource.includes('export async function renderPdfPagesForOcr'), 'pdf-text.js must render pages for OCR');

  for (const rel of ['src/services/chat.js', 'src/pages/assistant.js', 'src/pages/flashcards.js']) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(
      src.includes('ensureDocumentText') || src.includes('extractPdfWithOcr'),
      `${rel} must run OCR recovery on unindexed local PDFs`,
    );
  }

  // Verify /api/weiss/ocr/extract forwards Bearer token and rejects unavailable WEISS backend without Gemini fallback
  const downProxy = await startExpressRouter(createWeissAiRouter({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 }));
  try {
    const downRes = await fetch(`${downProxy.baseUrl}/api/weiss/ocr/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: 'AAAA', pageNumber: 1, mode: 'handwritten' }),
    });
    assert.equal(downRes.status, 503);
    const downBody = await downRes.json();
    assert.equal(downBody.code, 'WEISS_AI_UNAVAILABLE');
    assert.match(downBody.detail, /Gemini AI was NOT used as a fallback/i);
  } finally {
    await downProxy.close();
  }

  let seenAuth = '';
  let seenBody = null;
  const mockOcrServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      seenAuth = req.headers.authorization || '';
      seenBody = raw ? JSON.parse(raw) : {};
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/ocr/extract') {
        res.end(JSON.stringify({ mode: seenBody.mode, engine: 'TrOCR', page: 1, text: 'Handwritten formula E=mc^2', lines: [] }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: 'Not found' }));
    });
  });
  await new Promise((resolve) => mockOcrServer.listen(0, '127.0.0.1', resolve));
  const upProxy = await startExpressRouter(
    createWeissAiRouter({ baseUrl: `http://127.0.0.1:${mockOcrServer.address().port}`, apiKey: 'ocr-secret' }),
  );
  try {
    const upRes = await fetch(`${upProxy.baseUrl}/api/weiss/ocr/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: 'data:image/jpeg;base64,AAAA', pageNumber: 1, mode: 'handwritten' }),
    });
    assert.equal(upRes.status, 200);
    const body = await upRes.json();
    assert.equal(body.mode, 'handwritten');
    assert.equal(body.text, 'Handwritten formula E=mc^2');
    assert.equal(seenAuth, 'Bearer ocr-secret');
  } finally {
    await upProxy.close();
    await new Promise((resolve) => mockOcrServer.close(resolve));
  }
});

test('Equation rendering, canvas/TTS formatting, XSS safety, and Gemini/WEISS prompt support work end-to-end', async () => {
  const { renderMathHtml, formatMathForCanvas, equationToSpokenText } = await import('../src/utils/math.js');

  const html = renderMathHtml('Energy is $E = mc^2$, cost is $50, block: $$\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$ and <script>alert(1)</script>');
  assert.ok(html.includes('class="katex"'), 'Must render LaTeX equations via KaTeX');
  assert.ok(html.includes('class="math-block"'), 'Must render display equations in math-block');
  assert.ok(html.includes('$50'), 'Must keep plain currency like $50 unparsed');
  assert.ok(!html.includes('<script>'), 'Must escape raw HTML/script tags');
  assert.ok(html.includes('&lt;script&gt;'), 'Must escape HTML tags cleanly');

  const parenHtml = renderMathHtml('Gradient \\(\\nabla f(x)\\) and \\[\\sum_{i=1}^n i\\]');
  assert.ok(parenHtml.includes('class="math-inline"'));
  assert.ok(parenHtml.includes('class="math-block"'));

  const canvasTxt = formatMathForCanvas('Formula: $E = mc^2 + \\frac{\\pi}{2} \\times \\sqrt{x}$');
  assert.ok(canvasTxt.includes('mc²'), 'Canvas formatter should use Unicode superscripts');
  assert.ok(canvasTxt.includes('π/2'), 'Canvas formatter should convert fractions and Greek symbols');
  assert.ok(canvasTxt.includes('√(x)'), 'Canvas formatter should convert square roots');
  assert.ok(!canvasTxt.includes('$'), 'Canvas formatter must strip LaTeX dollar delimiters');

  const spoken = equationToSpokenText('$E = mc^2 \\pm 1$');
  assert.match(spoken, /equals/i);
  assert.match(spoken, /squared/i);
  assert.match(spoken, /plus or minus/i);

  for (const rel of [
    'src/components/chat-view.js',
    'src/components/studio-viewer.js',
    'src/components/doc-viewer.js',
    'src/pages/quizzes.js',
    'src/pages/flashcards.js',
  ]) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(src.includes('renderMathHtml'), `${rel} must render equations using renderMathHtml`);
  }

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes('mathematical/scientific equations'), 'Gemini OCR must instruct LaTeX equation transcription');
  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('ocrEquations'), 'WEISS AI health must expose ocrEquations capability');
  assert.ok(pyAppSource.includes('req.mode == "equation"'), 'WEISS AI /ocr/extract must support equation mode');
});

test('Studio Customize modal enforces 3 languages (English, Kannada, Hindi) and all Studio formats end-to-end', () => {
  const modalSource = fs.readFileSync(path.resolve('src/components/studio-customize-modal.js'), 'utf8');
  assert.ok(modalSource.includes("id: 'English'"), 'Customize modal must include English');
  assert.ok(modalSource.includes("id: 'Kannada'"), 'Customize modal must include Kannada');
  assert.ok(modalSource.includes("id: 'Hindi'"), 'Customize modal must include Hindi');

  // Ensure strictly only the 3 requested languages are present in STUDIO_LANGUAGES
  const langBlockMatch = modalSource.match(/export const STUDIO_LANGUAGES = \[([\s\S]*?)\];/);
  assert.ok(langBlockMatch, 'STUDIO_LANGUAGES must be exported');
  const langIds = [...langBlockMatch[1].matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(langIds, ['English', 'Kannada', 'Hindi']);

  // Verify exact 4 Audio Overview formats match requested design
  for (const fmt of ["id: 'Deep Dive'", "id: 'Brief'", "id: 'Critique'", "id: 'Debate'"]) {
    assert.ok(modalSource.includes(fmt), `Audio format missing: ${fmt}`);
  }

  // Verify all 10 Studio tools have custom format cards configured
  for (const toolId of ['summary', 'notes', 'audio', 'video', 'slides', 'mindmap', 'flashcards', 'quiz', 'report', 'infographic']) {
    assert.ok(modalSource.includes(`${toolId}:`), `TOOL_FORMATS must define options for ${toolId}`);
  }

  // Verify Length options and Sources / Focus controls
  assert.ok(modalSource.includes("id: 'Short'") && modalSource.includes("id: 'Default'") && modalSource.includes("id: 'Long'"));
  assert.ok(modalSource.includes('id="custSourcesToggle"') && modalSource.includes('id="custFocusInput"'));

  // Verify assistant.js invokes openStudioCustomizeModal before buildStudioItem
  const assistantSource = fs.readFileSync(path.resolve('src/pages/assistant.js'), 'utf8');
  assert.ok(assistantSource.includes('openStudioCustomizeModal({ tool, docs })'));
  assert.ok(assistantSource.includes('custom.selectedDocIds.includes(d.id)'));

  // Verify api.js, studio.js, server.ts, weiss_ai/app.py, and studio-viewer.js forward & apply customization
  const studioSource = fs.readFileSync(path.resolve('src/services/studio.js'), 'utf8');
  assert.ok(studioSource.includes('format, language, length, difficulty, focus'));

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes("cleanLang === 'Kannada'") && serverSource.includes("cleanLang === 'Hindi'"));
  assert.ok(serverSource.includes("audioStyleMap"));

  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('def _build_custom_hints('));
  assert.ok(pyAppSource.includes('clean_lang == "Kannada"') && pyAppSource.includes('clean_lang == "Hindi"'));

  const viewerSource = fs.readFileSync(path.resolve('src/components/studio-viewer.js'), 'utf8');
  assert.ok(viewerSource.includes("kn-IN") && viewerSource.includes("hi-IN") && viewerSource.includes("en-US"));
});

test('App and AI assistant branding uses MINDORA AI across key UI surfaces', () => {
  const htmlSource = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.ok(htmlSource.includes('<title>MINDORA AI - Personal AI Study & Knowledge System</title>'));

  const configSource = fs.readFileSync(path.resolve('src/config.js'), 'utf8');
  assert.ok(configSource.includes("APP_NAME = 'MINDORA AI'"));

  const sidebarSource = fs.readFileSync(path.resolve('src/components/sidebar.js'), 'utf8');
  assert.ok(sidebarSource.includes('>MINDORA AI<'));

  const providerSource = fs.readFileSync(path.resolve('src/services/ai-provider.js'), 'utf8');
  assert.ok(providerSource.includes('<span>MINDORA AI</span>'));

  const widgetSource = fs.readFileSync(path.resolve('src/components/chat-widget.js'), 'utf8');
  assert.ok(widgetSource.includes('<h2 id="widgetTitleText">MINDORA AI</h2>'));

  const chatViewSource = fs.readFileSync(path.resolve('src/components/chat-view.js'), 'utf8');
  assert.ok(!chatViewSource.includes("'ai-general': ['badge--live', 'MINDORA AI']"), 'Gemini replies must never show MINDORA AI badge alongside Gemini AI');
  assert.ok(chatViewSource.includes("? '<span class=\"badge badge--local\">Gemini AI</span>'"));
});

test('Quiz Center card overflow CSS, MINDORA OCR fallback, and Audio/Video voiceover fixes stay wired', () => {
  const pagesCss = fs.readFileSync(path.resolve('src/styles/pages.css'), 'utf8');
  assert.ok(pagesCss.includes('.quiz-card {') && pagesCss.includes('overflow: hidden;'));
  assert.ok(pagesCss.includes('.quiz-card__title') && pagesCss.includes('overflow-wrap: anywhere;'));

  const componentsCss = fs.readFileSync(path.resolve('src/styles/components.css'), 'utf8');
  assert.ok(componentsCss.includes('.chip {') && componentsCss.includes('max-width: 100%;'));

  const studioSource = fs.readFileSync(path.resolve('src/services/studio.js'), 'utf8');
  assert.ok(studioSource.includes('format, language, length, provider'), 'All Studio items must save active provider');

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes('api.weissOcrPage({'), 'MINDORA OCR must fall back to browser-rendered page OCR if PDF bytes OCR yields sparse text');
  assert.ok(apiSource.includes('JSON.stringify({ text, voice, style, language })'), 'TTS calls must forward selected language');

  const viewerSource = fs.readFileSync(path.resolve('src/components/studio-viewer.js'), 'utf8');
  assert.ok(viewerSource.includes('ensureWavForVoice'), 'Audio Overview Play button must support direct WAV playback');
  assert.ok(viewerSource.includes('ttsBackendUnavailable'), 'Video Overview must skip stalled TTS retries cleanly after backend unavailability');
  assert.ok(viewerSource.includes("item.payload?.provider || getAiProvider()"), 'Viewers must read saved provider label');

  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('System.Speech.Synthesis.SpeechSynthesizer'), 'MINDORA TTS must support built-in Windows SAPI synthesis');
  assert.ok(pyAppSource.includes('_coerce_answer_index'), 'MINDORA Quiz endpoint must normalize int/string/letter answers');
  assert.ok(pyAppSource.includes('_prose_to_chat_payload'), 'MINDORA Chat endpoint must recover gracefully from non-JSON LLM prose');
});

test('All 10 AI Studio tools define distinct tailored controls, counts, difficulty options, and prompt forwarding', () => {
  const modalSource = fs.readFileSync(path.resolve('src/components/studio-customize-modal.js'), 'utf8');
  assert.ok(modalSource.includes('export const STUDIO_DIFFICULTIES'), 'Must export STUDIO_DIFFICULTIES');
  assert.ok(modalSource.includes('export const TOOL_CONTROLS'), 'Must export TOOL_CONTROLS');

  const controlsMatch = modalSource.match(/export const TOOL_CONTROLS = \{([\s\S]*?)\n\};/);
  assert.ok(controlsMatch, 'TOOL_CONTROLS block must exist');
  const expectedTools = [
    ['summary', 'Summary format', 'Summary length', 'Quick brief'],
    ['notes', 'Note style', 'Detail level', 'Full study guide'],
    ['audio', 'Format', 'Episode length', 'Short (~2 min)'],
    ['video', 'Visual style', 'Scene pacing', 'Long (7–8 scenes)'],
    ['slides', 'Deck format', 'Slide count', 'More (9–12 slides)'],
    ['mindmap', 'Map layout', 'Map depth', 'Expanded (8 branches)'],
    ['flashcards', 'Card style', 'Number of cards', 'More (18 cards)'],
    ['quiz', 'Question style', 'Number of questions', 'Default (8)'],
    ['report', 'Report format', 'Report depth', 'Comprehensive paper'],
    ['infographic', 'Visual layout', 'Level of detail', 'Detailed'],
  ];

  for (const [toolId, fmtLabel, lenLabel, choiceLabel] of expectedTools) {
    assert.ok(modalSource.includes(`${toolId}:`), `TOOL_CONTROLS missing ${toolId}`);
    assert.ok(controlsMatch[1].includes(fmtLabel), `Expected ${toolId} format label: ${fmtLabel}`);
    assert.ok(controlsMatch[1].includes(lenLabel), `Expected ${toolId} length label: ${lenLabel}`);
    assert.ok(controlsMatch[1].includes(choiceLabel), `Expected ${toolId} length choice: ${choiceLabel}`);
  }

  // Only quiz & flashcards should expose Level of difficulty
  assert.ok(modalSource.includes('for="custDiffSelect">Level of difficulty</label>'));
  assert.ok(modalSource.includes("studio-cust__row--4"));

  // Check forwarding through assistant.js -> studio.js -> api.js -> server.ts -> weiss_ai/app.py
  const assistantSource = fs.readFileSync(path.resolve('src/pages/assistant.js'), 'utf8');
  assert.ok(assistantSource.includes('difficulty: custom.difficulty'));

  const studioSource = fs.readFileSync(path.resolve('src/services/studio.js'), 'utf8');
  assert.ok(studioSource.includes("difficulty = ''"));

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes('difficulty'));

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes('toolLengthMap'));
  assert.ok(serverSource.includes('difficultyInstruction'));

  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('_TOOL_LENGTH_HINTS'));
  assert.ok(pyAppSource.includes('_studio_schema_hint'));
  assert.ok(pyAppSource.includes('_normalize_studio_payload'));
  assert.ok(pyAppSource.includes('difficulty: str = ""'));
});

test('Local download & MINDORA AI Windows/macOS/Linux runtime readiness checks pass', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.devDependencies.esbuild, '>=0.25.0', 'esbuild range must avoid vite 8.4+ peerOptional ERESOLVE');

  const localReq = fs.readFileSync(path.resolve('weiss_ai/requirements-local.txt'), 'utf8');
  for (const dep of ['fastapi', 'uvicorn', 'pymupdf', 'rapidocr', 'onnxruntime', 'pyttsx3']) {
    assert.ok(localReq.includes(dep), `requirements-local.txt must include ${dep}`);
  }

  const pyCfg = fs.readFileSync(path.resolve('weiss_ai/config.py'), 'utf8');
  assert.ok(pyCfg.includes('def _load_dotenv_if_present'), 'config.py must auto-load .env defaults for local runs');

  const apiSource = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.ok(apiSource.includes("mode: handwritten ? 'printed' : 'handwritten'"), 'api.js must fall back between handwritten and printed OCR modes');
});

test('Chat renders inline SVG flowcharts and diagrams for both Gemini AI and MINDORA AI when needed', async () => {
  const { normalizeChatDiagram, buildChatDiagramSvg, renderChatDiagramHtml } = await import('../src/utils/diagram.js');

  const normalized = normalizeChatDiagram({
    title: 'HTTP Request Lifecycle',
    type: 'flowchart',
    nodes: [
      { id: 's', label: 'Client Sends Request', kind: 'start' },
      { id: 'd', label: 'Cache Hit?', kind: 'decision' },
      { id: 'c', label: 'Return Cached Response', kind: 'end' },
      { id: 'o', label: 'Query Origin & <script>', kind: 'process' },
    ],
    edges: [
      { from: 's', to: 'd', label: '' },
      { from: 'd', to: 'c', label: 'Yes' },
      { from: 'd', to: 'o', label: 'No' },
    ],
  });

  assert.ok(normalized);
  assert.equal(normalized.nodes.length, 4);
  assert.equal(normalized.edges.length, 3);

  const svg = buildChatDiagramSvg(normalized);
  assert.ok(svg.includes('<svg class="chat-diagram__svg"'), 'Must output SVG flowchart');
  assert.ok(svg.includes('Client Sends Request'), 'SVG must include node labels');
  assert.ok(svg.includes('&lt;script&gt;'), 'SVG must escape HTML characters');
  assert.ok(svg.includes('Decision'), 'SVG must highlight decision nodes');

  const cardHtml = renderChatDiagramHtml(normalized, 2);
  assert.ok(cardHtml.includes('data-expand-diagram="2"'));
  assert.ok(cardHtml.includes('data-download-diagram="2"'));

  assert.equal(normalizeChatDiagram({ nodes: [{ label: 'Only one' }] }), null);

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes('OPTIONAL DIAGRAM/FLOWCHART:'));
  assert.ok(serverSource.includes('diagram,'));

  const pyAppSource = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(pyAppSource.includes('def _wants_diagram('));
  assert.ok(pyAppSource.includes('normalize_chat_diagram'));

  const chatViewSource = fs.readFileSync(path.resolve('src/components/chat-view.js'), 'utf8');
  assert.ok(chatViewSource.includes('renderChatDiagramHtml'));
});

test('Resource Getter SSRF guards, magic-byte PDF checks, and filename sanitization work strictly', async () => {
  const { validateSafeExternalUrl, isPrivateOrReservedIp, isPdfMagicBytes, sanitizeFilename } = await import(
    '../server/resource-getter.ts'
  );

  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);

  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const privateDns = async () => [{ address: '10.1.2.3', family: 4 }];

  await assert.rejects(() => validateSafeExternalUrl('file:///etc/passwd', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('javascript:alert(1)', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('http://127.0.0.1/secret.pdf', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('http://169.254.169.254/latest/meta-data/', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('http://user:pass@example.edu/a.pdf', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('https://example.edu:8443/a.pdf', publicDns));
  await assert.rejects(() => validateSafeExternalUrl('https://internal.example.com/file.pdf', privateDns));

  const valid = await validateSafeExternalUrl('https://ocw.mit.edu/notes.pdf', publicDns);
  assert.equal(valid.hostname, 'ocw.mit.edu');

  assert.equal(isPdfMagicBytes(new TextEncoder().encode('%PDF-1.7\n%fake')), true);
  assert.equal(isPdfMagicBytes(new TextEncoder().encode('<!doctype html><html>login</html>')), false);
  assert.equal(isPdfMagicBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])), true);

  assert.equal(sanitizeFilename('OS Notes\r\n/../../evil?.pdf'), 'OS Notes .. .. evil .pdf');
  assert.equal(sanitizeFilename('Machine Learning Notes'), 'Machine Learning Notes.pdf');
});

test('Resource Getter router supports live search, dedup, landing-page PDF discovery, blocked hosts, and safe PDF download proxy', async () => {
  const express = (await import('express')).default;
  const { createResourceGetterRouter } = await import('../server/resource-getter.ts');

  const samplePdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF');
  const fakeHtmlWithMeta = `<html><head><meta name="citation_pdf_url" content="https://repo.example.edu/papers/os-notes.pdf" /></head><body>Abstract</body></html>`;

  const mockDns = async (host) => {
    if (host === '127.0.0.1' || host === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };

  const mockFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes('api.openalex.org/works')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              display_name: 'Operating System Lecture Notes',
              publication_date: '2024-03-10',
              authorships: [{ author: { display_name: 'Prof. A. Rao' } }],
              primary_location: {
                landing_page_url: 'https://repo.example.edu/papers/os-notes',
                source: { display_name: 'Example University Press' },
              },
              abstract_inverted_index: { Operating: [0], system: [1], scheduling: [2], notes: [3] },
            },
            {
              display_name: 'Operating System Lecture Notes', // duplicate title
              publication_date: '2024-03-10',
              primary_location: { landing_page_url: 'https://mirror.example.org/os-notes' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (s.includes('export.arxiv.org/api/query')) {
      return new Response(
        `<?xml version="1.0"?><feed><entry><id>https://arxiv.org/abs/2401.00001</id><title>Operating System Memory Paper</title><summary>Operating system virtual memory study.</summary><published>2024-01-05T00:00:00Z</published><author><name>Jane Doe</name></author><link title="pdf" href="https://arxiv.org/pdf/2401.00001.pdf" /></entry></feed>`,
        { status: 200, headers: { 'content-type': 'application/atom+xml' } },
      );
    }
    if (s.includes('archive.org/advancedsearch.php')) {
      return new Response(JSON.stringify({ response: { docs: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s.includes('doaj.org/api/search')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s === 'https://repo.example.edu/papers/os-notes') {
      return new Response(fakeHtmlWithMeta, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (s === 'https://repo.example.edu/papers/os-notes.pdf' || s === 'https://arxiv.org/pdf/2401.00001.pdf') {
      return new Response(samplePdf, {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-length': String(samplePdf.length) },
      });
    }
    if (s === 'https://example.org/fake.pdf') {
      return new Response('<html>not a pdf</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (s === 'https://example.org/paywall.pdf') {
      return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
    }
    if (s === 'https://example.org/ssrf-redirect.pdf') {
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1:8010/health' } });
    }
    return new Response('Not Found', { status: 404 });
  };

  const app = express();
  app.use(express.json());
  app.use('/api/resources', createResourceGetterRouter({ fetchImpl: mockFetch, dnsLookup: mockDns, skipCache: true, maxPdfBytes: 1024 }));
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/resources`;

  try {
    // Config never exposes secrets
    const cfgRes = await fetch(`${base}/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.equal(Array.isArray(cfgJson.activeProviders), true);
    assert.equal(JSON.stringify(cfgJson).includes('AIza'), false);

    // Search deduplicates and verifies landing-page PDF discovery
    const searchRes = await fetch(`${base}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'Operating System Notes', page: 1, pdfOnly: true, scope: 'all' }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.results.length, 2, 'Duplicate title result must be deduplicated');
    const eduItem = searchJson.results.find((r) => r.domain === 'repo.example.edu');
    assert.ok(eduItem);
    assert.equal(eduItem.pdfStatus, 'landing_pdf_found');
    assert.equal(eduItem.pdfUrl, 'https://repo.example.edu/papers/os-notes.pdf');

    // Verify valid PDF download succeeds with nosniff and PDF content type
    const dlOk = await fetch(`${base}/download?url=${encodeURIComponent('https://repo.example.edu/papers/os-notes.pdf')}&title=${encodeURIComponent('OS Notes')}`);
    assert.equal(dlOk.status, 200);
    assert.equal(dlOk.headers.get('content-type'), 'application/pdf');
    assert.equal(dlOk.headers.get('x-content-type-options'), 'nosniff');
    const dlBytes = new Uint8Array(await dlOk.arrayBuffer());
    assert.equal(dlBytes.length, samplePdf.length);

    // Fake HTML disguised as .pdf rejected
    const dlFake = await fetch(`${base}/download?url=${encodeURIComponent('https://example.org/fake.pdf')}`);
    assert.equal(dlFake.status, 422);

    // Blocked 403 host handled gracefully
    const dlBlocked = await fetch(`${base}/download?url=${encodeURIComponent('https://example.org/paywall.pdf')}`);
    assert.equal(dlBlocked.status, 403);

    // Redirect to loopback blocked (SSRF protection)
    const dlSsrf = await fetch(`${base}/download?url=${encodeURIComponent('https://example.org/ssrf-redirect.pdf')}`);
    assert.equal(dlSsrf.status, 400);
  } finally {
    server.close();
  }
});

test('Resource Getter is wired into sidebar navigation, routing, Library uploader, and doc viewer without requiring AI', () => {
  const cfg = fs.readFileSync(path.resolve('src/config.js'), 'utf8');
  assert.ok(cfg.includes("id: 'resources'"), 'NAV_ITEMS must include Resource Getter');

  const mainJs = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
  assert.ok(mainJs.includes("import resources from './pages/resources.js'"), 'main.js must import resources page');

  const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSource.includes("app.use('/api/resources', createResourceGetterRouter())"));

  const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  assert.ok(envExample.includes('BRAVE_SEARCH_API_KEY='));
  assert.ok(envExample.includes('SERPER_API_KEY='));
  assert.ok(envExample.includes('TAVILY_API_KEY='));

  const resService = fs.readFileSync(path.resolve('src/services/resources.js'), 'utf8');
  assert.ok(resService.includes('ingestFile('), 'Resource Getter must reuse existing ingestFile pipeline');
  assert.ok(!resService.includes('GEMINI_API_KEY'), 'Frontend service must never reference backend API keys');
  assert.ok(!resService.includes('BRAVE_SEARCH_API_KEY'), 'Frontend service must never reference search API keys');

  const uploaderSrc = fs.readFileSync(path.resolve('src/services/uploader.js'), 'utf8');
  assert.ok(uploaderSrc.includes('generateQuiz = true'));
  assert.ok(uploaderSrc.includes('sourceMeta'));

  const docViewerSrc = fs.readFileSync(path.resolve('src/components/doc-viewer.js'), 'utf8');
  assert.ok(docViewerSrc.includes('doc.landingUrl || doc.sourceUrl'));
});

test('Resource Getter expands VTU subject codes and strictly separates official vs third-party domains', async () => {
  const { expandSearchQueries, classifyDomainAuthority, extractSubjectCodes } = await import('../server/resource-getter.ts');

  const codeInfo = extractSubjectCodes('BCS503');
  assert.deepEqual(codeInfo.codes, ['BCS503']);
  assert.equal(codeInfo.hasVtuCode, true);

  const plan = expandSearchQueries('BCS503', 'all', true, 1);
  assert.equal(plan.intent, 'subject_code');
  assert.equal(plan.hasVtuContext, true);
  assert.ok(plan.allExpanded.includes('VTU BCS503'));
  assert.ok(plan.allExpanded.includes('VTU BCS503 syllabus PDF'));
  assert.ok(plan.allExpanded.includes('VTU BCS503 notes PDF'));
  assert.ok(plan.allExpanded.includes('VTU BCS503 question papers'));
  assert.ok(plan.allExpanded.includes('BCS503 study material'));
  assert.ok(plan.allExpanded.includes('BCS503 module-wise notes'));

  const officialVtu = classifyDomainAuthority('vtu.ac.in');
  assert.equal(officialVtu.sourceClassification, 'official_vtu');
  assert.equal(officialVtu.isOfficial, true);

  const vtuSub = classifyDomainAuthority('syllabus.vtu.ac.in');
  assert.equal(vtuSub.sourceClassification, 'official_vtu');
  assert.equal(vtuSub.isOfficial, true);

  const affiliated = classifyDomainAuthority('bmsce.ac.in');
  assert.equal(affiliated.sourceClassification, 'college_edu');
  assert.equal(affiliated.isOfficial, false);
  assert.equal(affiliated.isVtuAffiliated, true);

  const vtuCircle = classifyDomainAuthority('vtucircle.com');
  assert.equal(vtuCircle.sourceClassification, 'third_party_edu');
  assert.equal(vtuCircle.isOfficial, false);
  assert.notEqual(vtuCircle.sourceClassification, 'official_vtu');

  const fakeVtu = classifyDomainAuthority('vtu-notes-portal.com');
  assert.equal(fakeVtu.isOfficial, false);
  assert.notEqual(fakeVtu.sourceClassification, 'official_vtu');

  const gov = classifyDomainAuthority('indiacode.nic.in');
  assert.equal(gov.sourceClassification, 'official_gov_edu');
  assert.equal(gov.isOfficial, true);
});

test('Resource Getter ranks general-web VTU results ahead of third-party sites, filters unrelated papers, and reports diagnostics', async () => {
  const express = (await import('express')).default;
  const { createResourceGetterRouter } = await import('../server/resource-getter.ts');

  const prevSerper = process.env.SERPER_API_KEY;
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevTavily = process.env.TAVILY_API_KEY;
  const prevProvider = process.env.RESOURCE_SEARCH_PROVIDER;

  process.env.SERPER_API_KEY = 'test-serper-key';
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  process.env.RESOURCE_SEARCH_PROVIDER = 'serper';

  const samplePdf = new TextEncoder().encode('%PDF-1.6\n1 0 obj <<>> endobj\n%%EOF');
  const mockDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const capturedQueries = [];

  const mockFetch = async (url, init = {}) => {
    const s = String(url);
    if (s === 'https://google.serper.dev/search') {
      const body = JSON.parse(String(init.body || '{}'));
      capturedQueries.push(body.q);
      return new Response(
        JSON.stringify({
          organic: [
            {
              title: 'BCS503 Theory of Computation Notes',
              link: 'https://vtucircle.com/bcs503-notes/',
              snippet: 'VTU BCS503 module-wise notes and study material for 5th sem CSE.',
            },
            {
              title: 'BCS503 Syllabus - VTU Scheme',
              link: 'https://vtu.ac.in/en/bcs503-syllabus/',
              snippet: 'Official Visvesvaraya Technological University BCS503 syllabus page.',
            },
            {
              title: 'BCS503 Module Notes PDF',
              link: 'https://bmsce.ac.in/docs/bcs503-module1.pdf',
              snippet: 'BMS College of Engineering VTU BCS503 lecture notes PDF.',
            },
            {
              title: 'BCS503 Question Paper Archive',
              link: 'https://azdocuments.in/bcs503-qp.pdf',
              snippet: 'Third-party VTU BCS503 previous year question papers.',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (s.includes('api.openalex.org/works')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              display_name: 'Large Deviations in Non-Equilibrium Diffusive Systems Notes',
              primary_location: { landing_page_url: 'https://example.org/unrelated' },
              abstract_inverted_index: { Physics: [0], notes: [1], only: [2] },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (s.includes('export.arxiv.org/api/query')) {
      return new Response(
        `<?xml version="1.0"?><feed><entry><id>https://arxiv.org/abs/2501.00001</id><title>Unrelated Neural Quantum Paper</title><summary>No subject code here.</summary><published>2025-01-01T00:00:00Z</published><author><name>Test Author</name></author><link title="pdf" href="https://arxiv.org/pdf/2501.00001.pdf" /></entry></feed>`,
        { status: 200, headers: { 'content-type': 'application/atom+xml' } },
      );
    }
    if (s.includes('archive.org/advancedsearch.php')) {
      return new Response(JSON.stringify({ response: { docs: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s.includes('doaj.org/api/search')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s === 'https://vtu.ac.in/en/bcs503-syllabus/') {
      return new Response(
        `<html><body><a href="/files/holiday-circular.pdf">Holiday Circular</a><a href="/files/BCS503-syllabus.pdf">Download BCS503 Syllabus PDF</a></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }
    if (s === 'https://vtucircle.com/bcs503-notes/') {
      return new Response('<html><body>Web article with no direct PDF link yet.</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (s.endsWith('.pdf')) {
      return new Response(samplePdf, { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(samplePdf.length) } });
    }
    return new Response('Not Found', { status: 404 });
  };

  const app = express();
  app.use(express.json());
  app.use('/api/resources', createResourceGetterRouter({ fetchImpl: mockFetch, dnsLookup: mockDns, skipCache: true }));
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/resources`;

  try {
    const res = await fetch(`${base}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'BCS503', page: 1, pdfOnly: true, scope: 'all' }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.searchMode, 'general_web');
    assert.equal(data.limitedModeNotice, null);
    assert.ok(capturedQueries.includes('VTU BCS503 syllabus PDF'));
    assert.ok(capturedQueries.includes('VTU BCS503 notes PDF'));

    // Unrelated OpenAlex/arXiv papers filtered out completely
    assert.equal(data.results.some((r) => r.title.includes('Non-Equilibrium')), false);
    assert.equal(data.results.some((r) => r.title.includes('Quantum')), false);

    // Official VTU ranks #1 and discovers the query-matched BCS503-syllabus.pdf (not holiday-circular.pdf)
    assert.equal(data.results[0].domain, 'vtu.ac.in');
    assert.equal(data.results[0].isOfficial, true);
    assert.equal(data.results[0].pdfStatus, 'landing_pdf_found');
    assert.equal(data.results[0].pdfUrl, 'https://vtu.ac.in/files/BCS503-syllabus.pdf');

    // Affiliated college & third-party educational sites are both included and correctly labeled non-official
    const college = data.results.find((r) => r.domain === 'bmsce.ac.in');
    assert.ok(college);
    assert.equal(college.isOfficial, false);
    assert.equal(college.sourceClassification, 'college_edu');
    assert.equal(college.pdfStatus, 'verified');

    const circle = data.results.find((r) => r.domain === 'vtucircle.com');
    assert.ok(circle);
    assert.equal(circle.isOfficial, false);
    assert.equal(circle.sourceClassification, 'third_party_edu');
    assert.equal(circle.format, 'Web Page');
    assert.equal(circle.pdfUrl, null);

    // Diagnostics populated
    assert.ok(data.diagnostics);
    assert.equal(data.diagnostics.queryIntent, 'subject_code');
    assert.deepEqual(data.diagnostics.subjectCodes, ['BCS503']);
    assert.ok(data.diagnostics.executedQueries.length >= 4);
    assert.ok(data.diagnostics.filteredOut.length >= 1);
    assert.ok(data.diagnostics.duplicatesRemoved >= 1);

    // Verify limited-source mode explicitly discloses lack of general-web key
    delete process.env.SERPER_API_KEY;
    delete process.env.RESOURCE_SEARCH_PROVIDER;
    const cfgRes = await fetch(`${base}/config`);
    const cfg = await cfgRes.json();
    assert.equal(cfg.searchMode, 'limited_open_access');
    assert.ok(String(cfg.limitedModeNotice || '').toLowerCase().includes('limited-source mode'));
  } finally {
    server.close();
    if (prevSerper === undefined) delete process.env.SERPER_API_KEY;
    else process.env.SERPER_API_KEY = prevSerper;
    if (prevBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevTavily;
    if (prevProvider === undefined) delete process.env.RESOURCE_SEARCH_PROVIDER;
    else process.env.RESOURCE_SEARCH_PROVIDER = prevProvider;
  }
});

test('Study Workspace chat and MINDORA AI backend answer questions without requiring PDFs', () => {
  const chatService = fs.readFileSync(path.resolve('src/services/chat.js'), 'utf8');
  assert.ok(!chatService.includes("heading: 'No sources selected'"), 'chat.js must not block answers when no sources are selected');
  assert.ok(chatService.includes("mode: 'general'"), 'chat.js must route empty-source questions to general mode');
  assert.ok(chatService.includes('if (!docs.length) return GENERAL_SUGGESTIONS;'));

  const chatView = fs.readFileSync(path.resolve('src/components/chat-view.js'), 'utf8');
  assert.ok(chatView.includes('No PDF · General'));
  assert.ok(chatView.includes('Ask any question (no PDF required)...'));

  const weissApp = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(weissApp.includes('if req.mode == "general" or not req.sources:'));
});

test('AI Exam Studio is wired as a separate sidebar feature without removing Quiz Center', () => {
  const cfg = fs.readFileSync(path.resolve('src/config.js'), 'utf8');
  assert.ok(cfg.includes("id: 'quizzes'"), 'Existing Quiz Center nav item must remain');
  assert.ok(cfg.includes("id: 'exam-studio'"), 'AI Exam Studio nav item must be added');
  assert.ok(cfg.includes("label: 'AI Exam Studio'"));

  const mainJs = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
  assert.ok(mainJs.includes("import quizzes from './pages/quizzes.js'"), 'Existing quizzes route must remain');
  assert.ok(mainJs.includes("import examStudio from './pages/exam-studio.js'"), 'main.js must import exam-studio page');

  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes("'/api/exam'"), 'server.ts must mount /api/exam');

  const examPage = fs.readFileSync(path.resolve('src/pages/exam-studio.js'), 'utf8');
  assert.ok(examPage.includes('renderMathHtml'), 'Exam Studio must render formulas with KaTeX helper');
  assert.ok(examPage.includes('ingestFile('), 'Exam Studio must reuse existing PDF ingestion pipeline');
  assert.ok(examPage.includes('openDocument('), 'Exam Studio must reuse existing PDF preview viewer');
  assert.ok(!examPage.includes('GEMINI_API_KEY'), 'Frontend must never reference Gemini API key');

  const weissApp = fs.readFileSync(path.resolve('weiss_ai/app.py'), 'utf8');
  assert.ok(weissApp.includes('@app.post("/exam/analyze"'));
  assert.ok(weissApp.includes('@app.post("/exam/generate"'));
  assert.ok(weissApp.includes('@app.post("/exam/evaluate"'));
});

test('AI Exam Studio protects answer keys pre-submission, grades MCQ accurately, enforces idempotency, and never silently falls back', async () => {
  const { createExamStudioRouter } = await import('../server/exam-studio.ts');

  let geminiCalls = 0;
  let mockWeissFailEval = false;
  const mockWeissServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/exam/evaluate') {
        if (mockWeissFailEval) {
          res.statusCode = 503;
          res.end(JSON.stringify({ detail: 'Local Ollama offline.' }));
          return;
        }
        const body = JSON.parse(raw || '{}');
        res.statusCode = 200;
        res.end(JSON.stringify({
          model: 'qwen2.5:3b',
          summary: 'Solid conceptual explanation.',
          results: (body.items || []).map((it) => ({
            id: it.id,
            marksAwarded: 99, // intentionally exceeds maxMarks to verify clamping
            feedback: 'Accurate understanding of ACID properties.',
            missingConcepts: ['Isolation anomaly example'],
            mistakes: [],
          })),
        }));
        return;
      }
      if (req.url === '/exam/generate') {
        res.statusCode = 200;
        res.end(JSON.stringify({
          model: 'qwen2.5:3b',
          questions: [
            {
              question: 'Explain ACID properties in DBMS.',
              expectedLength: 'medium',
              topic: 'Transactions',
              chapter: 'Chapter 4',
              page: 12,
              markingCriteria: ['Atomicity', 'Consistency', 'Isolation', 'Durability'],
              modelAnswer: 'ACID stands for Atomicity, Consistency, Isolation, and Durability.',
            },
          ],
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: 'Not found' }));
    });
  });

  await new Promise((resolve) => mockWeissServer.listen(0, '127.0.0.1', resolve));
  const weissPort = mockWeissServer.address().port;

  const mockAi = {
    models: {
      generateContent: async () => {
        geminiCalls += 1;
        return {
          text: JSON.stringify({
            questions: [
              {
                question: 'Which normal form eliminates partial dependencies?',
                options: ['1NF', '2NF', '3NF', 'BCNF'],
                answer: 1,
                explanation: '2NF removes partial functional dependencies on composite keys.',
                topic: 'Normalization',
                chapter: 'Unit 2',
                page: 5,
              },
              {
                question: 'Which normal form eliminates partial dependencies?', // duplicate stem
                options: ['1NF', '2NF', '3NF', 'BCNF'],
                answer: 1,
                explanation: 'Duplicate must be removed.',
                topic: 'Normalization',
              },
              {
                question: 'What does ACID "A" stand for?',
                options: ['Availability', 'Atomicity', 'Association', 'Accuracy'],
                answer: 1,
                explanation: 'Atomicity ensures all-or-nothing execution.',
                topic: 'Transactions',
                chapter: 'Unit 4',
                page: 12,
              },
            ],
          }),
        };
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/exam',
    createExamStudioRouter({
      getAiClient: () => mockAi,
      generateWithRetry: (ai, params) => ai.models.generateContent(params),
      buildSourceContext: (sources) => ({ context: JSON.stringify(sources), hasPdfText: true }),
      formatError: (err) => ({ status: 500, detail: err instanceof Error ? err.message : 'err' }),
      modelName: 'gemini-4-hydrogen',
      weissBaseUrl: `http://127.0.0.1:${weissPort}`,
    }),
  );
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/exam`;
  const samplePages = [{ page: 1, text: 'Database normalization covers 1NF, 2NF, 3NF, BCNF and ACID transactions ensure reliable execution.' }];

  try {
    // Validation rejects missing PDF text
    const badRes = await fetch(`${base}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'gemini', format: 'mcq', pages: [] }),
    });
    assert.equal(badRes.status, 400);

    // 1. MCQ generation strips answer keys & explanations and deduplicates questions
    const mcqGenRes = await fetch(`${base}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'gemini',
        title: 'DBMS MCQ Exam',
        docTitle: 'DBMS.pdf',
        format: 'mcq',
        numQuestions: 2,
        difficulty: 'Medium',
        durationMinutes: 15,
        marksPerQuestion: 4,
        negativeMarking: true,
        negativeMarksPerWrong: 1,
        pages: samplePages,
      }),
    });
    assert.equal(mcqGenRes.status, 200);
    const mcqExam = await mcqGenRes.json();
    assert.equal(mcqExam.questions.length, 2, 'Duplicate MCQ stem must be deduplicated');
    assert.equal(mcqExam.totalMarks, 8);
    for (const q of mcqExam.questions) {
      assert.equal('answer' in q, false, 'Pre-submission MCQ must NOT expose correct answer index');
      assert.equal('explanation' in q, false, 'Pre-submission MCQ must NOT expose explanation');
    }

    // 2. MCQ grading applies negative marking accurately and prevents duplicate submission re-grading
    const evalRes = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: mcqExam.examId,
        answers: { 'q-1': 1, 'q-2': 0 }, // 1 correct (+4), 1 wrong (-1) = 3 / 8
        timeTakenSeconds: 120,
      }),
    });
    assert.equal(evalRes.status, 200);
    const report = await evalRes.json();
    assert.equal(report.totalMarks, 3);
    assert.equal(report.maxMarks, 8);
    assert.equal(report.correctCount, 1);
    assert.equal(report.incorrectCount, 1);
    assert.equal(report.negativeDeduction, 1);
    assert.equal(report.questionResults[0].correctAnswer, 1, 'Answer key revealed only AFTER submission');

    const dupRes = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: mcqExam.examId,
        answers: { 'q-1': 1, 'q-2': 1 },
      }),
    });
    const dupReport = await dupRes.json();
    assert.equal(dupReport.duplicate, true);
    assert.equal(dupReport.totalMarks, 3, 'Duplicate submission must return original graded result');

    // 3. Written generation via MINDORA AI strips modelAnswer & markingCriteria pre-submission
    const geminiCallsBeforeWeiss = geminiCalls;
    const wGenRes = await fetch(`${base}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'weiss',
        title: 'DBMS Written',
        docTitle: 'DBMS.pdf',
        format: 'written',
        numQuestions: 1,
        marksPerQuestion: 10,
        pages: samplePages,
      }),
    });
    assert.equal(wGenRes.status, 200);
    const wExam = await wGenRes.json();
    assert.equal('modelAnswer' in wExam.questions[0], false, 'Model answer must NOT be sent pre-submission');
    assert.equal('markingCriteria' in wExam.questions[0], false, 'Marking criteria must NOT be sent pre-submission');

    // 4. Failed written eval does NOT silently switch to Gemini and preserves session for retry
    mockWeissFailEval = true;
    const failEvalRes = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: wExam.examId,
        provider: 'weiss',
        answers: { 'q-1': 'ACID ensures reliable transactions.' },
      }),
    });
    assert.equal(failEvalRes.status, 503);
    assert.equal(geminiCalls, geminiCallsBeforeWeiss, 'Gemini must NEVER be called as a fallback for WEISS');

    // 5. Retry succeeds once WEISS recovers and clamps marks to maxMarks (10)
    mockWeissFailEval = false;
    const retryRes = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: wExam.examId,
        provider: 'weiss',
        answers: { 'q-1': 'ACID ensures atomicity, consistency, isolation, and durability.' },
      }),
    });
    assert.equal(retryRes.status, 200);
    const wReport = await retryRes.json();
    assert.equal(wReport.totalMarks, 10, 'Awarded marks must be clamped to maxMarks');
    assert.equal(wReport.percentage, 100);
    assert.ok(wReport.questionResults[0].modelAnswer, 'Model answer revealed AFTER submission');
  } finally {
    server.close();
    mockWeissServer.close();
  }
});

test('AI Exam Studio returns explicit 503 without Gemini fallback when MINDORA AI backend is unreachable', async () => {
  const { createExamStudioRouter } = await import('../server/exam-studio.ts');

  // Grab and immediately close a port so connections fail deterministically
  const dead = http.createServer();
  await new Promise((resolve) => dead.listen(0, '127.0.0.1', resolve));
  const deadPort = dead.address().port;
  await new Promise((resolve) => dead.close(resolve));

  let geminiCalled = false;
  const app = express();
  app.use(express.json());
  app.use(
    '/api/exam',
    createExamStudioRouter({
      getAiClient: () => {
        geminiCalled = true;
        throw new Error('Gemini must not be called');
      },
      generateWithRetry: async () => ({ text: '{}' }),
      buildSourceContext: () => ({ context: '', hasPdfText: true }),
      formatError: () => ({ status: 500, detail: 'unexpected' }),
      modelName: 'gemini-4-hydrogen',
      weissBaseUrl: `http://127.0.0.1:${deadPort}`,
    }),
  );
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/exam`;

  try {
    const res = await fetch(`${base}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'weiss',
        docTitle: 'Notes.pdf',
        pages: [{ page: 1, text: 'Some long enough educational text to trigger analysis in Exam Studio.' }],
      }),
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'WEISS_AI_UNAVAILABLE');
    assert.equal(body.provider, 'weiss');
    assert.ok(String(body.detail).includes('Gemini AI was NOT used as a fallback'));
    assert.equal(geminiCalled, false);
  } finally {
    server.close();
  }
});

test('Firebase Auth middleware rejects missing/invalid Bearer tokens with 401 and passes verified uid', async () => {
  const { createRequireFirebaseAuth, extractBearerToken } = await import('../server/firebase-auth.ts');

  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer token123'), 'token123');
  assert.equal(extractBearerToken('Basic secret'), '');
  assert.equal(extractBearerToken(''), '');

  const app = express();
  app.use(express.json());
  app.get(
    '/protected',
    createRequireFirebaseAuth({
      verifyToken: async (token) => {
        if (token === 'valid-alice-token') return { uid: 'alice_123', email: 'alice@example.edu' };
        throw new Error('Token expired');
      },
    }),
    (req, res) => {
      res.json({ ok: true, uid: req.authUid, email: req.authEmail });
    },
  );
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const missingRes = await fetch(`${base}/protected`);
    assert.equal(missingRes.status, 401);
    assert.equal((await missingRes.json()).code, 'UNAUTHENTICATED');

    const badRes = await fetch(`${base}/protected`, { headers: { Authorization: 'Bearer expired-token' } });
    assert.equal(badRes.status, 401);
    assert.equal((await badRes.json()).code, 'INVALID_TOKEN');

    const okRes = await fetch(`${base}/protected`, { headers: { Authorization: 'Bearer valid-alice-token' } });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { ok: true, uid: 'alice_123', email: 'alice@example.edu' });
  } finally {
    server.close();
  }
});

test('AI Exam Studio isolates exam sessions per authenticated Firebase UID (403 on cross-user access)', async () => {
  const { createExamStudioRouter } = await import('../server/exam-studio.ts');
  const { createRequireFirebaseAuth } = await import('../server/firebase-auth.ts');

  const mockAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          questions: [
            {
              question: 'What is ACID in databases?',
              options: ['Atomicity group', 'Access control', 'Array index', 'Async cache'],
              answer: 0,
              explanation: 'Atomicity, Consistency, Isolation, Durability.',
              topic: 'Transactions',
              page: 1,
            },
          ],
        }),
      }),
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/exam',
    createRequireFirebaseAuth({
      verifyToken: async (token) => {
        if (token === 'alice') return { uid: 'uid-alice' };
        if (token === 'bob') return { uid: 'uid-bob' };
        throw new Error('invalid');
      },
    }),
    createExamStudioRouter({
      getAiClient: () => mockAi,
      generateWithRetry: (ai, params) => ai.models.generateContent(params),
      buildSourceContext: (sources) => ({ context: JSON.stringify(sources), hasPdfText: true }),
      formatError: (err) => ({ status: 500, detail: err instanceof Error ? err.message : 'err' }),
      modelName: 'gemini-4-hydrogen',
    }),
  );
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/exam`;

  try {
    const genRes = await fetch(`${base}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer alice' },
      body: JSON.stringify({
        provider: 'gemini',
        format: 'mcq',
        numQuestions: 1,
        pages: [{ page: 1, text: 'ACID properties guarantee reliable database transactions across failures.' }],
      }),
    });
    assert.equal(genRes.status, 200);
    const { examId } = await genRes.json();

    // Bob cannot inspect, discard, or evaluate Alice's exam session
    const bobCheck = await fetch(`${base}/session/${examId}`, { headers: { Authorization: 'Bearer bob' } });
    assert.equal(bobCheck.status, 403);

    const bobDiscard = await fetch(`${base}/discard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer bob' },
      body: JSON.stringify({ examId }),
    });
    assert.equal(bobDiscard.status, 403);

    const bobEval = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer bob' },
      body: JSON.stringify({ examId, answers: { 'q-1': 0 } }),
    });
    assert.equal(bobEval.status, 403);

    // Alice can inspect and evaluate her own session
    const aliceEval = await fetch(`${base}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer alice' },
      body: JSON.stringify({ examId, answers: { 'q-1': 0 } }),
    });
    assert.equal(aliceEval.status, 200);
  } finally {
    server.close();
  }
});

test('Firebase Auth, Firestore explicit DB ID, Storage rules, and route protection are wired cleanly with zero demo bypass', () => {
  const firebaseJs = fs.readFileSync(path.resolve('src/services/firebase.js'), 'utf8');
  assert.ok(firebaseJs.includes('getFirestore(app, firebaseConfig.firestoreDatabaseId)'), 'Must pass explicit firestoreDatabaseId');
  assert.ok(firebaseJs.includes('handleFirestoreError'), 'Must export handleFirestoreError');
  assert.ok(firebaseJs.includes('testConnection'), 'Must run startup Firestore connection test');
  assert.ok(firebaseJs.includes('uploadPdfToStorage'), 'Must export Storage PDF upload helper');

  const authJs = fs.readFileSync(path.resolve('src/services/auth.js'), 'utf8');
  assert.ok(authJs.includes('createUserWithEmailAndPassword'));
  assert.ok(authJs.includes('signInWithEmailAndPassword'));
  assert.ok(authJs.includes('signInWithPopup'));
  assert.ok(authJs.includes('sendPasswordResetEmail'));
  assert.ok(authJs.includes('sendEmailVerification'));

  const demoShim = fs.readFileSync(path.resolve('src/services/auth-demo.js'), 'utf8');
  assert.ok(!demoShim.includes('enterDemoSession'), 'Demo auth bypass must be removed');

  const authPage = fs.readFileSync(path.resolve('src/pages/auth.js'), 'utf8');
  assert.ok(!authPage.includes('Open Demo Workspace'), 'Demo workspace bypass button must be removed');
  assert.ok(authPage.includes('data-google-auth'), 'Google Sign-In button must be wired');

  const mainJs = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
  assert.ok(mainJs.includes('initAuthListener'), 'main.js must initialize real Firebase auth listener');
  assert.ok(mainJs.includes('hydrateUserWorkspace'), 'main.js must hydrate user workspace from Firestore');

  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rules.includes('allow read, write: if false;'), 'firestore.rules must start with default deny');
  assert.ok(rules.includes("existing().status != 'completed'"), 'Completed exam records must be locked');

  const storageRules = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
  assert.ok(storageRules.includes('users/{userId}/documents/{fileName}'));
  assert.ok(storageRules.includes("contentType == 'application/pdf'"));

  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes('createRequireFirebaseAuth'));
  assert.ok(serverSrc.includes("app.use('/api/weiss', requireAuth"));
  assert.ok(serverSrc.includes("'/api/exam',\n    requireAuth"));
  assert.ok(serverSrc.includes("app.post('/api/chat', requireAuth"));

  const storeSrc = fs.readFileSync(path.resolve('src/data/store.js'), 'utf8');
  for (const col of ['notebooks', 'documents', 'threads', 'flashcards', 'quizzes', 'exams', 'tasks', 'activity']) {
    assert.ok(
      storeSrc.includes(`query(userCol('${col}'), where('ownerId', '==', uid), limit(`),
      `List query for ${col} must filter by ownerId == uid to satisfy Firestore allow list rule`,
    );
  }
});

test('Welcome email template includes MINDORA AI branding, exact copy, 5 numbered features, START LEARNING CTA, HTML escaping, and Learner fallback', async () => {
  const { buildWelcomeEmailContent, escapeHtml, isValidEmailAddress } = await import('../server/welcome-email.ts');

  assert.equal(isValidEmailAddress('student@example.edu'), true);
  assert.equal(isValidEmailAddress('bad-email'), false);
  assert.equal(isValidEmailAddress('a@b<script>.com'), false);
  assert.equal(escapeHtml('<script>"test\'&'), '&lt;script&gt;&quot;test&#39;&amp;');

  const safe = buildWelcomeEmailContent({
    displayName: 'Priya <script>alert(1)</script>',
    appUrl: 'https://mindora.example.edu',
  });
  assert.equal(safe.subject, 'Welcome to MINDORA AI – Your Learning Journey Starts Here!');
  assert.ok(safe.html.includes('MINDORA AI'));
  assert.ok(safe.html.includes('Hi Priya &lt;script&gt;alert(1)&lt;/script&gt;,'));
  assert.ok(!safe.html.includes('<script>alert(1)</script>'));
  assert.ok(safe.html.includes('Welcome to MINDORA AI!'));
  assert.ok(safe.html.includes("Your personal AI-powered learning workspace is ready."));
  assert.ok(safe.html.includes('Explore what you can do:'));
  assert.ok(safe.html.includes('START LEARNING'));
  assert.ok(safe.html.includes('href="https://mindora.example.edu"'));
  assert.ok(safe.html.includes('Happy Learning!'));
  assert.ok(safe.html.includes('The MINDORA AI Team'));
  assert.ok(safe.text.includes('START LEARNING: https://mindora.example.edu'));
  assert.ok(safe.text.includes('Happy Learning!'));
  assert.ok(safe.text.includes('The MINDORA AI Team'));

  for (const [num, title, desc] of [
    ['1', 'AI Assistant', 'Get explanations and solve doubts.'],
    ['2', 'PDF Intelligence', 'Upload study materials and ask questions.'],
    ['3', 'AI Flashcards', 'Learn and revise effectively.'],
    ['4', 'AI Exam Studio', 'Generate exams from your study materials.'],
    ['5', 'Study Planner', 'Organize your learning schedule.'],
  ]) {
    assert.ok(safe.html.includes(title), `HTML email must include feature: ${title}`);
    assert.ok(safe.html.includes(desc), `HTML email must include description: ${desc}`);
    assert.ok(safe.text.includes(`${num}. ${title} – ${desc}`), `Text email must include feature ${num}`);
  }

  // Ensure no invented contact info or social links are included
  assert.ok(!/twitter|linkedin|instagram|facebook|support@/i.test(safe.html));
  assert.ok(!/twitter|linkedin|instagram|facebook|support@/i.test(safe.text));

  // Fallback to "Learner" and reject invalid URL schemes in both HTML and plain text
  const badUrl = buildWelcomeEmailContent({
    displayName: '',
    appUrl: 'javascript:alert(1)',
  });
  assert.ok(!badUrl.html.includes('javascript:'));
  assert.ok(!badUrl.text.includes('javascript:'));
  assert.ok(badUrl.html.includes('Hi Learner,'));
  assert.ok(badUrl.text.includes('Hi Learner,'));
});

test('Welcome email router uses Gmail SMTP (smtp.gmail.com:465 secure), enforces auth, prevents duplicates, and handles errors safely', async () => {
  const { createWelcomeEmailRouter, resolveEmailConfigFromEnv } = await import('../server/welcome-email.ts');
  const { createRequireFirebaseAuth } = await import('../server/firebase-auth.ts');

  // Verify env config parsing (including stripping spaces from Google App Password)
  assert.equal(resolveEmailConfigFromEnv({}), null);
  assert.equal(resolveEmailConfigFromEnv({ GMAIL_USER: 'not-an-email', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' }), null);
  assert.equal(resolveEmailConfigFromEnv({ GMAIL_USER: 'mindora@gmail.com', GMAIL_APP_PASSWORD: '' }), null);
  assert.deepEqual(
    resolveEmailConfigFromEnv({
      GMAIL_USER: 'Mindora@gmail.com',
      GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop',
      EMAIL_FROM_NAME: 'MINDORA AI',
    }),
    {
      provider: 'gmail-smtp',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      gmailUser: 'mindora@gmail.com',
      gmailAppPassword: 'abcdefghijklmnop',
      fromName: 'MINDORA AI',
    },
  );

  const createdConfigs = [];
  const sentMails = [];
  let activeConfig = null;
  let shouldFailSmtp = false;

  const mockTransporterFactory = (config) => {
    createdConfigs.push(config);
    return {
      async sendMail(mail) {
        if (shouldFailSmtp) {
          throw new Error('SMTP auth failed for secret-app-pass-123');
        }
        sentMails.push(mail);
        return { messageId: `<gmail-msg-${sentMails.length}@smtp.gmail.com>` };
      },
      close() {},
    };
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/email',
    createRequireFirebaseAuth({
      verifyToken: async (token) => {
        if (token === 'new-alice') return { uid: 'uid-alice-1', email: 'alice@example.edu', name: 'Alice' };
        if (token === 'alice-other-uid') return { uid: 'uid-alice-2', email: 'ALICE@example.edu', name: 'Alice' };
        if (token === 'new-bob-google') return { uid: 'uid-bob-google', email: 'bob@gmail.com', name: 'Bob Kumar' };
        if (token === 'new-carol') return { uid: 'uid-carol-1', email: 'carol@example.edu', name: 'Carol' };
        throw new Error('Invalid token');
      },
    }),
    createWelcomeEmailRouter({
      transporterFactory: mockTransporterFactory,
      resolveConfig: () => activeConfig,
      disableFileLedger: true,
    }),
  );

  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/email`;

  try {
    // 1. Unauthenticated requests rejected
    assert.equal((await fetch(`${base}/status`)).status, 401);
    assert.equal((await fetch(`${base}/welcome`, { method: 'POST' })).status, 401);

    // 2. Unconfigured server skips gracefully without failing signup
    const uncfgStatus = await (await fetch(`${base}/status`, { headers: { Authorization: 'Bearer new-alice' } })).json();
    assert.deepEqual(uncfgStatus, { configured: false, provider: null });
    const uncfgSend = await fetch(`${base}/welcome`, {
      method: 'POST',
      headers: { Authorization: 'Bearer new-alice', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Alice' }),
    });
    assert.equal(uncfgSend.status, 200);
    const uncfgJson = await uncfgSend.json();
    assert.equal(uncfgJson.sent, false);
    assert.equal(uncfgJson.skipped, true);
    assert.equal(uncfgJson.code, 'EMAIL_NOT_CONFIGURED');

    // 3. Email/password signup delivery uses Gmail SMTP host/port/secure and verified token email
    activeConfig = {
      provider: 'gmail-smtp',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      gmailUser: 'mindora.official@gmail.com',
      gmailAppPassword: 'secret-app-pass-123',
      fromName: 'MINDORA AI',
    };
    const cfgStatus = await (await fetch(`${base}/status`, { headers: { Authorization: 'Bearer new-alice' } })).json();
    assert.deepEqual(cfgStatus, { configured: true, provider: 'gmail-smtp' });

    const aliceRes = await fetch(`${base}/welcome`, {
      method: 'POST',
      headers: { Authorization: 'Bearer new-alice', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Alice Rao', email: 'attacker@evil.example' }),
    });
    assert.equal(aliceRes.status, 200);
    const aliceJson = await aliceRes.json();
    assert.equal(aliceJson.sent, true);
    assert.equal(aliceJson.provider, 'gmail-smtp');
    assert.equal(createdConfigs[0].host, 'smtp.gmail.com');
    assert.equal(createdConfigs[0].port, 465);
    assert.equal(createdConfigs[0].secure, true);
    assert.equal(createdConfigs[0].gmailUser, 'mindora.official@gmail.com');
    assert.equal(sentMails.length, 1);
    assert.deepEqual(sentMails[0].from, { name: 'MINDORA AI', address: 'mindora.official@gmail.com' });
    assert.deepEqual(sentMails[0].to, { name: 'Alice Rao', address: 'alice@example.edu' });
    assert.ok(String(sentMails[0].html).includes('Alice Rao'));
    assert.ok(String(sentMails[0].text).includes('Alice Rao'));

    // 4. Duplicate blocked by both UID and case-insensitive email hash
    const dupUid = await (
      await fetch(`${base}/welcome`, {
        method: 'POST',
        headers: { Authorization: 'Bearer new-alice', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Alice Rao' }),
      })
    ).json();
    assert.equal(dupUid.sent, false);
    assert.equal(dupUid.alreadySent, true);

    const dupEmail = await (
      await fetch(`${base}/welcome`, {
        method: 'POST',
        headers: { Authorization: 'Bearer alice-other-uid', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Alice Rao' }),
      })
    ).json();
    assert.equal(dupEmail.sent, false);
    assert.equal(dupEmail.alreadySent, true);
    assert.equal(sentMails.length, 1, 'No duplicate welcome email should be sent');

    // 5. First-time Google Sign-In user receives exactly one welcome email
    const bobRes = await fetch(`${base}/welcome`, {
      method: 'POST',
      headers: { Authorization: 'Bearer new-bob-google', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Bob Kumar' }),
    });
    assert.equal(bobRes.status, 200);
    const bobJson = await bobRes.json();
    assert.equal(bobJson.sent, true);
    assert.equal(bobJson.provider, 'gmail-smtp');
    assert.deepEqual(sentMails[1].to, { name: 'Bob Kumar', address: 'bob@gmail.com' });

    const bobRepeat = await (
      await fetch(`${base}/welcome`, {
        method: 'POST',
        headers: { Authorization: 'Bearer new-bob-google', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Bob Kumar' }),
      })
    ).json();
    assert.equal(bobRepeat.alreadySent, true);
    assert.equal(sentMails.length, 2);

    // 6. SMTP failure returns 502 without leaking app password or poisoning ledger
    shouldFailSmtp = true;
    const carolFail = await fetch(`${base}/welcome`, {
      method: 'POST',
      headers: { Authorization: 'Bearer new-carol', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Carol' }),
    });
    assert.equal(carolFail.status, 502);
    const carolFailBody = await carolFail.json();
    assert.equal(carolFailBody.sent, false);
    assert.equal(carolFailBody.code, 'EMAIL_DELIVERY_FAILED');
    assert.ok(!JSON.stringify(carolFailBody).includes('secret-app-pass-123'));

    // Retry succeeds once SMTP recovers
    shouldFailSmtp = false;
    const carolRetry = await fetch(`${base}/welcome`, {
      method: 'POST',
      headers: { Authorization: 'Bearer new-carol', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Carol' }),
    });
    assert.equal(carolRetry.status, 200);
    assert.equal((await carolRetry.json()).sent, true);
  } finally {
    server.close();
  }
});

test('Welcome email system wiring removes Brevo, keeps Gmail credentials server-side, and triggers only on new signups', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes("app.use('/api/email', requireAuth, createWelcomeEmailRouter())"));

  const welcomeSrc = fs.readFileSync(path.resolve('server/welcome-email.ts'), 'utf8');
  assert.ok(welcomeSrc.includes("from 'nodemailer'"));
  assert.ok(welcomeSrc.includes("smtp.gmail.com"));
  assert.ok(welcomeSrc.includes('port: 465'));
  assert.ok(welcomeSrc.includes('secure: true'));
  assert.ok(!/brevo/i.test(welcomeSrc), 'Brevo must be removed from server/welcome-email.ts');

  const authJs = fs.readFileSync(path.resolve('src/services/auth.js'), 'utf8');
  const regFnMatch = authJs.match(/export async function registerWithEmail[\s\S]*?\n\}/);
  assert.ok(regFnMatch && regFnMatch[0].includes('triggerWelcomeEmailOnce'), 'Email/password registration must trigger welcome email');
  const googleFnMatch = authJs.match(/export async function signInWithGoogle[\s\S]*?\n\}/);
  assert.ok(
    googleFnMatch &&
      googleFnMatch[0].includes('additional?.isNewUser === true || created === true') &&
      googleFnMatch[0].includes('triggerWelcomeEmailOnce'),
    'Google Sign-In must trigger welcome email only on first-time registration',
  );
  const loginFnMatch = authJs.match(/export async function signInWithEmail[\s\S]*?\n\}/);
  assert.ok(loginFnMatch && !loginFnMatch[0].includes('triggerWelcomeEmailOnce'), 'Normal email login must never trigger welcome email');

  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rules.includes('welcomeEmailSent'));
  assert.ok(rules.includes('existing().welcomeEmailSent != true || incoming().welcomeEmailSent == true'));

  const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  for (const key of ['GMAIL_USER=', 'GMAIL_APP_PASSWORD=', 'EMAIL_FROM_NAME=', 'APP_URL=']) {
    assert.ok(envExample.includes(key), `.env.example must document ${key}`);
  }
  assert.ok(!/BREVO/i.test(envExample), '.env.example must not keep obsolete Brevo variables');

  // Ensure no Gmail/SMTP secrets or Brevo references appear anywhere in frontend src/
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(js|mjs|ts|tsx|html)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.resolve('src'))) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!content.includes('GMAIL_APP_PASSWORD'), `Frontend file ${file} must not reference GMAIL_APP_PASSWORD`);
    assert.ok(!content.includes('GMAIL_USER'), `Frontend file ${file} must not reference GMAIL_USER`);
    assert.ok(!content.includes('nodemailer'), `Frontend file ${file} must not import nodemailer`);
    assert.ok(!content.includes('BREVO_API_KEY'), `Frontend file ${file} must not reference BREVO_API_KEY`);
    assert.ok(!content.includes('api.brevo.com'), `Frontend file ${file} must not call Brevo directly`);
  }
});


