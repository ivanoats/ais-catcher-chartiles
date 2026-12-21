# AIS-catcher + CharTiles

See live AIS traffic over Puget Sound with an experimental chart layer in
[AIS-catcher](https://github.com/jvde-github/AIS-catcher). The local
[CharTiles](https://chartiles.com/) archive contains selected features from
120 NOAA Electronic Navigational Charts, from Olympia to Admiralty Inlet,
including Hood Canal.

**For inspection only. Not for navigation.** The charts are a snapshot dated 15 Dec 2026. Vessel positions update independently. Symbols are simplified
and some contours end abruptly. See the [Shilshole Bay screenshots and
source investigation](https://github.com/ivanoats/chartiles/issues/25).

## Requirements

Use AIS-catcher with native PMTiles serving and viewer support, plugin API
5 or higher, and the overlay URL deduplication fix. The tagged
[v0.71 release](https://github.com/jvde-github/AIS-catcher/releases/tag/v0.71)
(November 13) predates the change; a version string of 0.71 alone is not
sufficient. On December 18, 2026, the following commits landed:

- [4abcabcc](https://github.com/jvde-github/AIS-catcher/commit/4abcabcc6899b24631a25a5deb89d18a7b509c3d):
  native archive endpoint and vector/raster sources.
- [16e61579](https://github.com/jvde-github/AIS-catcher/commit/16e6157912e7b53596b110367b940918c1dbee8e):
  first baked web assets containing those sources.
- [6eaf634f](https://github.com/jvde-github/AIS-catcher/commit/6eaf634ffbc7b4f4048decd07990cd5f0a2fb7d2):
  deduplicates URL overlay settings before rendering.
- [63292473](https://github.com/jvde-github/AIS-catcher/commit/6329247375e256909c2d86547b3043f44552f225):
  baked web assets containing both changes. **Use a build of this commit or a
  verified descendant.**

Choose an upstream edge build or build that revision yourself using
AIS-catcher's [installation instructions](https://github.com/jvde-github/AIS-catcher).
Confirm the packaged executable includes the corresponding baked viewer assets.
The latest stable release checked December 20 was still v0.71.

## Try it locally

No Node.js, npm, bundling, external chart server or proxy is needed for normal
operation. Obtain [chartiles.pjs](chartiles.pjs) and the pinned archive:

```sh
curl -fL -o puget.pmtiles https://chartiles-data.ivanstorck.workers.dev/charts/ed4b50f2d900854efd555422b22cae36b44fd86c17dee7c170c39a9a728f9502.pmtiles
printf '%s  %s\n' ed4b50f2d900854efd555422b22cae36b44fd86c17dee7c170c39a9a728f9502 puget.pmtiles | shasum -a 256 -c
```

On Linux, use `sha256sum -c` in place of `shasum -a 256 -c`.
If you have the exact archive already, copy it or create a symlink named
`puget.pmtiles` and verify it instead. The filename must match the plugin's
URL. Check the digest again if you replace the archive, and update the `SNAPSHOT`
constant in `chartiles.pjs` and this README's snapshot date together.
The unit tests check that the dates agree. Native ETags detect
changes but do not verify the pinned snapshot's cryptographic hash.

Stop the old preview and preserve your existing receiver, input device,
output, and network configuration. Add the following options to your existing
AIS-catcher viewer configuration (replace the existing `-N 8100` options
rather than starting a competing receiver):

```sh
AIS-catcher -N 8100 PMTILES "$PWD/puget.pmtiles" PLUGIN "$PWD/chartiles.pjs"
```

Use absolute paths and make both files readable by the AIS-catcher process.
Keep any other existing command-line flags. Managed mode may require editing
the underlying configuration rather than using a control-panel field; see
[Jasper's notes](https://github.com/jvde-github/AIS-catcher/issues/704#issuecomment-7846361277).
This example is intended for a local viewer. Retain appropriate interface
binding and access controls on AIS-catcher itself; do not expose a previously
loopback-only preview or receiver to untrusted networks.

### macOS LaunchAgent with station.json

If a LaunchAgent already starts AIS-catcher, check the plist's
`ProgramArguments` and any startup script it calls. Find the file passed
to `-C` (for example, `-C /path/to/station.json`). Confirm the executable
the agent uses meets the [requirements](#requirements). It may differ
from the one on your shell's `PATH`.

Back up the plist, startup script and configuration privately. In
`station.json`, find the existing viewer entry in the `server` array.
Add only `pmtiles` and `plugin` to that entry. This example shows just
the viewer object for port 8100.

```json
{
  "port": "8100",
  "pmtiles": "/path/to/chartiles/puget.pmtiles",
  "plugin": "/path/to/chartiles/chartiles.pjs"
}
```

AIS-catcher serves each archive by filename. Name the file or symlink
`puget.pmtiles` so the plugin can fetch `pmtiles/puget.pmtiles`. Pointing
directly at a hash-named file leaves that URL returning 404.

Keep both files somewhere the agent can read, such as alongside
`station.json`. [macOS privacy controls](https://support.apple.com/guide/security/controlling-app-access-to-files-secddd1d86a6/web)
can restrict access to Downloads, Desktop, Documents and iCloud Drive.
Use full absolute paths in the JSON.

Keep the existing port, bind address, other server entries and all receiver,
feed and logging settings. If the agent already loads this file with a
compatible build, the plist can stay unchanged.

To restart a loaded user agent, replace `com.example.ais-catcher` with
the plist's `Label` and run this when a brief pause in reception and
feeding is acceptable.

```sh
launchctl kickstart -k "gui/$(id -u)/com.example.ais-catcher"
```

Check the startup log for `Server: PMTiles archive … at pmtiles/puget.pmtiles`.
The plist's `StandardOutPath` or `StandardErrorPath`, if set, or the startup
script can tell you where to look. The viewer can start even if it skips
an unreadable archive. [Check the archive response](#how-it-works) on the
viewer's port before opening the map.

### View the chart

Open the [Shilshole Bay view](http://127.0.0.1:8100/?tab=map&lat=47.665&lon=-122.435&zoom=12.7&map_day=CharTiles&map_night=CharTiles&map_overlay=ENC+depths&map_overlay=ENC+marks)
on the native viewer port, not the former 18110 proxy port. Dismiss the
first-visit About dialog. Choose **Map layers and styling** to change opacity
or switch overlays. Choose **CharTiles** for pale water or **CharTiles Dark**
for deep blue water and lighter contours, marks and soundings. Either map
can be used for day or night. Both draw land and coastline from the same
local archive. Switching maps preserves your overlay selections.

OpenFreeMap Dark (with or without labels) and AIS-catcher Dark use the
same ENC colors as CharTiles Dark. Satellite uses light sounding numbers
with a dark outline and keeps the daytime depth bands and marks.

- **ENC depths** draws contours above the fills. Only depth areas with a lower
  bound below 9.1 m get a tint. Untinted water is not a depth guarantee.
- **ENC marks** uses diamonds for buoys, triangles for beacons, stars for
  lights, crosses for wrecks, plus signs for rocks and squares for obstructions.
- **ENC soundings (m)** shows individual depths in meters at zoom 14 and up
  (resolution <= 10 m/pixel).

The example link enables depths and marks; soundings can be enabled manually.
Reopen the native viewer without overlay query parameters to use saved choices.

## How it works

AIS-catcher serves the configured archive at `pmtiles/puget.pmtiles`, relative
to its viewer, and handles HTTP byte ranges, HEAD and ETags. Requests spanning
more than 2 MiB are refused; Jasper reported the largest tile in this archive
was 323 KB. A normal GET without Range for the large archive is not a valid
health check. Use:

```sh
curl -I http://127.0.0.1:8100/pmtiles/puget.pmtiles
curl -fsS -H 'Range: bytes=0-6' http://127.0.0.1:8100/pmtiles/puget.pmtiles
```

Expect 200 with total Content-Length, Accept-Ranges: bytes and ETag on the
first command, and the text `PMTiles` from a 206 response to the second.

If HEAD returns 404, the live test probes a seven-byte range GET to help
identify the problem. On macOS, check the existing listener without stopping it:

```sh
lsof -nP -iTCP:8100 -sTCP:LISTEN
curl -i -H 'Range: bytes=0-6' http://127.0.0.1:8100/pmtiles/puget.pmtiles
```

- A response of `No such archive` means the native route exists but the
  configured archive is missing, unreadable or registered under another
  filename. Check the running service configuration, archive basename and
  file permissions.
- Any other 404 may indicate an older build or wrong viewer port. An already
  running service can occupy 8100 even if a new instance fails to start.
  Upgrade/configure the existing service, or test a separate viewer on a
  different port only if it does not compete for the same receiver input.
  Set `AIS_VIEWER_PORT` to that viewer's actual port.
- A successful 206 on the range GET with a failed HEAD is still a failing
  preflight; the native HEAD contract must work.

Do not start a second competing receiver or stop a service blindly.

The host embeds OpenLayers 10.9.0 and ol-pmtiles 2.0.2. The standalone plugin
uses `ol.source.PMTilesVector` and shares that one source across all five
layers, using the original tile size, labels, and attribution. The
chart works from disk; other built-in maps and viewer features may require
Internet access.

The host and plugin do not load multiple OpenLayers copies. No source UID
mutation, custom MVT parser, manual tile grid, proxy injection, or plugin
load-hook wrapper remains. The URL overlay list workaround can also be
removed at the required upstream revision.

### Chart failure warnings

The plugin retains the inspection banner and tile failure notice. Because
ol-pmtiles 2.0.2 can mark a tile loaded before marking it failed, the plugin
also listens for the tile's own ERROR state (OpenLayers TileState.ERROR = 3),
not only the host source's tileloaderror event. The banner counts distinct
tile objects that failed during this session, deduplicating repeated signals
for the same tile. This is a historical count, not a claim that every tile
is still unavailable. An unrelated success cannot establish recovery. Reload
to retry and reset the count. The snapshot and inspection warning remain
visible even when a warning is present. If the source remains loading
for 15 seconds, a visible header warning replaces the inspection banner; if
it later becomes ready, the inspection banner returns. This observer neither
replaces the native loader nor changes the tile/source state.

A limitation remains in the native library: a rejected header initialization
promise is not caught by ol-pmtiles 2.0.2, so the browser may report an
unhandled rejection and the source may stay loading. The warning handles the
user-visible symptom, not the unhandled promise. A definitive loader fix
belongs upstream; do not silently suppress unrelated viewer exceptions.

## Regression tests

The runtime plugin is standalone. Node.js 24+ is needed only for development.

```sh
npm test
```

The unit tests execute the actual plugin in a mocked host environment without
network, dependencies or an AIS receiver. They cover native registration,
relative archive URL, shared source, exact original styles, thresholds,
symbols, sounding visibility/caching, warning counts, snapshot consistency,
the known native error event sequence, and HTTP preflight diagnostics.
GitHub Actions runs these dependency-free tests on Node.js 24.

For integration verification against your local AIS-catcher with an active
receiver and the pinned archive:

```sh
npm ci
npx playwright install chromium
npm run test:live
```

The live check verifies native HEAD/206/416/404, archive magic, ETag, range
boundaries, chart rendering requests, overlay switches, URL deduplication,
saved settings, a newer AIS signal and browser-only simulated archive
failures. It uses disposable browser profiles and never changes the archive
or receiver. On a quiet feed set `AIS_TIMEOUT_MS` to a larger value. If the
viewer uses a different local port set `AIS_VIEWER_PORT`. To capture a local
screenshot for visual comparison, optionally set `AIS_SCREENSHOT=1`; the
ignored screenshot in `build/ais.png` may contain vessel positions.

Visually compare Shilshole Bay at the same zoom to the earlier screenshots:
land/coast, depth bands/contours, marks, soundings at close zoom, covers and
gaps, overlay layering beneath live vessels, and the permanent inspection
notice. Also switch day/night and reload. Do not interpret the chart as a
navigation aid.

See [AIS-catcher #704](https://github.com/jvde-github/AIS-catcher/issues/704).
