// Оверлей: очередь видео и анимаций, приходящих с сервера по WebSocket.
(() => {
  const params = new URLSearchParams(location.search);
  if (params.has('green')) document.body.classList.add('green');
  if (params.has('preview')) document.body.classList.add('preview');
  const muted = params.has('muted');

  const stage = document.getElementById('stage');
  const fx = document.getElementById('fx');
  const ctx = fx.getContext('2d');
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
    if (action.tts) say(action.tts, action.volume, action.lang, true);
    const run = action.type === 'video' && action.media ? playMedia : playAnimation;
    current = run(action, event, () => {
      current = null;
      busy = false;
      setTimeout(next, 250);
    });
  }
  function stopAll() {
    queue.length = 0;
    current?.stop();
    speech.length = 0;
    stopSpeaking?.();
  }

  // ---------- Озвучка голосом ----------
  // Голос генерирует сервер (/tts), если не вышло — встроенный голос браузера.
  const speech = [];
  let stopSpeaking = null;
  function say(text, volume = 0.9, lang = 'ru', priority = false) {
    if (!text) return;
    if (speech.length > 15) speech.pop();
    const item = { text, volume, lang };
    priority ? speech.unshift(item) : speech.push(item);
    nextSpeech();
  }
  function nextSpeech() {
    if (stopSpeaking || !speech.length) return;
    const { text, volume, lang } = speech.shift();
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(guard);
      stopSpeaking = null;
      setTimeout(nextSpeech, 300);
    };
    const guard = setTimeout(() => stopSpeaking?.(), 45_000);
    const vol = Math.min(1, Math.max(0, Number(volume ?? 0.9)));
    const audio = new Audio(`/tts/${encodeURIComponent(key)}?l=${encodeURIComponent(lang || 'ru')}&t=${encodeURIComponent(text)}`);
    audio.volume = vol;
    audio.muted = muted;
    const fallback = () => {
      if (ended || muted || !('speechSynthesis' in window)) return end();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang === 'en' ? 'en-US' : lang || 'ru';
      u.volume = vol;
      u.onend = end; u.onerror = end;
      stopSpeaking = () => { speechSynthesis.cancel(); end(); };
      speechSynthesis.speak(u);
    };
    stopSpeaking = () => { audio.pause(); end(); };
    audio.onended = end;
    audio.onerror = fallback;
    audio.play().catch(() => { audio.muted = true; audio.play().catch(end); });
  }

  // ---------- Текст ----------
  function showBanner(text, avatar, opts = {}) {
    if (!text) return () => {};
    const el = document.createElement('div');
    el.className = 'banner' + (avatar ? '' : ' noavatar') + (opts.overVideo ? ' over-video' : '');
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
  function showBigText(text, glow) {
    if (!text) return () => {};
    const el = document.createElement('div');
    el.className = 'bigtext' + (glow ? ' glow' : '');
    el.textContent = text;
    stage.append(el);
    return () => { el.classList.add('out'); setTimeout(() => el.remove(), 400); };
  }

  // ---------- Видео / картинка / звук ----------
  function mediaKind(url) {
    const ext = url.split('?')[0].split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'apng', 'avif'].includes(ext)) return 'image';
    if (['mp3', 'wav', 'ogg', 'm4a', 'aac'].includes(ext)) return 'audio';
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
    let timer = setTimeout(finish, kind === 'image' ? maxMs : 60_000);

    if (kind === 'image') {
      const img = document.createElement('img');
      img.className = 'media';
      img.src = action.media;
      stage.prepend(img);
      cleanups.push(() => img.remove());
    } else {
      const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
      el.src = action.media;
      el.playsInline = true;
      el.volume = Math.min(1, Math.max(0, Number(action.volume ?? 1)));
      el.muted = muted;
      el.onended = finish;
      el.onerror = finish;
      if (kind === 'video') {
        el.className = 'media';
        if (action.chromakey) {
          const keyed = chromaKey(el);
          stage.prepend(keyed.canvas);
          cleanups.push(keyed.stop);
        } else {
          stage.prepend(el);
        }
      }
      cleanups.push(() => { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); });
      el.play().catch(() => { el.muted = true; el.play().catch(finish); });
      // «Длительность» для видео — ограничение сверху (0 = до конца ролика)
      if (Number(action.duration) > 0) { clearTimeout(timer); timer = setTimeout(finish, Math.max(maxMs, 1000)); }
    }
    if (kind !== 'audio') cleanups.push(showBanner(action.text, event?.avatar, { overVideo: true }));
    else {
      cleanups.push(showBanner(action.text, event?.avatar));
      startParticles('confetti', maxMs);
      clearTimeout(timer); timer = setTimeout(finish, maxMs);
    }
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

  // ---------- Анимации ----------
  function playAnimation(action, event, done) {
    const ms = Math.max(1, Number(action.duration) || 4) * 1000;
    const cleanups = [];
    const anim = action.animation || 'banner';
    const big = anim === 'fireworks' || anim === 'shake' || anim === 'glow';
    cleanups.push(big ? showBigText(action.text, anim === 'glow') : showBanner(action.text, event?.avatar));
    if (anim === 'shake') {
      stage.classList.remove('shake'); void stage.offsetWidth; stage.classList.add('shake');
      cleanups.push(() => stage.classList.remove('shake'));
    }
    if (anim !== 'banner' && anim !== 'glow') startParticles(anim, ms);
    if (action.media && mediaKind(action.media) === 'audio') {
      const a = new Audio(action.media);
      a.volume = Math.min(1, Math.max(0, Number(action.volume ?? 1)));
      a.muted = muted;
      a.play().catch(() => {});
      cleanups.push(() => a.pause());
    }
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      cleanups.forEach((fn) => fn());
      setTimeout(done, 300);
    };
    const timer = setTimeout(finish, ms);
    return { stop: () => { particles.length = 0; finish(); } };
  }

  // ---------- Частицы ----------
  const particles = [];
  const emitters = [];
  let rafId = 0;
  const COLORS = ['#ff2d75', '#25f4ee', '#ffd400', '#ffffff', '#a855f7', '#22c55e', '#ff7a00'];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pickc = () => COLORS[(Math.random() * COLORS.length) | 0];

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    fx.width = innerWidth * dpr; fx.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener('resize', resize);
  resize();

  const glowCache = new Map();
  function glowSprite(color) {
    let c = glowCache.get(color);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.18, color);
    grad.addColorStop(0.45, color + '55');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    glowCache.set(color, c);
    return c;
  }
  const MAX_PARTICLES = 900;

  function startParticles(kind, ms) {
    const W = innerWidth, H = innerHeight, until = performance.now() + ms - 600;
    const S = Math.min(W, H) / 400; // масштаб под размер экрана
    if (kind === 'confetti') {
      for (let i = 0; i < 160; i++) particles.push({ k: 'rect', x: W / 2 + rnd(-40, 40), y: H * 0.35, vx: rnd(-9, 9) * S, vy: rnd(-16, -4) * S, g: 0.35 * S, w: rnd(6, 12) * S, h: rnd(4, 8) * S, r: rnd(0, 6), vr: rnd(-.3, .3), c: pickc(), life: rnd(2.5, 4) });
      emitters.push({ until, every: 70, last: 0, fn: () => { for (let i = 0; i < 6; i++) particles.push({ k: 'rect', x: rnd(0, W), y: -10, vx: rnd(-1, 1) * S, vy: rnd(2, 5) * S, g: 0.05 * S, w: rnd(6, 12) * S, h: rnd(4, 8) * S, r: rnd(0, 6), vr: rnd(-.2, .2), c: pickc(), life: 5, drag: 0.995 }); } });
    } else if (kind === 'fireworks') {
      emitters.push({ until, every: 380, last: 0, fn: () => {
        const x = rnd(W * 0.15, W * 0.85), y = rnd(H * 0.12, H * 0.45), c = pickc(), n = 70;
        for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, sp = rnd(2, 7) * S; particles.push({ k: 'dot', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 0.06 * S, s: rnd(1.6, 3) * S, c, life: rnd(1, 1.8), drag: 0.97, trail: true }); }
      } });
    } else if (kind === 'hearts' || kind === 'diamonds' || kind === 'fire' || kind === 'roses') {
      const emoji = { hearts: ['❤️', '💖', '💕', '💗'], diamonds: ['💎', '💎', '✨', '🪙'], fire: ['🔥', '🔥', '💥', '⚡'], roses: ['🌹', '🌹', '🌸', '💐'] }[kind];
      const up = kind === 'hearts' || kind === 'fire';
      emitters.push({ until, every: 60, last: 0, fn: () => {
        particles.push({ k: 'emoji', e: emoji[(Math.random() * emoji.length) | 0], x: rnd(0, W), y: up ? H + 30 : -30, vx: rnd(-1, 1) * S, vy: (up ? rnd(-7, -3) : rnd(3, 7)) * S, g: 0, s: rnd(22, 48) * S, r: rnd(-.4, .4), vr: rnd(-.05, .05), life: 5, wob: rnd(0, 6) });
      } });
    } else if (kind === 'shake') {
      for (let i = 0; i < 120; i++) { const a = rnd(0, Math.PI * 2), sp = rnd(3, 14) * S; particles.push({ k: 'dot', x: W / 2, y: H * 0.45, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 0.15 * S, s: rnd(2, 4) * S, c: ['#ff7a00', '#ffd400', '#ff2d75'][i % 3], life: rnd(0.8, 1.6), drag: 0.96, trail: true }); }
    }
    if (!rafId) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }

  let last = 0;
  function tick(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (particles.length > MAX_PARTICLES) particles.splice(0, particles.length - MAX_PARTICLES);
    const f = dt * 60;
    for (const em of emitters) if (now < em.until && now - em.last > em.every) { em.last = now; em.fn(); }
    for (let i = emitters.length - 1; i >= 0; i--) if (now >= emitters[i].until) emitters.splice(i, 1);

    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, fx.width, fx.height);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0 || p.y > innerHeight + 80 || p.y < -120) { particles.splice(i, 1); continue; }
      if (p.drag) { p.vx *= Math.pow(p.drag, f); p.vy *= Math.pow(p.drag, f); }
      p.vy += p.g * f; p.x += p.vx * f; p.y += p.vy * f;
      if (p.vr) p.r += p.vr * f;
      const alpha = Math.min(1, p.life * 1.5);
      ctx.globalAlpha = alpha;
      if (p.k === 'rect') {
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.scale(1, Math.abs(Math.cos(p.r * 2)) + 0.2);
        ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      } else if (p.k === 'dot') {
        ctx.globalCompositeOperation = 'lighter';
        const r = p.s * 4;
        ctx.drawImage(glowSprite(p.c), p.x - r, p.y - r, r * 2, r * 2);
        ctx.globalCompositeOperation = 'source-over';
      } else if (p.k === 'emoji') {
        ctx.save(); ctx.translate(p.x + Math.sin(now / 400 + p.wob) * 12, p.y); ctx.rotate(p.r);
        ctx.font = `${p.s}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(p.e, 0, 0); ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    if (particles.length || emitters.length) rafId = requestAnimationFrame(tick);
    else { rafId = 0; ctx.clearRect(0, 0, fx.width, fx.height); }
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
      if (msg.type === 'say') say(msg.text, msg.volume, msg.lang);
    };
    ws.onclose = () => { setTimeout(connect, Math.min(10_000, 1000 * ++retry)); };
  }
  connect();
})();
