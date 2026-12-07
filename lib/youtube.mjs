import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openVideoDL } from './videodl.mjs';

const MAX_DURATION_HOURS = 3;
const MAX_DURATION = MAX_DURATION_HOURS * 60 * 60;
const MAX_DOWNLOAD_MB = 512;
const MAX_DOWNLOAD_BYTES = MAX_DOWNLOAD_MB * 1_000_000;
const MAX_TEMP_BYTES = 3 * MAX_DOWNLOAD_BYTES;
const MAX_PROCESS_OUTPUT = 64 * 1024;
const MAX_ACTIVE_JOBS = process.env.CUTROOM_MAX_JOBS === '1' ? 1 : 2;
const JOB_TIMEOUT = 12 * 60_000;
const PROBE_TIMEOUT = 30_000;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const WATCH_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const EMBED_HOSTS = new Set(['youtube-nocookie.com', 'www.youtube-nocookie.com']);
const QUALITIES = new Set(['480', '720', '1080']);
const AVAILABLE = new Set(['public', 'unlisted']);

let activeJobs = 0;

export class YoutubeError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function videoId(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  const source = input.trim();
  const parts = /^https?:\/\/([a-z0-9.-]+)(\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/i.exec(source);
  if (!parts || /[\s\\\u0000-\u001f\u007f]/u.test(source)) return null;
  const [, authority, path] = parts;
  const host = authority.toLowerCase();
  if (host !== 'youtu.be' && !WATCH_HOSTS.has(host) && !EMBED_HOSTS.has(host)) return null;
  const query = new URL(source).searchParams;
  if (query.has('list') || query.has('index')) return null;

  let id;
  if (host === 'youtu.be') {
    id = /^\/([^/]+)\/?$/.exec(path)?.[1];
  } else if (WATCH_HOSTS.has(host)) {
    if (path === '/watch') {
      const values = query.getAll('v');
      if (values.length === 1) id = values[0];
    } else {
      id = /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(path)?.[1];
    }
  } else if (EMBED_HOSTS.has(host)) {
    id = /^\/([^/]+)\/?$/.exec(path)?.[1];
  }
  return typeof id === 'string' && id.length === 11 && VIDEO_ID.test(id) ? id : null;
}

export function parseYoutubeRequest(body) {
  const id = videoId(body?.url);
  if (!id) throw new YoutubeError(400, 'Podaj link do pojedynczego filmu na YouTube.');
  if (body.format !== 'mp4' && body.format !== 'mp3') {
    throw new YoutubeError(400, 'Wybierz format MP4 lub MP3.');
  }
  if (!QUALITIES.has(body.quality)) {
    throw new YoutubeError(400, 'Wybierz jakość 480p, 720p lub 1080p.');
  }
  return { id, format: body.format, quality: body.quality };
}

const COMMON_ARGS = [
  '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-cookies',
  '--no-cookies-from-browser', '--proxy', '', '--xff', 'never', '--no-js-runtimes', '--js-runtimes', 'node',
  '--no-remote-components', '--use-extractors', 'Youtube', '--no-playlist',
  '--no-progress', '--no-warnings', '--encoding', 'UTF-8', '--socket-timeout', '15', '--retries', '1',
  '--fragment-retries', '1', '--extractor-retries', '1',
];

function downloadError(stderr) {
  if (/ffmpeg (?:could not be found|not found)|ffprobe and ffmpeg not found/i.test(stderr)) {
    return new YoutubeError(503, 'Przetwarzanie plików jest chwilowo niedostępne.');
  }
  if (/\bnot a bot\b/i.test(stderr)) {
    return new YoutubeError(502, 'YouTube zażądał weryfikacji antybotowej. Spróbuj ponownie później.');
  }
  if (/\b(?:HTTP(?: Error)? 429|too many requests)\b/i.test(stderr)) {
    return new YoutubeError(502, 'YouTube ograniczył liczbę pobrań. Spróbuj ponownie później.');
  }
  if (/\b(?:video (?:is )?(?:unavailable|private|removed)|private video|not available in your country|age.restricted|sign in to confirm your age|members.only)\b/i.test(stderr)) {
    return new YoutubeError(502, 'Film jest niedostępny do pobrania. Sprawdź, czy można go odtworzyć na YouTube bez logowania.');
  }
  if (/\brequested format is not available\b/i.test(stderr)) {
    return new YoutubeError(502, 'Wybrany format lub jakość są niedostępne dla tego filmu.');
  }
  return new YoutubeError(502, 'Nie udało się pobrać filmu z YouTube. Spróbuj ponownie później.');
}

function stopProcess(child) {
  if (!child.pid) return Promise.resolve();
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') child.kill('SIGKILL');
    }
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const killer = spawn(join(systemRoot, 'System32', 'taskkill.exe'), [
      '/pid', String(child.pid), '/t', '/f',
    ], { stdio: 'ignore', windowsHide: true });
    killer.once('error', () => child.kill());
    killer.once('close', (code) => {
      if (code !== 0) child.kill();
      resolve();
    });
  });
}

