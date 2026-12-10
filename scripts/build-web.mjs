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
html = html
  .replace(/\s*<link rel="manifest" href="manifest\.webmanifest">\s*/i, '\n')
  .replace(/\s*<script src="js\/pwa\.js"><\/script>\s*/i, '\n');
await writeFile(path.join(dist, 'index.html'), html, 'utf8');

console.log('TradeJournal web assets copied to dist/');
