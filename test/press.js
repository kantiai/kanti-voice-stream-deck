"use strict";
// Plays the Stream Deck app: starts the plugin with its arguments, waits for it to register, and presses keys. The workflow records the sound card.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const plugin = path.join(__dirname, "../com.kantiai.kanti-tts.sdPlugin/bin/plugin.js");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer();
server.on("upgrade", async (req, sock) => {
  const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const got = [], pongs = [];
  sock.on("data", (d) => { // Short frames from the plugin are masked.
    for (let at = 0; at < d.length;) {
      let n = d[at + 1] & 127, head = 2;
      if (n === 126) { n = d.readUInt16BE(at + 2); head = 4; }
      const mask = d.subarray(at + head, at + head + 4), body = Buffer.from(d.subarray(at + head + 4, at + head + 4 + n)).map((b, i) => b ^ mask[i & 3]);
      if (d[at] === 0x8a) pongs.push(body.toString());
      if ((d[at] & 15) === 1) got.push(JSON.parse(body.toString()));
      at += head + 4 + n;
    }
  });
  const send = (m) => { const b = Buffer.from(JSON.stringify(m)); const h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); sock.write(Buffer.concat([h, b])); };
  const press = (action, settings) => send({ event: "keyDown", action: "com.kantiai.kanti-tts." + action, context: "key1", device: "d", payload: { settings, coordinates: { column: 0, row: 0 }, isInMultiAction: false } });
  await wait(4000);
  sock.write(Buffer.concat([Buffer.from([0x89, 5]), Buffer.from("alive")])); await wait(300);
  assert.deepEqual(pongs, ["alive"]);
  assert.deepEqual(got.shift(), { event: "registerPlugin", uuid: "ABC" });
  const long = "This is a long sentence that nobody will hear to its end, because the stop key is pressed very soon after it begins.";
  for (const [context, settings] of [["key1", {}], ["key2", { phrase: long }]]) send({ event: "willAppear", action: "com.kantiai.kanti-tts.speak-phrase", context, payload: { settings } });
  await wait(4000);
  press("speak-phrase", {}); await wait(4000);
  press("speak-phrase", { phrase: 'The caf\u00e9 says "hello", it\u2019s open.' }); await wait(4500);
  press("speak-phrase", { phrase: long }); await wait(1500);
  press("stop", {}); await wait(3000);
  assert.deepEqual(got, []);
  press("speak-phrase", { phrase: "  " }); await wait(500);
  assert.deepEqual(got, [{ event: "showAlert", context: "key1" }]);
  sock.end();
  const code = await Promise.race([new Promise((r) => child.on("exit", r)), wait(5000).then(() => "still running")]);
  assert.equal(code, 0);
  console.log("keys: PASS");
  process.exit(0);
});
let child;
server.listen(0, "127.0.0.1", () => {
  child = spawn(process.execPath, [plugin, "-port", String(server.address().port), "-pluginUUID", "ABC", "-registerEvent", "registerPlugin", "-info", "{}"], { stdio: "inherit" });
});
process.on("unhandledRejection", (e) => { console.error(e); child.kill(); process.exit(1); });
