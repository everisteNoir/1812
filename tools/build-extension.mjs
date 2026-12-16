#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-only */
/* Build the minimal Firefox Share-Tab adapter. The extension has no visualizer UI. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionRoot = path.join(root, 'extension');
const manifestPath = path.join(extensionRoot, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const requiredFiles = [
  'manifest.json',
  'background/background.js',
  'capture/youtube-webrtc-source.js',
  'capture/local-page-webrtc-receiver.js',
  'icons/1812-48.png',
  'icons/1812-96.png'
];
for (const relativePath of requiredFiles) {
  const absolutePath = path.join(extensionRoot, relativePath);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    throw new Error(`Required Firefox extension file is missing: extension/${relativePath}`);
  }
}

if (manifest.manifest_version !== 3 || !manifest.action || manifest.action.default_popup) {
  throw new Error('The Firefox adapter must use a Manifest V3 toolbar action without a popup UI.');
}
if (manifest.version !== '0.1.46') throw new Error(`Unexpected extension version: ${manifest.version}`);
if (!manifest.permissions?.includes('activeTab') || !manifest.permissions?.includes('scripting') || manifest.permissions?.includes('tabs')) {
  throw new Error('The extension must use activeTab and scripting without the broad tabs permission.');
}
const receiver = manifest.content_scripts?.find((entry) => entry.js?.includes('capture/local-page-webrtc-receiver.js'));
if (!receiver || receiver.run_at !== 'document_start') {
  throw new Error('The localhost WebRTC receiver must be a persistent document_start content script.');
}
if (receiver.all_frames === true) throw new Error('The 1812 page receiver must run only in the top frame.');
const loopback = ['http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*'];
if (!loopback.every((pattern) => receiver.matches.includes(pattern))) {
  throw new Error('The localhost receiver must be restricted to loopback origins.');
}

const staging = path.join(root, 'dist', 'firefox-extension');
const outputDir = path.join(root, 'dist');
const outputXpi = path.join(outputDir, `1812-v${manifest.version}-firefox.xpi`);
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });
for (const relativePath of requiredFiles) {
  const destination = path.join(staging, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(extensionRoot, relativePath), destination);
}
fs.rmSync(outputXpi, { force: true });
const zip = spawnSync('zip', ['-X', '-q', '-r', outputXpi, '.'], { cwd: staging, encoding: 'utf8' });
if (zip.error || zip.status !== 0) {
  throw new Error(`Could not package Firefox XPI: ${zip.error?.message || zip.stderr || `zip exited ${zip.status}`}`);
}

const archiveList = spawnSync('unzip', ['-Z1', outputXpi], { encoding: 'utf8' });
if (archiveList.status !== 0) throw new Error('Could not inspect the generated XPI.');
const packagedPaths = archiveList.stdout.trim().split(/\r?\n/);
if (packagedPaths.some((entry) => entry.startsWith('visualizer/'))) {
  throw new Error('The Share-Tab extension must not bundle a second visualizer UI.');
}
console.log(`1812 Firefox Share-Tab adapter v${manifest.version} built successfully.`);
console.log(`XPI: ${path.relative(root, outputXpi)}`);
console.log(`Package contains ${packagedPaths.filter(Boolean).length} runtime files; no extension visualizer tab is included.`);
