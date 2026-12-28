'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = __dirname;

function copy(source, destination) {
  fs.mkdirSync(path.dirname(path.join(root, destination)), { recursive: true });
  fs.copyFileSync(path.join(root, source), path.join(root, destination));
}

copy('src/main.js', 'dist/main.js');
copy('src/jingju.cjs', 'dist/jingju.cjs');
if (fs.existsSync(path.join(root, 'src/icons'))) {
  fs.cpSync(path.join(root, 'src/icons'), path.join(root, 'dist/icons'), {recursive: true});
  fs.cpSync(path.join(root, 'src/icons'), path.join(root, 'dist/pages/icons'), {recursive: true});
}
const page = fs.readFileSync(path.join(root, 'src/config.html'), 'utf8');
const pageScripts = [];
for (const [, file] of page.matchAll(/(?:src|href)="(assets\/[\w.-]+)"/g)) {
  if (file.endsWith('.js')) pageScripts.push(fs.readFileSync(path.join(root, 'src', file), 'utf8'));
  copy('src/' + file, 'dist/pages/' + file);
}
new vm.Script(pageScripts.join('\n'), {filename: 'Whale Shadow'});
copy('src/config.html', 'dist/pages/config.html');
const assets = ['references', 'templates', 'workflows'];
for (const name of assets) {
  fs.cpSync(path.join(root, 'src/jingju-assets', name), path.join(root, 'dist/jingju-assets', name), {recursive: true});
}
console.log('Built Whale Shadow runtime, workspace and resources.');
