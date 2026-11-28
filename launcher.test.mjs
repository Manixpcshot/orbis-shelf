import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { parseListing, parseDownloads, downloadUrl } from './source.mjs';
import { createQueue } from './queue.mjs';
import { createInstaller, getRange, validConsole } from './install.mjs';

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

test('install only accepts an address on the selected private subnet', () => {
  const adapter = { address: '192.168.1.5', netmask: '255.255.255.0' };
  assert.equal(validConsole('192.168.1.90', adapter), true);
  for (const address of ['192.168.1.5', '192.168.1.0', '192.168.1.255', '192.168.2.9',
    '127.0.0.1', '8.8.8.8', '192.168.1.9:12800', '192.168.1.9/example']) {
    assert.equal(validConsole(address, adapter), false, address);
  }
});

test('install streams a multipart package in order with HTTP Range support', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'orbis-install-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const first = join(folder, 'demo_0.pkg');
  const second = join(folder, 'demo_1.pkg');
  await writeFile(first, Buffer.from('7f434e5401020304', 'hex'));
  await writeFile(second, Buffer.from('05060708', 'hex'));
  const installer = createInstaller();
  const service = createServer((req, res) => {
    const id = /^\/transfer\/([a-f0-9]{40})\.pkg$/.exec(req.url)?.[1];
    void installer.serve(req, res, id);
  });
  service.listen(0, '127.0.0.1');
  t.after(() => new Promise((done) => service.close(done)));
  await once(service, 'listening');
  const origin = 'http://127.0.0.1:' + service.address().port;
  const fetchOriginal = globalThis.fetch;
  let received;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:12800/api/install');
    received = JSON.parse(options.body);
    return Response.json({ status: 'success', task_id: 23 });
  });
  const preparation = installer.prepare('test', { directory: folder, files: [second, first] }, '');
  const deadline = Date.now() + 3000;
  while (preparation.state === 'preparing' && Date.now() < deadline) await wait(10);
  assert.equal(preparation.state, 'ready');
  assert.equal(preparation.packages.length, 1);
  installer.send('test', 0, '127.0.0.1', origin);
  await wait(20);
  assert.equal(preparation.packages[0].taskId, 23);
  assert.equal(received.type, 'direct');
  assert.equal(received.packages.length, 2);
  const head = await fetchOriginal(received.packages[0], { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '8');
  const response = await fetchOriginal(received.packages[0], { headers: { Range: 'bytes=0-3' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-3/8');
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('hex'), '7f434e54');
  const last = await fetchOriginal(received.packages[1]);
  assert.equal(Buffer.from(await last.arrayBuffer()).toString('hex'), '05060708');
  const invalid = await fetchOriginal(received.packages[0], { headers: { Range: 'bytes=100-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */8');
  assert.deepEqual(getRange('bytes=-2', 8), { start: 6, end: 7 });
  assert.equal(getRange('bytes=0-1,3-4', 8), null);
});
