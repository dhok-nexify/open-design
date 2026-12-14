import type { Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';

export interface StaticSpaFallbackRequestLike {
  method: string;
  path: string;
  get?: (name: string) => string | undefined;
}

export function isStaticSpaFallbackRequest(req: StaticSpaFallbackRequestLike): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.path === '/api' || req.path.startsWith('/api/')) return false;
  if (req.path === '/artifacts' || req.path.startsWith('/artifacts/')) return false;
  if (req.path === '/frames' || req.path.startsWith('/frames/')) return false;
  if (req.path === '/_next' || req.path.startsWith('/_next/')) return false;

  const accept = req.get?.('accept') ?? '';
  return accept.length === 0 || accept.includes('text/html') || accept.includes('*/*');
}

export function resolveStaticSpaFallbackPath(req: StaticSpaFallbackRequestLike, staticDir: string): string | null {
  const indexPath = path.join(staticDir, 'index.html');
  if (!fs.existsSync(indexPath) || !isStaticSpaFallbackRequest(req)) return null;
  return indexPath;
}

/**
 * The share page ships its own shell so a recipient never sees the signed-in
 * app chrome before the client router takes over. Returns null when the build
 * predates that route, in which case the SPA fallback still serves index.html.
 */
export function resolveShareShellPath(staticDir: string): string | null {
  const shell = path.join(staticDir, 'share', 'index.html');
  return fs.existsSync(shell) ? shell : null;
}

export function registerStaticSpaFallback(app: Express, staticDir: string): void {
  app.get('/*splat', (req, res, next) => {
    const indexPath = resolveStaticSpaFallbackPath(req, staticDir);
    if (indexPath == null) return next();
    res.sendFile('index.html', { root: staticDir });
  });
}
