const coreRoot = new URL('./vendor/ffmpeg-core-0.12.10/', import.meta.url);
const wasmParts = ['ffmpeg-core.wasm.1.bin', 'ffmpeg-core.wasm.2.bin'];
const inputDir = '/cutroom-input';
const inputPath = inputDir + '/source';
const compositionAudio = 'aresample=48000,aformat=channel_layouts=stereo';

const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20'];
const aac = ['-c:a', 'aac', '-b:a', '192k'];
const opus = ['-c:a', 'libopus', '-b:a', '128k'];
const fastStart = ['-movflags', '+faststart'];
const formats = new Map([
  ['mp4', { mime: 'video/mp4', video: h264, audio: aac, muxer: fastStart }],
  ['mov', { mime: 'video/quicktime', video: h264, audio: aac, muxer: fastStart }],
  ['webm', {
    mime: 'video/webm',
    video: ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '5', '-crf', '16', '-b:v', '2M'],
    audio: opus,
  }],
  ['gif', { mime: 'image/gif', video: ['-c:v', 'gif'], muxer: ['-loop', '0'] }],
  ['mp3', { mime: 'audio/mpeg', audio: ['-c:a', 'libmp3lame', '-q:a', '2'] }],
  ['wav', { mime: 'audio/wav', audio: ['-c:a', 'pcm_s16le'] }],
  ['m4a', { mime: 'audio/mp4', audio: aac, muxer: fastStart }],
  ['flac', { mime: 'audio/flac', audio: ['-c:a', 'flac'] }],
  ['ogg', { mime: 'audio/ogg', audio: ['-c:a', 'libvorbis', '-q:a', '5'] }],
]);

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

function normalizeEffects(effects = {}) {
  if (!effects || typeof effects !== 'object' || Array.isArray(effects)) {
    throw new TypeError('Effects must be an object.');
  }
  const {
    rotation = 0, flipX = false, flipY = false, crop = null,
    speed = 1, volume = 1, maxHeight = 0, hasAudio,
  } = effects;
  if (![0, 90, 180, 270].includes(rotation) || ![0, 480, 720, 1080].includes(maxHeight)) {
    throw new RangeError('Unsupported rotation or maximum height.');
  }
  if (typeof flipX !== 'boolean' || typeof flipY !== 'boolean' ||
      (hasAudio !== undefined && typeof hasAudio !== 'boolean')) {
    throw new TypeError('Flip and audio flags must be booleans.');
  }
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 4 ||
      !Number.isFinite(volume) || volume < 0 || volume > 2) {
    throw new RangeError('Speed must be between 0.25 and 4 and volume between 0 and 2.');
  }
  let rectangle = null;
  if (crop !== null) {
    const { x, y, width, height } = crop;
    if (![x, y, width, height].every(Number.isFinite) ||
        x < 0 || y < 0 || width <= 0 || height <= 0 ||
        x >= 1 || y >= 1 || width > 1 || height > 1 ||
        x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
      throw new RangeError('Crop must be a nonempty rectangle within the original frame.');
    }
    rectangle = { x, y, width, height };
  }
  return { rotation, flipX, flipY, crop: rectangle, speed, volume, maxHeight, hasAudio };
}

function videoFilters(effects, duration, gif) {
  const { crop, rotation, flipX, flipY, maxHeight, speed } = effects;
  const filters = [];
  if (duration !== undefined) filters.push('trim=end=' + duration);
  if (crop) {
    const { x, y, width, height } = crop;
    // Resolve against decoded frames so conversion and trim need no browser metadata.
    filters.push([
      "crop=w='max(1,floor(iw*" + width + "))'",
      "h='max(1,floor(ih*" + height + "))'",
      'x=floor(iw*' + x + ')', 'y=floor(ih*' + y + ')', 'exact=1',
    ].join(':'));
  }
  if (rotation === 90) filters.push('transpose=clock');
  if (rotation === 180) filters.push('hflip', 'vflip');
  if (rotation === 270) filters.push('transpose=cclock');
  if (flipX) filters.push('hflip');
  if (flipY) filters.push('vflip');
  if (maxHeight || gif) {
    const widthScale = gif ? 'min(1,640/iw)' : '1';
    const factor = maxHeight ? 'min(' + widthScale + ',' + maxHeight + '/ih)' : widthScale;
    filters.push("scale='max(1,floor(iw*" + factor + "))':'max(1,floor(ih*" + factor + "))'");
  }
  if (speed !== 1) filters.push('settb=AVTB', 'setpts=PTS/' + speed);
  if (gif) {
    // GIF delays are quantized to 10 ms. A 70 ms minimum keeps every frame below 15 fps.
    filters.push("fps='if(gt(source_fps,0),min(source_fps*" + speed + ",100/7),100/7)'");
  } else {
    filters.push('pad=ceil(iw/2)*2:ceil(ih/2)*2');
  }
  return filters.join(',');
}

