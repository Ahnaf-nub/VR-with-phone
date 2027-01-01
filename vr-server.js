// GeoFS USB VR server. Run: node vr-server.js   (no npm packages needed)
const http = require('http');
const viewers = new Set();
const senders = new Set();
function relay(record) {
  const key = record[4] === 1;
  for (const v of viewers) {
    if (v.writableLength > 150000) v.needKey = true; // behind: resume at a keyframe
    else if (key || !v.needKey) { v.needKey = false; v.write(record); }
  }
}
// Short WebSocket text message to the PC.
const say = (socket, text) => socket.write(Buffer.concat([Buffer.from([0x81, Buffer.byteLength(text)]), Buffer.from(text)]));
let head = { o: null, c: 0 };

const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<style>body{margin:0;background:#000;color:#fff;font:14px sans-serif}canvas{position:fixed;width:100%;height:100%;object-fit:contain}p{position:fixed;left:8px;top:0}</style>
<canvas></canvas><p>Tap for fullscreen. Tap again to recenter. Double tap: virtual screen.</p>
<script>
let o = null, c = 0, busy = false, vr = false;
const cv = document.querySelector('canvas'), g = cv.getContext('2d'), note = document.querySelector('p');
async function play() {
  let decoder, n = 0;
  try {
    decoder = new VideoDecoder({
      output: f => {
        if (cv.width !== f.displayWidth) { cv.width = f.displayWidth; cv.height = f.displayHeight; }
        g.drawImage(f, 0, 0);
        f.close();
      },
      error: e => { note.hidden = false; note.textContent = 'Decoder: ' + e.message; }
    });
    decoder.configure({ codec: 'avc1.42E028', optimizeForLatency: true });
    const reader = (await fetch('/stream')).body.getReader();
    let buf = new Uint8Array(0);
    while (decoder.state === 'configured') {
      const { value, done } = await reader.read();
      if (done) break;
      const joined = new Uint8Array(buf.length + value.length);
      joined.set(buf); joined.set(value, buf.length);
      buf = joined;
      while (buf.length >= 5) {
        const size = new DataView(buf.buffer, buf.byteOffset).getUint32(0);
        if (buf.length < 5 + size) break;
        decoder.decode(new EncodedVideoChunk({ type: buf[4] ? 'key' : 'delta', timestamp: n++, data: buf.subarray(5, 5 + size) }));
        buf = buf.subarray(5 + size);
      }
    }
    reader.cancel();
  } catch (e) { note.textContent = 'Video: ' + e.message; }
  if (decoder && decoder.state !== 'closed') decoder.close();
  setTimeout(play, 1000);
}
play();
addEventListener('deviceorientation', e => {
  if (e.alpha === null) return;
  const k = Math.PI / 180, a = e.alpha * k, b = e.beta * k, g = e.gamma * k;
  const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
  const s = screen.orientation.angle === 270 ? -1 : 1;
  const up = [s*(cA*cG - sA*sB*sG), s*(cG*sA + cA*sB*sG), s*(-cB*sG)];
  const d = [-(cA*sG + cG*sA*sB), -(sA*sG - cA*cG*sB), -(cB*cG)];
  o = [Math.atan2(d[0], d[1]), Math.asin(Math.max(-1, Math.min(1, d[2]))), Math.atan2(-(d[0]*up[1] - d[1]*up[0]), up[2])];
});
setInterval(async () => {
  if (busy || !o) return;
  busy = true;
  try { await fetch('/head', { method: 'POST', body: JSON.stringify({ o: vr ? [0, 0, 0] : o, c }) }); } catch {}
  busy = false;
}, 16);
// Keep the screen on: ask at load, on return to the page and on every tap.
const awake = () => navigator.wakeLock?.request('screen').catch(() => {});
addEventListener('visibilitychange', () => { if (!document.hidden) awake(); });
addEventListener('click', awake);
awake();
onclick = async () => {
  if (document.fullscreenElement) return c++;
  document.querySelector('p').hidden = true;
  try {
    await document.documentElement.requestFullscreen();
    await screen.orientation.lock('landscape');
  } catch {}
  navigator.wakeLock?.request('screen').catch(() => {});
};

// Virtual screen mode: curved screen fixed in space, with lens correction. Double tap toggles.
const gc = document.createElement('canvas');
gc.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:none';
document.body.append(gc);
const gl = gc.getContext('webgl');
const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
const prog = gl.createProgram();
gl.attachShader(prog, shader(gl.VERTEX_SHADER, 'attribute vec2 a; void main(){ gl_Position = vec4(a,0.,1.); }'));
gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, [
  'precision highp float; uniform vec2 size; uniform vec3 R, U, F; uniform float yaw0; uniform sampler2D tex;',
  'void main(){',
  '  float half_ = size.x * .5;',
  '  vec2 p = (vec2(mod(gl_FragCoord.x, half_), gl_FragCoord.y) - vec2(half_, size.y) * .5) / (size.y * .5);',
  '  float r2 = dot(p, p); p *= 1. + .22 * r2 + .10 * r2 * r2;',
  '  vec3 d = R * p.x + U * p.y + F;',
  '  float yaw = mod(atan(d.x, d.y) - yaw0 + 3.14159, 6.28318) - 3.14159;',
  '  vec2 uv = vec2(yaw / 1.4, d.z / length(d.xy) / 1.26) + .5;',
  '  bool on = uv.x > 0. && uv.x < 1. && uv.y > 0. && uv.y < 1.;',
  '  gl_FragColor = on ? texture2D(tex, vec2(uv.x * .5, 1. - uv.y)) : vec4(.03, .05, .09, 1.);',
  '}'].join(' ')));
