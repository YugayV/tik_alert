// LIVE Alerts — видео на вход, бонусные анимации на подарки и батлы, виджеты для TikTok LIVE.
// Локально: npm start → http://localhost:3939
// В облаке (Railway): задайте ADMIN_PASSWORD и подключите Volume — см. README.md
import express from 'express';
import multer from 'multer';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// Railway сам задаёт RAILWAY_VOLUME_MOUNT_PATH, когда к сервису подключён Volume
const STORAGE = process.env.STORAGE_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || ROOT;
const DATA_DIR = path.join(STORAGE, 'data');
const MEDIA_DIR = path.join(STORAGE, 'media');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PORT = Number(process.env.PORT) || 3939;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SIGN_API_KEY = process.env.SIGN_API_KEY || process.env.EULER_API_KEY || '';
const IS_CLOUD = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.CLOUD);

if (IS_CLOUD && !ADMIN_PASSWORD) {
  console.error('\n  ✖ Задайте переменную ADMIN_PASSWORD (Railway → Variables). Без пароля панель была бы открыта всем.\n');
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ---------- Конфиг ----------
const baseAction = { type: 'animation', animation: 'banner', media: '', text: '', volume: 0.8, duration: 4, chromakey: false, tts: '' };
const baseRule = { enabled: true, users: '', giftName: '', keyword: '', minDiamonds: 0, battleOnly: false, cooldownSec: 0 };
const DEFAULT_CONFIG = {
  username: '',
  autoReconnect: true,
  battleLengthMin: 6,
  joinCooldownMin: 10,
  overlayKey: randomBytes(12).toString('hex'),
  sessionSecret: randomBytes(32).toString('hex'),
  goals: [
    { id: randomUUID(), title: 'Цель по лайкам', metric: 'likes', target: 10000 },
    { id: randomUUID(), title: 'Цель по алмазам', metric: 'diamonds', target: 1000 },
  ],
  widgets: { chatMax: 8, topCount: 5, topTitle: 'Топ дарителей' },
  // Озвучка сообщений чата голосом
  tts: { enabled: false, mode: 'all', command: '!г', template: '{nickname} пишет: {comment}', maxLen: 150, volume: 0.9, lang: 'ru', userCooldownSec: 10 },
  rules: [
    { ...baseRule, id: randomUUID(), name: 'Вход любого зрителя', event: 'join', cooldownSec: 3, action: { ...baseAction, text: 'Добро пожаловать, {nickname}!' } },
    { ...baseRule, id: randomUUID(), name: 'Подарок от 100 💎 в батле', event: 'gift', minDiamonds: 100, battleOnly: true, action: { ...baseAction, animation: 'fireworks', text: '{nickname} — {giftName} x{count}!', tts: 'Спасибо, {nickname}, за {giftName}!', duration: 5 } },
    { ...baseRule, id: randomUUID(), name: 'Команда !салют в чате', event: 'chat', keyword: '!салют', cooldownSec: 30, action: { ...baseAction, animation: 'fireworks', text: '{nickname} запускает салют!' } },
    { ...baseRule, id: randomUUID(), name: 'Старт батла', event: 'battle_start', action: { ...baseAction, animation: 'shake', text: 'БАТЛ НАЧАЛСЯ! ⚔️' } },
    { ...baseRule, id: randomUUID(), name: 'Победа в батле', event: 'battle_win', action: { ...baseAction, animation: 'confetti', text: 'ПОБЕДА! 🏆 Спасибо всем!', duration: 6 } },
  ],
};

function loadConfig() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* первый запуск */ }
  const cfg = { ...structuredClone(DEFAULT_CONFIG), ...saved };
  cfg.widgets = { ...DEFAULT_CONFIG.widgets, ...(saved.widgets || {}) };
  cfg.tts = { ...DEFAULT_CONFIG.tts, ...(saved.tts || {}) };
  cfg.rules = cfg.rules.map((r) => ({ ...baseRule, ...r, action: { ...baseAction, ...r.action } }));
  return cfg;
}
function saveConfig() {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);
}
let config = loadConfig();
saveConfig();
const publicConfig = () => {
  const { sessionSecret, ...rest } = config;
  return rest;
};

