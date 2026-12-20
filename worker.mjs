// Barbearia — API em Cloudflare Worker + Durable Object.
// Substitui o server.js. Os arquivos estáticos (pasta docs/) são servidos pelo próprio Cloudflare.
//
// Dados: ficam no armazenamento do Durable Object (persistente, não some em reinício).
//   chave "core"      -> configurações, serviços e profissionais
//   chaves "apt:<id>" -> um agendamento por chave
//   chaves "sess:..." -> sessões do painel admin
//
// Senha do painel: secret ADMIN_PASSWORD (configurado no painel do Cloudflare).
// Fuso horário: variável TIMEZONE (padrão America/Sao_Paulo).

const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const SESSION_TTL = 12 * 60 * 60 * 1000;
const DEFAULT_TZ = 'America/Sao_Paulo';
const enc = new TextEncoder();
let TZ = DEFAULT_TZ;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------ utilidades ------------------------------ */

const pad = (n) => String(n).padStart(2, '0');

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function randomHex(bytes) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

function newId(prefix) {
  return `${prefix}_${randomHex(6)}`;
}

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 caracteres
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let code = '';
  for (const b of bytes) code += alphabet[b & 31];
  return code;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

async function pbkdf2(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt);
  return `pbkdf2:${toHex(salt)}:${toHex(hash)}`;
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') return false;
  const expected = fromHex(parts[2]);
  const actual = await pbkdf2(password, fromHex(parts[1]));
  return timingSafeEqual(expected, actual);
}

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > 1024 * 1024) throw new HttpError(413, 'Requisição muito grande.');
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, 'JSON inválido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'JSON inválido.');
  return parsed;
}

/* ------------------------------ datas e horários ------------------------------ */

