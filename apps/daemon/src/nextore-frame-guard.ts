import type { Edition } from '@open-design/contracts';
import type { Express } from 'express';

/**
 * The Designer shell must never be framed (NXD-D25).
 *
 * Clickjacking a design tool means the attacker's page draws the real UI and
 * harvests clicks. NexTore opens Designer as a top-level page, so refusing all
 * ancestors costs nothing — but artifacts and device frames ARE iframed by the
 * shell, and they are served from their own routes, so those paths are exempt.
 */
const EMBEDDABLE_PREFIXES = ['/artifacts', '/frames', '/vendor'] as const;

export function isEmbeddablePath(pathname: string): boolean {
  return EMBEDDABLE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + '/'),
  );
}

export interface FrameGuardTarget {
  setHeader(name: string, value: string): unknown;
  getHeader?(name: string): string | number | readonly string[] | undefined;
  removeHeader?(name: string): unknown;
}

/**
 * Applies the frame-deny headers in the NexTore edition only, and only to
 * responses that are not legitimately embedded. Returns whether headers were
 * written, so callers (and tests) can assert the decision.
 */
export function applyFrameDenyHeaders(
  edition: Edition,
  pathname: string,
  target: FrameGuardTarget,
): boolean {
  if (edition !== 'nextore') return false;
  if (isEmbeddablePath(pathname)) return false;
  target.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  target.setHeader('X-Frame-Options', 'DENY');
  return true;
}

/**
 * Merge the preview framing allowance into any CSP a route handler already
 * wrote. Overwriting the header here used to drop the preview's
 * `connect-src 'none'` isolation, letting artifact scripts call the
 * authenticated daemon API with the viewer's session.
 */
export interface PreviewFrameHeaderOptions {
  /**
   * Absolute origins/paths the framed document may fetch from. Public share
   * documents run in an opaque origin, so 'self' cannot identify their own
   * asset routes; callers pass the exact share/archive URL prefix instead.
   */
  connectSrc?: readonly string[];
}

function mergePreviewCsp(existing: string | undefined, options?: PreviewFrameHeaderOptions): string {
  const requestedConnect = options?.connectSrc?.filter(Boolean) ?? [];
  const directives = String(existing ?? '')
    .split(';')
    .map((directive) => directive.trim())
    .filter(Boolean)
    .filter((directive) => !directive.toLowerCase().startsWith('frame-ancestors'))
    .filter((directive) => (
      requestedConnect.length === 0
      || !directive.toLowerCase().startsWith('connect-src')
    ));
  const names = new Set(
    directives.map((directive) => directive.split(/\s+/u)[0]?.toLowerCase() ?? ''),
  );
  if (requestedConnect.length > 0) {
    directives.push('connect-src ' + requestedConnect.join(' '));
  } else if (!names.has('connect-src')) {
    directives.push("connect-src 'none'");
  }
  directives.push("frame-ancestors 'self'");
  return directives.join('; ');
}

export function applySameOriginPreviewFrameHeaders(
  edition: Edition,
  target: FrameGuardTarget,
  options?: PreviewFrameHeaderOptions,
): boolean {
  if (edition !== 'nextore') return false;
  const existing = target.getHeader?.('Content-Security-Policy');
  target.setHeader(
    'Content-Security-Policy',
    mergePreviewCsp(
      Array.isArray(existing) ? existing.join('; ') : String(existing ?? ''),
      options,
    ),
  );
  target.removeHeader?.('X-Frame-Options');
  return true;
}

/**
 * Mount the frame guard on the static shell. Upstream registers nothing, so the
 * upstream header policy is untouched.
 */
export function mountFrameDenyMiddleware(app: Express, edition: Edition): void {
  if (edition !== 'nextore') return;
  app.use((req, res, next) => {
    applyFrameDenyHeaders(edition, req.path, res);
    next();
  });
}
