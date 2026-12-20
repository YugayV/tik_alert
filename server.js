// LIVE Alerts — показывает ваши видео в эфире TikTok LIVE: по кнопке, на вход, подарок или подписку.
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
const CONFIG_BACKUP = path.join(DATA_DIR, 'config.v1.backup.json');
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
const CONFIG_VERSION = 2;
const EVENTS = { manual: 'Кнопка', join: 'Вход зрителя', gift: 'Подарок', follow: 'Подписка' };
// Одна запись на каждый файл в media/: когда показывать и как
const baseVideo = { media: '', enabled: true, event: 'manual', users: '', giftName: '', minDiamonds: 0, cooldownSec: 3, text: '', volume: 0.8, duration: 0, chromakey: false };
const clamp = (v, min, max, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
function cleanVideo(v) {
  return {
    media: path.basename(String(v.media || '')),
    enabled: v.enabled !== false,
    event: Object.hasOwn(EVENTS, v.event) ? v.event : 'manual',
    users: String(v.users ?? '').slice(0, 500),
    giftName: String(v.giftName ?? '').slice(0, 100),
    minDiamonds: clamp(v.minDiamonds, 0, 1e6, 0),
    cooldownSec: clamp(v.cooldownSec, 0, 3600, 3),
    text: String(v.text ?? '').slice(0, 200),
    volume: clamp(v.volume, 0, 1, 0.8),
    duration: clamp(v.duration, 0, 600, 0),
    chromakey: Boolean(v.chromakey),
  };
}

function loadConfig() {
  let saved = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* повреждён: начинаем заново, копия сохраняется ниже */ }
    // Настройки прежней версии (правила, озвучка, виджеты) сохраняем рядом, ничего не теряем
    if (saved.version !== CONFIG_VERSION && !fs.existsSync(CONFIG_BACKUP)) fs.copyFileSync(CONFIG_FILE, CONFIG_BACKUP);
  }
  const old = (saved.rules || []).filter((r) => r.action?.type === 'video' && r.action.media)
    .map((r) => ({ ...r, ...r.action, event: r.battleOnly ? 'manual' : r.event }));
  const seen = new Set();
  return {
    version: CONFIG_VERSION,
    username: String(saved.username || ''),
    joinCooldownMin: clamp(saved.joinCooldownMin, 0, 1440, 10),
    overlayKey: saved.overlayKey || randomBytes(12).toString('hex'),
    sessionSecret: saved.sessionSecret || randomBytes(32).toString('hex'),
    videos: (saved.videos || old).map((v) => cleanVideo({ ...baseVideo, ...v })).filter((v) => v.media && !seen.has(v.media) && seen.add(v.media)),
  };
}
function saveConfig() {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);
}
let config = loadConfig();
saveConfig();

// Список видео = файлы в media/ (новые сверху) + их настройки
const isMedia = (f) => /\.(mp4|webm|mov|m4v|png|jpe?g|gif|webp|apng|avif)$/i.test(f);
function listVideos() {
  return fs.readdirSync(MEDIA_DIR).filter(isMedia).map((name) => {
    const st = fs.statSync(path.join(MEDIA_DIR, name));
    return { ...baseVideo, ...config.videos.find((v) => v.media === name), media: name, size: st.size, mtime: st.mtimeMs };
  }).sort((a, b) => b.mtime - a.mtime);
}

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

// Оверлей: доступ по секретному ключу в ссылке (для TikTok LIVE Studio / OBS)
const keyOk = (k) => typeof k === 'string' && k.length > 0 && safeEqual(k, config.overlayKey);
app.get('/overlay/:key', (req, res) => {
  if (!keyOk(req.params.key)) return res.status(404).send('Неверная ссылка оверлея');
  res.sendFile(path.join(ROOT, 'public', 'overlay.html'));
});
app.get('/overlay.js', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'overlay.js')));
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
const state = { connection: null, connected: false, connecting: false, wantConnected: false, lastError: '', reconnectTimer: null };
const lastFired = new Map();
const lastJoin = new Map();

