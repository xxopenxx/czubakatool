export const $ = (id) => document.getElementById(id);
let downloadUrl;

export function status(message = '', error = false) {
  const feedback = $('tool-feedback');
  feedback.textContent = message;
  feedback.hidden = !message;
  feedback.toggleAttribute('data-error', error);
}

export function clearDownload() {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = undefined;
  $('tool-result').hidden = true;
  $('tool-save').removeAttribute('href');
}

export function download(blob, filename) {
  clearDownload();
  downloadUrl = URL.createObjectURL(blob);
  const link = $('tool-save');
  link.href = downloadUrl;
  link.download = filename;
  $('tool-result').hidden = false;
  link.click();
}

export function stem(name) { return name.replace(/\.[^.]+$/, '') || 'plik'; }
