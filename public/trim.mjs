const coreRoot = new URL('./vendor/ffmpeg-core-0.12.10/', import.meta.url);
const wasmParts = ['ffmpeg-core.wasm.1.bin', 'ffmpeg-core.wasm.2.bin'];
const inputDir = '/cutroom-input';
const inputName = 'source';

let engine;
let activeJob;

async function getEngine(job) {
  if (engine) {
    job.ffmpeg = engine;
    return engine;
  }

  const { signal } = job.controller;
  const [{ FFmpeg }, ...parts] = await Promise.all([
    import('./vendor/ffmpeg-0.12.15/classes.js'),
    ...wasmParts.map(async name => {
      const response = await fetch(new URL(name, coreRoot), { signal });
      if (!response.ok) throw new Error('Could not load FFmpeg asset ' + name + ' (HTTP ' + response.status + ').');
      return response.blob();
    }),
  ]);
  signal.throwIfAborted();

  const ffmpeg = new FFmpeg();
  job.ffmpeg = ffmpeg;
  const wasmURL = URL.createObjectURL(new Blob(parts, { type: 'application/wasm' }));
  try {
    await ffmpeg.load({
      coreURL: new URL('ffmpeg-core.js', coreRoot).href,
      wasmURL,
    });
    signal.throwIfAborted();
    await ffmpeg.createDir(inputDir);
    engine = ffmpeg;
    return ffmpeg;
  } finally {
    URL.revokeObjectURL(wasmURL);
  }
}

function resetEngine(job) {
  if (engine === job.ffmpeg) engine = undefined;
  job.ffmpeg?.terminate();
  job.ffmpeg = undefined;
}

/** Abort the active export and release its worker so a new export can start. */
export async function cancelTrim() {
  activeJob?.abort();
}

/** Export the selected interval. Start and end are in seconds. */
export async function trimVideo(file, { start, end, format = 'mp4', onProgress, signal } = {}) {
  if (!(file instanceof Blob) || file.size === 0) {
    throw new TypeError('Select a nonempty video or audio file.');
  }
  if (format !== 'mp4' && format !== 'mp3') {
    throw new TypeError('Export format must be mp4 or mp3.');
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new RangeError('Select an export interval with a nonnegative start and a later end.');
  }
  signal?.throwIfAborted();
  if (activeJob) throw new Error('An export is already running.');

  const controller = new AbortController();
  const job = {
    controller,
    ffmpeg: undefined,
    abort() {
      controller.abort(new DOMException('Export canceled.', 'AbortError'));
      resetEngine(job);
      if (activeJob === job) activeJob = undefined;
    },
  };
  activeJob = job;
  signal?.addEventListener('abort', job.abort, { once: true });

  const duration = end - start;
  const output = '/cutroom-output.' + format;
  const encoding = format === 'mp4'
    ? [
        '-map', '0:V:0', '-map', '0:a:0?',
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
      ]
    : ['-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-q:a', '2'];

  let result;
  try {
    onProgress?.(0);
    controller.signal.throwIfAborted();
    const ffmpeg = await getEngine(job);
    controller.signal.throwIfAborted();
    const mounted = await ffmpeg.mount('WORKERFS', {
      blobs: [{ name: inputName, data: file }],
    }, inputDir);
    if (!mounted) throw new Error('The FFmpeg worker could not open the source file.');

    let progress = 0;
    let lastError = '';
    const trackProgress = ({ time }) => {
      const next = Math.min(0.99, time / (duration * 1e6));
      if (!controller.signal.aborted && Number.isFinite(next) && next > progress) {
        progress = next;
        onProgress?.(progress);
      }
    };
    const trackError = ({ message }) => { lastError = message; };
    ffmpeg.on('progress', trackProgress);
    ffmpeg.on('log', trackError);
    try {
      // Input seeking decodes from the preceding keyframe and discards frames before start.
      const status = await ffmpeg.exec([
        '-hide_banner', '-loglevel', 'error', '-xerror', '-stats',
        '-ss', start.toFixed(6), '-i', inputDir + '/' + inputName,
        '-t', duration.toFixed(6), ...encoding, output,
      ]);
      if (status !== 0) {
        throw new Error(lastError || 'FFmpeg export failed with exit code ' + status + '.');
      }
    } finally {
      ffmpeg.off('progress', trackProgress);
      ffmpeg.off('log', trackError);
    }

    const data = await ffmpeg.readFile(output);
    await ffmpeg.deleteFile(output);
    await ffmpeg.unmount(inputDir);
    result = new Blob([data], { type: format === 'mp4' ? 'video/mp4' : 'audio/mpeg' });
  } catch (error) {
    controller.signal.throwIfAborted();
    controller.abort();
    resetEngine(job);
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    signal?.removeEventListener('abort', job.abort);
    if (activeJob === job) activeJob = undefined;
  }

  onProgress?.(1);
  return result;
}
