import { getCatalog, getDownloads } from './source.mjs';
import { openDownload } from './queue.mjs';

const catalog = await getCatalog();
const id = process.argv[2];
const game = id ? catalog.games.find((entry) => entry.id === id) :
  catalog.games[Math.floor(Math.random() * catalog.games.length)];
if (!game) throw new Error('Game ID is not in the two source pages');
const groups = await getDownloads(game);
const file = groups[0].files[0];
console.log('Page counts:', catalog.counts, 'Unique games:', catalog.games.length);
console.log(game.id, game.title, game.url);
for (const group of groups) console.log(group.files.length, group.label);
const response = await openDownload(file.url, {
  headers: { Range: 'bytes=0-15' },
  signal: AbortSignal.timeout(15000)
});
const type = response.headers.get('content-type') || '';
const size = response.headers.get('content-range') || response.headers.get('content-length');
console.log('File probe:', response.status, type, size, new URL(file.url).hostname);
if (response.status === 206 && response.headers.get('content-range')?.startsWith('bytes 0-15/')) {
  const sample = Buffer.from(await response.arrayBuffer());
  console.log('First bytes:', sample.length, sample.toString('hex'));
  if (sample.length !== 16) process.exitCode = 1;
} else {
  await response.body?.cancel();
  if (!response.ok || /^(text\/|application\/(?:json|xml|xhtml))/i.test(type)) process.exitCode = 1;
}
