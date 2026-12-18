import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const dist = path.join(root, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await cp(path.join(root, 'css'), path.join(dist, 'css'), { recursive: true });
await cp(path.join(root, 'js'), path.join(dist, 'js'), { recursive: true });
await rm(path.join(dist, 'js', 'pwa.js'), { force: true });
await mkdir(path.join(dist, 'assets'), { recursive: true });
await cp(path.join(root, 'assets', 'og-image.png'), path.join(dist, 'assets', 'og-image.png'));
await cp(path.join(root, 'assets', 'icons'), path.join(dist, 'assets', 'icons'), { recursive: true });

const rawHtml = await readFile(path.join(root, 'index.html'), 'utf8');
const cspMetaPattern = /\s*<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i;
if (!cspMetaPattern.test(rawHtml)) {
  throw new Error('Expected <meta http-equiv="Content-Security-Policy"> in index.html for desktop build stripping.');
}
let html = rawHtml.replace(cspMetaPattern, '\n');
if (html === rawHtml || cspMetaPattern.test(html)) {
  throw new Error('Failed to remove web <meta http-equiv="Content-Security-Policy"> from dist/index.html.');
}

const manifestLinkPattern = /\s*<link\b(?=[^>]*\brel=(?:"manifest"|'manifest'))[^>]*>\s*/i;
if (!manifestLinkPattern.test(html)) {
  throw new Error('Expected <link rel="manifest"> in index.html for desktop build stripping.');
}
const beforeManifest = html;
html = html.replace(manifestLinkPattern, '\n');
if (html === beforeManifest || manifestLinkPattern.test(html)) {
  throw new Error('Failed to remove web <link rel="manifest"> from dist/index.html.');
}

const pwaScriptPattern = /\s*<script\b(?=[^>]*\bsrc=(?:"js\/pwa\.js"|'js\/pwa\.js'))[^>]*>\s*<\/script>\s*/i;
if (!pwaScriptPattern.test(html)) {
  throw new Error('Expected <script src="js/pwa.js"></script> in index.html for desktop build stripping.');
}
const beforePwa = html;
html = html.replace(pwaScriptPattern, '\n');
if (html === beforePwa || pwaScriptPattern.test(html)) {
  throw new Error('Failed to remove web <script src="js/pwa.js"></script> from dist/index.html.');
}

await writeFile(path.join(dist, 'index.html'), html, 'utf8');

console.log('TradeJournal web assets copied to dist/');
