import { trimVideo } from './trim.mjs';
import { loopSelected, paintEffects, readEffects, resetEffects, snapshotFrame } from './editor-effects.mjs';

const byId = (id) => document.getElementById(id);
const tabs = [...document.querySelectorAll('[role=tab]')];
const fileInput = byId('file-input');
const dropZone = byId('drop-zone');
const editor = byId('editor');
const video = byId('preview');
const play = byId('play-range');
const scrubber = byId('scrubber');
const timeline = byId('timeline');
const filmstrip = byId('filmstrip');
const startHandle = byId('range-start');
const endHandle = byId('range-end');
const startInput = byId('start-time');
const endInput = byId('end-time');
const trimFormat = byId('trim-format');
const exportButton = byId('export');
const changeFile = byId('change-file');
const youtubeForm = byId('youtube-form');
const youtubeUrl = byId('youtube-url');
const youtubeFormat = byId('youtube-format');
const youtubeQuality = byId('youtube-quality');
const youtubeDownload = byId('youtube-download');
const apiUrl = document.querySelector('meta[name=cutroom-api]')?.content;
const youtubeEndpoint = apiUrl || !location.hostname.endsWith('.github.io')
  ? new URL('youtube', new URL(apiUrl || './api/', location.href)) : null;
const media = { file: null, url: '', duration: 0, start: 0, end: 0, isAudio: false, ready: false };
const results = {};
let downloadedFile;
let trimController;
let youtubeController;
let filmstripController;
let playingRange = false;

function selectTab(active, focus = false) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  if (active.id === 'youtube-tab') video.pause();
  if (focus) active.focus();
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const index = tabs.indexOf(tab);
    let next = direction ? (index + direction + tabs.length) % tabs.length : -1;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(tabs[next], true);
  });
}

function feedback(section, message = '', error = false) {
  const box = byId(section + '-feedback');
  box.hidden = !message;
  box.textContent = message;
  box.toggleAttribute('data-error', error);
}

function clearResult(section) {
  if (results[section]) URL.revokeObjectURL(results[section]);
  delete results[section];
  byId(section + '-save').removeAttribute('href');
  byId(section + '-result').hidden = true;
}

function saveResult(section, blob, filename) {
  clearResult(section);
  const link = byId(section + '-save');
  results[section] = URL.createObjectURL(blob);
  link.href = results[section];
  link.download = filename;
  byId(section + '-result').hidden = false;
  link.click();
}

function timecode(seconds) {
  const centiseconds = Math.round(seconds * 100);
  const minutes = Math.floor(centiseconds / 6000);
  const remainder = (centiseconds % 6000) / 100;
  return minutes + ':' + remainder.toFixed(2).padStart(5, '0');
}

function syncPlayback() {
  if (!media.ready) return;
  scrubber.value = video.currentTime;
  byId('playhead').value = timecode(video.currentTime);
}

function syncRange() {
  startInput.value = Number(media.start.toFixed(3));
  endInput.value = Number(media.end.toFixed(3));
  startHandle.value = media.start;
  endHandle.value = media.end;
  startHandle.setAttribute('aria-valuetext', timecode(media.start));
  endHandle.setAttribute('aria-valuetext', timecode(media.end));
  timeline.style.setProperty('--start', 100 * media.start / media.duration + '%');
  timeline.style.setProperty('--end', 100 * media.end / media.duration + '%');
}

function setAudioPreview(isAudio) {
  media.isAudio = isAudio;
  byId('video-stage').hidden = isAudio;
  byId('audio-preview').hidden = !isAudio;
  byId('video-exports').disabled = isAudio;
  byId('video-settings').hidden = isAudio;
  if (isAudio) trimFormat.value = 'mp3';
}

function setEdge(edge, value, seek) {
  if (!media.ready) return;
  const gap = Math.min(.02, media.duration);
  if (Number.isFinite(value)) {
    if (edge === 'start') media.start = Math.max(0, Math.min(value, media.end - gap));
    else media.end = Math.min(media.duration, Math.max(value, media.start + gap));
    if (seek) video.currentTime = media[edge];
  }
  syncRange();
}

function previewEvent(element, name, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const group = new AbortController();
    const finish = (error) => {
      group.abort();
      error ? reject(error) : resolve();
    };
    element.addEventListener(name, () => finish(), { signal: group.signal });
    element.addEventListener('error', () => finish(new Error('Nie można odczytać klatki.')), { signal: group.signal });
    signal.addEventListener('abort', () => finish(signal.reason), { signal: group.signal });
  });
}

