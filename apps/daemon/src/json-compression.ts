// Compress dynamic JSON API responses on the fly.
//
// Precompressed static siblings (static-compression.ts) cover build assets, but
// API JSON travelled identity-encoded. The bundled plugin catalogue alone is
// ~3.4 MB of manifest JSON, and Home gates its creation rail on that response,
// so an uncompressed body turns a slow link into a long stretch of dead
// buttons. Compressing here shrinks that body roughly an order of magnitude
// without touching any route handler.

import zlib from 'node:zlib';
import type { RequestHandler, Response } from 'express';

import { acceptsEncoding } from './static-compression.js';

/** Bodies smaller than this stay identity-encoded: compression overhead wins otherwise. */
const MIN_COMPRESS_BYTES = 1024;

export interface JsonCompressionOptions {
  minBytes?: number;
}

function headerText(value: number | string | readonly string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.join(',');
  return '';
}

/** Compressed and identity bodies share one URL, so caches must key on encoding. */
function ensureVaryAcceptEncoding(res: Response): void {
  const current = headerText(res.getHeader('vary'));
  if (/(^|,\s*)accept-encoding(\s*,|$)/i.test(current)) return;
  res.setHeader('Vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding');
}

function pickEncoding(accept: string): 'br' | 'gzip' | null {
  if (acceptsEncoding(accept, 'br')) return 'br';
  if (acceptsEncoding(accept, 'gzip')) return 'gzip';
  return null;
}

function compress(raw: Buffer, encoding: 'br' | 'gzip'): Buffer {
  if (encoding === 'gzip') return zlib.gzipSync(raw);
  return zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
    },
  });
}

/**
 * Wraps `res.json` so JSON bodies above `minBytes` are sent brotli/gzip encoded
 * when the client accepts one. Falls through to Express' own handler for small
 * bodies, already-encoded responses, and non-compressible clients.
 *
 * The compressed buffer goes through `res.send`, which keeps Express' ETag and
 * If-None-Match handling: a revalidating client still receives a bodyless 304
 * instead of the payload a second time.
 */
export function createJsonCompressionMiddleware(
  options: JsonCompressionOptions = {},
): RequestHandler {
  const minBytes = options.minBytes ?? MIN_COMPRESS_BYTES;
  return (req, res, next) => {
    const json = res.json.bind(res);
    res.json = ((body?: unknown) => {
      if (res.headersSent || res.getHeader('Content-Encoding')) return json(body);
      const encoding = pickEncoding(headerText(req.headers['accept-encoding']));
      if (!encoding) return json(body);
      const text = JSON.stringify(body);
      if (text === undefined) return json(body);
      const raw = Buffer.from(text, 'utf8');
      if (raw.byteLength < minBytes) return json(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', encoding);
      ensureVaryAcceptEncoding(res);
      return res.send(compress(raw, encoding));
    }) as Response['json'];
    next();
  };
}
