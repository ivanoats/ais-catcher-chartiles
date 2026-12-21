import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const plugin = readFileSync(new URL('./chartiles.pjs', import.meta.url), 'utf8');
const snapshot = /^\s*const SNAPSHOT = '([^']+)';$/m.exec(plugin)?.[1];
const inspection = `CharTiles · NOAA ENC · ${snapshot} · Experimental · Not for navigation`;
const tileError = `${inspection} · 1 chart tile failed to load this session`;
const headerError = `${inspection} · Chart header did not load`;
const sourceError = `${inspection} · Chart source failed to load`;

class Options {
  constructor(options) { this.options = options; }
}
class NativeSource extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.state = 'loading';
    this.ol_uid = 'host-assigned';
  }
  getState() { return this.state; }
  setState(state) {
    this.state = state;
    this.emit('change');
  }
}
class NativeTile extends EventEmitter {
  state = 1; // LOADING
  getState() { return this.state; }
  addEventListener(type, listener) { this.on(type, listener); }
  setState(state) {
    this.state = state;
    this.emit('change');
  }
}
function load({dark = false, version = 5, native = true, href = 'http://localhost:8100/?tab=map'} = {}) {
  const layers = new Map();
  const notices = [];
  const timers = new Map();
  let nextTimer = 0;
  const changes = new EventEmitter();
  const redrawn = new Set();
  const frames = [];
  class VectorTile extends Options {
    changed() { redrawn.add(this); }
  }
  function trigger(event) {
    redrawn.clear();
    changes.emit(event);
    return redrawn.size > 0;
  }
  const settings = {dark_mode: dark, map_day: 'CharTiles', map_night: 'CharTiles', map_overlay: ['ENC marks', 'ENC marks']};
  const api = {
    PLUGIN_API_VERSION: version, settings,
    addTileLayer: (name, layer) => layers.set(name, {type: 'base', ...layer.options}),
    addOverlayLayer: (name, layer) => layers.set(name, {type: 'overlay', ...layer.options}),
  };
  const previousHook = () => assert.fail('The native plugin must not call a global hook');
  const window = {
    loadPlugins: previousHook, AISCatcher: api,
    ol: {
      source: native ? {PMTilesVector: NativeSource} : {},
      layer: {VectorTile},
      style: {Style: Options, Stroke: Options, Fill: Options, Text: Options},
    },
  };
  const document = {
    documentElement: {},
    addEventListener: (type, callback) => changes.on(type, callback),
    createElement: type => {
      assert.equal(type, 'div');
      return {style: {}};
    },
    getElementById: id => {
      assert.equal(id, 'map');
      return {append: node => notices.push(node)};
    },
  };
  runInNewContext(plugin, {
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) {
        assert.equal(target, document.documentElement);
        assert.equal(options.attributes, true);
        assert.deepEqual([...options.attributeFilter], ['class']);
        changes.on('theme', this.callback);
      }
    },
    requestAnimationFrame: callback => frames.push(callback),
    queueMicrotask, window, document, location: {href}, URL,
    setTimeout: (callback, delay) => {
      assert.equal(delay, 15000);
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout: id => timers.delete(id),
  }, {filename: 'chartiles.pjs'});
  assert.equal(notices.length, 1);
  assert.equal(window.loadPlugins, previousHook);
  assert.deepEqual(settings.map_overlay, ['ENC marks', 'ENC marks']);
  return {
    settings,
    resetMaps() {
      changes.emit('click', {target: {closest: selector => selector === '[data-action="applyDefaultSettings"]'}});
      settings.map_day = 'OpenStreetMap';
      settings.map_night = 'OpenStreetMap';
      for (const callback of frames.splice(0)) callback();
    },
    selectMap(kind, name) {
      settings[kind] = name;
      return trigger('change');
    },
    setDark(value) {
      settings.dark_mode = value;
      return trigger('theme');
    },
    layers, notice: notices[0], timers,
    source: layers.get('CharTiles')?.source,
    expire: () => {
      for (const [id, callback] of timers) {
        timers.delete(id);
        callback();
      }
    },
  };
}
const feature = (layer, properties = {}) => ({
  get: key => ({layer, ...properties})[key],
});
const fillColor = style => style?.options.fill.options.color;
const stroke = style => style.options.stroke.options;
const textStyle = style => style.options.text.options;
const plain = value => JSON.parse(JSON.stringify(value));
// Node's strict equality assertion requires an expected argument. Keep exact
// undefined semantics rather than relying on a falsy value or omitting it.
const assertUndefined = actual => assert.ok(actual === undefined, 'Expected undefined');

