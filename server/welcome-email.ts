// ---------------------------------------------------------------------------
// Secure transactional Welcome Email service for MINDORA AI.
// Delivers via Gmail SMTP (smtp.gmail.com:465, SSL/TLS) using Nodemailer
// and backend-only environment variables (GMAIL_USER, GMAIL_APP_PASSWORD).
//
// Security invariants:
// - Recipient address comes strictly from the verified Firebase ID token (never req.body).
// - All dynamic values interpolated into HTML email are strictly HTML-escaped.
// - CTA link uses process.env.APP_URL (or verified request origin), validated to http/https.
// - Duplicate delivery is blocked via in-flight lock, persistent uid/email-hash ledger,
//   and Firestore profile monotonic flag (welcomeEmailSent).
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type Router } from 'express';
import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import type { AuthenticatedRequest } from './firebase-auth.ts';

export type EmailProviderId = 'gmail-smtp';

export interface EmailConfig {
  provider: EmailProviderId;
  host: 'smtp.gmail.com';
  port: 465;
  secure: true;
  gmailUser: string;
  gmailAppPassword: string;
  fromName: string;
}

export interface WelcomeEmailTemplateInput {
  displayName: string;
  appUrl: string;
  authProvider?: string;
}

export interface LedgerEntry {
  uid: string;
  emailHash: string;
  provider: EmailProviderId;
  messageId: string | null;
  sentAt: string;
}

export interface SmtpTransportLike {
  sendMail: (mail: SendMailOptions) => Promise<{ messageId?: string | null }>;
  close?: () => void;
}

export interface WelcomeEmailRouterOptions {
  /** Override Nodemailer transporter creation for unit testing. */
  transporterFactory?: (config: EmailConfig, timeoutMs: number) => SmtpTransportLike;
  /** Override env config resolver for unit testing. */
  resolveConfig?: () => EmailConfig | null;
  /** Override persistent ledger file path (defaults to data/welcome-emails.json). */
  ledgerPath?: string;
  /** Disable file persistence (useful for isolated unit tests). */
  disableFileLedger?: boolean;
  /** Override timeout in ms for SMTP connection/send operations. */
  timeoutMs?: number;
}

const DEFAULT_FROM_NAME = 'MINDORA AI';
const GMAIL_SMTP_HOST = 'smtp.gmail.com' as const;
const GMAIL_SMTP_PORT = 465 as const;
const EMAIL_SMTP_TIMEOUT_MS = 15_000;

function stripHeaderControls(value: string): string {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').trim();
}

export function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hashEmail(email: string): string {
  return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
}

export function isValidEmailAddress(email: string): boolean {
  const clean = String(email || '').trim();
  if (clean.length < 3 || clean.length > 254) return false;
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(clean);
}

/**
 * Validates and normalizes the MINDORA AI app URL from environment configuration
 * (or the incoming request origin as a fallback). Never invents external domains.
 */
export function resolveAppUrl(req?: Request): string {
  const candidates: string[] = [];
  const envUrl = String(process.env.APP_URL || '').trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    candidates.push(envUrl);
  }
  if (req) {
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = fwdProto === 'https' || fwdProto === 'http' ? fwdProto : req.protocol === 'https' ? 'https' : 'http';
    const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const host = fwdHost || String(req.headers.host || '').trim();
    if (host && /^[a-zA-Z0-9.:-]+$/.test(host)) {
      candidates.push(`${proto}://${host}`);
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.hash = '';
        parsed.search = '';
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      /* try next candidate */
    }
  }
  return '';
}