function statusSnapshot() {
  let overlays = 0;
  for (const c of wss.clients) if (c.role === 'overlay' && !c.preview && c.readyState === 1) overlays++;
  return {
    connected: state.connected, connecting: state.connecting, wantConnected: state.wantConnected,
    lastError: state.lastError, username: config.username, overlays,
  };
}
const pushStatus = () => broadcast({ type: 'status', status: statusSnapshot() }, 'admin');

// ---------- Какое видео показать ----------
const fillTemplate = (text, ev) => String(text || '').replace(/\{(\w+)\}/g, (_, k) => (ev[k] ?? '').toString());
const norm = (s) => String(s || '').trim().replace(/^@/, '').toLowerCase();
const userList = (v) => v.users.split(',').map(norm).filter(Boolean);

function videoMatches(v, ev) {
  if (!v.enabled || v.event !== ev.type) return false;
  if (ev.type === 'join') {
    const users = userList(v);
    if (users.length && !users.includes(norm(ev.user))) return false;
  }
  if (ev.type === 'gift') {
    if (v.giftName.trim() && norm(v.giftName) !== norm(ev.giftName)) return false;
    if (v.minDiamonds > (ev.diamonds || 0)) return false;
  }
  return true;
}
// Важнее более точное условие: ник → название подарка → больше 💎. Среди равных — случайное видео.
const rank = (v) => (v.event === 'join' && userList(v).length ? 1e8 : 0)
  + (v.event === 'gift' ? (v.giftName.trim() ? 1e7 : 0) + v.minDiamonds : 0);

function handleEvent(ev) {
  const now = Date.now();
  if (ev.type === 'join') {
    const key = ev.userId || ev.user;
    if (now - (lastJoin.get(key) || 0) < config.joinCooldownMin * 60_000) return;
    if (lastJoin.size > 20_000) lastJoin.clear();
    lastJoin.set(key, now);
  }
  const found = listVideos().filter((v) => videoMatches(v, ev));
  if (!found.length) {
    if (ev.type === 'gift') log(`🎁 ${ev.nickname}: ${ev.giftName} (${ev.diamonds} 💎) — видео не назначено`, 'muted');
    return;
  }
  const best = Math.max(...found.map(rank));
  const ready = found.filter((v) => rank(v) === best && now - (lastFired.get(v.media) || 0) >= v.cooldownSec * 1000);
  if (!ready.length) return;
  const video = ready[Math.floor(Math.random() * ready.length)];
  lastFired.set(video.media, now);
  playVideo(video, ev);
}

function playVideo(v, ev) {
  const action = { text: fillTemplate(v.text, ev), volume: v.volume, duration: v.duration, chromakey: v.chromakey, media: `/media/${encodeURIComponent(v.media)}` };
  broadcast({ type: 'play', action, event: { type: ev.type, avatar: ev.avatar } }, 'overlay');
  log(`▶ ${v.media} — ${EVENTS[ev.type]}${ev.nickname ? ': ' + ev.nickname : ''}`, 'play');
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
  conn.on(WebcastEvent.STREAM_END, () => { log('Трансляция завершена', 'warn'); state.connected = false; pushStatus(); });
  conn.on('disconnected', () => {
    state.connected = false;
    pushStatus();
    if (state.wantConnected) scheduleReconnect();
  });
  conn.on('error', (e) => {
    const msg = e?.message || e?.info || e?.exception?.message || (typeof e === 'object' ? JSON.stringify(e).slice(0, 200) : String(e));
    log(`Ошибка соединения: ${msg}`, 'error');
  });

  try {
    const st = await conn.connect();
    state.connected = true;
    log(`Подключено к @${username} (комната ${st?.roomId ?? '?'})`, 'ok');
  } catch (e) {
    const raw = e?.message || String(e);
    const offline = /illegal secret key|isn't online|UserOffline|retrieve Room ID/i.test(raw) || e?.name === 'UserOfflineError';
    state.lastError = offline ? 'Эфир сейчас не идёт' : raw;
    if (offline) log(`@${username} сейчас не в эфире. Начните эфир, и программа подключится сама.`, 'warn');
    else log(`Не удалось подключиться: ${raw}`, 'error');
    if (state.wantConnected) scheduleReconnect();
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
  fileFilter: (_req, file, cb) => cb(null, isMedia(Buffer.from(file.originalname, 'latin1').toString('utf8'))),
});

