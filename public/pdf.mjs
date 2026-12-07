const root = new URL('./vendor/pdf/', import.meta.url);
const pdfjsRoot = new URL('./pdfjs-5.7.284/', root);
const maxInput = 100 * 1024 * 1024;
const maxImages = 80;
const maxFiles = 40;
const maxZip = 150 * 1024 * 1024;
const tools = {
  merge: { title: 'Połącz pliki PDF', description: 'Dodaj co najmniej dwa pliki i ustaw ich kolejność.', action: 'Połącz PDF', multiple: true },
  split: { title: 'Podziel plik PDF', description: 'Wyodrębnij wybrane strony do jednego PDF-u albo zapisz zakresy jako osobne pliki.', action: 'Wyodrębnij strony' },
  rotate: { title: 'Obróć strony PDF', description: 'Wybierz kąt obrotu i wskaż strony, które chcesz obrócić.', action: 'Obróć PDF' },
  number: { title: 'Dodaj numery stron', description: 'Numery pojawią się na dole wybranych stron i będą odpowiadać ich kolejności w dokumencie.', action: 'Dodaj numerację' },
  'to-pdf': { title: 'Zamień obrazy na PDF', description: 'Dodaj pliki JPG lub PNG. Każdy obraz utworzy osobną stronę w wybranej kolejności.', action: 'Utwórz PDF', multiple: true },
  'to-images': { title: 'Zamień PDF na obrazy', description: 'Zapisz strony jako PNG lub JPG. Wiele obrazów otrzymasz w jednym ZIP-ie.', action: 'Utwórz obrazy' },
};

const byId = (id) => document.getElementById(id);
const form = document.querySelector('.pdf-form');
const buttons = [...document.querySelectorAll('[data-tool]')];
const fields = byId('pdf-fields');
const drop = byId('pdf-drop');
const input = byId('pdf-input');
const fileList = byId('pdf-files');
const pick = byId('pdf-pick');
const range = byId('pdf-range');
const angle = byId('pdf-angle');
const imageFormat = byId('pdf-format');
const separate = byId('pdf-separate');
const submit = byId('pdf-submit');
const feedback = byId('pdf-feedback');
const result = byId('pdf-result');
const download = byId('pdf-download');
let tool = 'merge';
let files = [];
let busy = false;
let outputUrl;

class ToolError extends Error {}

function notice(message = '', isError = false) {
  feedback.textContent = message;
  feedback.toggleAttribute('data-error', isError);
  feedback.hidden = !message;
}

function clearResult() {
  if (outputUrl) URL.revokeObjectURL(outputUrl);
  outputUrl = undefined;
  download.removeAttribute('href');
  result.hidden = true;
}

function showResult(blob, name) {
  outputUrl = URL.createObjectURL(blob);
  download.href = outputUrl;
  download.download = name;
  byId('pdf-result-name').textContent = name;
  result.hidden = false;
}

function moveControls(index, file) {
  const actions = document.createElement('div');
  actions.className = 'pdf-file-actions';
  const choices = tools[tool].multiple
    ? [['W górę', -1], ['W dół', 1], ['Usuń', 0]]
    : [['Usuń', 0]];
  for (const [label, offset] of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.setAttribute('aria-label', label + ' — ' + file.name);
    const next = index + offset;
    button.disabled = next < 0 || next >= files.length;
    button.addEventListener('click', () => {
      if (offset) [files[index], files[next]] = [files[next], files[index]];
      else files.splice(index, 1);
      renderFiles();
      clearResult();
      notice();
      const row = fileList.children[Math.min(next, files.length - 1)];
      const target = [...(row?.querySelectorAll('button:not(:disabled)') || [])]
        .find((candidate) => candidate.textContent === label);
      (target || row?.querySelector('button:not(:disabled)') || pick).focus();
    });
    actions.append(button);
  }
  return actions;
}

function renderFiles() {
  fileList.replaceChildren();
  fileList.hidden = !files.length;
  for (const [index, file] of files.entries()) {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'pdf-file-name';
    name.textContent = file.name;
    row.append(name, moveControls(index, file));
    fileList.append(row);
  }
}

