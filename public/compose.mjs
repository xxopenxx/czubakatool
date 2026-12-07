import { composeMedia } from './trim.mjs';
import { $, clearDownload, download, status, stem } from './tool-ui.mjs';

const mode = $('compose-mode');
const list = $('compose-files');
const picker = $('compose-input');
const video = $('compose-video');
const audio = $('compose-audio');
const start = $('compose-start');
let files = [];
let controller;

function fileAction(label, title, handler, enabled) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'text-button';
  button.textContent = label;
  button.setAttribute('aria-label', title);
  button.disabled = !enabled || Boolean(controller);
  button.addEventListener('click', handler);
  return button;
}

function changeOrder(current, direction) {
  const next = current + direction;
  [files[current], files[next]] = [files[next], files[current]];
  render();
  list.children[next]?.querySelector('button:not(:disabled)')?.focus();
}

function render() {
  list.hidden = !files.length;
  list.replaceChildren(...files.map((file, index) => {
    const row = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = name.title = file.name;
    const actions = document.createElement('div');
    actions.append(
      fileAction('Wyżej', 'Przenieś wyżej: ' + file.name, () => changeOrder(index, -1), index > 0),
      fileAction('Niżej', 'Przenieś niżej: ' + file.name, () => changeOrder(index, 1), index < files.length - 1),
      fileAction('Usuń', 'Usuń: ' + file.name, () => { files.splice(index, 1); render(); }, true),
    );
    row.append(name, actions);
    return row;
  }));
}

function update() {
  const pair = mode.value === 'add-audio';
  $('compose-pair').hidden = !pair;
  $('compose-input-label').hidden = pair;
  picker.accept = mode.value === 'join-audio' ? 'audio/*,.m4a,.aac,.flac,.ogg,.opus' : 'video/*,.mkv,.avi,.wmv,.mpeg';
  $('compose-note').textContent = pair ? 'Nowa ścieżka zastąpi oryginalny dźwięk. Film zachowa swoją długość.'
    : mode.value === 'join-video' ? 'Dodaj od 2 do 8 klipów o tych samych rozmiarach obrazu. Wynik zapiszesz jako MP4.'
    : 'Dodaj od 2 do 8 nagrań. Wynik zapiszesz jako MP3.';
  start.textContent = pair ? 'Zapisz film z dźwiękiem' : 'Połącz pliki';
  picker.value = video.value = audio.value = '';
  files = [];
  clearDownload();
  status();
  render();
}
mode.addEventListener('change', update);
update();
picker.addEventListener('change', () => {
  const batch = [...picker.files];
  picker.value = '';
  if (files.length + batch.length > 8) return status('Możesz dodać do 8 plików.', true);
  files.push(...batch);
  status();
  render();
});

$('compose-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (controller) return;
  const operation = mode.value;
  const input = operation === 'add-audio' ? [video.files[0], audio.files[0]].filter(Boolean) : files.slice();
  if (input.length < 2) return status('Dodaj dwa pliki lub więcej, zgodnie z wybraną operacją.', true);
  controller = new AbortController();
  const assigned = [mode, picker, video, audio, start];
  for (const field of assigned) field.disabled = true;
  render();
  clearDownload();
  status('Przetwarzanie plików…');
  $('tool-job').hidden = false;
  $('tool-progress').removeAttribute('value');
  try {
    const blob = await composeMedia(input, { mode: operation, signal: controller.signal, onProgress(value) {
      if (value > 0) $('tool-progress').value = value;
    } });
    controller.signal.throwIfAborted();
    const name = operation === 'add-audio' ? stem(input[0].name) + '-z-dzwiekiem' : 'polaczone-pliki';
    download(blob, name + (operation === 'join-audio' ? '.mp3' : '.mp4'));
    status('Gotowe. Plik został zapisany.');
  } catch (error) {
    const reason = /matching displayed dimensions/.test(error.message) ? 'Wybierz klipy o tych samych wymiarach i proporcjach pikseli.' : 'Sprawdź formaty i upewnij się, że każdy plik zawiera wymaganą ścieżkę.';
    if (controller.signal.aborted) status('Operacja anulowana.');
    else status(reason, true);
  } finally {
    controller = null;
    $('tool-job').hidden = true;
    for (const field of assigned) field.disabled = false;
    render();
  }
});
$('tool-cancel').addEventListener('click', () => controller?.abort());
