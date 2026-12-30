import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('.', import.meta.url).pathname;
const copy = (source, target) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
};

fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
copy(path.join(root, 'src', 'main.cjs'), path.join(root, 'dist', 'main.cjs'));
const pagesRoot = path.join(root, 'src', 'pages');
const distAssets = path.join(root, 'dist', 'pages', 'assets');
const assets = new Map();
for (const file of ['jingying.css', 'studio.css', 'production.js', 'jingying.js']) {
  const source = file === 'production.js' ? path.join(root, 'src', 'production.js') : path.join(pagesRoot, 'assets', file);
  const content = fs.readFileSync(source);
  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 10);
  const ext = path.extname(file);
  const hashed = file.slice(0, -ext.length) + '.' + hash + ext;
  assets.set('assets/' + file, 'assets/' + hashed);
  fs.mkdirSync(distAssets, { recursive: true });
  fs.writeFileSync(path.join(distAssets, hashed), content);
}
let html = fs.readFileSync(path.join(pagesRoot, 'jingying.html'), 'utf8');
for (const [source, target] of assets) html = html.replaceAll(source, target);
fs.mkdirSync(path.join(root, 'dist', 'pages'), { recursive: true });
for (const file of ['workbench.html', 'jingying.html']) fs.writeFileSync(path.join(root, 'dist', 'pages', file), html);
copy(path.join(root, 'icons', 'jingying.png'), path.join(root, 'dist', 'pages', 'assets', 'jingying.png'));
console.log('built dist/');
