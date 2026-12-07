import { $, clearDownload, download, status, stem } from './tool-ui.mjs';

const input = $('font-file');
const submit = $('font-start');
const maxBytes = 32 * 1024 * 1024;
const sfntTypes = new Map([[0x00010000, 'ttf'], [0x4f54544f, 'otf'], [0x74727565, 'ttf']]);
const woff2 = 0x774f4632;

input.addEventListener('change', () => {
  const name = input.files[0]?.name || '';
  $('font-target').textContent = /\.woff2$/i.test(name) ? 'Format wyjściowy: TTF lub OTF, zgodnie z zawartością.'
    : /\.(ttf|otf)$/i.test(name) ? 'Format wyjściowy: WOFF2.' : 'Format wyjściowy dobieramy na podstawie pliku.';
});

$('font-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  const file = input.files[0];
  if (!file || file.size < 12 || file.size > maxBytes) return status('Wybierz plik czcionki o rozmiarze do 32 MiB.', true);
  submit.disabled = input.disabled = true;
  clearDownload();
  status('Konwersja czcionki…');
  try {
    const raw = await file.arrayBuffer();
    const header = new DataView(raw);
    const signature = header.getUint32(0);
    const wrapped = signature === woff2;
    if (!wrapped && !sfntTypes.has(signature)) throw new Error('Wybierz pojedynczą czcionkę TTF, OTF lub WOFF2.');
    if (wrapped && (file.size < 48 || !sfntTypes.has(header.getUint32(4)) || header.getUint32(8) !== file.size || header.getUint32(16) > maxBytes)) {
      throw new Error('Nieprawidłowy lub zbyt duży plik WOFF2.');
    }
    const { compress, decompress } = await import('./vendor/fonts/woff2-encoder-2.0.0.mjs');
    const result = await (wrapped ? decompress(raw) : compress(raw));
    const out = new DataView(result.buffer, result.byteOffset, result.byteLength);
    const extension = wrapped ? sfntTypes.get(out.getUint32(0)) : 'woff2';
    if (!extension || !wrapped && out.getUint32(0) !== woff2) throw new Error('Konwersja nie zwróciła prawidłowej czcionki.');
    download(new Blob([result], { type: 'font/' + extension }), stem(file.name) + '.' + extension);
    status('Czcionka jest gotowa.');
  } catch (error) {
    status(error.message || 'Nie udało się przekonwertować czcionki.', true);
  } finally {
    submit.disabled = input.disabled = false;
  }
});
