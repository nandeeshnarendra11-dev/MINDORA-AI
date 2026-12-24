# Resource Getter — Configuration & Integration Guide

**Resource Getter** searches the live internet for educational PDFs, lecture notes, textbooks, government materials, and open-access research papers. It operates completely independently of Gemini AI and local MINDORA LLM/Ollama models.

---

## 1. Search Providers (No Key Required + Optional Full-Web APIs)

Out of the box (without setting any extra API keys), Resource Getter queries four live open-access internet APIs in parallel:
- **OpenAlex** (`api.openalex.org`) — scholarly works, university repositories, theses, and open-access publications across thousands of domains
- **arXiv** (`export.arxiv.org`) — CS, AI, ML, Engineering, Physics, and Math preprints with direct PDFs
- **Internet Archive** (`archive.org`) — public/educational textbooks, government documents, exam prep, and lecture notes
- **DOAJ** (`doaj.org`) — Directory of Open Access Journals across global academic publishers

### Optional Full Open-Web `filetype:pdf` Search Providers
To also search general websites across the entire web (for example `.edu`, `.ac.in`, `.gov`, `.nic.in`, blogs, and institutional sites), register an API key with **one** of the following providers and add it to your **server-side** `.env` file (never prefix with `VITE_`):

```env
# Optional override: "brave" | "serper" | "tavily" (auto-detected if omitted)
RESOURCE_SEARCH_PROVIDER=""

# Brave Search API (independent web index; check current pricing/free-tier limits at brave.com/search/api)
BRAVE_SEARCH_API_KEY=""

# Serper.dev (Google SERP JSON API; check starter credits/pricing at serper.dev)
SERPER_API_KEY=""

# Tavily Search API (web search JSON API; check monthly limits/pricing at tavily.com)
TAVILY_API_KEY=""
```

Restart the Node.js server (`npm run dev` or `npm start`) after updating `.env`. Open **Resource Getter** in the left sidebar — the header chip confirms which provider is active without exposing your key.

---

## 2. Backend Endpoints

| Route | Method | Purpose |
| :--- | :--- | :--- |
| `/api/resources/config` | `GET` | Reports active search providers and whether optional env keys are configured (never returns secret values). |
| `/api/resources/search` | `POST` | Runs live search (`{ query, page, pdfOnly, scope }`), deduplicates, ranks by relevance & `.edu`/`.gov` priority, and verifies top PDF candidates. |
| `/api/resources/verify` | `POST` | Checks HTTP response, redirect chain, `%PDF-` magic bytes, and HTML `citation_pdf_url` / PDF links on landing pages. |
| `/api/resources/download` | `GET` | Safe backend proxy (`?url=...&title=...&mode=inline\|attachment`) enforcing URL validation, redirect re-checking, 25 MB limit, timeouts, and `%PDF-` verification. |

---

## 3. Library & RAG Integration

Clicking **Add to Library** on a verified PDF:
1. Checks for duplicate URLs/titles already in your Knowledge Library.
2. Downloads the verified PDF through `/api/resources/download`.
3. Feeds the real `File` into MINDORA AI's existing `ingestFile()` pipeline (`src/services/uploader.js`), preserving original source URL, website name, domain, author, publisher, and publication date.
4. Extracts page text directly in your browser using `pdfjs-dist` and saves it into the existing IndexedDB text index (`src/services/text-index.js`) so the document is immediately available for **RAG chat** even if neither AI model is running during import.

---

## 4. Built-in Safeguards

- All API keys stay strictly in server `process.env`.
- Outbound URLs and every redirect hop (max 5) are validated to allow only `http:` / `https:` on ports 80/443 and block private, loopback, link-local, metadata, and reserved IPs.
- Downloads verify actual `%PDF-` magic bytes instead of trusting `.pdf` file extensions alone.
- Maximum file size is capped at 25 MB; search (12 s), verify (8 s), and download (25 s) requests have strict timeouts.
- Responses set `X-Content-Type-Options: nosniff` and sanitized filenames.
- Paywalls, login walls, and blocked sites (HTTP 401/402/403/451) are respected and never bypassed.