function selectTool(next) {
  tool = next;
  const { title, description, multiple, action } = tools[tool];
  const images = tool === 'to-pdf';
  const pages = tool === 'split' || tool === 'rotate' || tool === 'number' || tool === 'to-images';
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  byId('pdf-tool-title').textContent = title;
  byId('pdf-description').textContent = description;
  input.multiple = Boolean(multiple);
  input.accept = images ? '.jpg,.jpeg,.png,image/jpeg,image/png' : '.pdf,application/pdf';
  pick.textContent = images ? 'Wybierz obrazy' : multiple ? 'Wybierz pliki PDF' : 'Wybierz plik PDF';
  submit.textContent = action;
  byId('pdf-options').hidden = !pages;
  byId('pdf-range-field').hidden = !pages;
  byId('pdf-angle-field').hidden = tool !== 'rotate';
  byId('pdf-format-field').hidden = tool !== 'to-images';
  byId('pdf-split-field').hidden = tool !== 'split';
  byId('pdf-range-help').textContent = tool === 'split'
    ? 'Wpisz numery stron lub zakresy oddzielone przecinkami.'
    : 'Pozostaw puste, aby użyć wszystkich stron.';
  files = [];
  range.value = '';
  angle.value = '90';
  imageFormat.value = 'png';
  separate.checked = false;
  renderFiles();
  clearResult();
  notice();
}

function addFiles(added) {
  if (busy || !added.length) return;
  const images = tool === 'to-pdf';
  const allowed = images ? /\.(?:jpe?g|png)$/i : /\.pdf$/i;
  if (added.some((file) => !allowed.test(file.name) || !file.size)) {
    return notice(images ? 'Wybierz niepuste pliki JPG lub PNG.' : 'Wybierz niepuste pliki PDF.', true);
  }
  if (!tools[tool].multiple && added.length !== 1) return notice('Wybierz jeden plik PDF.', true);
  const next = tools[tool].multiple ? [...files, ...added] : added;
  if (next.length > maxFiles) return notice('Możesz dodać maksymalnie 40 plików.', true);
  if (next.reduce((total, file) => total + file.size, 0) > maxInput) {
    return notice('Łączny rozmiar plików może wynosić maksymalnie 100 MB.', true);
  }
  files = next;
  renderFiles();
  clearResult();
  notice();
}

function pageGroups(value, count) {
  if (!value.trim()) {
    if (tool === 'split') throw new ToolError('Podaj numery stron do wyodrębnienia.');
    return [[0, count - 1]];
  }
  return value.split(',').map((part) => {
    const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new ToolError('Użyj zapisu w rodzaju 1–3, 5, 8–10.');
    const first = Number(match[1]);
    const last = Number(match[2] ?? first);
    if (first < 1 || last < first || last > count) {
      throw new ToolError('Podaj rosnące zakresy stron od 1 do ' + count + '.');
    }
    return [first - 1, last - 1];
  });
}

