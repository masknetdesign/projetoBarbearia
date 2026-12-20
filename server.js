'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const booking = require('./lib/booking');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const db = store.load();
const sessions = new Map();
const loginAttempts = new Map();
const SESSION_TTL = 12 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------ utilidades HTTP ------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new HttpError(413, 'Requisição muito grande.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'JSON inválido.'));
        }
        resolve(parsed);
      } catch (_) {
        reject(new HttpError(400, 'JSON inválido.'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'Erro ao ler requisição.')));
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch (_) { return sendJson(res, 400, { error: 'Caminho inválido.' }); }
  const filePath = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    return sendJson(res, 403, { error: 'Acesso negado.' });
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Página não encontrada.');
    }
    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === '.html';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=0, must-revalidate',
      'Service-Worker-Allowed': '/'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------ autenticação ------------------------------ */

function publicSettings() {
  const { adminPasswordHash, ...rest } = db.settings;
  return rest;
}

function issueToken() {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { expiresAt: Date.now() + SESSION_TTL });
  return token;
}

function requireAdmin(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const session = token && sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    throw new HttpError(401, 'Sessão expirada. Faça login novamente.');
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return token;
}

/* ------------------------------ validações ------------------------------ */

function parseServiceInput(body) {
  const name = booking.cleanText(body.name, 80);
  const description = booking.cleanText(body.description, 240);
  const price = Number(body.price);
  const duration = Number(body.duration);
  const active = body.active === undefined ? true : Boolean(body.active);
  if (name.length < 2) throw new HttpError(400, 'Nome do serviço deve ter ao menos 2 caracteres.');
  if (!Number.isFinite(price) || price < 0 || price > 99999) throw new HttpError(400, 'Preço inválido.');
  if (!Number.isInteger(duration) || duration < 10 || duration > 480) throw new HttpError(400, 'Duração deve ser um número inteiro entre 10 e 480 minutos.');
  return { name, description, price: Math.round(price * 100) / 100, duration, active };
}