// ---------- Вход по паролю ----------
const SESSION_COOKIE = 'la_session';
const SESSION_DAYS = 30;
function sign(value) { return createHmac('sha256', config.sessionSecret).update(value).digest('hex'); }
function makeSession() {
  const exp = Date.now() + SESSION_DAYS * 86400_000;
  const payload = `admin.${exp}`;
  return `${payload}.${sign(payload)}`;
}
function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((p) => p.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
function isAuthed(req) {
  if (!ADMIN_PASSWORD) return true; // локальный режим без пароля
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return false;
  const i = token.lastIndexOf('.');
  const payload = token.slice(0, i), sig = token.slice(i + 1);
  const good = sign(payload);
  if (sig.length !== good.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false;
  return Number(payload.split('.')[1]) > Date.now();
}
function safeEqual(a, b) {
  const ha = createHmac('sha256', 'cmp').update(String(a)).digest();
  const hb = createHmac('sha256', 'cmp').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}
const loginAttempts = new Map(); // ip -> { n, until }

// ---------- HTTP + WebSocket ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.get('/login', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'login.html')));
app.post('/login', (req, res) => {
  const ip = req.ip;
  const a = loginAttempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return res.redirect('/login?e=wait');
  if (!ADMIN_PASSWORD || safeEqual(req.body?.password || '', ADMIN_PASSWORD)) {
    loginAttempts.delete(ip);
    res.cookie(SESSION_COOKIE, makeSession(), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 86400_000 });
    return res.redirect('/');
  }
  a.n++;
  if (a.n >= 5) { a.until = Date.now() + 5 * 60_000; a.n = 0; }
  loginAttempts.set(ip, a);
  res.redirect('/login?e=bad');
});
app.post('/logout', (_req, res) => { res.clearCookie(SESSION_COOKIE); res.redirect('/login'); });

// Оверлеи и виджеты: доступ по секретному ключу в ссылке (для TikTok LIVE Studio / OBS)
const keyOk = (k) => typeof k === 'string' && k.length > 0 && safeEqual(k, config.overlayKey);
app.get('/overlay/:key', (req, res) => {
  if (!keyOk(req.params.key)) return res.status(404).send('Неверная ссылка оверлея');
  res.sendFile(path.join(ROOT, 'public', 'overlay.html'));
});
app.get('/widget/:key/:name', (req, res) => {
  if (!keyOk(req.params.key)) return res.status(404).send('Неверная ссылка виджета');
  if (!['goal', 'top', 'chat'].includes(req.params.name)) return res.status(404).send('Нет такого виджета');
  res.sendFile(path.join(ROOT, 'public', 'widget.html'));
});
// Голос для озвучки: текст превращается в MP3 через Google Translate (бесплатно, без ключа)
const TTS_LANGS = ['ru', 'uk', 'kk', 'uz', 'en'];
const ttsCache = new Map();
function ttsChunks(text, max = 180) {
  const words = text.split(/\s+/).filter(Boolean);
  const out = [];
  let cur = '';
  for (let w of words) {
    while (w.length > max) { out.push(w.slice(0, max)); w = w.slice(max); }
    if ((cur + ' ' + w).trim().length > max) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) out.push(cur);
  return out;
}
async function synthesize(text, lang) {
  const id = lang + '|' + text;
  if (ttsCache.has(id)) return ttsCache.get(id);
  const parts = [];
  for (const chunk of ttsChunks(text)) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&q=${encodeURIComponent(chunk)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('TTS HTTP ' + r.status);
    parts.push(Buffer.from(await r.arrayBuffer()));
  }
  const mp3 = Buffer.concat(parts);
  ttsCache.set(id, mp3);
  if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value);
  return mp3;
}
app.get('/tts/:key', async (req, res) => {
  if (!keyOk(req.params.key)) return res.status(404).end();
  const text = String(req.query.t || '').trim().slice(0, 400);
  const lang = TTS_LANGS.includes(req.query.l) ? req.query.l : (config.tts?.lang || 'ru');
  if (!text) return res.status(400).end();
  try {
    const mp3 = await synthesize(text, lang);
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=3600' }).send(mp3);
  } catch (e) {
    log(`Озвучка не удалась: ${e.message}`, 'warn');
    res.status(502).end();
  }
});
app.get('/overlay.js', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'overlay.js')));
app.get('/widget.js', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'widget.js')));
// Медиа нужны оверлею, поэтому открыты по ссылке (имена файлов знает только владелец)
app.use('/media', express.static(MEDIA_DIR, { maxAge: '1h' }));

