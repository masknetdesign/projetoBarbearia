'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const DEFAULT_PASSWORD = process.env.ADMIN_PASSWORD || 'barbearia123';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function toDateStr(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDateStr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function addDays(dateStr, days) {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

function seed() {
  const now = new Date();
  const today = toDateStr(now);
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
    adminPasswordHash: hashPassword(DEFAULT_PASSWORD)
  };

  // Dois agendamentos de demonstração no próximo dia útil, para o painel não nascer vazio.
  const appointments = [];
  const demo = [
    { time: '10:00', serviceId: 'svc_corte', barberId: 'bar_rafael', name: 'João Pedro', phone: '(11) 98888-1111', notes: 'Degradê baixo' },
    { time: '14:00', serviceId: 'svc_corte_barba', barberId: 'bar_marcos', name: 'Carlos Eduardo', phone: '(11) 97777-2222', notes: '' }
  ];
  for (let offset = 1; offset <= 14 && appointments.length < demo.length; offset++) {
    const date = addDays(today, offset);
    const dow = parseDateStr(date).getDay();
    if (hours[dow].closed) continue;
    const d = demo[appointments.length];
    const svc = services.find((s) => s.id === d.serviceId);
    const bar = barbers.find((b) => b.id === d.barberId);
    if (!bar.workDays.includes(dow)) continue;
    appointments.push({
      id: newId('apt'),
      code: newCode(),
      serviceId: svc.id,
      barberId: bar.id,
      serviceName: svc.name,
      barberName: bar.name,
      date,
      time: d.time,
      duration: svc.duration,
      price: svc.price,
      customerName: d.name,
      customerPhone: d.phone,
      notes: d.notes,
      status: 'scheduled',
      createdAt: new Date().toISOString()
    });
  }

  return { version: 1, settings, services, barbers, appointments };
}

function ensureDataDir() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
}

function load() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const db = JSON.parse(raw);
    if (!db.settings || !Array.isArray(db.services) || !Array.isArray(db.barbers) || !Array.isArray(db.appointments)) {
      throw new Error('Banco de dados inválido');
    }
    return db;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Arquivo corrompido: preserva uma cópia antes de recriar.
      if (fs.existsSync(DATA_FILE)) {
        try { fs.copyFileSync(DATA_FILE, `${DATA_FILE}.corrupt-${Date.now()}`); } catch (_) { /* ignora */ }
      }
    }
    const db = seed();
    save(db);
    return db;
  }
}

function save(db) {
  ensureDataDir();
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

module.exports = {
  DATA_FILE,
  DEFAULT_PASSWORD,
  hashPassword,
  verifyPassword,
  pad,
  toDateStr,
  parseDateStr,
  addDays,
  newId,
  newCode,
  seed,
  load,
  save
};
