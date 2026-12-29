// ==UserScript==
// @name         GeoFS phone VR (no server)
// @version      0.2
// @match        https://www.geo-fs.com/geofs.php*
// @match        https://geo-fs.com/geofs.php*
// @require      https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js
// @grant        none
// ==/UserScript==
(() => {
  // Change a 1 to -1 if that head movement goes the wrong way
  const SIGN = { yaw: 1, pitch: 1, roll: 1 };
  let head = null, saved = null, stream = null;

  const wait = setInterval(() => {
    const scene = window.geofs?.api?.viewer?.scene;
    if (!scene) return;
    clearInterval(wait);

    scene.preRender.addEventListener(() => {
      if (!head) return;
      const cam = scene.camera;
      saved = { d: cam.direction.clone(), u: cam.up.clone(), r: cam.right.clone() };
      cam.lookRight(head.yaw * SIGN.yaw);
      cam.lookUp(head.pitch * SIGN.pitch);
      cam.twistRight(head.roll * SIGN.roll);
    });
    scene.postRender.addEventListener(() => {
      if (!saved) return;
      const cam = scene.camera;
      saved.d.clone(cam.direction); saved.u.clone(cam.up); saved.r.clone(cam.right);
      saved = null;
    });

    let code;
    try { code = localStorage.vrCode; } catch (e) {}
    code ||= Math.random().toString(36).slice(2, 10);
    try { localStorage.vrCode = code; } catch (e) {}

    const badge = document.createElement('div');
    badge.textContent = 'VR code: ' + code;
    badge.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;background:#000;color:#fff;padding:6px 10px';
    document.body.appendChild(badge);

    const peer = new Peer('geofsvr-' + code);
    const show = t => { badge.textContent = 'VR code: ' + code + ' | ' + t; console.log('[VR]', t); };
    peer.on('open', () => show('PC ready'));
    peer.on('error', e => show('error: ' + e.type));
    peer.on('disconnected', () => peer.reconnect());
    peer.on('connection', conn => {
      show('phone found');
      conn.on('iceStateChanged', st => show('link ' + st));
      conn.on('open', () => {
        scene.useWebVR = true;
        badge.hidden = true;
        stream ??= scene.canvas.captureStream(60);
        peer.call(conn.peer, stream);
      });
      conn.on('data', m => { head = m; });
      conn.on('close', () => { head = null; scene.useWebVR = false; badge.hidden = false; });
    });
  }, 1000);
})();