// Всё остальное — только после входа
app.use((req, res, next) => {
  if (isAuthed(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Нужно войти' });
  res.redirect('/login');
});
app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html' }));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(msg, role) {
  const raw = JSON.stringify(msg);
  for (const c of wss.clients) {
    if (c.readyState === 1 && (!role || c.role === role)) c.send(raw);
  }
}
wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const role = q.get('role') || 'overlay';
  if (role === 'admin' ? !isAuthed(req) : !keyOk(q.get('key') || '')) {
    ws.close(4401, 'unauthorized');
    return;
  }
  ws.role = role;
  ws.preview = q.has('preview'); // предпросмотр в панели не считается оверлеем эфира
  ws.send(JSON.stringify({ type: 'widgets', data: widgetSnapshot() }));
  if (role === 'admin') ws.send(JSON.stringify({ type: 'status', status: statusSnapshot() }));
  pushStatus();
  ws.on('close', pushStatus);
});
// Пинг, чтобы прокси Railway не рвал «тихие» соединения
setInterval(() => { for (const c of wss.clients) if (c.readyState === 1) c.ping(); }, 25_000);

const logBuffer = [];
function log(text, kind = 'info') {
  const entry = { t: Date.now(), text, kind };
  logBuffer.push(entry);
  if (logBuffer.length > 200) logBuffer.shift();
  broadcast({ type: 'log', entry }, 'admin');
  console.log(`[${kind}] ${text}`);
}

// ---------- Состояние трансляции ----------
const state = {
  connection: null, connected: false, connecting: false, wantConnected: false, lastError: '',
  ownerId: '', inBattle: false, battleTimer: null, battleScores: {}, reconnectTimer: null,
};
const lastFired = new Map();
const lastJoin = new Map();

// Статистика эфира для виджетов
const stats = { likes: 0, diamonds: 0, follows: 0, shares: 0, gifts: 0, joins: 0, top: new Map(), chat: [] };
function resetStats() {
  Object.assign(stats, { likes: 0, diamonds: 0, follows: 0, shares: 0, gifts: 0, joins: 0, top: new Map(), chat: [] });
  pushWidgets();
}
function widgetSnapshot() {
  const top = [...stats.top.values()].sort((a, b) => b.diamonds - a.diamonds).slice(0, 20);
  const metrics = { likes: stats.likes, diamonds: stats.diamonds, follows: stats.follows, shares: stats.shares, gifts: stats.gifts, joins: stats.joins };
  return { metrics, goals: config.goals, top, chat: stats.chat, settings: config.widgets };
}
let widgetTimer = null;
function pushWidgets() { // не чаще 4 раз в секунду
  if (widgetTimer) return;
  widgetTimer = setTimeout(() => { widgetTimer = null; broadcast({ type: 'widgets', data: widgetSnapshot() }); }, 250);
}

function statusSnapshot() {
  let overlays = 0;
  for (const c of wss.clients) if (c.role === 'overlay' && !c.preview && c.readyState === 1) overlays++;
  return {
    connected: state.connected, connecting: state.connecting, wantConnected: state.wantConnected,
    lastError: state.lastError, inBattle: state.inBattle, username: config.username, overlays,
  };
}
const pushStatus = () => broadcast({ type: 'status', status: statusSnapshot() }, 'admin');

