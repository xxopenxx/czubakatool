import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, configure } from './vendor/files/zip-2.25.1.mjs';
import { $, clearDownload, download, status, stem } from './tool-ui.mjs';

configure({ useWebWorkers: false, useCompressionStream: true });
const modes = $('document-mode');
const input = $('document-file');
const maxFileSize = 32 * 1024 * 1024;
const maxXmlSize = 4 * 1024 * 1024;
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const epubType = 'application/epub+zip';
const office = 'http://schemas.openxmlformats.org/';
const xmlHead = '<?xml version="1.0" encoding="UTF-8"?>';

function updateMode() {
  const [from] = modes.value.split('-');
  input.accept = '.' + from;
  $('document-note').textContent = from === 'docx' || from === 'epub'
    ? 'Eksport TXT zachowuje treść tekstową. Formatowanie i obrazy pozostają w pliku źródłowym.'
    : from === 'xlsx' ? 'CSV zawiera dane z pierwszego arkusza. Formuły wymagają zapisanych wyników.'
    : 'Plik zostaje w przeglądarce.';
}
modes.addEventListener('change', () => { input.value = ''; updateMode(); });
updateMode();

const escapeXml = (text) => String(text).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const elements = (root, name) => [...root.getElementsByTagNameNS('*', name)];

function xml(text) {
  const document = new DOMParser().parseFromString(text, 'application/xml');
  if (elements(document, 'parsererror').length) throw new Error('Plik zawiera nieprawidłowy dokument XML.');
  return document;
}

function archivePath(base, href) {
  const root = 'https://cutroom.invalid/';
  const address = new URL(href, root + base);
  if (address.origin !== new URL(root).origin) throw new Error('Dokument odwołuje się do pliku poza archiwum.');
  return decodeURIComponent(address.pathname.slice(1));
}

async function readArchive(file, read) {
  const reader = new ZipReader(new BlobReader(file), { strictness: 'strict' });
  try {
    const entries = new Map();
    for await (const entry of reader.getEntriesGenerator()) {
      if (entries.size >= 1500) throw new Error('Dokument ma za dużo elementów.');
      if (entries.has(entry.filename)) throw new Error('Dokument zawiera powtarzające się wpisy.');
      entries.set(entry.filename, entry);
    }
    let total = 0;
    return await read(async (name, optional = false) => {
      const entry = entries.get(name);
      if (!entry && optional) return null;
      if (!entry || entry.encrypted || entry.directory || entry.uncompressedSize > maxXmlSize) throw new Error('Brakuje składnika dokumentu lub jest on za duży.');
      const chunks = [];
      let size = 0;
      await entry.getData(new WritableStream({ write(chunk) {
        size += chunk.byteLength;
        total += chunk.byteLength;
        if (size > maxXmlSize || size > entry.uncompressedSize || total > 12 * 1024 * 1024) throw new Error('Dokument przekracza limit rozmiaru po rozpakowaniu.');
        chunks.push(chunk);
      } }), { checkSignature: true, checkOverlappingEntry: true });
      return new Blob(chunks).text();
    });
  } finally {
    await reader.close();
  }
}

async function archive(files, type) {
  const writer = new ZipWriter(new BlobWriter(type));
  for (const [name, content] of files) {
    await writer.add(name, new TextReader(content), name === 'mimetype' ? { level: 0 } : {});
  }
  return writer.close();
}

function openXmlPackage(part, kind, mime, content, extra = []) {
  const types = '<Types xmlns="' + office + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/' + part + '" ContentType="' + mime + '"/>' + extra.map(([name, , type]) => type ? '<Override PartName="/' + name + '" ContentType="' + type + '"/>' : '').join('') + '</Types>';
  const rels = '<Relationships xmlns="' + office + 'package/2006/relationships"><Relationship Id="rId1" Type="' + office + 'officeDocument/2006/relationships/' + kind + '" Target="' + part + '"/></Relationships>';
  return [['[Content_Types].xml', xmlHead + types], ['_rels/.rels', xmlHead + rels], [part, xmlHead + content], ...extra];
}

const textBlob = (text) => new Blob([text], { type: 'text/plain;charset=utf-8' });
const splitLines = (text) => text.replace(/\r\n?/g, '\n').split('\n');

async function docxToText(file) {
  return readArchive(file, async (get) => {
    const tree = xml(await get('word/document.xml'));
    const paragraphs = elements(tree, 'p').map((p) => elements(p, 'r').map((run) => [...run.children].map((child) => {
      if (child.localName === 't') return child.textContent;
      return { tab: '\t', br: '\n', cr: '\n' }[child.localName] || '';
    }).join('')).join(''));
    return textBlob(paragraphs.join('\n'));
  });
}

