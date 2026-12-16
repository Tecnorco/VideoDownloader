// Static server for e2e fixtures with HTTP Range support and a throttled /slow/ route.
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { resolve, join, extname, normalize } from 'node:path';

const root = resolve(import.meta.dirname, 'fixtures/site');
const types = { '.html': 'text/html', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t', '.mpd': 'application/dash+xml', '.m4s': 'video/iso.segment', '.jpg': 'image/jpeg', '.key': 'application/octet-stream' };

export function startServer(port = 0) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let path = decodeURIComponent(url.pathname);
    const slow = path.startsWith('/slow/');
    if (slow) path = `/media/${path.slice(6)}`;
    const file = normalize(join(root, path));
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    const size = statSync(file).size;
    const headers = { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    let start = 0;
    let end = size - 1;
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    if (range) {
      start = range[1] ? Number(range[1]) : size - Number(range[2]);
      end = range[1] && range[2] ? Number(range[2]) : size - 1;
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': size });
    }
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file, { start, end, highWaterMark: slow ? 16 * 1024 : 64 * 1024 });
    if (!slow) return stream.pipe(res);
    // ~160 KB/s so pause/cancel can be exercised.
    stream.on('data', (chunk) => {
      stream.pause();
      res.write(chunk, () => setTimeout(() => stream.resume(), 100));
    });
    stream.on('end', () => res.end());
    res.on('close', () => stream.destroy());
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}