test('plugin metadata, native source and relative archive URL', () => {
  const metadata = JSON.parse(plugin.split('\n')[0].slice(3));
  assert.equal(metadata.version, 5);
  assert.match(metadata.description, /not for navigation/i);
  const {layers, source, notice} = load({
    href: 'https://viewer.example/ais/?tab=map',
  });
  assert.ok(source instanceof NativeSource);
  assert.equal(source.ol_uid, 'host-assigned');
  assert.deepEqual(plain(source.options), {
    url: 'https://viewer.example/ais/pmtiles/puget.pmtiles',
    tileSize: 256, wrapX: false,
    attributions: 'CharTiles · NOAA ENC · Not for navigation',
  });
  assert.equal(notice.textContent, inspection);
  assert.match(notice.style.cssText, /pointer-events:none/);
  assert.deepEqual([...layers.keys()], ['CharTiles', 'CharTiles Dark', 'ENC depths', 'ENC marks', 'ENC soundings (m)']);
  assert.equal(layers.get('CharTiles').type, 'base');
  for (const [name, layer] of layers) {
    assert.equal(layer.source, source);
    assert.equal(layer.visible, false);
    assert.equal(layer.renderMode, 'vector');
    assert.equal(layer.type, name.startsWith('CharTiles') ? 'base' : 'overlay');
  }
  assert.equal(layers.get('ENC marks').declutter, true);
  assert.equal(layers.get('ENC soundings (m)').declutter, true);
});

test('base background, coastline and land colors are unchanged', () => {
  const {layers} = load();
  const {style, background} = layers.get('CharTiles');
  assert.equal(background, '#edf3f4');
  assert.equal(fillColor(style(feature('LNDARE'))), '#eee9d9');
  const coast = style(feature('COALNE'));
  assert.deepEqual(plain(stroke(coast)), {color: '#706e58', width: 1.3});
  assert.equal(coast.options.zIndex, 1);
  assertUndefined(style(feature('DEPARE')));
});

test('depth area cutoffs, missing data, and contour styling', () => {
  const style = load().layers.get('ENC depths').style;
  for (const [depth, expected] of [
    [-1, '#80bfaf'], [-0.01, '#80bfaf'],
    [0, '#47b6d5'], [3.599, '#47b6d5'],
    [3.6, '#85cfe6'], [5.399, '#85cfe6'],
    [5.4, '#b3dfef'], [9.099, '#b3dfef'],
    [9.1, undefined], [182.8, undefined],
    [NaN, undefined], [Infinity, undefined], [null, undefined],
    ['3.6', undefined], [undefined, undefined],
  ]) {
    assert.equal(fillColor(style(feature('DEPARE', {DRVAL1: depth}))), expected, String(depth));
  }
  assertUndefined(style(feature('DEPARE', {DRVAL1: 9.1, DRVAL2: 182.8})));
  const contour = style(feature('DEPCNT'));
  assert.deepEqual(plain(stroke(contour)), {color: '#204559', width: 1.6});
  assert.equal(contour.options.zIndex, 1);
  assertUndefined(style(feature('SOUNDG', {depth_m: 2})));
});

test('all eight marks use original symbol, color, font and white halo', () => {
  const style = load().layers.get('ENC marks').style;
  for (const [layer, glyph, color] of [
    ['BOYLAT', '◇', '#134942'], ['BOYSAW', '◇', '#134942'],
    ['BOYSPP', '◇', '#134942'], ['BCNLAT', '△', '#134942'],
    ['LIGHTS', '✦', '#782a9f'], ['WRECKS', '×', '#ab1746'],
    ['UWTROC', '+', '#ab1746'], ['OBSTRN', '□', '#ab1746'],
  ]) {
    const labelOptions = textStyle(style(feature(layer)));
    assert.equal(labelOptions.text, glyph);
    assert.equal(labelOptions.font, 'bold 19px sans-serif');
    assert.equal(labelOptions.fill.options.color, color);
    assert.deepEqual(plain(labelOptions.stroke.options), {color: '#fff', width: 3});
  }
  assertUndefined(style(feature('OTHER')));
});

test('soundings retain meter labels, cutoff, finite values and cache', () => {
  const style = load().layers.get('ENC soundings (m)').style;
  const sounding = feature('SOUNDG', {depth_m: 3.7});
  assertUndefined(style(sounding, 10.001));
  const rendered = style(sounding, 10);
  assert.equal(style(sounding, 1), rendered);
  const labelOptions = textStyle(rendered);
  assert.equal(labelOptions.text, '3.7');
  assert.equal(labelOptions.font, '12px sans-serif');
  assert.equal(labelOptions.fill.options.color, '#16455c');
  assert.deepEqual(plain(labelOptions.stroke.options), {color: '#fff', width: 3});
  assert.equal(textStyle(style(feature('SOUNDG', {depth_m: 0}), 10)).text, '0');
  for (const depth of [undefined, null, '3.7', NaN, Infinity]) {
    assertUndefined(style(feature('SOUNDG', {depth_m: depth}), 1));
  }
  assertUndefined(style(feature('DEPARE', {depth_m: 3.7}), 1));
});

