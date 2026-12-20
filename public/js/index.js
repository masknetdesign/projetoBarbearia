'use strict';

(function () {
  const {
    $, $$, escapeHtml, formatBRL, WEEKDAY_SHORT, MONTH_SHORT,
    parseDateStr, todayStr, addDaysStr, formatDateBR, formatDateLong,
    digits, formatPhone, formatPhoneDisplay, safeColor, initials, statusBadge,
    api, toast, confirmAction, initServiceWorker, setupInstallButton
  } = window.App;

  const state = {
    config: null,
    step: 1,
    service: null,
    barber: null,
    date: null,
    time: null,
    availability: null,
    availabilityLoading: false,
    datePickToken: 0,
    availReq: 0,
    lookupResults: null,
    lastAppointment: null
  };

  const el = {};

  function cacheElements() {
    [
      'brandName', 'brandTagline', 'heroTitle', 'heroTagline', 'heroAddress', 'heroPhone',
      'bookingLoading', 'bookingError', 'bookingErrorText', 'retryConfigBtn', 'bookingWizard',
      'bookingSuccess', 'bookingSummary', 'bookingSteps', 'serviceGrid', 'barberGrid',
      'dateScroller', 'customDate', 'slotsArea', 'slotsHint', 'slotsGrid', 'step4Summary',
      'bookingForm', 'customerName', 'customerPhone', 'customerNotes', 'nameError', 'phoneError',
      'bookingFormError', 'confirmBtn', 'lookupForm', 'lookupQuery', 'lookupBtn', 'lookupError',
      'lookupResults', 'hoursList', 'addressText', 'phoneText', 'socialText', 'whatsappLink',
      'footerShopName', 'year', 'toast', 'installBtn'
    ].forEach((id) => { el[id] = document.getElementById(id); });
    el.steps = $$('.wizard-step');
    el.stepItems = $$('#bookingSteps li');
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

  /* ------------------------------ inicialização ------------------------------ */

  function init() {
    cacheElements();
    initServiceWorker();
    setupInstallButton(el.installBtn);
    el.year.textContent = new Date().getFullYear();
    bindEvents();
    loadConfig();
  }

  function bindEvents() {
    el.retryConfigBtn.addEventListener('click', loadConfig);

    el.serviceGrid.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-service-id]');
      if (!btn || !state.config) return;
      const svc = state.config.services.find((s) => s.id === btn.dataset.serviceId);
      if (svc) selectService(svc);
    });

    el.barberGrid.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-barber-id]');
      if (!btn || !state.config) return;
      const barber = state.config.barbers.find((b) => b.id === btn.dataset.barberId);
      if (barber) selectBarber(barber);
    });

    el.bookingWizard.addEventListener('click', (event) => {
      const back = event.target.closest('[data-back]');
      if (back) goStep(Number(back.dataset.back));
    });

    el.dateScroller.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-date]');
      if (!chip || chip.disabled) return;
      state.datePickToken++;
      loadAvailability(chip.dataset.date);
    });

    el.customDate.addEventListener('change', () => {
      const value = el.customDate.value;
      if (!value) return;
      state.datePickToken++;
      loadAvailability(value);
    });

    el.slotsArea.addEventListener('click', (event) => {
      const slot = event.target.closest('[data-time]');
      if (slot) {
        state.time = slot.dataset.time;
        renderSlots();
        updateSideSummary();
        renderStep4Summary();
        goStep(4);
        return;
      }
      if (event.target.closest('[data-action="retry-availability"]') && state.date) {
        loadAvailability(state.date);
      }
    });

    el.customerPhone.addEventListener('input', () => {
      el.customerPhone.value = formatPhone(el.customerPhone.value);
      el.phoneError.textContent = '';
      el.customerPhone.classList.remove('is-invalid');
    });
    el.customerName.addEventListener('input', () => {
      el.nameError.textContent = '';
      el.customerName.classList.remove('is-invalid');
    });

    el.bookingForm.addEventListener('submit', submitBooking);
    el.bookingSuccess.addEventListener('click', handleSuccessAction);

    el.lookupForm.addEventListener('submit', handleLookup);
    el.lookupResults.addEventListener('click', handleLookupAction);
  }

  /* ------------------------------ carregamento / dados da loja ------------------------------ */

  async function loadConfig() {
    el.bookingLoading.classList.remove('hidden');
    el.bookingError.classList.add('hidden');
    el.bookingWizard.classList.add('hidden');
    el.bookingSuccess.classList.add('hidden');

    try {
      const data = await api('/api/config');
      state.config = data;
      state.service = null;
      state.barber = null;
      state.date = null;
      state.time = null;
      state.availability = null;
      renderStaticInfo();
      el.bookingLoading.classList.add('hidden');
      if (!data.services.length || !data.barbers.length) {
        el.bookingError.classList.remove('hidden');
        el.bookingErrorText.textContent = !data.services.length
          ? 'Ainda não há serviços cadastrados. Fale com a barbearia.'
          : 'Ainda não há profissionais disponíveis para agendamento.';
        el.retryConfigBtn.classList.add('hidden');
        return;
      }
      el.retryConfigBtn.classList.remove('hidden');
      el.bookingWizard.classList.remove('hidden');
      renderServices();
      renderBarbers();
      const today = todayStr();
      el.customDate.min = today;
      el.customDate.max = addDaysStr(today, 90);
      el.customDate.value = '';
      el.step4Summary.innerHTML = '';
      el.bookingForm.reset();
      goStep(1);
      updateSideSummary();
    } catch (err) {
      el.bookingLoading.classList.add('hidden');
      el.bookingError.classList.remove('hidden');
      el.bookingErrorText.textContent = err.message || 'Verifique sua conexão e tente novamente.';
    }
  }

  function renderStaticInfo() {
    const s = state.config.settings;
    document.title = `${s.shopName} — Agendamento Online`;
    el.brandName.textContent = s.shopName;
    el.footerShopName.textContent = s.shopName;
    if (s.tagline) el.heroTagline.textContent = s.tagline;
    el.heroAddress.textContent = s.address || 'Endereço a confirmar';
    el.heroPhone.textContent = s.phone || '';
    el.heroPhone.classList.toggle('hidden', !s.phone);
    el.addressText.textContent = s.address || '';
    el.phoneText.textContent = s.phone ? `Telefone: ${s.phone}` : '';
    el.socialText.textContent = s.instagram ? `Instagram: ${s.instagram}` : '';
    if (s.whatsapp) {
      el.whatsappLink.href = `https://wa.me/${digits(s.whatsapp)}?text=${encodeURIComponent(`Olá! Gostaria de informações sobre a ${s.shopName}.`)}`;
      el.whatsappLink.classList.remove('hidden');
    } else {
      el.whatsappLink.classList.add('hidden');
    }

    const dowToday = parseDateStr(todayStr()).getDay();
    el.hoursList.innerHTML = (s.hours || []).map((h, dow) => {
      const name = window.App.WEEKDAY_LONG[dow];
      const closed = h.closed;
      return `<li class="${dow === dowToday ? 'is-today' : ''}${closed ? ' is-closed' : ''}">
        <span>${escapeHtml(name)}</span>
        <span>${closed ? 'Fechado' : `${escapeHtml(h.open)} às ${escapeHtml(h.close)}`}</span>
      </li>`;
    }).join('');
  }

  /* ------------------------------ passo 1: serviços ------------------------------ */

  function renderServices() {
    const services = state.config.services;
    el.serviceGrid.innerHTML = services.map((s) => {
      const active = state.service && state.service.id === s.id;
      return `<button type="button" class="service-card${active ? ' is-selected' : ''}" data-service-id="${escapeHtml(s.id)}" aria-pressed="${active}">
        <span class="svc-top"><span class="svc-name">${escapeHtml(s.name)}</span><span class="svc-price">${formatBRL(s.price)}</span></span>
        ${s.description ? `<span class="svc-desc">${escapeHtml(s.description)}</span>` : ''}
        <span class="svc-meta">${escapeHtml(durationLabel(s.duration))}</span>
      </button>`;
    }).join('');
  }

  function selectService(svc) {
    state.service = svc;
    state.time = null;
    state.date = null;
    state.availability = null;
    renderServices();
    updateSideSummary();
    goStep(2);
  }

  /* ------------------------------ passo 2: profissionais ------------------------------ */

  function renderBarbers() {
    const barbers = state.config.barbers;
    el.barberGrid.innerHTML = barbers.map((b) => {
      const active = state.barber && state.barber.id === b.id;
      const days = b.workDays.map((d) => WEEKDAY_SHORT[d]).join(', ');
      return `<button type="button" class="barber-card${active ? ' is-selected' : ''}" data-barber-id="${escapeHtml(b.id)}" aria-pressed="${active}">
        <span class="avatar" style="background:${safeColor(b.color)}">${escapeHtml(initials(b.name))}</span>
        <span class="barber-info">
          <strong>${escapeHtml(b.name)}</strong>
          ${b.specialty ? `<span class="barber-spec">${escapeHtml(b.specialty)}</span>` : ''}
          ${b.bio ? `<span class="barber-bio">${escapeHtml(b.bio)}</span>` : ''}
          <span class="barber-days">Atende: ${escapeHtml(days)}</span>
        </span>
      </button>`;
    }).join('');
  }

  function selectBarber(barber) {
    state.barber = barber;
    state.date = null;
    state.time = null;
    state.availability = null;
    renderBarbers();
    updateSideSummary();
    goStep(3);
    renderDateScroller();
    startDateSelection();
  }

  /* ------------------------------ passo 3: data e horário ------------------------------ */

  function buildDates(count = 30) {
    const today = todayStr();
    const out = [];
    for (let i = 0; i < count; i++) {
      const date = addDaysStr(today, i);
      const dow = parseDateStr(date).getDay();
      const hours = state.config.settings.hours[dow];
      const openDay = hours && !hours.closed;
      const barberWorks = state.barber.workDays.includes(dow);
      out.push({ date, dow, enabled: openDay && barberWorks, reason: !openDay ? 'Fechado' : !barberWorks ? 'Profissional não atende' : '' });
    }
    return out;
  }

  function renderDateScroller() {
    if (!state.config || !state.barber) return;
    const dates = buildDates(30);
    el.dateScroller.innerHTML = dates.map(({ date, dow, enabled, reason }) => {
      const d = parseDateStr(date);
      const selected = state.date === date;
      return `<button type="button" class="date-chip${selected ? ' is-selected' : ''}" data-date="${escapeHtml(date)}"
        ${enabled ? '' : `disabled title="${escapeHtml(reason)}"`} aria-pressed="${selected}">
        <span class="dc-week">${date === todayStr() ? 'Hoje' : WEEKDAY_SHORT[dow]}</span>
        <span class="dc-day">${String(d.getDate()).padStart(2, '0')}</span>
        <span class="dc-month">${MONTH_SHORT[d.getMonth()]}</span>
      </button>`;
    }).join('');
    if (state.date) el.customDate.value = state.date;
  }

  async function startDateSelection() {
    const token = ++state.datePickToken;
    const today = todayStr();
    el.customDate.min = today;
    el.customDate.max = addDaysStr(today, 90);
    state.date = null;
    state.time = null;
    state.availability = null;
    renderDateScroller();
    updateSideSummary();
    setSlotsLoading();

    const dates = buildDates(30).filter((d) => d.enabled);
    if (!dates.length) {
      state.availability = { closed: true, reason: 'no_dates' };
      renderSlots();
      return;
    }

    for (const candidate of dates.slice(0, 10)) {
      if (token !== state.datePickToken) return;
      try {
        const av = await bookingAvailability(candidate.date);
        if (token !== state.datePickToken) return;
        if (av.slots && av.slots.length > 0) {
          state.date = candidate.date;
          state.availability = av;
          renderDateScroller();
          renderSlots();
          updateSideSummary();
          return;
        }
        if (!state.date) state.date = candidate.date;
      } catch (_) {
        if (token !== state.datePickToken) return;
        if (!state.date) state.date = candidate.date;
      }
    }
    if (token !== state.datePickToken) return;
    // Nenhuma das datas testadas tinha vaga: carrega a primeira para exibir o aviso adequado.
    state.date = dates[0].date;
    renderDateScroller();
    updateSideSummary();
    loadAvailability(dates[0].date);
  }

  function availabilityUrl(date) {
    const params = new URLSearchParams({ date, serviceId: state.service.id, barberId: state.barber.id });
    return `/api/availability?${params.toString()}`;
  }

  async function bookingAvailability(date) {
    const result = await api(availabilityUrl(date));
    return result;
  }

  function setSlotsLoading() {
    el.slotsHint.textContent = 'Carregando horários disponíveis...';
    el.slotsGrid.innerHTML = '<div class="slots-note" style="grid-column:1/-1"><span class="spinner" aria-hidden="true"></span><span>Consultando a agenda...</span></div>';
  }

  async function loadAvailability(date) {
    state.date = date;
    state.time = null;
    state.availability = null;
    el.customDate.value = date || '';
    renderDateScroller();
    updateSideSummary();
    if (!date) return;
    const req = ++state.availReq;
    setSlotsLoading();
    try {
      const av = await bookingAvailability(date);
      if (req !== state.availReq) return;
      state.availability = av;
      renderSlots();
    } catch (err) {
      if (req !== state.availReq) return;
      state.availability = { error: err.message || 'Não foi possível carregar os horários.' };
      renderSlots();
    }
  }

  function renderSlots() {
    const av = state.availability;
    el.slotsGrid.innerHTML = '';
    if (!av) {
      el.slotsHint.textContent = 'Selecione uma data para ver os horários disponíveis.';
      return;
    }
    if (av.error) {
      el.slotsHint.textContent = '';
      el.slotsGrid.innerHTML = `<div class="slots-note" style="grid-column:1/-1"><div><strong>Não foi possível carregar os horários</strong>${escapeHtml(av.error)} <button type="button" class="btn btn-xs btn-outline" data-action="retry-availability" style="margin-left:8px">Tentar novamente</button></div></div>`;
      return;
    }
    if (av.closed) {
      const reasons = {
        past: ['Data passada', 'Escolha uma data a partir de hoje.'],
        far: ['Data muito distante', 'Agendamentos são permitidos com até 90 dias de antecedência.'],
        closed: ['Barbearia fechada', 'Não há atendimento nesta data. Escolha outro dia.'],
        barber_off: ['Profissional não atende neste dia', `${state.barber.name} não está disponível nesta data. Escolha outro dia ou outro profissional.`],
        no_dates: ['Sem datas disponíveis', 'Não encontramos datas de atendimento nos próximos 30 dias para este profissional.']
      };
      const [title, text] = reasons[av.reason] || ['Data indisponível', 'Escolha outra data.'];
      el.slotsHint.textContent = '';
      el.slotsGrid.innerHTML = `<div class="slots-note" style="grid-column:1/-1"><div><strong>${escapeHtml(title)}</strong>${escapeHtml(text)}</div></div>`;
      return;
    }
    if (!av.slots || !av.slots.length) {
      el.slotsHint.textContent = '';
      el.slotsGrid.innerHTML = '<div class="slots-note" style="grid-column:1/-1"><div><strong>Todos os horários estão ocupados</strong>Escolha outra data ou outro profissional.</div></div>';
      return;
    }
    el.slotsHint.textContent = `${cap(formatDateLong(av.date))} · ${av.slots.length} horário${av.slots.length > 1 ? 's' : ''} disponível${av.slots.length > 1 ? 'is' : ''} · Expediente ${av.open} às ${av.close}`;
    el.slotsGrid.innerHTML = av.slots.map((time) => {
      const selected = state.time === time;
      return `<button type="button" class="slot-btn${selected ? ' is-selected' : ''}" data-time="${escapeHtml(time)}" aria-pressed="${selected}">${escapeHtml(time)}</button>`;
    }).join('');
  }

  /* ------------------------------ resumo / navegação ------------------------------ */

  function updateSideSummary() {
    if (!state.service) {
      el.bookingSummary.innerHTML = '<h4>Resumo</h4><p class="muted">Suas escolhas aparecerão aqui.</p>';
      return;
    }
    const rows = [];
    rows.push(['Serviço', escapeHtml(state.service.name)]);
    if (state.barber) rows.push(['Profissional', escapeHtml(state.barber.name)]);
    if (state.date) rows.push(['Data', escapeHtml(formatDateBR(state.date))]);
    if (state.time) rows.push(['Horário', escapeHtml(state.time)]);
    el.bookingSummary.innerHTML = `<h4>Resumo</h4>
      ${rows.map(([label, value]) => `<div class="sum-row"><span>${label}</span><strong>${value}</strong></div>`).join('')}
      <div class="sum-divider"></div>
      <div class="sum-row sum-total"><span>Total</span><strong>${formatBRL(state.service.price)}</strong></div>`;
  }

  function renderStep4Summary() {
    const s = state.service;
    const b = state.barber;
    if (!s || !b || !state.date || !state.time) return;
    el.step4Summary.innerHTML = `
      <div class="sum-row"><span>Serviço</span><strong>${escapeHtml(s.name)}</strong></div>
      <div class="sum-row"><span>Profissional</span><strong>${escapeHtml(b.name)}</strong></div>
      <div class="sum-row"><span>Data</span><strong>${escapeHtml(cap(formatDateLong(state.date)))}</strong></div>
      <div class="sum-row"><span>Horário</span><strong>${escapeHtml(state.time)}</strong></div>
      <div class="sum-row"><span>Duração</span><strong>${escapeHtml(durationLabel(s.duration))}</strong></div>
      <div class="sum-divider"></div>
      <div class="sum-row sum-total"><span>Total</span><strong>${formatBRL(s.price)}</strong></div>`;
  }

  function goStep(step) {
    state.step = step;
    el.steps.forEach((section) => {
      section.classList.toggle('hidden', Number(section.dataset.step) !== step);
    });
    el.stepItems.forEach((item) => {
      const n = Number(item.dataset.step);
      item.classList.toggle('is-active', n === step);
      item.classList.toggle('is-done', n < step);
    });
    if (step === 3 && state.date) {
      el.customDate.value = state.date;
      renderSlots();
    }
    if (step === 4) renderStep4Summary();
    updateSideSummary();
    const card = $('#bookingCard');
    if (card && card.scrollIntoView && step > 1) {
      const rect = card.getBoundingClientRect();
      if (rect.top < 80 || rect.top > window.innerHeight * 0.55) {
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  /* ------------------------------ passo 4: confirmação ------------------------------ */

  async function submitBooking(event) {
    event.preventDefault();
    el.bookingFormError.classList.add('hidden');
    el.bookingFormError.textContent = '';
    el.nameError.textContent = '';
    el.phoneError.textContent = '';
    el.customerName.classList.remove('is-invalid');
    el.customerPhone.classList.remove('is-invalid');

    const name = el.customerName.value.trim();
    const phoneDigits = digits(el.customerPhone.value);
    let valid = true;
    if (name.length < 2) {
      el.nameError.textContent = 'Informe seu nome completo.';
      el.customerName.classList.add('is-invalid');
      valid = false;
    }
    if (phoneDigits.length < 10 || phoneDigits.length > 13) {
      el.phoneError.textContent = 'Informe um telefone com DDD, ex.: (11) 99999-0000.';
      el.customerPhone.classList.add('is-invalid');
      valid = false;
    }
    if (!valid) {
      (name.length < 2 ? el.customerName : el.customerPhone).focus();
      return;
    }

    el.confirmBtn.disabled = true;
    el.confirmBtn.textContent = 'Confirmando...';
    try {
      const data = await api('/api/appointments', {
        method: 'POST',
        body: {
          serviceId: state.service.id,
          barberId: state.barber.id,
          date: state.date,
          time: state.time,
          customerName: name,
          customerPhone: el.customerPhone.value.trim(),
          notes: el.customerNotes.value.trim()
        }
      });
      state.lastAppointment = data.appointment;
      showSuccess(data.appointment);
    } catch (err) {
      if (err.status === 409) {
        toast(err.message, 'error');
        state.time = null;
        updateSideSummary();
        goStep(3);
        loadAvailability(state.date);
      } else {
        el.bookingFormError.textContent = err.message || 'Não foi possível concluir o agendamento.';
        el.bookingFormError.classList.remove('hidden');
      }
    } finally {
      el.confirmBtn.disabled = false;
      el.confirmBtn.textContent = 'Confirmar agendamento';
    }
  }

  function showSuccess(apt) {
    const s = state.config.settings;
    el.bookingWizard.classList.add('hidden');
    el.bookingLoading.classList.add('hidden');
    el.bookingError.classList.add('hidden');
    el.bookingSuccess.classList.remove('hidden');
    el.stepItems.forEach((item) => {
      item.classList.remove('is-active');
      item.classList.add('is-done');
    });

    let whatsappBtn = '';
    if (s.whatsapp) {
      const msg = `Olá! Acabei de agendar um horário: ${apt.serviceName} com ${apt.barberName} em ${formatDateBR(apt.date)} às ${apt.time}. Código: ${apt.code}.`;
      whatsappBtn = `<a class="btn btn-success" href="https://wa.me/${digits(s.whatsapp)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Avisar no WhatsApp</a>`;
    }

    el.bookingSuccess.innerHTML = `
      <div class="success-icon" aria-hidden="true">✓</div>
      <h3>Agendamento confirmado!</h3>
      <p>Seu horário está reservado. Guarde o código abaixo para consultar ou cancelar quando precisar.</p>
      <div class="code-box"><span>Código do agendamento</span><strong>${escapeHtml(apt.code)}</strong></div>
      <div class="success-details">
        <div class="sum-row"><span>Serviço</span><strong>${escapeHtml(apt.serviceName)}</strong></div>
        <div class="sum-row"><span>Profissional</span><strong>${escapeHtml(apt.barberName)}</strong></div>
        <div class="sum-row"><span>Data</span><strong>${escapeHtml(cap(formatDateLong(apt.date)))}</strong></div>
        <div class="sum-row"><span>Horário</span><strong>${escapeHtml(apt.time)}</strong></div>
        <div class="sum-row"><span>Cliente</span><strong>${escapeHtml(apt.customerName)}</strong></div>
        <div class="sum-row"><span>Duração</span><strong>${escapeHtml(durationLabel(apt.duration))}</strong></div>
        <div class="sum-divider"></div>
        <div class="sum-row sum-total"><span>Total</span><strong>${formatBRL(apt.price)}</strong></div>
      </div>
      <div class="success-actions">
        <button type="button" class="btn btn-primary" data-action="add-calendar">Adicionar ao calendário</button>
        ${whatsappBtn}
        <button type="button" class="btn btn-ghost" data-action="copy-code">Copiar código</button>
        <button type="button" class="btn btn-ghost" data-action="new-booking">Novo agendamento</button>
      </div>`;

    el.bookingSuccess.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Agendamento confirmado com sucesso!', 'success');
  }

  async function handleSuccessAction(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const apt = state.lastAppointment;
    if (!apt) return;

    if (action === 'add-calendar') {
      downloadCalendar(apt);
      toast('Arquivo de calendário gerado. Abra-o para adicionar o evento.', 'success');
    } else if (action === 'copy-code') {
      try {
        await navigator.clipboard.writeText(apt.code);
        toast('Código copiado!', 'success');
      } catch (_) {
        toast(`Anote seu código: ${apt.code}`);
      }
    } else if (action === 'new-booking') {
      resetBooking();
    }
  }

  function resetBooking() {
    state.service = null;
    state.barber = null;
    state.date = null;
    state.time = null;
    state.availability = null;
    state.lastAppointment = null;
    el.bookingSuccess.classList.add('hidden');
    el.bookingSuccess.innerHTML = '';
    el.bookingWizard.classList.remove('hidden');
    el.bookingForm.reset();
    el.bookingFormError.classList.add('hidden');
    el.nameError.textContent = '';
    el.phoneError.textContent = '';
    el.customerName.classList.remove('is-invalid');
    el.customerPhone.classList.remove('is-invalid');
    el.customDate.value = '';
    renderServices();
    renderBarbers();
    renderSlots();
    goStep(1);
    $('#agendar').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function icsDate(date) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function icsEscape(text) {
    return String(text || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }

  function downloadCalendar(apt) {
    const [y, m, d] = apt.date.split('-').map(Number);
    const [hh, mm] = apt.time.split(':').map(Number);
    const start = new Date(y, m - 1, d, hh, mm, 0);
    const end = new Date(start.getTime() + (Number(apt.duration) || 30) * 60000);
    const shop = state.config.settings.shopName;
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Projeto Barbearia//Agendamento//PT-BR',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:${apt.code}@barbearia.local`,
      `DTSTAMP:${icsDate(new Date())}`,
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${icsEscape(`${apt.serviceName} — ${shop}`)}`,
      `LOCATION:${icsEscape(state.config.settings.address || shop)}`,
      `DESCRIPTION:${icsEscape(`Código: ${apt.code}\nProfissional: ${apt.barberName}\nCliente: ${apt.customerName}`)}`,
      'END:VEVENT',
      'END:VCALENDAR'
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agendamento-${apt.code}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ------------------------------ meus agendamentos ------------------------------ */

  async function handleLookup(event) {
    event.preventDefault();
    el.lookupError.classList.add('hidden');
    el.lookupError.textContent = '';
    const query = el.lookupQuery.value.trim();
    if (!query) {
      showLookupError('Digite o código do agendamento ou seu telefone com DDD.');
      return;
    }
    const body = {};
    if (digits(query).length >= 10) {
      const number = digits(query);
      if (number.length < 10 || number.length > 13) {
        showLookupError('Telefone inválido. Informe DDD + número.');
        return;
      }
      body.phone = query;
    } else {
      const code = query.replace(/\s+/g, '').toUpperCase();
      if (code.length < 4) {
        showLookupError('Código inválido. Ele tem 6 caracteres, ex.: ABC123.');
        return;
      }
      body.code = code;
    }

    el.lookupBtn.disabled = true;
    el.lookupBtn.textContent = 'Consultando...';
    try {
      const data = await api('/api/appointments/lookup', { method: 'POST', body });
      state.lookupResults = data.appointments || [];
      renderLookupResults();
    } catch (err) {
      showLookupError(err.message || 'Não foi possível consultar agora.');
    } finally {
      el.lookupBtn.disabled = false;
      el.lookupBtn.textContent = 'Consultar';
    }
  }

  function showLookupError(message) {
    el.lookupError.textContent = message;
    el.lookupError.classList.remove('hidden');
  }

  function renderLookupResults() {
    const list = state.lookupResults || [];
    if (!list.length) {
      el.lookupResults.innerHTML = '<div class="empty-state"><strong>Nenhum agendamento encontrado</strong>Confira o código ou telefone informado e tente novamente.</div>';
      return;
    }
    el.lookupResults.innerHTML = list.map((apt, index) => {
      const canCancel = apt.status === 'scheduled';
      return `<article class="lookup-item${apt.status === 'cancelled' ? ' is-cancelled' : ''}">
        <div class="lookup-item-head">
          <h3>${escapeHtml(apt.serviceName)}</h3>
          ${statusBadge(apt.status)}
        </div>
        <div class="lookup-meta">
          <span>${escapeHtml(cap(formatDateLong(apt.date)))}</span>
          <span>${escapeHtml(apt.time)}</span>
          <span>${escapeHtml(apt.barberName)}</span>
          <span>${escapeHtml(durationLabel(apt.duration))}</span>
          <span>${formatBRL(apt.price)}</span>
        </div>
        <p class="lookup-notes">Código: <strong>${escapeHtml(apt.code)}</strong> · Cliente: ${escapeHtml(apt.customerName)}${apt.notes ? ` · Obs.: ${escapeHtml(apt.notes)}` : ''}</p>
        ${apt.status === 'scheduled' ? `<div class="lookup-actions">
          <button type="button" class="btn btn-danger-ghost btn-sm" data-action="cancel" data-index="${index}">Cancelar agendamento</button>
        </div>` : `<div class="lookup-actions">
          <button type="button" class="btn btn-outline btn-sm" data-action="rebook" data-index="${index}">Agendar novamente</button>
        </div>`}
      </article>`;
    }).join('');
  }

  async function handleLookupAction(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const index = Number(btn.dataset.index);
    const apt = (state.lookupResults || [])[index];
    if (!apt) return;

    if (btn.dataset.action === 'rebook') {
      resetBooking();
      return;
    }
    if (btn.dataset.action === 'cancel') {
      const ok = await confirmAction({
        title: 'Cancelar agendamento?',
        text: `Você quer cancelar ${apt.serviceName} em ${formatDateBR(apt.date)} às ${apt.time}? O horário voltará a ficar disponível para outros clientes.`,
        okLabel: 'Cancelar agendamento',
        danger: true
      });
      if (!ok) return;
      btn.disabled = true;
      btn.textContent = 'Cancelando...';
      try {
        const data = await api('/api/appointments/cancel', { method: 'POST', body: { code: apt.code, phone: apt.customerPhone } });
        state.lookupResults[index] = Object.assign({}, apt, data.appointment);
        renderLookupResults();
        toast(data.message || 'Agendamento cancelado.', 'success');
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Cancelar agendamento';
        toast(err.message || 'Não foi possível cancelar o agendamento.', 'error');
      }
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
