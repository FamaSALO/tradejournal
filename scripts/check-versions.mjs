import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const problems = [];
let expected = null;

function fail(message) {
  problems.push(message);
}

async function text(file) {
  return readFile(path.join(root, file), 'utf8');
}

function capture(file, source, regex, label) {
  const match = source.match(regex);
  if (!match) {
    fail(file + ': не найдено значение ' + label + '.');
    return null;
  }
  return match[1].trim();
}

function compare(file, label, value) {
  if (value === null) return;
  if (!expected) {
    expected = value;
    return;
  }
  if (value !== expected) {
    fail(file + ': ' + label + ' = ' + value + ', ожидается ' + expected + '.');
  }
}

const pkg = JSON.parse(await text('package.json'));
compare('package.json', 'version', String(pkg.version || ''));

const lock = JSON.parse(await text('package-lock.json'));
compare('package-lock.json', 'version', String(lock.version || ''));
compare('package-lock.json', 'packages[""].version', String(lock.packages && lock.packages[''] ? lock.packages[''].version : ''));

const tauri = JSON.parse(await text('src-tauri/tauri.conf.json'));
compare('src-tauri/tauri.conf.json', 'version', String(tauri.version || ''));

const cargo = await text('src-tauri/Cargo.toml');
const cargoPackage = capture('src-tauri/Cargo.toml', cargo, /(?:^|\r?\n)\[package\]\r?\n([\s\S]*?)(?=\r?\n\[[^\]]+\]|$)/, '[package] section');
compare('src-tauri/Cargo.toml', 'package version',
  cargoPackage === null
    ? null
    : capture('src-tauri/Cargo.toml', cargoPackage, /^version\s*=\s*"([^"]+)"/m, 'version'));

const cargoLock = await text('src-tauri/Cargo.lock');
const cargoLockMatch = cargoLock.match(/\[\[package\]\]\r?\nname = "tradejournal"\r?\nversion = "([^"]+)"/);
compare('src-tauri/Cargo.lock', 'tradejournal version', cargoLockMatch ? cargoLockMatch[1] : null);
if (!cargoLockMatch) fail('src-tauri/Cargo.lock: не найден пакет tradejournal.');

const appJs = await text('js/app.js');
compare('js/app.js', 'APP_VERSION',
  capture('js/app.js', appJs, /const APP_VERSION = '([^']+)'/, 'APP_VERSION'));

const html = await text('index.html');
compare('index.html', 'appVersion',
  capture('index.html', html, /id="appVersion">v([^<]+)</, 'appVersion'));

const sw = await text('sw.js');
compare('sw.js', 'CACHE_NAME',
  capture('sw.js', sw, /const CACHE_NAME = 'tradejournal-v([^']+)'/, 'CACHE_NAME'));

const readme = await text('README.md');
const readmeChangelog = capture('README.md', readme, /\*\*What's new in v([0-9]+\.[0-9]+\.[0-9]+)\*\*/, 'changelog heading');
compare('README.md', 'заголовок списка изменений', readmeChangelog);
const setupNames = Array.from(readme.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_x64-setup\.exe/g));
const portableNames = Array.from(readme.matchAll(/TradeJournal-portable-([0-9]+\.[0-9]+\.[0-9]+)-x64\.zip/g));
const dmgNames = Array.from(readme.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_universal\.dmg/g));
if (!setupNames.length) fail('README.md: не найдено имя установщика TradeJournal_<версия>_x64-setup.exe.');
if (!portableNames.length) fail('README.md: не найдено имя портативной сборки TradeJournal-portable-<версия>-x64.zip.');
if (!dmgNames.length) fail('README.md: не найдено имя образа macOS TradeJournal_<версия>_universal.dmg.');
setupNames.forEach(function (match) { compare('README.md', 'имя установщика', match[1]); });
portableNames.forEach(function (match) { compare('README.md', 'имя портативной сборки', match[1]); });
dmgNames.forEach(function (match) { compare('README.md', 'имя macOS DMG', match[1]); });

const readmeRu = await text('README.ru.md');
const readmeRuChangelog = capture('README.ru.md', readmeRu, /\*\*Что нового в v([0-9]+\.[0-9]+\.[0-9]+)\*\*/, 'changelog heading');
compare('README.ru.md', 'заголовок списка изменений', readmeRuChangelog);
const setupNamesRu = Array.from(readmeRu.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_x64-setup\.exe/g));
const portableNamesRu = Array.from(readmeRu.matchAll(/TradeJournal-portable-([0-9]+\.[0-9]+\.[0-9]+)-x64\.zip/g));
const dmgNamesRu = Array.from(readmeRu.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_universal\.dmg/g));
if (!setupNamesRu.length) fail('README.ru.md: не найдено имя установщика TradeJournal_<версия>_x64-setup.exe.');
if (!portableNamesRu.length) fail('README.ru.md: не найдено имя портативной сборки TradeJournal-portable-<версия>-x64.zip.');
if (!dmgNamesRu.length) fail('README.ru.md: не найдено имя образа macOS TradeJournal_<версия>_universal.dmg.');
setupNamesRu.forEach(function (match) { compare('README.ru.md', 'имя установщика', match[1]); });
portableNamesRu.forEach(function (match) { compare('README.ru.md', 'имя портативной сборки', match[1]); });
dmgNamesRu.forEach(function (match) { compare('README.ru.md', 'имя macOS DMG', match[1]); });

const checklist = await text('docs/RELEASE-CHECKLIST.md');
const checklistTitle = capture('docs/RELEASE-CHECKLIST.md', checklist, /^#\s+Чек-лист ручной проверки релиза\s+([0-9]+\.[0-9]+\.[0-9]+)/m, 'title version');
compare('docs/RELEASE-CHECKLIST.md', 'заголовок чек-листа', checklistTitle);
const checklistSetup = Array.from(checklist.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_x64-setup\.exe/g));
const checklistDmg = Array.from(checklist.matchAll(/TradeJournal_([0-9]+\.[0-9]+\.[0-9]+)_universal\.dmg/g));
if (!checklistSetup.length) fail('docs/RELEASE-CHECKLIST.md: не найдено имя установщика TradeJournal_<версия>_x64-setup.exe.');
if (!checklistDmg.length) fail('docs/RELEASE-CHECKLIST.md: не найдено имя образа macOS TradeJournal_<версия>_universal.dmg.');
checklistSetup.forEach(function (match) { compare('docs/RELEASE-CHECKLIST.md', 'имя установщика', match[1]); });
checklistDmg.forEach(function (match) { compare('docs/RELEASE-CHECKLIST.md', 'имя macOS DMG', match[1]); });

if (problems.length) {
  console.error('Проверка версий не пройдена:');
  problems.forEach(function (problem) { console.error(' - ' + problem); });
  process.exit(1);
}

console.log('Версии согласованы: ' + expected);