function pageIndexes(groups) {
  const pages = new Set();
  for (const [first, last] of groups) {
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return [...pages];
}

const baseName = (file) => file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'dokument';
const pdfBlob = (data) => new Blob([data], { type: 'application/pdf' });
const read = async (file) => new Uint8Array(await file.arrayBuffer());

async function openPdf(PDFDocument, file) {
  try {
    const doc = await PDFDocument.load(await read(file), { updateMetadata: false });
    if (!doc.getPageCount()) throw new Error('Empty PDF');
    return doc;
  } catch (error) {
    const issue = /encrypted/i.test(error.message) ? 'PDF jest zabezpieczony hasłem' : 'Nie można otworzyć PDF-u';
    throw new ToolError(issue + ' („' + file.name + '”).');
  }
}

async function copyPages(PDFDocument, doc, indexes) {
  const resultDoc = await PDFDocument.create();
  for (const page of await resultDoc.copyPages(doc, indexes)) resultDoc.addPage(page);
  return resultDoc.save();
}

async function zip(entries) {
  const { zipSync } = await import(new URL('./fflate-0.8.2.mjs', root));
  return new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' });
}

async function rasterize(file, value, format) {
  const pdfjs = await import(new URL('./pdf.min.mjs', pdfjsRoot));
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', pdfjsRoot).href;
  const task = pdfjs.getDocument({
    data: await read(file),
    cMapUrl: new URL('./cmaps/', pdfjsRoot).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./standard_fonts/', pdfjsRoot).href,
    iccUrl: new URL('./iccs/', pdfjsRoot).href,
    wasmUrl: new URL('./wasm/', pdfjsRoot).href,
    isEvalSupported: false,
    canvasMaxAreaInBytes: 64 * 1024 * 1024,
    stopAtErrors: true,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      throw new ToolError(error.name === 'PasswordException' ? 'PDF jest zabezpieczony hasłem.' : 'Nie można otworzyć tego PDF-u.');
    }
    const indexes = pageIndexes(pageGroups(value, doc.numPages));
    if (indexes.length > maxImages) throw new ToolError('Wybierz maksymalnie 80 stron do jednego eksportu.');
    const images = Object.create(null);
    const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
    let total = 0;
    for (const [index, pageNumber] of indexes.entries()) {
      notice('Renderowanie strony ' + (index + 1) + ' z ' + indexes.length + '…');
      const page = await doc.getPage(pageNumber + 1);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 2048 / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      try {
        await page.render({ canvas, viewport, background: '#fff' }).promise;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.9));
        if (!blob || blob.type !== mime) throw new ToolError('Przeglądarka nie mogła zapisać obrazu w wybranym formacie.');
        const name = 'strona-' + String(pageNumber + 1).padStart(String(doc.numPages).length, '0') + '.' + format;
        if (indexes.length === 1) return { blob, name: baseName(file) + '-' + name };
        total += blob.size;
        if (total > maxZip) throw new ToolError('Obrazy przekroczyły limit rozmiaru. Wybierz mniej stron lub format JPG.');
        images[name] = new Uint8Array(await blob.arrayBuffer());
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
    return { blob: await zip(images), name: baseName(file) + '-obrazy.zip' };
  } finally {
    await task.destroy();
  }
}

async function embedImage(doc, file) {
  try {
    const data = await read(file);
    if (/\.png$/i.test(file.name)) {
      if (data.length < 24) throw new Error('PNG header');
      const view = new DataView(data.buffer);
      const width = view.getUint32(16);
      const height = view.getUint32(20);
      if (!width || !height || width * height > 24_000_000) {
        throw new ToolError('Zmniejsz obraz PNG do maksymalnie 24 megapikseli („' + file.name + '”).');
      }
      return await doc.embedPng(data);
    }
    return await doc.embedJpg(data);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError('Nie można otworzyć obrazu („' + file.name + '”).');
  }
}

function drawPageNumber(page, label, font, degrees) {
  const { x, y, width, height } = page.getCropBox();
  const rotation = (page.getRotation().angle % 360 + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  const viewWidth = sideways ? height : width;
  const viewHeight = sideways ? width : height;
  const size = Math.min(10, viewWidth / (2 * font.widthOfTextAtSize(label, 1)), viewHeight / 6);
  const center = (viewWidth - font.widthOfTextAtSize(label, size)) / 2;
  const bottom = Math.min(18, viewHeight / 12);

  // Map the visible text baseline back into the rotated page's coordinates.
  const [left, baseline] = {
    0: [center, bottom],
    90: [width - bottom, center],
    180: [width - center, height - bottom],
    270: [bottom, height - center],
  }[rotation];
  page.drawText(label, { x: x + left, y: y + baseline, size, font, rotate: degrees(rotation) });
}

async function processFiles() {
  if (tool === 'to-images') return rasterize(files[0], range.value, imageFormat.value);
  const { PDFDocument, StandardFonts, degrees } = await import(new URL('./pdf-lib-1.17.1.mjs', root));
  if (tool === 'merge' || tool === 'to-pdf') {
    const out = await PDFDocument.create();
    for (const [index, file] of files.entries()) {
      notice('Przetwarzanie pliku ' + (index + 1) + ' z ' + files.length + '…');
      if (tool === 'merge') {
        const source = await openPdf(PDFDocument, file);
        for (const page of await out.copyPages(source, source.getPageIndices())) out.addPage(page);
      } else {
        const image = await embedImage(out, file);
        const size = image.scale(Math.min(0.75, 1440 / Math.max(image.width, image.height)));
        out.addPage([size.width, size.height]).drawImage(image, { x: 0, y: 0, ...size });
      }
    }
    return { blob: pdfBlob(await out.save()), name: tool === 'merge' ? 'polaczone.pdf' : 'obrazy.pdf' };
  }

  const [file] = files;
  const doc = await openPdf(PDFDocument, file);
  const groups = pageGroups(range.value, doc.getPageCount());
  if (tool === 'number') {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const index of pageIndexes(groups)) {
      drawPageNumber(doc.getPage(index), String(index + 1), font, degrees);
    }
    return { blob: pdfBlob(await doc.save()), name: baseName(file) + '-numeracja.pdf' };
  }
  if (tool === 'rotate') {
    for (const index of pageIndexes(groups)) {
      const page = doc.getPage(index);
      page.setRotation(degrees((page.getRotation().angle + Number(angle.value) + 360) % 360));
    }
    return { blob: pdfBlob(await doc.save()), name: baseName(file) + '-obrocony.pdf' };
  }
  if (!separate.checked) {
    return { blob: pdfBlob(await copyPages(PDFDocument, doc, pageIndexes(groups))), name: baseName(file) + '-strony.pdf' };
  }
  if (groups.length > maxFiles) throw new ToolError('Podaj maksymalnie 40 osobnych zakresów.');
  const entries = Object.create(null);
  let total = 0;
  for (const [index, [first, last]] of groups.entries()) {
    const data = await copyPages(PDFDocument, doc, pageIndexes([[first, last]]));
    total += data.byteLength;
    if (total > maxZip) throw new ToolError('Pliki przekroczyły limit rozmiaru ZIP. Wybierz mniej stron.');
    entries[String(index + 1).padStart(2, '0') + '-strony-' + (first + 1) + '-' + (last + 1) + '.pdf'] = data;
  }
  return { blob: await zip(entries), name: baseName(file) + '-strony.zip' };
}

for (const button of buttons) button.addEventListener('click', () => {
  if (!busy && tool !== button.dataset.tool) selectTool(button.dataset.tool);
});
pick.addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  addFiles([...input.files]);
  input.value = '';
});
for (const event of ['dragover', 'drop']) {
  document.addEventListener(event, (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
}
drop.addEventListener('dragover', () => { if (!busy) drop.classList.add('drag-over'); });
drop.addEventListener('dragleave', (event) => {
  if (!drop.contains(event.relatedTarget)) drop.classList.remove('drag-over');
});
drop.addEventListener('drop', (event) => {
  drop.classList.remove('drag-over');
  if (event.dataTransfer) addFiles([...event.dataTransfer.files]);
});
for (const control of [range, angle, imageFormat, separate]) control.addEventListener('input', () => {
  clearResult();
  notice();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  if (!files.length || (tool === 'merge' && files.length < 2)) {
    return notice(tool === 'merge' ? 'Dodaj co najmniej dwa pliki PDF.' : 'Najpierw wybierz plik wejściowy.', true);
  }
  clearResult();
  busy = true;
  fields.disabled = true;
  for (const button of buttons) button.disabled = true;
  notice('Przetwarzanie…');
  try {
    const { blob, name } = await processFiles();
    showResult(blob, name);
    notice('Plik jest gotowy do pobrania.');
    download.focus();
  } catch (error) {
    notice(error instanceof ToolError ? error.message : 'Nie udało się przetworzyć pliku w tej przeglądarce.', true);
  } finally {
    busy = false;
    fields.disabled = false;
    for (const button of buttons) button.disabled = false;
  }
});

selectTool(tool);
