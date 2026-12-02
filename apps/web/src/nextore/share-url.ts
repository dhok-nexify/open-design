/**
 * Point a share link at this deployment.
 *
 * NexTore builds the URL on its own share domain, but the same key is served by
 * this app's `/share` page — which is where the password gate and the branded
 * viewer live. Rewriting here keeps a recipient on one host from the first
 * click instead of landing on the old site and bouncing back.
 */
export function designerShareUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (typeof window === 'undefined') return url;
  try {
    const parsed = new URL(url, window.location.origin);
    const key = parsed.searchParams.get('key');
    if (!key) return url;
    return window.location.origin + '/share?key=' + encodeURIComponent(key);
  } catch {
    return url;
  }
}
