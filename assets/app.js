// Общий код всех страниц: тема, сообщения, копирование, запросы к API и форма входа.
// Подключается в <head> без defer, чтобы сохранённая тема применилась до первой отрисовки.
window.ZXC = (() => {
  'use strict';
  const THEME_KEY = 'zxc-theme';
  const ORDERS_KEY = 'zxc-orders';
  const root = document.documentElement;
  const TARIFFS = { '30': '30 дней', '90': '90 дней', forever: 'Навсегда' };

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* приватный режим */ } },
  };

  /* ---------- Тема ---------- */
  function setTheme(theme) {
    const value = theme === 'red' ? 'red' : 'purple';
    root.dataset.theme = value;
    document.querySelectorAll('[data-set-theme]').forEach(button => {
      const active = button.dataset.setTheme === value;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    document.dispatchEvent(new CustomEvent('zxc-theme', { detail: value }));
  }
  setTheme(store.get(THEME_KEY));
  document.addEventListener('DOMContentLoaded', () => setTheme(root.dataset.theme));
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-set-theme]');
    if (!button) return;
    store.set(THEME_KEY, button.dataset.setTheme);
    setTheme(button.dataset.setTheme);
  });
  // Смена темы в одной вкладке сразу видна в остальных.
  window.addEventListener('storage', event => { if (event.key === THEME_KEY) setTheme(event.newValue); });

  /* ---------- Мелочи ---------- */
  let toastEl;
  let toastTimer;
  function toast(message) {
    if (!toastEl) {
      toastEl = el('div', { className: 'zx-toast', role: 'status' });
      document.body.append(toastEl);
    }
    toastEl.textContent = message;
    requestAnimationFrame(() => toastEl.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (name in node) node[name] = value; else node.setAttribute(name, value);
    }
    node.append(...children);
    return node;
  }

  async function copy(text, done = 'Скопировано') {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el('textarea', { value: text });
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) { toast('Не удалось скопировать. Выделите текст вручную.'); return; }
    }
    toast(done);
  }

  async function api(path, body) {
    let response;
    try {
      response = await fetch(`/api/${path}`, body === undefined ? { cache: 'no-store' } : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch {
      throw new Error('Нет связи с сервером. Проверьте интернет.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(data.error || 'Сервис временно недоступен'), { status: response.status, data });
    }
    return data;
  }

  const date = (value, time) => (value ? new Date(value).toLocaleString('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  }) : '');

  function timeLeft(expiresAt) {
    if (!expiresAt) return 'Бессрочно';
    const hours = Math.floor((new Date(expiresAt) - Date.now()) / 3600000);
    if (hours < 0) return 'Срок истёк';
    return hours >= 24 ? `${Math.floor(hours / 24)} дн. ${hours % 24} ч.` : `${hours} ч.`;
  }

  /* ---------- Гостевые заказы этого браузера ---------- */
  const orders = () => { try { return JSON.parse(store.get(ORDERS_KEY)) || []; } catch { return []; } };
  function rememberOrder(id) { store.set(ORDERS_KEY, JSON.stringify([...new Set([id, ...orders()])].slice(0, 10))); }
  async function claimOrders() {
    const left = [];
    for (const id of orders()) {
      try { await api('account/claim', { order_id: id }); } catch (error) {
        // 404: заказ ещё не оплачен, попробуем позже. Чужие и ошибочные больше не трогаем.
        if (error.status !== 409 && error.status !== 400) left.push(id);
      }
    }
    store.set(ORDERS_KEY, JSON.stringify(left));
  }

  /* ---------- Форма входа и регистрации ---------- */
  function mountAuth(box, onDone) {
    let mode = 'login';
    const tabLogin = el('button', { type: 'button', className: 'zx-tab', textContent: 'Вход' });
    const tabRegister = el('button', { type: 'button', className: 'zx-tab', textContent: 'Регистрация' });
    const email = el('input', { id: 'auth-email', className: 'zx-input', type: 'email', autocomplete: 'email', required: true, maxLength: 254 });
    const password = el('input', { id: 'auth-password', className: 'zx-input', type: 'password', required: true, maxLength: 72 });
    const passwordLabel = el('label', { className: 'zx-label', htmlFor: 'auth-password' });
    const message = el('p', { className: 'zx-msg', role: 'alert' });
    const submit = el('button', { type: 'submit', className: 'zx-btn primary wide' });
    const forgot = el('button', { type: 'button', className: 'zx-link' });
    const form = el('form', { noValidate: true },
      el('div', { className: 'zx-tabs' }, tabLogin, tabRegister),
      el('label', { className: 'zx-label', htmlFor: 'auth-email', textContent: 'Email' }), email,
      passwordLabel, password, message, submit, forgot);

    function setMode(next) {
      mode = next;
      const reset = mode === 'forgot';
      tabLogin.setAttribute('aria-pressed', String(mode === 'login'));
      tabRegister.setAttribute('aria-pressed', String(mode === 'register'));
      password.hidden = passwordLabel.hidden = reset;
      password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
      passwordLabel.textContent = mode === 'register' ? 'Пароль (не менее 8 символов)' : 'Пароль';
      submit.textContent = { login: 'Войти', register: 'Создать аккаунт', forgot: 'Отправить письмо' }[mode];
      forgot.textContent = reset ? 'Вернуться ко входу' : 'Забыли пароль?';
      forgot.hidden = mode === 'register';
      show('');
    }
    function show(text, good) { message.textContent = text; message.classList.toggle('good', Boolean(good)); }

    tabLogin.onclick = () => setMode('login');
    tabRegister.onclick = () => setMode('register');
    forgot.onclick = () => setMode(mode === 'forgot' ? 'login' : 'forgot');
    form.onsubmit = async event => {
      event.preventDefault();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { show('Укажите корректный Email'); email.focus(); return; }
      if (mode !== 'forgot' && password.value.length < (mode === 'register' ? 8 : 1)) {
        show(mode === 'register' ? 'Пароль должен быть не короче 8 символов' : 'Введите пароль'); password.focus(); return;
      }
      submit.disabled = true;
      show('');
      try {
        await api(`account/${mode}`, { email: email.value, password: password.value });
        if (mode === 'forgot') show('Если такой аккаунт есть, письмо со ссылкой уже отправлено.', true);
        else { await claimOrders(); await onDone(); }
      } catch (error) { show(error.message); } finally { submit.disabled = false; }
    };
    setMode('login');
    box.replaceChildren(form);
  }

  return { toast, el, copy, api, date, timeLeft, TARIFFS, rememberOrder, claimOrders, mountAuth };
})();
