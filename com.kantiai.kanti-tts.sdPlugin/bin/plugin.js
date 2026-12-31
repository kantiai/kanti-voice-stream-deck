"use strict";
/**
 * Elgato Stream Deck SDK v2 Node.js plugin for Kanti Tiny.
 * Synthesizes configured key phrases offline in WebAssembly and plays audio on keyDown.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SAMPLE_RATE = 24000;
const DEFAULT_SEED = 0x5EED1234;
const FIRST_PHRASE = "Be right back in five minutes."; // Also in ui/speak-phrase.html.

class KantiEmptyTextError extends Error {
  constructor(msg = "Text to speak must not be empty.") {
    super(msg);
    this.name = "KantiEmptyTextError";
  }
}

function encodeWav(pcm) {
  const dataBytes = pcm.length * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm.length; i++) buf.writeInt16LE(pcm[i], 44 + i * 2);
  return buf;
}

class KantiStreamDeckEngine {
  constructor(wasmPath) {
    this.sampleRate = SAMPLE_RATE;
    this.defaultSeed = DEFAULT_SEED;
    const resolved = wasmPath || path.join(__dirname, "..", "wasm", "kanti.wasm");
    const mod = new WebAssembly.Module(fs.readFileSync(resolved));
    this._chunks = null;
    this._mem = null;
    const self = this;
    const inst = new WebAssembly.Instance(mod, {
      env: {
        on_pcm(ptr, n) {
          if (!self._chunks) return 0;
          const copy = new Int16Array(n);
          copy.set(new Int16Array(self._mem.buffer, ptr, n));
          self._chunks.push(copy);
          return 0;
        },
      },
    });
    this._exp = inst.exports;
    this._mem = this._exp.memory;
    this._textPtr = this._exp.kanti_text_buf();
    this._textCap = this._exp.kanti_text_cap();
    this._exp.kanti_init();
    this._proc = null;
    this._kept = new Map();
  }

  say(text, seed = DEFAULT_SEED) {
    if (typeof text !== "string" || !text.trim()) throw new KantiEmptyTextError();
    const enc = new TextEncoder();
    const full = enc.encode(text);
    const parts = [];
    if (full.length <= this._textCap) {
      parts.push(full);
    } else {
      let start = 0;
      while (start < text.length) {
        let end = Math.min(text.length, start + Math.floor(this._textCap / 2));
        while (end < text.length && enc.encode(text.slice(start, end)).length < this._textCap - 4096) {
          end = Math.min(text.length, end + 1024);
        }
        if (end < text.length) {
          const sp = text.lastIndexOf(" ", end);
          if (sp > start) end = sp + 1;
        }
        const b = enc.encode(text.slice(start, end));
        if (b.length) parts.push(b);
        start = end;
      }
    }
    this._chunks = [];
    try {
      for (const bytes of parts) {
        new Uint8Array(this._mem.buffer, this._textPtr, bytes.length).set(bytes);
        const rc = this._exp.kanti_say(bytes.length, seed >>> 0);
        if (rc === -2) throw new KantiEmptyTextError();
        if (rc < 0) throw new Error(`Synthesis failed (${rc})`);
      }
      let total = 0;
      for (const c of this._chunks) total += c.length;
      const out = new Int16Array(total);
      let off = 0;
      for (const c of this._chunks) { out.set(c, off); off += c.length; }
      return out;
    } finally {
      this._chunks = null;
    }
  }

  /** Keeps the last sentences, so that a key that is pressed often answers at once. */
  sayWav(text, seed = DEFAULT_SEED) {
    const key = seed + " " + text;
    const wav = this._kept.get(key) || encodeWav(this.say(text, seed));
    this._kept.delete(key);
    this._kept.set(key, wav);
    if (this._kept.size > 64) this._kept.delete(this._kept.keys().next().value);
    return wav;
  }

  /** Ends the sentence that is playing. */
  stop() {
    this._turn = (this._turn || 0) + 1;
    if (this._windows) this._windows.stdin.write("\n");
    else if (this._proc) this._proc.kill();
    this._proc = null;
  }

  /** Plays the text. A new text ends the one before. */
  speak(text, failed = () => {}) {
    this.stop();
    const turn = this._turn;
    const file = path.join(os.tmpdir(), `kanti-sd-${process.pid}-${turn % 4}.wav`);
    fs.writeFileSync(file, this.sayWav(text));
    if (process.platform === "win32" && !process.env.KANTI_AUDIO_PLAYER) {
      // One player for all sentences: starting PowerShell for each would add a second before the first word.
      this._player(failed).stdin.write(file + "\n");
      return;
    }
    const proc = spawn(process.env.KANTI_AUDIO_PLAYER || "/usr/bin/afplay", [file], { stdio: "ignore" });
    this._proc = proc;
    proc.on("error", failed);
    proc.on("exit", () => { if (this._proc === proc) this._proc = null; });
  }

  _player(failed = () => {}) {
    if (!this._windows) {
      const loop = "[Console]::InputEncoding=[Text.Encoding]::UTF8; $p=New-Object Media.SoundPlayer; while($null -ne ($f=[Console]::In.ReadLine())){ $p.Stop(); if($f){ $p.SoundLocation=$f; $p.Load(); $p.Play() } }";
      this._windows = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", loop], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      this._windows.on("error", failed);
      this._windows.on("exit", () => { this._windows = null; });
      this._windows.stdin.on("error", () => {});
    }
    return this._windows;
  }

  close() {
    this.stop();
    if (this._windows) this._windows.stdin.end();
    for (let i = 0; i < 4; i++) fs.rmSync(path.join(os.tmpdir(), `kanti-sd-${process.pid}-${i}.wav`), { force: true });
  }
}

