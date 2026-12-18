import {createGunzip} from 'node:zlib';
import {build} from 'esbuild';
import {createServer, request} from 'node:http';
import {createReadStream, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const sha = 'ed4b50f2d900854efd555422b22cae36b44fd86c17dee7c170c39a9a728f9502';
export const start = '/?tab=map&lat=47.665&lon=-122.435&zoom=12.7&map_day=CharTiles&map_night=CharTiles&map_overlay=ENC+depths&map_overlay=ENC+marks';

const securityHeaders = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

export function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match) return null;
  const [, first, last] = match;
  if (!first) {
    const count = Number(last);
    return count > 0 ? [Math.max(0, size - count), size - 1] : null;
  }
  const from = Number(first);
  const to = last ? Math.min(size - 1, Number(last)) : size - 1;
  return from <= to ? [from, to] : null;
}

export function encodeQuery(query = '') {
  try {
    return query.replace(/[^&=,+]+/g, part => encodeURIComponent(decodeURIComponent(part)));
  } catch {
    return null;
  }
}

export function createHandler({
  archive,
  size,
  etag = sha,
  bundleContents,
  origin = 'http://127.0.0.1:18110',
  upstreamUrl = 'http://127.0.0.1:8100/',
  upstreamAgent = false,
  requestFn = request,
}) {
  const expectedHost = new URL(origin).host;

  function chart(req, res) {
    const range = req.method === 'GET' && req.headers.range;
    const bounds = range ? parseRange(range, size) : [0, size - 1];
    if (!bounds) {
      res.writeHead(416, {...securityHeaders, 'Content-Range': `bytes */${size}`}).end();
      return;
    }
    const [from, to] = bounds;
    res.writeHead(range ? 206 : 200, {
      ...securityHeaders,
      'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream',
      'Content-Length': to - from + 1, ETag: `"${etag}"`,
      ...(range && {'Content-Range': `bytes ${from}-${to}/${size}`}),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    pipeline(createReadStream(archive, {start: from, end: to}), res, error => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(error);
    });
  }

  function proxy(req, res) {
    // Build an origin-relative path from individual segments.
    const [path, query] = req.url.split(/\?(.*)/s);
    if (!/^\/[a-zA-Z0-9_./-]*$/.test(path) || path.split('/').includes('..') ||
        (query && !/^[a-zA-Z0-9_.,%~&=:+/-]+$/.test(query))) {
      res.writeHead(400, securityHeaders).end();
      return;
    }
    const route = encodeURIComponent(path).replaceAll('%2F', '/');
    // AIS-catcher uses both key=value parameters and bare comma-separated
    // lists of vessel IDs. Keep these delimiters while encoding each value.
    const search = encodeQuery(query);
    if (search === null) {
      res.writeHead(400, securityHeaders).end();
      return;
    }
    const inject = route === '/custom/plugins.js';
    const upstream = requestFn(upstreamUrl, {
      path: search ? `${route}?${search}` : route,
      method: req.method, agent: upstreamAgent,
      headers: {'Accept-Encoding': 'identity'},
    }, response => {
      response.on('error', () => res.destroy());
      // Only copy viewer content metadata. Never relay redirects or cookies.
      for (const key of ['content-type', 'cache-control', 'content-security-policy',
        'x-content-type-options', 'referrer-policy', 'vary', 'content-length']) {
        if (response.headers[key] !== undefined) res.setHeader(key, response.headers[key]);
      }
      res.setHeader('X-Frame-Options', 'DENY');
      const csp = res.getHeader('content-security-policy');
      res.setHeader(
        'Content-Security-Policy',
        csp ? `${csp}; frame-ancestors 'none'` : "frame-ancestors 'none'",
      );
      const append = inject && response.statusCode === 200;
      // Some built-in assets are always gzip, even after requesting identity.
      const compressed = response.headers['content-encoding'] === 'gzip';
      if (append || compressed) res.removeHeader('content-length');
      res.writeHead(response.statusCode);
      if (req.method === 'HEAD') {
        response.resume();
        res.end();
        return;
      }
      const body = compressed ? response.pipe(createGunzip()) : response;
      if (compressed) body.on('error', () => res.destroy());
      body.pipe(res, {end: !append});
      if (append) body.on('end', () => {
        if (!response.complete || res.destroyed) {
          res.destroy();
          return;
        }
        res.write('\n;');
        res.end(bundleContents);
      });
    });
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, securityHeaders).end('Cannot reach AIS-catcher on port 8100');
    });
    upstream.end();
  }

  return (req, res) => {
    const site = req.headers['sec-fetch-site'];
    const crossOrigin = site && site !== 'same-origin' && site !== 'none';
    const topLevelNav = req.headers['sec-fetch-mode'] === 'navigate' &&
      req.headers['sec-fetch-dest'] === 'document';
    if (req.headers.host !== expectedHost ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (crossOrigin && !topLevelNav)) {
      res.writeHead(403, securityHeaders).end(`Open ${origin}/ locally`);
    } else if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, {...securityHeaders, Allow: 'GET, HEAD'}).end();
    } else if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
      res.writeHead(400, securityHeaders).end();
    } else if (req.url.split('?')[0] === '/puget.pmtiles') {
      chart(req, res);
    } else if (req.url === '/') {
      res.writeHead(302, {...securityHeaders, Location: start}).end();
    } else {
      proxy(req, res);
    }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const archive = new URL('./puget.pmtiles', import.meta.url);
  const {size} = statSync(archive);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== sha) throw new Error('Expected the December 15 Puget Sound archive');
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./overlay.js', import.meta.url))],
    bundle: true, write: false, minify: true, format: 'iife',
  });
  const port = Number(process.env.PREVIEW_PORT || 18110);
  const origin = `http://127.0.0.1:${port}`;
  const handler = createHandler({archive, size, origin, bundleContents: bundle.outputFiles[0].contents});
  createServer(handler).listen(port, '127.0.0.1', () => console.log(origin));
}
