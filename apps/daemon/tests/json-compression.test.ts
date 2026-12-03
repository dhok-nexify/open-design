import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { createJsonCompressionMiddleware } from '../src/json-compression.js';

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function rawGet(url: string, headers: Record<string, string>): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('JSON response compression', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    const current = server;
    server = null;
    if (current) await new Promise<void>((resolve) => current.close(() => resolve()));
  });

  async function startServer(payload: unknown): Promise<string> {
    const app = express();
    app.use(createJsonCompressionMiddleware());
    app.get('/api/thing', (_req, res) => {
      res.json(payload);
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return 'http://127.0.0.1:' + port + '/api/thing';
  }

  const largePayload = { plugins: Array.from({ length: 200 }, (_, index) => ({
    id: 'plugin-' + index,
    title: 'Plugin number ' + index,
    description: 'A plugin used to make the body large enough to compress.',
  })) };

  it('compresses a large JSON body and keeps ETag revalidation bodyless', async () => {
    const url = await startServer(largePayload);
    const compressed = await rawGet(url, { 'accept-encoding': 'gzip' });

    expect(compressed.status).toBe(200);
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(String(compressed.headers.vary ?? '')).toContain('Accept-Encoding');
    expect(JSON.parse(gunzipSync(compressed.body).toString('utf8'))).toEqual(largePayload);
    expect(compressed.body.byteLength).toBeLessThan(Buffer.byteLength(JSON.stringify(largePayload)));

    const etag = String(compressed.headers.etag ?? '');
    expect(etag).not.toBe('');

    const revalidated = await rawGet(url, {
      'accept-encoding': 'gzip',
      'if-none-match': etag,
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.body.byteLength).toBe(0);
  });

  it('prefers brotli when the client accepts it', async () => {
    const url = await startServer(largePayload);
    const compressed = await rawGet(url, { 'accept-encoding': 'gzip, br' });

    expect(compressed.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(compressed.body).toString('utf8'))).toEqual(largePayload);
  });

  it('leaves small bodies and clients without an encoding identity-encoded', async () => {
    const url = await startServer({ ok: true });

    const small = await rawGet(url, { 'accept-encoding': 'gzip' });
    expect(small.status).toBe(200);
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(small.body.toString('utf8'))).toEqual({ ok: true });

    const identity = await rawGet(url, {});
    expect(identity.headers['content-encoding']).toBeUndefined();
    expect(identity.headers.vary).toBeUndefined();
  });
});
