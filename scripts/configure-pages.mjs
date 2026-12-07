import { readFile, writeFile } from 'node:fs/promises';

const address = process.env.CUTROOM_API_URL?.trim();
if (address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/api/') {
    throw new Error('CUTROOM_API_URL must be an HTTPS URL that ends with /api/.');
  }
  const attribute = url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const path = new URL('../public/index.html', import.meta.url);
  const html = await readFile(path, 'utf8');
  await writeFile(path, html.replace('</head>', '  <meta name="cutroom-api" content="' + attribute + '">\n</head>'));
}
