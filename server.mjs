import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { createQueue } from './queue.mjs';
import { createInstaller, privateIPv4, validConsole } from './install.mjs';
import { getCatalog, getDownloads } from './source.mjs';

const keyFile = resolve('.orbis-shelf.key');
try {
  await writeFile(keyFile, randomBytes(18).toString('hex'), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const token = (await readFile(keyFile, 'utf8')).trim();
if (!/^[a-f0-9]{36}$/.test(token)) throw new Error('Invalid Orbis Shelf key in ' + keyFile);
const prefix = '/' + token;
const port = Number(process.env.PORT || 8787);
const lan = process.argv.includes('--lan');
const root = resolve(process.env.DOWNLOAD_DIR || 'downloads');
const adapters = () => Object.values(networkInterfaces()).flat()
  .filter((address) => address.family === 'IPv4' && !address.internal && privateIPv4(address.address));
const lanAddresses = () => [...new Set(adapters().map((entry) => entry.address))];
const queue = createQueue(root);
const installer = createInstaller();
const style = await readFile(new URL('./style.css', import.meta.url));
const progress = await readFile(new URL('./progress.js', import.meta.url));
const statuses = { waiting: 'در صف', running: 'در حال دانلود', done: 'تکمیل شد', error: 'خطا' };
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const e = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
const fa = (n) => new Intl.NumberFormat('fa-IR').format(n);
const cleanSearch = (s) => s.toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
  .replace(/[\u200c\s-]+/g, ' ').trim();
const titleFor = (title) => title.replace(/^دانلود\s+(?:نسخه\s+(?:هک شده|اورجینال)\s+)?بازی\s+/, '')
  .replace(/\s+برای PS4.*$/i, '').trim();

let catalog;
let loading;
const details = new Map();
async function readCatalog() {
  if (catalog && Date.now() - catalog.at < 300000) return catalog;
  if (!loading) {
    loading = getCatalog().then((value) => {
      catalog = { ...value, at: Date.now() };
      return catalog;
    }, (error) => {
      if (!catalog) throw error;
      return { ...catalog, stale: true };
    }).finally(() => { loading = null; });
  }
  return loading;
}

async function readDetails(game) {
  const cached = details.get(game.id);
  if (cached && Date.now() - cached.at < 300000) return cached.value;
  if (details.size >= 40) details.delete(details.keys().next().value);
  const value = getDownloads(game).catch((error) => {
    if (details.get(game.id)?.value === value) details.delete(game.id);
    throw error;
  });
  details.set(game.id, { value, at: Date.now() });
  return value;
}

function frame(title, body, tab = 'catalog') {
  return '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + e(title) +
    ' | Orbis Shelf</title><link rel="stylesheet" href="' + prefix + '/style.css"></head><body>' +
    '<header class="bar"><div class="wrap"><a class="brand" href="' + prefix + '/"><span class="mark">◈</span>' +
    '<span dir="ltr">ORBIS SHELF</span></a><nav><a class="' + (tab === 'catalog' ? 'active' : '') + '" href="' +
    prefix + '/">کتابخانه</a><a class="' + (tab === 'jobs' ? 'active' : '') + '" href="' + prefix +
    '/jobs">دانلودها</a>' + (lan ? '<a href="' + prefix + '/ps4">تنظیم PS4</a>' : '') +
    '</nav></div></header><main class="wrap">' + body +
    '</main><footer class="wrap"><span>Orbis Shelf</span><span>منبع فهرست: P30Day</span></footer></body></html>';
}

function card(game) {
  const cover = game.cover ? '<img src="' + e(game.cover) + '" alt="" loading="lazy">' : '';
  return '<a class="card" href="' + prefix + '/game/' + game.id + '"><div class="cover">' + cover +
    '</div><div class="card-body"><span class="genre">' + e(game.categories[0] || 'PlayStation 4') +
    '</span><strong dir="auto">' + e(titleFor(game.title)) + '</strong></div></a>';
}

function library(data, query) {
  const q = cleanSearch(query);
  const matching = data.games.filter((game) => !q || cleanSearch(game.title).includes(q));
  const featured = data.games.find((game) => game.cover) || data.games[0];
  const backdrop = featured.cover ? '<img class="hero-art" src="' + e(featured.cover) + '" alt="">' : '';
  const warning = data.stale ? 'ارتباط با منبع برقرار نشد. آخرین فهرست دریافت‌شده نمایش داده می‌شود.' :
    data.failedPages.length ? 'بخشی از فهرست موقتاً در دسترس نیست.' : '';
  return frame('کتابخانه', '<section class="hero">' + backdrop + '<div class="hero-copy">' +
    '<p class="eyebrow">PLAYSTATION 4</p><h1>کتابخانهٔ بازی‌ها</h1>' +
    '<p>بازی را انتخاب کنید و فایل‌های آن را به صف دانلود کامپیوتر بفرستید.</p>' +
    '<a class="button primary" href="' + prefix + '/random">یک بازی تصادفی</a></div></section>' +
    (warning ? '<p class="notice">' + warning + '</p>' : '') +
    '<div class="section-header"><h2>' + (q ? 'نتیجهٔ جستجو' : 'بازی‌ها') +
    '<small>' + fa(matching.length) + '</small></h2><form class="search" action="' + prefix + '/">' +
    '<input type="search" name="q" aria-label="نام بازی" placeholder="نام بازی را جستجو کنید" value="' +
    e(query) + '"><button class="button">جستجو</button></form></div>' +
    (matching.length ? '<div class="grid">' + matching.map(card).join('') + '</div>' :
      '<p class="notice">بازی‌ای با این نام پیدا نشد.</p>'));
}

function gamePage(game, groups) {
  const content = groups.map((group) => '<section class="panel"><h2>' + e(group.label) + '</h2>' +
    (group.notes.length ? '<ul class="notes">' + group.notes.map((note) => '<li>' + e(note) + '</li>').join('') + '</ul>' : '') +
    '<details><summary>نمایش ' + fa(group.files.length) + ' فایل</summary><ol class="parts">' +
    group.files.map((file) => '<li><span dir="ltr">' + e(file.name) + '</span>' +
      (file.size ? ' <small dir="ltr">' + e(file.size) + '</small>' : '') + '</li>').join('') + '</ol></details>' +
    '<form method="post" action="' + prefix + '/game/' + game.id + '/queue/' + group.id + '">' +
    '<button class="button primary">افزودن به صف دانلود</button></form></section>').join('');
  return frame(titleFor(game.title), '<a class="back" href="' + prefix + '/">بازگشت به کتابخانه</a>' +
    '<div class="detail-heading">' + (game.cover ? '<img src="' + e(game.cover) + '" alt="">' : '') +
    '<div><p class="eyebrow">PLAYSTATION 4</p><h1 dir="auto">' + e(titleFor(game.title)) +
    '</h1><a href="' + e(game.url) + '" target="_blank" rel="noreferrer">صفحهٔ اصلی بازی در P30Day</a></div></div>' + content);
}

function jobRows() {
  const jobs = queue.list();
  if (!jobs.length) return '<p class="notice">صف دانلود خالی است.</p>';
  return jobs.map((job) => '<section class="panel job"><h2 dir="auto">' + e(titleFor(job.title)) + '</h2>' +
    '<p>' + e(job.label) + '</p><div class="job-status"><strong>' + statuses[job.state] + '</strong><span>' +
    fa(job.current) + ' از ' + fa(job.total) + ' فایل</span></div>' +
    (job.state === 'running' ? '<progress max="100"' + (job.size ?
      ' value="' + Math.min(100, Math.floor(job.bytes * 100 / job.size)) + '"' : '') + '></progress>' : '') +
    (job.file ? '<p class="filename" dir="ltr">' + e(job.file) + '</p>' : '') +
    (job.error ? '<p class="notice">دریافت متوقف شد. همین گروه را دوباره به صف اضافه کنید. <bdi>' +
      e(job.error) + '</bdi></p>' : '') +
    '<small class="filename"><bdi>' + e(root) + '</bdi> / <bdi>' + e(job.folder) + '</bdi></small>' +
    (lan && job.state === 'done' ? '<p><a class="button primary" href="' + prefix + '/install/' +
      job.folder + '">نصب روی PS4</a></p>' : '') + '</section>').join('');
}

function installRows(folder, input) {
  const url = prefix + '/install/' + folder;
  const setup = installer.get(folder);
  if (setup?.state === 'preparing') {
    return '<p class="notice" data-working>در حال بررسی و استخراج بسته‌ها روی کامپیوتر…</p>';
  }
  if (setup?.state !== 'ready') {
    return (setup?.error ? '<p class="notice">' + e(setup.error) + '</p>' : '') +
      '<form class="panel install-form" method="post" action="' + url + '/prepare">' +
      '<label>رمز آرشیو، در صورت نیاز <input name="password" type="password" maxlength="128" value="' +
      e(input.password) + '"></label><button class="button primary">آماده‌سازی فایل‌های PKG</button></form>';
  }
  const ips = lanAddresses();
  const options = ips.map((ip) => '<option value="' + e(ip) + '"' +
    (ip === setup.target?.pc ? ' selected' : '') + '>' + e(ip) + '</option>').join('');
  const busy = setup.packages.some((item) => item.status === 'sending');
  return setup.packages.map((item, index) => {
    const caption = '<h2 dir="auto">' + e(item.name) + '</h2><small>' + fa(item.parts.length) +
      ' فایل · ' + fa(Math.round(item.size / 1048576 * 10) / 10) + ' مگابایت</small>';
    if (item.status === 'sending') {
      return '<section class="panel" data-working>' + caption +
        '<p>در انتظار Remote Package Installer. آن را حالا روی PS4 باز کنید.</p></section>';
    }
    if (item.status === 'sent') {
      return '<section class="panel">' + caption + (item.taskId === -1
        ? '<p>کنسول اعلام کرد که این بسته از قبل نصب شده است.</p>'
        : '<p>کنسول درخواست نصب را پذیرفت. وضعیت نهایی را در اعلان‌های PS4 ببینید.</p>') + '</section>';
    }
    return '<section class="panel">' + caption + (item.error ? '<p class="notice">' + e(item.error) + '</p>' : '') +
      (!busy && options ? '<form class="install-form" method="post" action="' + url + '/send">' +
        '<input type="hidden" name="package" value="' + index + '">' +
        '<label>آدرس IP کنسول <input name="ps4" placeholder="192.168.1.20" required maxlength="15" dir="ltr" value="' +
        e(setup.target?.ps4) + '"></label>' +
        '<label>آدرس کامپیوتر <select name="pc" dir="ltr">' + options + '</select></label>' +
        '<button class="button primary">ارسال برای نصب</button></form>' : '') + '</section>';
  }).join('');
}

function installPage(folder, input, error = '') {
  return frame('نصب روی PS4', '<a class="back" href="' + prefix + '/jobs">بازگشت به دانلودها</a>' +
    '<h1>نصب روی PS4</h1><p dir="auto">' + e(titleFor(input.title)) + '</p>' +
    '<p>بعد از ارسال درخواست، Remote Package Installer را روی کنسول باز کنید. لانچر تا حدود یک دقیقه منتظر اتصال می‌ماند. کامپیوتر را تا پایان نصب روشن نگه دارید.</p>' +
    (error ? '<p class="notice">' + e(error) + '</p>' : '') +
    '<div id="jobs" data-install-monitor data-endpoint="' + prefix + '/install/' + folder + '/rows">' +
    installRows(folder, input) + '</div><script src="' + prefix + '/progress.js" defer></script>', 'jobs');
}

async function formFields(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2048) throw new Error('فرم نصب بیش از حد بزرگ است.');
  }
  return new URLSearchParams(body);
}

