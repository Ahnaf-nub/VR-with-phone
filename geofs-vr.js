// ==UserScript==
// @name         GeoFS USB VR
// @namespace    https://ahnaf-nub.github.io/geofs-VR/
// @version      2.2.0
// @match        https://geo-fs.com/*
// @match        https://www.geo-fs.com/*
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @noframes
// ==/UserScript==
(() => {
'use strict';
const sbs = document.createElement('canvas');
sbs.width = 1280; sbs.height = 576;
const ctx = sbs.getContext('2d', { alpha: false });
let scene, saved, head, zero, taps = 0, busy = false;
const recenter = () => { zero = head; };
// Head prediction: aim slightly ahead to hide some of the delay. Alt+P toggles it.
let lead = 50, last, lastTime = 0, speed = [0, 0, 0];
function predict(o) {
  const now = performance.now(), dt = Math.max(now - lastTime, 8);
  const diff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  speed = speed.map((v, i) => last && dt < 200 ? 0.7 * v + 0.3 * diff(o[i], last[i]) / dt : 0);
  last = o; lastTime = now;
  return o.map((v, i) => v + speed[i] * lead);
}

function preRender() {
  if (!head) return;
  const c = scene.camera;
  zero ??= head;
  saved = [c.direction.clone(), c.up.clone(), c.right.clone()];
  const yaw = head[0] - zero[0];
  c.lookRight(Math.atan2(Math.sin(yaw), Math.cos(yaw)));
  c.lookUp(head[1] - zero[1]);
  c.twistRight(head[2]);
}
function postRender() {
  const src = scene.canvas, half = sbs.width / 2, aspect = half / sbs.height;
  const w = Math.min(src.width, src.height * aspect), h = w / aspect;
  for (const x of [0, half]) ctx.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, x, 0, half, sbs.height);
  if (saved) {
    const c = scene.camera;
    saved[0].clone(c.direction); saved[1].clone(c.up); saved[2].clone(c.right);
    saved = null;
  }
  send();
}
let encoder, pending = [], count = 0;
// Record: 4-byte length, 1-byte keyframe flag, H.264 data.
function packet(chunk) {
  const out = new Uint8Array(5 + chunk.byteLength);
  new DataView(out.buffer).setUint32(0, chunk.byteLength);
  out[4] = chunk.type === 'key' ? 1 : 0;
  chunk.copyTo(out.subarray(5));
  pending.push(out);
  flush();
}
function send() {
  if (!encoder || encoder.state === 'closed') {
    encoder = new VideoEncoder({ output: packet, error: e => console.error('VR encoder', e) });
    encoder.configure({ codec: 'avc1.42E028', width: sbs.width, height: sbs.height, bitrate: 10e6,
      framerate: 60, latencyMode: 'realtime', avc: { format: 'annexb' } });
    count = 0;
  }
  flush();
  // Skip a picture before encoding it if the link is behind.
  if (encoder.encodeQueueSize > 2 || pending.length > 3) return;
  const frame = new VideoFrame(sbs, { timestamp: Math.round(performance.now() * 1000) });
  encoder.encode(frame, { keyFrame: count++ % 60 === 0 });
  frame.close();
}
// One request at a time keeps the video in order.
function flush() {
  if (busy || !pending.length) return;
  busy = true;
  const data = new Blob(pending.splice(0));
  const done = () => { busy = false; };
  GM_xmlhttpRequest({
    method: 'POST', url: 'http://127.0.0.1:8080/frame', data, responseType: 'text', timeout: 2000,
    onerror: done, ontimeout: done, onabort: done,
    onload: res => {
      done();
      try {
        const m = JSON.parse(res.responseText || res.response);
        if (m.o) {
          head = predict(m.o);
          if (m.c !== taps) { taps = m.c; recenter(); }
        }
      } catch {}
      flush();
    }
  });
}
const timer = setInterval(() => {
  scene = unsafeWindow.geofs?.api?.viewer?.scene;
  if (!scene) return;
  clearInterval(timer);
  scene.preRender.addEventListener(preRender);
  scene.postRender.addEventListener(postRender);
}, 1000);
addEventListener('keydown', e => { if (e.altKey && e.code === 'KeyR') recenter(); if (e.altKey && e.code === 'KeyP') lead = lead ? 0 : 50; });
})();