function parseBarberInput(body) {
  const name = booking.cleanText(body.name, 80);
  const specialty = booking.cleanText(body.specialty, 100);
  const bio = booking.cleanText(body.bio, 300);
  const workDays = Array.isArray(body.workDays)
    ? [...new Set(body.workDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    : [];
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : '#c8963e';
  const active = body.active === undefined ? true : Boolean(body.active);
  if (name.length < 2) throw new HttpError(400, 'Nome do profissional deve ter ao menos 2 caracteres.');
  if (workDays.length === 0) throw new HttpError(400, 'Selecione ao menos um dia de trabalho.');
  return { name, specialty, bio, workDays, color, active };
}

function parseSettingsInput(body) {
  const slotInterval = Number(body.slotInterval);
  if (![15, 20, 30, 45, 60].includes(slotInterval)) throw new HttpError(400, 'Intervalo entre horários inválido.');
  if (!Array.isArray(body.hours) || body.hours.length !== 7) throw new HttpError(400, 'Horários de funcionamento inválidos.');
  const hours = body.hours.map((h, i) => {
    if (h && h.closed) return { closed: true, open: '09:00', close: '18:00' };
    const open = String(h && h.open || '');
    const close = String(h && h.close || '');
    const o = booking.timeToMinutes(open);
    const c = booking.timeToMinutes(close);
    if (Number.isNaN(o) || Number.isNaN(c) || o >= c) throw new HttpError(400, `Horário inválido em ${booking.WEEKDAYS[i]}.`);
    const item = { open, close, closed: false };
    if (h && h.break) {
      const [bs, be] = String(h.break).split('-').map(booking.timeToMinutes);
      if (!Number.isNaN(bs) && !Number.isNaN(be) && bs < be && bs >= o && be <= c) item.break = `${String(h.break).split('-')[0]}-${String(h.break).split('-')[1]}`;
    }
    return item;
  });
  const shopName = booking.cleanText(body.shopName, 80);
  if (shopName.length < 2) throw new HttpError(400, 'Nome da barbearia inválido.');
  return {
    shopName,
    tagline: booking.cleanText(body.tagline, 140),
    address: booking.cleanText(body.address, 160),
    phone: booking.cleanText(body.phone, 30),
    whatsapp: booking.digitsOnly(body.whatsapp).slice(0, 15),
    instagram: booking.cleanText(body.instagram, 60),
    slotInterval,
    hours
  };
}

/* ------------------------------ estatísticas ------------------------------ */

function overviewPayload() {
  const today = booking.todayStr();
  const active = db.appointments.filter((a) => a.status !== 'cancelled');
  const todayApts = active.filter((a) => a.date === today);
  const completed = db.appointments.filter((a) => a.status === 'completed');
  return {
    today,
    settings: publicSettings(),
    services: db.services,
    barbers: db.barbers,
    appointments: db.appointments,
    stats: {
      todayCount: todayApts.length,
      todayRevenue: todayApts.reduce((sum, a) => sum + Number(a.price || 0), 0),
      upcoming: db.appointments.filter((a) => a.status === 'scheduled' && a.date >= today).length,
      completedCount: completed.length,
      completedRevenue: completed.reduce((sum, a) => sum + Number(a.price || 0), 0),
      cancelledCount: db.appointments.filter((a) => a.status === 'cancelled').length,
      totalCount: db.appointments.length
    }
  };
}

/* ------------------------------ rotas públicas ------------------------------ */

function createPublicAppointment(body) {
  const service = db.services.find((s) => s.id === body.serviceId && s.active);
  if (!service) throw new HttpError(400, 'Serviço indisponível. Escolha outro serviço.');
  const barber = db.barbers.find((b) => b.id === body.barberId && b.active);
  if (!barber) throw new HttpError(400, 'Profissional indisponível. Escolha outro profissional.');

  const date = String(body.date || '');
  const time = String(body.time || '');
  if (!booking.isValidDateStr(date)) throw new HttpError(400, 'Data inválida.');
  if (booking.timeToMinutes(time) === undefined || Number.isNaN(booking.timeToMinutes(time))) {
    throw new HttpError(400, 'Horário inválido.');
  }

  const customerName = booking.cleanText(body.customerName, 80);
  const customerPhone = booking.cleanText(body.customerPhone, 20);
  const notes = booking.cleanText(body.notes, 300);
  if (customerName.length < 2) throw new HttpError(400, 'Informe seu nome completo.');
  if (!booking.isValidPhone(customerPhone)) throw new HttpError(400, 'Informe um telefone/WhatsApp válido com DDD.');

  // Recalcula a disponibilidade no momento da gravação para evitar dois agendamentos no mesmo horário.
  const availability = booking.getAvailability(db, { date, serviceId: service.id, barberId: barber.id });
  if (!availability.ok) throw new HttpError(400, availability.error);
  if (availability.closed) {
    const reasons = {
      past: 'Não é possível agendar em uma data passada.',
      far: 'Agendamentos são permitidos com até 90 dias de antecedência.',
      closed: 'A barbearia está fechada nesta data.',
      barber_off: 'O profissional não atende nesta data.'
    };
    throw new HttpError(400, reasons[availability.reason] || 'Data indisponível.');
  }
  if (!availability.slots.includes(time)) {
    throw new HttpError(409, 'Esse horário acabou de ser ocupado ou não está disponível. Escolha outro horário.');
  }

  let code = store.newCode();
  for (let i = 0; i < 20 && db.appointments.some((a) => a.code === code); i++) code = store.newCode();

  const appointment = {
    id: store.newId('apt'),
    code,
    serviceId: service.id,
    barberId: barber.id,
    serviceName: service.name,
    barberName: barber.name,
    date,
    time,
    duration: service.duration,
    price: service.price,
    customerName,
    customerPhone,
    notes,
    status: 'scheduled',
    createdAt: new Date().toISOString()
  };
  db.appointments.push(appointment);
  store.save(db);
  return appointment;
}

function publicAppointment(a) {
  return {
    code: a.code,
    serviceId: a.serviceId,
    barberId: a.barberId,
    serviceName: a.serviceName,
    barberName: a.barberName,
    date: a.date,
    time: a.time,
    duration: a.duration,
    price: a.price,
    customerName: a.customerName,
    customerPhone: a.customerPhone,
    notes: a.notes,
    status: a.status,
    createdAt: a.createdAt
  };
}

/* ------------------------------ rotas admin ------------------------------ */

function updateAppointment(id, body) {
  const apt = db.appointments.find((a) => a.id === id);
  if (!apt) throw new HttpError(404, 'Agendamento não encontrado.');
  const nextStatus = body.status === undefined ? apt.status : String(body.status);
  if (!['scheduled', 'completed', 'cancelled', 'no_show'].includes(nextStatus)) {
    throw new HttpError(400, 'Status inválido.');
  }
  const nextDate = body.date === undefined ? apt.date : String(body.date);
  const nextTime = body.time === undefined ? apt.time : String(body.time);
  if (!booking.isValidDateStr(nextDate)) throw new HttpError(400, 'Data inválida.');
  if (Number.isNaN(booking.timeToMinutes(nextTime))) throw new HttpError(400, 'Horário inválido.');

  const changedSlot = nextDate !== apt.date || nextTime !== apt.time;
  if (changedSlot || (nextStatus !== 'cancelled' && apt.status === 'cancelled')) {
    const dow = booking.dayOfWeek(nextDate);
    const hours = db.settings.hours[dow];
    const barber = db.barbers.find((b) => b.id === apt.barberId);
    if (!hours || hours.closed) throw new HttpError(400, 'A barbearia está fechada nessa data.');
    if (barber && !barber.workDays.includes(dow)) throw new HttpError(400, 'O profissional não atende nesse dia.');
    const start = booking.timeToMinutes(nextTime);
    const duration = Number(apt.duration) || 30;
    if (start < booking.timeToMinutes(hours.open) || start + duration > booking.timeToMinutes(hours.close)) {
      throw new HttpError(400, 'Horário fora do expediente.');
    }
    const conflict = booking.findConflict(db, { barberId: apt.barberId, date: nextDate, time: nextTime, duration, ignoreId: apt.id });
    if (conflict) throw new HttpError(409, 'Conflito com outro agendamento desse profissional.');
  }

  apt.status = nextStatus;
  apt.date = nextDate;
  apt.time = nextTime;
  apt.updatedAt = new Date().toISOString();
  store.save(db);
  return apt;
}

/* ------------------------------ servidor ------------------------------ */

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
    return res.end();
  }

  // ---- públicas ----
  if (method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, {
      settings: publicSettings(),
      services: db.services.filter((s) => s.active),
      barbers: db.barbers.filter((b) => b.active)
    });
  }

  if (method === 'GET' && pathname === '/api/availability') {
    const result = booking.getAvailability(db, {
      date: searchParams.get('date') || '',
      serviceId: searchParams.get('serviceId') || '',
      barberId: searchParams.get('barberId') || ''
    });
    if (!result.ok) throw new HttpError(400, result.error);
    return sendJson(res, 200, result);
  }

  if (method === 'POST' && pathname === '/api/appointments') {
    const body = await readBody(req);
    const appointment = createPublicAppointment(body);
    return sendJson(res, 201, { appointment: publicAppointment(appointment), message: 'Agendamento confirmado!' });
  }

  if (method === 'POST' && pathname === '/api/appointments/lookup') {
    const body = await readBody(req);
    const code = booking.cleanText(body.code, 20).toUpperCase();
    const rawPhone = booking.digitsOnly(body.phone).slice(0, 13);
    if (!code && rawPhone.length < 10) throw new HttpError(400, 'Informe o código do agendamento ou seu telefone com DDD.');
    const phoneDigits = (rawPhone.length >= 12 && rawPhone.startsWith('55')) ? rawPhone.slice(2) : rawPhone;
    let found = db.appointments;
    if (code) found = found.filter((a) => a.code === code);
    if (phoneDigits) {
      found = found.filter((a) => {
        const stored = booking.digitsOnly(a.customerPhone);
        return stored === phoneDigits || stored.endsWith(phoneDigits) || phoneDigits.endsWith(stored);
      });
    }
    const sorted = [...found].sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    return sendJson(res, 200, { appointments: sorted.slice(0, 50).map(publicAppointment) });
  }

  if (method === 'POST' && pathname === '/api/appointments/cancel') {
    const body = await readBody(req);
    const code = booking.cleanText(body.code, 20).toUpperCase();
    if (!code) throw new HttpError(400, 'Informe o código do agendamento.');
    const apt = db.appointments.find((a) => a.code === code);
    if (!apt) throw new HttpError(404, 'Agendamento não encontrado.');
    if (body.phone && booking.digitsOnly(body.phone).slice(-11) !== booking.digitsOnly(apt.customerPhone).slice(-11)) {
      throw new HttpError(403, 'Telefone não confere com o agendamento.');
    }
    if (apt.status === 'cancelled') throw new HttpError(400, 'Este agendamento já foi cancelado.');
    if (apt.status === 'completed') throw new HttpError(400, 'Atendimento já concluído não pode ser cancelado.');
    apt.status = 'cancelled';
    apt.cancelledAt = new Date().toISOString();
    apt.cancelledBy = 'cliente';
    store.save(db);
    return sendJson(res, 200, { appointment: publicAppointment(apt), message: 'Agendamento cancelado.' });
  }

  // ---- login ----
  if (method === 'POST' && pathname === '/api/admin/login') {
    const ip = req.socket.remoteAddress || 'local';
    const attempt = loginAttempts.get(ip);
    if (attempt && attempt.until > Date.now()) {
      const secs = Math.ceil((attempt.until - Date.now()) / 1000);
      throw new HttpError(429, `Muitas tentativas. Tente novamente em ${secs} segundos.`);
    }
    const body = await readBody(req);
    if (!store.verifyPassword(body.password || '', db.settings.adminPasswordHash)) {
      const fails = (attempt && attempt.until <= Date.now() ? 0 : (attempt ? attempt.fails : 0)) + 1;
      loginAttempts.set(ip, fails >= 5 ? { fails: 0, until: Date.now() + 5 * 60 * 1000 } : { fails, until: 0 });
      throw new HttpError(401, 'Senha incorreta.');
    }
    loginAttempts.delete(ip);
    const token = issueToken();
    return sendJson(res, 200, { token, expiresAt: Date.now() + SESSION_TTL });
  }

  // ---- admin autenticado ----
  if (pathname.startsWith('/api/admin/')) {
    const token = requireAdmin(req);

    if (method === 'POST' && pathname === '/api/admin/logout') {
      sessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/admin/overview') {
      return sendJson(res, 200, overviewPayload());
    }

    if (method === 'POST' && pathname === '/api/admin/password') {
      const body = await readBody(req);
      if (!store.verifyPassword(body.currentPassword || '', db.settings.adminPasswordHash)) {
        throw new HttpError(400, 'Senha atual incorreta.');
      }
      if (typeof body.newPassword !== 'string' || body.newPassword.length < 6) {
        throw new HttpError(400, 'A nova senha deve ter ao menos 6 caracteres.');
      }
      db.settings.adminPasswordHash = store.hashPassword(body.newPassword);
      store.save(db);
      for (const t of sessions.keys()) if (t !== token) sessions.delete(t);
      return sendJson(res, 200, { ok: true, message: 'Senha alterada com sucesso.' });
    }

    let m;
    if ((m = pathname.match(/^\/api\/admin\/appointments\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      if (method === 'PATCH') {
        const body = await readBody(req);
        const apt = updateAppointment(id, body);
        return sendJson(res, 200, { appointment: apt });
      }
      if (method === 'DELETE') {
        const idx = db.appointments.findIndex((a) => a.id === id);
        if (idx === -1) throw new HttpError(404, 'Agendamento não encontrado.');
        const [removed] = db.appointments.splice(idx, 1);
        store.save(db);
        return sendJson(res, 200, { removed: removed.id });
      }
    }

    if (pathname === '/api/admin/services') {
      if (method === 'GET') return sendJson(res, 200, { services: db.services });
      if (method === 'POST') {
        const input = parseServiceInput(await readBody(req));
        const service = { id: store.newId('svc'), ...input };
        db.services.push(service);
        store.save(db);
        return sendJson(res, 201, { service });
      }
    }

    if ((m = pathname.match(/^\/api\/admin\/services\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      const idx = db.services.findIndex((s) => s.id === id);
      if (idx === -1) throw new HttpError(404, 'Serviço não encontrado.');
      if (method === 'PUT') {
        const input = parseServiceInput(await readBody(req));
        db.services[idx] = { ...db.services[idx], ...input };
        store.save(db);
        return sendJson(res, 200, { service: db.services[idx] });
      }
      if (method === 'DELETE') {
        const [removed] = db.services.splice(idx, 1);
        store.save(db);
        return sendJson(res, 200, { removed: removed.id });
      }
    }

    if (pathname === '/api/admin/barbers') {
      if (method === 'GET') return sendJson(res, 200, { barbers: db.barbers });
      if (method === 'POST') {
        const input = parseBarberInput(await readBody(req));
        const barber = { id: store.newId('bar'), ...input };
        db.barbers.push(barber);
        store.save(db);
        return sendJson(res, 201, { barber });
      }
    }

    if ((m = pathname.match(/^\/api\/admin\/barbers\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      const idx = db.barbers.findIndex((b) => b.id === id);
      if (idx === -1) throw new HttpError(404, 'Profissional não encontrado.');
      if (method === 'PUT') {
        const input = parseBarberInput(await readBody(req));
        db.barbers[idx] = { ...db.barbers[idx], ...input };
        store.save(db);
        return sendJson(res, 200, { barber: db.barbers[idx] });
      }
      if (method === 'DELETE') {
        const [removed] = db.barbers.splice(idx, 1);
        store.save(db);
        return sendJson(res, 200, { removed: removed.id });
      }
    }

    if (method === 'PUT' && pathname === '/api/admin/settings') {
      const input = parseSettingsInput(await readBody(req));
      db.settings = { ...db.settings, ...input };
      store.save(db);
      return sendJson(res, 200, { settings: publicSettings() });
    }
  }

  throw new HttpError(404, 'Rota não encontrada.');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (_) {
    return sendJson(res, 400, { error: 'URL inválida.' });
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (err) {
      if (err instanceof HttpError) {
        if (!res.headersSent) sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[erro interno]', err);
        if (!res.headersSent) sendJson(res, 500, { error: 'Erro interno do servidor.' });
      }
    }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }
  return serveStatic(req, res, url.pathname);
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`\n💈 Projeto Barbearia rodando em http://localhost:${PORT}`);
    console.log(`   Painel administrativo: http://localhost:${PORT}/admin`);
    if (fs.existsSync(store.DATA_FILE)) {
      console.log(`   Dados em: ${store.DATA_FILE}`);
    }
    console.log('   Pressione Ctrl+C para parar.\n');
  });
}

module.exports = { server };
