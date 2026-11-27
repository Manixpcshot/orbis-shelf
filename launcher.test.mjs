import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { parseListing, parseDownloads, downloadUrl } from './source.mjs';
import { createQueue } from './queue.mjs';

const game = { id: '123', title: 'Test game' };
const base = 'https://dla.dlget.ir/games/';
const group = { id: '1', label: 'Base', files: [{ name: 'test.pkg', url: base + 'test.pkg' }] };

test('catalog excludes firmware and picks the game card', () => {
  const html = '<article class="modernPreview" id="post_123"><h2><a href="/game-123.html">دانلود بازی نمونه برای PS4</a></h2></article>' +
    '<article class="modernPreview" id="post_456"><h2><a href="/firmware-456.html">دانلود فریمور PS4</a></h2></article>';
  assert.deepEqual(parseListing(html).map((entry) => entry.id), ['123']);
});

test('separate download headings preserve group boundaries inside one container', () => {
  const html = '<div class="milasset"><h2>دانلود بازی اصلی</h2>' +
    '<a href="' + base + 'base.part1.rar">1</a><a href="' + base + 'base.part1.rar">mirror</a>' +
    '<p>رمز فایل نمونه</p><h2>دانلود آپدیت</h2><h2>GB</h2>' +
    '<a href="' + base + 'update.pkg">2</a><a href="https://example.com/no.pkg">3</a></div>';
  const groups = parseDownloads(html, 'https://www.p30day.ir/game-123.html');
  assert.deepEqual(groups.map((entry) => entry.files.map((file) => file.name)), [['base.part1.rar'], ['update.pkg']]);
  assert.deepEqual(groups[0].notes, ['رمز فایل نمونه']);
  assert.equal(downloadUrl('https://edge02.113.ir.cdn.ir/test.pkg')?.hostname, 'edge02.113.ir.cdn.ir');
  assert.equal(downloadUrl('https://example.com/test.pkg'), null);
});

test('queue follows expected CDN redirects and saves only finished files', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'orbis-shelf-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const bytes = Buffer.from([0x7f, 0x43, 0x4e, 0x54]);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests++;
    if (url.hostname.endsWith('dlget.ir')) {
      return Response.redirect('https://edge02.113.ir.cdn.ir/test.pkg', 302);
    }
    return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': '4' } });
  });
  const queue = createQueue(folder);
  queue.add(game, group);
  const deadline = Date.now() + 3000;
  while (queue.list()[0].state === 'running' && Date.now() < deadline) await wait(10);
  assert.equal(queue.list()[0].state, 'done');
  assert.equal(requests, 2);
  assert.deepEqual(await readdir(join(folder, '123-1')), ['test.pkg']);
  assert.deepEqual(await readFile(join(folder, '123-1', 'test.pkg')), bytes);

  queue.add(game, group);
  while (queue.list()[0].state === 'running' && Date.now() < deadline) await wait(10);
  assert.equal(queue.list()[0].state, 'done');
  assert.equal(requests, 2);
});


test('DLC heading can appear at the end of the previous wrapper', () => {
  const html = '<div><div class="milasset"><h2>دانلود بازی</h2><a href="' + base +
    'base.rar">1</a><h2>دانلود DLC</h2></div><div class="milasset"><table><tr><td>' +
    '<a href="https://dl5.thesuperboffers.com/example/dlc.rar">1</a></td></tr></table></div></div>';
  const groups = parseDownloads(html, 'https://www.p30day.ir/game-123.html');
  assert.deepEqual(groups.map((entry) => entry.files[0].name), ['base.rar', 'dlc.rar']);
});
