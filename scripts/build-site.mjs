// Builds the static site (engine + Angular) into artifacts/site/blackout and checks what would be published.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'artifacts');
const site = path.join(out, 'site', 'blackout');
const CEILING_MB = 20;
const sh = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit' });

fs.rmSync(out, { recursive: true, force: true });
sh(`dotnet publish src/Blackout.Wasm -c Release -o "${path.join(out, 'engine')}" -v q`);
sh('node scripts/embed-source.mjs');
sh('npx ng build', path.join(root, 'web'));
fs.cpSync(path.join(root, 'web', 'dist', 'web', 'browser'), site, { recursive: true });
fs.cpSync(path.join(out, 'engine', 'wwwroot', '_framework'), path.join(site, 'engine', '_framework'), {
  recursive: true,
  filter: f => !/\.(br|gz)$/.test(f),
});
fs.writeFileSync(path.join(site, '.nojekyll'), '');
fs.copyFileSync(path.join(site, 'index.html'), path.join(site, '404.html'));

const total = { files: 0, raw: 0, gzip: 0 };
const leaks = [];
const personal = [...new Set([root, process.env.USERPROFILE, process.env.HOME].filter(Boolean))].flatMap(p => [p, p.replaceAll('\\', '/')]);
for (const entry of fs.readdirSync(site, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = path.join(entry.parentPath, entry.name);
  const bytes = fs.readFileSync(file);
  total.files++;
  total.raw += bytes.length;
  total.gzip += zlib.gzipSync(bytes, { level: 6 }).length;
  for (const p of personal) {
    if (bytes.includes(Buffer.from(p)) || bytes.includes(Buffer.from(p, 'utf16le'))) leaks.push(`${file} contains a local path`);
  }
}
console.log(`site: ${total.files} files, ${(total.raw / 1e6).toFixed(2)} MB raw, ${(total.gzip / 1e6).toFixed(2)} MB gzip`);
if (leaks.length) throw new Error(leaks.join('\n'));
if (total.gzip > CEILING_MB * 1e6) throw new Error(`over the ${CEILING_MB} MB ceiling`);
