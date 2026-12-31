// GeoFS USB VR server. Run: node vr-server.js   (no npm packages needed)
const http = require('http');
const viewers = new Set();
let head = { o: null, c: 0 };

const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<style>body{margin:0;background:#000;color:#fff;font:14px sans-serif}canvas{position:fixed;width:100%;height:100%;object-fit:contain}p{position:fixed;left:8px;top:0}</style>
<canvas></canvas><p>Tap for fullscreen. Tap again to recenter.</p>
<script>
let o = null, c = 0, busy = false;
const cv = document.querySelector('canvas'), g = cv.getContext('2d'), note = document.querySelector('p');
async function play() {
  let decoder;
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
    let buf = new Uint8Array(0), n = 0;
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
  try { await fetch('/head', { method: 'POST', body: JSON.stringify({ o, c }) }); } catch {}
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
</script>`;

http.createServer((req, res) => {
  if (req.method === 'POST') {
    const parts = [];
    req.on('data', d => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      if (req.url === '/head') {
        try { head = JSON.parse(body); } catch {}
      } else if (req.url === '/frame') {
        for (let i = 0; i + 5 <= body.length;) {
          const end = i + 5 + body.readUInt32BE(i), record = body.subarray(i, end), key = record[4] === 1;
          for (const v of viewers) {
            if (v.writableLength > 500000) v.needKey = true; // behind: resume at a keyframe
            else if (key || !v.needKey) { v.needKey = false; v.write(record); }
          }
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
}).listen(8080, '127.0.0.1', () => console.log('Running. On the phone open http://localhost:8080'));

// Set up the cable link and open the phone page automatically.
const { execFile } = require('child_process');
const path = require('path');
const local = path.join(__dirname, 'platform-tools', 'adb.exe');
const found = [local, 'F:\\platform-tools-latest-windows\\platform-tools\\adb.exe'].find(p => require('fs').existsSync(p));
const adb = found || 'adb';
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
