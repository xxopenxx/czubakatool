import { setTimeout as wait } from 'node:timers/promises';

const origin = 'https://api.videodl.app';
const deliveryHost = /^(?:api|[a-z]{2,12}-[0-9]{1,3})\.videodl\.app$/;
const pending = new Set(['queued', 'assigned', 'downloading']);
let nextStart = 0;

export class VideoDLError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    Object.assign(this, { status, retryAfter });
  }
}

function providerError(status, body) {
  const code = body?.error_code;
  if ([51, 54].includes(code)) {
    return new VideoDLError(503, 'Wyczerpano limit pobrań lub transferu VideoDL. Pobieranie wróci po odnowieniu limitu.');
  }
  if (status === 429 || [55, 56].includes(code)) {
    const seconds = Number(body?.retry_after);
    const retry = Number.isFinite(seconds) && seconds > 0 ? Math.min(300, Math.ceil(seconds)) : 60;
    return new VideoDLError(503, 'Serwer pobierania jest zajęty. Spróbuj ponownie za chwilę.', retry);
  }
  if ([10, 31].includes(code)) return new VideoDLError(422, 'Film przekracza limit długości pobierania.');
  if ([52, 60].includes(code) || body?.error_type === 'video_unavailable') {
    return new VideoDLError(422, 'Film lub wybrany format jest niedostępny do pobrania.');
  }
  return new VideoDLError(502, 'Dostawca nie przygotował pliku. Spróbuj ponownie później.');
}

async function json(path, key, signal, options = {}) {
  const response = await fetch(new URL(path, origin), {
    ...options,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: 'error',
    headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw providerError(response.status, data);
  return data;
}

export async function openVideoDL({ id, format, quality, key, maxBytes }, clientSignal) {
  clientSignal.throwIfAborted();
  const waitSeconds = Math.ceil((nextStart - Date.now()) / 1000);
  if (waitSeconds > 0) throw new VideoDLError(503, 'Odczekaj chwilę przed następnym pobraniem.', waitSeconds);
  nextStart = Date.now() + 60_000;
  const deadline = AbortSignal.timeout(12 * 60_000);
  const signal = AbortSignal.any([clientSignal, deadline]);

  try {
    const audio = format === 'mp3';
    const body = {
      url: 'https://www.youtube.com/watch?v=' + id,
      audio_only: audio, video_only: false, captions: false, info_json: false,
      skip_download: false, fallbacks: false,
      ...(audio ? { audio_format: 'mp3' } : { resolution: quality, container: 'mp4', video_codec: ['avc1'] }),
    };
    let job = await json('/api/start-download', key, signal, { method: 'POST', body: JSON.stringify(body) });
    if (!/^[a-f0-9]{12}$/i.test(job.worker_id ?? '')) throw new VideoDLError(502, 'Dostawca nie zwrócił numeru zadania.');
    const path = '/api/download-status?worker_id=' + job.worker_id;
    while (pending.has(job.status)) {
      const delay = Math.max(5, Math.min(60, Number(job.retry_after) || 5));
      await wait(delay * 1000, undefined, { signal });
      job = await json(path, key, signal);
    }
    if (job.status !== 'downloaded') throw providerError(200, job);
    if (job.container !== format || job.type !== (audio ? 'audio' : 'video')) {
      throw new VideoDLError(502, 'Dostawca zwrócił plik w innym formacie.');
    }
    if (!Number.isSafeInteger(job.size) || job.size <= 0) throw new VideoDLError(502, 'Dostawca nie zwrócił rozmiaru pliku.');
    if (job.size > maxBytes) throw new VideoDLError(413, 'Plik przekracza limit rozmiaru. Wybierz niższą jakość lub MP3.');

    const url = new URL(job.download_url);
    if (url.protocol !== 'https:' || url.port || !deliveryHost.test(url.hostname) ||
        url.username || url.password || !url.pathname.startsWith('/api/file/')) {
      console.info('Unsupported VideoDL delivery: host=%s protocol=%s standardPort=%s fileRoute=%s.',
        url.hostname, url.protocol, !url.port, url.pathname.startsWith('/api/file/'));
      throw new VideoDLError(502, 'Dostawca zwrócił nieobsługiwany adres pliku.');
    }
    const response = await fetch(url, { signal, redirect: 'error' });
    const type = response.headers.get('content-type')?.split(';', 1)[0];
    const length = response.headers.get('content-length');
    const compatible = type === 'application/octet-stream' || type === (audio ? 'audio/mpeg' : 'video/mp4');
    if (!response.ok || !response.body || !compatible || (length !== null && Number(length) !== job.size)) {
      await response.body?.cancel();
      throw new VideoDLError(502, 'Dostawca nie zwrócił kompletnego pliku.');
    }
    return { stream: response.body, size: job.size, title: job.title };
  } catch (problem) {
    clientSignal.throwIfAborted();
    if (deadline.aborted) throw new VideoDLError(504, 'Dostawca nie przygotował pliku w wyznaczonym czasie.');
    if (problem instanceof VideoDLError) throw problem;
    throw new VideoDLError(502, 'Nie udało się połączyć z dostawcą pobierania.');
  }
}
