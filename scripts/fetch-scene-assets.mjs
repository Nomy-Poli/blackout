// Downloads the CC0 textures the scene uses from Poly Haven and re-encodes them as WebP.
// The results are committed, so builds never need the network. Licence details: docs/ASSETS.md.
// Usage: node scripts/fetch-scene-assets.mjs   (needs Microsoft Edge for the re-encode)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'web', 'public', 'scene');
const { chromium } = createRequire(path.join(root, 'web', 'package.json'))('playwright-core');

const TEXTURES = {
  facade: 'white_sandstone_bricks_03',
  pavement: 'pavement_03',
  asphalt: 'asphalt_02',
};
const MAPS = { Diffuse: 'color', nor_gl: 'normal' };
const SIZE = 512;

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
try {
  for (const [name, asset] of Object.entries(TEXTURES)) {
    const files = await (await fetch(`https://api.polyhaven.com/files/${asset}`, { headers: { 'User-Agent': 'blackout-build' } })).json();
    for (const [map, suffix] of Object.entries(MAPS)) {
      const url = files[map]['1k'].jpg.url;
      if (!url.startsWith('https://dl.polyhaven.org/')) throw new Error(`unexpected host: ${url}`);
      const jpg = Buffer.from(await (await fetch(url)).arrayBuffer());
      const webp = await page.evaluate(
        async ([b64, size]) => {
          const img = new Image();
          img.src = `data:image/jpeg;base64,${b64}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = c.height = size;
          c.getContext('2d').drawImage(img, 0, 0, size, size);
          return c.toDataURL('image/webp', 0.82).split(',')[1];
        },
        [jpg.toString('base64'), SIZE],
      );
      const file = path.join(out, `${name}-${suffix}.webp`);
      fs.writeFileSync(file, Buffer.from(webp, 'base64'));
      console.log(`${asset} ${map} -> ${path.relative(root, file)} (${fs.statSync(file).size} bytes)`);
    }
  }
} finally {
  await browser.close();
}
