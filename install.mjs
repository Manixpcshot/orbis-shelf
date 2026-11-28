import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const RPI_PORT = 12800;
const transferLifetime = 24 * 60 * 60 * 1000;
const pkgMagic = 0x7f434e54;
const run = promisify(execFile);

export function privateIPv4(value) {
  return isIPv4(value) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(value);
}

function ipv4Number(address) {
  return address.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0);
}

export function validConsole(ip, adapter) {
  if (!adapter || !privateIPv4(ip) || ip === adapter.address || !isIPv4(adapter.netmask)) return false;
  const mask = ipv4Number(adapter.netmask);
  if (!mask) return false;
  const host = ipv4Number(ip);
  const hostPart = host & ~mask;
  return (host & mask) === (ipv4Number(adapter.address) & mask) &&
    hostPart !== 0 && hostPart !== ~mask;
}

export function getRange(header, size) {
  if (!header) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  if (!match[1]) return last ? { start: Math.max(0, size - last), end: size - 1 } : null;
  const end = match[2] ? Math.min(size - 1, last) : size - 1;
  return first <= end ? { start: first, end } : null;
}

async function pkgInventory(paths) {
  const groups = new Map();
  for (const path of paths) {
    if (!/\.pkg$/i.test(path)) continue;
    const file = await lstat(path);
    if (!file.isFile() || file.size < 4) continue;
    const name = basename(path);
    const [, base, part] = /^(.*)_(\d+)\.pkg$/i.exec(name) || [];
    const key = base === undefined ? path : join(dirname(path), base);
    const entries = groups.get(key) || [];
    entries.push({ path, size: file.size, name, part: part === undefined ? 0 : Number(part) });
    groups.set(key, entries);
  }
  const packages = [];
  for (const entries of groups.values()) {
    entries.sort((a, b) => a.part - b.part);
    if (!entries.every((entry, index) => entry.part === index)) continue;
    const first = entries[0];
    const handle = await open(first.path, 'r');
    const header = Buffer.alloc(4);
    try {
      const { bytesRead } = await handle.read(header, 0, 4, 0);
      if (bytesRead !== 4 || header.readUInt32BE() !== pkgMagic) continue;
    } finally {
      await handle.close();
    }
    packages.push({ name: first.name, parts: entries, size: entries.reduce((n, entry) => n + entry.size, 0) });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

function firstVolumes(paths) {
  const archives = new Map();
  for (const path of paths) {
    if (!/\.rar$/i.test(path)) continue;
    const match = /^(.*)\.part(\d+)\.rar$/i.exec(path);
    if (!match) {
      archives.set(path, { path, part: 1 });
      continue;
    }
    const part = Number(match[2]);
    const current = archives.get(match[1]);
    if (!current || part < current.part) archives.set(match[1], { path, part });
  }
  return [...archives.values()].map(({ path, part }) => {
    if (part > 1) throw new Error('RAR: پارت اول در گروه دانلود وجود ندارد.');
    return path;
  });
}

async function extractor() {
  const defaultExe = process.platform === 'win32'
    ? join(process.env.ProgramFiles || 'C:\\Program Files', 'WinRAR', 'UnRAR.exe') : 'unrar';
  const exe = process.env.ORBIS_UNRAR || defaultExe;
  if (process.platform === 'win32') {
    let output;
    try {
      output = await run(exe, [], { timeout: 5000, windowsHide: true });
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('برای استخراج RAR، نسخهٔ به‌روز WinRAR یا UnRAR را روی کامپیوتر نصب کنید.');
      output = error;
    }
    const version = /(?:UN)?RAR\s+(\d+)\.(\d+)/i.exec(output.stdout || '');
    if (!version || Number(version[1]) < 7 || (Number(version[1]) === 7 && Number(version[2]) < 13)) {
      throw new Error('برای استخراج در ویندوز، WinRAR یا UnRAR نسخهٔ 7.13 یا بالاتر لازم است.');
    }
  }
  return exe;
}

function extract(exe, archive, destination, password) {
  return new Promise((done, fail) => {
    const child = spawn(exe,
      ['e', '-idq', '-y', '-o-', password ? '-p' + password : '-p-', '--', archive, '*.pkg', destination + sep],
      { stdio: 'ignore', windowsHide: true });
    child.once('error', (error) => fail(error.code === 'ENOENT'
      ? new Error('برای استخراج RAR، WinRAR یا unrar را روی کامپیوتر نصب کنید.')
      : new Error('اجرای ابزار استخراج ممکن نشد.')));
    child.once('exit', (code) => done(code));
  });
}

async function cachedPackages(directory) {
  const children = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const packages = [];
  for (const child of children) {
    if (!child.isDirectory() || !/^\d+$/.test(child.name)) continue;
    const target = join(directory, child.name);
    const files = (await readdir(target, { withFileTypes: true }))
      .filter((entry) => entry.isFile()).map((entry) => resolve(target, entry.name));
    packages.push(...await pkgInventory(files));
  }
  return packages;
}

async function preparePackages(input, password) {
  const packages = await pkgInventory(input.files);
  const archives = firstVolumes(input.files);
  if (!archives.length && packages.length) return packages;
  if (!archives.length) throw new Error('در این گروه فایل PKG یا RAR قابل آماده‌سازی پیدا نشد.');
  const fingerprint = createHash('sha256');
  for (const path of [...input.files].sort()) {
    const file = await lstat(path);
    if (!file.isFile()) throw new Error('یکی از فایل‌های دانلودشده در دسترس نیست.');
    fingerprint.update(JSON.stringify([basename(path), file.size, file.mtimeMs]));
  }
  const destination = join(input.directory, '.orbis-pkg-' + fingerprint.digest('hex').slice(0, 20));
  const existing = await cachedPackages(destination);
  if (existing.length) return [...packages, ...existing];
  let staging;
  try {
    const exe = await extractor();
    staging = await mkdtemp(join(input.directory, '.orbis-work-'));
    for (const [index, archive] of archives.entries()) {
      const target = join(staging, String(index));
      await mkdir(target);
      const code = await extract(exe, archive, target, password);
      if (code === 10) continue; // This archive contains no matching files.
      if (code !== 0) throw new Error('استخراج RAR انجام نشد. رمز، سلامت پارت‌ها و فضای خالی کامپیوتر را بررسی کنید.');
    }
    const extracted = await cachedPackages(staging);
    if (!extracted.length) {
      if (packages.length) return packages;
      throw new Error('در فایل‌های استخراج‌شده PKG معتبر پیدا نشد.');
    }
    try {
      await rename(staging, destination);
      staging = undefined;
    } catch (error) {
      const concurrent = await cachedPackages(destination);
      if (concurrent.length) return [...packages, ...concurrent];
      throw error;
    }
    return [...packages, ...await cachedPackages(destination)];
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

const retryable = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

export async function askConsole(ip, urls, timeout = 60000, port = RPI_PORT) {
  const limit = Date.now() + timeout;
  for (;;) {
    try {
      const response = await fetch('http://' + ip + ':' + port + '/api/install', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'direct', packages: urls })
      });
      const body = await response.text();
      // The original installer writes some errors as unquoted hexadecimal numbers.
      const message = body.match(/"error_code"\s*:\s*(0x[\da-f]+|-?\d+)/i)?.[1];
      let result;
      try { result = JSON.parse(body); } catch { /* Handle the error code separately. */ }
      if (!response.ok || result?.status !== 'success' || !Number.isInteger(result?.task_id)) {
        throw new Error('کنسول بسته را نپذیرفت' + (message ? ' (' + message + ')' : '.') +
          (typeof result?.error === 'string' ? ' ' + result.error.slice(0, 180) : ''));
      }
      return result.task_id;
    } catch (error) {
      if (retryable.has(error.cause?.code)) {
        if (Date.now() < limit) { await delay(Math.min(2500, Math.max(0, limit - Date.now()))); continue; }
        throw new Error('Remote Package Installer در این آدرس پاسخ نداد. برنامه را روی PS4 باز نگه دارید.');
      }
      if (error.name === 'TimeoutError' || error instanceof TypeError) {
        throw new Error('پاسخ کنسول نرسید. قبل از ارسال دوباره، وضعیت نصب را در اعلان‌های PS4 بررسی کنید.');
      }
      throw error;
    }
  }
}

export function createInstaller() {
  const preparations = new Map();
  const transfers = new Map();

  return {
    get: (folder) => preparations.get(folder),
    prepare(folder, input, password) {
      const previous = preparations.get(folder);
      if (previous && previous.state !== 'failed') return previous;
      if ([...preparations.values()].filter((item) => item.state === 'preparing').length) {
        throw new Error('آماده‌سازی یک بسته در حال انجام است.');
      }
      const view = { state: 'preparing' };
      preparations.set(folder, view);
      void preparePackages(input, password).then((packages) => {
        view.packages = packages;
        view.state = 'ready';
      }, (error) => {
        view.error = error.message;
        view.state = 'failed';
      });
      return view;
    },
    send(folder, index, ps4, origin) {
      const setup = preparations.get(folder);
      const item = setup?.packages?.[index];
      if (!item) throw new Error('بستهٔ آماده برای نصب پیدا نشد.');
      if (item.status === 'sending' || item.status === 'sent') return;
      if (setup.packages.some((entry) => entry.status === 'sending')) throw new Error('یک درخواست نصب از همین گروه در حال ارسال است.');
      const now = Date.now();
      for (const [id, transfer] of transfers) if (transfer.expires <= now) transfers.delete(id);
      if (transfers.size + item.parts.length > 128) throw new Error('تعداد انتقال‌های فعال زیاد است.');
      const urls = item.parts.map((file) => {
        const id = randomBytes(20).toString('hex');
        transfers.set(id, { file, ps4, expires: now + transferLifetime });
        return origin + '/transfer/' + id + '.pkg';
      });
      item.status = 'sending';
      item.error = undefined;
      setup.target = { ps4, pc: new URL(origin).hostname };
      void askConsole(ps4, urls).then((taskId) => {
        item.taskId = taskId;
        item.status = 'sent';
      }, (error) => {
        item.error = error.message;
        item.status = 'error';
      });
    },
    async serve(req, res, id) {
      const transfer = transfers.get(id);
      const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '');
      if (!transfer || transfer.expires <= Date.now() || transfer.ps4 !== ip ||
          !['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(404).end();
        return;
      }
      const { file } = transfer;
      const range = getRange(req.headers.range, file.size);
      if (!range) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + file.size }).end();
        return;
      }
      const headers = {
        'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes',
        'Content-Length': range.end - range.start + 1, 'Cache-Control': 'no-store'
      };
      if (req.headers.range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + file.size;
      res.writeHead(req.headers.range ? 206 : 200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      await pipeline(createReadStream(file.path, range), res).catch(() => {});
    }
  };
}
