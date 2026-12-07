import { createServer } from 'node:http';
import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import { parseYoutubeRequest, withYoutubeDownload, YoutubeError } from './lib/youtube.mjs';
import { VideoDLError } from './lib/videodl.mjs';

const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const BODY_LIMIT = 8192;
const DELIVERY_TIMEOUT = 15 * 60_000;
const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.vtt': 'text/vtt; charset=utf-8',
}));

function parseOrigin(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value ? url : null;
  } catch {
    return null;
  }
}

const allowedOrigins = new Set((process.env.CUTROOM_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean));
for (const origin of allowedOrigins) {
  if (!parseOrigin(origin)) throw new Error('CUTROOM_ALLOWED_ORIGINS must contain comma-separated HTTP(S) origins.');
}

function allowOrigin(req, res) {
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const parsed = parseOrigin(origin);
  if (!parsed) return false;

  // Browser fetch metadata also covers same-origin HTTPS behind a TLS terminator.
  const sameOriginHttps = req.headers['sec-fetch-site'] === 'same-origin' && parsed.protocol === 'https:';
  const scheme = req.socket.encrypted || sameOriginHttps ? 'https:' : 'http:';
  const host = req.headers.host?.toLowerCase();
  const defaultPort = scheme === 'https:' ? ':443' : ':80';
  const authority = host?.endsWith(defaultPort) ? host.slice(0, -defaultPort.length) : host;
  const ownOrigin = parseOrigin(scheme + '//' + authority);
  if (origin !== ownOrigin?.origin && !allowedOrigins.has(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Retry-After');
  return true;
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new YoutubeError(415, 'Wyślij dane w formacie JSON.');
  }
  if (Number(req.headers['content-length']) > BODY_LIMIT) {
    throw new YoutubeError(413, 'Treść żądania jest za duża.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new YoutubeError(413, 'Treść żądania jest za duża.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new YoutubeError(400, 'Nieprawidłowa treść JSON.');
  }
}

function disposition(name) {
  const ascii = name.normalize('NFKD').replace(/[^A-Za-z0-9 ._()[\]-]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + utf8;
}

async function youtube(req, res) {
  const controller = new AbortController();
  const cancel = () => {
    if (!res.writableFinished) controller.abort(new Error('Client disconnected.'));
  };
  res.once('close', cancel);
  try {
    const body = parseYoutubeRequest(await readJson(req));
    await withYoutubeDownload(body, controller.signal, async ({ path, stream, size, name, format }) => {
      let delivered = 0;
      const verifySize = new Transform({
        transform(chunk, encoding, done) {
          delivered += chunk.length;
          if (delivered > size) return done(new Error('Download exceeds its declared size.'));
          done(null, chunk);
        },
        flush(done) {
          done(delivered === size ? undefined : new Error('Download ended before its declared size.'));
        },
      });
      res.writeHead(200, {
        'Content-Type': MIME.get('.' + format),
        'Content-Length': size,
        'Content-Disposition': disposition(name),
        'Cache-Control': 'no-store',
      });
      const deadline = setTimeout(() => res.destroy(), DELIVERY_TIMEOUT);
      try {
        await pipeline(stream || createReadStream(path), verifySize, res, { signal: controller.signal });
      } finally {
        clearTimeout(deadline);
      }
    });
  } finally {
    res.removeListener('close', cancel);
  }
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2]) || !size) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : null;
}

async function serveStatic(req, res, rawPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    throw new YoutubeError(405, 'Ta metoda HTTP jest niedozwolona.');
  }
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    throw new YoutubeError(400, 'Nieprawidłowa ścieżka.');
  }
  if (!path.startsWith('/') || /[\\:\x00-\x1f\x7f]/u.test(path) || path.split('/').some((part) => part.startsWith('.'))) {
    throw new YoutubeError(404, 'Nie znaleziono pliku.');
  }
  if (path.endsWith('/')) path += 'index.html';
  const candidate = resolve(PUBLIC, '.' + path);
  let file;
  try {
    const root = await realpath(PUBLIC);
    const target = await realpath(candidate);
    const inside = relative(root, target);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) {
      throw new YoutubeError(404, 'Nie znaleziono pliku.');
    }
    file = await open(target, 'r');
    const details = await file.stat();
    if (!details.isFile()) throw new YoutubeError(404, 'Nie znaleziono pliku.');
    const { size } = details;

    const headers = { 'Content-Type': MIME.get(extname(path).toLowerCase()) || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
    const rangeHeader = req.headers['if-range'] === undefined ? req.headers.range : undefined;
    const range = rangeHeader === undefined ? null : parseRange(rangeHeader, size);
    if (rangeHeader !== undefined && !range) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size, 'Content-Length': 0 });
      return res.end();
    }
    if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
    headers['Content-Length'] = range ? range.end - range.start + 1 : size;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    await pipeline(file.createReadStream(range || {}), res);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM'].includes(error.code)) {
      throw new YoutubeError(404, 'Nie znaleziono pliku.');
    }
    throw error;
  } finally {
    await file?.close();
  }
}

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1000 }, async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const path = req.url.split('?', 1)[0];
  try {
    if (!path.startsWith('/api/')) return await serveStatic(req, res, path);
    if (!allowOrigin(req, res)) throw new YoutubeError(403, 'Ta strona nie ma dostępu do API.');
    const method = path === '/api/health' ? 'GET' : path === '/api/youtube' ? 'POST' : null;
    if (!method) throw new YoutubeError(404, 'Nie znaleziono adresu API.');
    if (req.method === 'OPTIONS') {
      res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      if (req.headers['access-control-request-method'] !== method) throw new YoutubeError(405, 'Ta metoda HTTP jest niedozwolona.');
      res.writeHead(204, { 'Access-Control-Allow-Methods': method, 'Access-Control-Allow-Headers': 'Content-Type' });
      return res.end();
    }
    if (req.method !== method) {
      res.setHeader('Allow', method + ', OPTIONS');
      throw new YoutubeError(405, 'Ta metoda HTTP jest niedozwolona.');
    }
    if (method === 'GET') return json(res, 200, { ok: true });
    await youtube(req, res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (!req.complete) res.setHeader('Connection', 'close');
    if (error instanceof YoutubeError || error instanceof VideoDLError) {
      if (error.retryAfter !== undefined) res.setHeader('Retry-After', error.retryAfter);
      return json(res, error.status, { error: error.message });
    }
    console.error('Unexpected Cutroom request error (%s).', error.code || error.name || 'unknown');
    json(res, 500, { error: 'Serwer nie mógł wykonać żądania. Spróbuj ponownie.' });
  }
});

const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid TCP port.');
server.listen(port, process.env.HOST || '127.0.0.1', () => console.log('Cutroom listening on port %d.', server.address().port));

function shutdown() {
  server.close();
  server.closeAllConnections();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
