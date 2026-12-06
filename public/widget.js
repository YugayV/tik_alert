// Виджеты эфира: /widget/<ключ>/goal | top | chat
(() => {
  const [, , key, name] = location.pathname.split('/');
  const params = new URLSearchParams(location.search);
  if (params.has('preview')) document.body.classList.add('preview');
  const root = document.getElementById('root');
  const METRIC_UNITS = { likes: '❤️', diamonds: '💎', follows: '➕', shares: '↗️', gifts: '🎁', joins: '👋' };
  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const avatar = (src) => {
    if (!src) return el('div', 'ph');
    const i = el('img'); i.src = src; i.referrerPolicy = 'no-referrer'; i.onerror = () => i.replaceWith(el('div', 'ph'));
    return i;
  };

  // ----- Цель -----
  const goalNodes = new Map();
  function renderGoals(data) {
    let goals = data.goals || [];
    if (params.has('id')) goals = goals.filter((g) => g.id === params.get('id'));
    else if (params.has('i')) goals = goals.slice(Number(params.get('i')), Number(params.get('i')) + 1);
    const ids = new Set(goals.map((g) => g.id));
    for (const [id, n] of goalNodes) if (!ids.has(id)) { n.root.remove(); goalNodes.delete(id); }
    for (const g of goals) {
      let n = goalNodes.get(g.id);
      if (!n) {
        n = { root: el('div', 'goal'), title: el('span'), num: el('span', 'num'), fill: el('div', 'fill'), pct: el('div', 'pct') };
        const head = el('div', 'goal-head'); head.append(n.title, n.num);
        const bar = el('div', 'bar'); bar.append(n.fill, n.pct);
        n.root.append(head, bar);
        root.append(n.root);
        goalNodes.set(g.id, n);
      }
      const cur = data.metrics?.[g.metric] || 0;
      const target = Math.max(1, Number(g.target) || 1);
      const p = Math.min(100, (cur / target) * 100);
      n.title.textContent = g.title;
      n.num.textContent = `${fmt(cur)} / ${fmt(target)} ${METRIC_UNITS[g.metric] || ''}`;
      n.fill.style.width = p + '%';
      n.pct.textContent = Math.floor(p) + '%';
      const done = cur >= target;
      if (done && !n.root.classList.contains('done')) n.root.classList.add('done');
      if (!done) n.root.classList.remove('done');
    }
    if (!goals.length) root.replaceChildren(el('div', 'empty', 'Цели не настроены'));
  }

  // ----- Топ -----
  function renderTop(data) {
    const s = data.settings || {};
    const count = Number(params.get('n')) || s.topCount || 5;
    const box = el('div', 'top');
    box.append(el('h3', '', s.topTitle || 'Топ дарителей'));
    const list = (data.top || []).slice(0, count);
    if (!list.length) box.append(el('div', 'empty', 'Пока нет подарков'));
    list.forEach((t, i) => {
      const row = el('div', 'row');
      row.append(el('div', 'place', ['🥇', '🥈', '🥉'][i] || String(i + 1)), avatar(t.avatar), el('div', 'nick', t.nickname || t.user), el('div', 'val', `${fmt(t.diamonds)} 💎`));
      box.append(row);
    });
    root.replaceChildren(box);
  }

  // ----- Чат -----
  const shown = new Set();
  let chatBox = null;
  function renderChat(data) {
    const max = Number(params.get('n')) || data.settings?.chatMax || 8;
    if (!chatBox) { chatBox = el('div', 'chat'); root.replaceChildren(chatBox); }
    for (const m of data.chat || []) {
      if (shown.has(m.id)) continue;
      shown.add(m.id);
      const row = el('div', 'msg');
      const text = el('span'); text.append(el('b', '', m.nickname), document.createTextNode(m.comment));
      row.append(avatar(m.avatar), text);
      chatBox.append(row);
    }
    if (!data.chat?.length) { chatBox.replaceChildren(); shown.clear(); }
    while (chatBox.children.length > max) chatBox.firstChild.remove();
  }

  const render = { goal: renderGoals, top: renderTop, chat: renderChat }[name];

  let retry = 0;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=widget&key=${encodeURIComponent(key)}`);
    ws.onopen = () => { retry = 0; };
    ws.onmessage = (e) => { const msg = JSON.parse(e.data); if (msg.type === 'widgets') render(msg.data); };
    ws.onclose = (e) => {
      if (e.code === 4401) { root.innerHTML = '<div id="err">Ссылка устарела. Скопируйте новую в панели.</div>'; }
      setTimeout(connect, Math.min(10_000, 1000 * ++retry));
    };
  }
  connect();
})();
