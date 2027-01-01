// ==UserScript==
// @name         Web Game USB VR
// @namespace    https://ahnaf-nub.github.io/geofs-VR/
// @version      3.2.1
// @match        *://*/*
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// ==/UserScript==
// Alt+V start/stop, Alt+R recenter, Alt+P prediction, Alt+M head-as-mouse.
(() => {
'use strict';
let on = false, video, source, sbs, ctx, encoder, scene, saved, head, zero, last;
let pending = [], busy = false, count = 0, taps = 0, mouse = false, lead = 50, lastTime = 0, speed = [0, 0, 0];
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const toast = text => {
  const d = document.createElement('div');
  d.textContent = 'VR: ' + text;
  d.style.cssText = 'position:fixed;top:10px;left:10px;z-index:2147483647;background:#000;color:#fff;padding:8px 12px;font:14px sans-serif';
  (document.fullscreenElement || document.documentElement).append(d);
  setTimeout(() => d.remove(), 4000);
};

// GeoFS: turn the real 3D camera.
function preRender() {
  if (!on || !head) return;
  const c = scene.camera;
  zero ??= head;
  saved = [c.direction.clone(), c.up.clone(), c.right.clone()];
  c.lookRight(wrap(head[0] - zero[0]));
  c.lookUp(head[1] - zero[1]);
  c.twistRight(head[2]);
}
function postRender() {
  // GeoFS: encode straight after rendering, without the slower video capture step.
  if (on) encodeFrame(scene.canvas, scene.canvas.width, scene.canvas.height);
  if (!saved) return;
  const c = scene.camera;
  saved[0].clone(c.direction); saved[1].clone(c.up); saved[2].clone(c.right);
  saved = null;
}

// Other games: optionally turn head movement into mouse movement. Some games ignore this.
function moveMouse(o, before) {
  const init = { bubbles: true, movementX: Math.round(wrap(o[0] - before[0]) * 700), movementY: Math.round((before[1] - o[1]) * 700),
    clientX: innerWidth / 2, clientY: innerHeight / 2 };
  if (!init.movementX && !init.movementY) return;
  const target = document.pointerLockElement || source;
  target.dispatchEvent(new PointerEvent('pointermove', init));
  target.dispatchEvent(new MouseEvent('mousemove', init));
}
function onHead(o, c) {
  const now = performance.now(), dt = Math.max(now - lastTime, 8);
  speed = speed.map((v, i) => last && dt < 200 ? 0.7 * v + 0.3 * wrap(o[i] - last[i]) / dt : 0);
  if (mouse && !scene && last) moveMouse(o, last);
  last = o; lastTime = now;
  head = o.map((v, i) => v + speed[i] * lead);
  if (c !== taps) { taps = c; zero = head; }
}

// One open connection is fastest. If the page blocks it, fall back to single requests.
let ws;
function connect() {
  try {
    ws = new WebSocket('ws://127.0.0.1:8080/in');
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.o) onHead(m.o, m.c); };
  } catch { ws = undefined; }
}
function flush() {
  if (busy || !pending.length) return;
  if (ws?.readyState === 1) {
    if (ws.bufferedAmount > 150000) return;
    ws.send(new Blob(pending.splice(0)));
    return;
  }
  busy = true;
  const done = () => { busy = false; };
  GM_xmlhttpRequest({
    method: 'POST', url: 'http://127.0.0.1:8080/frame', data: new Blob(pending.splice(0)), responseType: 'text', timeout: 2000,
    onerror: done, ontimeout: done, onabort: done,
    onload: res => {
      done();
      try { const m = JSON.parse(res.responseText || res.response); if (m.o) onHead(m.o, m.c); } catch {}
      flush();
    }
  });
}
function packet(chunk) {
  const out = new Uint8Array(5 + chunk.byteLength);
  new DataView(out.buffer).setUint32(0, chunk.byteLength);
  out[4] = chunk.type === 'key' ? 1 : 0;
  chunk.copyTo(out.subarray(5));
  pending.push(out);
  flush();
}
function draw() {
  if (!on) return;
  requestAnimationFrame(draw);
  flush();
  if (!scene) encodeFrame(video, video.videoWidth, video.videoHeight);
}
function encodeFrame(input, vw, vh) {
  if (!vw || encoder.state !== 'configured' || encoder.encodeQueueSize > 2 || pending.length > 3) return;
  const half = sbs.width / 2, aspect = half / sbs.height;
  const w = Math.min(vw, vh * aspect), h = w / aspect;
  for (const x of [0, half]) ctx.drawImage(input, (vw - w) / 2, (vh - h) / 2, w, h, x, 0, half, sbs.height);
  const frame = new VideoFrame(sbs, { timestamp: Math.round(performance.now() * 1000) });
  encoder.encode(frame, { keyFrame: count++ % 60 === 0 });
  frame.close();
}

function stop() {
  on = false;
  video?.srcObject.getTracks().forEach(t => t.stop());
  if (encoder && encoder.state !== 'closed') encoder.close();
  pending = [];
  ws?.close();
}
function start() {
  source = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!source) return toast('No game canvas found here. Click inside the game first.');
  video = document.createElement('video');
  video.muted = true;
  video.srcObject = source.captureStream(60);
  video.play();
  sbs = document.createElement('canvas');
  sbs.width = 1280; sbs.height = 576;
  ctx = sbs.getContext('2d', { alpha: false });
  encoder = new VideoEncoder({ output: packet, error: e => { stop(); toast(e.message); } });
  encoder.configure({ codec: 'avc1.42E028', width: 1280, height: 576, bitrate: 10e6, framerate: 60,
    latencyMode: 'realtime', avc: { format: 'annexb' } });
  const found = unsafeWindow.geofs?.api?.viewer?.scene;
  if (found && found !== scene) {
    scene = found;
    scene.preRender.addEventListener(preRender);
    scene.postRender.addEventListener(postRender);
  }
  on = true; count = 0; head = zero = last = undefined;
  connect();
  draw();
  toast('streaming. Alt+V to stop.');
}
addEventListener('keydown', e => {
  if (!e.altKey) return;
  if (e.code === 'KeyV') {
    e.preventDefault();
    try { on ? (stop(), toast('stopped')) : start(); } catch (err) { stop(); toast(err.message); }
  }
  if (!on) return;
  if (e.code === 'KeyR') zero = head;
  if (e.code === 'KeyP') { lead = lead ? 0 : 50; toast('prediction ' + (lead ? 'on' : 'off')); }
  if (e.code === 'KeyM') { mouse = !mouse; toast('head as mouse ' + (mouse ? 'on' : 'off')); }
}, true);
})();
