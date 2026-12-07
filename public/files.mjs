import {
  BlobReader, BlobWriter, ERR_UNSAFE_FILENAME, ZipReader, ZipWriter, configure,
} from './vendor/files/zip-2.25.1.mjs';

const MiB = 1024 ** 2;
const maxInput = 64 * MiB;
const maxOutput = 128 * MiB;
const maxEntries = 200;
const zipMime = 'application/zip';
const gzipMime = 'application/gzip';
const binaryMime = 'application/octet-stream';

// Native compression streams keep this build self-contained, including on static hosting.
configure({ useWebWorkers: false, useCompressionStream: true, chunkSize: 64 * 1024 });

class FileToolError extends Error {}

function checkInput(files, multiple) {
  if (!files.length || (!multiple && files.length !== 1)) {
    throw new FileToolError('Wybierz jeden plik do tej operacji.');
  }
  if (files.length > maxEntries) throw new FileToolError('Możesz dodać najwyżej 200 plików.');
  if (files.reduce((size, file) => size + file.size, 0) > maxInput) {
    throw new FileToolError('Wybrane dane przekraczają limit 64 MiB.');
  }
}

function safeName(path, fallback = 'plik') {
  const leaf = path.replaceAll('\\', '/').split('/').at(-1).normalize('NFC');
  const cleaned = Array.from(leaf.replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, '_').trim())
    .slice(0, 180).join('').replace(/^\.+|[. ]+$/g, '');
  if (!cleaned) return fallback;
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(cleaned) ? '_' + cleaned : cleaned;
}

function uniqueName(name, used) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let result = name;
  for (let index = 2; used.has(result.toLowerCase()); index++) result = stem + ' (' + index + ')' + extension;
  used.add(result.toLowerCase());
  return result;
}

function boundedBlob(limit, type) {
  let size = 0;
  const chunks = [];
  return {
    writable: new WritableStream({
      write(chunk) {
        size += chunk.byteLength;
        if (size > limit) throw new FileToolError('Rozpakowane dane przekraczają limit lub rozmiar zapisany w archiwum.');
        chunks.push(chunk);
      },
    }),
    blob: () => new Blob(chunks, { type }),
  };
}

function checkZipPath(path) {
  const normalized = path.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized) ||
      normalized.split('/').includes('..') || /\p{Cc}/u.test(normalized)) {
    throw new FileToolError('ZIP zawiera niebezpieczną ścieżkę pliku.');
  }
}

// Paths describe archive entries. Only name is meant for a browser download.
export async function extractZip(file) {
  checkInput([file], false);
  const zip = new ZipReader(new BlobReader(file), { strictness: 'strict' });
  try {
    const entries = [];
    let count = 0;
    let expectedSize = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      if (++count > maxEntries) throw new FileToolError('ZIP zawiera więcej niż 200 wpisów.');
      checkZipPath(entry.filename);
      if (entry.encrypted) throw new FileToolError('ZIP jest zabezpieczony hasłem.');
      if (entry.symlink || (entry.unixMode && ![0, 0o100000, 0o040000].includes(entry.unixMode & 0o170000))) {
        throw new FileToolError('ZIP zawiera dowiązanie lub plik specjalny.');
      }
      if (entry.directory) continue;
      if (![0, 8].includes(entry.compressionMethod)) throw new FileToolError('ZIP używa nieobsługiwanej metody kompresji.');
      expectedSize += entry.uncompressedSize;
      if (!Number.isSafeInteger(expectedSize) || expectedSize > maxOutput) {
        throw new FileToolError('ZIP przekracza limit 128 MiB po rozpakowaniu.');
      }
      entries.push(entry);
    }

    const names = new Set();
    const output = [];
    for (const entry of entries) {
      const sink = boundedBlob(entry.uncompressedSize, binaryMime);
      await entry.getData(sink.writable, { checkSignature: true, checkOverlappingEntry: true });
      const blob = sink.blob();
      if (blob.size !== entry.uncompressedSize) throw new FileToolError('Rozmiar pliku nie zgadza się z nagłówkiem ZIP.');
      output.push({ path: entry.filename, name: uniqueName(safeName(entry.filename), names), blob });
    }
    return output;
  } catch (error) {
    if (error.message === ERR_UNSAFE_FILENAME) throw new FileToolError('ZIP zawiera niebezpieczną ścieżkę pliku.');
    throw error;
  } finally {
    await zip.close();
  }
}

export async function createZip(files) {
  checkInput(files, true);
  const zip = new ZipWriter(new BlobWriter(zipMime));
  const names = new Set();
  for (const file of files) {
    await zip.add(uniqueName(safeName(file.name), names), new BlobReader(file));
  }
  return zip.close();
}