gl.linkProgram(prog); gl.useProgram(prog);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const at = gl.getAttribLocation(prog, 'a');
gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
[gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(k => gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE));
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
const loc = n => gl.getUniformLocation(prog, n);

let view = null, yaw0 = null;
addEventListener('deviceorientation', e => {
  if (e.alpha === null) return;
  const k = Math.PI / 180, a = e.alpha * k, b = e.beta * k, g = e.gamma * k;
  const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
  const s = screen.orientation.angle === 270 ? -1 : 1;
  view = {
    R: [s * cB * sA, -s * cA * cB, -s * sB],
    U: [s * (cA * cG - sA * sB * sG), s * (cG * sA + cA * sB * sG), s * -cB * sG],
    F: [-(cA * sG + cG * sA * sB), -(sA * sG - cA * cG * sB), -(cB * cG)]
  };
});
function render() {
  if (!vr) return;
  requestAnimationFrame(render);
  if (!view || !cv.width) return;
  yaw0 ??= Math.atan2(view.F[0], view.F[1]);
  const w = Math.round(innerWidth * devicePixelRatio), h = Math.round(innerHeight * devicePixelRatio);
  if (gc.width !== w || gc.height !== h) { gc.width = w; gc.height = h; gl.viewport(0, 0, w, h); }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, cv);
  gl.uniform2f(loc('size'), w, h);
  ['R', 'U', 'F'].forEach(n => gl.uniform3fv(loc(n), view[n]));
  gl.uniform1f(loc('yaw0'), yaw0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
addEventListener('click', () => { yaw0 = null; });
addEventListener('dblclick', () => {
  vr = !vr; c++; yaw0 = null;
  gc.style.display = vr ? 'block' : 'none';
  render();
});
</script>`;

http.createServer((req, res) => {
  if (req.method === 'POST') {
    // Refuse data sent by other websites.
    const from = req.headers.origin || '';
    if (/^https?:/.test(from) && !/^https?:\/\/(localhost:8080|(www\.)?geo-fs\.com)$/.test(from)) return res.writeHead(403).end();
    const parts = [];
    req.on('data', d => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      if (req.url === '/head') {
        try { head = JSON.parse(body); } catch {}
        const text = JSON.stringify(head);
        if (text.length < 126) for (const s of senders) say(s, text); // send head movement at once
      } else if (req.url === '/frame') {
        for (let i = 0; i + 5 <= body.length;) {
          const end = i + 5 + body.readUInt32BE(i);
          relay(body.subarray(i, end));
          i = end;
        }
      }
      res.end(JSON.stringify(head));
    });
  } else if (req.url === '/stream') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.flushHeaders();
    res.needKey = true;
    viewers.add(res);
    res.on('close', () => viewers.delete(res));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(page);
  }
}).on('upgrade', (req, socket) => {
  if (req.url !== '/in') return socket.destroy();
  const accept = require('crypto').createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  senders.add(socket);
  socket.on('close', () => senders.delete(socket));
  socket.on('error', () => socket.destroy());
  let raw = Buffer.alloc(0), video = Buffer.alloc(0);
  socket.on('data', d => {
    raw = Buffer.concat([raw, d]);
    while (raw.length >= 6) {
      let size = raw[1] & 127, at = 2;
      if (size === 126) { size = raw.readUInt16BE(2); at = 4; }
      else if (size === 127) { if (raw.length < 10) return; size = Number(raw.readBigUInt64BE(2)); at = 10; }
      if (size > 4e6 || (raw[0] & 15) === 8) return socket.destroy();
      if (raw.length < at + 4 + size) return;
      const mask = raw.subarray(at, at + 4), data = Buffer.from(raw.subarray(at + 4, at + 4 + size));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      raw = raw.subarray(at + 4 + size);
      video = Buffer.concat([video, data]);
      while (video.length >= 5 && video.length >= 5 + video.readUInt32BE(0)) {
        const end = 5 + video.readUInt32BE(0);
        relay(video.subarray(0, end));
        video = video.subarray(end);
      }
    }
  });
}).listen(8080, '127.0.0.1', () => console.log('Running. On the phone open http://localhost:8080'));

// Set up the cable link and open the phone page automatically.
const { execFile } = require('child_process');
const path = require('path');
const local = path.join(__dirname, 'platform-tools', 'adb.exe');
const adb = require('fs').existsSync(local) ? local : 'adb';
let linked = false, lastNote = '';
const note = t => { if (t !== lastNote) console.log(lastNote = t); };
(function link() {
  execFile(adb, ['reverse', 'tcp:8080', 'tcp:8080'], { timeout: 10000 }, err => {
    if (err) {
      linked = false;
      note(err.code === 'ENOENT' ? 'adb not found. Put the platform-tools folder next to this file.'
        : 'Waiting for the phone. Plug it in and allow USB debugging.');
    } else if (!linked) {
      linked = true;
      note('Phone linked.');
      execFile(adb, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'http://localhost:8080'], () => {});
    }
    setTimeout(link, 3000);
  });
})();
