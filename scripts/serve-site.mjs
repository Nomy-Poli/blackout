// Serves the built site the way a plain static host would: gzip, no COOP/COEP, base path /blackout/.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
const root = path.resolve(import.meta.dirname, "../artifacts/site"), port = +(process.argv[2] ?? 4173);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon' };
const cache = new Map();
http.createServer((q, s) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { s.writeHead(404); return s.end('not found'); }
  const m = fs.statSync(f).mtimeMs; if (cache.get(f)?.m !== m) cache.set(f, { m, b: zlib.gzipSync(fs.readFileSync(f), { level: 6 }) });
  const b = cache.get(f).b;
  s.writeHead(200, { 'content-type': mime[path.extname(f)] ?? 'application/octet-stream', 'content-encoding': 'gzip', 'content-length': b.length, vary: 'accept-encoding', 'cache-control': 'no-store' });
  s.end(b);
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + '/blackout/'));
