'use strict';

/* Utilitários compartilhados pelas páginas do cliente e do painel. */
(function () {
  const TOKEN_KEY = 'barbearia_admin_token';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const formatBRL = (value) => brl.format(Number(value) || 0);

  const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const WEEKDAY_LONG = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
  const MONTH_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

  function parseDateStr(dateStr) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
  }

  function toDateStr(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function todayStr() {
    return toDateStr(new Date());
  }

  function addDaysStr(dateStr, days) {
    const d = parseDateStr(dateStr);
    d.setDate(d.getDate() + days);
    return toDateStr(d);
  }

  function formatDateBR(dateStr) {
    const [y, m, d] = String(dateStr).split('-');
    return `${d}/${m}/${y}`;
  }

  function formatDateLong(dateStr) {
    const d = parseDateStr(dateStr);
    return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function formatDateShort(dateStr) {
    const d = parseDateStr(dateStr);
    return `${WEEKDAY_SHORT[d.getDay()]}, ${String(d.getDate()).padStart(2, '0')} ${MONTH_SHORT[d.getMonth()]}`;
  }

  function digits(value) {
    return String(value || '').replace(/\D/g, '');
  }

  function formatPhone(value) {
    const d = digits(value).slice(0, 13);
    if (!d) return '';
    if (d.length <= 2) return `(${d}`;
    if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    if (d.length <= 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    return `+${d.slice(0, 2)} (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  }

  function formatPhoneDisplay(value) {
    const d = digits(value);
    if (d.length === 13 && d.startsWith('55')) {
      return `(${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
    }
    return formatPhone(d);
  }

  function safeColor(value) {
    return /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? value : '#c8963e';
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  const STATUS_LABELS = {
    scheduled: 'Agendado',
    completed: 'Concluído',
    cancelled: 'Cancelado',
    no_show: 'Não compareceu'
  };

  function statusBadge(status) {
    const label = STATUS_LABELS[status] || status;
    const cls = Object.prototype.hasOwnProperty.call(STATUS_LABELS, status) ? status : 'no_show';
    return `<span class="status-badge status-${cls}">${escapeHtml(label)}</span>`;
  }

  function getToken() {
    try { return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; }
  }

  function setToken(token, remember) {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(TOKEN_KEY);
      if (token) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
    } catch (_) { /* armazenamento indisponível */ }
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
    const init = { method: options.method || 'GET', headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.auth) {
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (_) {
      const err = new Error('Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.');
      err.status = 0;
      throw err;
    }
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Erro ${res.status} ao processar a solicitação.`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(message, type = '') {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.className = `toast show${type ? ` toast-${type}` : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3400);
  }

  function confirmAction({ title = 'Confirmar', text = 'Tem certeza?', okLabel = 'Confirmar', danger = true } = {}) {
    return new Promise((resolve) => {
      const dialog = $('#confirmDialog');
      if (!dialog || typeof dialog.showModal !== 'function') {
        resolve(window.confirm(`${title}\n\n${text}`));
        return;
      }
      $('#confirmTitle').textContent = title;
      $('#confirmText').textContent = text;
      const okBtn = $('#confirmOkBtn');
      okBtn.textContent = okLabel;
      okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
      dialog.returnValue = 'cancel';
      const onClose = () => resolve(dialog.returnValue === 'ok');
      dialog.addEventListener('close', onClose, { once: true });
      dialog.showModal();
    });
  }

  function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA opcional */ });
    });
  }

  function setupInstallButton(button) {
    if (!button) return;
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredPrompt = event;
      button.classList.remove('hidden');
    });
    button.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (_) { /* ignora */ }
      deferredPrompt = null;
      button.classList.add('hidden');
    });
    window.addEventListener('appinstalled', () => button.classList.add('hidden'));
  }

  window.App = {
    $, $$, escapeHtml, formatBRL, WEEKDAY_SHORT, WEEKDAY_LONG, MONTH_SHORT,
    parseDateStr, toDateStr, todayStr, addDaysStr, formatDateBR, formatDateLong, formatDateShort,
    digits, formatPhone, formatPhoneDisplay, safeColor, initials, STATUS_LABELS, statusBadge,
    getToken, setToken, api, toast, confirmAction, initServiceWorker, setupInstallButton
  };
})();
