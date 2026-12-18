import {build} from 'esbuild';

await build({
  entryPoints: ['native.js'],
  outfile: 'build/chartiles.js',
  bundle: true,
  minify: true,
  format: 'iife',
  banner: {js: '// {"version":5,"author":"Ivan Storck","description":"CharTiles Puget Sound NOAA ENC overlays"}'},
});
