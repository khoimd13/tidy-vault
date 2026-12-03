// Renders icon.svg into public/icons/ and store/images/icon-128.png (needs sharp, already installed).
// Usage: node store/src/render-icons.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const root = join(import.meta.dirname, '..', '..');
const svg = readFileSync(join(import.meta.dirname, 'icon.svg'), 'utf8');
// Small icons drop most of the transparent padding, so the picture stays readable.
const tight = svg.replace('viewBox="0 0 128 128"', 'viewBox="14 14 100 100"');
const render = (source, size, file) =>
  sharp(Buffer.from(source), { density: 288 }).resize(size, size).png().toFile(join(root, file));

for (const size of [16, 32, 48]) await render(tight, size, `public/icons/icon-${size}.png`);
await render(svg, 128, 'public/icons/icon-128.png');
await render(svg, 128, 'store/images/icon-128.png');
