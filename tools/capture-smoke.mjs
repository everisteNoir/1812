#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-only */
/* Run capture and visualizer regression modules in one process to avoid nested Node spawn deadlocks. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [
  'tests/background-routing.test.mjs',
  'tests/local-page-webrtc-receiver.test.mjs',
  'tests/youtube-remote-bridge.test.mjs',
  'tests/youtube-source-capture.test.mjs',
  'tests/youtube-source-stop-pending.test.mjs',
  'tests/youtube-audio-playout-safety.test.mjs',
  'tests/youtube-localhost-e2e.test.mjs',
  'tests/visualizer.test.mjs'
];

for (const relative of checks) {
  console.log(`\n> ${relative}`);
  await import(pathToFileURL(path.join(root, relative)).href);
}

console.log('\n1812 capture and visualizer regression suite: PASS');
console.log('Capture tests use mocked browser/media APIs. A real Firefox playback test is still required for final acceptance.');