function runYtDlp(args, { directory, signal, timeout, monitorFiles = false }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn('yt-dlp', [...COMMON_ARGS, ...args], {
      cwd: directory,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const output = [];
    let outputBytes = 0;
    let stderr = '';
    let failure;
    let stopping;
    let closed = false;
    let fileCheck;

    function fail(error) {
      if (closed || failure) return;
      failure = error;
      stopping = stopProcess(child);
    }

    async function checkFiles() {
      try {
        let bytes = 0;
        for (const name of await readdir(directory)) {
          const file = await stat(join(directory, name)).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
          });
          bytes += file?.size ?? 0;
        }
        if (bytes > MAX_TEMP_BYTES) {
          fail(new YoutubeError(413, 'Film jest za duży do przetworzenia.'));
        }
      } catch {
        fail(new YoutubeError(500, 'Nie udało się sprawdzić rozmiaru pliku.'));
      } finally {
        if (!closed && !failure) fileCheck = setTimeout(checkFiles, 250);
      }
    }

    const onAbort = () => fail(signal.reason);
    const deadline = setTimeout(() => fail(new YoutubeError(504, 'Przetwarzanie filmu trwało zbyt długo. Spróbuj ponownie.')), timeout);
    if (monitorFiles) fileCheck = setTimeout(checkFiles, 250);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();

    child.stdout.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_PROCESS_OUTPUT) {
        fail(new YoutubeError(502, 'YouTube zwrócił zbyt dużo informacji o filmie.'));
      } else {
        output.push(chunk);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });
    child.once('error', () => {
      fail(new YoutubeError(503, 'Pobieranie z YouTube jest chwilowo niedostępne.'));
    });
    child.once('close', async (code) => {
      closed = true;
      clearTimeout(deadline);
      clearTimeout(fileCheck);
      signal.removeEventListener('abort', onAbort);
      await stopping;
      if (failure) return reject(failure);
      if (code !== 0) return reject(downloadError(stderr));
      resolve(Buffer.concat(output).toString('utf8').trim());
    });
  });
}

function downloadArgs(format, quality) {
  if (format === 'mp3') {
    return ['-f', 'bestaudio[protocol=https]/best[protocol=https]', '-x', '--audio-format', 'mp3', '--audio-quality', '192K'];
  }
  const video = 'bv[protocol=https][ext=mp4][vcodec^=avc1][height<=' + quality + ']+ba[protocol=https][ext=m4a]' +
    '/b[protocol=https][ext=mp4][vcodec^=avc1][height<=' + quality + ']';
  return ['-f', video, '--merge-output-format', 'mp4'];
}

function downloadName(title, id, format) {
  const cleaned = typeof title === 'string'
    ? title.toWellFormed().replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, ' ').trim()
    : '';
  const stem = Array.from(cleaned).slice(0, 56).join('').replace(/^[. ]+|[. ]+$/g, '');
  return (stem ? stem + ' [' + id + ']' : id) + '.' + format;
}

export async function withYoutubeDownload({ id, format, quality }, signal, send) {
  if (activeJobs >= MAX_ACTIVE_JOBS) {
    throw new YoutubeError(503, 'Serwer obsługuje już maksymalną liczbę pobrań. Spróbuj ponownie za chwilę.', 10);
  }
  activeJobs++;
  let directory;
  try {
    signal.throwIfAborted();
    const key = process.env.VIDEODL_API_KEY?.trim();
    if (key) {
      const { stream, size, title } = await openVideoDL({ id, format, quality, key, maxBytes: MAX_DOWNLOAD_BYTES }, signal);
      await send({ stream, size, name: downloadName(title, id, format), format });
      return;
    }
    directory = await mkdtemp(join(tmpdir(), 'cutroom-'));
    const url = 'https://www.youtube.com/watch?v=' + id;
    const metadata = await runYtDlp([
      '--skip-download', '--print', '%(.{id,title,duration,availability,live_status,age_limit})j', '--', url,
    ], { directory, signal, timeout: PROBE_TIMEOUT });
    let info;
    try {
      info = JSON.parse(metadata);
    } catch {
      throw new YoutubeError(502, 'Nie udało się odczytać informacji o filmie z YouTube.');
    }
    if (info?.id !== id || !AVAILABLE.has(info.availability) || info.age_limit !== 0) {
      throw new YoutubeError(422, 'Film jest niedostępny do pobrania bez logowania.');
    }
    if (info.live_status !== 'not_live' && info.live_status !== 'was_live') {
      throw new YoutubeError(422, 'Poczekaj, aż transmisja się zakończy i YouTube udostępni nagranie.');
    }
    if (!Number.isFinite(info.duration) || info.duration <= 0 || info.duration > MAX_DURATION) {
      throw new YoutubeError(422, 'Film musi mieć znany czas trwania i trwać maksymalnie ' + MAX_DURATION_HOURS + ' godziny.');
    }

    const eligibility = 'id = ' + id + ' & duration > 0 & duration <= ' + MAX_DURATION + ' & age_limit = 0';
    const filters = [...AVAILABLE].flatMap((availability) => ['not_live', 'was_live'].flatMap((status) => [
      '--match-filters', eligibility + ' & availability = ' + availability + ' & live_status = ' + status,
    ]));
    await runYtDlp([
      ...filters, ...downloadArgs(format, quality), '--max-filesize', String(MAX_DOWNLOAD_BYTES),
      '--no-mtime', '-o', 'media.%(ext)s', '--', url,
    ], { directory, signal, timeout: JOB_TIMEOUT, monitorFiles: true });

    signal.throwIfAborted();
    const path = join(directory, 'media.' + format);
    const file = await stat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!file?.isFile() || !file.size) {
      throw new YoutubeError(422, 'Nie udało się przygotować pliku w wybranym formacie i limicie rozmiaru.');
    }
    if (file.size > MAX_DOWNLOAD_BYTES) throw new YoutubeError(413, 'Plik przekracza ' + MAX_DOWNLOAD_MB + ' MB. Wybierz niższą jakość lub MP3.');
    await send({ path, size: file.size, name: downloadName(info.title, id, format), format });
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.error('Could not remove a Cutroom temporary directory (%s).', error.code || 'unknown');
    } finally {
      activeJobs--;
    }
  }
}
