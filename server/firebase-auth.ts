import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { initializeApp, getApps, getApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';

export interface AuthenticatedRequest extends Request {
  authUid?: string;
  authEmail?: string;
  authName?: string;
}

interface FirebaseAppletConfig {
  projectId?: string;
}

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;

function readProjectId(): string | null {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    const projectId = String(parsed?.projectId || '').trim();
    if (!projectId || projectId.startsWith('YOUR_')) return null;
    return projectId;
  } catch {
    return null;
  }
}

function getAdminAuth(): Auth | null {
  if (cachedAuth) return cachedAuth;
  const projectId = readProjectId();
  if (!projectId) return null;

  // Initialize with ONLY { projectId } so verifyIdToken works without IAM / service account credentials.
  if (!cachedApp) {
    cachedApp = getApps().length ? getApp() : initializeApp({ projectId });
  }
  cachedAuth = getAuth(cachedApp);
  return cachedAuth;
}

export function extractBearerToken(headerValue: unknown): string {
  const raw = String(headerValue || '').trim();
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export interface RequireFirebaseAuthOptions {
  /** Override auth verifier (for unit testing). */
  verifyToken?: (token: string) => Promise<{ uid: string; email?: string; name?: string }>;
}

export function createRequireFirebaseAuth(options: RequireFirebaseAuthOptions = {}): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({
        code: 'UNAUTHENTICATED',
        detail: 'Please sign in to access this endpoint.',
      });
      return;
    }

    try {
      const verifier = options.verifyToken;
      if (verifier) {
        const decoded = await verifier(token);
        if (!decoded?.uid) {
          res.status(401).json({ code: 'INVALID_TOKEN', detail: 'Invalid authentication token.' });
          return;
        }
        (req as AuthenticatedRequest).authUid = decoded.uid;
        (req as AuthenticatedRequest).authEmail = decoded.email;
        (req as AuthenticatedRequest).authName = decoded.name;
        next();
        return;
      }

      const adminAuth = getAdminAuth();
      if (!adminAuth) {
        res.status(503).json({
          code: 'AUTH_NOT_CONFIGURED',
          detail: 'Firebase project configuration is missing on the server.',
        });
        return;
      }

      const decoded = await adminAuth.verifyIdToken(token);
      (req as AuthenticatedRequest).authUid = decoded.uid;
      (req as AuthenticatedRequest).authEmail = decoded.email;
      (req as AuthenticatedRequest).authName = typeof decoded.name === 'string' ? decoded.name : undefined;
      next();
    } catch {
      res.status(401).json({
        code: 'INVALID_TOKEN',
        detail: 'Your session has expired or is invalid. Please sign in again.',
      });
    }
  };
}
