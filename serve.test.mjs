import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Duplex, PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {gzipSync} from 'node:zlib';
import {build} from 'esbuild';
import {createHandler, start} from './serve.mjs';

const origin = 'http://127.0.0.1:18110';
const host = '127.0.0.1:18110';

function makeSocketPair() {
  let a;
  let b;
  a = new Duplex({
    read() {},
    write(chunk, _enc, cb) { b.push(chunk); cb(); },
    final(cb) { b.push(null); cb(); },
  });
  b = new Duplex({
    read() {},
    write(chunk, _enc, cb) { a.push(chunk); cb(); },
    final(cb) { a.push(null); cb(); },
  });
  for (const s of [a, b]) {
    s.setTimeout = () => {};
    s.setNoDelay = () => {};
    s.setKeepAlive = () => {};
    s.cork = () => {};
    s.uncork = () => {};
    s.ref = () => {};
    s.unref = () => {};
    s.remoteAddress = '127.0.0.1';
    s.writable = true;
    s.readable = true;
  }
  return [a, b];
}

function parseHttpResponse(raw) {
  const sep = raw.indexOf('\r\n\r\n');
  assert.notEqual(sep, -1, `Expected HTTP header separator in: ${JSON.stringify(raw)}`);
  const headLines = raw.slice(0, sep).split('\r\n');
  const status = Number(headLines[0].split(' ')[1]);
  const headers = {};
  for (const line of headLines.slice(1)) {
    const idx = line.indexOf(':');
    headers[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim();
  }
  return {status, headers, body: raw.slice(sep + 4)};
}

function invokeHandler(handler, {method = 'GET', url = '/', headers = {}} = {}) {
  return new Promise(resolveDone => {
    const sock = new PassThrough();
    sock.cork = () => {};
    sock.uncork = () => {};
    sock.writable = true;
    const req = new http.IncomingMessage(sock);
    req.method = method;
    req.url = url;
    req.headers = {host, ...headers};
    const res = new http.ServerResponse(req);
    res.assignSocket(sock);

    const chunks = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolveDone({
        raw: Buffer.concat(chunks).toString('utf8'),
        destroyed: res.destroyed,
        writableEnded: res.writableEnded,
      });
    };
    sock.on('data', c => chunks.push(c));
    res.on('finish', finish);
    res.on('close', finish);
    handler(req, res);
  });
}

function makeMockUpstream(onRequest) {
  const agent = new http.Agent();
  agent.createConnection = () => {
    const [clientSock, serverSock] = makeSocketPair();
    let reqBuf = '';
    let handled = false;
    serverSock.on('data', chunk => {
      reqBuf += chunk.toString('utf8');
      if (handled || !reqBuf.includes('\r\n\r\n')) return;
      handled = true;
      const lines = reqBuf.slice(0, reqBuf.indexOf('\r\n\r\n')).split('\r\n');
      const [method, path] = lines[0].split(' ');
      const headers = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':');
        headers[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim();
      }
      onRequest({method, path, headers, clientSock, serverSock});
    });
    return clientSock;
  };
  return agent;
}

const tmpDir = mkdtempSync(join(tmpdir(), 'ais-chartiles-test-'));
const fixtureArchive = join(tmpDir, 'fixture.pmtiles');
writeFileSync(fixtureArchive, '0123456789abcdef');
test.after(() => rmSync(tmpDir, {recursive: true, force: true}));

test('security guard blocks wrong host, cross-origin, cross-site iframe, and same-site subresources', async () => {
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    origin,
    bundleContents: Buffer.from('/*bundle*/'),
  });

  const blocked = [
    {headers: {host: 'evil.example:18110'}},
    {headers: {origin: 'http://127.0.0.1:3000'}},
    {headers: {origin: 'null'}},
    {headers: {'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe'}},
    {headers: {'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script'}},
    {headers: {'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script'}},
    {headers: {'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe'}},
  ];

  for (const tc of blocked) {
    const parsed = parseHttpResponse((await invokeHandler(handler, {url: '/', ...tc})).raw);
    assert.equal(parsed.status, 403, `Expected 403 for ${JSON.stringify(tc)}`);
    assert.equal(parsed.headers['x-frame-options'], 'DENY');
    assert.equal(parsed.headers['content-security-policy'], "frame-ancestors 'none'");
  }

  // Top-level document navigation from another site is allowed
  const nav = parseHttpResponse((await invokeHandler(handler, {
    url: '/',
    headers: {'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document'},
  })).raw);
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.location, start);
  assert.equal(nav.headers['x-frame-options'], 'DENY');
  assert.equal(nav.headers['content-security-policy'], "frame-ancestors 'none'");

  // Same-origin subresource request is allowed
  const sameOrigin = parseHttpResponse((await invokeHandler(handler, {
    url: '/puget.pmtiles',
    headers: {origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', range: 'bytes=0-3'},
  })).raw);
  assert.equal(sameOrigin.status, 206);
  assert.equal(sameOrigin.body, '0123');

  // Non-GET/HEAD methods are rejected
  const post = parseHttpResponse((await invokeHandler(handler, {method: 'POST', url: '/'})).raw);
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
});