async function changeGzip(file, compress) {
  const Codec = compress ? globalThis.CompressionStream : globalThis.DecompressionStream;
  if (!Codec) throw new FileToolError('Ta przeglądarka nie obsługuje GZIP. Otwórz stronę w aktualnej przeglądarce.');
  const sink = boundedBlob(maxOutput, compress ? gzipMime : binaryMime);
  await file.stream().pipeThrough(new Codec('gzip')).pipeTo(sink.writable);
  const name = compress ? safeName(file.name) + '.gz' : safeName(file.name.replace(/\.tgz$/i, '.tar').replace(/\.(?:gz|gzip)$/i, ''), 'rozpakowany-plik');
  return [{ name, blob: sink.blob() }];
}

const modes = {
  zip: { heading: 'Dodaj pliki do ZIP', action: 'Utwórz ZIP', kind: 'pliki', run: async (files) => [{ name: 'archiwum.zip', blob: await createZip(files) }] },
  unzip: { heading: 'Dodaj archiwum ZIP', action: 'Rozpakuj ZIP', kind: 'plik', accept: '.zip,application/zip', run: ([file]) => extractZip(file) },
  gzip: { heading: 'Dodaj plik do kompresji', action: 'Utwórz GZIP', kind: 'plik', run: ([file]) => changeGzip(file, true) },
  gunzip: { heading: 'Dodaj plik GZIP', action: 'Rozpakuj GZIP', kind: 'plik', accept: '.gz,.gzip,.tgz,application/gzip', run: ([file]) => changeGzip(file, false) },
};

function mountFileTools() {
  const el = (part) => document.getElementById('files-' + part);
  const chooser = document.getElementById('file-modes');
  const drop = el('drop');
  const input = el('input');
  const pick = el('pick');
  const run = el('run');
  const clear = el('clear');
  const status = el('status');
  const downloads = el('downloads');
  const number = new Intl.NumberFormat('pl', { maximumFractionDigits: 1 });
  const urls = [];
  let files = [];
  let mode = modes.zip;
  let busy = false;

  function message(text = '', error = false) {
    status.toggleAttribute('data-error', error);
    status.hidden = !text;
    status.textContent = text;
  }

  function resetDownloads() {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
    downloads.replaceChildren();
    el('results').hidden = true;
  }

  function fileRow(name, size, download) {
    const row = document.createElement('li');
    row.className = 'files-row';
    const details = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = name;
    const caption = document.createElement('small');
    caption.textContent = size < 1024 ? size + ' B' : size < MiB ? number.format(size / 1024) + ' KiB' : number.format(size / MiB) + ' MiB';
    details.append(title, caption);
    row.append(details);
    if (download) row.append(download);
    return row;
  }

  function selectFiles(selected) {
    resetDownloads();
    message();
    files = [];
    if (selected.length) {
      try {
        checkInput(selected, mode === modes.zip);
        files = selected;
      } catch (error) {
        message(error.message, true);
      }
    }
    el('selected').replaceChildren(...files.map((file) => fileRow(file.name, file.size)));
    el('selection').hidden = !files.length;
  }

  function updateMode() {
    mode = modes[chooser.querySelector(':checked').value];
    input.multiple = mode === modes.zip;
    input.accept = mode.accept ?? '';
    el('heading').textContent = mode.heading;
    el('hint').textContent = 'Wybierz ' + mode.kind + ' lub przeciągnij ' + (input.multiple ? 'je' : 'go') + ' tutaj.';
    pick.textContent = 'Wybierz ' + mode.kind;
    run.textContent = mode.action;
    selectFiles([]);
  }

  chooser.addEventListener('change', updateMode);
  pick.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    selectFiles(Array.from(input.files));
    input.value = '';
  });
  clear.addEventListener('click', () => {
    selectFiles([]);
    pick.focus();
  });
  for (const eventName of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    drop.addEventListener(eventName, (event) => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      if (eventName === 'dragleave' && drop.contains(event.relatedTarget)) return;
      drop.classList.toggle('drag-over', !busy && (eventName === 'dragenter' || eventName === 'dragover'));
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      if (eventName === 'drop' && !busy) selectFiles(Array.from(event.dataTransfer.files));
    });
  }

  run.addEventListener('click', async () => {
    if (busy || !files.length) return;
    resetDownloads();
    busy = chooser.disabled = pick.disabled = clear.disabled = run.disabled = true;
    message('Przetwarzanie plików…');
    try {
      const output = await mode.run(files);
      for (const item of output) {
        const link = document.createElement('a');
        const url = URL.createObjectURL(item.blob);
        urls.push(url);
        link.className = 'secondary';
        link.href = url;
        link.download = item.name;
        link.textContent = 'Pobierz';
        link.setAttribute('aria-label', 'Pobierz ' + item.name);
        downloads.append(fileRow(item.name, item.blob.size, link));
      }
      el('results').hidden = !output.length;
      message(output.length ? 'Gotowe do pobrania.' : 'Archiwum nie zawiera plików do pobrania.');
    } catch (error) {
      resetDownloads();
      message(error instanceof FileToolError ? error.message : 'Nie udało się przetworzyć pliku. Sprawdź format i stan pliku.', true);
    } finally {
      busy = chooser.disabled = pick.disabled = clear.disabled = run.disabled = false;
    }
  });
  updateMode();
}

if (typeof document !== 'undefined' && document.getElementById('file-modes')) mountFileTools();
