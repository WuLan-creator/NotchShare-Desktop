import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import './build-eisland.mjs';
await mkdir('out/ui', { recursive: true });
await mkdir('out/candidate', { recursive: true });
await build({ entryPoints: ['ui/island/candidate.tsx'], outfile: 'out/candidate/candidate.js', bundle: true, platform: 'browser', minify: true, define: { 'process.env.NODE_ENV': '"production"' } });
await writeFile('out/candidate/index.html', '<!doctype html><html lang="zh-Hans"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; connect-src \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NotchShare</title><link rel="stylesheet" href="candidate.css"></head><body><div id="root"></div><script src="candidate.js"></script></body></html>');
await build({ entryPoints: ['ui/island/probe.tsx'], outfile: 'out/ui/probe.js', bundle: true, platform: 'browser', minify: true, define: { 'process.env.NODE_ENV': '"production"' } });
await writeFile('out/ui/index.html', '<!doctype html><html lang="zh-Hans"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; connect-src \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NotchShare M0</title><link rel="stylesheet" href="probe.css"></head><body><div id="root"></div><script src="probe.js"></script></body></html>');