app.get('/api/state', (_req, res) => res.json({
  username: config.username, overlayKey: config.overlayKey, videos: listVideos(),
  status: statusSnapshot(), logs: logBuffer, auth: Boolean(ADMIN_PASSWORD),
}));

app.post('/api/overlay-key', (_req, res) => {
  config.overlayKey = randomBytes(12).toString('hex');
  saveConfig();
  for (const c of wss.clients) if (c.role !== 'admin') c.close(4401, 'key changed');
  log('Создана новая ссылка оверлея — старые ссылки больше не работают', 'warn');
  res.json({ ok: true, overlayKey: config.overlayKey });
});

app.get('/api/videos', (_req, res) => res.json(listVideos()));
app.post('/api/videos', upload.array('files', 20), (req, res) => {
  const files = (req.files || []).map((f) => f.filename);
  for (const f of files) log(`Загружено: ${f}`, 'ok');
  if (!files.length) return res.status(400).json({ error: 'Подходят видео MP4, WebM, MOV и картинки GIF, PNG, JPG' });
  res.json({ ok: true, files });
});
const findVideo = (req, res, next) => {
  req.video = listVideos().find((v) => v.media === req.params.name);
  return req.video ? next() : res.status(404).json({ error: 'Видео не найдено' });
};
app.put('/api/videos/:name', findVideo, (req, res) => {
  const video = cleanVideo({ ...req.video, ...req.body, media: req.video.media });
  config.videos = [...config.videos.filter((v) => v.media !== video.media), video];
  saveConfig();
  res.json({ ok: true, video });
});
app.delete('/api/videos/:name', findVideo, (req, res) => {
  fs.unlinkSync(path.join(MEDIA_DIR, req.video.media));
  config.videos = config.videos.filter((v) => v.media !== req.video.media);
  saveConfig();
  res.json({ ok: true });
});
app.post('/api/videos/:name/play', findVideo, (req, res) => {
  playVideo(req.video, { type: 'manual', nickname: 'Зритель', user: 'viewer', giftName: 'Rose', count: 1, diamonds: 1 });
  res.json({ ok: true });
});

app.post('/api/connect', (req, res) => {
  if (req.body?.username !== undefined) { config.username = String(req.body.username).trim().replace(/^@/, ''); saveConfig(); }
  connectTikTok().catch((e) => { state.lastError = e.message; state.connecting = false; log(e.message, 'error'); pushStatus(); });
  res.json({ ok: true });
});
app.post('/api/disconnect', async (_req, res) => { await disconnectTikTok(true); log('Отключено'); res.json({ ok: true }); });
app.post('/api/stop', (_req, res) => { broadcast({ type: 'stop' }, 'overlay'); res.json({ ok: true }); });

app.use((err, _req, res, _next) => {
  const big = err.code === 'LIMIT_FILE_SIZE';
  log(big ? 'Файл больше 300 МБ, сожмите видео' : `Ошибка: ${err.message}`, 'error');
  res.status(big ? 413 : 500).json({ error: big ? 'Файл больше 300 МБ, сожмите видео' : err.message });
});

server.listen(PORT, () => {
  console.log(`\n  LIVE Alerts запущен на порту ${PORT}${ADMIN_PASSWORD ? ' (вход по паролю)' : ' (локальный режим, без пароля)'}`);
  if (!IS_CLOUD) console.log(`  Панель: http://localhost:${PORT}\n`);
  console.log(`  Файлы хранятся в: ${STORAGE}\n`);
  if (config.username) {
    log(`Автоподключение к @${config.username}…`);
    connectTikTok().catch((e) => log(e.message, 'error'));
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await disconnectTikTok(false); process.exit(0); });
