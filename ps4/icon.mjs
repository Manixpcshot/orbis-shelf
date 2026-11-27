import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const size = 512;
const raw = Buffer.alloc(size * (1 + size * 3));
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const glow = Math.max(0, 1 - Math.hypot((x - 370) / 500, y / 490));
    const distance = Math.abs(x - 256) + Math.abs(y - 250);
    const outer = distance < 151 && distance > 120;
    const inner = distance < 88 && distance > 62;
    const dot = distance < 25;
    const index = y * (size * 3 + 1) + 1 + 3 * x;
    raw[index] = outer || inner || dot ? 210 : Math.round(19 + 47 * glow);
    raw[index + 1] = outer || inner || dot ? 183 : Math.round(17 + 24 * glow);
    raw[index + 2] = outer || inner || dot ? 255 : Math.round(32 + 42 * glow);
  }
}

function chunk(name, content) {
  const data = Buffer.concat([Buffer.from(name), content]);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const frame = Buffer.alloc(8);
  frame.writeUInt32BE(content.length);
  frame.writeUInt32BE((~crc) >>> 0, 4);
  return Buffer.concat([frame.subarray(0, 4), data, frame.subarray(4)]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(size);
header.writeUInt32BE(size, 4);
header[8] = 8;
header[9] = 2;
writeFileSync(process.argv[2], Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
]));
