// Оверлей: очередь видео, приходящих с сервера по WebSocket.
(() => {
  const params = new URLSearchParams(location.search);
  if (params.has('green')) document.body.classList.add('green');
  if (params.has('preview')) document.body.classList.add('preview');
  const muted = params.has('muted');

  const stage = document.getElementById('stage');
  const hint = document.getElementById('hint');

  // ---------- Очередь ----------
  const queue = [];
  let busy = false;
  let current = null; // { stop() }

  function enqueue(action, event) {
    // На большом эфире входы идут потоком: держим в очереди не больше 3 приветствий, лишние пропускаем
    if (event?.type === 'join' && queue.filter((q) => q.event?.type === 'join').length >= 3) return;
    if (queue.length > 30) queue.shift(); // защита от лавины подарков
    queue.push({ action, event });
    next();
  }
  function next() {
    if (busy || !queue.length) return;
    busy = true;
    const { action, event } = queue.shift();
    current = playMedia(action, event, () => {
      current = null;
      busy = false;
      setTimeout(next, 250);
    });
  }
  function stopAll() {
    queue.length = 0;
    current?.stop();
  }

  // ---------- Текст ----------
  function showBanner(text, avatar) {
    if (!text) return () => {};
    const el = document.createElement('div');
    el.className = 'banner' + (avatar ? '' : ' noavatar');
    if (avatar) {
      const img = document.createElement('img');
      img.src = avatar;
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => { img.remove(); el.classList.add('noavatar'); };
      el.append(img);
    }
    const span = document.createElement('span');
    span.textContent = text;
    el.append(span);
    stage.append(el);
    return () => { el.classList.add('out'); setTimeout(() => el.remove(), 450); };
  }
  // ---------- Видео / картинка ----------
  function mediaKind(url) {
    const ext = url.split('?')[0].split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'apng', 'avif'].includes(ext)) return 'image';
    return 'video';
  }

  function playMedia(action, event, done) {
    const kind = mediaKind(action.media);
    const cleanups = [];
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      cleanups.forEach((fn) => fn());
      done();
    };
    const maxMs = Math.max(1, Number(action.duration) || 5) * 1000;
    let timer = setTimeout(finish, kind === 'image' ? maxMs : 10 * 60_000);

    if (kind === 'image') {
      const img = document.createElement('img');
      img.className = 'media';
      img.src = action.media;
      stage.prepend(img);
      cleanups.push(() => img.remove());
    } else {
      const el = document.createElement('video');
      el.src = action.media;
      el.playsInline = true;
      el.volume = Math.min(1, Math.max(0, Number(action.volume ?? 1)));
      el.muted = muted;
      el.onended = finish;
      el.onerror = finish;
      el.className = 'media';
      if (action.chromakey) {
        const keyed = chromaKey(el);
        stage.prepend(keyed.canvas);
        cleanups.push(keyed.stop);
      } else {
        stage.prepend(el);
      }
      cleanups.push(() => { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); });
      el.play().catch(() => { el.muted = true; el.play().catch(finish); });
      // «Длительность» для видео — ограничение сверху (0 = до конца ролика)
      if (Number(action.duration) > 0) { clearTimeout(timer); timer = setTimeout(finish, Math.max(maxMs, 1000)); }
    }
    cleanups.push(showBanner(action.text, event?.avatar));
    return { stop: finish };
  }

  // Удаление зелёного фона из видео (для роликов из CapCut с хромакеем)
  function chromaKey(video) {
    const canvas = document.createElement('canvas');
    canvas.className = 'media';
    const gl = canvas.getContext('webgl', { premultipliedAlpha: false, alpha: true });
    if (!gl) { canvas.replaceWith(video); return { canvas: video, stop() {} }; }
    const vs = 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0,1);}';
    const fs = `precision mediump float;varying vec2 uv;uniform sampler2D t;
      void main(){vec4 c=texture2D(t,uv);
        float g=c.g-max(c.r,c.b);
        float a=1.0-smoothstep(0.08,0.22,g);
        vec3 col=c.rgb; if(g>0.0){col.g=min(col.g,max(col.r,col.b)+0.02);}
        gl_FragColor=vec4(col,a*c.a);}`;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach((k) => gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    let raf = 0, stopped = false;
    const useVfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const draw = () => {
      if (stopped) return;
      if (video.readyState >= 2) {
        if (canvas.width !== video.videoWidth) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      raf = useVfc ? video.requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
    };
    if (useVfc) { video.addEventListener('loadeddata', draw, { once: true }); raf = video.requestVideoFrameCallback(draw); } else draw();
    return { canvas, stop() { stopped = true; if (!useVfc) cancelAnimationFrame(raf); gl.getExtension('WEBGL_lose_context')?.loseContext(); canvas.remove(); } };
  }

  // ---------- Связь с сервером ----------
  const key = location.pathname.split('/').filter(Boolean)[1] || '';
  let retry = 0;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=overlay&key=${encodeURIComponent(key)}${params.has('preview') ? '&preview' : ''}`);
    ws.onopen = () => { retry = 0; if (params.has('preview')) { hint.hidden = false; hint.textContent = 'Оверлей подключён'; } };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'play') enqueue(msg.action, msg.event);
      if (msg.type === 'stop') stopAll();
    };
    ws.onclose = () => { setTimeout(connect, Math.min(10_000, 1000 * ++retry)); };
  }
  connect();
})();
