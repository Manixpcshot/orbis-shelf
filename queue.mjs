import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { downloadUrl } from './source.mjs';

export async function openDownload(value, options = {}) {
  let url = downloadUrl(value);
  for (let hop = 0; url && hop < 5; hop++) {
    const response = await fetch(url, { ...options, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    url = downloadUrl(response.headers.get('location') || '/', url);
  }
  throw new Error('Unsupported file server redirect');
}

function localName(name) {
  // Strip path characters and Windows device names from server-supplied names.
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  if (!safe || safe.length > 180) throw new Error('Unsupported file name');
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(safe) ? '_' + safe : safe;
}

async function saveFile(file, folder, update) {
  const path = resolve(folder, localName(file.name));
  const temporary = path + '.partial';
  const existing = await stat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing?.isFile() && existing.size > 0) {
    update(existing.size, existing.size);
    return;
  }
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 30000);
  let response;
  try {
    response = await openDownload(file.url, { signal: controller.signal });
  } finally {
    clearTimeout(deadline);
  }
  const type = response.headers.get('content-type') || '';
  if (response.status !== 200 || !response.body || /^(text\/|application\/(?:json|xml|xhtml))/i.test(type)) {
    await response.body?.cancel();
    throw new Error('File server returned HTTP ' + response.status + ' (' + type + ')');
  }
  const size = Number(response.headers.get('content-length')) || 0;
  let bytes = 0;
  try {
    await pipeline(response.body, new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        update(bytes, size);
        callback(null, chunk);
      }
    }), createWriteStream(temporary));
    if (!bytes || (size && bytes !== size)) throw new Error('Incomplete download');
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export function createQueue(root) {
  const jobs = [];
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const next = jobs.find(({ view }) => view.state === 'waiting');
        if (!next) return;
        const { group, view } = next;
        view.state = 'running';
        try {
          const folder = resolve(root, view.folder);
          await mkdir(folder, { recursive: true });
          for (const [i, file] of group.files.entries()) {
            view.current = i + 1;
            view.file = file.name;
            view.bytes = view.size = 0;
            await saveFile(file, folder, (bytes, size) => {
              view.bytes = bytes;
              view.size = size;
            });
          }
          view.state = 'done';
        } catch (error) {
          view.error = error.message;
          view.state = 'error';
        }
      }
    } finally {
      running = false;
    }
  }

  return {
    list: () => jobs.map(({ view }) => view).reverse(),
    ready(folder) {
      const job = jobs.find(({ view }) => view.folder === folder && view.state === 'done');
      if (!job) return null;
      const directory = resolve(root, folder);
      const password = job.group.notes?.join(' ').match(/رمز(?:\s+فایل)?\s*[:：]\s*([\w.@+-]+)/)?.[1] || '';
      return { directory, password, title: job.view.title,
        files: job.group.files.map((file) => resolve(directory, localName(file.name))) };
    },
    add(game, group) {
      const active = jobs.filter(({ view }) => ['waiting', 'running'].includes(view.state));
      const folder = game.id + '-' + group.id;
      if (active.some(({ view }) => view.folder === folder)) return;
      if (active.length >= 10) throw new Error('Download queue is full');
      if (jobs.length >= 30) jobs.splice(jobs.findIndex(({ view }) => !active.some((job) => job.view === view)), 1);
      jobs.push({ group, view: { title: game.title, label: group.label,
        total: group.files.length, current: 0, bytes: 0, size: 0, state: 'waiting', folder } });
      void drain();
    }
  };
}
