'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {promisify} = require('node:util');
const {execFile} = require('node:child_process');
const crypto = require('node:crypto');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const limits = {archive: 64 * 1024 * 1024, files: 2000, file: 32 * 1024 * 1024, total: 128 * 1024 * 1024};

function ensureFile(relative, files) {
  if (!relative || !fs.statSync(path.join(root, relative), {throwIfNoEntry: false})?.isFile()) throw new Error('清单引用文件不存在：' + relative);
  files.add(relative);
}

function walk(relative, files) {
  const absolute = path.join(root, relative);
  for (const entry of fs.readdirSync(absolute, {withFileTypes: true})) {
    const child = relative + '/' + entry.name;
    if (entry.isDirectory()) walk(child, files);
    else if (entry.isFile()) files.add(child);
    else throw new Error('不支持的打包文件类型：' + child);
  }
}

function releaseOutput(manifest) {
  const output = path.resolve(process.argv[2] || path.join(root, 'artifacts', `${manifest.id}_${manifest.version}.zip`));
  const relative = path.relative(root, output);
  const insideProject = relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  const sourceDirectories = ['src', 'dist', 'schemas', 'skills', 'tests', 'scripts'];
  if (output === root || sourceDirectories.some(name => output === path.join(root, name) || output.startsWith(path.join(root, name) + path.sep))) {
    throw new Error('输出路径不能指向插件源码或构建输入目录：' + output);
  }
  if (insideProject && path.extname(output).toLowerCase() !== '.zip') throw new Error('项目目录内的发布产物必须使用 .zip 扩展名');
  return output;
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  const output = releaseOutput(manifest);
  execFileSync(process.execPath, [path.join(root, 'build.cjs')], {cwd: root, stdio: 'inherit'});
  const files = new Set(['plugin.json']);
  ensureFile(manifest.runtime?.entry, files);
  ensureFile(manifest.contributes?.configPage, files);
  for (const tool of manifest.contributes?.tools || []) ensureFile(tool.inputSchema, files);
  for (const skill of manifest.contributes?.skills || []) ensureFile(skill.file, files);
  for (const entry of manifest.contributes?.uiEntries || []) if (entry.page) ensureFile(entry.page, files);
  for (const directory of ['dist', 'schemas', 'skills']) if (fs.existsSync(path.join(root, directory))) walk(directory, files);

  const names = [...files].sort();
  if (names.length > limits.files) throw new Error(`文件数量超过限制：${names.length} > ${limits.files}`);
  let total = 0;
  for (const name of names) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..') || name.length > 200 || name.split('/').length > 8) throw new Error('不安全的 ZIP 路径：' + name);
    const size = fs.statSync(path.join(root, name)).size;
    if (size > limits.file) throw new Error(`单文件超过限制：${name} (${size} bytes)`);
    total += size;
  }
  if (total > limits.total) throw new Error(`解压后大小超过限制：${total} > ${limits.total}`);

  fs.mkdirSync(path.dirname(output), {recursive: true});
  const temporary = output + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp';
  try {
    await run('zip', ['-q', '-r', temporary, 'plugin.json', 'dist', 'schemas', 'skills'], {cwd: root});
    const archiveSize = fs.statSync(temporary).size;
    if (archiveSize > limits.archive) throw new Error(`压缩包超过限制：${archiveSize} > ${limits.archive}`);
    execFileSync('unzip', ['-tq', temporary], {stdio: 'inherit'});
    const listed = execFileSync('unzip', ['-Z1', temporary], {encoding: 'utf8'}).trim().split('\n').filter(Boolean);
    const normalized = listed.map(name => name.endsWith('/') ? name.slice(0, -1) : name);
    const lowerNames = normalized.map(name => name.toLowerCase());
    if (new Set(lowerNames).size !== lowerNames.length) throw new Error('ZIP 内存在重复路径（含大小写差异）');
    if (!normalized.includes('plugin.json') || normalized.some(name => name.startsWith('/') || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..') || name.length > 200 || name.split('/').length > 8)) throw new Error('ZIP 根目录或路径校验失败');
    const included = new Set(normalized);
    for (const name of names) if (!included.has(name)) throw new Error('ZIP 漏打文件：' + name);
    fs.renameSync(temporary, output);
    console.log(`Release validated: ${output}`);
    console.log(`Files: ${names.length}; uncompressed: ${total} bytes; archive: ${archiveSize} bytes`);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

main().catch(error => {
  console.error('Release failed:', error.message);
  process.exitCode = 1;
});