async function textToDocx(file) {
  const text = await file.text();
  const body = splitLines(text).map((line) => '<w:p><w:r><w:t xml:space="preserve">' + escapeXml(line) + '</w:t></w:r></w:p>').join('');
  const content = '<w:document xmlns:w="' + office + 'wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>';
  return archive(openXmlPackage('word/document.xml', 'officeDocument', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', content), docxType);
}

async function epubToText(file) {
  return readArchive(file, async (get) => {
    const container = xml(await get('META-INF/container.xml'));
    const opfPath = elements(container, 'rootfile')[0]?.getAttribute('full-path');
    if (!opfPath) throw new Error('Nie znaleziono spisu treści EPUB.');
    const opf = xml(await get(opfPath));
    const sections = new Map(elements(opf, 'item').map((entry) => [entry.getAttribute('id'), entry.getAttribute('href')]));
    const chapters = [];
    for (const item of elements(opf, 'itemref')) {
      const href = sections.get(item.getAttribute('idref'));
      if (!href) continue;
      const chapter = xml(await get(archivePath(opfPath, href)));
      const body = elements(chapter, 'body')[0];
      if (!body) continue;
      for (const name of ['script', 'style']) for (const node of elements(body, name)) node.remove();
      const text = [...body.children].map((element) => element.textContent.trim()).filter(Boolean).join('\n');
      if (text) chapters.push(text);
    }
    if (!chapters.length) throw new Error('Nie znaleziono treści tekstowej w tym EPUB.');
    return textBlob(chapters.join('\n\n'));
  });
}

async function textToEpub(file) {
  const title = escapeXml(stem(file.name));
  const content = splitLines(await file.text()).map((line) => '<p>' + escapeXml(line) + '</p>').join('');
  const id = 'urn:uuid:' + crypto.randomUUID();
  return archive([
    ['mimetype', epubType],
    ['META-INF/container.xml', xmlHead + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['EPUB/book.opf', xmlHead + '<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + title + '</dc:title><dc:language>und</dc:language><dc:identifier id="book-id">' + id + '</dc:identifier></metadata><manifest><item id="content" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="content"/></spine></package>'],
    ['EPUB/toc.ncx', xmlHead + '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="' + id + '"/></head><docTitle><text>' + title + '</text></docTitle><navMap><navPoint id="chapter" playOrder="1"><navLabel><text>' + title + '</text></navLabel><content src="chapter.xhtml"/></navPoint></navMap></ncx>'],
    ['EPUB/chapter.xhtml', xmlHead + '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + title + '</title></head><body>' + content + '</body></html>'],
  ], epubType);
}

function parseDelimited(value, delimiter) {
  const text = value.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted && char === '"' && text[index + 1] === '"') { cell += '"'; index++; }
    else if (char === '"' && (quoted || !cell)) quoted = !quoted;
    else if (!quoted && (char === delimiter || char === '\n' || char === '\r')) {
      row.push(cell);
      cell = '';
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === '\r' && text[index + 1] === '\n') index++;
      }
    } else cell += char;
  }
  if (quoted) throw new Error('W danych tabelarycznych znajduje się niedomknięty cudzysłów.');
  if (row.length || cell || !rows.length && text.length) rows.push([...row, cell]);
  return rows;
}

function spreadsheetCell(value, delimiter) {
  let text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  // Spreadsheet apps execute formula-like fields in imported CSV/TSV.
  if (/^[\s\uFEFF]*[=+@-]/.test(text) && (typeof value !== 'number' && !/^-\d+(?:[.,]\d+)?$/.test(text))) text = "'" + text;
  return text.includes(delimiter) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

const delimitedBlob = (rows, delimiter) => new Blob([rows.map((row) => row.map((cell) => spreadsheetCell(cell, delimiter)).join(delimiter)).join('\r\n')], { type: delimiter === ',' ? 'text/csv;charset=utf-8' : 'text/tab-separated-values;charset=utf-8' });

async function changeTable(file, from, to) {
  if (from === 'json') {
    const items = JSON.parse(await file.text());
    if (!Array.isArray(items) || !items.every((item) => item && typeof item === 'object' && !Array.isArray(item))) throw new Error('JSON musi zawierać tablicę obiektów.');
    const columns = [...new Set(items.flatMap(Object.keys))];
    return delimitedBlob([columns, ...items.map((item) => columns.map((name) => Object.hasOwn(item, name) ? item[name] : ''))], to === 'tsv' ? '\t' : ',');
  }
  const text = await file.text();
  let rows = parseDelimited(text, from === 'tsv' ? '\t' : ',');
  if (from === 'csv' && (rows[0]?.length || 0) <= 1 && text.includes(';')) rows = parseDelimited(text, ';');
  if (to === 'xlsx') return rowsToXlsx(rows);
  if (!rows.length || rows[0].some((name) => !name) || new Set(rows[0]).size !== rows[0].length) throw new Error('Pierwszy wiersz musi zawierać unikalne nazwy kolumn.');
  const [headers, ...data] = rows;
  if (data.some((row) => row.length > headers.length)) throw new Error('Co najmniej jeden wiersz zawiera więcej pól niż nagłówek.');
  const output = data.map((row) => Object.fromEntries(headers.map((name, index) => [name, row[index] ?? ''])));
  return new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' });
}

function columnName(index) {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result;
  return result;
}

function rowsToXlsx(rows) {
  if (rows.length > 100000 || rows.some((row) => row.length > 2000)) throw new Error('Tabela zawiera zbyt wiele wierszy lub kolumn.');
  const sheet = rows.map((row, y) => '<row r="' + (y + 1) + '">' + row.map((value, x) => '<c r="' + columnName(x) + (y + 1) + '" t="inlineStr"><is><t xml:space="preserve">' + escapeXml(value) + '</t></is></c>').join('') + '</row>').join('');
  const main = office + 'spreadsheetml/2006/main';
  const workbook = '<workbook xmlns="' + main + '" xmlns:r="' + office + 'officeDocument/2006/relationships"><sheets><sheet name="Dane" sheetId="1" r:id="rId1"/></sheets></workbook>';
  const rels = '<Relationships xmlns="' + office + 'package/2006/relationships"><Relationship Id="rId1" Type="' + office + 'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
  return archive(openXmlPackage('xl/workbook.xml', 'officeDocument', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml', workbook, [
    ['xl/_rels/workbook.xml.rels', xmlHead + rels],
    ['xl/worksheets/sheet1.xml', xmlHead + '<worksheet xmlns="' + main + '"><sheetData>' + sheet + '</sheetData></worksheet>', 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'],
  ]), xlsxType);
}

async function xlsxToCsv(file) {
  return readArchive(file, async (get) => {
    const book = xml(await get('xl/workbook.xml'));
    const first = elements(book, 'sheet')[0];
    const id = first?.getAttributeNS(office + 'officeDocument/2006/relationships', 'id') || first?.getAttribute('r:id');
    const relations = xml(await get('xl/_rels/workbook.xml.rels'));
    const relationship = elements(relations, 'Relationship').find((rel) => rel.getAttribute('Id') === id);
    if (!relationship || relationship.getAttribute('TargetMode') === 'External') throw new Error('Nie znaleziono pierwszego arkusza.');
    const sheet = xml(await get(archivePath('xl/workbook.xml', relationship.getAttribute('Target'))));
    const sharedText = await get('xl/sharedStrings.xml', true);
    const shared = sharedText ? elements(xml(sharedText), 'si').map((node) => elements(node, 't').map((part) => part.textContent).join('')) : [];
    const rows = [];
    let cellCount = 0;
    for (const line of elements(sheet, 'row')) {
      const row = [];
      for (const cell of elements(line, 'c')) {
        const position = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
        const index = position ? [...position].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1 : row.length;
        if (index > 2000 || ++cellCount > 400000) throw new Error('Arkusz przekracza limit kolumn lub komórek.');
        const value = elements(cell, 'v')[0]?.textContent || '';
        const type = cell.getAttribute('t');
        row[index] = type === 's' ? shared[Number(value)] || '' : type === 'inlineStr' ? elements(cell, 't').map((node) => node.textContent).join('') : value;
      }
      rows.push(row);
    }
    return delimitedBlob(rows, ',');
  });
}

const conversions = { 'docx-txt': docxToText, 'txt-docx': textToDocx, 'txt-epub': textToEpub, 'epub-txt': epubToText, 'xlsx-csv': xlsxToCsv };
$('documents-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = input.files[0];
  if (!file?.size || file.size > maxFileSize) return status('Wybierz niepusty plik do 32 MiB.', true);
  const mode = modes.value;
  const [from, to] = mode.split('-');
  if (!file.name.toLowerCase().endsWith('.' + from)) return status('Wybierz plik w formacie ' + from.toUpperCase() + '.', true);
  clearDownload();
  status('Konwersja dokumentu…');
  for (const field of [modes, input, $('document-start')]) field.disabled = true;
  try {
    const result = await (conversions[mode] ? conversions[mode](file) : changeTable(file, from, to));
    download(result, stem(file.name) + '.' + to);
    status('Gotowe. Dokument został przekonwertowany.');
  } catch (error) {
    status(error instanceof SyntaxError ? 'Plik danych zawiera nieprawidłowy JSON.' : error.message || 'Konwersja dokumentu się nie udała.', true);
  } finally {
    for (const field of [modes, input, $('document-start')]) field.disabled = false;
  }
});