test('HEAD requests are forwarded as HEAD and do not inject plugin body', async () => {
  const seen = [];
  const agent = makeMockUpstream(({method, path, serverSock}) => {
    seen.push({method, path});
    serverSock.end('HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Length: 42\r\n\r\n');
  });
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    origin,
    bundleContents: Buffer.from('console.log(1);'),
    upstreamAgent: agent,
  });

  const plainHead = parseHttpResponse((await invokeHandler(handler, {method: 'HEAD', url: '/ships.json'})).raw);
  assert.equal(plainHead.status, 200);
  assert.equal(plainHead.headers['content-length'], '42');
  assert.equal(plainHead.body, '');

  const pluginHead = parseHttpResponse((await invokeHandler(handler, {method: 'HEAD', url: '/custom/plugins.js'})).raw);
  assert.equal(pluginHead.status, 200);
  assert.equal(pluginHead.headers['content-length'], undefined);
  assert.equal(pluginHead.body, '');

  assert.deepEqual(seen, [
    {method: 'HEAD', path: '/ships.json'},
    {method: 'HEAD', path: '/custom/plugins.js'},
  ]);
});

test('proxy decompresses gzip assets, merges CSP frame-ancestors, strips cookies, and validates paths', async () => {
  const gz = gzipSync(Buffer.from('// existing'));
  const agent = makeMockUpstream(({serverSock}) => {
    serverSock.write(
      `HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Encoding: gzip\r\nContent-Security-Policy: default-src 'self'\r\nSet-Cookie: sid=1\r\nContent-Length: ${gz.length}\r\n\r\n`,
    );
    serverSock.end(gz);
  });
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    origin,
    bundleContents: Buffer.from('console.log("ok");'),
    upstreamAgent: agent,
  });

  const parsed = parseHttpResponse((await invokeHandler(handler, {url: '/custom/plugins.js'})).raw);
  assert.equal(parsed.status, 200);
  assert.equal(parsed.headers['set-cookie'], undefined);
  assert.equal(parsed.headers['content-encoding'], undefined);
  assert.equal(parsed.headers['content-length'], undefined);
  assert.equal(parsed.headers['x-frame-options'], 'DENY');
  assert.equal(parsed.headers['content-security-policy'], "default-src 'self'; frame-ancestors 'none'");
  assert.equal(parsed.body, '// existing\n;console.log("ok");');

  for (const bad of ['//example.invalid', '/%2Fexample.invalid', '/a/../b', '/api/test?bad=%ZZ']) {
    const rejected = parseHttpResponse((await invokeHandler(handler, {url: bad})).raw);
    assert.equal(rejected.status, 400, `Expected 400 for ${bad}`);
  }
});

test('mid-stream upstream reset destroys response without appending 502 text or bundle', async () => {
  const agent = makeMockUpstream(({clientSock, serverSock}) => {
    serverSock.write('HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Length: 1000\r\n\r\n// partial');
    setTimeout(() => {
      clientSock.destroy(Object.assign(new Error('socket hang up'), {code: 'ECONNRESET'}));
    }, 10);
  });
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    origin,
    bundleContents: Buffer.from('/*bundle*/'),
    upstreamAgent: agent,
  });

  const result = await invokeHandler(handler, {url: '/custom/plugins.js'});
  assert.equal(result.destroyed, true);
  assert.ok(!result.raw.includes('Cannot reach AIS-catcher'), `Unexpected 502 text: ${result.raw}`);
  assert.ok(!result.raw.includes('/*bundle*/'), `Unexpected bundle appended: ${result.raw}`);
});

