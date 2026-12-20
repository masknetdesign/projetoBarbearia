'use strict';

/**
 * Teste de fumaça da API — usa um banco temporário e uma porta livre.
 * Execute com: npm test
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const PORT = 3100 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_FILE = path.join(os.tmpdir(), `barbearia-test-${Date.now()}.json`);
const PASSWORD = 'senha-teste-123';

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
  console.log(`  ✓ ${msg}`);
}

async function req(method, route, { body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  return { status: res.status, data, headers: res.headers };
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function nextOpenDay(dowWanted, startOffset = 3) {
  const now = new Date();
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = fmt(now);
  for (let i = startOffset; i < startOffset + 14; i++) {
    const date = addDays(today, i);
    const [y, m, d] = date.split('-').map(Number);
    if (new Date(y, m - 1, d).getDay() === dowWanted) return date;
  }
  throw new Error('Dia não encontrado');
}

async function run() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: PASSWORD },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });

  try {
    // espera o servidor subir
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(BASE + '/api/config');
        if (r.ok) break;
      } catch (_) { /* ainda subindo */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    console.log('\n1) Arquivos estáticos e configuração pública');
    const home = await fetch(BASE + '/');
    ok(home.status === 200 && (await home.text()).includes('Reserve seu horário'), 'Página inicial é servida');
    const adminPage = await fetch(BASE + '/admin');
    ok(adminPage.status === 200 && (await adminPage.text()).includes('Painel administrativo'), 'Página /admin é servida');
    const sw = await fetch(BASE + '/sw.js');
    ok(sw.status === 200, 'Service worker disponível');
    const manifest = await req('GET', '/manifest.webmanifest');
    ok(manifest.status === 404 || manifest.status === 200, 'Manifest não derruba o servidor');

    const cfg = await req('GET', '/api/config');
    ok(cfg.status === 200 && cfg.data.services.length >= 5, 'Configuração pública traz serviços');
    ok(cfg.data.barbers.length >= 2, 'Configuração pública traz profissionais');
    ok(!('adminPasswordHash' in cfg.data.settings), 'Hash da senha não é exposto publicamente');

    console.log('\n2) Disponibilidade e agendamento');
    // Terça-feira: Rafael atende (1..6) e a barbearia abre (1..6).
    const date = nextOpenDay(2, 7);
    const service = cfg.data.services.find((s) => s.duration === 30);
    const barber = cfg.data.barbers.find((b) => b.workDays.includes(2));
    const av = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    ok(av.status === 200 && Array.isArray(av.data.slots) && av.data.slots.length > 0, 'Consulta de horários retorna vagas');
    const time = av.data.slots[0];

    const bad = await req('POST', '/api/appointments', {
      body: { serviceId: service.id, barberId: barber.id, date, time, customerName: 'A', customerPhone: '123' }
    });
    ok(bad.status === 400, 'Agendamento com dados inválidos é rejeitado');

    const created = await req('POST', '/api/appointments', {
      body: { serviceId: service.id, barberId: barber.id, date, time, customerName: 'Cliente Teste', customerPhone: '(11) 91234-5678', notes: 'Teste automatizado' }
    });
    ok(created.status === 201 && /^[A-Z0-9]{6}$/.test(created.data.appointment.code), 'Agendamento é criado com código de 6 caracteres');
    const code = created.data.appointment.code;

    const av2 = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    ok(!av2.data.slots.includes(time), 'Horário agendado deixa de ficar disponível');

    const conflict = await req('POST', '/api/appointments', {
      body: { serviceId: service.id, barberId: barber.id, date, time, customerName: 'Outro Cliente', customerPhone: '(11) 95555-4444' }
    });
    ok(conflict.status === 409, 'Segundo agendamento no mesmo horário é bloqueado');

    console.log('\n3) Consulta e cancelamento pelo cliente');
    const lookupCode = await req('POST', '/api/appointments/lookup', { body: { code: code.toLowerCase() } });
    ok(lookupCode.status === 200 && lookupCode.data.appointments.length === 1, 'Consulta por código funciona');
    const lookupPhone = await req('POST', '/api/appointments/lookup', { body: { phone: '+55 11 91234-5678' } });
    ok(lookupPhone.status === 200 && lookupPhone.data.appointments.some((a) => a.code === code), 'Consulta por telefone com DDI funciona');
    const lookupMissing = await req('POST', '/api/appointments/lookup', { body: { code: 'ZZZZZZ' } });
    ok(lookupMissing.status === 200 && lookupMissing.data.appointments.length === 0, 'Consulta de código inexistente retorna lista vazia');

    const cancelWrongPhone = await req('POST', '/api/appointments/cancel', { body: { code, phone: '(11) 90000-0000' } });
    ok(cancelWrongPhone.status === 403, 'Cancelamento com telefone errado é bloqueado');
    const cancelled = await req('POST', '/api/appointments/cancel', { body: { code, phone: '(11) 91234-5678' } });
    ok(cancelled.status === 200 && cancelled.data.appointment.status === 'cancelled', 'Cliente consegue cancelar');
    const av3 = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    ok(av3.data.slots.includes(time), 'Horário cancelado volta a ficar disponível');

    console.log('\n4) Autenticação do painel');
    const noAuth = await req('GET', '/api/admin/overview');
    ok(noAuth.status === 401, 'Painel exige autenticação');
    const wrongLogin = await req('POST', '/api/admin/login', { body: { password: 'errada' } });
    ok(wrongLogin.status === 401, 'Senha errada é rejeitada');
    const login = await req('POST', '/api/admin/login', { body: { password: PASSWORD } });
    ok(login.status === 200 && login.data.token, 'Login com senha correta retorna token');
    const token = login.data.token;
    const overview = await req('GET', '/api/admin/overview', { token });
    ok(overview.status === 200 && overview.data.appointments.length >= 3, 'Painel retorna agendamentos e estatísticas');
    ok(typeof overview.data.stats.todayCount === 'number', 'Estatísticas são calculadas');

    console.log('\n5) Gestão administrativa');
    const svcCreate = await req('POST', '/api/admin/services', {
      token, body: { name: 'Serviço Teste', description: 'Criado no teste', price: 60.5, duration: 45, active: true }
    });
    ok(svcCreate.status === 201 && svcCreate.data.service.id, 'Serviço pode ser criado');
    const svcId = svcCreate.data.service.id;
    const svcUpdate = await req('PUT', `/api/admin/services/${svcId}`, {
      token, body: { name: 'Serviço Teste Atualizado', description: '', price: 70, duration: 45, active: true }
    });
    ok(svcUpdate.status === 200 && svcUpdate.data.service.price === 70, 'Serviço pode ser editado');
    const svcDelete = await req('DELETE', `/api/admin/services/${svcId}`, { token });
    ok(svcDelete.status === 200, 'Serviço pode ser excluído');

    const barberCreate = await req('POST', '/api/admin/barbers', {
      token, body: { name: 'Profissional Teste', specialty: 'Testes', bio: '', workDays: [2, 3], color: '#123456', active: true }
    });
    ok(barberCreate.status === 201 && barberCreate.data.barber.id, 'Profissional pode ser criado');
    const barberId = barberCreate.data.barber.id;
    const barberInvalid = await req('POST', '/api/admin/barbers', {
      token, body: { name: 'Sem Dias', specialty: '', bio: '', workDays: [], color: '#123456', active: true }
    });
    ok(barberInvalid.status === 400, 'Profissional sem dias de trabalho é rejeitado');
    const barberDelete = await req('DELETE', `/api/admin/barbers/${barberId}`, { token });
    ok(barberDelete.status === 200, 'Profissional pode ser excluído');

    // Novo agendamento para testar ações do painel
    const av4 = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    const time2 = av4.data.slots[0];
    const created2 = await req('POST', '/api/appointments', {
      body: { serviceId: service.id, barberId: barber.id, date, time: time2, customerName: 'Cliente Painel', customerPhone: '(21) 98888-7777' }
    });
    ok(created2.status === 201, 'Novo agendamento criado para testes do painel');
    const apt2 = (await req('GET', '/api/admin/overview', { token })).data.appointments.find((a) => a.customerName === 'Cliente Painel');
    const patch = await req('PATCH', `/api/admin/appointments/${apt2.id}`, { token, body: { status: 'completed' } });
    ok(patch.status === 200 && patch.data.appointment.status === 'completed', 'Admin altera status para concluído');
    const reopen = await req('PATCH', `/api/admin/appointments/${apt2.id}`, { token, body: { status: 'scheduled' } });
    ok(reopen.status === 200 && reopen.data.appointment.status === 'scheduled', 'Admin reabre agendamento');

    // Remarcar para outro horário livre do mesmo dia
    const av5 = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    const newSlot = av5.data.slots.find((t) => t !== time2);
    const reschedule = await req('PATCH', `/api/admin/appointments/${apt2.id}`, { token, body: { date, time: newSlot } });
    ok(reschedule.status === 200 && reschedule.data.appointment.time === newSlot, 'Admin remarca agendamento');

    // Ocupa outro horário e tenta remarcar o apt2 para o mesmo slot: deve dar conflito (409)
    const av6 = await req('GET', `/api/availability?date=${date}&serviceId=${service.id}&barberId=${barber.id}`);
    const time3 = av6.data.slots.find((t) => t !== newSlot);
    const third = await req('POST', '/api/appointments', {
      body: { serviceId: service.id, barberId: barber.id, date, time: time3, customerName: 'Terceiro Cliente', customerPhone: '(11) 93333-2222' }
    });
    ok(third.status === 201, 'Terceiro agendamento criado para teste de conflito');
    const conflictPatch = await req('PATCH', `/api/admin/appointments/${apt2.id}`, { token, body: { date, time: time3 } });
    ok(conflictPatch.status === 409, 'Remarcação administrativa bloqueia conflito de horário');
    const thirdId = (await req('GET', '/api/admin/overview', { token })).data.appointments.find((a) => a.code === third.data.appointment.code).id;
    await req('DELETE', `/api/admin/appointments/${thirdId}`, { token });

    const delApt = await req('DELETE', `/api/admin/appointments/${apt2.id}`, { token });
    ok(delApt.status === 200, 'Admin exclui agendamento');

    const settingsGet = (await req('GET', '/api/admin/overview', { token })).data.settings;
    const newSettings = {
      shopName: 'Barbearia Teste', tagline: 'Teste', address: 'Rua Teste, 1', phone: '(11) 90000-0000',
      whatsapp: '5511900000000', instagram: '@teste', slotInterval: 30,
      hours: settingsGet.hours.map((h, i) => (i === 0 ? { closed: true } : { open: '08:00', close: '18:00', closed: false }))
    };
    const settingsPut = await req('PUT', '/api/admin/settings', { token, body: newSettings });
    ok(settingsPut.status === 200 && settingsPut.data.settings.shopName === 'Barbearia Teste', 'Configurações podem ser atualizadas');
    const badSettings = await req('PUT', '/api/admin/settings', { token, body: { ...newSettings, hours: newSettings.hours.slice(0, 2) } });
    ok(badSettings.status === 400, 'Configurações inválidas são rejeitadas');

    const passWrong = await req('POST', '/api/admin/password', { token, body: { currentPassword: 'x', newPassword: 'novasenha123' } });
    ok(passWrong.status === 400, 'Troca de senha valida senha atual');
    const passOk = await req('POST', '/api/admin/password', { token, body: { currentPassword: PASSWORD, newPassword: 'nova-senha-123' } });
    ok(passOk.status === 200, 'Senha administrativa pode ser alterada');
    const oldLogin = await req('POST', '/api/admin/login', { body: { password: PASSWORD } });
    ok(oldLogin.status === 401, 'Senha antiga deixa de funcionar');
    const newLogin = await req('POST', '/api/admin/login', { body: { password: 'nova-senha-123' } });
    ok(newLogin.status === 200, 'Nova senha funciona');

    const logout = await req('POST', '/api/admin/logout', { token });
    ok(logout.status === 200, 'Logout funciona');
    const afterLogout = await req('GET', '/api/admin/overview', { token });
    ok(afterLogout.status === 401, 'Token invalidado após logout');

    console.log(`\n✅ Todos os ${passed} testes passaram!\n`);
  } finally {
    child.kill();
    try { fs.unlinkSync(DATA_FILE); } catch (_) { /* ignora */ }
  }
}

run().catch((err) => {
  console.error('\n❌ Teste falhou:', err.message);
  process.exitCode = 1;
});
