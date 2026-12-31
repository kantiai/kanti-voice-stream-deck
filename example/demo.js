"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { KantiStreamDeckEngine } = require("../com.kantiai.kanti-tts.sdPlugin/bin/plugin");

const engine = new KantiStreamDeckEngine();
const wav = engine.sayWav("Starting stream in five minutes.");
const out = path.join(__dirname, "streamdeck-key.wav");
fs.writeFileSync(out, wav);
console.log(`Wrote ${out} (${wav.length} bytes)`);