async function drawFilmstrip(source, duration, signal) {
  const scratch = document.createElement('video');
  scratch.muted = true;
  scratch.preload = 'auto';
  try {
    const loaded = previewEvent(scratch, 'loadeddata', signal);
    scratch.src = source;
    await loaded;
    if (!scratch.videoWidth || !scratch.videoHeight) {
      setAudioPreview(true);
      return;
    }
    const context = filmstrip.getContext('2d');
    const count = 9;
    const width = filmstrip.width / count;
    const height = filmstrip.height;
    const scale = Math.max(width / scratch.videoWidth, height / scratch.videoHeight);
    const sw = width / scale;
    const sh = height / scale;
    for (let index = 0; index < count; index++) {
      const at = duration * (index + .5) / count;
      if (Math.abs(scratch.currentTime - at) > .01) {
        const sought = previewEvent(scratch, 'seeked', signal);
        scratch.currentTime = at;
        await sought;
      }
      if (signal.aborted) break;
      context.drawImage(scratch, (scratch.videoWidth - sw) / 2, (scratch.videoHeight - sh) / 2, sw, sh, index * width, 0, width, height);
    }
  } catch (error) {
    if (!signal.aborted) console.debug(error);
  } finally {
    scratch.removeAttribute('src');
    scratch.load();
  }
}

function openFile(file) {
  if (!file || trimController) return;
  if (!file.size) {
    feedback('trim', 'Ten plik jest pusty. Wybierz inny plik.', true);
    return;
  }
  filmstripController?.abort();
  clearResult('trim');
  video.pause();
  resetEffects();
  if (media.url) URL.revokeObjectURL(media.url);
  const isAudio = file.type.startsWith('audio/') || /\.(mp3|m4a|aac|flac|wav|ogg|opus)$/i.test(file.name);
  Object.assign(media, { file, url: URL.createObjectURL(file), ready: false, isAudio });
  byId('file-name').textContent = file.name;
  filmstrip.getContext('2d').clearRect(0, 0, filmstrip.width, filmstrip.height);
  setAudioPreview(isAudio);
  trimFormat.value = isAudio ? 'mp3' : 'mp4';
  feedback('trim', 'Otwieranie pliku…');
  video.src = media.url;
}

video.addEventListener('loadedmetadata', () => {
  if (video.currentSrc !== media.url || !Number.isFinite(video.duration) || video.duration <= 0) return;
  const duration = video.duration;
  Object.assign(media, { ready: true, duration, start: 0, end: duration });
  for (const slider of [scrubber, startHandle, endHandle]) {
    slider.max = duration;
    slider.step = 'any';
  }
  byId('media-duration').textContent = timecode(duration);
  editor.hidden = false;
  dropZone.hidden = true;
  syncRange();
  syncPlayback();
  feedback('trim');
  if (!media.isAudio) {
    filmstripController = new AbortController();
    drawFilmstrip(media.url, duration, filmstripController.signal);
  }
});

video.addEventListener('error', () => {
  if (!media.file) return;
  media.ready = false;
  editor.hidden = true;
  dropZone.hidden = false;
  feedback('trim', 'Przeglądarka nie może odtworzyć tego pliku. Spróbuj użyć MP4, WebM lub MP3.', true);
});

video.addEventListener('durationchange', () => {
  if (video.duration === Infinity && !media.ready) {
    feedback('trim', 'Nie udało się ustalić długości pliku. Wybierz plik z określoną długością.', true);
  }
});

byId('choose-file').addEventListener('click', () => fileInput.click());
changeFile.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  openFile(fileInput.files[0]);
  fileInput.value = '';
});

const hasFiles = (event) => event.dataTransfer.types.includes('Files');
for (const name of ['dragover', 'drop']) {
  window.addEventListener(name, (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
}
for (const name of ['dragenter', 'dragover']) {
  dropZone.addEventListener(name, (event) => {
    if (hasFiles(event)) dropZone.classList.add('drag-over');
  });
}
dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('drag-over');
});
dropZone.addEventListener('drop', (event) => {
  dropZone.classList.remove('drag-over');
  openFile(event.dataTransfer.files[0]);
});

for (const [edge, handle, input] of [['start', startHandle, startInput], ['end', endHandle, endInput]]) {
  handle.addEventListener('input', () => setEdge(edge, handle.valueAsNumber, true));
  handle.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowUp: 1, ArrowRight: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    setEdge(edge, media[edge] + direction * (event.shiftKey ? 1 : .1), true);
  });
  input.addEventListener('change', () => setEdge(edge, input.valueAsNumber, true));
}

