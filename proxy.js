import {install} from './overlay.js';

const previous = window.loadPlugins;
window.loadPlugins = function () {
  previous?.();
  install(new URL('/puget.pmtiles', location.href).href);
};
