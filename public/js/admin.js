'use strict';

(function () {
  const {
    $, $$, escapeHtml, formatBRL, WEEKDAY_LONG, WEEKDAY_SHORT, MONTH_SHORT,
    parseDateStr, todayStr, addDaysStr, formatDateBR, formatDateLong, formatDateShort,
    formatPhoneDisplay, digits, safeColor, initials, STATUS_LABELS, statusBadge,
    getToken, setToken, api, toast, confirmAction, initServiceWorker
  } = window.App;

  const state = {
    overview: null,
    activeTab: 'overview',
    filters: { date: '', status: '', search: '' },
    filtersInitialized: false,
    settingsDirty: false,
    lookupBusy: false
  };

  const el = {};

  const TAB_TITLES = {
    overview: 'Visão geral',
    appointments: 'Agendamentos',
    services: 'Serviços',
    barbers: 'Profissionais',
    settings: 'Horários & configurações'
  };

  function cacheElements() {
    [
      'loginScreen', 'loginShopName', 'loginForm', 'adminPassword', 'loginError', 'loginBtn',
      'adminApp', 'sidebarShopName', 'pendingBadge', 'logoutBtn', 'adminTodayLabel', 'adminPageTitle',
      'refreshBtn', 'statsGrid', 'todayAppointments', 'upcomingAppointments', 'todayDateLabel',
      'filterDate', 'filterStatus', 'filterSearch', 'clearFiltersBtn', 'appointmentsCount',
      'appointmentsList', 'addServiceBtn', 'servicesList', 'addBarberBtn', 'barbersList',
      'settingsForm', 'settingsError', 'saveSettingsBtn', 'hoursEditor', 'passwordForm',
      'passwordError', 'savePasswordBtn', 'adminDialog', 'adminDialogTitle', 'adminDialogClose',
      'adminDialogContent', 'toast'
    ].forEach((id) => { el[id] = document.getElementById(id); });
    el.navButtons = $$('.admin-nav-btn');
    el.tabPanels = $$('.admin-tab');
    el.settingsInputs = ['setShopName', 'setTagline', 'setAddress', 'setPhone', 'setWhatsapp', 'setInstagram', 'setSlotInterval']
      .map((id) => document.getElementById(id));
    el.navButtons.forEach((b) => { if (b.dataset.tab === 'services') b.dataset.icon = '✂'; });
  }

  function cap(str) {
    const s = String(str || '');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function durationLabel(min) {
    const n = Number(min) || 0;
    if (n < 60) return `${n} min`;
    const h = Math.floor(n / 60);
    const m = n % 60;
    return m ? `${h}h ${m}min` : `${h}h`;
  }

  /* ------------------------------ inicialização / autenticação ------------------------------ */

  function init() {
    cacheElements();
    initServiceWorker();
    bindLogin();
    bindAdmin();
    loadPublicShopName();
    if (getToken()) {
      loadOverview();
    } else {
      showLogin();
    }
  }

  async function loadPublicShopName() {
    try {
      const data = await api('/api/config');
      el.loginShopName.textContent = data.settings.shopName;
      document.title = `Painel — ${data.settings.shopName}`;
    } catch (_) { /* mantém texto padrão */ }
  }

  function showLogin() {
    el.adminApp.classList.add('hidden');
    el.loginScreen.classList.remove('hidden');
    el.adminPassword.value = '';
    el.loginError.classList.add('hidden');
    setTimeout(() => el.adminPassword.focus(), 50);
  }

  function showApp() {
    el.loginScreen.classList.add('hidden');
    el.adminApp.classList.remove('hidden');
  }

  function handleUnauthorized() {
    setToken('');
    state.overview = null;
    showLogin();
  }

  async function adminApi(path, options = {}) {
    try {
      return await api(path, Object.assign({}, options, { auth: true }));
    } catch (err) {
      if (err.status === 401) handleUnauthorized();
      throw err;
    }
  }

  function bindLogin() {
    el.loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      el.loginError.classList.add('hidden');
      const password = el.adminPassword.value;
      if (!password) {
        el.loginError.textContent = 'Digite a senha de administrador.';
        el.loginError.classList.remove('hidden');
        return;
      }
      el.loginBtn.disabled = true;
      el.loginBtn.textContent = 'Entrando...';
      try {
        const data = await api('/api/admin/login', { method: 'POST', body: { password } });
        setToken(data.token, true);
        el.adminPassword.value = '';
        await loadOverview();
        toast('Bem-vindo(a) ao painel!', 'success');
      } catch (err) {
        el.loginError.textContent = err.message || 'Não foi possível entrar.';
        el.loginError.classList.remove('hidden');
      } finally {
        el.loginBtn.disabled = false;
        el.loginBtn.textContent = 'Entrar no painel';
      }
    });
  }

  function bindAdmin() {
    el.logoutBtn.addEventListener('click', async () => {
      try { await adminApi('/api/admin/logout', { method: 'POST' }); } catch (_) { /* ignora */ }
      setToken('');
      state.overview = null;
      showLogin();
      toast('Sessão encerrada.');
    });

    el.refreshBtn.addEventListener('click', () => loadOverview(true));

    el.navButtons.forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $$('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.gotoTab));
    });

    el.filterDate.addEventListener('change', () => {
      state.filters.date = el.filterDate.value;
      renderAppointmentsList();
    });
    el.filterStatus.addEventListener('change', () => {
      state.filters.status = el.filterStatus.value;
      renderAppointmentsList();
    });
    el.filterSearch.addEventListener('input', () => {
      state.filters.search = el.filterSearch.value;
      renderAppointmentsList();
    });
    el.clearFiltersBtn.addEventListener('click', () => {
      state.filters = { date: '', status: '', search: '' };
      el.filterDate.value = '';
      el.filterStatus.value = '';
      el.filterSearch.value = '';
      renderAppointmentsList();
    });

    bindApptList(el.todayAppointments);
    bindApptList(el.upcomingAppointments);
    bindApptList(el.appointmentsList);

    el.addServiceBtn.addEventListener('click', () => openServiceDialog(null));
    el.servicesList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn || !state.overview) return;
      const svc = state.overview.services.find((s) => s.id === btn.dataset.id);
      if (!svc) return;
      if (btn.dataset.action === 'edit-service') openServiceDialog(svc);
      if (btn.dataset.action === 'delete-service') deleteService(svc);
    });

    el.addBarberBtn.addEventListener('click', () => openBarberDialog(null));
    el.barbersList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn || !state.overview) return;
      const barber = state.overview.barbers.find((b) => b.id === btn.dataset.id);
      if (!barber) return;
      if (btn.dataset.action === 'edit-barber') openBarberDialog(barber);
      if (btn.dataset.action === 'delete-barber') deleteBarber(barber);
    });

    el.settingsForm.addEventListener('input', () => { state.settingsDirty = true; });
    el.settingsForm.addEventListener('change', (event) => {
      state.settingsDirty = true;
      if (event.target.classList.contains('hour-closed')) {
        const row = event.target.closest('.hour-row');
        if (row) row.classList.toggle('is-closed', event.target.checked);
      }
    });
    el.settingsForm.addEventListener('submit', saveSettings);
    el.passwordForm.addEventListener('submit', savePassword);

    el.adminDialogClose.addEventListener('click', () => el.adminDialog.close());
    el.adminDialog.addEventListener('click', (event) => {
      if (event.target === el.adminDialog) el.adminDialog.close();
    });
    el.adminDialogContent.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-dialog]')) el.adminDialog.close();
    });
  }

  /* ------------------------------ carregamento / navegação ------------------------------ */

  async function loadOverview(silent = false) {
    try {
      const data = await adminApi('/api/admin/overview');
      state.overview = data;
      if (!state.filtersInitialized) {
        state.filtersInitialized = true;
        state.filters.date = data.today;
        el.filterDate.value = data.today;
      }
      showApp();
      renderAll();
      if (!state.settingsDirty) populateSettingsForm();
      if (silent) toast('Dados atualizados.', 'success');
    } catch (err) {
      if (err.status === 401) return;
      if (!state.overview) {
        showLogin();
        el.loginError.textContent = err.message || 'Não foi possível carregar o painel. Tente novamente.';
        el.loginError.classList.remove('hidden');
      } else {
        toast(err.message || 'Não foi possível atualizar os dados.', 'error');
      }
    }
  }

  function switchTab(tab) {
    if (!TAB_TITLES[tab]) return;
    state.activeTab = tab;
    el.navButtons.forEach((btn) => btn.classList.toggle('is-active', btn.dataset.tab === tab));
    el.tabPanels.forEach((panel) => panel.classList.toggle('hidden', panel.dataset.tabPanel !== tab));
    el.adminPageTitle.textContent = TAB_TITLES[tab];
    if (tab === 'settings' && state.overview && !state.settingsDirty) populateSettingsForm();
    if (tab === 'appointments') renderAppointmentsList();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderAll() {
    const data = state.overview;
    if (!data) return;
    const s = data.settings;
    el.sidebarShopName.textContent = s.shopName;
    document.title = `Painel — ${s.shopName}`;
    el.adminTodayLabel.textContent = cap(formatDateLong(data.today));
    el.todayDateLabel.textContent = cap(formatDateLong(data.today));
    const scheduledCount = data.appointments.filter((a) => a.status === 'scheduled').length;
    el.pendingBadge.textContent = String(scheduledCount);
    el.adminPageTitle.textContent = TAB_TITLES[state.activeTab];
    renderStats();
    renderOverviewLists();
    renderAppointmentsList();
    renderServicesList();
    renderBarbersList();
  }

  /* ------------------------------ visão geral ------------------------------ */

  function renderStats() {
    const s = state.overview.stats;
    el.statsGrid.innerHTML = `
      <div class="stat-card">
        <span class="stat-label">Atendimentos hoje</span>
        <span class="stat-value">${s.todayCount}</span>
        <span class="stat-sub">agendados e concluídos</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Faturamento hoje</span>
        <span class="stat-value gold">${formatBRL(s.todayRevenue)}</span>
        <span class="stat-sub">exceto cancelados</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Próximos horários</span>
        <span class="stat-value">${s.upcoming}</span>
        <span class="stat-sub">aguardando atendimento</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Concluídos</span>
        <span class="stat-value">${s.completedCount}</span>
        <span class="stat-sub">${formatBRL(s.completedRevenue)} em atendimentos</span>
      </div>`;
  }

  function sortByDateTime(list, direction = 1) {
    return [...list].sort((a, b) => {
      const diff = `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);
      return diff * direction;
    });
  }

  function renderOverviewLists() {
    const data = state.overview;
    const today = data.today;
    const todayList = sortByDateTime(data.appointments.filter((a) => a.date === today), 1);
    el.todayAppointments.innerHTML = todayList.length
      ? todayList.map((a) => appointmentItemHtml(a, { showDate: false })).join('')
      : '<div class="empty-state"><strong>Agenda livre hoje</strong>Nenhum agendamento registrado para esta data.</div>';

    const upcoming = sortByDateTime(data.appointments.filter((a) => a.status === 'scheduled' && a.date > today), 1).slice(0, 6);
    el.upcomingAppointments.innerHTML = upcoming.length
      ? upcoming.map((a) => appointmentItemHtml(a, { showDate: true })).join('')
      : '<div class="empty-state"><strong>Nada marcado por enquanto</strong>Os próximos agendamentos confirmados aparecerão aqui.</div>';
  }

  /* ------------------------------ agendamentos ------------------------------ */

  function appointmentItemHtml(apt, { showDate = true } = {}) {
    const notes = apt.notes ? `<p class="appt-notes">Obs.: ${escapeHtml(apt.notes)}</p>` : '';
    const statusOptions = Object.keys(STATUS_LABELS).map((key) => (
      `<option value="${key}"${apt.status === key ? ' selected' : ''}>${escapeHtml(STATUS_LABELS[key])}</option>`
    )).join('');
    const canReschedule = apt.status === 'scheduled' || apt.status === 'no_show';
    return `<article class="appt-item status-${escapeHtml(apt.status)}" data-id="${escapeHtml(apt.id)}">
      <div class="appt-time">
        <strong>${escapeHtml(apt.time)}</strong>
        <span>${showDate ? escapeHtml(formatDateBR(apt.date)) : 'Hoje'}</span>
      </div>
      <div class="appt-body">
        <div class="appt-top">
          <h4>${escapeHtml(apt.customerName)}</h4>
          ${statusBadge(apt.status)}
        </div>
        <p class="appt-service">${escapeHtml(apt.serviceName)} · ${escapeHtml(apt.barberName)} · ${escapeHtml(durationLabel(apt.duration))} · ${formatBRL(apt.price)}</p>
        <p class="appt-contact">${escapeHtml(formatPhoneDisplay(apt.customerPhone))} · Código ${escapeHtml(apt.code)}</p>
        ${notes}
      </div>
      <div class="appt-actions">
        <select data-action="status-select" data-id="${escapeHtml(apt.id)}" aria-label="Alterar status de ${escapeHtml(apt.customerName)}" title="Alterar status">
          ${statusOptions}
        </select>
        ${canReschedule ? `<button type="button" class="btn btn-warn btn-xs" data-action="reschedule" data-id="${escapeHtml(apt.id)}">Remarcar</button>` : ''}
        <button type="button" class="btn btn-danger-ghost btn-xs" data-action="delete-appt" data-id="${escapeHtml(apt.id)}">Excluir</button>
      </div>
    </article>`;
  }

  function bindApptList(container) {
    container.addEventListener('change', (event) => {
      const select = event.target.closest('[data-action="status-select"]');
      if (!select) return;
      updateStatus(select.dataset.id, select.value);
    });
    container.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-action]');
      if (!btn || !state.overview) return;
      const apt = state.overview.appointments.find((a) => a.id === btn.dataset.id);
      if (!apt) return;
      if (btn.dataset.action === 'reschedule') openRescheduleDialog(apt);
      if (btn.dataset.action === 'delete-appt') deleteAppointment(apt);
    });
  }

  async function updateStatus(id, status) {
    if (!STATUS_LABELS[status]) return;
    try {
      await adminApi(`/api/admin/appointments/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } });
      toast(`Status atualizado para "${STATUS_LABELS[status]}".`, 'success');
      await loadOverview();
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Não foi possível atualizar o status.', 'error');
      await loadOverview();
    }
  }

  async function deleteAppointment(apt) {
    const ok = await confirmAction({
      title: 'Excluir agendamento?',
      text: `O registro de ${apt.customerName} (${apt.serviceName}, ${formatDateBR(apt.date)} às ${apt.time}) será excluído permanentemente. Se quiser apenas liberar o horário, altere o status para "Cancelado".`,
      okLabel: 'Excluir',
      danger: true
    });
    if (!ok) return;
    try {
      await adminApi(`/api/admin/appointments/${encodeURIComponent(apt.id)}`, { method: 'DELETE' });
      toast('Agendamento excluído.', 'success');
      await loadOverview();
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Não foi possível excluir.', 'error');
    }
  }

  function openRescheduleDialog(apt) {
    const today = state.overview.today;
    const minDate = apt.date < today ? today : apt.date;
    const html = `
      <form id="modalForm" class="modal-form" novalidate>
        <p class="muted" style="font-size:.88rem;margin-bottom:14px">
          <strong style="color:var(--text)">${escapeHtml(apt.customerName)}</strong> — ${escapeHtml(apt.serviceName)} com ${escapeHtml(apt.barberName)} (${escapeHtml(durationLabel(apt.duration))}).
        </p>
        <div class="form-row-2">
          <div class="field">
            <label for="rescheduleDate">Nova data</label>
            <input type="date" id="rescheduleDate" value="${escapeHtml(apt.date)}" min="${escapeHtml(minDate)}" required>
          </div>
          <div class="field">
            <label for="rescheduleTime">Novo horário</label>
            <input type="time" id="rescheduleTime" value="${escapeHtml(apt.time)}" required>
          </div>
        </div>
        <p class="muted" style="font-size:.8rem;margin:0 0 8px">O sistema confere horário de funcionamento, dias de atendimento do profissional e conflitos de agenda.</p>
        <p class="form-error hidden" id="modalError" role="alert"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close-dialog>Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar novo horário</button>
        </div>
      </form>`;
    openModal('Remarcar agendamento', html, async (form) => {
      const date = form.querySelector('#rescheduleDate').value;
      const time = form.querySelector('#rescheduleTime').value;
      if (!date || !time) throw new Error('Informe a nova data e o novo horário.');
      if (date < state.overview.today) throw new Error('Escolha uma data a partir de hoje.');
      await adminApi(`/api/admin/appointments/${encodeURIComponent(apt.id)}`, {
        method: 'PATCH',
        body: { status: 'scheduled', date, time }
      });
      toast('Agendamento remarcado com sucesso.', 'success');
      await loadOverview();
    });
  }

  function renderAppointmentsList() {
    if (!state.overview) return;
    const { date, status, search } = state.filters;
    const term = search.trim().toLowerCase();
    const digitsTerm = digits(search);
    let list = state.overview.appointments.filter((a) => {
      if (date && a.date !== date) return false;
      if (status && a.status !== status) return false;
      if (term) {
        const haystack = [a.customerName, a.code, a.serviceName, a.barberName, a.customerPhone, a.notes || ''].join(' ').toLowerCase();
        const phoneMatch = digitsTerm.length >= 2 && digits(a.customerPhone).includes(digitsTerm);
        if (!haystack.includes(term) && !phoneMatch) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      const dateCmp = b.date.localeCompare(a.date);
      return dateCmp !== 0 ? dateCmp : a.time.localeCompare(b.time);
    });
    el.appointmentsCount.textContent = `${list.length} agendamento${list.length === 1 ? '' : 's'} encontrado${list.length === 1 ? '' : 's'}`;
    el.appointmentsList.innerHTML = list.length
      ? list.map((a) => appointmentItemHtml(a, { showDate: true })).join('')
      : '<div class="empty-state"><strong>Nenhum agendamento encontrado</strong>Ajuste os filtros ou aguarde novos agendamentos.</div>';
  }

  /* ------------------------------ serviços ------------------------------ */

  function renderServicesList() {
    const services = state.overview.services;
    if (!services.length) {
      el.servicesList.innerHTML = '<div class="empty-state"><strong>Nenhum serviço cadastrado</strong>Clique em "Novo serviço" para começar.</div>';
      return;
    }
    el.servicesList.innerHTML = services.map((s) => `
      <div class="manage-item${s.active ? '' : ' is-inactive'}">
        <div class="manage-main">
          <div class="manage-title">
            <h4>${escapeHtml(s.name)}</h4>
            <span class="pill ${s.active ? 'pill-active' : 'pill-inactive'}">${s.active ? 'Ativo' : 'Inativo'}</span>
          </div>
          ${s.description ? `<p class="manage-desc">${escapeHtml(s.description)}</p>` : ''}
          <div class="manage-meta">
            <span class="price">${formatBRL(s.price)}</span>
            <span>${escapeHtml(durationLabel(s.duration))}</span>
          </div>
        </div>
        <div class="manage-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit-service" data-id="${escapeHtml(s.id)}">Editar</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete-service" data-id="${escapeHtml(s.id)}">Excluir</button>
        </div>
      </div>`).join('');
  }

  function openServiceDialog(service) {
    const editing = Boolean(service);
    const s = service || { name: '', description: '', price: '', duration: 30, active: true };
    const html = `
      <form id="modalForm" class="modal-form" novalidate>
        <div class="field">
          <label for="svcName">Nome do serviço *</label>
          <input id="svcName" maxlength="80" value="${escapeHtml(s.name)}" placeholder="Ex.: Corte Clássico" required>
        </div>
        <div class="field">
          <label for="svcDescription">Descrição</label>
          <textarea id="svcDescription" rows="2" maxlength="240" placeholder="Breve descrição exibida ao cliente">${escapeHtml(s.description)}</textarea>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="svcPrice">Preço (R$) *</label>
            <input id="svcPrice" type="number" min="0" max="99999" step="0.01" inputmode="decimal" value="${s.price === '' ? '' : escapeHtml(String(s.price))}" placeholder="45.00" required>
          </div>
          <div class="field">
            <label for="svcDuration">Duração (minutos) *</label>
            <input id="svcDuration" type="number" min="10" max="480" step="5" value="${escapeHtml(String(s.duration))}" required>
          </div>
        </div>
        <label class="check-line"><input type="checkbox" id="svcActive"${s.active ? ' checked' : ''}> Serviço ativo (visível para agendamento)</label>
        <p class="form-error hidden" id="modalError" role="alert"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close-dialog>Cancelar</button>
          <button type="submit" class="btn btn-primary">${editing ? 'Salvar alterações' : 'Criar serviço'}</button>
        </div>
      </form>`;
    openModal(editing ? 'Editar serviço' : 'Novo serviço', html, async (form) => {
      const name = form.querySelector('#svcName').value.trim();
      const price = Number(String(form.querySelector('#svcPrice').value).replace(',', '.'));
      const duration = Number(form.querySelector('#svcDuration').value);
      if (name.length < 2) throw new Error('Informe o nome do serviço.');
      if (!Number.isFinite(price) || price < 0) throw new Error('Informe um preço válido.');
      if (!Number.isInteger(duration) || duration < 10 || duration > 480) throw new Error('A duração deve ser um número inteiro entre 10 e 480 minutos.');
      const body = {
        name,
        description: form.querySelector('#svcDescription').value.trim(),
        price,
        duration,
        active: form.querySelector('#svcActive').checked
      };
      if (editing) {
        await adminApi(`/api/admin/services/${encodeURIComponent(service.id)}`, { method: 'PUT', body });
        toast('Serviço atualizado.', 'success');
      } else {
        await adminApi('/api/admin/services', { method: 'POST', body });
        toast('Serviço criado.', 'success');
      }
      await loadOverview();
    });
  }

  async function deleteService(service) {
    const ok = await confirmAction({
      title: 'Excluir serviço?',
      text: `O serviço "${service.name}" deixará de aparecer para agendamento. Agendamentos já existentes mantêm o nome e o preço registrados.`,
      okLabel: 'Excluir serviço',
      danger: true
    });
    if (!ok) return;
    try {
      await adminApi(`/api/admin/services/${encodeURIComponent(service.id)}`, { method: 'DELETE' });
      toast('Serviço excluído.', 'success');
      await loadOverview();
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Não foi possível excluir o serviço.', 'error');
    }
  }

  /* ------------------------------ profissionais ------------------------------ */

  function renderBarbersList() {
    const barbers = state.overview.barbers;
    if (!barbers.length) {
      el.barbersList.innerHTML = '<div class="empty-state"><strong>Nenhum profissional cadastrado</strong>Clique em "Novo profissional" para montar sua equipe.</div>';
      return;
    }
    el.barbersList.innerHTML = barbers.map((b) => {
      const days = b.workDays.map((d) => WEEKDAY_SHORT[d]).join(', ');
      return `<div class="manage-item${b.active ? '' : ' is-inactive'}">
        <span class="avatar avatar-sm" style="background:${safeColor(b.color)}">${escapeHtml(initials(b.name))}</span>
        <div class="manage-main">
          <div class="manage-title">
            <h4>${escapeHtml(b.name)}</h4>
            <span class="pill ${b.active ? 'pill-active' : 'pill-inactive'}">${b.active ? 'Ativo' : 'Inativo'}</span>
          </div>
          ${b.specialty ? `<p class="manage-desc">${escapeHtml(b.specialty)}${b.bio ? ` — ${escapeHtml(b.bio)}` : ''}</p>` : (b.bio ? `<p class="manage-desc">${escapeHtml(b.bio)}</p>` : '')}
          <div class="manage-meta"><span>Atende: ${escapeHtml(days)}</span></div>
        </div>
        <div class="manage-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit-barber" data-id="${escapeHtml(b.id)}">Editar</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete-barber" data-id="${escapeHtml(b.id)}">Excluir</button>
        </div>
      </div>`;
    }).join('');
  }

  function openBarberDialog(barber) {
    const editing = Boolean(barber);
    const b = barber || { name: '', specialty: '', bio: '', color: '#c8963e', workDays: [1, 2, 3, 4, 5, 6], active: true };
    const dayChecks = WEEKDAY_SHORT.map((name, d) => (
      `<label class="day-check"><input type="checkbox" value="${d}"${b.workDays.includes(d) ? ' checked' : ''}> ${name}</label>`
    )).join('');
    const html = `
      <form id="modalForm" class="modal-form" novalidate>
        <div class="field">
          <label for="barberName">Nome do profissional *</label>
          <input id="barberName" maxlength="80" value="${escapeHtml(b.name)}" placeholder="Ex.: Rafael Souza" required>
        </div>
        <div class="field">
          <label for="barberSpecialty">Especialidade</label>
          <input id="barberSpecialty" maxlength="100" value="${escapeHtml(b.specialty)}" placeholder="Ex.: Cortes clássicos e degradê">
        </div>
        <div class="field">
          <label for="barberBio">Apresentação curta</label>
          <textarea id="barberBio" rows="2" maxlength="300" placeholder="Conte um pouco sobre a experiência do profissional">${escapeHtml(b.bio)}</textarea>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="barberColor">Cor do avatar</label>
            <input id="barberColor" type="color" value="${safeColor(b.color)}">
          </div>
          <div class="field" style="justify-content:flex-end">
            <label class="check-line" style="margin-bottom:12px"><input type="checkbox" id="barberActive"${b.active ? ' checked' : ''}> Profissional ativo</label>
          </div>
        </div>
        <div class="field">
          <label>Dias de atendimento *</label>
          <div class="day-checks" id="barberDays">${dayChecks}</div>
        </div>
        <p class="form-error hidden" id="modalError" role="alert"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close-dialog>Cancelar</button>
          <button type="submit" class="btn btn-primary">${editing ? 'Salvar alterações' : 'Criar profissional'}</button>
        </div>
      </form>`;
    openModal(editing ? 'Editar profissional' : 'Novo profissional', html, async (form) => {
      const name = form.querySelector('#barberName').value.trim();
      const workDays = $$('#barberDays input:checked', form).map((input) => Number(input.value));
      if (name.length < 2) throw new Error('Informe o nome do profissional.');
      if (!workDays.length) throw new Error('Selecione ao menos um dia de atendimento.');
      const body = {
        name,
        specialty: form.querySelector('#barberSpecialty').value.trim(),
        bio: form.querySelector('#barberBio').value.trim(),
        color: form.querySelector('#barberColor').value,
        workDays,
        active: form.querySelector('#barberActive').checked
      };
      if (editing) {
        await adminApi(`/api/admin/barbers/${encodeURIComponent(barber.id)}`, { method: 'PUT', body });
        toast('Profissional atualizado.', 'success');
      } else {
        await adminApi('/api/admin/barbers', { method: 'POST', body });
        toast('Profissional criado.', 'success');
      }
      await loadOverview();
    });
  }

  async function deleteBarber(barber) {
    const ok = await confirmAction({
      title: 'Excluir profissional?',
      text: `"${barber.name}" deixará de aparecer para novos agendamentos. Agendamentos existentes mantêm o nome registrado.`,
      okLabel: 'Excluir profissional',
      danger: true
    });
    if (!ok) return;
    try {
      await adminApi(`/api/admin/barbers/${encodeURIComponent(barber.id)}`, { method: 'DELETE' });
      toast('Profissional excluído.', 'success');
      await loadOverview();
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Não foi possível excluir o profissional.', 'error');
    }
  }

  /* ------------------------------ configurações ------------------------------ */

  function populateSettingsForm() {
    const s = state.overview && state.overview.settings;
    if (!s) return;
    document.getElementById('setShopName').value = s.shopName || '';
    document.getElementById('setTagline').value = s.tagline || '';
    document.getElementById('setAddress').value = s.address || '';
    document.getElementById('setPhone').value = s.phone || '';
    document.getElementById('setWhatsapp').value = s.whatsapp || '';
    document.getElementById('setInstagram').value = s.instagram || '';
    document.getElementById('setSlotInterval').value = String(s.slotInterval || 30);
    el.hoursEditor.innerHTML = (s.hours || []).map((h, dow) => `
      <div class="hour-row${h.closed ? ' is-closed' : ''}" data-dow="${dow}">
        <strong>${escapeHtml(WEEKDAY_LONG[dow])}</strong>
        <input type="time" class="hour-open" value="${escapeHtml(h.open || '09:00')}" aria-label="Abertura ${escapeHtml(WEEKDAY_LONG[dow])}">
        <input type="time" class="hour-close" value="${escapeHtml(h.close || '18:00')}" aria-label="Fechamento ${escapeHtml(WEEKDAY_LONG[dow])}">
        <label class="closed-toggle"><input type="checkbox" class="hour-closed"${h.closed ? ' checked' : ''}> Fechado</label>
      </div>`).join('');
    state.settingsDirty = false;
    el.settingsError.classList.add('hidden');
  }

  async function saveSettings(event) {
    event.preventDefault();
    el.settingsError.classList.add('hidden');
    const val = (id) => document.getElementById(id).value.trim();
    const hours = $$('.hour-row', el.hoursEditor).map((row) => ({
      open: row.querySelector('.hour-open').value,
      close: row.querySelector('.hour-close').value,
      closed: row.querySelector('.hour-closed').checked
    }));
    const body = {
      shopName: val('setShopName'),
      tagline: val('setTagline'),
      address: val('setAddress'),
      phone: val('setPhone'),
      whatsapp: val('setWhatsapp'),
      instagram: val('setInstagram'),
      slotInterval: Number(val('setSlotInterval')),
      hours
    };
    if (body.shopName.length < 2) {
      el.settingsError.textContent = 'Informe o nome da barbearia.';
      el.settingsError.classList.remove('hidden');
      return;
    }
    el.saveSettingsBtn.disabled = true;
    el.saveSettingsBtn.textContent = 'Salvando...';
    try {
      await adminApi('/api/admin/settings', { method: 'PUT', body });
      state.settingsDirty = false;
      await loadOverview();
      toast('Configurações salvas com sucesso.', 'success');
    } catch (err) {
      if (err.status !== 401) {
        el.settingsError.textContent = err.message || 'Não foi possível salvar as configurações.';
        el.settingsError.classList.remove('hidden');
      }
    } finally {
      el.saveSettingsBtn.disabled = false;
      el.saveSettingsBtn.textContent = 'Salvar configurações';
    }
  }

  async function savePassword(event) {
    event.preventDefault();
    el.passwordError.classList.add('hidden');
    const currentPassword = document.getElementById('currentPassword').value;
    const newPassword = document.getElementById('newPassword').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    const fail = (msg) => {
      el.passwordError.textContent = msg;
      el.passwordError.classList.remove('hidden');
    };
    if (!currentPassword) return fail('Informe sua senha atual.');
    if (newPassword.length < 6) return fail('A nova senha deve ter ao menos 6 caracteres.');
    if (newPassword !== confirmPassword) return fail('A confirmação não confere com a nova senha.');
    el.savePasswordBtn.disabled = true;
    el.savePasswordBtn.textContent = 'Alterando...';
    try {
      const data = await adminApi('/api/admin/password', { method: 'POST', body: { currentPassword, newPassword } });
      el.passwordForm.reset();
      toast(data.message || 'Senha alterada com sucesso.', 'success');
    } catch (err) {
      if (err.status !== 401) fail(err.message || 'Não foi possível alterar a senha.');
    } finally {
      el.savePasswordBtn.disabled = false;
      el.savePasswordBtn.textContent = 'Alterar senha';
    }
  }

  /* ------------------------------ modal genérico ------------------------------ */

  function openModal(title, contentHtml, onSubmit) {
    el.adminDialogTitle.textContent = title;
    el.adminDialogContent.innerHTML = contentHtml;
    const form = document.getElementById('modalForm');
    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorEl = form.querySelector('#modalError');
        if (errorEl) {
          errorEl.textContent = '';
          errorEl.classList.add('hidden');
        }
        const submitBtn = form.querySelector('button[type="submit"]');
        const originalLabel = submitBtn ? submitBtn.textContent : '';
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';
        }
        try {
          await onSubmit(form);
          if (el.adminDialog.open) el.adminDialog.close();
        } catch (err) {
          if (err.status === 401) {
            el.adminDialog.close();
            return;
          }
          if (errorEl) {
            errorEl.textContent = err.message || 'Não foi possível salvar.';
            errorEl.classList.remove('hidden');
          } else {
            toast(err.message || 'Não foi possível salvar.', 'error');
          }
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = originalLabel;
          }
        }
      });
    }
    if (!el.adminDialog.open) el.adminDialog.showModal();
    setTimeout(() => {
      const first = el.adminDialogContent.querySelector('input:not([type="hidden"]), textarea, select');
      if (first) first.focus();
    }, 40);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
