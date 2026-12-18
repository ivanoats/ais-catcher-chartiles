import {PMTilesVectorSource} from 'ol-pmtiles';

// Inspection symbols adapted from CharTiles web/portrayal.js.
const symbols = {BOYLAT: '◇', BOYSAW: '◇', BOYSPP: '◇', BCNLAT: '△', LIGHTS: '✦', WRECKS: '×', UWTROC: '+', OBSTRN: '□'};

const previous = window.loadPlugins;
window.loadPlugins = function () {
  previous?.();
  const {ol, AISCatcher: api} = window;
  const {Style, Stroke, Fill, Text} = ol.style;
  const source = new PMTilesVectorSource({
    url: new URL('/puget.pmtiles', location.href).href, tileSize: 256,
    wrapX: false, attributions: 'CharTiles · NOAA ENC · Not for navigation',
  });
  const layer = (style, options = {}) => new ol.layer.VectorTile({
    source, style, visible: false, renderMode: 'vector', ...options,
  });
  const fill = color => new Style({fill: new Fill({color})});
  const line = (color, width) => new Style({zIndex: 1, stroke: new Stroke({color, width})});
  const land = fill('#eee9d9');
  const coast = line('#706e58', 1.3);
  // Use the local 9.1 m contour as the tint cutoff. A broad range like
  // Shilshole's 9.1–182.8 m polygon must not look uniformly shallow.
  const bands = ['#80bfaf', '#47b6d5', '#85cfe6', '#b3dfef'].map(fill);
  const contour = line('#204559', 1.6);
  const label = (text, color, font) => new Style({text: new Text({
    text, font, fill: new Fill({color}), stroke: new Stroke({color: '#fff', width: 3}),
  })});
  const marks = new Map(Object.entries(symbols).map(([key, text]) => [
    key, label(text, key === 'LIGHTS' ? '#782a9f' :
      ['WRECKS','UWTROC','OBSTRN'].includes(key) ? '#ab1746' : '#134942', 'bold 19px sans-serif'),
  ]));
  const base = layer(f => {
    if (f.get('layer') === 'LNDARE') return land;
    if (f.get('layer') === 'COALNE') return coast;
  }, {background: '#edf3f4'});
  api.addTileLayer('CharTiles', base);
  api.addOverlayLayer('ENC depths', layer(f => {
    if (f.get('layer') === 'DEPCNT') return contour;
    if (f.get('layer') !== 'DEPARE') return;
    const d = f.get('DRVAL1');
    if (Number.isFinite(d) && d < 9.1) return bands[[0, 3.6, 5.4].filter(t => d >= t).length];
  }));
  api.addOverlayLayer('ENC marks', layer(f => marks.get(f.get('layer')), {declutter: true}));
  api.addOverlayLayer('ENC soundings (m)', layer((f, resolution) => {
    const d = f.get('depth_m');
    if (resolution <= 10 && f.get('layer') === 'SOUNDG' && Number.isFinite(d))
      return label(String(d), '#16455c', '12px sans-serif');
  }, {declutter: true}));

  // AIS-catcher appends URL overlays to saved preferences on each launch.
  queueMicrotask(() => { api.settings.map_overlay = [...new Set(api.settings.map_overlay)]; });

  const notice = document.createElement('div');
  notice.textContent = 'CharTiles · NOAA ENC · 15 Dec 2026 · Experimental · Not for navigation';
  notice.style.cssText = 'position:absolute;top:9px;left:50%;transform:translateX(-50%);z-index:5;background:#102e3ee6;color:white;font:12px/1.4 system-ui;padding:4px 9px;border-radius:4px;pointer-events:none;width:max-content;max-width:70%;text-align:center';
  document.getElementById('map').append(notice);
  source.on('tileloaderror', () => { notice.textContent = 'CharTiles · Chart tile failed to load · Not for navigation'; });
};
