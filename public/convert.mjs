import { convertMedia } from './trim.mjs';
import { $, clearDownload, download, status, stem } from './tool-ui.mjs';

const kind = $('convert-kind');
const fileInput = $('convert-file');
const format = $('convert-format');
const submit = $('convert-start');
const formats = {
  video: { mp4: 'MP4', webm: 'WebM', mov: 'MOV', gif: 'GIF', mp3: 'MP3 · sam dźwięk', wav: 'WAV · sam dźwięk' },
  audio: { mp3: 'MP3', wav: 'WAV', m4a: 'M4A', flac: 'FLAC', ogg: 'OGG' },
  image: { png: 'PNG', jpg: 'JPG', webp: 'WebP', bmp: 'BMP' },
};
const acceptable = {
  video: 'video/*,audio/*,.mkv,.avi,.wmv,.mpg,.mpeg,.ts,.flv,.gif',
  audio: 'audio/*,video/*,.m4a,.aac,.flac,.ogg,.opus,.wma,.aiff',
  image: 'image/*,.svg,.avif,.bmp,.ico',
};
let controller;

function updateOptions() {
  const image = kind.value === 'image';
  format.replaceChildren(...Object.entries(formats[kind.value]).map(([value, label]) => new Option(label, value)));
  $('image-width-field').hidden = !image;
  $('image-quality-field').hidden = !image;
  fileInput.accept = acceptable[kind.value];
  $('convert-note').textContent = image ? 'W przypadku obrazu animowanego zapisywana jest pierwsza klatka.' : 'Przy pierwszej konwersji przeglądarka pobierze silnik FFmpeg.';
}
kind.addEventListener('change', () => { fileInput.value = ''; updateOptions(); });
format.addEventListener('change', () => {
  $('image-quality-field').hidden = kind.value !== 'image' || !['jpg', 'webp'].includes(format.value);
});
updateOptions();
format.dispatchEvent(new Event('change'));
kind.addEventListener('change', () => format.dispatchEvent(new Event('change')));

function encodeBmp(canvas, context) {
  const { width, height } = canvas;
  const pixels = context.getImageData(0, 0, width, height).data;
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = new Uint8Array(54 + stride * height);
  const header = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  header.setUint32(2, bytes.length, true);
  header.setUint32(10, 54, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, width, true);
  header.setInt32(22, -height, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  header.setUint32(34, bytes.length - 54, true);
  for (let y = 0; y < height; y++) {
    let source = y * width * 4;
    let target = 54 + y * stride;
    for (let x = 0; x < width; x++) {
      bytes[target++] = pixels[source + 2];
      bytes[target++] = pixels[source + 1];
      bytes[target++] = pixels[source];
      source += 4;
    }
  }
  return new Blob([bytes], { type: 'image/bmp' });
}

async function convertImage(file, extension, { signal }) {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    signal.throwIfAborted();
    const limit = $('image-width').valueAsNumber;
    const width = Number.isFinite(limit) ? Math.min(image.naturalWidth, limit) : image.naturalWidth;
    const height = Math.max(1, Math.round(image.naturalHeight * width / image.naturalWidth));
    if (!width || width > 16384 || height > 16384 || width * height > 32_000_000) {
      throw new Error('Obraz jest za duży. Wpisz mniejszą szerokość wyjściową.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: !['jpg', 'bmp'].includes(extension) });
    if (['jpg', 'bmp'].includes(extension)) {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, 0, 0, width, height);
    if (extension === 'bmp') return encodeBmp(canvas, context);
    const type = 'image/' + (extension === 'jpg' ? 'jpeg' : extension);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, $('image-quality').valueAsNumber / 100));
    if (!blob || blob.type !== type) throw new Error('Przeglądarka nie obsługuje zapisu w tym formacie.');
    return blob;
  } finally {
    URL.revokeObjectURL(address);
  }
}

$('convert-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (controller) return;
  const file = fileInput.files[0];
  if (!file?.size) return status('Wybierz plik do konwersji.', true);
  const extension = format.value;
  const image = kind.value === 'image';
  controller = new AbortController();
  clearDownload();
  status('Konwersja pliku…');
  $('tool-job').hidden = false;
  $('tool-progress').removeAttribute('value');
  for (const field of [submit, kind, fileInput, format, $('image-quality'), $('image-width')]) field.disabled = true;
  try {
    const options = { signal: controller.signal, format: extension, onProgress: (value) => {
      if (value > 0) $('tool-progress').value = value;
    } };
    const blob = await (image ? convertImage(file, extension, options) : convertMedia(file, options));
    controller.signal.throwIfAborted();
    download(blob, stem(file.name) + '.' + extension);
    status('Gotowe. Plik został przekonwertowany.');
  } catch (error) {
    if (controller.signal.aborted) status('Konwersja anulowana.');
    else if (image && error.name !== 'EncodingError') status(error.message, true);
    else status('Nie udało się odczytać lub przekonwertować pliku w tym formacie.', true);
  } finally {
    $('tool-job').hidden = true;
    for (const field of [submit, kind, fileInput, format, $('image-quality'), $('image-width')]) field.disabled = false;
    controller = null;
  }
});
$('tool-cancel').addEventListener('click', () => controller?.abort());
