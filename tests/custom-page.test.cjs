'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('page script parses and interface module is wired into the manifest page', () => {
  const html = fs.readFileSync(path.join(__dirname,'..','src/config.html'),'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname,'..','plugin.json'),'utf8'));
  const entry = manifest.contributes?.configPage;
  assert.equal(manifest.version, '1.3.2');
  assert.equal(manifest.id, 'lianghuan2191-hub.whale-shadow');
  assert.equal(manifest.publisher, 'lianghuan2191-hub');
  assert.equal(manifest.repository, 'https://github.com/lianghuan2191-hub/aicode-jingying');
  assert.ok(fs.existsSync(path.join(__dirname,'..','src/icons/icon.png')));
  assert.match(html, /icons\/icon\.png/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
  assert.equal(pkg.version, '1.3.2');
  const poll = JSON.parse(fs.readFileSync(path.join(__dirname,'..','schemas/poll.input.json'),'utf8'));
  assert.ok(poll.properties.platform.enum.includes('doubao'));
  assert.ok(poll.properties.platform.enum.includes('wanx'));
  assert.match(poll.properties.taskId.pattern, /\./);
  assert.ok(entry);
  assert.match(html, /assets\/services\.js/);
  assert.match(html, /assets\/workspace\.js/);
  assert.match(html, /id="projectSelect"/);
  for (const asset of ['platforms.js','video.js','workspace.js','services.js','tasks.js','studio.js']) {
    const code = fs.readFileSync(path.join(__dirname,'..','src/assets',asset),'utf8');
    assert.doesNotThrow(()=>new vm.Script(code,{filename:asset}));
  }
});