export function resolveEmailConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EmailConfig | null {
  const gmailUser = stripHeaderControls(String(env.GMAIL_USER || '').trim()).toLowerCase();
  // Google displays App Passwords in 4-character groups separated by spaces; strip whitespace safely.
  const gmailAppPassword = String(env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const fromName = stripHeaderControls(String(env.EMAIL_FROM_NAME || DEFAULT_FROM_NAME).trim()) || DEFAULT_FROM_NAME;

  if (!gmailUser || !isValidEmailAddress(gmailUser) || !gmailAppPassword) {
    return null;
  }

  return {
    provider: 'gmail-smtp',
    host: GMAIL_SMTP_HOST,
    port: GMAIL_SMTP_PORT,
    secure: true,
    gmailUser,
    gmailAppPassword,
    fromName,
  };
}

export function buildWelcomeEmailContent({ displayName, appUrl }: WelcomeEmailTemplateInput): {
  subject: string;
  html: string;
  text: string;
} {
  const rawName = stripHeaderControls(displayName).slice(0, 80);
  const greetingName = rawName || 'Learner';
  const safeName = escapeHtml(greetingName);
  const validRawAppUrl = appUrl && /^https?:\/\//i.test(appUrl) ? appUrl : '';
  const safeAppUrl = validRawAppUrl ? escapeHtml(validRawAppUrl) : '';
  const subject = 'Welcome to MINDORA AI – Your Learning Journey Starts Here!';

  const features = [
    {
      num: '1',
      title: 'AI Assistant',
      desc: 'Get explanations and solve doubts.',
    },
    {
      num: '2',
      title: 'PDF Intelligence',
      desc: 'Upload study materials and ask questions.',
    },
    {
      num: '3',
      title: 'AI Flashcards',
      desc: 'Learn and revise effectively.',
    },
    {
      num: '4',
      title: 'AI Exam Studio',
      desc: 'Generate exams from your study materials.',
    },
    {
      num: '5',
      title: 'Study Planner',
      desc: 'Organize your learning schedule.',
    },
  ];

  const featureRowsHtml = features
    .map(
      (f, idx) => `
      <tr>
        <td style="padding:${idx === 0 ? '4px' : '12px'} 0 ${idx === features.length - 1 ? '4px' : '12px'} 0;${idx < features.length - 1 ? 'border-bottom:1px solid #E2E8F0;' : ''}">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="36" valign="top" style="width:36px;padding-top:1px;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" valign="middle" width="28" height="28" bgcolor="#DBEAFE" style="width:28px;height:28px;background-color:#DBEAFE;border:1px solid #BFDBFE;border-radius:8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;font-weight:700;color:#1D4ED8;line-height:28px;">${f.num}</td>
                  </tr>
                </table>
              </td>
              <td valign="top" style="padding-left:10px;">
                <p style="margin:0 0 2px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;color:#0F172A;line-height:1.4;">${escapeHtml(f.title)}</p>
                <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;color:#475569;line-height:1.5;">${escapeHtml(f.desc)}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>`,
    )
    .join('');

  const ctaHtml = safeAppUrl
    ? `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:28px 0 8px;">
        <tr>
          <td align="center">
            <table role="presentation" cellspacing="0" cellpadding="0" border="0">
              <tr>
                <td align="center" bgcolor="#2563EB" style="background:linear-gradient(135deg,#1D4ED8 0%,#2563EB 100%);background-color:#2563EB;border-radius:12px;box-shadow:0 6px 16px rgba(37,99,235,0.28);">
                  <a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:15px 34px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;letter-spacing:0.06em;color:#FFFFFF;text-decoration:none;border-radius:12px;">START LEARNING</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
      <p style="margin:12px 0 0;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#64748B;line-height:1.5;">
        Or copy and open this link in your browser:<br />
        <a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="color:#2563EB;text-decoration:underline;word-break:break-all;">${safeAppUrl}</a>
      </p>`
    : '';

  const headerLinkOpen = safeAppUrl
    ? `<a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit;">`
    : '';
  const headerLinkClose = safeAppUrl ? '</a>' : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
  <style type="text/css">
    @media only screen and (max-width: 620px) {
      .email-outer { padding: 16px 10px !important; }
      .email-card { border-radius: 16px !important; }
      .email-header { padding: 28px 22px 24px !important; }
      .email-body { padding: 24px 20px 22px !important; }
      .email-features { padding: 14px 16px !important; }
      .email-footer { padding: 18px 20px !important; }
      .email-hero-title { font-size: 24px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#EFF6FF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;">
  <!-- Inbox preheader -->
  <div style="display:none;font-size:1px;color:#EFF6FF;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">
    Your personal AI-powered learning workspace is ready. Start learning with MINDORA AI today.
  </div>

  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#EFF6FF" class="email-outer" style="background-color:#EFF6FF;padding:36px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-card" style="max-width:600px;background-color:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #DBEAFE;box-shadow:0 10px 30px rgba(30,64,175,0.08);">
          <!-- Header -->
          <tr>
            <td bgcolor="#2563EB" class="email-header" style="background:linear-gradient(135deg,#1E40AF 0%,#2563EB 58%,#3B82F6 100%);background-color:#2563EB;padding:34px 36px 30px;">
              ${headerLinkOpen}
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle" width="46" height="46" bgcolor="#FFFFFF" style="width:46px;height:46px;background-color:#FFFFFF;border:2px solid #DBEAFE;border-radius:13px;box-shadow:0 4px 12px rgba(15,23,42,0.12);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:23px;font-weight:800;color:#1D4ED8;line-height:46px;letter-spacing:-0.03em;">M</td>
                  <td valign="middle" style="padding-left:14px;">
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:19px;font-weight:800;color:#FFFFFF;letter-spacing:0.03em;line-height:1.2;">MINDORA AI</p>
                    <p style="margin:2px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;font-weight:500;color:#DBEAFE;line-height:1.2;">AI-Powered Learning Workspace</p>
                  </td>
                </tr>
              </table>
              ${headerLinkClose}

              <p style="margin:26px 0 8px;display:inline-block;padding:4px 12px;background-color:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.28);border-radius:999px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#EFF6FF;line-height:1.4;">Account Ready</p>
              <h1 class="email-hero-title" style="margin:12px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:28px;font-weight:800;color:#FFFFFF;line-height:1.22;letter-spacing:-0.01em;">Welcome to MINDORA AI!</h1>
              <p style="margin:10px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#EFF6FF;line-height:1.55;">Your Learning Journey Starts Here.</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td class="email-body" style="padding:32px 36px 28px;background-color:#FFFFFF;">
              <p style="margin:0 0 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:600;color:#0F172A;line-height:1.5;">
                Hi ${safeName},
              </p>
              <p style="margin:0 0 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;color:#1D4ED8;line-height:1.5;">
                Welcome to MINDORA AI!
              </p>
              <p style="margin:0 0 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#334155;line-height:1.65;">
                We&rsquo;re excited to have you here. Your personal AI-powered learning workspace is ready.
              </p>

              <!-- Features Box -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F8FAFF;border:1px solid #DBEAFE;border-radius:14px;">
                <tr>
                  <td class="email-features" style="padding:18px 20px;">
                    <p style="margin:0 0 14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#1D4ED8;">Explore what you can do:</p>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
                      ${featureRowsHtml}
                    </table>
                  </td>
                </tr>
              </table>

              ${ctaHtml}

              <!-- Closing -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:28px;border-top:1px solid #E2E8F0;">
                <tr>
                  <td style="padding-top:20px;">
                    <p style="margin:0 0 4px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#1E293B;line-height:1.6;">
                      Happy Learning!
                    </p>
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:700;color:#1D4ED8;line-height:1.5;">
                      The MINDORA AI Team
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td bgcolor="#F8FAFC" class="email-footer" style="background-color:#F8FAFC;border-top:1px solid #E2E8F0;padding:18px 36px;text-align:center;">
              <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#64748B;line-height:1.5;">
                You received this one-time welcome email because you created a new MINDORA AI account.
              </p>
              <p style="margin:6px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:11px;color:#94A3B8;line-height:1.4;">
                &copy; ${new Date().getUTCFullYear()} MINDORA AI
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hi ${greetingName},`,
    '',
    'Welcome to MINDORA AI!',
    '',
    "We're excited to have you here. Your personal AI-powered learning workspace is ready.",
    '',
    'Explore what you can do:',
    ...features.map((f) => `${f.num}. ${f.title} – ${f.desc}`),
    ...(validRawAppUrl ? ['', `START LEARNING: ${validRawAppUrl}`] : []),
    '',
    'Happy Learning!',
    '',
    'The MINDORA AI Team',
    '',
    '---',
    'You received this one-time welcome email because you created a new MINDORA AI account.',
  ].join('\n');

  return { subject, html, text };
}

class WelcomeEmailLedger {
  private readonly filePath: string | null;
  private readonly byUid = new Map<string, LedgerEntry>();
  private readonly byEmailHash = new Map<string, LedgerEntry>();

  constructor(filePath: string | null) {
    this.filePath = filePath;
    this.load();
  }

  private load() {
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as { entries?: LedgerEntry[] };
      if (!Array.isArray(parsed?.entries)) return;
      for (const entry of parsed.entries) {
        if (entry?.uid && entry?.emailHash) {
          this.byUid.set(entry.uid, entry);
          this.byEmailHash.set(entry.emailHash, entry);
        }
      }
    } catch (err) {
      console.warn('Welcome email ledger could not be loaded:', err instanceof Error ? err.message : err);
    }
  }

  has(uid: string, emailHash: string): boolean {
    return this.byUid.has(uid) || this.byEmailHash.has(emailHash);
  }

  record(entry: LedgerEntry) {
    this.byUid.set(entry.uid, entry);
    this.byEmailHash.set(entry.emailHash, entry);
    this.persist();
  }

  private persist() {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ entries: [...this.byUid.values()] }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.warn('Welcome email ledger could not be persisted:', err instanceof Error ? err.message : err);
    }
  }
}

function createGmailTransporter(config: EmailConfig, timeoutMs: number): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.gmailUser,
      pass: config.gmailAppPassword,
    },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });
}

function sanitizeErrorForLog(err: unknown, secret: string): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown SMTP error');
  if (!secret) return raw;
  return raw.split(secret).join('[REDACTED]');
}

async function sendViaGmailSmtp(
  config: EmailConfig,
  params: { toEmail: string; toName: string; subject: string; html: string; text: string },
  transporterFactory: (cfg: EmailConfig, timeoutMs: number) => SmtpTransportLike,
  timeoutMs: number,
): Promise<{ messageId: string | null }> {
  const transporter = transporterFactory(config, timeoutMs);
  try {
    const info = await transporter.sendMail({
      from: { name: config.fromName, address: config.gmailUser },
      to: params.toName ? { name: params.toName, address: params.toEmail } : params.toEmail,
      subject: params.subject,
      html: params.html,
      text: params.text,
    });
    return { messageId: typeof info?.messageId === 'string' ? info.messageId : null };
  } finally {
    try {
      transporter.close?.();
    } catch {
      /* ignore close errors */
    }
  }
}

export function createWelcomeEmailRouter(options: WelcomeEmailRouterOptions = {}): Router {
  const router = express.Router();
  const transporterFactory = options.transporterFactory ?? createGmailTransporter;
  const resolveConfig = options.resolveConfig ?? resolveEmailConfigFromEnv;
  const timeoutMs = options.timeoutMs ?? EMAIL_SMTP_TIMEOUT_MS;
  const ledgerFile = options.disableFileLedger
    ? null
    : options.ledgerPath || process.env.WELCOME_EMAIL_LEDGER_PATH || path.resolve(process.cwd(), 'data', 'welcome-emails.json');
  const ledger = new WelcomeEmailLedger(ledgerFile);
  const inFlight = new Set<string>();

  // Status check (never leaks credentials or app password)
  router.get('/status', (_req: Request, res: Response) => {
    const config = resolveConfig();
    res.json({
      configured: Boolean(config),
      provider: config?.provider ?? null,
    });
  });

  // Sends a one-time welcome email to the authenticated Firebase user's verified token email.
  router.post('/welcome', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const uid = String(authReq.authUid || '').trim();
    const toEmail = String(authReq.authEmail || '').trim().toLowerCase();

    if (!uid) {
      res.status(401).json({ sent: false, code: 'UNAUTHENTICATED', detail: 'Please sign in first.' });
      return;
    }
    if (!toEmail || !isValidEmailAddress(toEmail)) {
      res.status(400).json({ sent: false, code: 'MISSING_EMAIL', detail: 'Account does not have a valid email address.' });
      return;
    }

    const emailKey = hashEmail(toEmail);

    // Duplicate prevention: persistent uid + email-hash check and concurrent in-flight lock
    if (ledger.has(uid, emailKey)) {
      res.json({ sent: false, alreadySent: true, provider: null });
      return;
    }
    if (inFlight.has(uid) || inFlight.has(emailKey)) {
      res.status(409).json({ sent: false, alreadySent: true, code: 'IN_FLIGHT', detail: 'Welcome email is already being sent.' });
      return;
    }

    const config = resolveConfig();
    if (!config) {
      console.warn('Welcome email skipped: set GMAIL_USER and GMAIL_APP_PASSWORD in server environment variables.');
      res.json({
        sent: false,
        skipped: true,
        code: 'EMAIL_NOT_CONFIGURED',
        detail: 'Welcome email service is not configured on the server yet.',
      });
      return;
    }

    const rawBodyName = typeof req.body?.fullName === 'string' ? req.body.fullName : '';
    const displayName = stripHeaderControls(rawBodyName || authReq.authName || '').slice(0, 80);
    const appUrl = resolveAppUrl(req);
    const { subject, html, text } = buildWelcomeEmailContent({ displayName, appUrl });

    inFlight.add(uid);
    inFlight.add(emailKey);
    try {
      const result = await sendViaGmailSmtp(
        config,
        { toEmail, toName: displayName, subject, html, text },
        transporterFactory,
        timeoutMs,
      );

      ledger.record({
        uid,
        emailHash: emailKey,
        provider: config.provider,
        messageId: result.messageId,
        sentAt: new Date().toISOString(),
      });

      res.json({
        sent: true,
        alreadySent: false,
        provider: config.provider,
        messageId: result.messageId,
      });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const isTimeout = code === 'ETIMEDOUT' || code === 'ESOCKET' || (err instanceof Error && err.name === 'AbortError');
      console.error('Welcome email delivery failed:', sanitizeErrorForLog(err, config.gmailAppPassword));
      res.status(502).json({
        sent: false,
        code: isTimeout ? 'EMAIL_TIMEOUT' : 'EMAIL_DELIVERY_FAILED',
        provider: config.provider,
        detail: 'Could not deliver the welcome email right now. Your account registration is unaffected.',
      });
    } finally {
      inFlight.delete(uid);
      inFlight.delete(emailKey);
    }
  });

  return router;
}
