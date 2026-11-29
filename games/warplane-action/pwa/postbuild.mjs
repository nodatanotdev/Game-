#!/usr/bin/env node
/* Post-build: copy PWA files into dist/ + inject manifest link, PWA meta,
 * CSP allowances (manifest-src/worker-src) and SW registration into dist/index.html.
 * Run AFTER every game_studio_build. Idempotent. */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const gameDir = dirname(dirname(fileURLToPath(import.meta.url))); // .../games/warplane-action
const pwaDir = join(gameDir, 'pwa');
const distDir = join(gameDir, 'dist');
const htmlPath = join(distDir, 'index.html');

const FILES = ['manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png'];
for (const f of FILES) {
  const src = join(pwaDir, f);
  if (!existsSync(src)) { console.error('postbuild: missing ' + src); process.exit(1); }
  copyFileSync(src, join(distDir, f));
}

let html = readFileSync(htmlPath, 'utf8');
const edits = [];

// 1) CSP: allow same-origin manifest, icons and service worker
if (!html.includes("manifest-src")) {
  const cspNeedle = "form-action 'none'";
  if (!html.includes(cspNeedle)) { console.error('postbuild: CSP needle not found'); process.exit(1); }
  html = html.replace(cspNeedle, cspNeedle + "; manifest-src 'self'; worker-src 'self'");
  edits.push('csp');
}
if (!html.includes("img-src 'self'")) {
  if (!html.includes("img-src data:")) { console.error('postbuild: img-src needle not found'); process.exit(1); }
  html = html.replace("img-src data:", "img-src 'self' data:");
  edits.push('img-src');
}

// 2) head: manifest link + theme/apple metas
if (!html.includes('rel="manifest"')) {
  const headNeedle = '</title>';
  if (!html.includes(headNeedle)) { console.error('postbuild: title needle not found'); process.exit(1); }
  html = html.replace(headNeedle,
    '</title>' +
    '<link rel="manifest" href="manifest.json">' +
    '<meta name="theme-color" content="#0a0f1a">' +
    '<meta name="mobile-web-app-capable" content="yes">' +
    '<meta name="apple-mobile-web-app-capable" content="yes">' +
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">' +
    '<link rel="apple-touch-icon" href="icon-192.png">'
  );
  edits.push('head');
}

// 3) body end: service worker registration
if (!html.includes('serviceWorker')) {
  const bodyNeedle = '</body>';
  if (!html.includes(bodyNeedle)) { console.error('postbuild: body needle not found'); process.exit(1); }
  html = html.replace(bodyNeedle,
    '<script>if(\'serviceWorker\' in navigator){addEventListener(\'load\',function(){navigator.serviceWorker.register(\'sw.js\').catch(function(){})})}</script>' +
    '</body>'
  );
  edits.push('sw-register');
}

writeFileSync(htmlPath, html);
console.log('postbuild OK [' + edits.join(',') + '] dist files: ' + FILES.join(' '));
