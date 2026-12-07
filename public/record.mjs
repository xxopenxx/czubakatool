import { $, clearDownload, download, status } from './tool-ui.mjs';

const source = $('record-source');
const audio = $('record-sound');
const start = $('record-start');
const stop = $('record-stop');
const preview = $('record-preview');
const maxSize = 384 * 1024 * 1024;
let active;
let selecting = false;

function updateAudio() {
  $('record-sound-field').hidden = source.value === 'microphone';
}
source.addEventListener('change', updateAudio);

function release(stream) {
  if (stream) for (const track of stream.getTracks()) track.stop();
}

function finish() {
  if (active?.recorder.state === 'recording') active.recorder.stop();
}
stop.addEventListener('click', finish);

function showRecording(recording) {
  source.disabled = recording;
  audio.disabled = recording;
  start.hidden = recording;
  stop.hidden = !recording;
  if (!recording) {
    preview.hidden = true;
    preview.srcObject = null;
  }
}

function chooseMime(video) {
  const choices = video
    ? ['video/webm;codecs=vp8,opus', 'video/mp4', 'video/webm']
    : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return choices.find((type) => MediaRecorder.isTypeSupported(type));
}

$('record-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (active || selecting) return;
  const device = source.value;
  const screen = device === 'screen';
  const camera = device === 'camera';
  const devices = navigator.mediaDevices;
  if (!devices || typeof MediaRecorder !== 'function' || (screen && !devices.getDisplayMedia)) {
    return status('Nagrywanie z tego źródła jest niedostępne w tej przeglądarce. Wybierz inne źródło.', true);
  }
  let stream;
  selecting = true;
  start.disabled = true;
  status();
  try {
    stream = screen ? await devices.getDisplayMedia({ video: true, audio: audio.checked })
      : await devices.getUserMedia({ video: camera, audio: !camera || audio.checked });
    const video = Boolean(stream.getVideoTracks().length);
    const mimeType = chooseMime(video);
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    let bytes = 0;
    let reachedLimit = false;
    let failed = false;
    recorder.addEventListener('dataavailable', ({ data }) => {
      if (!data.size) return;
      chunks.push(data);
      bytes += data.size;
      if (bytes >= maxSize) {
        reachedLimit = true;
        finish();
      }
    });
    recorder.addEventListener('error', () => {
      failed = true;
      release(stream);
      showRecording(false);
      status('Nagrywanie zostało przerwane przez przeglądarkę.', true);
    });
    recorder.addEventListener('stop', () => {
      release(stream);
      active = null;
      showRecording(false);
      if (failed) return;
      if (!bytes) return status('Nagrano pusty plik. Spróbuj dłuższego nagrania.', true);
      const mime = chunks[0].type || recorder.mimeType;
      const extension = mime.includes('mp4') ? (video ? 'mp4' : 'm4a') : mime.includes('ogg') ? 'ogg' : 'webm';
      const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
      download(new Blob(chunks, { type: mime }), 'nagranie-' + time + '.' + extension);
      status(reachedLimit ? 'Osiągnięto limit rozmiaru. Dotychczasowe nagranie jest gotowe.' : 'Nagranie jest gotowe.');
    });
    for (const track of video ? stream.getVideoTracks() : stream.getAudioTracks()) track.addEventListener('ended', finish);
    recorder.start(1000);
    active = { recorder, stream };
    clearDownload();
    if (video) {
      preview.srcObject = stream;
      preview.hidden = false;
    }
    showRecording(true);
    status('Nagrywanie trwa.');
  } catch (error) {
    release(stream);
    if (error.name === 'NotAllowedError') status('Nie udzielono dostępu do wybranego źródła.', true);
    else status('Nie udało się uruchomić nagrywania z tego źródła.', true);
  } finally {
    selecting = false;
    start.disabled = false;
  }
});
window.addEventListener('pagehide', () => release(active?.stream));