scrubber.addEventListener('input', () => {
  playingRange = false;
  video.currentTime = scrubber.valueAsNumber;
});
play.addEventListener('click', async () => {
  if (!media.ready) return;
  if (!video.paused) return video.pause();
  if (video.currentTime < media.start || video.currentTime >= media.end) video.currentTime = media.start;
  playingRange = true;
  try {
    await video.play();
  } catch (error) {
    if (error.name !== 'AbortError') feedback('trim', 'Nie udało się odtworzyć pliku.', true);
  }
});
function updatePlayButton() {
  play.setAttribute('aria-label', video.paused ? 'Odtwórz fragment' : 'Wstrzymaj odtwarzanie');
  play.querySelector('use').setAttribute('href', video.paused ? '#play' : '#pause');
}
video.addEventListener('play', updatePlayButton);
video.addEventListener('pause', updatePlayButton);
video.addEventListener('seeked', syncPlayback);
let playbackFrame;
function checkPlayback() {
  if (playingRange && video.currentTime >= media.end) {
    if (loopSelected()) video.currentTime = media.start;
    else {
      video.pause();
      video.currentTime = media.end;
    }
  }
  paintEffects();
  syncPlayback();
  if (!video.paused) playbackFrame = requestAnimationFrame(checkPlayback);
}
video.addEventListener('play', () => {
  playbackFrame = requestAnimationFrame(checkPlayback);
});
video.addEventListener('pause', () => cancelAnimationFrame(playbackFrame));
video.addEventListener('ended', () => {
  if (playingRange && loopSelected()) {
    video.currentTime = media.start;
    video.play().catch(() => {});
  }
});

byId('save-frame').addEventListener('click', async () => {
  const blob = await snapshotFrame();
  if (!blob) return feedback('trim', 'Poczekaj, aż klatka pojawi się w podglądzie.', true);
  const name = media.file.name.replace(/\.[^.]+$/, '') || 'klip';
  saveResult('trim', blob, name + '-klatka.png');
  feedback('trim', 'Klatka jest gotowa.');
});

exportButton.addEventListener('click', async () => {
  if (!media.ready || trimController) return;
  setEdge('start', startInput.valueAsNumber, false);
  setEdge('end', endInput.valueAsNumber, false);
  const format = trimFormat.value;
  const progress = byId('trim-progress');
  trimController = new AbortController();
  exportButton.disabled = true;
  changeFile.disabled = true;
  clearResult('trim');
  byId('trim-job').hidden = false;
  progress.removeAttribute('value');
  feedback('trim', 'Przygotowywanie eksportu…');
  try {
    const blob = await trimVideo(media.file, {
      start: media.start, end: media.end, format, signal: trimController.signal,
      effects: readEffects(),
      onProgress: (ratio) => {
        if (progress.value === 0) feedback('trim', 'Zapisywanie fragmentu…');
        progress.value = ratio;
      },
    });
    trimController.signal.throwIfAborted();
    const name = media.file.name.replace(/\.[^.]+$/, '') || 'klip';
    saveResult('trim', blob, name + '-fragment.' + format);
    feedback('trim', 'Fragment jest gotowy.');
  } catch (error) {
    if (trimController.signal.aborted) feedback('trim', 'Eksport anulowany.');
    else {
      const message = /matches no streams|does not contain any stream/i.test(error.message)
        ? 'Ten plik nie zawiera ścieżki dla wybranego formatu.'
        : 'Eksport się nie udał. Wypróbuj krótszy fragment lub inny format.';
      feedback('trim', message, true);
      console.debug(error);
    }
  } finally {
    trimController = null;
    exportButton.disabled = false;
    changeFile.disabled = false;
    byId('trim-job').hidden = true;
  }
});
byId('cancel-trim').addEventListener('click', () => trimController?.abort());

youtubeFormat.addEventListener('change', () => {
  youtubeQuality.disabled = youtubeFormat.value === 'mp3';
});

