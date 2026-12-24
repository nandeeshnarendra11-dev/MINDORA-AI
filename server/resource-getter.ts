import dns from 'node:dns/promises';
import net from 'node:net';
import express, { type Request, type Response, type Router } from 'express';

export type SearchScope = 'all' | 'academic' | 'gov_edu' | 'textbooks';
export type PdfStatus = 'verified' | 'landing_pdf_found' | 'unverified' | 'unavailable' | 'blocked';
export type SourceClassification =
  | 'official_vtu'
  | 'official_gov_edu'
  | 'college_edu'
  | 'third_party_edu'
  | 'repository'
  | 'third_party';
export type QueryIntent = 'subject_code' | 'syllabus_notes' | 'research' | 'general';

export interface ResourceResult {
  id: string;
  title: string;
  description: string;
  url: string;
  pdfUrl: string | null;
  landingUrl: string;
  websiteName: string;
  domain: string;
  faviconUrl: string | null;
  author: string | null;
  publisher: string | null;
  publishedDate: string | null;
  format: 'PDF' | 'Web Page';
  pdfStatus: PdfStatus;
  pdfStatusLabel: string;
  sizeBytes: number | null;
  sourceProvider: string;
  priorityTier: 'gov_edu' | 'repository' | 'publisher' | 'web';
  sourceClassification: SourceClassification;
  sourceClassificationLabel: string;
  isOfficial: boolean;
  rankReasons: string[];
  score: number;
  importedCheckKey: string;
  statusDetail: string | null;
}

export interface SearchDiagnostics {
  searchMode: 'general_web' | 'limited_open_access';
  queryIntent: QueryIntent;
  subjectCodes: string[];
  coreTokens: string[];
  expandedQueries: string[];
  executedQueries: Array<{ provider: string; query: string }>;
  providerStats: Array<{
    provider: string;
    kind: 'web' | 'supplementary';
    queriesRun: number;
    rawCount: number;
    keptCount: number;
    error?: string;
    rateLimited?: boolean;
  }>;
  rawTotal: number;
  duplicatesRemoved: number;
  filteredOut: Array<{ reason: string; count: number; sampleTitles: string[] }>;
  topRankSummary: Array<{
    title: string;
    domain: string;
    score: number;
    classification: SourceClassification;
    isOfficial: boolean;
    reasons: string[];
  }>;
}

export interface ResourceSearchConfigStatus {
  webSearchConfigured: boolean;
  webSearchProvider: 'brave' | 'serper' | 'tavily' | null;
  searchMode: 'general_web' | 'limited_open_access';
  limitedModeNotice: string | null;
  activeProviders: Array<{ id: string; name: string; kind: 'web' | 'open_access'; configured: boolean }>;
  optionalEnvKeys: Array<{ key: string; label: string; configured: boolean; note: string }>;
  maxPdfMb: number;
}

export interface ResourceGetterOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  skipCache?: boolean;
  maxPdfBytes?: number;
}

const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB (matches MAX_UPLOAD_MB in src/config.js)
const MAX_HTML_SNIFF_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;
const SEARCH_TIMEOUT_MS = 12_000;
const VERIFY_TIMEOUT_MS = 8_000;
const DOWNLOAD_TIMEOUT_MS = 25_000;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
const MAX_CACHE_ENTRIES = 80;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_SEARCH = 25;
const USER_AGENT = 'MINDORA-AI-ResourceGetter/1.0 (+educational-pdf-discovery)';

const ALLOWED_PORTS = new Set(['', '80', '443']);

const searchCache = new Map<string, { expiresAt: number; payload: unknown }>();
const verifyCache = new Map<string, { expiresAt: number; payload: VerifyOutcome }>();
const rateBuckets = new Map<string, number[]>();

/* ----------------------------- URL & SSRF Guards ----------------------------- */

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark 198.18.0.0/15
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split('%')[0];
  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) return isPrivateIpv4(tail);
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(v4);
      }
    }
    return true;
  }
  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  if (/^(fc|fd|fe[89ab]|ff)/i.test(ip)) return true;
  // Deprecated site-local fec0::/10
  if (/^fe[c-f]/i.test(ip)) return true;
  return false;
}

export function isPrivateOrReservedIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.internal',
]);

async function defaultDnsLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: r.family }));
}

export async function validateSafeExternalUrl(
  rawUrl: string,
  dnsLookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>> = defaultDnsLookup,
): Promise<URL> {
  const clean = String(rawUrl || '').trim();
  if (!clean || clean.length > 2048) {
    throw new Error('Invalid or empty document URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Document URL is not valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }
  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new Error('Only standard web ports (80/443) are permitted.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Access to local or internal network hosts is blocked.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Access to private or loopback IP addresses is blocked.');
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dnsLookupFn(host);
  } catch {
    throw new Error(`Could not resolve host "${host}".`);
  }
  if (!resolved.length) {
    throw new Error(`Host "${host}" did not resolve to an address.`);
  }
  for (const record of resolved) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Document URL resolves to a restricted private or local network address.');
    }
  }
  return parsed;
}

export function sanitizeHttpUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizeFilename(rawTitle: string, fallback = 'document.pdf'): string {
  const cleaned = String(rawTitle || '')
    .replace(/[\r\n\t\0]/g, ' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!cleaned) return fallback;
  return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
}

export function isPdfMagicBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false;
  // Allow optional BOM / whitespace before %PDF- within the first 1024 bytes
  const limit = Math.min(bytes.length - 4, 1024);
  for (let i = 0; i <= limit; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

async function safeFetchFollowingRedirects(
  startUrl: string,
  init: Omit<RequestInit, 'redirect' | 'signal'>,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  dnsLookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let current = await validateSafeExternalUrl(startUrl, dnsLookupFn);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetchImpl(current.toString(), {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error('Redirect response did not include a target URL.');
        }
        if (hop === MAX_REDIRECTS) {
          throw new Error('Too many redirects while contacting the document host.');
        }
        const nextUrl = new URL(location, current).toString();
        // Cancel body to release socket before following redirect
        response.body?.cancel().catch(() => {});
        current = await validateSafeExternalUrl(nextUrl, dnsLookupFn);
        continue;
      }

      return { response, finalUrl: current.toString() };
    }
    throw new Error('Too many redirects.');
  } finally {
    clearTimeout(timer);
  }
}

async function readStreamUpTo(
  response: globalThis.Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) {
    return { bytes: new Uint8Array(0), truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      if (total + value.length > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.slice(0, remaining));
          total += remaining;
        }
        truncated = true;
        reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return { bytes: merged, truncated };
}

/* ----------------------------- Ranking & Helpers ----------------------------- */