test('night soundings use a subtle outline and refresh on theme changes only', () => {
  const {layers, setDark} = load({dark: true});
  const style = layers.get('ENC soundings (m)').style;
  const point = feature('SOUNDG', {depth_m: 3.7});
  const night = style(point, 10);
  const outline = rendered => plain(textStyle(rendered).stroke.options);
  assert.deepEqual(outline(night), {color: 'rgba(255,255,255,0.25)', width: 3});
  assert.equal(setDark(true), false);
  assert.equal(style(point, 10), night);
  assert.equal(setDark(false), true);
  assert.deepEqual(outline(style(point, 10)), {color: '#fff', width: 3});
  assert.equal(setDark(true), true);
  assert.deepEqual(outline(style(point, 10)), outline(night));
  assert.deepEqual(outline(layers.get('ENC marks').style(feature('LIGHTS'))), {color: '#fff', width: 3});
});

test('dark basemaps share one palette across map and theme changes', () => {
  const {layers, setDark, selectMap} = load({dark: true});
  const style = layers.get('ENC soundings (m)').style;
  const point = feature('SOUNDG', {depth_m: 35.3});
  const current = () => textStyle(style(point, 10));
  assert.equal(current().fill.options.color, '#16455c');
  assert.equal(selectMap('map_night', 'OpenFreeMap Dark'), true);
  const bright = current();
  assert.equal(bright.fill.options.color, '#d0e6f2');
  assert.equal(selectMap('map_day', 'AIS-catcher Dark'), false);
  assert.equal(setDark(false), false);
  assert.equal(current(), bright);
  assert.equal(selectMap('map_day', 'OpenFreeMap Dark (no labels)'), false);
  assert.equal(current(), bright);
  assert.equal(selectMap('map_day', 'CharTiles'), true);
  assert.equal(current().fill.options.color, '#16455c');
});

test('Satellite gets bright soundings over imagery while keeping the original depth colors', () => {
  const {layers, selectMap} = load();
  assert.equal(selectMap('map_day', 'Satellite'), true);
  const style = layers.get('ENC soundings (m)').style;
  const label = textStyle(style(feature('SOUNDG', {depth_m: 35.3}), 10));
  assert.equal(label.fill.options.color, '#f0faff');
  assert.deepEqual(plain(label.stroke.options), {color: '#102733', width: 3});
  assert.equal(stroke(layers.get('ENC depths').style(feature('DEPCNT'))).color, '#204559');
});

test('settings restored after plugin load refresh cached day styles without a DOM event', async () => {
  for (const name of ['CharTiles Dark', 'OpenFreeMap Dark']) {
    const {layers, settings} = load();
    const style = layers.get('ENC soundings (m)').style;
    const point = feature('SOUNDG', {depth_m: 35.3});
    assert.equal(textStyle(style(point, 10)).fill.options.color, '#16455c');
    settings.map_day = name;
    await Promise.resolve();
    assert.equal(textStyle(style(point, 10)).fill.options.color, '#d0e6f2');
    assert.equal(stroke(layers.get('ENC depths').style(feature('DEPCNT'))).color, '#5794ad');
    assert.equal(textStyle(layers.get('ENC marks').style(feature('WRECKS'))).fill.options.color, '#ff8894');
  }
});

test('reset restores default overlay colors without a theme or map change event', async () => {
  const {layers, selectMap, resetMaps} = load({dark: true});
  await Promise.resolve();
  selectMap('map_night', 'CharTiles Dark');
  const style = layers.get('ENC soundings (m)').style;
  const point = feature('SOUNDG', {depth_m: 6});
  assert.equal(textStyle(style(point, 10)).fill.options.color, '#d0e6f2');
  resetMaps();
  assert.equal(textStyle(style(point, 10)).fill.options.color, '#16455c');
  assert.equal(stroke(layers.get('ENC depths').style(feature('DEPCNT'))).color, '#204559');
  assert.equal(textStyle(layers.get('ENC marks').style(feature('WRECKS'))).fill.options.color, '#ab1746');
});

