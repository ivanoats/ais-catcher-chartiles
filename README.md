# AIS-catcher + CharTiles

See live AIS traffic over Puget Sound with an experimental chart layer in
[AIS-catcher](https://github.com/jvde-github/AIS-catcher). The local
[CharTiles](https://chartiles.com/) archive contains selected features from
120 NOAA Electronic Navigational Charts, from Olympia to Admiralty Inlet,
including Hood Canal.

**For inspection only. Not for navigation.** The charts are a December 15,
2026 snapshot. Vessel positions update independently. Symbols are simplified
and some contours end abruptly. See the [Shilshole Bay screenshots and
source investigation](https://github.com/ivanoats/chartiles/issues/25).

## Try it locally

Use Node.js 24 or newer. Start your AIS-catcher web viewer on
<http://127.0.0.1:8100/> and check that it shows vessel traffic.
This example was tested with AIS-catcher v0.71, plugin API 5.

From the root of this repository, install the dependencies and download
the 65 MB archive once. The server verifies its SHA-256 on startup.

```sh
npm ci
curl -fL -o puget.pmtiles https://chartiles-data.ivanstorck.workers.dev/charts/ed4b50f2d900854efd555422b22cae36b44fd86c17dee7c170c39a9a728f9502.pmtiles
npm start
```

If you already have this exact archive, skip the download and use
`npm start -- /path/to/chart.pmtiles`.

Open <http://127.0.0.1:18110/> and dismiss the first-visit About dialog.
The map opens off Shilshole Bay in Seattle. Choose **Map layers and styling**
at lower right to change opacity or switch overlays.

- **ENC depths** draws contours above the fills. Only depth areas with a lower
  bound below 9.1 m get a tint. Untinted water is not a depth guarantee.
- **ENC marks** uses diamonds for buoys, triangles for beacons, stars for
  lights, crosses for wrecks, plus signs for rocks and squares for obstructions.
- **ENC soundings (m)** shows individual depths in meters at zoom 14 and up.

Stop the preview with Ctrl-C. The receiver keeps running.

## How it works

[serve.mjs](serve.mjs) starts a loopback proxy on port 18110. It forwards
GET and HEAD requests to the local viewer and appends the bundled plugin
to the response for `custom/plugins.js`. It also answers HTTP byte-range
requests for the local PMTiles file. The receiver needs no rebuild or
configuration changes.

[overlay.js](overlay.js) uses [ol-pmtiles](https://docs.protomaps.com/pmtiles/openlayers)
and the viewer's plugin API to register the coastline base map and three
overlays below the live vessels. The chart works from disk. Other base
maps and unrelated viewer features may require internet access.

Keep the proxy local. It exposes the receiver's GET endpoints and is intended
for an unauthenticated viewer. Do not expose it to the network or use it
as an administrative proxy.

## Check the live viewer

With the preview running, open another terminal in this directory and run

```sh
npx playwright install chromium
npm test
```

The test uses a fresh browser profile, waits up to 20 seconds for a newer
AIS signal, checks range responses and toggles each overlay. The local
screenshot in `build/ais.png` includes vessel positions and is ignored by Git.

See [AIS-catcher #704](https://github.com/jvde-github/AIS-catcher/issues/704).