function toDateStr(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseDateStr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

function addDays(dateStr, days) {
  const d = parseDateStr(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return toDateStr(d);
}

function dayOfWeek(dateStr) {
  return parseDateStr(dateStr).getUTCDay();
}

function zonedNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const p = {};
  for (const x of parts) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const todayStr = () => zonedNow().date;
const nowMinutes = () => zonedNow().minutes;

function isValidDateStr(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return false;
  const d = parseDateStr(dateStr);
  return !Number.isNaN(d.getTime()) && toDateStr(d) === dateStr;
}

function timeToMinutes(time) {
  if (!/^\d{2}:\d{2}$/.test(String(time))) return NaN;
  const [h, m] = time.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return NaN;
  return h * 60 + m;
}

function minutesToTime(total) {
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

function cleanText(value, max = 200) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

function isValidPhone(value) {
  const digits = digitsOnly(value);
  return digits.length >= 10 && digits.length <= 13;
}

function overlaps(startA, durA, startB, durB) {
  return startA < startB + durB && startB < startA + durA;
}

function findConflict(db, { barberId, date, time, duration, ignoreId = null }) {
  const start = timeToMinutes(time);
  if (Number.isNaN(start)) return { error: 'Horário inválido.' };
  const existing = db.appointments.find((a) => (
    a.id !== ignoreId &&
    a.barberId === barberId &&
    a.date === date &&
    a.status !== 'cancelled' &&
    overlaps(start, duration, timeToMinutes(a.time), Number(a.duration) || 30)
  ));
  return existing ? { conflict: existing } : null;
}

function getAvailability(db, { date, serviceId, barberId }) {
  if (!isValidDateStr(date)) return { ok: false, error: 'Data inválida.' };
  const service = db.services.find((s) => s.id === serviceId && s.active);
  if (!service) return { ok: false, error: 'Serviço não encontrado.' };
  const barber = db.barbers.find((b) => b.id === barberId && b.active);
  if (!barber) return { ok: false, error: 'Profissional não encontrado.' };

  const today = todayStr();
  if (date < today) return { ok: true, date, weekday: dayOfWeek(date), closed: true, reason: 'past', slots: [] };
  if (date > addDays(today, 90)) return { ok: true, date, weekday: dayOfWeek(date), closed: true, reason: 'far', slots: [] };

  const dow = dayOfWeek(date);
  const hours = db.settings.hours[dow];
  if (!hours || hours.closed) return { ok: true, date, weekday: dow, closed: true, reason: 'closed', slots: [] };
  if (!barber.workDays.includes(dow)) return { ok: true, date, weekday: dow, closed: true, reason: 'barber_off', slots: [] };

  const open = timeToMinutes(hours.open);
  const close = timeToMinutes(hours.close);
  const duration = Number(service.duration);
  const interval = Number(db.settings.slotInterval) || 30;
  if (Number.isNaN(open) || Number.isNaN(close) || duration <= 0) {
    return { ok: true, date, weekday: dow, closed: true, reason: 'closed', slots: [] };
  }

  const busy = db.appointments
    .filter((a) => a.barberId === barberId && a.date === date && a.status !== 'cancelled')
    .map((a) => ({ start: timeToMinutes(a.time), duration: Number(a.duration) || 30 }));

  const earliest = date === today ? nowMinutes() + 15 : -1;
  const slots = [];
  for (let t = open; t + duration <= close; t += interval) {
    if (t < earliest) continue;
    if (hours.break && overlaps(t, duration, ...hours.break.split('-').map(timeToMinutes))) continue;
    if (!busy.some((b) => overlaps(t, duration, b.start, b.duration))) slots.push(minutesToTime(t));
  }

  return {
    ok: true, date, weekday: dow, weekdayName: WEEKDAYS[dow], closed: false,
    open: hours.open, close: hours.close, duration, slots
  };
}

/* ------------------------------ dados iniciais ------------------------------ */

function seed() {
  const hours = [
    { open: '09:00', close: '18:00', closed: true },   // domingo
    { open: '09:00', close: '19:00', closed: false },  // segunda
    { open: '09:00', close: '19:00', closed: false },  // terça
    { open: '09:00', close: '19:00', closed: false },  // quarta
    { open: '09:00', close: '19:00', closed: false },  // quinta
    { open: '09:00', close: '20:00', closed: false },  // sexta
    { open: '08:00', close: '17:00', closed: false }   // sábado
  ];
  const services = [
    { id: 'svc_corte', name: 'Corte Clássico', description: 'Tesoura e máquina com acabamento na navalha.', price: 45, duration: 30, active: true },
    { id: 'svc_degrade', name: 'Corte Degradê', description: 'Degradê moderno desenhado sob medida.', price: 50, duration: 30, active: true },
    { id: 'svc_corte_barba', name: 'Corte + Barba', description: 'Combo completo: corte e barba com toalha quente.', price: 80, duration: 60, active: true },
    { id: 'svc_barba', name: 'Barba Terapia', description: 'Modelagem, toalha quente e hidratação da barba.', price: 40, duration: 30, active: true },
    { id: 'svc_infantil', name: 'Corte Infantil', description: 'Atendimento com paciência e carinho para os pequenos.', price: 35, duration: 30, active: true },
    { id: 'svc_platinado', name: 'Platinado / Coloração', description: 'Descoloração e tonalização com produtos premium.', price: 180, duration: 90, active: true }
  ];
  const barbers = [
    { id: 'bar_rafael', name: 'Rafael Souza', specialty: 'Cortes clássicos e degradê', bio: '12 anos de experiência e mão firme na tesoura.', workDays: [1, 2, 3, 4, 5, 6], active: true, color: '#c8963e' },
    { id: 'bar_marcos', name: 'Marcos Lima', specialty: 'Barba e navalha', bio: 'Especialista em barbearia tradicional e toalha quente.', workDays: [1, 2, 3, 4, 5, 6], active: true, color: '#8a6a4a' },
    { id: 'bar_bruno', name: 'Bruno Alves', specialty: 'Degradê e coloração', bio: 'Apaixonado por visagismo e cores.', workDays: [2, 3, 4, 5, 6], active: true, color: '#4f6d7a' }
  ];
  const settings = {
    shopName: 'Barbearia Navalha de Ouro',
    tagline: 'Tradição, estilo e cuidado em cada corte.',
    address: 'Rua das Tesouras, 123 - Centro',
    phone: '(11) 99999-0000',
    whatsapp: '5511999990000',
    instagram: '@barbearianavalhadeouro',
    slotInterval: 30,
    hours,
    adminPasswordHash: ''
  };
  return { version: 1, settings, services, barbers };
}

/* ------------------------------ validações ------------------------------ */

function parseServiceInput(body) {
  const name = cleanText(body.name, 80);
  const description = cleanText(body.description, 240);
  const price = Number(body.price);
  const duration = Number(body.duration);
  const active = body.active === undefined ? true : Boolean(body.active);
  if (name.length < 2) throw new HttpError(400, 'Nome do serviço deve ter ao menos 2 caracteres.');
  if (!Number.isFinite(price) || price < 0 || price > 99999) throw new HttpError(400, 'Preço inválido.');
  if (!Number.isInteger(duration) || duration < 10 || duration > 480) throw new HttpError(400, 'Duração deve ser um número inteiro entre 10 e 480 minutos.');
  return { name, description, price: Math.round(price * 100) / 100, duration, active };
}

function parseBarberInput(body) {
  const name = cleanText(body.name, 80);
  const specialty = cleanText(body.specialty, 100);
  const bio = cleanText(body.bio, 300);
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
    const open = String((h && h.open) || '');
    const close = String((h && h.close) || '');
    const o = timeToMinutes(open);
    const c = timeToMinutes(close);
    if (Number.isNaN(o) || Number.isNaN(c) || o >= c) throw new HttpError(400, `Horário inválido em ${WEEKDAYS[i]}.`);
    const item = { open, close, closed: false };
    if (h && h.break) {
      const [bs, be] = String(h.break).split('-').map(timeToMinutes);
      if (!Number.isNaN(bs) && !Number.isNaN(be) && bs < be && bs >= o && be <= c) {
        item.break = `${String(h.break).split('-')[0]}-${String(h.break).split('-')[1]}`;
      }
    }
    return item;
  });
  const shopName = cleanText(body.shopName, 80);
  if (shopName.length < 2) throw new HttpError(400, 'Nome da barbearia inválido.');
  return {
    shopName,
    tagline: cleanText(body.tagline, 140),
    address: cleanText(body.address, 160),
    phone: cleanText(body.phone, 30),
    whatsapp: digitsOnly(body.whatsapp).slice(0, 15),
    instagram: cleanText(body.instagram, 60),
    slotInterval,
    hours
  };
}

function publicAppointment(a) {
  return {
    code: a.code, serviceId: a.serviceId, barberId: a.barberId, serviceName: a.serviceName,
    barberName: a.barberName, date: a.date, time: a.time, duration: a.duration, price: a.price,
    customerName: a.customerName, customerPhone: a.customerPhone, notes: a.notes,
    status: a.status, createdAt: a.createdAt
  };
}

/* ------------------------------ aplicação ------------------------------ */

export class App {
  constructor(storage, env) {
    this.storage = storage;
    this.env = env || {};
    this.db = null;
    this.ready = null;
    TZ = this.env.TIMEZONE || DEFAULT_TZ;
  }

  load() {
    if (!this.ready) {
      this.ready = this._load().catch((err) => { this.ready = null; throw err; });
    }
    return this.ready;
  }

  async _load() {
    let core = await this.storage.get('core');
    if (!core) {
      core = seed();
      await this.storage.put('core', core);
    }
    const apts = await this.storage.list({ prefix: 'apt:' });
    this.db = { ...core, appointments: [...apts.values()] };
    return this.db;
  }

  async saveCore() {
    const { version, settings, services, barbers } = this.db;
    await this.storage.put('core', { version, settings, services, barbers });
  }

  saveApt(a) { return this.storage.put(`apt:${a.id}`, a); }
  deleteApt(id) { return this.storage.delete(`apt:${id}`); }

  publicSettings() {
    const { adminPasswordHash, ...rest } = this.db.settings;
    return rest;
  }

  /* ---- sessões ---- */

  async issueToken() {
    const token = randomHex(24);
    await this.storage.put(`sess:${token}`, { expiresAt: Date.now() + SESSION_TTL });
    return token;
  }

  async requireAdmin(request) {
    const header = request.headers.get('Authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const valid = /^[0-9a-f]{48}$/.test(token);
    const session = valid ? await this.storage.get(`sess:${token}`) : null;
    if (!session || session.expiresAt < Date.now()) {
      if (valid) await this.storage.delete(`sess:${token}`);
      throw new HttpError(401, 'Sessão expirada. Faça login novamente.');
    }
    await this.storage.put(`sess:${token}`, { expiresAt: Date.now() + SESSION_TTL });
    return token;
  }

  async checkAdminPassword(password) {
    const pwd = String(password || '');
    const hash = this.db.settings.adminPasswordHash;
    if (hash && await verifyPassword(pwd, hash)) return true;
    // Senha mestra (secret ADMIN_PASSWORD): permite recuperar o acesso se a senha do painel for esquecida.
    const master = this.env.ADMIN_PASSWORD;
    if (master && timingSafeEqual(enc.encode(pwd), enc.encode(String(master)))) return true;
    return false;
  }

  /* ---- estatísticas ---- */

  overviewPayload() {
    const db = this.db;
    const today = todayStr();
    const active = db.appointments.filter((a) => a.status !== 'cancelled');
    const todayApts = active.filter((a) => a.date === today);
    const completed = db.appointments.filter((a) => a.status === 'completed');
    return {
      today,
      settings: this.publicSettings(),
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

  /* ---- agendamentos ---- */

  async createPublicAppointment(body) {
    const db = this.db;
    const service = db.services.find((s) => s.id === body.serviceId && s.active);
    if (!service) throw new HttpError(400, 'Serviço indisponível. Escolha outro serviço.');
    const barber = db.barbers.find((b) => b.id === body.barberId && b.active);
    if (!barber) throw new HttpError(400, 'Profissional indisponível. Escolha outro profissional.');

    const date = String(body.date || '');
    const time = String(body.time || '');
    if (!isValidDateStr(date)) throw new HttpError(400, 'Data inválida.');
    if (Number.isNaN(timeToMinutes(time))) throw new HttpError(400, 'Horário inválido.');

    const customerName = cleanText(body.customerName, 80);
    const customerPhone = cleanText(body.customerPhone, 20);
    const notes = cleanText(body.notes, 300);
    if (customerName.length < 2) throw new HttpError(400, 'Informe seu nome completo.');
    if (!isValidPhone(customerPhone)) throw new HttpError(400, 'Informe um telefone/WhatsApp válido com DDD.');

    // Da verificação até o push não há "await": nenhum outro pedido entra no meio.
    const availability = getAvailability(db, { date, serviceId: service.id, barberId: barber.id });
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

    let code = newCode();
    for (let i = 0; i < 20 && db.appointments.some((a) => a.code === code); i++) code = newCode();

    const appointment = {
      id: newId('apt'), code,
      serviceId: service.id, barberId: barber.id,
      serviceName: service.name, barberName: barber.name,
      date, time, duration: service.duration, price: service.price,
      customerName, customerPhone, notes,
      status: 'scheduled', createdAt: new Date().toISOString()
    };
    db.appointments.push(appointment);
    await this.saveApt(appointment);
    return appointment;
  }

  async updateAppointment(id, body) {
    const db = this.db;
    const apt = db.appointments.find((a) => a.id === id);
    if (!apt) throw new HttpError(404, 'Agendamento não encontrado.');
    const nextStatus = body.status === undefined ? apt.status : String(body.status);
    if (!['scheduled', 'completed', 'cancelled', 'no_show'].includes(nextStatus)) throw new HttpError(400, 'Status inválido.');
    const nextDate = body.date === undefined ? apt.date : String(body.date);
    const nextTime = body.time === undefined ? apt.time : String(body.time);
    if (!isValidDateStr(nextDate)) throw new HttpError(400, 'Data inválida.');
    if (Number.isNaN(timeToMinutes(nextTime))) throw new HttpError(400, 'Horário inválido.');

    const changedSlot = nextDate !== apt.date || nextTime !== apt.time;
    if (changedSlot || (nextStatus !== 'cancelled' && apt.status === 'cancelled')) {
      const dow = dayOfWeek(nextDate);
      const hours = db.settings.hours[dow];
      const barber = db.barbers.find((b) => b.id === apt.barberId);
      if (!hours || hours.closed) throw new HttpError(400, 'A barbearia está fechada nessa data.');
      if (barber && !barber.workDays.includes(dow)) throw new HttpError(400, 'O profissional não atende nesse dia.');
      const start = timeToMinutes(nextTime);
      const duration = Number(apt.duration) || 30;
      if (start < timeToMinutes(hours.open) || start + duration > timeToMinutes(hours.close)) {
        throw new HttpError(400, 'Horário fora do expediente.');
      }
      const conflict = findConflict(db, { barberId: apt.barberId, date: nextDate, time: nextTime, duration, ignoreId: apt.id });
      if (conflict) throw new HttpError(409, 'Conflito com outro agendamento desse profissional.');
    }

    apt.status = nextStatus;
    apt.date = nextDate;
    apt.time = nextTime;
    apt.updatedAt = new Date().toISOString();
    await this.saveApt(apt);
    return apt;
  }

  /* ---- roteamento ---- */

  async handle(request) {
    try {
      return await this.route(request);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message });
      console.error('[erro interno]', err);
      return json(500, { error: 'Erro interno do servidor.' });
    }
  }

  async route(request) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;
    const method = request.method;

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { Allow: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' } });

    const db = await this.load();

    // ---- públicas ----
    if (method === 'GET' && pathname === '/api/config') {
      return json(200, {
        settings: this.publicSettings(),
        services: db.services.filter((s) => s.active),
        barbers: db.barbers.filter((b) => b.active)
      });
    }

    if (method === 'GET' && pathname === '/api/availability') {
      const result = getAvailability(db, {
        date: searchParams.get('date') || '',
        serviceId: searchParams.get('serviceId') || '',
        barberId: searchParams.get('barberId') || ''
      });
      if (!result.ok) throw new HttpError(400, result.error);
      return json(200, result);
    }

    if (method === 'POST' && pathname === '/api/appointments') {
      const body = await readBody(request);
      const appointment = await this.createPublicAppointment(body);
      return json(201, { appointment: publicAppointment(appointment), message: 'Agendamento confirmado!' });
    }

    if (method === 'POST' && pathname === '/api/appointments/lookup') {
      const body = await readBody(request);
      const code = cleanText(body.code, 20).toUpperCase();
      const rawPhone = digitsOnly(body.phone).slice(0, 13);
      if (!code && rawPhone.length < 10) throw new HttpError(400, 'Informe o código do agendamento ou seu telefone com DDD.');
      const phoneDigits = (rawPhone.length >= 12 && rawPhone.startsWith('55')) ? rawPhone.slice(2) : rawPhone;
      let found = db.appointments;
      if (code) found = found.filter((a) => a.code === code);
      if (phoneDigits) {
        found = found.filter((a) => {
          const stored = digitsOnly(a.customerPhone);
          return stored === phoneDigits || stored.endsWith(phoneDigits) || phoneDigits.endsWith(stored);
        });
      }
      const sorted = [...found].sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
      return json(200, { appointments: sorted.slice(0, 50).map(publicAppointment) });
    }

    if (method === 'POST' && pathname === '/api/appointments/cancel') {
      const body = await readBody(request);
      const code = cleanText(body.code, 20).toUpperCase();
      if (!code) throw new HttpError(400, 'Informe o código do agendamento.');
      const apt = db.appointments.find((a) => a.code === code);
      if (!apt) throw new HttpError(404, 'Agendamento não encontrado.');
      if (body.phone && digitsOnly(body.phone).slice(-11) !== digitsOnly(apt.customerPhone).slice(-11)) {
        throw new HttpError(403, 'Telefone não confere com o agendamento.');
      }
      if (apt.status === 'cancelled') throw new HttpError(400, 'Este agendamento já foi cancelado.');
      if (apt.status === 'completed') throw new HttpError(400, 'Atendimento já concluído não pode ser cancelado.');
      apt.status = 'cancelled';
      apt.cancelledAt = new Date().toISOString();
      apt.cancelledBy = 'cliente';
      await this.saveApt(apt);
      return json(200, { appointment: publicAppointment(apt), message: 'Agendamento cancelado.' });
    }

    // ---- login ----
    if (method === 'POST' && pathname === '/api/admin/login') {
      const ip = request.headers.get('CF-Connecting-IP') || 'local';
      const key = `try:${ip}`;
      const attempt = await this.storage.get(key);
      if (attempt && attempt.until > Date.now()) {
        const secs = Math.ceil((attempt.until - Date.now()) / 1000);
        throw new HttpError(429, `Muitas tentativas. Tente novamente em ${secs} segundos.`);
      }
      const body = await readBody(request);
      if (!db.settings.adminPasswordHash && !this.env.ADMIN_PASSWORD) {
        throw new HttpError(503, 'Painel não configurado: defina o secret ADMIN_PASSWORD no Cloudflare.');
      }
      if (!(await this.checkAdminPassword(body.password))) {
        const fails = (attempt ? attempt.fails : 0) + 1;
        await this.storage.put(key, fails >= 5 ? { fails: 0, until: Date.now() + 5 * 60 * 1000 } : { fails, until: 0 });
        throw new HttpError(401, 'Senha incorreta.');
      }
      await this.storage.delete(key);
      const token = await this.issueToken();
      return json(200, { token, expiresAt: Date.now() + SESSION_TTL });
    }

    // ---- admin autenticado ----
    if (pathname.startsWith('/api/admin/')) {
      const token = await this.requireAdmin(request);

      if (method === 'POST' && pathname === '/api/admin/logout') {
        await this.storage.delete(`sess:${token}`);
        return json(200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/admin/overview') {
        return json(200, this.overviewPayload());
      }

      if (method === 'POST' && pathname === '/api/admin/password') {
        const body = await readBody(request);
        if (!(await this.checkAdminPassword(body.currentPassword))) throw new HttpError(400, 'Senha atual incorreta.');
        if (typeof body.newPassword !== 'string' || body.newPassword.length < 6) {
          throw new HttpError(400, 'A nova senha deve ter ao menos 6 caracteres.');
        }
        db.settings.adminPasswordHash = await hashPassword(body.newPassword);
        await this.saveCore();
        const sessions = await this.storage.list({ prefix: 'sess:' });
        for (const k of sessions.keys()) if (k !== `sess:${token}`) await this.storage.delete(k);
        return json(200, { ok: true, message: 'Senha alterada com sucesso.' });
      }

      let m;
      if ((m = pathname.match(/^\/api\/admin\/appointments\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]);
        if (method === 'PATCH') {
          const apt = await this.updateAppointment(id, await readBody(request));
          return json(200, { appointment: apt });
        }
        if (method === 'DELETE') {
          const idx = db.appointments.findIndex((a) => a.id === id);
          if (idx === -1) throw new HttpError(404, 'Agendamento não encontrado.');
          const [removed] = db.appointments.splice(idx, 1);
          await this.deleteApt(removed.id);
          return json(200, { removed: removed.id });
        }
      }

      if (pathname === '/api/admin/services') {
        if (method === 'GET') return json(200, { services: db.services });
        if (method === 'POST') {
          const input = parseServiceInput(await readBody(request));
          const service = { id: newId('svc'), ...input };
          db.services.push(service);
          await this.saveCore();
          return json(201, { service });
        }
      }

      if ((m = pathname.match(/^\/api\/admin\/services\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]);
        const idx = db.services.findIndex((s) => s.id === id);
        if (idx === -1) throw new HttpError(404, 'Serviço não encontrado.');
        if (method === 'PUT') {
          const input = parseServiceInput(await readBody(request));
          db.services[idx] = { ...db.services[idx], ...input };
          await this.saveCore();
          return json(200, { service: db.services[idx] });
        }
        if (method === 'DELETE') {
          const [removed] = db.services.splice(idx, 1);
          await this.saveCore();
          return json(200, { removed: removed.id });
        }
      }

      if (pathname === '/api/admin/barbers') {
        if (method === 'GET') return json(200, { barbers: db.barbers });
        if (method === 'POST') {
          const input = parseBarberInput(await readBody(request));
          const barber = { id: newId('bar'), ...input };
          db.barbers.push(barber);
          await this.saveCore();
          return json(201, { barber });
        }
      }

      if ((m = pathname.match(/^\/api\/admin\/barbers\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]);
        const idx = db.barbers.findIndex((b) => b.id === id);
        if (idx === -1) throw new HttpError(404, 'Profissional não encontrado.');
        if (method === 'PUT') {
          const input = parseBarberInput(await readBody(request));
          db.barbers[idx] = { ...db.barbers[idx], ...input };
          await this.saveCore();
          return json(200, { barber: db.barbers[idx] });
        }
        if (method === 'DELETE') {
          const [removed] = db.barbers.splice(idx, 1);
          await this.saveCore();
          return json(200, { removed: removed.id });
        }
      }

      if (method === 'PUT' && pathname === '/api/admin/settings') {
        const input = parseSettingsInput(await readBody(request));
        db.settings = { ...db.settings, ...input };
        await this.saveCore();
        return json(200, { settings: this.publicSettings() });
      }
    }

    throw new HttpError(404, 'Rota não encontrada.');
  }
}

/* ------------------------------ Cloudflare ------------------------------ */

// Durable Object: uma única instância atende todos os pedidos da API,
// o que evita dois clientes agendarem o mesmo horário ao mesmo tempo.
export class Barbearia {
  constructor(ctx, env) {
    this.app = new App(ctx.storage, env);
  }

  fetch(request) {
    return this.app.handle(request);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.BARBEARIA.get(env.BARBEARIA.idFromName('principal'));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};
