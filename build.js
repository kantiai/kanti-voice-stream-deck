#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const dir = __dirname;
const repoRoot = path.resolve(dir, "..");
const pluginDir = path.join(dir, "com.kantiai.kanti-tts.sdPlugin");

fs.mkdirSync(path.join(pluginDir, "wasm"), { recursive: true });
fs.mkdirSync(path.join(pluginDir, "imgs"), { recursive: true });
fs.mkdirSync(path.join(dir, "dist"), { recursive: true });

fs.copyFileSync(require("../core/wasm/find.js"), path.join(pluginDir, "wasm/kanti.wasm"));
fs.copyFileSync(path.join(repoRoot, "assets/icons/icon-256.png"), path.join(pluginDir, "imgs/plugin.png"));
fs.copyFileSync(path.join(repoRoot, "assets/icons/icon-512.png"), path.join(pluginDir, "imgs/plugin@2x.png"));

for (const legal of ["LICENSE", "NOTICE", "CMUDICT-LICENSE"]) {
  fs.copyFileSync(path.join(repoRoot, legal), path.join(pluginDir, legal));
}

const outPkg = path.join(dir, "dist/com.kantiai.kanti-tts.streamDeckPlugin");
fs.rmSync(outPkg, { force: true });
execFileSync("zip", ["-rq", outPkg, "com.kantiai.kanti-tts.sdPlugin"], { cwd: dir, stdio: "inherit" });
console.log(`Built ${path.relative(repoRoot, outPkg)} (${fs.statSync(outPkg).size} bytes)`);
