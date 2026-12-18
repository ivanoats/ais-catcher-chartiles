import {build} from 'esbuild';
import {createServer, get} from 'node:http';
import {createReadStream, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream';
import {fileURLToPath} from 'node:url';

const sha = 'ed4b50f2d900854efd555422b22cae36b44fd86c17dee7c170c39a9a728f9502';
const archive = process.argv[2] || new URL('./puget.pmtiles', import.meta.url);
const {size} = statSync(archive);
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
if (hash.digest('hex') !== sha) throw Error('Expected the December 15 Puget Sound archive');
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./overlay.js', import.meta.url))],
  bundle: true, write: false, minify: true, format: 'iife',
});
const origin = 'http://127.0.0.1:18110';
const start = '/?tab=map&lat=47.665&lon=-122.435&zoom=12.7&map_day=CharTiles&map_night=CharTiles&map_overlay=ENC+depths&map_overlay=ENC+marks';

function chart(req, res) {
  const range = req.headers.range;
  const match = range?.match(/^bytes=(\d+)-(\d*)$/);
  const from = Number(match?.[1] || 0);
  const to = Math.min(size - 1, Number(match?.[2] || size - 1));
  if (range && (!match || from > to)) {
    return res.writeHead(416, {'Content-Range': 'bytes */' + size}).end();
  }
  res.writeHead(range ? 206 : 200, {
    'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream',
    'Content-Length': to - from + 1, ETag: '"' + sha + '"',
    ...(range && {'Content-Range': `bytes ${from}-${to}/${size}`}),
  });
  if (req.method === 'HEAD') return res.end();
  pipeline(createReadStream(archive, {start: from, end: to}), res, () => {});
}

// Keep the live viewer and polling code intact. Never forward browser credentials.
createServer((req, res) => {
  if (req.headers.host !== '127.0.0.1:18110' ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
    return res.writeHead(403).end();
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
  const path = req.url.split('?')[0];
  if (path === '/puget.pmtiles') return chart(req, res);
  if (req.url === '/') return res.writeHead(302, {Location: start}).end();
  const inject = path === '/custom/plugins.js';
  const upstream = get({hostname: '127.0.0.1', port: 8100, path: req.url,
    agent: false, headers: {'Accept-Encoding': inject ? 'identity' : 'gzip'}}, response => {
    const headers = {...response.headers};
    delete headers['set-cookie'];
    if (inject) delete headers['content-length'];
    res.writeHead(response.statusCode, headers);
    response.on('error', () => res.destroy());
    if (!inject || response.statusCode !== 200) return response.pipe(res);
    response.pipe(res, {end: false});
    response.on('end', () => {
      res.write('\n;');
      res.end(bundle.outputFiles[0].contents);
    });
  });
  res.on('close', () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('Cannot reach AIS-catcher on port 8100');
  });
}).listen(18110, '127.0.0.1', () => console.log(origin));
