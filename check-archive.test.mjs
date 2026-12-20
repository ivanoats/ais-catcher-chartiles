import assert from 'node:assert/strict';
import test from 'node:test';
import {checkArchiveHead} from './check-archive.mjs';

const chart = 'http://127.0.0.1:8100/pmtiles/puget.pmtiles';
const makeFetch = (...responses) => {
  const calls = [];
  const fetchImpl = (url, options) => {
    calls.push({url, options});
    assert.ok(responses.length, 'Unexpected request');
    const response = responses.shift();
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  };
  return {calls, fetchImpl};
};
const assertRangeProbe = calls => {
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, chart);
  assert.equal(calls[0].options.method, 'HEAD');
  assert.equal(calls[1].url, chart);
  assert.equal(calls[1].options.headers.Range, 'bytes=0-6');
  assert.ok(calls.every(call => call.options.redirect === 'error'));
};

test('native HEAD 200 passes without another request', async () => {
  const response = new Response(null, {status: 200, headers: {'Content-Length': '65000000'}});
  const {calls, fetchImpl} = makeFetch(response);
  assert.equal(await checkArchiveHead(chart, fetchImpl), response);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'HEAD');
});

test('native missing archive explains configuration, basename and readability', async () => {
  const {calls, fetchImpl} = makeFetch(
    new Response(null, {status: 404}),
    new Response('No such archive', {status: 404}),
  );
  await assert.rejects(checkArchiveHead(chart, fetchImpl), {
    message: /HEAD .* returned HTTP 404; expected 200.*No such archive.*not configured under this basename or is not readable.*PMTILES/,
  });
  assertRangeProbe(calls);
});

test('older or wrong service on the native port explains the other 404', async () => {
  const {calls, fetchImpl} = makeFetch(
    new Response(null, {status: 404}),
    new Response('Not Found', {status: 404}),
  );
  await assert.rejects(checkArchiveHead(chart, fetchImpl), {
    message: /Range GET also returned 404.*older build or the wrong service.*AIS_VIEWER_PORT.*older service is already running/,
  });
  assertRangeProbe(calls);
});

test('range GET success does not hide a failing HEAD contract', async () => {
  const {calls, fetchImpl} = makeFetch(
    new Response(null, {status: 404}),
    new Response('PMTiles', {status: 206}),
  );
  await assert.rejects(checkArchiveHead(chart, fetchImpl), {
    message: /Range GET returned 206.*HEAD is not working as required/,
  });
  assertRangeProbe(calls);
});

test('other HEAD status and connection failures report the endpoint and setup', async () => {
  const unavailable = makeFetch(new Response(null, {status: 503}));
  await assert.rejects(checkArchiveHead(chart, unavailable.fetchImpl), {
    message: /returned HTTP 503; expected 200.*63292473/,
  });
  assert.equal(unavailable.calls.length, 1);
  const failed = makeFetch(new Error('connection refused'));
  await assert.rejects(checkArchiveHead(chart, failed.fetchImpl), {
    message: /Cannot reach PMTiles endpoint.*AIS_VIEWER_PORT/,
  });
});

test('failed range probe preserves the original HEAD failure', async () => {
  const {calls, fetchImpl} = makeFetch(
    new Response(null, {status: 404}),
    new Error('range probe failed'),
  );
  await assert.rejects(checkArchiveHead(chart, fetchImpl), {
    message: /HEAD .* returned HTTP 404; expected 200.*diagnostic range GET also failed/,
  });
  assertRangeProbe(calls);
});