/** Minimal zero-dependency RFC 6455 loopback client so Node 20 (Stream Deck 6.5+) works without global WebSocket. */
function connectWsLoopback(port, onOpen, onMessage, onEnd) {
  if (typeof WebSocket !== "undefined") {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.addEventListener("open", () => onOpen((txt) => ws.send(txt)));
    ws.addEventListener("message", (ev) => onMessage(String(ev.data)));
    ws.addEventListener("close", onEnd);
    return;
  }
  const key = crypto.randomBytes(16).toString("base64");
  const sock = net.createConnection({ host: "127.0.0.1", port: Number(port) });
  sock.on("close", onEnd);
  sock.on("error", () => {});
  let upgraded = false;
  let buf = Buffer.alloc(0);
  let parts = [];

  function sendFrame(opcode, payload) {
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | payload.length;
      mask.copy(header, 2);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.allocUnsafe(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    sock.write(Buffer.concat([header, masked]));
  }

  sock.on("connect", () => {
    sock.write(
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
    );
  });

  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf("\r\n\r\n");
      if (idx < 0) return;
      upgraded = true;
      buf = buf.subarray(idx + 4);
      onOpen((str) => sendFrame(0x1, Buffer.from(str, "utf8")));
    }
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const last = (buf[0] & 0x80) !== 0;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (masked) off += 4;
      if (buf.length < off + len) return;
      let payload = buf.subarray(off, off + len);
      if (masked) {
        const m = buf.subarray(off - 4, off);
        const unmasked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ m[i & 3];
        payload = unmasked;
      }
      buf = buf.subarray(off + len);
      if (opcode <= 0x1) {
        parts.push(payload);
        if (last) { const whole = Buffer.concat(parts); parts = []; onMessage(whole.toString("utf8")); }
      } else if (opcode === 0x9) sendFrame(0xa, payload); // The app restarts a plugin that does not answer its pings.
      else if (opcode === 0x8) sock.end();
    }
  });
}

function connectStreamDeck() {
  const args = process.argv.slice(2);
  let port = null, uuid = null, registerEvent = null;
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === "-port") port = args[i + 1];
    if (args[i] === "-pluginUUID") uuid = args[i + 1];
    if (args[i] === "-registerEvent") registerEvent = args[i + 1];
  }
  if (!port || !uuid || !registerEvent) return;
  const engine = new KantiStreamDeckEngine();
  if (process.platform === "win32") engine._player();
  let send = () => {};
  const soon = {};
  connectWsLoopback(
    port,
    (s) => {
      send = (m) => s(JSON.stringify(m));
      send({ event: registerEvent, uuid });
    },
    (data) => {
      const msg = JSON.parse(data);
      if (msg.action === "com.kantiai.kanti-tts.speak-phrase" && (msg.event === "willAppear" || msg.event === "didReceiveSettings")) {
        // Make the sound before the key is pressed. Wait for the end of the typing.
        clearTimeout(soon[msg.context]);
        soon[msg.context] = setTimeout(() => {
          const { phrase = FIRST_PHRASE } = (msg.payload && msg.payload.settings) || {};
          if (phrase.trim()) engine.sayWav(phrase);
        }, 400);
      }
      if (msg.event !== "keyDown") return;
      if (msg.action === "com.kantiai.kanti-tts.stop") engine.stop();
      if (msg.action !== "com.kantiai.kanti-tts.speak-phrase") return;
      const { phrase = FIRST_PHRASE } = (msg.payload && msg.payload.settings) || {};
      const alert = () => send({ event: "showAlert", context: msg.context }); // The yellow triangle on the key.
      try { engine.speak(phrase, alert); } catch (_) { alert(); }
    },
    () => { engine.close(); }
  );
}

if (require.main === module) {
  connectStreamDeck();
}

module.exports = { KantiStreamDeckEngine, KantiEmptyTextError, SAMPLE_RATE, DEFAULT_SEED };
