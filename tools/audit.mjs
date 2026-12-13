#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-only */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionRoot = path.join(projectRoot, "extension");
const manifestPath = path.join(extensionRoot, "manifest.json");
const failures = [];

function fail(message) {
  failures.push(message);
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(fullPath) : [fullPath];
  });
}

if (!fs.existsSync(manifestPath)) {
  fail("extension/manifest.json is missing");
} else {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (_error) {
    fail("manifest.json is not valid JSON");
  }

  if (manifest) {
    const expectedPermissions = ["activeTab", "scripting"];
    if (JSON.stringify(manifest.permissions) !== JSON.stringify(expectedPermissions)) {
      fail(`permissions must be exactly: ${expectedPermissions.join(", ")}`);
    }
    if (manifest.host_permissions || manifest.optional_host_permissions || manifest.optional_permissions) {
      fail("broad or optional host/feature permissions are not allowed in this build");
    }
    const requiredData = manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required;
    if (JSON.stringify(requiredData) !== JSON.stringify(["none"])) {
      fail('gecko.data_collection_permissions.required must be ["none"]');
    }
    const csp = manifest.content_security_policy?.extension_pages || "";
    if (!csp.includes("connect-src 'none'")) {
      fail("extension page CSP must include connect-src 'none'");
    }
    const resources = manifest.web_accessible_resources || [];
    const exposed = resources.flatMap((entry) => entry.resources || []);
    if (JSON.stringify(exposed) !== JSON.stringify(["capture/analyzer-worklet.js"])) {
      fail("only capture/analyzer-worklet.js may be web-accessible");
    }
    const expectedMatches = [
      "https://youtube.com/*",
      "https://www.youtube.com/*",
      "https://music.youtube.com/*",
      "https://m.youtube.com/*"
    ];
    if (JSON.stringify(resources[0]?.matches) !== JSON.stringify(expectedMatches)) {
      fail("the AudioWorklet must be exposed only to the four approved YouTube origins");
    }
  }
}

const files = walk(extensionRoot);
const jsFiles = files.filter((file) => file.endsWith(".js"));
const sourceFiles = files.filter((file) => /\.(js|html|css)$/i.test(file));
const forbiddenPatterns = [
  [/\bfetch\s*\(/, "fetch()"],
  [/\bnew\s+XMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bnew\s+WebSocket\b/, "WebSocket"],
  [/\bnew\s+EventSource\b/, "EventSource"],
  [/\bsendBeacon\s*\(/, "sendBeacon()"],
  [/\bimportScripts\s*\(/, "importScripts()"]
];

for (const file of sourceFiles) {
  const source = fs.readFileSync(file, "utf8");
  const relative = path.relative(projectRoot, file);
  for (const [pattern, label] of forbiddenPatterns) {
    if (pattern.test(source)) fail(`${relative} contains outbound-network API ${label}`);
  }
  if (/<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']https?:\/\//i.test(source)) {
    fail(`${relative} references a remote script, stylesheet, or image`);
  }
}

for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    fail(`${path.relative(projectRoot, file)} failed node --check: ${result.stderr.trim()}`);
  }
}

// Smoke-test the AudioWorklet with a local mock host: it must emit PCM windows
// to its port and write silence to its output so it cannot replay captured audio.
try {
  const workletPath = path.join(extensionRoot, "capture/analyzer-worklet.js");
  const workletSource = fs.readFileSync(workletPath, "utf8");
  const posted = [];
  let ProcessorClass;
  class MockAudioWorkletProcessor {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (message) => posted.push(message),
        close: () => {}
      };
    }
  }
  vm.runInNewContext(workletSource, {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    registerProcessor: (name, processor) => {
      if (name === "1812-audio-tap") ProcessorClass = processor;
    }
  });
  if (!ProcessorClass) throw new Error("AudioWorklet processor was not registered");
  const processor = new ProcessorClass({ processorOptions: { frameSize: 512 } });
  for (let block = 0; block < 4; block += 1) {
    const input = new Float32Array(128).fill(0.25);
    const output = new Float32Array(128).fill(1);
    processor.process([[input]], [[output]]);
    if (output.some((sample) => sample !== 0)) throw new Error("AudioWorklet output was not silent");
  }
  if (posted.length !== 1 || posted[0].type !== "PCM_FRAME" || posted[0].samples.length !== 512) {
    throw new Error("AudioWorklet did not emit one 512-sample PCM window");
  }
  processor.port.onmessage({ data: { type: "STOP" } });
  const output = new Float32Array(128).fill(1);
  const keepAlive = processor.process([[new Float32Array(128)]], [[output]]);
  if (keepAlive !== false) throw new Error("AudioWorklet did not stop cleanly");
} catch (error) {
  fail(`AudioWorklet smoke test failed: ${error.message}`);
}

if (failures.length > 0) {
  console.error("1812 static audit: FAILED");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log("1812 static audit: PASS");
  console.log(`- ${jsFiles.length} JavaScript files passed syntax checks`);
  console.log("- permissions limited to activeTab + scripting");
  console.log("- Firefox data collection declared as none");
  console.log("- extension-page outbound connections blocked by CSP");
  console.log("- no common outbound-network APIs found in extension source");
  console.log("- only the local AudioWorklet is exposed to YouTube origins");
  console.log("- AudioWorklet smoke test passed (PCM frames + silent output + stop)");
}