test('upstream failure before headers returns 502 with security headers', async () => {
  const agent = new http.Agent();
  agent.createConnection = () => {
    const [clientSock] = makeSocketPair();
    queueMicrotask(() => clientSock.destroy(Object.assign(new Error('connect ECONNREFUSED'), {code: 'ECONNREFUSED'})));
    return clientSock;
  };
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    origin,
    bundleContents: Buffer.from('/*bundle*/'),
    upstreamAgent: agent,
  });

  const parsed = parseHttpResponse((await invokeHandler(handler, {url: '/ships.json'})).raw);
  assert.equal(parsed.status, 502);
  assert.equal(parsed.headers['x-frame-options'], 'DENY');
  assert.equal(parsed.body, 'Cannot reach AIS-catcher on port 8100');
});

test('PMTiles range requests handle 206, suffix ranges, 416, and HEAD', async () => {
  const handler = createHandler({
    archive: fixtureArchive,
    size: 16,
    etag: 'test-etag',
    origin,
    bundleContents: Buffer.from(''),
  });

  const range = parseHttpResponse((await invokeHandler(handler, {
    url: '/puget.pmtiles',
    headers: {range: 'bytes=4-7'},
  })).raw);
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], 'bytes 4-7/16');
  assert.equal(range.headers['content-length'], '4');
  assert.equal(range.headers.etag, '"test-etag"');
  assert.equal(range.body, '4567');

  const suffix = parseHttpResponse((await invokeHandler(handler, {
    url: '/puget.pmtiles',
    headers: {range: 'bytes=-4'},
  })).raw);
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers['content-range'], 'bytes 12-15/16');
  assert.equal(suffix.body, 'cdef');

  for (const badRange of ['bytes=-0', 'bytes=-', 'bytes=10-5', 'bytes=16-']) {
    const invalid = parseHttpResponse((await invokeHandler(handler, {
      url: '/puget.pmtiles',
      headers: {range: badRange},
    })).raw);
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers['content-range'], 'bytes */16');
  }

  const head = parseHttpResponse((await invokeHandler(handler, {
    method: 'HEAD',
    url: '/puget.pmtiles',
    headers: {range: 'bytes=0-3'},
  })).raw);
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], '16');
  assert.equal(head.headers['content-range'], undefined);
  assert.equal(head.body, '');
});

function createOverlaySandbox(fetchImpl) {
  const noticeNodes = [];
  const addedBase = [];
  const addedOverlays = [];

  // Mirror AIS-catcher v0.71's window.ol (exposes style and layer.VectorTile, omits source.VectorTile & format.MVT).
  const sandbox = {
    URL, Promise, Set, Map, Number, String, Object, Array, RegExp, Math,
    Headers, AbortController, DataView, Uint8Array, Int32Array, Float64Array, ArrayBuffer,
    TextDecoder, queueMicrotask, setTimeout, clearTimeout,
    location: {href: 'http://127.0.0.1:18110/?tab=map'},
    fetch: fetchImpl,
    document: {
      createElement: () => ({textContent: '', style: {cssText: ''}}),
      getElementById: () => ({append: el => noticeNodes.push(el)}),
    },
    window: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.ol = {
    style: {
      Style: class { constructor(o) { Object.assign(this, o); } },
      Stroke: class { constructor(o) { Object.assign(this, o); } },
      Fill: class { constructor(o) { Object.assign(this, o); } },
      Text: class { constructor(o) { Object.assign(this, o); } },
    },
    layer: {VectorTile: class { constructor(o) { Object.assign(this, o); } }},
  };
  sandbox.AISCatcher = {
    settings: {map_overlay: ['ENC depths', 'ENC depths', 'ENC marks']},
    addTileLayer: (name, layer) => addedBase.push({name, layer}),
    addOverlayLayer: (name, layer) => addedOverlays.push({name, layer}),
  };
  return {sandbox, noticeNodes, addedBase, addedOverlays};
}

test('overlay.js clears bundled ol_uid and updates banner on PMTiles header failure', async () => {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('./proxy.js', import.meta.url))],
    bundle: true, write: false, minify: true, format: 'iife',
  });
  const {sandbox, noticeNodes, addedBase, addedOverlays} = createOverlaySandbox(
    async () => new Response('fail', {status: 500}),
  );

  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  sandbox.window.loadPlugins();
  await new Promise(r => setTimeout(r, 30));

  assert.deepEqual(addedBase.map(l => l.name), ['CharTiles']);
  assert.deepEqual(addedOverlays.map(l => l.name), ['ENC depths', 'ENC marks', 'ENC soundings (m)']);
  assert.deepEqual(Array.from(sandbox.AISCatcher.settings.map_overlay), ['ENC depths', 'ENC marks']);

  const {source} = addedBase[0].layer;
  assert.equal(source.ol_uid, undefined);
  assert.equal(source.getState(), 'error');
  assert.equal(noticeNodes[0].textContent, 'CharTiles · Chart tile failed to load · Not for navigation');
});