function reply(res, status, body, type = 'text/html; charset=utf-8', headers = {}) {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://www.p30day.ir; form-action 'self'; frame-ancestors 'none'",
    ...headers
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const transfer = /^\/transfer\/([a-f0-9]{40})\.pkg$/.exec(url.pathname);
  if (lan && transfer) return installer.serve(req, res, transfer[1]);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) {
    return reply(res, 404, 'Orbis Shelf — open the URL printed in the terminal.', 'text/plain; charset=utf-8');
  }
  const path = url.pathname.slice(prefix.length);
  if (!['GET', 'POST'].includes(req.method)) return reply(res, 405, 'Method not allowed');
  if (req.method === 'POST' && (req.headers['sec-fetch-site'] === 'cross-site' ||
       (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host))) {
    return reply(res, 403, 'Invalid origin');
  }
  try {
    const installRoute = lan && /^\/install\/(\d+-\d+)(?:\/(rows|prepare|send))?$/.exec(path);
    if (installRoute) {
      const [, folder, action] = installRoute;
      const input = queue.ready(folder);
      if (!input) return reply(res, 404, frame('نصب روی PS4', '<p class="notice">گروه دانلودشده پیدا نشد. اگر برنامه را بسته بودید، همان گروه را دوباره به صف اضافه کنید.</p>'));
      if (req.method === 'GET' && action === 'rows') return reply(res, 200, installRows(folder, input));
      if (req.method === 'GET' && !action) return reply(res, 200, installPage(folder, input));
      if (req.method !== 'POST' || !['prepare', 'send'].includes(action)) return reply(res, 405, 'Method not allowed');
      try {
        const form = await formFields(req);
        if (action === 'prepare') {
          installer.prepare(folder, input, (form.get('password') || '').slice(0, 128));
        } else {
          const pc = form.get('pc');
          const ps4 = (form.get('ps4') || '').trim();
          const adapter = adapters().find((entry) => entry.address === pc);
          if (!validConsole(ps4, adapter)) throw new Error('آدرس PS4 باید در همان زیرشبکهٔ آدرس انتخاب‌شدهٔ کامپیوتر باشد.');
          const index = form.get('package');
          if (!index || !/^\d{1,4}$/.test(index)) throw new Error('بستهٔ نصب معتبر نیست.');
          installer.send(folder, Number(index), ps4, 'http://' + pc + ':' + server.address().port);
        }
        res.writeHead(303, { Location: prefix + '/install/' + folder });
        return res.end();
      } catch (error) {
        return reply(res, 400, installPage(folder, input, error.message));
      }
    }
    if (req.method === 'GET') {
      if (lan && path === '/ps4') {
        const links = lanAddresses().map((ip) => '<li><a href="' + prefix + '/ps4/config?ip=' + ip +
          '">دریافت orbis-shelf.url برای <bdi>' + ip + '</bdi></a></li>').join('');
        return reply(res, 200, frame('تنظیم PS4', '<h1 class="page-title">تنظیم PS4</h1>' +
          '<p>آدرس شبکهٔ مشترک با کنسول را انتخاب کنید و فایل را در ریشهٔ فلش USB کپی کنید.</p>' +
          (links ? '<ul>' + links + '</ul>' : '<p class="notice">آدرس خصوصی شبکه پیدا نشد.</p>')));
      }
      if (lan && path === '/ps4/config') {
        const address = url.searchParams.get('ip');
        if (!lanAddresses().includes(address)) return reply(res, 404, 'Invalid LAN address');
        return reply(res, 200, 'http://' + address + ':' + server.address().port + prefix + '/\n',
          'text/plain; charset=utf-8', { 'Content-Disposition': 'attachment; filename="orbis-shelf.url"' });
      }
      if (path === '/style.css') return reply(res, 200, style, 'text/css; charset=utf-8');
      if (path === '/progress.js') return reply(res, 200, progress, 'application/javascript; charset=utf-8');
      if (path === '/jobs/rows') return reply(res, 200, jobRows());
      if (path === '/jobs') return reply(res, 200, frame('دانلودها', '<h1 class="page-title">دانلودها</h1>' +
        '<div id="jobs" data-endpoint="' + prefix + '/jobs/rows">' + jobRows() + '</div><script src="' +
        prefix + '/progress.js" defer></script>', 'jobs'));
      if (path === '' || path === '/') {
        return reply(res, 200, library(await readCatalog(), (url.searchParams.get('q') || '').slice(0, 120)));
      }
      if (path === '/random') {
        const { games } = await readCatalog();
        res.writeHead(302, { Location: prefix + '/game/' + games[Math.floor(Math.random() * games.length)].id });
        return res.end();
      }
    }
    const match = req.method === 'POST' ? /^\/game\/(\d+)\/queue\/(\d+)$/.exec(path) : /^\/game\/(\d+)$/.exec(path);
    if (match) {
      const { games } = await readCatalog();
      const game = games.find((entry) => entry.id === match[1]);
      if (game) {
        const groups = await readDetails(game);
        if (req.method === 'GET') return reply(res, 200, gamePage(game, groups));
        const group = groups.find((entry) => entry.id === match[2]);
        if (group) {
          queue.add(game, group);
          res.writeHead(303, { Location: prefix + '/jobs' });
          return res.end();
        }
      }
    }
    return reply(res, 404, frame('صفحه پیدا نشد', '<p class="notice">این صفحه یا گروه دانلود پیدا نشد.</p>'));
  } catch (error) {
    console.error(error.message);
    return reply(res, 502, frame('خطا', '<p class="notice">دریافت اطلاعات یا ثبت دانلود ممکن نشد. دوباره تلاش کنید.</p>' +
      '<p><bdi>' + e(error.message) + '</bdi></p><a href="' + prefix + '/">بازگشت به کتابخانه</a>'));
  }
});
server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
  const effective = server.address().port;
  console.log('Local: http://127.0.0.1:' + effective + prefix + '/');
  if (lan) {
    for (const address of lanAddresses()) {
      console.log('LAN:   http://' + address + ':' + effective + prefix + '/');
    }
  }
  console.log('Downloads:', root);
});
