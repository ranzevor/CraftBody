import { createApi, element, message } from './shared.js';
const api = createApi(), form = element('#login-form'), status = element('#message');
const token = /** @type {HTMLInputElement} */ (element('#token')), mode = /** @type {HTMLSelectElement} */ (element('#mode'));
const submit = /** @type {HTMLButtonElement} */ (element('#submit'));
form.addEventListener('submit', async event => {
  event.preventDefault(); if (submit.disabled) return;
  submit.disabled = true; status.textContent = '正在验证…';
  const material = token.value; token.value = '';
  try { await api.post('/api/session', { mode: mode.value, token: material }); location.replace('/app.html'); }
  catch (error) { status.textContent = message(error); token.focus(); }
  finally { submit.disabled = false; }
});
window.addEventListener('pagehide', () => api.close(), { once: true });
void api.get('/api/session/status').then(value => { if (value.authenticated) location.replace('/app.html'); else status.textContent = '请输入登录材料。'; }, error => { status.textContent = message(error); });
