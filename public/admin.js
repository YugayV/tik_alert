// Панель: загрузить видео, показать в эфире, выбрать, когда оно включается само
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const api = async (url, method = 'GET', body) => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    if (res.status === 401) { location.href = '/login'; throw new Error('Нужно войти'); }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.json();
  };
  const fail = (e) => alert(e.message);
  const videoUrl = (name) => '/api/videos/' + encodeURIComponent(name);

  // ---------- Статус ----------
  function renderStatus(s) {
    const offline = s.lastError === 'Эфир сейчас не идёт';
    $('#status').className = 'status ' + (s.connected ? 'ok' : s.connecting || offline ? 'wait' : s.lastError ? 'err' : '');
    $('#status').title = s.lastError || '';
    $('#statusText').textContent = s.connected ? `В эфире: @${s.username}` : s.connecting ? 'Подключение…' : offline ? 'Ждём начала эфира…'
      : s.lastError ? 'Ошибка подключения' : s.wantConnected ? 'Ожидание эфира…' : 'Не подключено';
    const os = $('#overlayState');
    os.className = 'overlay-state ' + (s.overlays ? 'ok' : 'err');
    os.textContent = s.overlays ? '🟢 LIVE Studio подключён, видео пойдут в эфир.' : '🔴 LIVE Studio не подключён: зрители видео не увидят. Добавьте ссылку по шагам ниже.';
  }

  // ---------- Ссылка и предпросмотр ----------
  let key = '';
  let previewMuted = true;
  const frame = $('#preview');
  function renderLink() {
    $('#overlayUrl').value = `${location.origin}/overlay/${key}`;
    frame.src = `/overlay/${key}?preview${previewMuted ? '&muted' : ''}`;
    $('#previewSound').textContent = previewMuted ? '🔇 Звук' : '🔊 Звук';
  }
  new ResizeObserver(() => { frame.style.transform = `scale(${frame.parentElement.clientWidth / 1080})`; }).observe(frame.parentElement);
  $('#previewSound').onclick = () => { previewMuted = !previewMuted; renderLink(); };
  $('#copyUrl').onclick = async () => {
    const input = $('#overlayUrl');
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    $('#copyUrl').textContent = 'Скопировано ✓';
    setTimeout(() => ($('#copyUrl').textContent = 'Копировать'), 1500);
  };
  $('#newKey').onclick = async () => {
    if (!confirm('Создать новую ссылку? Старая перестанет работать, её нужно будет заменить в LIVE Studio.')) return;
    try { key = (await api('/api/overlay-key', 'POST')).overlayKey; renderLink(); } catch (e) { fail(e); }
  };

  // ---------- Видео ----------
  function videoCard(video) {
    const node = $('#videoTpl').content.firstElementChild.cloneNode(true);
    const src = '/media/' + encodeURIComponent(video.media);
    const thumb = $('.thumb', node);
    if (/\.(png|jpe?g|gif|webp|apng|avif)$/i.test(video.media)) {
      thumb.append(Object.assign(new Image(), { src, alt: '' }));
    } else {
      const v = Object.assign(document.createElement('video'), { src: src + '#t=0.5', muted: true, preload: 'metadata', loop: true, playsInline: true });
      thumb.onmouseenter = () => v.play().catch(() => {});
      thumb.onmouseleave = () => v.pause();
      thumb.append(v);
    }
    $('.name', node).textContent = video.media;
    $('.name', node).title = `${(video.size / 1048576).toFixed(1)} МБ`;

    const saved = $('.saved', node);
    const refresh = () => { for (const el of $$('[data-show]', node)) el.hidden = el.dataset.show !== video.event; };
    let timer = 0;
    let saving = Promise.resolve();
    // Изменения сохраняются сами; сохранения идут строго по очереди
    const save = () => {
      clearTimeout(timer);
      timer = 0;
      const { size, mtime, ...body } = video;
      saving = saving.then(() => api(videoUrl(video.media), 'PUT', body)).then(() => { saved.textContent = 'Сохранено ✓'; }, (e) => { saved.textContent = 'Не сохранено: ' + e.message; });
      return saving;
    };
    for (const input of $$('[data-f]', node)) {
      const f = input.dataset.f;
      if (input.type === 'checkbox') input.checked = video[f]; else input.value = video[f];
      input.addEventListener('input', () => {
        video[f] = input.type === 'checkbox' ? input.checked : ['number', 'range'].includes(input.type) ? Number(input.value) : input.value;
        saved.textContent = '…';
        clearTimeout(timer);
        timer = setTimeout(save, 400);
        refresh();
      });
    }
    refresh();

    $('[data-act=play]', node).onclick = async () => {
      try { if (timer) save(); await saving; await api(videoUrl(video.media) + '/play', 'POST'); } catch (e) { fail(e); }
    };
    $('[data-act=del]', node).onclick = async () => {
      if (!confirm(`Удалить видео «${video.media}»? Файл удалится навсегда.`)) return;
      clearTimeout(timer);
      try { await saving; await api(videoUrl(video.media), 'DELETE'); node.remove(); showEmpty(); } catch (e) { fail(e); }
    };
    return node;
  }
  const showEmpty = () => { $('#empty').hidden = $('#videos').children.length > 0; };
  function renderVideos(list) { $('#videos').replaceChildren(...list.map(videoCard)); showEmpty(); }

  function upload(files) {
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    const bar = $('#progress');
    bar.hidden = false;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/videos');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) bar.firstElementChild.style.width = (e.loaded / e.total) * 100 + '%'; };
    xhr.onloadend = async () => {
      bar.hidden = true;
      bar.firstElementChild.style.width = '0';
      let res = {};
      try { res = JSON.parse(xhr.responseText); } catch { /* сервер не ответил */ }
      if (xhr.status !== 200) return alert('Не удалось загрузить. ' + (res.error || 'Программа не отвечает.'));
      // Добавляем только новые карточки, чтобы не сбить то, что сейчас редактируют
      try {
        const fresh = (await api('/api/videos')).filter((v) => res.files.includes(v.media));
        $('#videos').prepend(...fresh.map(videoCard));
        showEmpty();
      } catch (e) { fail(e); }
    };
    xhr.send(fd);
  }
  const drop = $('#drop');
  $('#fileInput').onchange = (e) => { upload([...e.target.files]); e.target.value = ''; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); upload([...e.dataTransfer.files]); };

  // ---------- Кнопки ----------
  $('#connectBtn').onclick = () => {
    const username = $('#username').value.trim().replace(/^@/, '');
    if (!username) return $('#username').focus();
    api('/api/connect', 'POST', { username }).catch(fail);
  };
  $('#disconnectBtn').onclick = () => api('/api/disconnect', 'POST').catch(fail);
  $('#stopAll').onclick = () => api('/api/stop', 'POST').catch(fail);

  // ---------- Журнал ----------
  function addLog(entry) {
    const box = $('#log');
    const line = document.createElement('div');
    const time = Object.assign(document.createElement('span'), { className: 't', textContent: new Date(entry.t).toLocaleTimeString() });
    const text = Object.assign(document.createElement('span'), { className: entry.kind, textContent: entry.text });
    line.append(time, text);
    box.prepend(line);
    while (box.children.length > 200) box.lastChild.remove();
  }

  // ---------- Связь с программой ----------
  let retry = 0;
  function connectWs() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=admin`);
    ws.onopen = () => { retry = 0; };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'status') renderStatus(msg.status);
      if (msg.type === 'log') addLog(msg.entry);
    };
    ws.onclose = () => { renderStatus({ lastError: 'Программа не отвечает' }); setTimeout(connectWs, Math.min(10_000, 1000 * ++retry)); };
  }

  api('/api/state').then((st) => {
    key = st.overlayKey;
    $('#username').value = st.username;
    $('#logoutForm').hidden = !st.auth;
    renderLink();
    renderStatus(st.status);
    renderVideos(st.videos);
    st.logs.forEach(addLog);
    connectWs();
  }).catch((e) => alert('Не удалось загрузить: ' + e.message));
})();
