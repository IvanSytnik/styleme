/**
 * Generates the favicon, app icons and the Open Graph image (M1-14, UX-10:
 * public/og.png, referenced from app/[locale]/layout.tsx)
 * from the current brand mark: a pink → violet gradient circle, the same
 * colours as --accent / --accent-2 in src/app/globals.css.
 *
 * Provisional until the visual identity is chosen (M1-12): change the
 * constants below and re-run
 *   node apps/web/scripts/generate-brand-assets.mjs
 * The outputs are committed; nothing runs at build time.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const FROM = '#ec4899';
const TO = '#8b5cf6';
const INK = '#18181b';

const gradient = (id) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${FROM}"/><stop offset="1" stop-color="${TO}"/></linearGradient>`;

/** The mark alone, transparent background (favicon). */
const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>${gradient('g')}</defs><circle cx="32" cy="32" r="30" fill="url(#g)"/></svg>`;

/** Opaque square for app icons; `inset` keeps the mark inside maskable safe zones. */
const tileSvg = (size, inset) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><defs>${gradient('g')}</defs>` +
  `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
  `<circle cx="${size / 2}" cy="${size / 2}" r="${(size / 2) * (1 - inset)}" fill="url(#g)"/></svg>`;

const OG_W = 1200;
const OG_H = 630;
const ogSvg =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_W}" height="${OG_H}"><defs>${gradient('g')}</defs>` +
  `<rect width="${OG_W}" height="${OG_H}" fill="#ffffff"/>` +
  `<circle cx="${OG_W / 2}" cy="230" r="90" fill="url(#g)"/>` +
  `<text x="${OG_W / 2}" y="420" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="96" font-weight="700" fill="${INK}">StyleMe</text>` +
  `<text x="${OG_W / 2}" y="500" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="40" fill="#71717a">AI hairstyle try-on</text>` +
  `</svg>`;

async function png(svg, path, size) {
  const out = join(WEB, path);
  await mkdir(dirname(out), { recursive: true });
  let img = sharp(Buffer.from(svg));
  if (size) img = img.resize(size, size);
  await img.png({ compressionLevel: 9 }).toFile(out);
  console.log('wrote', path);
}

/** A one-image .ico holding a PNG (valid since Windows Vista; all browsers). */
async function ico(svg, path, size) {
  const image = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(size, 6);
  header.writeUInt8(size, 7);
  header.writeUInt16LE(1, 10); // colour planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(22, 18); // image offset
  await writeFile(join(WEB, path), Buffer.concat([header, image]));
  console.log('wrote', path);
}

await writeFile(join(WEB, 'src/app/icon.svg'), `${markSvg}\n`);
console.log('wrote src/app/icon.svg');
await ico(markSvg, 'src/app/favicon.ico', 48);
await png(tileSvg(180, 0.12), 'src/app/apple-icon.png');
await png(tileSvg(192, 0.12), 'public/icons/icon-192.png');
await png(tileSvg(512, 0.12), 'public/icons/icon-512.png');
await png(tileSvg(512, 0.3), 'public/icons/icon-maskable-512.png');
await png(ogSvg, 'public/og.png');