function setBattle(on) {
  clearTimeout(state.battleTimer);
  state.inBattle = on;
  if (on) {
    state.battleTimer = setTimeout(() => { state.inBattle = false; log('Батл завершён по таймеру'); pushStatus(); },
      Math.max(1, Number(config.battleLengthMin) || 6) * 60_000);
  } else {
    state.battleScores = {};
  }
  pushStatus();
}

// ---------- Правила ----------
const EVENT_LABELS = {
  join: 'Вход зрителя', gift: 'Подарок', chat: 'Сообщение в чате', follow: 'Подписка', share: 'Репост', like: 'Лайки',
  battle_start: 'Старт батла', battle_end: 'Конец батла', battle_win: 'Победа в батле', battle_lose: 'Поражение в батле',
};
const fillTemplate = (text, ev) => String(text || '').replace(/\{(\w+)\}/g, (_, k) => (ev[k] ?? '').toString());

function ruleMatches(rule, ev) {
  if (!rule.enabled || rule.event !== ev.type) return false;
  if (rule.battleOnly && !state.inBattle) return false;
  const users = String(rule.users || '').split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
  if (users.length && !users.includes(String(ev.user || '').toLowerCase())) return false;
  if (ev.type === 'gift') {
    if (rule.giftName && String(rule.giftName).trim().toLowerCase() !== String(ev.giftName || '').toLowerCase()) return false;
    if ((Number(rule.minDiamonds) || 0) > (ev.diamonds || 0)) return false;
  }
  if (ev.type === 'like' && (Number(rule.minDiamonds) || 0) > (ev.count || 0)) return false;
  if (ev.type === 'chat') {
    const kw = String(rule.keyword || '').trim().toLowerCase();
    if (kw && !String(ev.comment || '').toLowerCase().includes(kw)) return false;
  }
  return true;
}

function trackStats(ev) {
  if (ev.type === 'like') stats.likes += ev.count || 1;
  else if (ev.type === 'follow') stats.follows++;
  else if (ev.type === 'share') stats.shares++;
  else if (ev.type === 'join') stats.joins++;
  else if (ev.type === 'gift') {
    stats.gifts += ev.count || 1;
    stats.diamonds += ev.diamonds || 0;
    const key = ev.userId || ev.user || ev.nickname;
    const t = stats.top.get(key) || { user: ev.user, nickname: ev.nickname, avatar: ev.avatar, diamonds: 0 };
    t.diamonds += ev.diamonds || 0;
    t.nickname = ev.nickname || t.nickname;
    t.avatar = ev.avatar || t.avatar;
    stats.top.set(key, t);
  } else if (ev.type === 'chat') {
    stats.chat.push({ id: randomUUID(), nickname: ev.nickname, avatar: ev.avatar, comment: ev.comment });
    if (stats.chat.length > 30) stats.chat.shift();
  } else return;
  pushWidgets();
}

// Озвучка чата: читает сообщения зрителей голосом на оверлее
const lastSpoken = new Map();
const cleanForSpeech = (s) => String(s || '').replace(/https?:\/\/\S+|www\.\S+/gi, 'ссылка').replace(/(.)\1{4,}/g, '$1$1$1').replace(/\s+/g, ' ').trim();
function speakChat(ev, { bypassCooldown = false } = {}) {
  const t = config.tts || {};
  if (!t.enabled) return;
  let comment = String(ev.comment || '').trim();
  const cmd = String(t.command || '').trim().toLowerCase();
  if (t.mode === 'command') {
    if (!cmd || !comment.toLowerCase().startsWith(cmd)) return;
    comment = comment.slice(cmd.length).trim();
  } else if (comment.startsWith('!')) return; // команды (!салют и т.п.) не читаем
  comment = cleanForSpeech(comment).slice(0, Math.max(10, Number(t.maxLen) || 150));
  if (!comment) return;
  const key = ev.userId || ev.user || ev.nickname;
  const now = Date.now();
  if (!bypassCooldown && now - (lastSpoken.get(key) || 0) < (Number(t.userCooldownSec) || 0) * 1000) return;
  lastSpoken.set(key, now);
  if (lastSpoken.size > 5000) lastSpoken.clear();
  const text = fillTemplate(t.template || '{comment}', { ...ev, comment, nickname: cleanForSpeech(ev.nickname) });
  broadcast({ type: 'say', text, volume: Number(t.volume ?? 0.9), lang: t.lang }, 'overlay');
}

