// Forwards to the plain server through one shared token bucket (default 20 Mbit/s) + 20 ms latency per request.
import http from 'node:http';
const [port, target, mbps] = process.argv.slice(2).map(Number); const bytesPerMs = mbps * 1e6 / 8 / 1000; let free = 0;
http.createServer((q, s) => setTimeout(() => http.get({ port: target, host: '127.0.0.1', path: q.url }, async r => {
  s.writeHead(r.statusCode, r.headers);
  for await (const chunk of r) for (let o = 0; o < chunk.length; o += 8192) {
    const part = chunk.subarray(o, o + 8192), now = performance.now(); free = Math.max(free, now) + part.length / bytesPerMs;
    const w = free - now; if (w > 4) await new Promise(k => setTimeout(k, w)); s.write(part);
  } s.end();
}), 20)).listen(port, '127.0.0.1');
