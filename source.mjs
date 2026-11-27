import { load } from 'cheerio';

const origin = 'https://www.p30day.ir';
const tag = '/tag/' + encodeURIComponent('دانلود-بازی-های-کپی-خور-ps4');
const listing = [origin + tag, origin + tag + '/page/2'];
const postPattern = /^\/[\w-]+-\d+\.html$/i;
const filePattern = /\.(?:rar|pkg|zip|7z|r\d{2}|z\d{2}|\d{3})$/i;
const clean = (value) => value.replace(/\s+/g, ' ').trim();

export function downloadUrl(value, base = origin) {
  try {
    const url = new URL(value, base);
    const host = url.hostname;
    const fileHost = /^dl[a-z0-9]+\.dlget\.ir$/.test(host) ||
      /^dl[a-z0-9]+\.thesuperboffers\.com$/.test(host) ||
      /^(dl2p30day\.112|dla-p30day\.113|dl5p30day\.115|p30daydld\.146)\.ir\.cdn\.ir$/.test(host) ||
      /^edge\d+\.(112|113|115|146)\.ir\.cdn\.ir$/.test(host);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        fileHost && filePattern.test(url.pathname)) return url;
  } catch { /* Ignore malformed links from the source. */ }
  return null;
}

export function parseListing(html) {
  const $ = load(html);
  return $('article.modernPreview').toArray().flatMap((article) => {
    const anchor = $(article).find('h2 a[href]').first();
    const title = clean(anchor.text());
    const id = $(article).attr('id')?.match(/^post_(\d+)$/)?.[1];
    const url = new URL(anchor.attr('href') || '/', origin);
    if (url.origin !== origin || !postPattern.test(url.pathname) || !id ||
        !/بازی/.test(title) || !/PS4/i.test(title) || /آموزش|فریمور/.test(title)) return [];
    const image = $(article).find('img[alt]').toArray().map((node) => {
      return $(node).attr('data-src') || $(node).attr('src') || '';
    }).find((path) => path.includes('/wp-content/uploads/'));
    const cover = image ? new URL(image, origin) : null;
    const categories = $(article).find('a[rel~="category"]').toArray()
      .map((node) => clean($(node).text()))
      .filter((name) => /^بازی .+ PS4$/.test(name));
    const fallbackTitle = url.pathname.replace(/^\//, '').replace(/-ps4-\d+\.html$/i, '')
      .replace(/-/g, ' ').toUpperCase();
    const displayTitle = /بازی\s+برای PS4$/i.test(title)
      ? title.replace(/بازی\s+برای PS4$/i, 'بازی ' + fallbackTitle + ' برای PS4') : title;
    return [{ id, title: displayTitle, url: url.href, cover: cover?.origin === origin ? cover.href : '', categories }];
  });
}

export function parseDownloads(html, url) {
  const $ = load(html);
  const groups = [];
  let previous;
  let group;
  let seen;
  for (const section of $('.milasset').toArray()) {
    // Some articles put a heading and its table in adjacent wrappers.
    if (!group || group.files.length || section.parent !== previous?.parent) {
      group = undefined;
      seen = undefined;
    }
    previous = section;
    for (const node of $(section).find('h2, h3, h4, p, li, a[href]').toArray()) {
      const el = $(node);
      if (el.closest('.milasset').get(0) !== section) continue;
      if (/^h[234]$/.test(node.name)) {
        const label = clean(el.text()).replace(/\s*کپی کردن لینک ها\s*/g, '');
        if (!/دانلود/.test(label)) continue;
        group = { id: String(groups.length + 1), label, notes: [], files: [] };
        groups.push(group);
        seen = new Set();
      } else if (group && node.name === 'a') {
        const link = downloadUrl(el.attr('href'), url);
        if (!link || seen.has(link.href)) continue;
        let name;
        try {
          name = decodeURIComponent(link.pathname.split('/').pop());
        } catch {
          continue;
        }
        seen.add(link.href);
        const row = el.closest('tr');
        const part = clean(row.find('td').eq(0).text());
        const size = clean(row.find('td').eq(1).text());
        group.files.push({ part: /^\d+$/.test(part) ? Number(part) : null, size, name, url: link.href });
      } else if (group && group.notes.length < 8) {
        const note = clean(el.text());
        if (/رمز|فیرمور|فریمور|CUSA|PPSA|کنسول|پشت[یي]بان/i.test(note) && !group.notes.includes(note)) {
          group.notes.push(note);
        }
      }
    }
  }
  return groups.filter((group) => group.files.length);
}

async function htmlAt(url) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'Accept': 'text/html', 'User-Agent': 'OrbisShelf/0.1 (local catalog reader)' }
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('P30Day HTTP ' + response.status);
  }
  return response.text();
}

export async function getCatalog() {
  const pages = await Promise.allSettled(listing.map(async (url) => {
    const games = parseListing(await htmlAt(url));
    if (!games.length) throw new Error('No game cards found');
    return games;
  }));
  const games = new Map();
  const failedPages = [];
  pages.forEach((page, index) => {
    if (page.status === 'rejected') failedPages.push(index + 1);
    else for (const game of page.value) if (!games.has(game.id)) games.set(game.id, game);
  });
  if (!games.size) throw new Error('P30Day catalog unavailable: ' +
    pages.map((page) => page.reason?.message || '').filter(Boolean).join(' / '));
  return { games: [...games.values()], failedPages, counts: pages.map((page) => page.value?.length || 0) };
}

export async function getDownloads(game) {
  const groups = parseDownloads(await htmlAt(game.url), game.url);
  if (!groups.length) throw new Error('No supported download groups found');
  return groups;
}