// Правило выше в списке важнее: срабатывает первое подходящее.
function handleEvent(ev, { bypassCooldown = false } = {}) {
  trackStats(ev);
  if (ev.type === 'chat') speakChat(ev, { bypassCooldown });
  if (ev.type === 'join' && !bypassCooldown) {
    const key = ev.userId || ev.user;
    if (Date.now() - (lastJoin.get(key) || 0) < (Number(config.joinCooldownMin) || 0) * 60_000) return;
    lastJoin.set(key, Date.now());
  }
  const rule = config.rules.find((r) => ruleMatches(r, ev));
  if (!rule) {
    if (!['like', 'join', 'chat'].includes(ev.type)) log(`${EVENT_LABELS[ev.type] || ev.type}${ev.nickname ? ': ' + ev.nickname : ''} — нет подходящего правила`, 'muted');
    return;
  }
  const now = Date.now();
  if (!bypassCooldown && now - (lastFired.get(rule.id) || 0) < (Number(rule.cooldownSec) || 0) * 1000) return;
  lastFired.set(rule.id, now);
  playAction(rule.action, ev, rule.name);
}

function playAction(action, ev, ruleName) {
  const tts = cleanForSpeech(fillTemplate(action.tts, { ...ev, nickname: cleanForSpeech(ev.nickname) }));
  const payload = { ...action, tts, lang: config.tts?.lang || 'ru', text: fillTemplate(action.text, ev), media: action.media ? `/media/${encodeURIComponent(action.media)}` : '' };
  broadcast({ type: 'play', action: payload, event: ev }, 'overlay');
  log(`▶ ${ruleName}: ${payload.text || action.media || action.animation}`, 'play');
}

// ---------- Подключение к TikTok ----------
const pick = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');
function userInfo(d) {
  const u = d?.user || d || {};
  const pic = u.profilePicture?.url?.[0] || u.profilePicture?.urls?.[0] || u.avatarThumb?.urlList?.[0] || u.avatarThumb?.url?.[0] || '';
  return {
    user: pick(u.uniqueId, u.displayId, d?.uniqueId, '') + '',
    nickname: pick(u.nickname, u.nickName, d?.nickname, u.uniqueId, 'Гость') + '',
    userId: pick(u.userId, u.id, u.idStr, d?.userId, '') + '',
    avatar: pick(pic, d?.profilePictureUrl, ''),
  };
}

function finishBattle(reason) {
  if (!state.inBattle) return;
  const scores = state.battleScores;
  const mine = state.ownerId ? scores[state.ownerId] : undefined;
  let result = 'unknown';
  if (mine !== undefined && Object.keys(scores).length > 1) {
    const best = Math.max(...Object.entries(scores).filter(([k]) => k !== state.ownerId).map(([, v]) => v));
    result = mine > best ? 'win' : mine < best ? 'lose' : 'draw';
  }
  setBattle(false);
  log(`Батл завершён (${reason}), результат: ${result}`);
  handleEvent({ type: 'battle_end', result, user: '', nickname: '' });
  if (result === 'win') handleEvent({ type: 'battle_win', user: '', nickname: '' });
  if (result === 'lose') handleEvent({ type: 'battle_lose', user: '', nickname: '' });
}