function audioFilters({ speed, volume }, duration) {
  const filters = [];
  if (duration !== undefined) filters.push('atrim=end=' + duration);
  if (speed !== 1) {
    // atempo above 2 can skip samples. Keep each stage in [0.5, 2].
    const first = Math.max(0.5, Math.min(2, speed));
    filters.push('atempo=' + first);
    if (first !== speed) filters.push('atempo=' + (speed / first));
    filters.push('asetpts=PTS-STARTPTS+STARTPTS/' + speed);
  }
  if (volume !== 1) filters.push('volume=' + volume);
  return filters.join(',');
}

function encodingArgs(format, config, effects, duration) {
  const args = [];
  const gif = format === 'gif';
  if (config.video) {
    args.push('-map', '0:V:0', '-vf', videoFilters(effects, duration, gif), ...config.video);
    if (!gif) args.push('-pix_fmt', 'yuv420p', '-fps_mode', 'vfr', '-enc_time_base', '1:90000');
  }
  // A simple audio filter only runs if the optional map resolves to a stream.
  const includeAudio = config.audio && (!config.video || (effects.hasAudio !== false && effects.volume !== 0));
  if (includeAudio) {
    args.push('-map', config.video ? '0:a:0?' : '0:a:0', ...config.audio);
    const filters = audioFilters(effects, duration);
    if (filters) args.push('-af', filters);
  }
  return args.concat(config.muxer ?? []);
}

async function probe(ffmpeg, source, entries, format) {
  const path = '/cutroom-probe.txt';
  await ffmpeg.writeFile(path, new Uint8Array());
  await ffmpeg.ffprobe([
    '-v', 'error', '-show_entries', entries, '-of', format, '-o', path, source,
  ]);
  // The pinned WASM ffprobe can report -1 even after writing a valid result.
  const data = await ffmpeg.readFile(path, 'utf8');
  await ffmpeg.deleteFile(path);
  return data.trim();
}

function usableDuration(value) {
  const seconds = Number(value);
  return seconds >= 1e-6 && seconds <= Number.MAX_SAFE_INTEGER / 1e6 ? seconds : undefined;
}

async function probeCompositionInput(ffmpeg, source, index) {
  const data = await probe(ffmpeg, source, [
    'stream=index,codec_type,width,height,sample_aspect_ratio,duration,start_time',
    'stream_disposition=attached_pic', 'stream_side_data=rotation', 'format=duration',
  ].join(':'), 'json');
  const { streams = [], format } = data ? JSON.parse(data) : {};
  const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find(s => s.codec_type === 'audio');
  if (!video && !audio) throw new Error('File ' + (index + 1) + ' contains no readable video or audio.');
  return { video, audio, duration: usableDuration(format?.duration) };
}

function joinAudio(inputs) {
  const tracks = inputs.map(({ audio }, i) => {
    if (!audio) throw new Error('File ' + (i + 1) + ' must contain audio.');
    return '[' + i + ':' + audio.index + ']' + compositionAudio + ',asetpts=PTS-STARTPTS[a' + i + ']';
  });
  const pads = tracks.map((_, i) => '[a' + i + ']').join('');
  const audioDurations = inputs.map(({ audio, duration }) => usableDuration(audio.duration) ?? duration);
  return {
    duration: totalDuration(audioDurations),
    args: [
      '-filter_complex', [...tracks, pads + 'concat=n=' + tracks.length + ':v=0:a=1[a]'].join(';'),
      '-map', '[a]', ...formats.get('mp3').audio,
    ],
  };
}