function youtubeId(value) {
  try {
    if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
    const address = /^(?:[\w-]+\.)*(?:youtube(?:-nocookie)?\.com|youtu\.be)\//i.test(value) ? 'https://' + value : value;
    const url = new URL(address);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    let id;
    if (url.hostname === 'youtu.be' && parts.length === 1) id = parts[0];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      if (parts.length === 1 && parts[0] === 'watch') id = url.searchParams.get('v');
      if (parts.length === 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) id = parts[1];
    }
    if (['youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(url.hostname) && parts.length === 2 && parts[0] === 'embed') id = parts[1];
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
  } catch {
    return null;
  }
}

function attachmentName(response, format, id) {
  const header = response.headers.get('content-disposition') || '';
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let name = header.match(/filename="([^"]+)"/i)?.[1];
  if (encoded) {
    try { name = decodeURIComponent(encoded); } catch { /* use the quoted fallback */ }
  }
  return name?.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'youtube-' + id + '.' + format;
}

const unavailable = 'Publiczne pobieranie z YouTube jest chwilowo niedostępne.';
if (!youtubeEndpoint) feedback('youtube', unavailable);

function waitForRetry(seconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, seconds * 1000);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

async function requestYoutube(payload, signal) {
  const body = JSON.stringify(payload);
  let waitBudget = 75;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(youtubeEndpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body,
    });
    if (response.ok && /^(audio|video)\//i.test(response.headers.get('content-type') || '')) return response;
    const seconds = Number(response.headers.get('retry-after'));
    const problem = await response.json().catch(() => null);
    const retry = (response.status === 503 || response.status === 429) &&
      Number.isInteger(seconds) && seconds > 0 && seconds <= waitBudget && attempt < 3;
    if (!retry) throw new Error(problem?.error || unavailable);
    waitBudget -= seconds;
    feedback('youtube', 'Serwer jest zajęty. Wznowię próbę za ' + seconds + ' s…');
    await waitForRetry(seconds, signal);
    feedback('youtube', 'Przygotowywanie pliku z YouTube…');
  }
}

async function readYoutubeFile(response) {
  const length = Number(response.headers.get('content-length'));
  if (!response.body || !Number.isSafeInteger(length) || length <= 0) return response.blob();
  const progress = byId('youtube-progress');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let displayed = -1;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
      const percent = Math.min(100, Math.floor(bytes * 100 / length));
      progress.value = percent / 100;
      if (percent >= displayed + 5 || percent === 100) {
        feedback('youtube', 'Pobieranie pliku… ' + percent + '%');
        displayed = percent;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (bytes !== length) throw new Error('Pobieranie zostało przerwane. Spróbuj ponownie.');
  return new Blob(chunks, { type: response.headers.get('content-type') });
}

youtubeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (youtubeController) return;
  const id = youtubeId(youtubeUrl.value.trim());
  if (!id) {
    feedback('youtube', 'Wklej link do pojedynczego filmu lub Shortsa z YouTube.', true);
    youtubeUrl.focus();
    return;
  }
  if (!youtubeEndpoint) return feedback('youtube', unavailable);
  const format = youtubeFormat.value;
  youtubeController = new AbortController();
  youtubeDownload.disabled = true;
  clearResult('youtube');
  downloadedFile = null;
  byId('youtube-progress').removeAttribute('value');
  byId('youtube-job').hidden = false;
  feedback('youtube', 'Przygotowywanie pliku z YouTube…');
  try {
    const response = await requestYoutube({ url: 'https://www.youtube.com/watch?v=' + id, format, quality: youtubeQuality.value }, youtubeController.signal);
    feedback('youtube', 'Pobieranie pliku…');
    const blob = await readYoutubeFile(response);
    if (!blob.size) throw new Error('YouTube zwrócił pusty plik. Spróbuj ponownie.');
    const name = attachmentName(response, format, id);
    downloadedFile = new File([blob], name, { type: blob.type });
    saveResult('youtube', blob, name);
    feedback('youtube', 'Plik jest gotowy. Możesz go też przyciąć.');
  } catch (error) {
    if (youtubeController.signal.aborted) feedback('youtube', 'Pobieranie anulowane.');
    else feedback('youtube', error instanceof TypeError ? 'Brak połączenia z serwerem pobierania. Spróbuj ponownie.' : error.message, true);
  } finally {
    youtubeController = null;
    youtubeDownload.disabled = false;
    byId('youtube-job').hidden = true;
  }
});
byId('cancel-youtube').addEventListener('click', () => youtubeController?.abort());
byId('youtube-edit').addEventListener('click', () => {
  if (!downloadedFile) return;
  selectTab(tabs[0], true);
  if (trimController) {
    feedback('trim', 'Zakończ lub anuluj obecny eksport, aby otworzyć nowy plik.');
    return;
  }
  openFile(downloadedFile);
});
