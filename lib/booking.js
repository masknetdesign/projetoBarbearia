'use strict';

const { parseDateStr, toDateStr, addDays } = require('./store');

const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

function timeToMinutes(time) {
  if (!/^\d{2}:\d{2}$/.test(String(time))) return NaN;
  const [h, m] = time.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return NaN;
  return h * 60 + m;
}

function minutesToTime(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function isValidDateStr(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return false;
  const d = parseDateStr(dateStr);
  return !Number.isNaN(d.getTime()) && toDateStr(d) === dateStr;
}

function dayOfWeek(dateStr) {
  return parseDateStr(dateStr).getDay();
}

function todayStr() {
  return toDateStr(new Date());
}

function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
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

function isValidEmail(value) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value));
}

function overlaps(startA, durA, startB, durB) {
  return startA < startB + durB && startB < startA + durA;
}

/**
 * Verifica se há conflito de horário para um barbeiro, ignorando um agendamento específico
 * (útil ao remarcar) e agendamentos cancelados.
 */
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

/**
 * Calcula os horários disponíveis para um barbeiro em uma data, considerando
 * horário de funcionamento, duração do serviço e agendamentos existentes.
 */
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
  if (!hours || hours.closed) {
    return { ok: true, date, weekday: dow, closed: true, reason: 'closed', slots: [] };
  }
  if (!barber.workDays.includes(dow)) {
    return { ok: true, date, weekday: dow, closed: true, reason: 'barber_off', slots: [] };
  }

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

  const isToday = date === today;
  const earliest = isToday ? nowMinutes() + 15 : -1;
  const slots = [];

  for (let t = open; t + duration <= close; t += interval) {
    if (t < earliest) continue;
    // Intervalo de almoço opcional configurável por dia (ex.: "12:00-13:00").
    if (hours.break && overlaps(t, duration, ...hours.break.split('-').map(timeToMinutes))) continue;
    const conflict = busy.some((b) => overlaps(t, duration, b.start, b.duration));
    if (!conflict) slots.push(minutesToTime(t));
  }

  return {
    ok: true,
    date,
    weekday: dow,
    weekdayName: WEEKDAYS[dow],
    closed: false,
    open: hours.open,
    close: hours.close,
    duration,
    slots
  };
}

module.exports = {
  WEEKDAYS,
  timeToMinutes,
  minutesToTime,
  isValidDateStr,
  dayOfWeek,
  todayStr,
  nowMinutes,
  cleanText,
  digitsOnly,
  isValidPhone,
  isValidEmail,
  overlaps,
  findConflict,
  getAvailability
};