async function connectTikTok() {
  const username = String(config.username || '').trim().replace(/^@/, '');
  if (!username) throw new Error('Укажите ваш TikTok ник');
  await disconnectTikTok(false);
  state.wantConnected = true;
  state.connecting = true;
  state.lastError = '';
  pushStatus();

  const { TikTokLiveConnection, WebcastEvent } = await import('tiktok-live-connector');
  const conn = new TikTokLiveConnection(username, { enableExtendedGiftInfo: false, ...(SIGN_API_KEY ? { signApiKey: SIGN_API_KEY } : {}) });
  state.connection = conn;

  conn.on(WebcastEvent.MEMBER, (d) => handleEvent({ type: 'join', ...userInfo(d) }));
  conn.on(WebcastEvent.CHAT, (d) => handleEvent({ type: 'chat', ...userInfo(d), comment: String(d.comment || '') }));

  conn.on(WebcastEvent.GIFT, (d) => {
    const g = d.giftDetails || {};
    const ext = d.extendedGiftInfo || {};
    const giftType = Number(pick(g.giftType, g.type, ext.type, 0));
    if (giftType === 1 && !d.repeatEnd) return; // серия подарков ещё идёт — ждём финала
    const count = Number(d.repeatCount) || 1;
    const per = Number(pick(g.diamondCount, ext.diamond_count, ext.diamondCount, 0)) || 0;
    handleEvent({ type: 'gift', ...userInfo(d), giftName: pick(g.giftName, g.name, ext.name, `#${d.giftId}`) + '', giftId: d.giftId, count, diamonds: per * count });
  });

  conn.on(WebcastEvent.FOLLOW, (d) => handleEvent({ type: 'follow', ...userInfo(d) }));
  conn.on(WebcastEvent.SHARE, (d) => handleEvent({ type: 'share', ...userInfo(d) }));
  conn.on(WebcastEvent.LIKE, (d) => handleEvent({ type: 'like', ...userInfo(d), count: Number(d.likeCount) || 1 }));

  conn.on(WebcastEvent.LINK_MIC_BATTLE, (d) => {
    const action = Number(d.action);
    if (action === 5 || action === 6) return finishBattle('TikTok');
    if (state.inBattle) return;
    const names = Object.values(d.anchorInfo || {}).map((i) => i?.user?.nickName || i?.user?.nickname || i?.user?.displayId).filter(Boolean);
    setBattle(true);
    log(`Батл начался${names.length ? ': ' + names.join(' VS ') : ''}`);
    handleEvent({ type: 'battle_start', user: '', nickname: names.join(' VS '), opponents: names.join(' VS ') });
  });

  conn.on(WebcastEvent.LINK_MIC_ARMIES, (d) => {
    const scores = {};
    for (const [id, army] of Object.entries(d.battleItems || {})) scores[id] = Number(army?.hostscore ?? army?.hostScore ?? army?.points ?? 0);
    if (Object.keys(scores).length) state.battleScores = scores;
    if (Number(d.battleStatus) === 2) return finishBattle('TikTok');
    if (!state.inBattle && Number(d.battleStatus) === 1) setBattle(true);
  });

  conn.on(WebcastEvent.STREAM_END, () => { log('Трансляция завершена', 'warn'); state.connected = false; pushStatus(); });
  conn.on('disconnected', () => {
    state.connected = false;
    pushStatus();
    if (state.wantConnected && config.autoReconnect) scheduleReconnect();
  });
  conn.on('error', (e) => {
    const msg = e?.message || e?.info || e?.exception?.message || (typeof e === 'object' ? JSON.stringify(e).slice(0, 200) : String(e));
    log(`Ошибка соединения: ${msg}`, 'error');
  });

  try {
    const st = await conn.connect();
    const info = st?.roomInfo || conn.roomInfo || {};
    state.ownerId = String(pick(info?.owner?.id_str, info?.owner?.id, info?.data?.owner?.id_str, info?.owner_user_id, '') || '');
    state.connected = true;
    log(`Подключено к @${username} (комната ${st?.roomId ?? '?'})`, 'ok');
  } catch (e) {
    const raw = e?.message || String(e);
    const offline = /illegal secret key|isn't online|UserOffline|retrieve Room ID/i.test(raw) || e?.name === 'UserOfflineError';
    state.lastError = offline ? 'Эфир сейчас не идёт' : raw;
    if (offline) log(`@${username} сейчас не в эфире. Начните эфир, и программа подключится сама.`, 'warn');
    else log(`Не удалось подключиться: ${raw}`, 'error');
    if (state.wantConnected && config.autoReconnect) scheduleReconnect();
  } finally {
    state.connecting = false;
    pushStatus();
  }
}