test('overlay.js configures tileGrid from PMTiles header and emits tileloaderror on tile failure', async () => {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('./proxy.js', import.meta.url))],
    bundle: true, write: false, minify: true, format: 'iife',
  });

  // Minimal PMTiles v3 archive: 127-byte header + 5-byte uncompressed root dir + 4-byte tile payload
  const archiveBytes = new Uint8Array(136);
  const view = new DataView(archiveBytes.buffer);
  archiveBytes.set(Buffer.from('PMTiles\x03'), 0);
  view.setUint32(8, 127, true);
  view.setUint32(16, 5, true);
  view.setUint32(56, 132, true);
  view.setUint32(64, 4, true);
  archiveBytes[97] = 1; // internalCompression = None
  archiveBytes[98] = 1; // tileCompression = None
  archiveBytes[99] = 1; // tileType = MVT
  archiveBytes[100] = 0; // minZoom
  archiveBytes[101] = 16; // maxZoom
  archiveBytes.set([1, 0, 1, 4, 1], 127); // 1 entry: tileId=0 (0/0/0), runLength=1, length=4, offset=0
  archiveBytes.set([0xde, 0xad, 0xbe, 0xef], 132);

  let failTiles = false;
  const {sandbox, noticeNodes, addedBase} = createOverlaySandbox(async (_url, init) => {
    if (failTiles) return new Response('boom', {status: 500});
    const m = init.headers.get('range').match(/^bytes=(\d+)-(\d+)$/);
    const startByte = Number(m[1]);
    const endByte = Math.min(archiveBytes.length - 1, Number(m[2]));
    const slice = archiveBytes.slice(startByte, endByte + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${startByte}-${endByte}/${archiveBytes.length}`,
        'Content-Length': String(slice.length),
        ETag: '"fixture"',
      },
    });
  });

  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  sandbox.window.loadPlugins();
  await new Promise(r => setTimeout(r, 30));

  const {source} = addedBase[0].layer;
  assert.equal(source.ol_uid, undefined);
  assert.equal(source.getState(), 'ready');
  assert.equal(source.getTileGrid().getMinZoom(), 0);
  assert.equal(source.getTileGrid().getMaxZoom(), 16);
  assert.ok(noticeNodes[0].textContent.includes('15 Dec 2026'));

  // Trigger a tile load failure via real OpenLayers VectorTileSource pipeline
  failTiles = true;
  let errorEvents = 0;
  source.on('tileloaderror', () => { errorEvents++; });
  const renderTile = source.getTile(0, 0, 0, 1, source.getProjection());
  renderTile.load();
  await new Promise(r => setTimeout(r, 40));

  assert.equal(errorEvents, 1);
  assert.equal(noticeNodes[0].textContent, 'CharTiles · Chart tile failed to load · Not for navigation');
});

test('native plugin installs directly and reads from the mounted viewer', async () => {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('./native.js', import.meta.url))],
    bundle: true, write: false, minify: true, format: 'iife',
  });
  const requests = [];
  const {sandbox, addedBase, addedOverlays} = createOverlaySandbox(async url => {
    requests.push(String(url));
    return new Response('fail', {status: 500});
  });
  sandbox.document.baseURI = 'http://localhost:8100/viewer/?tab=map';
  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sandbox.loadPlugins, undefined);
  assert.deepEqual(addedBase.map(layer => layer.name), ['CharTiles']);
  assert.equal(addedOverlays.length, 3);
  assert.equal(requests[0], 'http://localhost:8100/viewer/pmtiles/0.pmtiles');
});