function addAudio([source, replacement]) {
  if (!source.video) throw new Error('The first file must contain video.');
  if (!replacement.audio) throw new Error('The second file must contain audio.');
  const videoDuration = usableDuration(source.video.duration);
  const boundAudio = videoDuration === undefined ? '' : ',atrim=duration=' + videoDuration.toFixed(6);
  return {
    duration: videoDuration ?? source.duration,
    args: [
      '-map', '0:' + source.video.index, '-map', '1:' + replacement.audio.index,
      '-vf', 'setpts=PTS-STARTPTS,pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-af', 'asetpts=PTS-STARTPTS,apad' + boundAudio,
      ...h264, ...aac, '-pix_fmt', 'yuv420p', '-fps_mode', 'vfr', '-enc_time_base', '1:90000',
      '-shortest', ...fastStart,
    ],
  };
}

function compositionGeometry(video) {
  const rotation = video.side_data_list?.find(s => s.rotation !== undefined)?.rotation ?? 0;
  const [sarWidth, sarHeight] = (video.sample_aspect_ratio ?? '').split(':').map(Number);
  const sar = sarWidth > 0 && sarHeight > 0 ? [sarWidth, sarHeight] : [1, 1];
  if (!video.width || !video.height || rotation % 90 !== 0) {
    throw new Error('Video join requires known frame dimensions and right-angle rotation.');
  }
  const swapped = rotation % 180 !== 0;
  return swapped ? [video.height, video.width, sar[1], sar[0]] : [video.width, video.height, ...sar];
}

function totalDuration(durations) {
  return durations.every(d => d !== undefined) ? durations.reduce((sum, d) => sum + d, 0) : undefined;
}

function joinVideo(inputs) {
  const withAudio = inputs.some(input => input.audio);
  const filters = [];
  const pads = [];
  const durations = [];
  let geometry;
  for (const [i, { video, audio, duration }] of inputs.entries()) {
    if (!video) throw new Error('File ' + (i + 1) + ' must contain video.');
    const dimensions = compositionGeometry(video);
    geometry ??= dimensions;
    const [width, height, sarWidth, sarHeight] = dimensions;
    if (width !== geometry[0] || height !== geometry[1] || sarWidth * geometry[3] !== sarHeight * geometry[2]) {
      throw new Error('Videos must have matching displayed dimensions and pixel aspect ratios to join.');
    }
    const seconds = usableDuration(video.duration) ?? duration;
    durations.push(seconds);
    filters.push('[' + i + ':' + video.index + ']setpts=PTS-STARTPTS,pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p[v' + i + ']');
    pads.push('[v' + i + ']');
    if (withAudio) {
      if (seconds === undefined) throw new Error('File ' + (i + 1) + ' needs a known video duration to align audio when joining.');
      const audioStart = Number(audio?.start_time);
      const videoStart = Number(video.start_time);
      const offset = Number.isFinite(audioStart - videoStart) ? (audioStart - videoStart).toFixed(6) : '0';
      const source = audio
        ? '[' + i + ':' + audio.index + ']asetpts=PTS-STARTPTS+(' + offset + ')/TB,aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad'
        : 'anullsrc=r=48000:cl=stereo';
      filters.push(source + ',atrim=duration=' + seconds.toFixed(6) + '[a' + i + ']');
      pads.push('[a' + i + ']');
    }
  }
  filters.push(pads.join('') + 'concat=n=' + inputs.length + ':v=1:a=' + (withAudio ? '1[v][a]' : '0[v]'));
  return {
    duration: totalDuration(durations),
    args: [
      '-filter_complex', filters.join(';'), '-map', '[v]', ...h264,
      ...(withAudio ? ['-map', '[a]', ...aac] : []),
      '-pix_fmt', 'yuv420p', '-fps_mode', 'vfr', '-enc_time_base', '1:90000', ...fastStart,
    ],
  };
}

/**
 * Export the selected interval in seconds. Crop uses normalized coordinates in the
 * source frame before applying the requested rotation. Dimensions come from FFmpeg,
 * so callers may omit videoWidth and videoHeight. Only pass hasAudio: false for a known silent source.
 */