function scheduleReconnect() {
  clearTimeout(state.reconnectTimer);
  log('Повторная попытка подключения через 30 сек…', 'muted');
  state.reconnectTimer = setTimeout(() => { if (state.wantConnected) connectTikTok().catch((e) => log(e.message, 'error')); }, 30_000);
}

async function disconnectTikTok(userInitiated = true) {
  clearTimeout(state.reconnectTimer);
  if (userInitiated) state.wantConnected = false;
  const conn = state.connection;
  state.connection = null;
  state.connected = false;
  if (conn) {
    conn.removeAllListeners?.();
    try { await conn.disconnect(); } catch { /* уже закрыто */ }
  }
  pushStatus();
}

// ---------- API ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: MEDIA_DIR,
    filename: (_req, file, cb) => {
      const orig = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const ext = path.extname(orig).toLowerCase().replace(/[^.a-z0-9]/g, '');
      const base = path.basename(orig, path.extname(orig)).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'file';
      let name = base + ext;
      for (let i = 2; fs.existsSync(path.join(MEDIA_DIR, name)); i++) name = `${base}_${i}${ext}`;
      cb(null, name);
    },
  }),
  limits: { fileSize: 300 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^(video|image|audio)\//.test(file.mimetype)),
});

app.get('/api/state', (_req, res) => res.json({
  config: publicConfig(), status: statusSnapshot(), logs: logBuffer, events: EVENT_LABELS,
  widgets: widgetSnapshot(), auth: Boolean(ADMIN_PASSWORD), cloud: IS_CLOUD,
}));

app.put('/api/config', (req, res) => {
  const b = req.body || {};
  config = {
    ...config,
    username: String(b.username ?? config.username).trim().replace(/^@/, ''),
    autoReconnect: Boolean(b.autoReconnect ?? config.autoReconnect),
    battleLengthMin: Number(b.battleLengthMin ?? config.battleLengthMin),
    joinCooldownMin: Number(b.joinCooldownMin ?? config.joinCooldownMin),
    rules: Array.isArray(b.rules) ? b.rules.map((r) => ({ ...baseRule, ...r, id: r.id || randomUUID(), action: { ...baseAction, ...r.action } })) : config.rules,
    goals: Array.isArray(b.goals) ? b.goals.map((g) => ({ id: g.id || randomUUID(), title: String(g.title || ''), metric: String(g.metric || 'likes'), target: Number(g.target) || 1 })) : config.goals,
    widgets: b.widgets ? { ...config.widgets, ...b.widgets } : config.widgets,
    tts: b.tts ? {
      enabled: Boolean(b.tts.enabled),
      mode: b.tts.mode === 'command' ? 'command' : 'all',
      command: String(b.tts.command ?? '').trim().slice(0, 20),
      template: String(b.tts.template ?? '{comment}').slice(0, 200),
      maxLen: Math.min(300, Math.max(10, Number(b.tts.maxLen) || 150)),
      volume: Math.min(1, Math.max(0, Number(b.tts.volume ?? 0.9))),
      lang: TTS_LANGS.includes(b.tts.lang) ? b.tts.lang : 'ru',
      userCooldownSec: Math.max(0, Number(b.tts.userCooldownSec) || 0),
    } : config.tts,
  };
  saveConfig();
  pushStatus();
  pushWidgets();
  res.json({ ok: true, config: publicConfig() });
});

app.post('/api/overlay-key', (_req, res) => {
  config.overlayKey = randomBytes(12).toString('hex');
  saveConfig();
  for (const c of wss.clients) if (c.role !== 'admin') c.close(4401, 'key changed');
  log('Создана новая ссылка оверлея — старые ссылки больше не работают', 'warn');
  res.json({ ok: true, overlayKey: config.overlayKey });
});

