// Keep the preflight dependency-free so it also runs in CI without Playwright.
export async function checkArchiveHead(chart, fetchImpl = fetch) {
  const options = {redirect: 'error', signal: AbortSignal.timeout(5000)};
  const configuration = 'Confirm the native AIS-catcher build (63292473 or newer), viewer port (AIS_VIEWER_PORT), and PMTILES /absolute/path/puget.pmtiles configuration. If an older service is already running on that port, reconfigure that service or use the intended viewer port.';
  const head = await fetchImpl(chart, {...options, method: 'HEAD'}).catch(cause => {
    throw new Error(`Cannot reach PMTiles endpoint ${chart}. ${configuration}`, {cause});
  });
  if (head.status === 200) return head;

  let detail = '';
  if (head.status === 404) {
    // HEAD has no body. A bounded range GET distinguishes the native missing
    // archive response from an older server, wrong port or unsupported HEAD.
    try {
      const response = await fetchImpl(chart, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {Range: 'bytes=0-6'},
      });
      if (response.status === 404) {
        const message = (await response.text()).trim();
        detail = message === 'No such archive'
          ? ' Native endpoint responded "No such archive": the archive is not configured under this basename or is not readable.'
          : ' Range GET also returned 404: the viewer may be an older build or the wrong service.';
      } else {
        detail = response.status === 206
          ? ' Range GET returned 206, so the archive is reachable but HEAD is not working as required.'
          : ` Range GET returned HTTP ${response.status}.`;
        await response.body?.cancel();
      }
    } catch {
      detail = ' The diagnostic range GET also failed.';
    }
  }
  throw new Error(`HEAD ${chart} returned HTTP ${head.status}; expected 200.${detail} ${configuration}`);
}
