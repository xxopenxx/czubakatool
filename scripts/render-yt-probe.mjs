import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exec = promisify(execFile);
const source = 'https://www.youtube.com/watch?v=doN4t5NKW-k';
const profiles = new Map([
  ['default', []],
  ['tv_simply', ['--extractor-args', 'youtube:player_client=tv_simply']],
  ['web_safari', ['--extractor-args', 'youtube:player_client=web_safari;webpage_client=web_safari']],
]);

async function probe() {
  const directory = await mkdtemp(join(tmpdir(), 'cutroom-render-test-'));
  try {
    for (const [name, options] of profiles) {
      const path = join(directory, name + '.m4a');
      try {
        await exec('yt-dlp', [
          '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-cookies', '--no-cookies-from-browser',
          '--no-js-runtimes', '--js-runtimes', 'node', '--no-remote-components', '--no-playlist',
          '--use-extractors', 'Youtube', '--socket-timeout', '12', '--retries', '0', '--extractor-retries', '0',
          '--no-progress', '-f', 'ba[protocol=https][ext=m4a]', '--max-filesize', '80000000',
          ...options, '-o', path, '--', source,
        ], { cwd: directory, timeout: 40000, maxBuffer: 131072 });
        console.info('YT probe %s: downloaded %d bytes', name, (await stat(path)).size);
      } catch (error) {
        const logs = error.stderr || '';
        const result = /not a bot/i.test(logs) ? 'bot verification'
          : /403/i.test(logs) ? 'HTTP 403'
          : /format is not available/i.test(logs) ? 'no eligible audio format'
          : error.killed ? 'timed out' : 'failed to produce a file';
        console.info('YT probe %s: %s', name, result);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

probe().catch(() => console.error('YT probe failed to start'));
