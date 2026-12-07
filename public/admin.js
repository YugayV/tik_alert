// Панель управления
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const api = async (url, opts = {}) => {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body && JSON.stringify(opts.body) });
    if (res.status === 401) { location.href = '/login'; throw new Error('Нужно войти'); }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.json();
  };

  let config = null;
  let media = [];
  let dirty = false;

  // ---------- Состояние ----------
  async function load() {
    const st = await api('/api/state');
    config = st.config;
    $('#username').value = config.username || '';
    $('#joinCooldownMin').value = config.joinCooldownMin;
    $('#battleLengthMin').value = config.battleLengthMin;
    $('#autoReconnect').checked = !!config.autoReconnect;
    $('#logoutForm').hidden = !st.auth;
    $('#topTitle').value = config.widgets.topTitle;
    $('#topCount').value = config.widgets.topCount;
    $('#chatMax').value = config.widgets.chatMax;
    const t = config.tts || {};
    $('#ttsEnabled').checked = !!t.enabled;
    $('#ttsMode').value = t.mode || 'all';
    $('#ttsCommand').value = t.command ?? '!г';
    $('#ttsLang').value = t.lang || 'ru';
    $('#ttsUserCooldownSec').value = t.userCooldownSec ?? 10;
    $('#ttsMaxLen').value = t.maxLen ?? 150;
    $('#ttsVolume').value = t.volume ?? 0.9;
    $('#ttsTemplate').value = t.template ?? '{nickname} пишет: {comment}';
    $('#ttsCommandBox').hidden = $('#ttsMode').value !== 'command';
    renderStatus(st.status);
    renderLinks();
    renderStats(st.widgets);
    renderGoals();
    st.logs.forEach(addLog);
    await loadMedia();
    renderRules();
  }

  // ---------- Ссылки оверлея и виджетов ----------
  function renderLinks() {
    const k = config.overlayKey;
    $('#overlayUrl').value = `${location.origin}/overlay/${k}`;
    $('#wGoal').value = `${location.origin}/widget/${k}/goal`;
    $('#wTop').value = `${location.origin}/widget/${k}/top`;
    $('#wChat').value = `${location.origin}/widget/${k}/chat`;
    setPreview();
  }
  for (const b of $$('[data-copy]')) b.onclick = async () => {
    const input = $('#' + b.dataset.copy);
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    const old = b.textContent;
    b.textContent = 'Скопировано ✓';
    setTimeout(() => (b.textContent = old), 1500);
  };
  $('#newKey').onclick = async () => {
    if (!confirm('Создать новую ссылку? Старые ссылки оверлея и виджетов перестанут работать, их нужно будет заменить в LIVE Studio / OBS.')) return;
    const r = await api('/api/overlay-key', { method: 'POST' });
    config.overlayKey = r.overlayKey;
    renderLinks();
  };

  // ---------- Виджеты ----------
  const METRICS = { likes: '❤️ Лайки', diamonds: '💎 Алмазы', follows: '➕ Подписки', shares: '↗️ Репосты', gifts: '🎁 Подарки', joins: '👋 Входы' };
  function renderStats(w) {
    if (!w) return;
    const box = $('#stats');
    box.replaceChildren();
    for (const [k, label] of Object.entries(METRICS)) {
      const d = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = Number(w.metrics[k] || 0).toLocaleString('ru-RU');
      d.append(b, label);
      box.append(d);
    }
  }
  function renderGoals() {
    const box = $('#goals');
    box.replaceChildren();
    config.goals.forEach((g, idx) => {
      const row = document.createElement('div');
      row.className = 'goal-row';
      const title = Object.assign(document.createElement('input'), { value: g.title, placeholder: 'Название цели' });
      const metric = document.createElement('select');
      for (const [k, label] of Object.entries(METRICS)) metric.append(new Option(label, k));
      metric.value = g.metric;
      const target = Object.assign(document.createElement('input'), { type: 'number', min: 1, value: g.target, title: 'Цель' });
      const copy = Object.assign(document.createElement('button'), { className: 'small', textContent: '🔗', title: 'Ссылка только на эту цель' });
      const del = Object.assign(document.createElement('button'), { className: 'small danger', textContent: '✕', title: 'Удалить цель' });
      title.oninput = () => { g.title = title.value; markDirty(); };
      metric.onchange = () => { g.metric = metric.value; markDirty(); };
      target.oninput = () => { g.target = Number(target.value) || 1; markDirty(); };
      copy.onclick = async () => {
        const url = `${location.origin}/widget/${config.overlayKey}/goal?id=${g.id}`;
        try { await navigator.clipboard.writeText(url); copy.textContent = '✓'; } catch { prompt('Ссылка на цель:', url); }
        setTimeout(() => (copy.textContent = '🔗'), 1500);
      };
      del.onclick = () => { config.goals.splice(idx, 1); markDirty(); renderGoals(); };
      row.append(title, metric, target, copy, del);
      box.append(row);
    });
  }
  $('#addGoal').onclick = () => { config.goals.push({ id: crypto.randomUUID(), title: 'Новая цель', metric: 'likes', target: 1000 }); markDirty(); renderGoals(); };
  $('#resetStats').onclick = () => { if (confirm('Обнулить лайки, алмазы, топ дарителей и чат?')) api('/api/stats/reset', { method: 'POST' }); };
  for (const id of ['topTitle', 'topCount', 'chatMax']) $('#' + id).addEventListener('change', () => save());

  function renderStatus(s) {
    const el = $('#status');
    el.className = 'status ' + (s.connected ? 'ok' : s.connecting ? 'wait' : s.lastError ? 'err' : '');
    $('#statusText').textContent = s.connected ? `В эфире: @${s.username}` : s.connecting ? 'Подключение…' : s.lastError ? 'Ошибка подключения' : s.wantConnected ? 'Ожидание эфира…' : 'Не подключено';
    el.title = s.lastError || '';
    const bp = $('#battlePill');
    bp.textContent = s.inBattle ? 'Батл: идёт ⚔️' : 'Батл: нет';
    bp.classList.toggle('on', s.inBattle);
    $('#overlayUrl').title = `Подключено оверлеев: ${s.overlays}`;
    const os = $('#overlayState');
    os.className = 'overlay-state ' + (s.overlays ? 'ok' : 'err');
    os.textContent = s.overlays
      ? `🟢 Оверлей подключён в LIVE Studio / OBS (${s.overlays}). Анимации и голос пойдут в эфир.`
      : '🔴 В LIVE Studio оверлей не подключён: анимаций и голоса в эфире не будет. Добавьте ссылку выше как источник «Ссылка».';
    $('#statusText').textContent = s.connected ? `В эфире: @${s.username}` : s.connecting ? 'Подключение…' : s.lastError === 'Эфир сейчас не идёт' ? 'Ждём начала эфира…' : s.lastError ? 'Ошибка подключения' : s.wantConnected ? 'Ожидание эфира…' : 'Не подключено';
  }

  // ---------- Журнал ----------
  function addLog(entry) {
    const box = $('#log');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    const d = document.createElement('div');
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = new Date(entry.t).toLocaleTimeString();
    const m = document.createElement('span');
    m.className = entry.kind;
    m.textContent = entry.text;
    d.append(t, m);
    box.append(d);
    while (box.children.length > 300) box.firstChild.remove();
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  // ---------- Медиа ----------
  const isImg = (n) => /\.(png|jpe?g|gif|webp|apng|avif)$/i.test(n);
  const isAudio = (n) => /\.(mp3|wav|ogg|m4a|aac)$/i.test(n);

  async function loadMedia() {
    media = await api('/api/media');
    $('#mediaCount').textContent = media.length ? `${media.length} файл(ов)` : '';
    const list = $('#mediaList');
    list.replaceChildren();
    for (const f of media) {
      const item = document.createElement('div');
      item.className = 'media-item';
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      const src = '/media/' + encodeURIComponent(f.name);
      if (isImg(f.name)) { const i = document.createElement('img'); i.src = src; i.loading = 'lazy'; thumb.append(i); }
      else if (isAudio(f.name)) { thumb.textContent = '🎵'; thumb.title = 'Нажмите, чтобы прослушать'; thumb.onclick = () => new Audio(src).play(); }
      else {
        const v = document.createElement('video');
        v.src = src + '#t=0.5'; v.muted = true; v.preload = 'metadata'; v.loop = true;
        item.onmouseenter = () => v.play().catch(() => {});
        item.onmouseleave = () => v.pause();
        thumb.append(v);
      }
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = f.name;
      name.title = `${f.name} · ${(f.size / 1048576).toFixed(1)} МБ`;
      const del = document.createElement('button');
      del.className = 'del small';
      del.textContent = '✕';
      del.title = 'Удалить файл';
      del.onclick = async () => {
        const used = config.rules.filter((r) => r.action.media === f.name).map((r) => r.name);
        if (!confirm(`Удалить ${f.name}?${used.length ? '\nИспользуется в правилах: ' + used.join(', ') : ''}`)) return;
        await api('/api/media/' + encodeURIComponent(f.name), { method: 'DELETE' });
        await loadMedia();
        renderRules();
      };
      item.append(thumb, name, del);
      list.append(item);
    }
  }

  function uploadFiles(files) {
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    const bar = $('#progress');
    bar.hidden = false;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/media');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) bar.firstElementChild.style.width = (e.loaded / e.total) * 100 + '%'; };
    xhr.onloadend = async () => {
      bar.hidden = true; bar.firstElementChild.style.width = '0';
      if (xhr.status !== 200) alert('Не удалось загрузить: ' + xhr.statusText);
      await loadMedia();
      renderRules();
    };
    xhr.send(fd);
  }
  const drop = $('#drop');
  $('#fileInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); };

  // ---------- Правила ----------
  const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
  const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v; };

  function newRule() {
    return {
      id: crypto.randomUUID(), name: 'Новое правило', enabled: true, event: 'join',
      users: '', giftName: '', keyword: '', minDiamonds: 0, battleOnly: false, cooldownSec: 3,
      action: { type: media.length ? 'video' : 'animation', animation: 'banner', media: '', text: '{nickname} зашёл на стрим!', volume: 0.8, duration: 0, chromakey: false, tts: '' },
    };
  }

  function renderRules() {
    const box = $('#rules');
    box.replaceChildren();
    config.rules.forEach((rule, idx) => {
      const node = $('#ruleTpl').content.firstElementChild.cloneNode(true);
      const sel = $('.media-select', node);
      sel.append(new Option('— нет —', ''));
      for (const f of media) sel.append(new Option(f.name, f.name));
      if (rule.action.media && !media.some((f) => f.name === rule.action.media)) sel.append(new Option(`⚠ ${rule.action.media} (файл удалён)`, rule.action.media));

      for (const input of $$('[data-f]', node)) {
        const f = input.dataset.f;
        const v = getPath(rule, f);
        if (input.type === 'checkbox') input.checked = !!v; else input.value = v ?? '';
        input.addEventListener('input', () => {
          let val = input.type === 'checkbox' ? input.checked : input.type === 'number' || input.type === 'range' ? Number(input.value) : input.value;
          setPath(rule, f, val);
          if (input.dataset.f === 'minDiamonds') $$('[data-f="minDiamonds"]', node).forEach((o) => { if (o !== input) o.value = input.value; });
          markDirty();
          refresh();
        });
      }
      const refresh = () => {
        node.classList.toggle('off', !rule.enabled);
        for (const el of $$('[data-show]', node)) el.hidden = !el.dataset.show.split(' ').includes(rule.event);
        for (const el of $$('[data-type]', node)) el.hidden = el.dataset.type !== rule.action.type;
        $('[data-medialabel]', node).textContent = rule.action.type === 'video' ? 'Видео / гифка' : 'Звук (необязательно)';
        $('[data-durlabel]', node).textContent = rule.action.type === 'video' ? 'Макс. длительность (сек, 0 = весь ролик)' : 'Длительность (сек)';
      };
      refresh();

      node.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'del') { if (!confirm(`Удалить правило «${rule.name}»?`)) return; config.rules.splice(idx, 1); markDirty(); renderRules(); }
        if (act === 'up' && idx > 0) { [config.rules[idx - 1], config.rules[idx]] = [config.rules[idx], config.rules[idx - 1]]; markDirty(); renderRules(); }
        if (act === 'down' && idx < config.rules.length - 1) { [config.rules[idx + 1], config.rules[idx]] = [config.rules[idx], config.rules[idx + 1]]; markDirty(); renderRules(); }
        if (act === 'test') { if (dirty) await save(); api('/api/test', { method: 'POST', body: { ruleId: rule.id } }); }
      });
      box.append(node);
    });
  }

  function markDirty() { dirty = true; $('#saveState').textContent = 'Есть несохранённые изменения'; }
  async function save() {
    config.username = $('#username').value.trim().replace(/^@/, '');
    config.joinCooldownMin = Number($('#joinCooldownMin').value) || 0;
    config.battleLengthMin = Number($('#battleLengthMin').value) || 6;
    config.autoReconnect = $('#autoReconnect').checked;
    config.tts = {
      enabled: $('#ttsEnabled').checked, mode: $('#ttsMode').value, command: $('#ttsCommand').value.trim(),
      lang: $('#ttsLang').value, userCooldownSec: Number($('#ttsUserCooldownSec').value) || 0,
      maxLen: Number($('#ttsMaxLen').value) || 150, volume: Number($('#ttsVolume').value), template: $('#ttsTemplate').value,
    };
    config.widgets = { topTitle: $('#topTitle').value, topCount: Number($('#topCount').value) || 5, chatMax: Number($('#chatMax').value) || 8 };
    const res = await api('/api/config', { method: 'PUT', body: config });
    config = res.config;
    dirty = false;
    $('#saveState').textContent = 'Сохранено ✓';
    setTimeout(() => { if (!dirty) $('#saveState').textContent = ''; }, 2000);
  }

  $('#addRule').onclick = () => { config.rules.unshift(newRule()); markDirty(); renderRules(); };
  $('#saveBtn').onclick = () => save().catch((e) => alert(e.message));
  for (const id of ['joinCooldownMin', 'battleLengthMin', 'autoReconnect']) $('#' + id).addEventListener('change', () => save());
  for (const id of ['ttsEnabled', 'ttsMode', 'ttsCommand', 'ttsLang', 'ttsUserCooldownSec', 'ttsMaxLen', 'ttsVolume', 'ttsTemplate']) {
    $('#' + id).addEventListener('change', () => { $('#ttsCommandBox').hidden = $('#ttsMode').value !== 'command'; save().catch((e) => alert(e.message)); });
  }
  let ttsAudio = null;
  $('#ttsTestBtn').onclick = async () => {
    const text = $('#ttsTest').value.trim();
    if (!text) return;
    ttsAudio?.pause();
    ttsAudio = new Audio(`/tts/${config.overlayKey}?l=${$('#ttsLang').value}&t=${encodeURIComponent(text)}`);
    ttsAudio.volume = Number($('#ttsVolume').value);
    ttsAudio.play().catch(() => {});
    api('/api/say', { method: 'POST', body: { text } }).catch((e) => alert(e.message));
  };
  addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
  addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });

  // ---------- Кнопки ----------
  $('#connectBtn').onclick = async () => {
    const username = $('#username').value.trim().replace(/^@/, '');
    if (!username) return $('#username').focus();
    await api('/api/connect', { method: 'POST', body: { username } });
  };
  $('#disconnectBtn').onclick = () => api('/api/disconnect', { method: 'POST' });
  $('#battleOn').onclick = () => api('/api/battle', { method: 'POST', body: { on: true } });
  $('#battleOff').onclick = () => api('/api/battle', { method: 'POST', body: { on: false } });
  $('#stopAll').onclick = () => api('/api/stop', { method: 'POST' });
  for (const b of $$('[data-test]')) b.onclick = async () => { if (dirty) await save(); api('/api/test', { method: 'POST', body: { event: JSON.parse(b.dataset.test) } }); };

  // Превью оверлея (масштабируем 1080×1920 под рамку)
  const frame = $('#preview');
  let previewMuted = true;
  function setPreview() {
    if (!config) return;
    frame.src = `/overlay/${config.overlayKey}?preview${previewMuted ? '&muted' : ''}`; $('#previewSound').textContent = previewMuted ? '🔇 Звук превью' : '🔊 Звук превью'; };
  $('#previewSound').onclick = () => { previewMuted = !previewMuted; setPreview(); };
  const fit = () => { const w = frame.parentElement.clientWidth; frame.style.transform = `scale(${w / 1080})`; };
  new ResizeObserver(fit).observe(frame.parentElement);
  setPreview();

  // ---------- WebSocket ----------
  let retry = 0;
  function connectWs() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=admin`);
    ws.onopen = () => { retry = 0; };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'status') renderStatus(msg.status);
      if (msg.type === 'log') addLog(msg.entry);
      if (msg.type === 'widgets') renderStats(msg.data);
    };
    ws.onclose = () => { renderStatus({ connected: false, lastError: 'Сервер программы не отвечает' }); setTimeout(connectWs, Math.min(10_000, 1000 * ++retry)); };
  }

  load().then(connectWs).catch((e) => alert('Не удалось загрузить: ' + e.message));
})();