function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function domainToName(domain: string): string {
  if (!domain) return 'External website';
  const known: Record<string, string> = {
    'vtu.ac.in': 'Visvesvaraya Technological University (VTU)',
    'vtucircle.com': 'VTU Circle',
    'azdocuments.in': 'AZ Documents',
    'vtupulse.com': 'VTU Pulse',
    'vtunotes.in': 'VTU Notes',
    'vtuboss.com': 'VTU Boss',
    'diginotes.in': 'DigiNotes',
    'takeiteasyengineers.com': 'Take It Easy Engineers',
    'geeksforgeeks.org': 'GeeksforGeeks',
    'tutorialspoint.com': 'TutorialsPoint',
    'javatpoint.com': 'JavaTpoint',
    'sanfoundry.com': 'Sanfoundry',
    'bmsce.ac.in': 'BMS College of Engineering',
    'rvce.edu.in': 'RV College of Engineering',
    'msrit.edu': 'Ramaiah Institute of Technology',
    'nie.ac.in': 'National Institute of Engineering (NIE)',
    'sit.ac.in': 'Siddaganga Institute of Technology',
    'cmrit.ac.in': 'CMR Institute of Technology',
    'dsce.edu.in': 'Dayananda Sagar College of Engineering',
    'sjbit.edu.in': 'SJB Institute of Technology',
    'rnsit.ac.in': 'RNS Institute of Technology',
    'nmit.ac.in': 'Nitte Meenakshi Institute of Technology',
    'vvce.ac.in': 'Vidyavardhaka College of Engineering',
    'sdmcet.ac.in': 'SDM College of Engineering & Technology',
    'gat.ac.in': 'Global Academy of Technology',
    'acharya.ac.in': 'Acharya Institute of Technology',
    'newhorizonindia.edu': 'New Horizon College of Engineering',
    'arxiv.org': 'arXiv',
    'openalex.org': 'OpenAlex',
    'archive.org': 'Internet Archive',
    'doaj.org': 'DOAJ',
    'ncbi.nlm.nih.gov': 'PubMed Central (NIH)',
    'pmc.ncbi.nlm.nih.gov': 'PubMed Central',
    'pubmed.ncbi.nlm.nih.gov': 'PubMed',
    'ocw.mit.edu': 'MIT OpenCourseWare',
    'mit.edu': 'MIT',
    'stanford.edu': 'Stanford University',
    'nptel.ac.in': 'NPTEL',
    'swayam.gov.in': 'SWAYAM (Gov of India)',
    'ncert.nic.in': 'NCERT',
    'ignou.ac.in': 'IGNOU',
    'egyankosh.ac.in': 'eGyanKosh (IGNOU)',
    'ndl.iitkgp.ac.in': 'National Digital Library of India',
    'indiacode.nic.in': 'India Code (Gov)',
    'legislative.gov.in': 'Legislative Dept. (Gov of India)',
    'cdnbbsr.s3waas.gov.in': 'S3WaaS (Gov of India)',
    'zenodo.org': 'Zenodo',
    'osf.io': 'OSF Preprints',
    'hal.science': 'HAL Open Science',
    'core.ac.uk': 'CORE',
    'eric.ed.gov': 'ERIC (US Dept. of Education)',
    'oercommons.org': 'OER Commons',
    'openstax.org': 'OpenStax',
    'gutenberg.org': 'Project Gutenberg',
    'springer.com': 'Springer',
    'link.springer.com': 'SpringerLink',
    'ieee.org': 'IEEE',
    'ieeexplore.ieee.org': 'IEEE Xplore',
    'dl.acm.org': 'ACM Digital Library',
  };
  if (known[domain]) return known[domain];
  if (domain.endsWith('.vtu.ac.in')) return 'Visvesvaraya Technological University (VTU)';
  const parts = domain.split('.').filter(Boolean);
  const label = parts.length >= 2 && ['ac', 'edu', 'gov', 'org', 'co', 'nic', 'res'].includes(parts[parts.length - 2]) && parts.length >= 3
    ? parts[parts.length - 3]
    : parts[0];
  return label ? label.replace(/[-_]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : domain;
}

const KNOWN_VTU_AFFILIATED_DOMAINS = new Set([
  'bmsce.ac.in',
  'bmsit.ac.in',
  'rvce.edu.in',
  'rvitm.edu.in',
  'msrit.edu',
  'nie.ac.in',
  'sit.ac.in',
  'cmrit.ac.in',
  'dsce.edu.in',
  'dsatm.edu.in',
  'sjbit.edu.in',
  'rnsit.ac.in',
  'bnmit.org',
  'nmit.ac.in',
  'atria.edu',
  'vvce.ac.in',
  'sdmcet.ac.in',
  'becbgk.edu',
  'gat.ac.in',
  'acharya.ac.in',
  'newhorizonindia.edu',
  'cambridge.edu.in',
  'eastpoint.ac.in',
  'mvjce.edu.in',
  'sapthagiri.edu.in',
  'bit-bangalore.edu.in',
  'uvce.ac.in',
  'pes.edu',
  'smvit.ac.in',
  'sirmvit.edu',
  'jnnce.ac.in',
  'malnad.ac.in',
  'git.edu',
  'kleit.ac.in',
  'sjce.ac.in',
  'mitmysore.in',
  'canaraengineering.in',
  'sahyadri.edu.in',
  'alvas.org',
  'nmamit.nitte.edu.in',
  'ksit.ac.in',
  'dbit.co.in',
  'jssateb.ac.in',
]);

const RECOGNIZED_THIRD_PARTY_EDU_DOMAINS = new Set([
  'vtucircle.com',
  'azdocuments.in',
  'vtupulse.com',
  'vtunotes.in',
  'vtuboss.com',
  'vtuinfo.in',
  'vtustudent.com',
  'vturesource.com',
  'diginotes.in',
  'takeiteasyengineers.com',
  'engineeringnotes.com',
  'geeksforgeeks.org',
  'tutorialspoint.com',
  'javatpoint.com',
  'sanfoundry.com',
  'studytonight.com',
  'programiz.com',
  'w3schools.com',
  'studocu.com',
  'notesgallery.com',
  'lecturenotes.in',
  'brainkart.com',
  'constitutionofindia.net',
  'khanacademy.org',
]);

const OFFICIAL_NATIONAL_EDU_DOMAINS = new Set([
  'nptel.ac.in',
  'swayam.gov.in',
  'ncert.nic.in',
  'ignou.ac.in',
  'egyankosh.ac.in',
  'ndl.iitkgp.ac.in',
  'indiacode.nic.in',
  'legislative.gov.in',
]);

export function classifyDomainAuthority(domain: string): {
  priorityTier: ResourceResult['priorityTier'];
  sourceClassification: SourceClassification;
  sourceClassificationLabel: string;
  isOfficial: boolean;
  isVtuDomain: boolean;
  isVtuAffiliated: boolean;
} {
  const clean = String(domain || '').replace(/^www\./i, '').toLowerCase();
  if (!clean) {
    return {
      priorityTier: 'web',
      sourceClassification: 'third_party',
      sourceClassificationLabel: 'Third-party Source',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  // Exact official VTU domain check — NEVER matches vtucircle.com, vtupulse.com, etc.
  if (clean === 'vtu.ac.in' || clean.endsWith('.vtu.ac.in')) {
    return {
      priorityTier: 'gov_edu',
      sourceClassification: 'official_vtu',
      sourceClassificationLabel: 'Official VTU',
      isOfficial: true,
      isVtuDomain: true,
      isVtuAffiliated: false,
    };
  }

  // Official government & national educational portals
  if (
    OFFICIAL_NATIONAL_EDU_DOMAINS.has(clean) ||
    /\.(gov|gov\.[a-z]{2}|nic\.in)$/i.test(clean) ||
    [...OFFICIAL_NATIONAL_EDU_DOMAINS].some((d) => clean.endsWith(`.${d}`))
  ) {
    return {
      priorityTier: 'gov_edu',
      sourceClassification: 'official_gov_edu',
      sourceClassificationLabel: 'Official Gov / Edu',
      isOfficial: true,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  // Known VTU-affiliated engineering colleges (strictly distinguished from official VTU university domain)
  const isKnownAffiliated =
    KNOWN_VTU_AFFILIATED_DOMAINS.has(clean) ||
    [...KNOWN_VTU_AFFILIATED_DOMAINS].some((d) => clean.endsWith(`.${d}`));
  if (isKnownAffiliated) {
    return {
      priorityTier: 'gov_edu',
      sourceClassification: 'college_edu',
      sourceClassificationLabel: 'Affiliated College',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: true,
    };
  }

  // Other accredited universities / colleges (.edu, .ac.in, .edu.in, .ernet.in, .res.in)
  if (/\.(edu|ac\.[a-z]{2}|edu\.[a-z]{2}|ernet\.in|res\.in)$/i.test(clean)) {
    return {
      priorityTier: 'gov_edu',
      sourceClassification: 'college_edu',
      sourceClassificationLabel: 'University / College',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  // Recognized third-party educational websites (e.g., VTU Circle, GeeksforGeeks, etc.)
  const isRecognizedThirdPartyEdu =
    RECOGNIZED_THIRD_PARTY_EDU_DOMAINS.has(clean) ||
    [...RECOGNIZED_THIRD_PARTY_EDU_DOMAINS].some((d) => clean.endsWith(`.${d}`));
  if (isRecognizedThirdPartyEdu) {
    return {
      priorityTier: 'web',
      sourceClassification: 'third_party_edu',
      sourceClassificationLabel: 'Third-party Educational',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  // Open research/document repositories
  if (
    /(arxiv\.org|zenodo\.org|hal\.science|osf\.io|archive\.org|openstax\.org|oercommons\.org|core\.ac\.uk|ncbi\.nlm\.nih\.gov|doaj\.org|scielo\.|biorxiv\.org|medrxiv\.org|ssrn\.com|philpapers\.org|europepmc\.org|semanticscholar\.org|dspace\.|eprints\.|repo\.|repository\.)/i.test(
      clean,
    )
  ) {
    return {
      priorityTier: 'repository',
      sourceClassification: 'repository',
      sourceClassificationLabel: 'Open Repository',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  // Academic publishers
  if (
    /(springer\.com|nature\.com|sciencedirect\.com|wiley\.com|tandfonline\.com|ieee\.org|acm\.org|cambridge\.org|oxfordacademic\.com|oup\.com|mitpress\.|plos\.org|mdpi\.com|frontiersin\.org)/i.test(
      clean,
    )
  ) {
    return {
      priorityTier: 'publisher',
      sourceClassification: 'third_party_edu',
      sourceClassificationLabel: 'Academic Publisher',
      isOfficial: false,
      isVtuDomain: false,
      isVtuAffiliated: false,
    };
  }

  return {
    priorityTier: 'web',
    sourceClassification: 'third_party',
    sourceClassificationLabel: 'Third-party Source',
    isOfficial: false,
    isVtuDomain: false,
    isVtuAffiliated: false,
  };
}

function classifyDomainTier(domain: string): ResourceResult['priorityTier'] {
  return classifyDomainAuthority(domain).priorityTier;
}

function statusLabelFor(status: PdfStatus): string {
  switch (status) {
    case 'verified':
      return 'Verified PDF';
    case 'landing_pdf_found':
      return 'PDF found on page';
    case 'blocked':
      return 'Direct access blocked';
    case 'unavailable':
      return 'PDF unavailable';
    default:
      return 'Unverified link';
  }
}

function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    const drop = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'fbclid', 'gclid'];
    for (const k of drop) u.searchParams.delete(k);
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function normalizeTitleForDedup(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\.pdf$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function makeImportKey(url: string, title: string): string {
  return `${normalizeUrlForDedup(url)}|${normalizeTitleForDedup(title).slice(0, 60)}`;
}

function decodeHtmlEntities(input: string): string {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTags(input: string): string {
  return decodeHtmlEntities(String(input || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function reconstructOpenAlexAbstract(inv: unknown): string {
  if (!inv || typeof inv !== 'object') return '';
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inv as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && pos >= 0 && pos < 160) {
        words[pos] = word;
      }
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 320);
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'about', 'that', 'this', 'your', 'are', 'was', 'were',
  'how', 'what', 'when', 'where', 'which', 'pdf', 'doc', 'docs', 'file', 'free', 'download', 'online',
  'in', 'on', 'of', 'to', 'by', 'at', 'as', 'an', 'or', 'is', 'be',
]);

const INTENT_WORDS = new Set([
  'notes', 'note', 'syllabus', 'material', 'materials', 'study', 'lecture', 'lectures',
  'question', 'questions', 'paper', 'papers', 'model', 'previous', 'year', 'module', 'modules',
  'wise', 'unit', 'units', 'fundamentals', 'fundamental', 'introduction', 'intro', 'basics',
  'basic', 'textbook', 'textbooks', 'book', 'books', 'handbook', 'manual', 'guide', 'tutorial',
  'tutorials', 'preparation', 'prep', 'exam', 'exams', 'course', 'scheme', 'solution', 'solutions',
  'important', 'vtu', 'research',
]);

const VTU_CODE_RE = /^(?:[0-9]{2})?(?:B|M)?(?:CS|IS|EC|EE|ME|CV|CE|AI|ML|DS|CD|CB|CI|CY|AD|AM|AT|BT|CH|TE|AE|AU|EI|ET|IC|IM|IP|IT|MT|RI|SE|MA|PH|CH|EN|MAT|PHY|CHE|ENG|KAK|KAS|IDT|SCR|SFH|UHV|ESC|PLC|ETC|POP|CIP|ICO)[A-Z]?[0-9]{3,4}[A-Z]?$/i;
const GENERIC_CODE_RE = /^[A-Z]{2,5}[0-9]{3,4}[A-Z]?$/i;
const NON_SUBJECT_CODES = new Set(['HTTP404', 'HTTP403', 'HTTP500', 'HTML5', 'CSS3', 'MP4', 'UTF8', 'ISO9001', 'COVID19', 'WEB3']);

function stemToken(token: string): string {
  const t = token.toLowerCase();
  if (t.length <= 3) return t;
  if (t.endsWith('ies') && t.length > 5) return `${t.slice(0, -3)}y`;
  if (t.endsWith('es') && t.length > 5 && /(ch|sh|x|z|s)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && t.length > 4) return t.slice(0, -1);
  return t;
}

export function extractSubjectCodes(rawQuery: string): { codes: string[]; hasVtuCode: boolean } {
  const tokens = String(rawQuery || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const codes: string[] = [];
  let hasVtuCode = false;
  for (const tok of tokens) {
    if (NON_SUBJECT_CODES.has(tok)) continue;
    if (VTU_CODE_RE.test(tok)) {
      if (!codes.includes(tok)) codes.push(tok);
      hasVtuCode = true;
    } else if (GENERIC_CODE_RE.test(tok)) {
      if (!codes.includes(tok)) codes.push(tok);
    }
  }
  return { codes, hasVtuCode };
}

export function extractCoreTokens(rawQuery: string): string[] {
  const all = String(rawQuery || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  const core = all.filter((t) => !INTENT_WORDS.has(t));
  return core.length ? [...new Set(core)] : [...new Set(all)];
}

export interface ExpandedQueryPlan {
  intent: QueryIntent;
  subjectCodes: string[];
  hasVtuContext: boolean;
  coreTokens: string[];
  allExpanded: string[];
  webQueries: string[];
  supplementaryQuery: string;
}

export function expandSearchQueries(
  rawQuery: string,
  scope: SearchScope,
  pdfOnly: boolean,
  page = 1,
): ExpandedQueryPlan {
  const clean = String(rawQuery || '').replace(/\s+/g, ' ').trim();
  const low = clean.toLowerCase();
  const { codes, hasVtuCode } = extractSubjectCodes(clean);
  const hasVtuWord = /\bvtu\b/i.test(clean);
  const hasVtuContext = hasVtuCode || hasVtuWord;
  const coreTokens = extractCoreTokens(clean);

  const wantsResearch = /\b(research paper|research papers|journal|arxiv|doi|preprint|ieee|conference)\b/i.test(low) || scope === 'academic';
  const wantsNotesOrSyllabus = /\b(syllabus|notes|note|question paper|question papers|module|study material|exam|scheme|vtu|constitution|textbook|handbook)\b/i.test(low);

  let intent: QueryIntent = 'general';
  if (codes.length > 0) intent = 'subject_code';
  else if (wantsResearch) intent = 'research';
  else if (wantsNotesOrSyllabus || scope === 'textbooks' || scope === 'gov_edu') intent = 'syllabus_notes';
  else intent = 'syllabus_notes'; // Treat ordinary academic topic queries (e.g. "Operating Systems", "Machine Learning") as learning-resource queries

  const allExpanded: string[] = [];
  const addQ = (q: string) => {
    const trimmed = q.replace(/\s+/g, ' ').trim();
    if (trimmed && !allExpanded.some((e) => e.toLowerCase() === trimmed.toLowerCase())) {
      allExpanded.push(trimmed);
    }
  };

  if (codes.length > 0) {
    const code = codes[0];
    if (hasVtuContext) {
      addQ(`VTU ${code}`);
      addQ(`VTU ${code} syllabus PDF`);
      addQ(`VTU ${code} notes PDF`);
      addQ(`VTU ${code} question papers`);
      addQ(`${code} study material`);
      addQ(`${code} module-wise notes`);
    } else {
      addQ(`${clean}`);
      addQ(`${code} syllabus PDF`);
      addQ(`${code} notes PDF`);
      addQ(`${code} question papers`);
      addQ(`${code} study material`);
    }
  } else if (low.includes('indian constitution') || (low.includes('constitution') && low.includes('india'))) {
    addQ(`${clean} PDF`);
    addQ(`Constitution of India official PDF site:.gov.in OR site:.nic.in`);
    addQ(`${clean} study material notes PDF`);
    addQ(`${clean} lecture notes`);
  } else if (intent === 'research') {
    addQ(pdfOnly ? `${clean} filetype:pdf` : clean);
    addQ(`${clean} research paper PDF`);
    addQ(`${clean} site:.edu OR site:.ac.in OR site:arxiv.org`);
  } else {
    // General subject / syllabus / notes search (e.g., "Operating Systems", "Machine Learning")
    if (pdfOnly) {
      addQ(`${clean} notes PDF`);
      addQ(`${clean} lecture notes filetype:pdf`);
      addQ(`${clean} syllabus textbook PDF`);
      addQ(`${clean} study material site:.edu OR site:.ac.in OR site:.gov.in`);
    } else {
      addQ(`${clean}`);
      addQ(`${clean} notes PDF`);
      addQ(`${clean} syllabus study material`);
      addQ(`${clean} site:.edu OR site:.ac.in OR site:.gov.in`);
    }
  }

  // Apply scope modifier cleanly to web query execution without over-constraining VTU code discovery
  const applyScope = (q: string) => {
    if (scope === 'gov_edu' && !/site:\.(?:edu|gov|ac\.in|nic\.in)/i.test(q)) {
      return `${q} (site:.edu OR site:.gov OR site:.ac.in OR site:.nic.in)`;
    }
    return q;
  };

  // Run up to 4 high-signal queries on page 1, and additional expanded queries on page 2
  const scopedExpanded = allExpanded.map(applyScope);
  const webQueries =
    page <= 1
      ? scopedExpanded.slice(0, codes.length > 0 ? 4 : 3)
      : scopedExpanded.slice(codes.length > 0 ? 4 : 3).length > 0
        ? scopedExpanded.slice(codes.length > 0 ? 4 : 3)
        : [scopedExpanded[0]];

  const supplementaryQuery =
    codes.length > 0
      ? hasVtuContext
        ? `VTU ${codes[0]}`
        : codes[0]
      : coreTokens.length > 0
        ? clean
        : clean;

  return {
    intent,
    subjectCodes: codes,
    hasVtuContext,
    coreTokens,
    allExpanded,
    webQueries,
    supplementaryQuery,
  };
}

function tokenMatchesText(token: string, haystackLow: string): boolean {
  const t = token.toLowerCase();
  if (t.length <= 2) {
    return new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(haystackLow);
  }
  const stem = stemToken(t);
  return haystackLow.includes(t) || (stem.length >= 4 && haystackLow.includes(stem));
}

function matchesSubjectCode(code: string, haystack: string): boolean {
  const c = code.toLowerCase();
  // Match exact code or hyphen/space split like "bcs-503" / "bcs 503"
  const splitMatch = c.match(/^([a-z0-9]*?[a-z]+)(\d+[a-z]?)$/i);
  if (splitMatch) {
    const pat = `${splitMatch[1]}[-_\\s]?${splitMatch[2]}`;
    return new RegExp(`(^|[^a-z0-9])${pat}([^a-z0-9]|$)`, 'i').test(haystack);
  }
  return new RegExp(`(^|[^a-z0-9])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i').test(haystack);
}

interface RelevanceEval {
  keep: boolean;
  filterReason: string | null;
  score: number;
  reasons: string[];
}

function evaluateRelevanceAndScore(item: ResourceResult, plan: ExpandedQueryPlan, rawQuery: string): RelevanceEval {
  const reasons: string[] = [];
  let score = 0;

  const titleLow = item.title.toLowerCase();
  const descLow = item.description.toLowerCase();
  const urlLow = `${item.pdfUrl || ''} ${item.landingUrl || ''} ${item.domain}`.toLowerCase();
  const combinedLow = `${titleLow} ${descLow} ${urlLow}`;
  const rawLow = rawQuery.toLowerCase().trim();

  // 1. Strict subject-code relevance gate (prevents unrelated papers for queries like BCS503)
  if (plan.subjectCodes.length > 0) {
    const matchedCodes = plan.subjectCodes.filter((c) => matchesSubjectCode(c, combinedLow));
    if (matchedCodes.length === 0) {
      return {
        keep: false,
        filterReason: `Did not mention subject code ${plan.subjectCodes.join(', ')}`,
        score: -100,
        reasons: [],
      };
    }
    const inTitleOrUrl = matchedCodes.some((c) => matchesSubjectCode(c, `${titleLow} ${urlLow}`));
    if (inTitleOrUrl) {
      score += 48;
      reasons.push(`Exact code ${matchedCodes.join(', ')} in title/URL`);
    } else {
      score += 24;
      reasons.push(`Code ${matchedCodes.join(', ')} in snippet`);
    }
  }

  // 2. Core topic relevance gate (eliminates papers matching only "notes", "system", or unrelated occurrences like "Indian Corn")
  const topicTokens = plan.coreTokens.filter((t) => !plan.subjectCodes.some((c) => c.toLowerCase() === t));
  if (topicTokens.length > 0) {
    let inTitle = 0;
    let inDescOrUrl = 0;
    for (const tok of topicTokens) {
      if (tokenMatchesText(tok, titleLow)) inTitle += 1;
      else if (tokenMatchesText(tok, `${descLow} ${urlLow}`)) inDescOrUrl += 1;
    }
    const totalMatched = inTitle + inDescOrUrl;
    const isIndianConstitution =
      topicTokens.includes('indian') && topicTokens.includes('constitution');
    const matchesConstitutionPhrase =
      isIndianConstitution &&
      (/\bindian\s+constitution\b/i.test(combinedLow) || /\bconstitution\s+of\s+india\b/i.test(combinedLow));

    const minRequired =
      plan.subjectCodes.length > 0
        ? 0 // Subject code already matched strictly above
        : topicTokens.length <= 2
          ? topicTokens.length // Require BOTH "operating"+"system", "machine"+"learning", "indian"+"constitution"
          : Math.max(2, Math.ceil(topicTokens.length * 0.6));

    if (!matchesConstitutionPhrase && totalMatched < minRequired) {
      return {
        keep: false,
        filterReason: `Missing core topic terms (${topicTokens.join(', ')})`,
        score: -100,
        reasons: [],
      };
    }

    // For 2-word topics, avoid coincidental scattered matches (e.g. "Indian Corn" + "constitution" in abstract)
    if (plan.subjectCodes.length === 0 && topicTokens.length === 2 && !matchesConstitutionPhrase) {
      const coreStemPhraseCheck = topicTokens.map(stemToken).join(' ');
      const hasPhrase =
        combinedLow.includes(topicTokens.join(' ')) ||
        combinedLow.includes(coreStemPhraseCheck) ||
        combinedLow.includes(`${topicTokens[1]} ${topicTokens[0]}`);
      if (!hasPhrase && inTitle < 2) {
        return {
          keep: false,
          filterReason: `Topic terms "${topicTokens.join(' ')}" did not appear together or in title`,
          score: -100,
          reasons: [],
        };
      }
    }

    score += inTitle * 18 + inDescOrUrl * 8;
    if (totalMatched === topicTokens.length || matchesConstitutionPhrase) {
      score += 20;
      reasons.push('All core topic terms match');
    } else if (totalMatched > 0) {
      reasons.push(`${totalMatched}/${topicTokens.length} core terms match`);
    }

    // Exact multi-word core phrase bonus (e.g. "operating system", "machine learning", "indian constitution")
    const corePhrase = topicTokens.join(' ');
    const coreStemPhrase = topicTokens.map(stemToken).join(' ');
    if (
      matchesConstitutionPhrase ||
      (topicTokens.length >= 2 && (combinedLow.includes(corePhrase) || (rawLow.length >= 6 && titleLow.includes(rawLow))))
    ) {
      score += 30;
      reasons.push('Exact topic phrase match');
    } else if (topicTokens.length >= 2 && titleLow.includes(coreStemPhrase)) {
      score += 20;
      reasons.push('Topic phrase in title');
    }
  }

  // 3. Domain-aware authority ranking
  const auth = classifyDomainAuthority(item.domain);
  const mentionsVtu = /\bvtu\b|visvesvaraya/i.test(combinedLow);
  if (auth.sourceClassification === 'official_vtu') {
    score += plan.hasVtuContext || mentionsVtu ? 55 : 22;
    reasons.push('Official VTU website');
  } else if (auth.sourceClassification === 'official_gov_edu') {
    score += 36;
    reasons.push('Official Gov / Edu source');
  } else if (auth.sourceClassification === 'college_edu') {
    if (plan.hasVtuContext && (auth.isVtuAffiliated || mentionsVtu)) {
      score += 34;
      reasons.push('VTU-affiliated / Karnataka college');
    } else {
      score += 24;
      reasons.push('University / college website');
    }
  } else if (auth.sourceClassification === 'third_party_edu') {
    if (plan.hasVtuContext && /vtucircle|azdocuments|vtupulse|vtunotes|vtuboss|diginotes|takeiteasyengineers/i.test(item.domain)) {
      score += 26;
      reasons.push('Recognized VTU study portal (third-party)');
    } else {
      score += 14;
      reasons.push('Third-party educational website');
    }
  } else if (auth.sourceClassification === 'repository') {
    score += plan.intent === 'research' ? 20 : 8;
    reasons.push('Open repository');
  }

  // 4. Syllabus / Notes / Study Material intent scoring vs unrelated research papers
  const hasEduSignal = /\b(syllabus|notes|lecture|module|question paper|model paper|study material|textbook|handbook|curriculum|vtu scheme|constitution|bare act|chapter)\b/i.test(combinedLow);
  const isResearchRepo = /(arxiv\.org|doaj\.org|openalex\.org)/i.test(item.domain) || ['arXiv', 'DOAJ', 'OpenAlex'].includes(item.sourceProvider);

  if (plan.intent === 'subject_code' || plan.intent === 'syllabus_notes') {
    if (/\bsyllabus\b/i.test(titleLow)) {
      score += 18;
      reasons.push('Syllabus match');
    }
    if (/\b(notes|module|lecture notes)\b/i.test(titleLow)) {
      score += 14;
      reasons.push('Notes match');
    }
    if (/\b(question paper|model paper|previous year)\b/i.test(titleLow)) {
      score += 12;
      reasons.push('Question paper match');
    }
    if (/\b(textbook|handbook|study material|bare act)\b/i.test(combinedLow)) {
      score += 10;
      reasons.push('Study material / textbook');
    }
    // Lower priority for narrow research papers during ordinary syllabus/notes searches
    if (isResearchRepo && !hasEduSignal && plan.subjectCodes.length === 0) {
      score -= 18;
      reasons.push('Research paper deprioritized for study query');
    }
  } else if (plan.intent === 'research' && isResearchRepo) {
    score += 10;
    reasons.push('Research repository match');
  }

  // 5. General-web vs supplementary tie-breaker
  if (['Brave Web Search', 'Serper Web Search', 'Tavily Web Search'].includes(item.sourceProvider)) {
    score += 8;
  }

  // 6. Real PDF availability bonus
  if (item.pdfStatus === 'verified') {
    score += 32;
    reasons.push('Verified PDF');
  } else if (item.pdfStatus === 'landing_pdf_found') {
    score += 26;
    reasons.push('PDF found on landing page');
  } else if (item.pdfUrl && /\.pdf(?:[?#]|$)/i.test(item.pdfUrl)) {
    score += 14;
    reasons.push('Direct PDF candidate');
  } else if (item.pdfStatus === 'unavailable') {
    score -= 12;
  }

  if (item.publishedDate) score += 2;
  if (item.author) score += 2;
  if (item.description.length > 60) score += 2;

  return { keep: true, filterReason: null, score, reasons: reasons.slice(0, 4) };
}

function stableId(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `res-${(h >>> 0).toString(36)}`;
}

function makeFaviconUrl(domain: string): string | null {
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return null;
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`;
}

export function getSearchConfigStatus(): ResourceSearchConfigStatus {
  const brave = Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim());
  const serper = Boolean(process.env.SERPER_API_KEY?.trim());
  const tavily = Boolean(process.env.TAVILY_API_KEY?.trim());
  const override = String(process.env.RESOURCE_SEARCH_PROVIDER || '').trim().toLowerCase();

  let webSearchProvider: ResourceSearchConfigStatus['webSearchProvider'] = null;
  if (override === 'brave' && brave) webSearchProvider = 'brave';
  else if (override === 'serper' && serper) webSearchProvider = 'serper';
  else if (override === 'tavily' && tavily) webSearchProvider = 'tavily';
  else if (brave) webSearchProvider = 'brave';
  else if (serper) webSearchProvider = 'serper';
  else if (tavily) webSearchProvider = 'tavily';

  const activeProviders: ResourceSearchConfigStatus['activeProviders'] = [];
  if (webSearchProvider === 'brave') {
    activeProviders.push({ id: 'brave', name: 'Brave Web Search', kind: 'web', configured: true });
  } else if (webSearchProvider === 'serper') {
    activeProviders.push({ id: 'serper', name: 'Serper Web Search', kind: 'web', configured: true });
  } else if (webSearchProvider === 'tavily') {
    activeProviders.push({ id: 'tavily', name: 'Tavily Web Search', kind: 'web', configured: true });
  }

  activeProviders.push(
    { id: 'zenodo', name: 'Zenodo', kind: 'open_access', configured: true },
    { id: 'vtu_official', name: 'VTU Official Portal', kind: 'open_access', configured: true },
    { id: 'vtu_circle', name: 'VTU Circle', kind: 'open_access', configured: true },
    { id: 'vtu_pulse', name: 'VTU Pulse', kind: 'open_access', configured: true },
    { id: 'openalex', name: 'OpenAlex', kind: 'open_access', configured: true },
    { id: 'arxiv', name: 'arXiv', kind: 'open_access', configured: true },
    { id: 'archive', name: 'Internet Archive', kind: 'open_access', configured: true },
    { id: 'doaj', name: 'DOAJ', kind: 'open_access', configured: true },
  );

  const webSearchConfigured = Boolean(webSearchProvider);
  const limitedModeNotice = webSearchConfigured
    ? null
    : 'Limited-source mode: no general-web search API key is configured. Searches currently use Zenodo, OpenAlex, arXiv, Internet Archive, DOAJ, plus public REST search on VTU (vtu.ac.in), VTU Circle, and VTU Pulse for matching topics. Add BRAVE_SEARCH_API_KEY, SERPER_API_KEY, or TAVILY_API_KEY to your server .env file for full open-web search across all websites.';

  return {
    webSearchConfigured,
    webSearchProvider,
    searchMode: webSearchConfigured ? 'general_web' : 'limited_open_access',
    limitedModeNotice,
    activeProviders,
    optionalEnvKeys: [
      {
        key: 'BRAVE_SEARCH_API_KEY',
        label: 'Brave Search API',
        configured: brave,
        note: 'Full open-web search including official university sites, VTU syllabus, notes, and filetype:pdf (optional; free tier has monthly limits).',
      },
      {
        key: 'SERPER_API_KEY',
        label: 'Serper.dev API',
        configured: serper,
        note: 'Google SERP JSON API with full web and filetype:pdf coverage (optional; limited free starter credits).',
      },
      {
        key: 'TAVILY_API_KEY',
        label: 'Tavily Search API',
        configured: tavily,
        note: 'Web search JSON API across official and educational sites (optional; free tier has monthly request limits).',
      },
    ],
    maxPdfMb: Math.round(DEFAULT_MAX_PDF_BYTES / (1024 * 1024)),
  };
}

function normalizeCandidate(partial: {
  title: string;
  description: string;
  landingUrl: string;
  pdfUrl?: string | null;
  websiteName?: string | null;
  faviconUrl?: string | null;
  author?: string | null;
  publisher?: string | null;
  publishedDate?: string | null;
  sizeBytes?: number | null;
  sourceProvider: string;
  knownPdfVerified?: boolean;
}): ResourceResult | null {
  const landingUrl = sanitizeHttpUrlOrNull(partial.landingUrl);
  const directPdf = sanitizeHttpUrlOrNull(partial.pdfUrl ?? null);
  const primaryUrl = directPdf || landingUrl;
  if (!primaryUrl) return null;

  const domain = extractDomain(directPdf || landingUrl || primaryUrl);
  if (!domain) return null;

  const looksLikePdfUrl = Boolean(directPdf || /\.pdf(?:[?#]|$)/i.test(primaryUrl));
  const resolvedPdfUrl = directPdf || (looksLikePdfUrl ? primaryUrl : null);
  const pdfStatus: PdfStatus = partial.knownPdfVerified && resolvedPdfUrl ? 'verified' : 'unverified';
  const title = stripTags(partial.title).slice(0, 180) || domainToName(domain);
  const description = stripTags(partial.description).slice(0, 360) || `Document hosted on ${domain}.`;
  const auth = classifyDomainAuthority(domain);

  return {
    id: stableId(`${resolvedPdfUrl || landingUrl}|${title}`),
    title,
    description,
    url: primaryUrl,
    pdfUrl: resolvedPdfUrl,
    landingUrl: landingUrl || primaryUrl,
    websiteName: partial.websiteName ? stripTags(partial.websiteName).slice(0, 80) : domainToName(domain),
    domain,
    faviconUrl: sanitizeHttpUrlOrNull(partial.faviconUrl ?? null) || makeFaviconUrl(domain),
    author: partial.author ? stripTags(partial.author).slice(0, 120) : null,
    publisher: partial.publisher ? stripTags(partial.publisher).slice(0, 120) : null,
    publishedDate: partial.publishedDate ? String(partial.publishedDate).slice(0, 32) : null,
    format: resolvedPdfUrl ? 'PDF' : 'Web Page',
    pdfStatus,
    pdfStatusLabel: statusLabelFor(pdfStatus),
    sizeBytes: typeof partial.sizeBytes === 'number' && Number.isFinite(partial.sizeBytes) && partial.sizeBytes > 0 ? partial.sizeBytes : null,
    sourceProvider: partial.sourceProvider,
    priorityTier: auth.priorityTier,
    sourceClassification: auth.sourceClassification,
    sourceClassificationLabel: auth.sourceClassificationLabel,
    isOfficial: auth.isOfficial,
    rankReasons: [],
    score: 0,
    importedCheckKey: makeImportKey(resolvedPdfUrl || landingUrl || primaryUrl, title),
    statusDetail: null,
  };
}

/* ----------------------------- Search Providers ----------------------------- */

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/atom+xml, application/xml, text/xml' },
    });
    if (!res.ok) return { ok: false, status: res.status, text: '' };
    return { ok: true, status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

interface ProviderSearchOutcome {
  provider: string;
  kind: 'web' | 'supplementary';
  executedQuery: string;
  items: ResourceResult[];
  error?: string;
  rateLimited?: boolean;
}

async function searchBrave(
  queryText: string,
  page: number,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!apiKey) return { provider: 'Brave Web Search', kind: 'web', executedQuery: queryText, items: [] };
  const offset = Math.max(0, Math.min(9, page - 1));
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(queryText)}&count=15&offset=${offset}&safesearch=moderate`;
  const { ok, status, data } = await fetchJsonWithTimeout(
    url,
    { headers: { 'X-Subscription-Token': apiKey } },
    fetchImpl,
  );
  if (status === 429) {
    return { provider: 'Brave Web Search', kind: 'web', executedQuery: queryText, items: [], rateLimited: true, error: 'Brave Search rate limit reached.' };
  }
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'Brave Web Search', kind: 'web', executedQuery: queryText, items: [], error: `Brave Search returned HTTP ${status}.` };
  }
  const webResults = (data as { web?: { results?: Array<Record<string, unknown>> } }).web?.results;
  const items: ResourceResult[] = [];
  for (const r of Array.isArray(webResults) ? webResults : []) {
    const rawUrl = String(r.url || '');
    const isPdf = /\.pdf(?:[?#]|$)/i.test(rawUrl) || String(r.subtype || '').toLowerCase() === 'pdf';
    const profile = (r.profile && typeof r.profile === 'object' ? r.profile : {}) as Record<string, unknown>;
    const metaUrl = (r.meta_url && typeof r.meta_url === 'object' ? r.meta_url : {}) as Record<string, unknown>;
    const candidate = normalizeCandidate({
      title: String(r.title || ''),
      description: String(r.description || ''),
      landingUrl: rawUrl,
      pdfUrl: isPdf ? rawUrl : null,
      websiteName: typeof profile.name === 'string' ? profile.name : typeof metaUrl.hostname === 'string' ? metaUrl.hostname : null,
      faviconUrl: typeof profile.img === 'string' ? profile.img : null,
      publishedDate: typeof r.page_age === 'string' ? r.page_age.slice(0, 10) : typeof r.age === 'string' ? r.age : null,
      sourceProvider: 'Brave Web Search',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'Brave Web Search', kind: 'web', executedQuery: queryText, items };
}

async function searchSerper(
  queryText: string,
  page: number,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const apiKey = process.env.SERPER_API_KEY?.trim();
  if (!apiKey) return { provider: 'Serper Web Search', kind: 'web', executedQuery: queryText, items: [] };
  const { ok, status, data } = await fetchJsonWithTimeout(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
      body: JSON.stringify({ q: queryText, num: 15, page: Math.max(1, page) }),
    },
    fetchImpl,
  );
  if (status === 429) {
    return { provider: 'Serper Web Search', kind: 'web', executedQuery: queryText, items: [], rateLimited: true, error: 'Serper rate limit reached.' };
  }
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'Serper Web Search', kind: 'web', executedQuery: queryText, items: [], error: `Serper returned HTTP ${status}.` };
  }
  const organic = (data as { organic?: Array<Record<string, unknown>> }).organic;
  const items: ResourceResult[] = [];
  for (const r of Array.isArray(organic) ? organic : []) {
    const rawUrl = String(r.link || '');
    const isPdf = /\.pdf(?:[?#]|$)/i.test(rawUrl);
    const candidate = normalizeCandidate({
      title: String(r.title || ''),
      description: String(r.snippet || ''),
      landingUrl: rawUrl,
      pdfUrl: isPdf ? rawUrl : null,
      publishedDate: typeof r.date === 'string' ? r.date : null,
      sourceProvider: 'Serper Web Search',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'Serper Web Search', kind: 'web', executedQuery: queryText, items };
}

async function searchTavily(
  queryText: string,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) return { provider: 'Tavily Web Search', kind: 'web', executedQuery: queryText, items: [] };
  const { ok, status, data } = await fetchJsonWithTimeout(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: apiKey, query: queryText, max_results: 15, search_depth: 'basic' }),
    },
    fetchImpl,
  );
  if (status === 429) {
    return { provider: 'Tavily Web Search', kind: 'web', executedQuery: queryText, items: [], rateLimited: true, error: 'Tavily rate limit reached.' };
  }
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'Tavily Web Search', kind: 'web', executedQuery: queryText, items: [], error: `Tavily returned HTTP ${status}.` };
  }
  const results = (data as { results?: Array<Record<string, unknown>> }).results;
  const items: ResourceResult[] = [];
  for (const r of Array.isArray(results) ? results : []) {
    const rawUrl = String(r.url || '');
    const isPdf = /\.pdf(?:[?#]|$)/i.test(rawUrl);
    const candidate = normalizeCandidate({
      title: String(r.title || ''),
      description: String(r.content || ''),
      landingUrl: rawUrl,
      pdfUrl: isPdf ? rawUrl : null,
      publishedDate: typeof r.published_date === 'string' ? r.published_date.slice(0, 10) : null,
      sourceProvider: 'Tavily Web Search',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'Tavily Web Search', kind: 'web', executedQuery: queryText, items };
}

async function searchOpenAlex(
  query: string,
  page: number,
  pdfOnly: boolean,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const filter = pdfOnly ? '&filter=is_oa:true' : '';
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=12&page=${Math.max(1, page)}${filter}`;
  const { ok, status, data } = await fetchJsonWithTimeout(url, {}, fetchImpl);
  if (status === 429) return { provider: 'OpenAlex', kind: 'supplementary', executedQuery: query, items: [], rateLimited: true, error: 'OpenAlex rate limit reached.' };
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'OpenAlex', kind: 'supplementary', executedQuery: query, items: [], error: `OpenAlex returned HTTP ${status}.` };
  }
  const results = (data as { results?: Array<Record<string, unknown>> }).results;
  const items: ResourceResult[] = [];
  for (const w of Array.isArray(results) ? results : []) {
    const primaryLoc = (w.primary_location && typeof w.primary_location === 'object' ? w.primary_location : {}) as Record<string, unknown>;
    const bestOaLoc = (w.best_oa_location && typeof w.best_oa_location === 'object' ? w.best_oa_location : {}) as Record<string, unknown>;
    const oa = (w.open_access && typeof w.open_access === 'object' ? w.open_access : {}) as Record<string, unknown>;
    const src = (primaryLoc.source && typeof primaryLoc.source === 'object' ? primaryLoc.source : {}) as Record<string, unknown>;
    const oaSrc = (bestOaLoc.source && typeof bestOaLoc.source === 'object' ? bestOaLoc.source : {}) as Record<string, unknown>;

    const pdfUrl =
      (typeof bestOaLoc.pdf_url === 'string' && bestOaLoc.pdf_url) ||
      (typeof primaryLoc.pdf_url === 'string' && primaryLoc.pdf_url) ||
      (typeof oa.oa_url === 'string' && /\.pdf(?:[?#]|$)/i.test(oa.oa_url) ? oa.oa_url : null);

    const landingUrl =
      (typeof bestOaLoc.landing_page_url === 'string' && bestOaLoc.landing_page_url) ||
      (typeof primaryLoc.landing_page_url === 'string' && primaryLoc.landing_page_url) ||
      (typeof oa.oa_url === 'string' && oa.oa_url) ||
      (typeof w.doi === 'string' ? w.doi : '');

    if (pdfOnly && !pdfUrl && !landingUrl) continue;

    const authorships = Array.isArray(w.authorships) ? w.authorships : [];
    const authorNames = authorships
      .slice(0, 3)
      .map((a: { author?: { display_name?: string } }) => a?.author?.display_name)
      .filter(Boolean);
    const authorStr = authorNames.length
      ? `${authorNames.join(', ')}${authorships.length > 3 ? ' et al.' : ''}`
      : null;

    const abstract = reconstructOpenAlexAbstract(w.abstract_inverted_index);
    const publisher =
      (typeof oaSrc.display_name === 'string' && oaSrc.display_name) ||
      (typeof src.display_name === 'string' && src.display_name) ||
      (typeof src.host_organization_name === 'string' && src.host_organization_name) ||
      null;

    const candidate = normalizeCandidate({
      title: String(w.display_name || w.title || ''),
      description:
        abstract ||
        `Open-access scholarly work${publisher ? ` from ${publisher}` : ''}${w.publication_year ? ` (${w.publication_year})` : ''}.`,
      landingUrl: String(landingUrl || pdfUrl || ''),
      pdfUrl: pdfUrl ? String(pdfUrl) : null,
      author: authorStr,
      publisher,
      publishedDate: typeof w.publication_date === 'string' ? w.publication_date : w.publication_year ? String(w.publication_year) : null,
      sourceProvider: 'OpenAlex',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'OpenAlex', kind: 'supplementary', executedQuery: query, items };
}

async function searchArxiv(
  query: string,
  page: number,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const start = Math.max(0, (page - 1) * 8);
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=${start}&max_results=8&sortBy=relevance&sortOrder=descending`;
  const { ok, status, text } = await fetchTextWithTimeout(url, fetchImpl);
  if (!ok || !text) {
    return { provider: 'arXiv', kind: 'supplementary', executedQuery: query, items: [], error: `arXiv returned HTTP ${status}.` };
  }
  const entries = text.split('<entry>').slice(1);
  const items: ResourceResult[] = [];
  for (const raw of entries) {
    const entry = raw.split('</entry>')[0] || '';
    const idMatch = entry.match(/<id>([\s\S]*?)<\/id>/i);
    const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
    const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
    const publishedMatch = entry.match(/<published>([\s\S]*?)<\/published>/i);
    const authorMatches = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)]
      .map((m) => stripTags(m[1]))
      .filter(Boolean);
    const pdfLinkMatch = entry.match(/<link[^>]*title="pdf"[^>]*href="([^"]+)"/i) ||
      entry.match(/<link[^>]*href="([^"]+)"[^>]*type="application\/pdf"/i);

    const landingRaw = idMatch ? stripTags(idMatch[1]).replace(/^http:\/\//i, 'https://') : '';
    let pdfRaw = pdfLinkMatch ? decodeHtmlEntities(pdfLinkMatch[1]).replace(/^http:\/\//i, 'https://') : '';
    if (!pdfRaw && landingRaw.includes('arxiv.org/abs/')) {
      pdfRaw = `${landingRaw.replace('/abs/', '/pdf/')}.pdf`;
    }
    const candidate = normalizeCandidate({
      title: titleMatch ? titleMatch[1] : '',
      description: summaryMatch ? summaryMatch[1] : '',
      landingUrl: landingRaw || pdfRaw,
      pdfUrl: pdfRaw || null,
      websiteName: 'arXiv',
      author: authorMatches.length ? `${authorMatches.slice(0, 3).join(', ')}${authorMatches.length > 3 ? ' et al.' : ''}` : null,
      publisher: 'arXiv (Cornell University)',
      publishedDate: publishedMatch ? stripTags(publishedMatch[1]).slice(0, 10) : null,
      sourceProvider: 'arXiv',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'arXiv', kind: 'supplementary', executedQuery: query, items };
}

async function searchInternetArchive(
  query: string,
  page: number,
  pdfOnly: boolean,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const safeTerm = query.replace(/["'()]/g, ' ').replace(/\s+/g, ' ').trim();
  const formatClause = pdfOnly ? ' AND format:"Text PDF"' : '';
  const q = `(${safeTerm}) AND mediatype:texts${formatClause}`;
  const url =
    `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}` +
    `&fl[]=identifier&fl[]=title&fl[]=description&fl[]=creator&fl[]=publisher&fl[]=date&fl[]=item_size&fl[]=downloads` +
    `&sort[]=downloads+desc&rows=10&page=${Math.max(1, page)}&output=json`;

  const { ok, status, data } = await fetchJsonWithTimeout(url, {}, fetchImpl);
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'Internet Archive', kind: 'supplementary', executedQuery: query, items: [], error: `Internet Archive returned HTTP ${status}.` };
  }
  const docs = (data as { response?: { docs?: Array<Record<string, unknown>> } }).response?.docs;
  const items: ResourceResult[] = [];
  for (const d of Array.isArray(docs) ? docs : []) {
    const id = String(d.identifier || '').trim();
    if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) continue;
    const rawDesc = Array.isArray(d.description) ? d.description.join(' ') : String(d.description || '');
    const rawCreator = Array.isArray(d.creator) ? d.creator.slice(0, 3).join(', ') : typeof d.creator === 'string' ? d.creator : null;
    const rawPublisher = Array.isArray(d.publisher) ? String(d.publisher[0] || '') : typeof d.publisher === 'string' ? d.publisher : null;
    const dateStr = typeof d.date === 'string' ? d.date.slice(0, 10) : null;
    const landingUrl = `https://archive.org/details/${encodeURIComponent(id)}`;
    // Keep format as 'Web Page' until a real PDF file is resolved and verified from /metadata/<id>
    const candidate = normalizeCandidate({
      title: Array.isArray(d.title) ? String(d.title[0] || id) : String(d.title || id),
      description: rawDesc || 'Open-access book, notes, or document hosted on Internet Archive.',
      landingUrl,
      pdfUrl: null,
      websiteName: 'Internet Archive',
      author: rawCreator,
      publisher: rawPublisher || 'Internet Archive',
      publishedDate: dateStr,
      sourceProvider: 'Internet Archive',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'Internet Archive', kind: 'supplementary', executedQuery: query, items };
}

async function searchDoaj(
  query: string,
  page: number,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const url = `https://doaj.org/api/search/articles/${encodeURIComponent(query)}?page=${Math.max(1, page)}&pageSize=8`;
  const { ok, status, data } = await fetchJsonWithTimeout(url, {}, fetchImpl);
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'DOAJ', kind: 'supplementary', executedQuery: query, items: [], error: `DOAJ returned HTTP ${status}.` };
  }
  const results = (data as { results?: Array<Record<string, unknown>> }).results;
  const items: ResourceResult[] = [];
  for (const row of Array.isArray(results) ? results : []) {
    const bib = (row.bibjson && typeof row.bibjson === 'object' ? row.bibjson : {}) as Record<string, unknown>;
    const links = Array.isArray(bib.link) ? (bib.link as Array<Record<string, unknown>>) : [];
    const fulltext = links.find((l) => String(l.type || '').toLowerCase() === 'fulltext' && typeof l.url === 'string');
    const pdfLink = links.find(
      (l) => typeof l.url === 'string' && (/\.pdf(?:[?#]|$)/i.test(l.url) || String(l.content_type || '').toLowerCase().includes('pdf')),
    );
    const landingUrl = typeof fulltext?.url === 'string' ? fulltext.url : typeof pdfLink?.url === 'string' ? pdfLink.url : '';
    if (!landingUrl) continue;
    const authors = Array.isArray(bib.author)
      ? (bib.author as Array<{ name?: string }>).slice(0, 3).map((a) => a?.name).filter(Boolean)
      : [];
    const journal = (bib.journal && typeof bib.journal === 'object' ? bib.journal : {}) as Record<string, unknown>;
    const candidate = normalizeCandidate({
      title: String(bib.title || ''),
      description: String(bib.abstract || ''),
      landingUrl,
      pdfUrl: typeof pdfLink?.url === 'string' ? pdfLink.url : null,
      author: authors.length ? authors.join(', ') : null,
      publisher: typeof journal.title === 'string' ? journal.title : typeof journal.publisher === 'string' ? journal.publisher : null,
      publishedDate: typeof bib.year === 'string' || typeof bib.year === 'number' ? String(bib.year) : null,
      sourceProvider: 'DOAJ',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'DOAJ', kind: 'supplementary', executedQuery: query, items };
}

async function searchZenodo(
  query: string,
  page: number,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const url = `https://zenodo.org/api/records?q=${encodeURIComponent(query)}&size=10&page=${Math.max(1, page)}&sort=bestmatch`;
  const { ok, status, data } = await fetchJsonWithTimeout(url, {}, fetchImpl);
  if (status === 429) {
    return { provider: 'Zenodo', kind: 'supplementary', executedQuery: query, items: [], rateLimited: true, error: 'Zenodo rate limit reached.' };
  }
  if (!ok || !data || typeof data !== 'object') {
    return { provider: 'Zenodo', kind: 'supplementary', executedQuery: query, items: [], error: `Zenodo returned HTTP ${status}.` };
  }
  const hits = (data as { hits?: { hits?: Array<Record<string, unknown>> } }).hits?.hits;
  const items: ResourceResult[] = [];
  for (const h of Array.isArray(hits) ? hits : []) {
    const meta = (h.metadata && typeof h.metadata === 'object' ? h.metadata : {}) as Record<string, unknown>;
    const files = Array.isArray(h.files) ? (h.files as Array<Record<string, unknown>>) : [];
    const pdfFile = files.find((f) => typeof f.key === 'string' && /\.pdf$/i.test(f.key));
    const fileLinks = (pdfFile?.links && typeof pdfFile.links === 'object' ? pdfFile.links : {}) as Record<string, unknown>;
    const directPdf = typeof fileLinks.self === 'string' ? fileLinks.self : null;
    const links = (h.links && typeof h.links === 'object' ? h.links : {}) as Record<string, unknown>;
    const landingUrl =
      (typeof links.self_html === 'string' && links.self_html) ||
      (typeof links.html === 'string' && links.html) ||
      (typeof h.doi_url === 'string' && h.doi_url) ||
      (typeof h.id === 'number' || typeof h.id === 'string' ? `https://zenodo.org/records/${h.id}` : '');
    if (!landingUrl && !directPdf) continue;

    const creators = Array.isArray(meta.creators)
      ? (meta.creators as Array<{ name?: string }>).slice(0, 3).map((c) => c?.name).filter(Boolean)
      : [];
    const rawSize = Number(pdfFile?.size);
    const candidate = normalizeCandidate({
      title: String(meta.title || pdfFile?.key || ''),
      description: String(meta.description || 'Open-access educational or research record hosted on Zenodo.'),
      landingUrl: landingUrl || directPdf || '',
      pdfUrl: directPdf,
      websiteName: 'Zenodo',
      author: creators.length ? creators.join(', ') : null,
      publisher: 'Zenodo',
      publishedDate: typeof meta.publication_date === 'string' ? meta.publication_date.slice(0, 10) : null,
      sizeBytes: Number.isFinite(rawSize) && rawSize > 0 ? rawSize : null,
      sourceProvider: 'Zenodo',
    });
    if (candidate) items.push(candidate);
  }
  return { provider: 'Zenodo', kind: 'supplementary', executedQuery: query, items };
}

async function searchVtuOfficial(
  query: string,
  plan: ExpandedQueryPlan,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const term = plan.subjectCodes[0] || query;
  const searchUrl = `https://vtu.ac.in/wp-json/wp/v2/search?search=${encodeURIComponent(term)}&per_page=8`;
  const { ok, status, data } = await fetchJsonWithTimeout(searchUrl, {}, fetchImpl);
  if (!ok || !Array.isArray(data)) {
    return { provider: 'VTU Official Portal', kind: 'supplementary', executedQuery: term, items: [], error: `VTU Official Portal returned HTTP ${status}.` };
  }

  const items: ResourceResult[] = [];
  const matchTerms = [...plan.subjectCodes, ...plan.coreTokens].map((t) => t.toLowerCase()).filter((t) => t.length >= 2);
  const topHits = data.slice(0, 2) as Array<Record<string, unknown>>;

  // Inspect top matching official VTU WP pages/posts for direct matching PDF files (e.g., /pdf/QP/BCS503.pdf)
  for (const hit of topHits) {
    const id = Number(hit.id);
    const subtype = String(hit.subtype || 'page') === 'post' ? 'posts' : 'pages';
    const pageTitle = stripTags(String(hit.title || 'VTU Official Page'));
    const pageUrl = sanitizeHttpUrlOrNull(hit.url);
    if (!pageUrl) continue;

    let extractedCount = 0;
    if (Number.isInteger(id) && id > 0) {
      const detailUrl = `https://vtu.ac.in/wp-json/wp/v2/${subtype}/${id}`;
      try {
        const detail = await fetchJsonWithTimeout(detailUrl, {}, fetchImpl);
        if (detail.ok && detail.data && typeof detail.data === 'object') {
          const d = detail.data as {
            content?: { rendered?: string };
            modified?: string;
            date?: string;
            title?: { rendered?: string };
          };
          const html = String(d.content?.rendered || '');
          const pubDate = String(d.modified || d.date || '').slice(0, 10) || null;
          const seenPdf = new Set<string>();
          for (const m of html.matchAll(/<a[^>]+href=["']([^"']+\.pdf(?:[?#][^"']*)?)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
            const rawHref = decodeHtmlEntities(m[1].trim());
            const anchorText = stripTags(m[2]);
            let absUrl: string;
            try {
              absUrl = new URL(rawHref, pageUrl).toString();
            } catch {
              continue;
            }
            const safePdf = sanitizeHttpUrlOrNull(absUrl);
            if (!safePdf || seenPdf.has(safePdf)) continue;
            const hay = `${safePdf} ${anchorText}`.toLowerCase();
            const isMatch =
              plan.subjectCodes.length > 0
                ? plan.subjectCodes.some((c) => matchesSubjectCode(c, hay))
                : matchTerms.some((t) => hay.includes(t));
            if (!isMatch) continue;
            seenPdf.add(safePdf);
            extractedCount += 1;
            const fileName = safePdf.split('/').pop()?.replace(/\.pdf(?:[?#].*)?$/i, '') || anchorText || term;
            const isQp = /\/qp\/|question/i.test(`${safePdf} ${pageTitle}`);
            const isSyl = /syl|syllabus/i.test(`${safePdf} ${pageTitle}`);
            const labelKind = isQp ? 'Official Model Question Paper' : isSyl ? 'Official Syllabus PDF' : 'Official Document PDF';
            const cleanTitle = `${term.toUpperCase()} — ${labelKind} (${fileName})`;
            const candidate = normalizeCandidate({
              title: cleanTitle,
              description: `Official VTU PDF linked from "${pageTitle}" on vtu.ac.in.`,
              landingUrl: pageUrl,
              pdfUrl: safePdf,
              websiteName: 'Visvesvaraya Technological University (VTU)',
              publisher: 'Visvesvaraya Technological University',
              publishedDate: pubDate,
              sourceProvider: 'VTU Official Portal',
            });
            if (candidate) items.push(candidate);
            if (extractedCount >= 4) break;
          }
        }
      } catch {
        /* fallback to adding landing page below */
      }
    }

    if (extractedCount === 0) {
      const candidate = normalizeCandidate({
        title: pageTitle,
        description: `Official Visvesvaraya Technological University (VTU) page matching "${term}".`,
        landingUrl: pageUrl,
        pdfUrl: /\.pdf(?:[?#]|$)/i.test(pageUrl) ? pageUrl : null,
        websiteName: 'Visvesvaraya Technological University (VTU)',
        publisher: 'Visvesvaraya Technological University',
        sourceProvider: 'VTU Official Portal',
      });
      if (candidate) items.push(candidate);
    }
  }

  return { provider: 'VTU Official Portal', kind: 'supplementary', executedQuery: term, items };
}

async function searchWpEduPortal(
  host: 'vtucircle.com' | 'vtupulse.com',
  providerName: 'VTU Circle' | 'VTU Pulse',
  query: string,
  fetchImpl: typeof fetch,
): Promise<ProviderSearchOutcome> {
  const url = `https://${host}/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=10`;
  const { ok, status, data } = await fetchJsonWithTimeout(url, {}, fetchImpl);
  if (!ok || !Array.isArray(data)) {
    return { provider: providerName, kind: 'supplementary', executedQuery: query, items: [], error: `${providerName} returned HTTP ${status}.` };
  }
  const items: ResourceResult[] = [];
  for (const row of data as Array<Record<string, unknown>>) {
    const rawUrl = sanitizeHttpUrlOrNull(row.url);
    const title = stripTags(String(row.title || ''));
    if (!rawUrl || !title || /^home$/i.test(title)) continue;
    const isDirectPdf = /\.pdf(?:[?#]|$)/i.test(rawUrl);
    const candidate = normalizeCandidate({
      title,
      description: `Third-party educational resource on ${providerName} (${host}). Open the page to view notes, papers, or embedded study material.`,
      landingUrl: rawUrl,
      pdfUrl: isDirectPdf ? rawUrl : null,
      websiteName: providerName,
      publisher: providerName,
      sourceProvider: providerName,
    });
    if (candidate) items.push(candidate);
  }
  return { provider: providerName, kind: 'supplementary', executedQuery: query, items };
}

/* --------------------- PDF Verification & Discovery --------------------- */

export interface VerifyOutcome {
  url: string;
  pdfUrl: string | null;
  pdfStatus: PdfStatus;
  pdfStatusLabel: string;
  contentType: string | null;
  sizeBytes: number | null;
  verifiedAt: number;
  statusDetail: string | null;
}

function extractPdfLinksFromHtml(html: string, baseUrl: string, queryHints: string[] = []): string[] {
  const scored = new Map<string, number>();
  const hints = queryHints.map((h) => h.toLowerCase()).filter((h) => h.length >= 2);
  const add = (raw: string, baseScore: number, context = '') => {
    try {
      const abs = new URL(decodeHtmlEntities(raw.trim()), baseUrl).toString();
      const safe = sanitizeHttpUrlOrNull(abs);
      if (!safe) return;
      const hay = `${safe} ${context}`.toLowerCase();
      let bonus = 0;
      for (const h of hints) {
        if (hay.includes(h)) bonus += 12;
      }
      if (/\b(syllabus|notes|module|question|model)\b/i.test(hay)) bonus += 6;
      const next = baseScore + bonus;
      const prev = scored.get(safe);
      if (prev === undefined || next > prev) scored.set(safe, next);
    } catch {
      /* ignore malformed link */
    }
  };

  // High-signal academic meta tag used by DSpace, EPrints, OJS, arXiv, IEEE, etc.
  for (const m of html.matchAll(/<meta[^>]+name=["']citation_pdf_url["'][^>]+content=["']([^"']+)["']/gi)) {
    add(m[1], 100, 'citation_pdf_url');
  }
  for (const m of html.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_pdf_url["']/gi)) {
    add(m[1], 100, 'citation_pdf_url');
  }
  // Alternate PDF links
  for (const m of html.matchAll(/<link[^>]+type=["']application\/pdf["'][^>]+href=["']([^"']+)["']/gi)) {
    add(m[1], 90, 'link_pdf');
  }
  // Embedded PDF viewers on university/syllabus landing pages
  for (const m of html.matchAll(/<(?:iframe|embed|object)[^>]+(?:src|data)=["']([^"']+\.pdf(?:[?#][^"']*)?)["']/gi)) {
    add(m[1], 80, 'embedded_pdf');
  }
  // Anchor hrefs ending in .pdf or containing PDF download endpoints / relevant labels
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1];
    const label = stripTags(m[2]).toLowerCase();
    const looksDirectPdf = /\.pdf(?:[?#]|$)/i.test(href) || /\/wp-content\/uploads\/.*\.pdf|bitstream\/.*\.pdf/i.test(href);
    const looksPdfEndpoint = /\/pdf\/|\/download\?.*pdf/i.test(href);
    const looksPdfLabel = label.includes('download pdf') || label.includes('view pdf') || label === 'pdf';
    if (looksDirectPdf) {
      add(href, 70, label);
    } else if (looksPdfEndpoint || looksPdfLabel) {
      add(href, 55, label);
    }
    if (scored.size >= 24) break;
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([u]) => u);
}

async function resolveInternetArchivePdf(
  landingUrl: string,
  fetchImpl: typeof fetch,
  dnsLookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
): Promise<{ pdfUrl: string; sizeBytes: number | null } | null> {
  const m = landingUrl.match(/archive\.org\/details\/([a-zA-Z0-9._-]+)/i);
  if (!m) return null;
  const id = m[1];
  const metaUrl = `https://archive.org/metadata/${encodeURIComponent(id)}`;
  try {
    const { response } = await safeFetchFollowingRedirects(metaUrl, { method: 'GET' }, VERIFY_TIMEOUT_MS, fetchImpl, dnsLookupFn);
    if (!response.ok) return null;
    const data = (await response.json()) as { files?: Array<{ name?: string; format?: string; size?: string | number }> };
    const files = Array.isArray(data.files) ? data.files : [];
    const pdfFile =
      files.find((f) => typeof f.name === 'string' && /\.pdf$/i.test(f.name) && String(f.format || '').toLowerCase().includes('text pdf')) ||
      files.find((f) => typeof f.name === 'string' && /\.pdf$/i.test(f.name));
    if (!pdfFile?.name) return null;
    const encodedPath = pdfFile.name.split('/').map(encodeURIComponent).join('/');
    const parsedSize = Number(pdfFile.size);
    return {
      pdfUrl: `https://archive.org/download/${encodeURIComponent(id)}/${encodedPath}`,
      sizeBytes: Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null,
    };
  } catch {
    return null;
  }
}

async function probeDirectPdf(
  targetUrl: string,
  fetchImpl: typeof fetch,
  dnsLookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
): Promise<{
  isPdf: boolean;
  isHtml: boolean;
  blocked: boolean;
  finalUrl: string;
  contentType: string | null;
  sizeBytes: number | null;
  htmlSnippet: string;
  statusDetail: string | null;
}> {
  let contentType: string | null = null;
  let sizeBytes: number | null = null;

  // Attempt lightweight Range GET first so we verify actual %PDF- magic bytes cleanly; fallback if host rejects Range (HTTP 416)
  try {
    let { response, finalUrl } = await safeFetchFollowingRedirects(
      targetUrl,
      { method: 'GET', headers: { Range: 'bytes=0-1023', Accept: 'application/pdf,text/html;q=0.8,*/*;q=0.5' } },
      VERIFY_TIMEOUT_MS,
      fetchImpl,
      dnsLookupFn,
    );
    if (response.status === 416) {
      response.body?.cancel().catch(() => {});
      const retry = await safeFetchFollowingRedirects(
        targetUrl,
        { method: 'GET', headers: { Accept: 'application/pdf,text/html;q=0.8,*/*;q=0.5' } },
        VERIFY_TIMEOUT_MS,
        fetchImpl,
        dnsLookupFn,
      );
      response = retry.response;
      finalUrl = retry.finalUrl;
    }
    contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || null;
    const contentRange = response.headers.get('content-range');
    const contentLength = response.headers.get('content-length');
    if (contentRange) {
      const m = contentRange.match(/\/(\d+)$/);
      if (m) sizeBytes = Number(m[1]);
    } else if (contentLength && response.status === 200) {
      const n = Number(contentLength);
      if (Number.isFinite(n) && n > 0) sizeBytes = n;
    }

    if (response.status === 401 || response.status === 403 || response.status === 402 || response.status === 451) {
      response.body?.cancel().catch(() => {});
      return {
        isPdf: false,
        isHtml: false,
        blocked: true,
        finalUrl,
        contentType,
        sizeBytes: null,
        htmlSnippet: '',
        statusDetail:
          response.status === 401 || response.status === 402
            ? 'This document requires a login or subscription on the source website.'
            : 'The source website blocked automated PDF verification. You can still visit the website directly.',
      };
    }

    if (response.status === 404 || response.status === 410) {
      response.body?.cancel().catch(() => {});
      return {
        isPdf: false,
        isHtml: false,
        blocked: false,
        finalUrl,
        contentType,
        sizeBytes: null,
        htmlSnippet: '',
        statusDetail: 'This document link appears to be broken or removed (HTTP 404/410).',
      };
    }

    if (response.status >= 400) {
      response.body?.cancel().catch(() => {});
      return {
        isPdf: false,
        isHtml: false,
        blocked: false,
        finalUrl,
        contentType,
        sizeBytes: null,
        htmlSnippet: '',
        statusDetail: `The source website responded with HTTP ${response.status}.`,
      };
    }

    // Read up to 1024 bytes for magic-byte PDF verification, or up to MAX_HTML_SNIFF_BYTES for HTML landing pages
    const isHtml = Boolean(contentType && (contentType.includes('text/html') || contentType.includes('application/xhtml')));
    const cap = isHtml ? MAX_HTML_SNIFF_BYTES : 2048;
    const { bytes } = await readStreamUpTo(response, cap);
    if (isPdfMagicBytes(bytes)) {
      return { isPdf: true, isHtml: false, blocked: false, finalUrl, contentType: 'application/pdf', sizeBytes, htmlSnippet: '', statusDetail: null };
    }
    const textSnippet = isHtml ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : '';
    return {
      isPdf: false,
      isHtml,
      blocked: false,
      finalUrl,
      contentType,
      sizeBytes,
      htmlSnippet: textSnippet,
      statusDetail: isHtml ? null : 'The remote file did not contain valid PDF header bytes.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      isPdf: false,
      isHtml: false,
      blocked: false,
      finalUrl: targetUrl,
      contentType: null,
      sizeBytes: null,
      htmlSnippet: '',
      statusDetail: err instanceof Error && err.name === 'AbortError' ? 'Verification timed out waiting for the host website.' : msg,
    };
  }
}

export async function verifyPdfResource(
  input: { url: string; landingUrl?: string | null; queryHints?: string[] },
  options?: ResourceGetterOptions,
): Promise<VerifyOutcome> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const dnsLookupFn = options?.dnsLookup ?? defaultDnsLookup;
  const maxPdfBytes = options?.maxPdfBytes ?? DEFAULT_MAX_PDF_BYTES;
  const rawUrl = String(input.url || '').trim();
  const landingUrl = sanitizeHttpUrlOrNull(input.landingUrl ?? null) || rawUrl;
  const queryHints = Array.isArray(input.queryHints) ? input.queryHints : [];

  const cacheKey = `${rawUrl}|${landingUrl}|${queryHints.join(',')}`;
  if (!options?.skipCache) {
    const hit = verifyCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.payload;
  }

  const saveOutcome = (out: VerifyOutcome) => {
    if (!options?.skipCache) {
      if (verifyCache.size >= 250) {
        const oldest = verifyCache.keys().next().value;
        if (oldest) verifyCache.delete(oldest);
      }
      verifyCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload: out });
    }
    return out;
  };

  const sizeLimitNote = (sizeBytes: number | null) =>
    sizeBytes && sizeBytes > maxPdfBytes
      ? `PDF exceeds the ${Math.round(maxPdfBytes / (1024 * 1024))} MB in-app proxy limit. Use "Visit Website" to open or download it directly.`
      : null;

  try {
    await validateSafeExternalUrl(rawUrl, dnsLookupFn);
  } catch (err) {
    return saveOutcome({
      url: rawUrl,
      pdfUrl: null,
      pdfStatus: 'blocked',
      pdfStatusLabel: statusLabelFor('blocked'),
      contentType: null,
      sizeBytes: null,
      verifiedAt: Date.now(),
      statusDetail: err instanceof Error ? err.message : 'URL validation failed.',
    });
  }

  // Special open-access handling: resolve real PDF file from Internet Archive metadata
  if (/archive\.org\/details\//i.test(rawUrl) || /archive\.org\/details\//i.test(landingUrl)) {
    const resolved = await resolveInternetArchivePdf(landingUrl, fetchImpl, dnsLookupFn);
    if (resolved) {
      const probed = await probeDirectPdf(resolved.pdfUrl, fetchImpl, dnsLookupFn);
      if (probed.isPdf) {
        const sizeBytes = probed.sizeBytes || resolved.sizeBytes;
        return saveOutcome({
          url: rawUrl,
          pdfUrl: probed.finalUrl,
          pdfStatus: 'verified',
          pdfStatusLabel: statusLabelFor('verified'),
          contentType: 'application/pdf',
          sizeBytes,
          verifiedAt: Date.now(),
          statusDetail: sizeLimitNote(sizeBytes),
        });
      }
    }
  }

  // Step 1: Probe candidate URL directly
  const first = await probeDirectPdf(rawUrl, fetchImpl, dnsLookupFn);
  if (first.isPdf) {
    return saveOutcome({
      url: rawUrl,
      pdfUrl: first.finalUrl,
      pdfStatus: 'verified',
      pdfStatusLabel: statusLabelFor('verified'),
      contentType: 'application/pdf',
      sizeBytes: first.sizeBytes,
      verifiedAt: Date.now(),
      statusDetail: sizeLimitNote(first.sizeBytes),
    });
  }

  // Step 2: If URL was a legitimate HTML landing page, check citation_pdf_url / embedded / ranked PDF links
  if (first.isHtml && first.htmlSnippet) {
    const candidates = extractPdfLinksFromHtml(first.htmlSnippet, first.finalUrl, queryHints).slice(0, 4);
    for (const candidate of candidates) {
      const probe = await probeDirectPdf(candidate, fetchImpl, dnsLookupFn);
      if (probe.isPdf) {
        return saveOutcome({
          url: rawUrl,
          pdfUrl: probe.finalUrl,
          pdfStatus: 'landing_pdf_found',
          pdfStatusLabel: statusLabelFor('landing_pdf_found'),
          contentType: 'application/pdf',
          sizeBytes: probe.sizeBytes,
          verifiedAt: Date.now(),
          statusDetail: sizeLimitNote(probe.sizeBytes) || 'Discovered verified PDF on the source landing page.',
        });
      }
    }
  }

  if (first.blocked) {
    return saveOutcome({
      url: rawUrl,
      pdfUrl: null,
      pdfStatus: 'blocked',
      pdfStatusLabel: statusLabelFor('blocked'),
      contentType: first.contentType,
      sizeBytes: null,
      verifiedAt: Date.now(),
      statusDetail: first.statusDetail,
    });
  }

  return saveOutcome({
    url: rawUrl,
    pdfUrl: null,
    pdfStatus: 'unavailable',
    pdfStatusLabel: statusLabelFor('unavailable'),
    contentType: first.contentType,
    sizeBytes: null,
    verifiedAt: Date.now(),
    statusDetail: first.statusDetail || 'No directly downloadable PDF could be confirmed at this link.',
  });
}

/* ----------------------------- Rate Limiting ----------------------------- */

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const prev = rateBuckets.get(clientKey) || [];
  const fresh = prev.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (fresh.length >= RATE_LIMIT_MAX_SEARCH) {
    rateBuckets.set(clientKey, fresh);
    return false;
  }
  fresh.push(now);
  rateBuckets.set(clientKey, fresh);
  return true;
}

/* ----------------------------- Express Router ----------------------------- */

export function createResourceGetterRouter(options?: ResourceGetterOptions): Router {
  const router = express.Router();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const dnsLookupFn = options?.dnsLookup ?? defaultDnsLookup;
  const maxPdfBytes = options?.maxPdfBytes ?? DEFAULT_MAX_PDF_BYTES;

  router.get('/config', (_req: Request, res: Response) => {
    res.json(getSearchConfigStatus());
  });

  router.post('/search', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'local';
    if (!checkRateLimit(clientIp)) {
      res.status(429).json({ detail: 'Too many searches in a short time. Please wait a minute and try again.' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawQuery = String(body.query ?? '').replace(/\s+/g, ' ').trim();
    if (rawQuery.length < 2) {
      res.status(400).json({ detail: 'Please enter a search topic or keyword (at least 2 characters).' });
      return;
    }
    if (rawQuery.length > 180) {
      res.status(400).json({ detail: 'Search query is too long (maximum 180 characters).' });
      return;
    }

    const page = Math.max(1, Math.min(10, Math.round(Number(body.page) || 1)));
    const pdfOnly = body.pdfOnly !== false;
    const rawScope = String(body.scope || 'all');
    const scope: SearchScope = ['all', 'academic', 'gov_edu', 'textbooks'].includes(rawScope) ? (rawScope as SearchScope) : 'all';

    const cacheKey = `${rawQuery.toLowerCase()}|p${page}|pdf:${pdfOnly}|s:${scope}`;
    if (!options?.skipCache) {
      const hit = searchCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json({ ...(hit.payload as Record<string, unknown>), cached: true });
        return;
      }
    }

    const cfg = getSearchConfigStatus();
    const plan = expandSearchQueries(rawQuery, scope, pdfOnly, page);
    const tasks: Array<Promise<ProviderSearchOutcome>> = [];

    // 1. Primary general-web search (Brave / Serper / Tavily) using expanded queries
    if (cfg.webSearchProvider === 'brave') {
      for (const qText of plan.webQueries) {
        tasks.push(searchBrave(qText, page > 1 && plan.allExpanded.length <= 4 ? page : 1, fetchImpl));
      }
    } else if (cfg.webSearchProvider === 'serper') {
      for (const qText of plan.webQueries) {
        tasks.push(searchSerper(qText, page > 1 && plan.allExpanded.length <= 4 ? page : 1, fetchImpl));
      }
    } else if (cfg.webSearchProvider === 'tavily') {
      for (const qText of plan.webQueries) {
        tasks.push(searchTavily(qText, fetchImpl));
      }
    }

    // 2. Supplementary open-access repositories + official/third-party public REST APIs
    const runSupplementary = !cfg.webSearchConfigured || plan.intent !== 'subject_code' || page === 1;
    if (runSupplementary) {
      if (plan.hasVtuContext && page === 1) {
        tasks.push(searchVtuOfficial(plan.supplementaryQuery, plan, fetchImpl));
      }
      if ((plan.hasVtuContext || plan.intent === 'syllabus_notes') && page === 1 && scope !== 'gov_edu') {
        const portalQuery = plan.subjectCodes[0] || rawQuery;
        if (plan.hasVtuContext || /\b(operating systems?|machine learning|data structures?|algorithms?|computer networks?|dbms|database)\b/i.test(rawQuery)) {
          tasks.push(searchWpEduPortal('vtucircle.com', 'VTU Circle', portalQuery, fetchImpl));
          tasks.push(searchWpEduPortal('vtupulse.com', 'VTU Pulse', portalQuery, fetchImpl));
        }
      }
      tasks.push(searchZenodo(plan.subjectCodes[0] || plan.supplementaryQuery, page, fetchImpl));
      tasks.push(searchOpenAlex(plan.supplementaryQuery, page, pdfOnly, fetchImpl));
      if (scope !== 'gov_edu') {
        tasks.push(searchArxiv(plan.supplementaryQuery, page, fetchImpl));
      }
      tasks.push(searchInternetArchive(plan.supplementaryQuery, page, pdfOnly, fetchImpl));
      if (scope !== 'textbooks') {
        tasks.push(searchDoaj(plan.supplementaryQuery, page, fetchImpl));
      }
    }

    const settled = await Promise.allSettled(tasks);
    const providerWarnings: string[] = [];
    const executedQueries: Array<{ provider: string; query: string }> = [];
    const providerStatsMap = new Map<
      string,
      { provider: string; kind: 'web' | 'supplementary'; queriesRun: number; rawCount: number; keptCount: number; error?: string; rateLimited?: boolean }
    >();
    const activeSourcesSet = new Set<string>();
    let anyRateLimited = false;
    const rawItems: ResourceResult[] = [];

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        const val = outcome.value;
        executedQueries.push({ provider: val.provider, query: val.executedQuery });
        const stat = providerStatsMap.get(val.provider) || {
          provider: val.provider,
          kind: val.kind,
          queriesRun: 0,
          rawCount: 0,
          keptCount: 0,
        };
        stat.queriesRun += 1;
        stat.rawCount += val.items.length;
        if (val.rateLimited) {
          stat.rateLimited = true;
          anyRateLimited = true;
        }
        if (val.error) {
          stat.error = val.error;
          if (!providerWarnings.includes(val.error)) providerWarnings.push(val.error);
        }
        providerStatsMap.set(val.provider, stat);
        if (val.items.length > 0) activeSourcesSet.add(val.provider);
        rawItems.push(...val.items);
      } else {
        const msg = outcome.reason instanceof Error ? outcome.reason.message : 'One search source timed out.';
        if (!providerWarnings.includes(msg)) providerWarnings.push(msg);
      }
    }

    // Deduplicate by normalized URL and normalized title (preferring higher-authority/PDF-ready entry when colliding)
    const seenUrls = new Set<string>();
    const seenTitles = new Set<string>();
    const deduped: ResourceResult[] = [];
    let duplicatesRemoved = 0;

    // Sort lightly so official / web / direct PDF candidates win deduplication ties
    const preSorted = [...rawItems].sort((a, b) => {
      const aPri = (a.isOfficial ? 20 : 0) + (a.pdfUrl ? 8 : 0) + (a.sourceProvider.includes('Web Search') ? 6 : 0);
      const bPri = (b.isOfficial ? 20 : 0) + (b.pdfUrl ? 8 : 0) + (b.sourceProvider.includes('Web Search') ? 6 : 0);
      return bPri - aPri;
    });

    for (const item of preSorted) {
      const urlKey = normalizeUrlForDedup(item.pdfUrl || item.landingUrl);
      const titleKey = normalizeTitleForDedup(item.title);
      if (urlKey && seenUrls.has(urlKey)) {
        duplicatesRemoved += 1;
        continue;
      }
      if (titleKey && titleKey.length > 10 && seenTitles.has(titleKey)) {
        duplicatesRemoved += 1;
        continue;
      }
      if (urlKey) seenUrls.add(urlKey);
      if (titleKey && titleKey.length > 10) seenTitles.add(titleKey);
      deduped.push(item);
    }

    // Relevance filtering & domain-aware ranking
    const filteredMap = new Map<string, { reason: string; count: number; sampleTitles: string[] }>();
    const relevant: ResourceResult[] = [];
    for (const item of deduped) {
      const evalRes = evaluateRelevanceAndScore(item, plan, rawQuery);
      if (!evalRes.keep) {
        const key = evalRes.filterReason || 'Low relevance';
        const bucket = filteredMap.get(key) || { reason: key, count: 0, sampleTitles: [] };
        bucket.count += 1;
        if (bucket.sampleTitles.length < 3) bucket.sampleTitles.push(item.title);
        filteredMap.set(key, bucket);
        continue;
      }
      item.score = evalRes.score;
      item.rankReasons = evalRes.reasons;
      relevant.push(item);
      const pStat = providerStatsMap.get(item.sourceProvider);
      if (pStat) pStat.keptCount += 1;
    }

    relevant.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

    const results = relevant.slice(0, 24);
    const allFailed = rawItems.length === 0 && providerWarnings.length >= tasks.length && tasks.length > 0;

    if (allFailed) {
      res.status(anyRateLimited ? 429 : 502).json({
        detail: anyRateLimited
          ? 'Search providers are temporarily rate-limited. Please try again shortly.'
          : 'Could not reach online search providers right now. Check your internet connection and try again.',
        providerWarnings,
      });
      return;
    }

    // Fast verification pass focusing on direct PDF candidates, official university pages, and open repositories
    const queryHints = [...plan.subjectCodes, ...plan.coreTokens].slice(0, 6);
    const toVerify = [...results]
      .filter((item) =>
        Boolean(item.pdfUrl) ||
        /(archive\.org|doi\.org|vtu\.ac\.in|zenodo\.org|arxiv\.org|\.edu$|\.ac\.in$|\.gov\.in$|\.nic\.in$)/i.test(item.domain) ||
        item.isOfficial,
      )
      .sort((a, b) => {
        const aDirect = a.pdfUrl ? 20 : a.isOfficial ? 15 : 10;
        const bDirect = b.pdfUrl ? 20 : b.isOfficial ? 15 : 10;
        return bDirect - aDirect || b.score - a.score;
      })
      .slice(0, 10);
    const verifiedOutcomes = await Promise.allSettled(
      toVerify.map((item) =>
        verifyPdfResource({ url: item.pdfUrl || item.landingUrl, landingUrl: item.landingUrl, queryHints }, options),
      ),
    );
    verifiedOutcomes.forEach((v, idx) => {
      if (v.status !== 'fulfilled') return;
      const out = v.value;
      const target = toVerify[idx];
      target.pdfUrl = out.pdfUrl;
      target.pdfStatus = out.pdfStatus;
      target.pdfStatusLabel = out.pdfStatusLabel;
      target.sizeBytes = out.sizeBytes ?? target.sizeBytes;
      target.statusDetail = out.statusDetail;
      if (out.pdfUrl) {
        target.format = 'PDF';
        target.importedCheckKey = makeImportKey(out.pdfUrl, target.title);
      } else {
        target.format = 'Web Page';
      }
    });

    // Re-score after verification so verified PDFs surface cleanly while staying relevance-ordered
    for (const item of results) {
      const re = evaluateRelevanceAndScore(item, plan, rawQuery);
      item.score = re.score;
      item.rankReasons = re.reasons;
    }
    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

    const diagnostics: SearchDiagnostics = {
      searchMode: cfg.searchMode,
      queryIntent: plan.intent,
      subjectCodes: plan.subjectCodes,
      coreTokens: plan.coreTokens,
      expandedQueries: plan.allExpanded,
      executedQueries,
      providerStats: [...providerStatsMap.values()],
      rawTotal: rawItems.length,
      duplicatesRemoved,
      filteredOut: [...filteredMap.values()],
      topRankSummary: results.slice(0, 6).map((r) => ({
        title: r.title,
        domain: r.domain,
        score: r.score,
        classification: r.sourceClassification,
        isOfficial: r.isOfficial,
        reasons: r.rankReasons,
      })),
    };

    const payload = {
      query: rawQuery,
      page,
      pdfOnly,
      scope,
      searchMode: cfg.searchMode,
      limitedModeNotice: cfg.limitedModeNotice,
      results,
      totalFound: relevant.length,
      hasMore: (rawItems.length >= 10 || (cfg.webSearchConfigured && page === 1 && plan.allExpanded.length > plan.webQueries.length)) && page < 10,
      activeSources: [...activeSourcesSet],
      webSearchConfigured: cfg.webSearchConfigured,
      webSearchProvider: cfg.webSearchProvider,
      providerWarnings: providerWarnings.slice(0, 4),
      diagnostics,
      cached: false,
    };

    if (!options?.skipCache && results.length > 0) {
      if (searchCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = searchCache.keys().next().value;
        if (oldest) searchCache.delete(oldest);
      }
      searchCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    }

    res.json(payload);
  });

  router.post('/verify', async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawUrl = String(body.url || '').trim();
    const landingUrl = typeof body.landingUrl === 'string' ? body.landingUrl.trim() : undefined;
    const queryHints = Array.isArray(body.queryHints)
      ? body.queryHints.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 6)
      : undefined;
    if (!rawUrl) {
      res.status(400).json({ detail: 'Please provide a URL to verify.' });
      return;
    }
    const outcome = await verifyPdfResource({ url: rawUrl, landingUrl, queryHints }, options);
    res.json(outcome);
  });

  router.get('/download', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const rawTitle = String(req.query.title || 'document.pdf');
    const mode = String(req.query.mode || 'attachment') === 'inline' ? 'inline' : 'attachment';

    if (!rawUrl) {
      res.status(400).json({ detail: 'Missing PDF URL.' });
      return;
    }

    try {
      const { response } = await safeFetchFollowingRedirects(
        rawUrl,
        { method: 'GET', headers: { Accept: 'application/pdf,*/*;q=0.5' } },
        DOWNLOAD_TIMEOUT_MS,
        fetchImpl,
        dnsLookupFn,
      );

      if (response.status === 401 || response.status === 402 || response.status === 403 || response.status === 451) {
        response.body?.cancel().catch(() => {});
        res.status(403).json({
          detail: 'The hosting website does not allow direct downloads. Please use "Visit Website" to access it directly.',
        });
        return;
      }

      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        res.status(response.status === 404 ? 404 : 502).json({
          detail: `Could not download PDF (source returned HTTP ${response.status}).`,
        });
        return;
      }

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > maxPdfBytes) {
        response.body?.cancel().catch(() => {});
        res.status(413).json({
          detail: `This PDF exceeds the ${Math.round(maxPdfBytes / (1024 * 1024))} MB limit. Open it directly from the source website instead.`,
        });
        return;
      }

      const { bytes, truncated } = await readStreamUpTo(response, maxPdfBytes);
      if (truncated) {
        res.status(413).json({
          detail: `This PDF exceeds the ${Math.round(maxPdfBytes / (1024 * 1024))} MB limit. Open it directly from the source website instead.`,
        });
        return;
      }

      if (!isPdfMagicBytes(bytes)) {
        res.status(422).json({
          detail: 'The link did not return a valid PDF document (it may be an HTML page or login wall). Use "Visit Website" instead.',
        });
        return;
      }

      const safeName = sanitizeFilename(rawTitle).replace(/"/g, '');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Content-Disposition', `${mode}; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(bytes));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Download failed.';
      const isBlocked = /blocked|restricted|private|loopback|protocol|credentials|ports/i.test(msg);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      res.status(isBlocked ? 400 : isTimeout ? 504 : 502).json({
        detail: isTimeout
          ? 'The download timed out waiting for the source website.'
          : msg || 'Failed to download the PDF from the source website.',
      });
    }
  });

  return router;
}