export async function trimVideo(file, { start, end, format = 'mp4', onProgress, signal, effects } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
      end > Number.MAX_SAFE_INTEGER / 1e6 || end - start < 1e-6) {
    throw new RangeError('Select an export interval with a nonnegative start and a later end.');
  }
  return exportMedia(file, { start, duration: end - start, format, onProgress, signal, effects });
}

/** Convert the entire source. Progress emits only 0 and 1 if duration is unknown. */
export async function convertMedia(file, { format = 'mp4', onProgress, signal } = {}) {
  return exportMedia(file, { format, onProgress, signal });
}

async function exportMedia(file, { start, duration, format, onProgress, signal, effects }) {
  if (!(file instanceof Blob) || file.size === 0) {
    throw new TypeError('Select a nonempty video or audio file.');
  }
  const config = formats.get(format);
  if (!config) throw new TypeError('Unsupported export format.');
  const options = normalizeEffects(effects);
  const encoding = encodingArgs(format, config, options, duration?.toFixed(6));
  return runExport([{ name: 'source', data: file }], { format, onProgress, signal }, async ffmpeg => {
    const sourceDuration = duration ?? usableDuration(await probe(ffmpeg, inputPath, 'format=duration', 'csv=p=0'));
    const seek = start === undefined ? [] : ['-ss', start.toFixed(6)];
    // Input seeking decodes from the preceding keyframe and discards frames before start.
    return {
      duration: sourceDuration === undefined ? undefined : sourceDuration / options.speed,
      args: [...seek, '-i', inputPath, ...encoding],
    };
  });
}

/** Join clips in input order, or replace the first video's audio with the second file. */
export async function composeMedia(files, { mode, signal, onProgress } = {}) {
  const builders = { 'join-audio': joinAudio, 'add-audio': addAudio, 'join-video': joinVideo };
  if (!Object.hasOwn(builders, mode)) throw new TypeError('Unsupported composition mode.');
  if (!Array.isArray(files) || files.length < 2 || files.length > 8 || (mode === 'add-audio' && files.length !== 2)) {
    throw new RangeError(mode === 'add-audio' ? 'Select exactly two files.' : 'Select between two and eight files.');
  }
  const blobs = Array.from(files, (file, i) => {
    if (!(file instanceof Blob) || file.size === 0) throw new TypeError('File ' + (i + 1) + ' is empty or invalid.');
    return { name: 'source-' + i, data: file };
  });
  const format = mode === 'join-audio' ? 'mp3' : 'mp4';
  return runExport(blobs, { format, signal, onProgress }, async ffmpeg => {
    const paths = blobs.map(blob => inputDir + '/' + blob.name);
    const inputs = [];
    // The probe output uses one scratch path, so inspect the inputs sequentially.
    for (const [i, path] of paths.entries()) inputs.push(await probeCompositionInput(ffmpeg, path, i));
    const { args, duration } = builders[mode](inputs);
    return { duration, args: [...paths.flatMap(path => ['-i', path]), ...args] };
  });
}

async function runExport(blobs, { format, onProgress, signal }, prepare) {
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

  const output = '/cutroom-output.' + format;

  let result;
  try {
    onProgress?.(0);
    controller.signal.throwIfAborted();
    const ffmpeg = await getEngine(job);
    controller.signal.throwIfAborted();
    const mounted = await ffmpeg.mount('WORKERFS', { blobs }, inputDir);
    if (!mounted) throw new Error('The FFmpeg worker could not open the source files.');

    const { args, duration } = await prepare(ffmpeg);
    controller.signal.throwIfAborted();

    let progress = 0;
    let lastError = '';
    const trackProgress = ({ time }) => {
      if (duration === undefined) return;
      const next = Math.min(0.99, time / (duration * 1e6));
      if (!controller.signal.aborted && Number.isFinite(next) && next > progress) {
        progress = next;
        onProgress?.(progress);
      }
    };
    const trackError = ({ type, message }) => {
      if (type === 'stderr' && message && message !== 'Aborted()') lastError = message;
    };
    ffmpeg.on('progress', trackProgress);
    ffmpeg.on('log', trackError);
    try {
      const status = await ffmpeg.exec([
        '-hide_banner', '-loglevel', 'error', '-xerror', '-abort_on', 'empty_output', '-stats',
        ...args, output,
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
    result = new Blob([data], { type: formats.get(format).mime });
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