test('CharTiles Dark recolors all three overlays and restores them on a basemap switch', () => {
  const {layers, selectMap, setDark} = load({dark: true});
  const base = layers.get('CharTiles Dark');
  assert.equal(base.background, '#091827');
  assert.equal(fillColor(base.style(feature('LNDARE'))), '#35383f');
  assert.equal(stroke(base.style(feature('COALNE'))).color, '#c1aa81');
  const depths = layers.get('ENC depths').style;
  const mark = () => textStyle(layers.get('ENC marks').style(feature('WRECKS')));
  const ink = () => textStyle(layers.get('ENC soundings (m)').style(feature('SOUNDG', {depth_m: 6}), 10)).fill.options.color;
  assert.equal(selectMap('map_night', 'CharTiles Dark'), true);
  assert.equal(ink(), '#d0e6f2');
  assert.equal(mark().fill.options.color, '#ff8894');
  assert.equal(stroke(depths(feature('DEPCNT'))).color, '#5794ad');
  assert.deepEqual([-1, 0, 3.6, 5.4, 9.1].map(DRVAL1 => fillColor(depths(feature('DEPARE', {DRVAL1})))),
    ['#34675d', '#22677b', '#194b65', '#12344f', undefined]);
  assert.equal(selectMap('map_night', 'OpenFreeMap Dark'), false);
  assert.equal(ink(), '#d0e6f2');
  assert.equal(mark().fill.options.color, '#ff8894');
  assert.equal(stroke(depths(feature('DEPCNT'))).color, '#5794ad');
  assert.equal(selectMap('map_night', 'Satellite'), true);
  assert.equal(ink(), '#f0faff');
  assert.equal(mark().fill.options.color, '#ab1746');
  assert.equal(stroke(depths(feature('DEPCNT'))).color, '#204559');
  assert.equal(selectMap('map_day', 'CharTiles Dark'), false);
  assert.equal(setDark(false), true);
  assert.equal(ink(), '#d0e6f2');
});

test('old API and API 5 without native PMTiles fail with a visible warning', () => {
  for (const options of [{version: 4}, {native: false}]) {
    const {layers, notice, timers} = load(options);
    assert.equal(layers.size, 0);
    assert.match(notice.textContent, /Native PMTiles support required · Not for navigation/);
    assert.equal(timers.size, 0);
  }
});

test('native source tileloaderror retains the inspection warning', () => {
  const {source, notice} = load();
  source.setState('ready');
  source.emit('tileloaderror', {tile: new NativeTile()});
  assert.equal(notice.textContent, tileError);
});

test('detect LOADED then ERROR even when source emits no tileloaderror', () => {
  const {source, notice} = load();
  source.setState('ready');
  const tile = new NativeTile();
  source.emit('tileloadstart', {tile});
  source.emit('tileloadstart', {tile}); // one observer per tile
  assert.equal(tile.listenerCount('change'), 1);
  tile.setState(2); // setFeatures([]) in native ol-pmtiles
  assert.equal(notice.textContent, inspection);
  tile.setState(3); // subsequent ERROR otherwise missed by source
  assert.equal(notice.textContent, tileError);
});

test('missing tile is not a failure (LOADED then EMPTY)', () => {
  const {source, notice} = load();
  const tile = new NativeTile();
  source.setState('ready');
  source.emit('tileloadstart', {tile});
  tile.setState(2);
  tile.setState(4);
  assert.equal(notice.textContent, inspection);
});

test('source error, header stall and delayed readiness are visible', () => {
  const failed = load();
  failed.source.setState('error');
  assert.equal(failed.notice.textContent, sourceError);
  assert.equal(failed.timers.size, 0);
  const delayed = load();
  delayed.expire();
  assert.equal(delayed.notice.textContent, headerError);
  assert.equal(delayed.source.getState(), 'loading');
  delayed.source.setState('ready');
  assert.equal(delayed.notice.textContent, inspection);
  const ready = load();
  ready.source.setState('ready');
  assert.equal(ready.timers.size, 0);
  ready.expire();
  assert.equal(ready.notice.textContent, inspection);
});


test('snapshot date in README matches the standalone plugin', () => {
  assert.match(snapshot, /^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`snapshot dated ${snapshot}`));
});

test('tile failure count is historical, deduplicated and does not imply complete outage', () => {
  const {source, notice} = load();
  const firstTile = new NativeTile();
  const secondTile = new NativeTile();
  const healthyTile = new NativeTile();
  source.setState('ready');
  source.emit('tileloadstart', {tile: firstTile});
  firstTile.setState(3);
  source.emit('tileloaderror', {tile: firstTile}); // duplicate host event
  assert.equal(notice.textContent, tileError);
  source.emit('tileloadstart', {tile: healthyTile});
  healthyTile.setState(2);
  assert.equal(notice.textContent, tileError); // an unrelated success cannot prove recovery
  source.emit('tileloadstart', {tile: secondTile});
  secondTile.setState(3);
  assert.equal(notice.textContent, `${inspection} · 2 chart tiles failed to load this session`);
  firstTile.setState(2);
  assert.equal(notice.textContent, `${inspection} · 2 chart tiles failed to load this session`);
});