app.get('/api/media', (_req, res) => {
  const files = fs.readdirSync(MEDIA_DIR).filter((f) => !f.startsWith('.')).map((f) => {
    const st = fs.statSync(path.join(MEDIA_DIR, f));
    return { name: f, size: st.size, mtime: st.mtimeMs };
  }).sort((a, b) => b.mtime - a.mtime);
  res.json(files);
});
app.post('/api/media', upload.array('files', 20), (req, res) => {
  for (const f of req.files || []) log(`Загружен файл ${f.filename}`, 'ok');
  res.json({ ok: true, files: (req.files || []).map((f) => f.filename) });
});
app.delete('/api/media/:name', (req, res) => {
  const p = path.join(MEDIA_DIR, path.basename(req.params.name));
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'not found' });
  fs.unlinkSync(p);
  res.json({ ok: true });
});

app.post('/api/connect', (req, res) => {
  if (req.body?.username !== undefined) { config.username = String(req.body.username).trim().replace(/^@/, ''); saveConfig(); }
  connectTikTok().catch((e) => { state.lastError = e.message; state.connecting = false; log(e.message, 'error'); pushStatus(); });
  res.json({ ok: true });
});
app.post('/api/disconnect', async (_req, res) => { await disconnectTikTok(true); log('Отключено'); res.json({ ok: true }); });
app.post('/api/battle', (req, res) => {
  const on = Boolean(req.body?.on);
  setBattle(on);
  log(on ? 'Батл включён вручную' : 'Батл выключен вручную');
  res.json({ ok: true });
});
app.post('/api/stats/reset', (_req, res) => { resetStats(); log('Счётчики виджетов сброшены'); res.json({ ok: true }); });

app.post('/api/test', (req, res) => {
  const { ruleId, event } = req.body || {};
  const fake = { user: 'test_user', nickname: 'Тестовый зритель', giftName: 'Роза', count: 5, diamonds: 5, comment: 'Привет!', opponents: 'Вы VS Соперник' };
  if (ruleId) {
    const rule = config.rules.find((r) => r.id === ruleId);
    if (!rule) return res.status(404).json({ error: 'rule not found' });
    playAction(rule.action, { ...fake, ...event }, rule.name + ' (тест)');
    return res.json({ ok: true });
  }
  if (event?.type) {
    log(`Тест события: ${EVENT_LABELS[event.type] || event.type}`, 'muted');
    if (event.type === 'battle_start') setBattle(true);
    handleEvent({ ...fake, userId: 'test-' + Math.random(), ...event }, { bypassCooldown: true });
    return res.json({ ok: true });
  }
  res.status(400).json({ error: 'ruleId or event required' });
});
app.post('/api/say', (req, res) => {
  const text = cleanForSpeech(req.body?.text).slice(0, 300);
  if (!text) return res.status(400).json({ error: 'Пустой текст' });
  broadcast({ type: 'say', text, volume: Number(config.tts?.volume ?? 0.9), lang: config.tts?.lang }, 'overlay');
  log(`🔊 Озвучка (тест): ${text}`, 'play');
  res.json({ ok: true });
});
app.post('/api/stop', (_req, res) => { broadcast({ type: 'stop' }, 'overlay'); res.json({ ok: true }); });

server.listen(PORT, () => {
  console.log(`\n  LIVE Alerts запущен на порту ${PORT}${ADMIN_PASSWORD ? ' (вход по паролю)' : ' (локальный режим, без пароля)'}`);
  if (!IS_CLOUD) console.log(`  Панель: http://localhost:${PORT}\n`);
  console.log(`  Файлы хранятся в: ${STORAGE}\n`);
  if (config.username && config.autoReconnect) {
    log(`Автоподключение к @${config.username}…`);
    connectTikTok().catch((e) => log(e.message, 'error'));
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await disconnectTikTok(false); process.exit(0); });
