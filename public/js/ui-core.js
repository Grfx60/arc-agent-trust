/* Arc Agent Trust: yönetim girişi, adres yönlendirme ve paylaşım altyapısı. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const ADMIN_PAGES = new Set(['watchlist', 'webhooks', 'blacklist']);
  const ADMIN_API = /^\/api\/(webhooks|alerts|blacklist|watchlist|admin)(\/|\?|$)/;
  const TOKEN_KEY = 'arc-admin-token';

  const App = (window.ArcUI = { $, esc });
  const nativeFetch = window.fetch.bind(window);
  App.nativeFetch = nativeFetch;

  /* ── Toast ── */
  let toastTimer = null;
  App.toast = function (message) {
    let el = $('uiToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'uiToast';
      el.className = 'toast-ui';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  };

  /* ── Yönetici oturumu (yalnızca bu sekme) ── */
  const getToken = () => { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
  const setToken = (t) => { try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* yok say */ } };
  const clearToken = () => { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* yok say */ } };

  function updateLocks() {
    const open = !!getToken();
    document.querySelectorAll('.nav-lock').forEach((el) => el.classList.toggle('open', open));
    const out = $('adminLogout');
    if (out) out.hidden = !open;
  }

  async function verifyToken(token) {
    try {
      const res = await nativeFetch('/api/admin/check', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
      if (res.ok) return { ok: true };
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: body.error || 'Giriş başarısız.' };
    } catch {
      return { ok: false, error: 'Sunucuya ulaşılamadı.' };
    }
  }

  let loginPromise = null;
  function openLogin() {
    if (loginPromise) return loginPromise;
    const opener = document.activeElement;
    loginPromise = new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'admin-overlay';
      overlay.innerHTML = `
        <form class="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="adminTitle" autocomplete="off">
          <h2 id="adminTitle">Yönetici girişi</h2>
          <p>Kara liste, webhook ve izleme listesi yalnızca yöneticiye açıktır. Sunucuda tanımlı yönetici anahtarını gir.</p>
          <label class="search-label" for="adminTokenInput" style="display:block;margin-bottom:6px;">Yönetici anahtarı</label>
          <input id="adminTokenInput" class="search-input" type="password" autocomplete="off" spellcheck="false" />
          <div class="err" id="adminErr" role="alert"></div>
          <div class="actions">
            <button type="button" class="btn-ghost" id="adminCancel">Vazgeç</button>
            <button type="submit" class="btn-primary" id="adminSubmit">Giriş yap</button>
          </div>
        </form>`;
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#adminTokenInput');
      const err = overlay.querySelector('#adminErr');
      const submit = overlay.querySelector('#adminSubmit');
      input.focus();

      const finish = (ok) => {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        loginPromise = null;
        updateLocks();
        if (opener && typeof opener.focus === 'function') opener.focus();
        resolve(ok);
      };
      const onKey = (e) => { if (e.key === 'Escape') finish(false); };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(false); });
      overlay.querySelector('#adminCancel').addEventListener('click', () => finish(false));
      overlay.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const token = input.value.trim();
        if (!token) { err.textContent = 'Anahtarı gir.'; return; }
        submit.disabled = true;
        err.textContent = '';
        const result = await verifyToken(token);
        submit.disabled = false;
        if (result.ok) { setToken(token); finish(true); }
        else { err.textContent = result.error; input.select(); }
      });
    });
    return loginPromise;
  }
  App.openLogin = openLogin;
  App.logout = function () {
    clearToken();
    updateLocks();
    if (ADMIN_PAGES.has(currentPage())) window.showPage('analyze');
    App.toast('Yönetimden çıkıldı.');
  };

  const currentPage = () => {
    const el = document.querySelector('.page.active');
    return el ? el.id.replace('page-', '') : 'analyze';
  };

  /* Yönetim uçlarına yapılan isteklere anahtarı otomatik ekle */
  window.fetch = function (input, init) {
    const u = typeof input === 'string' ? input : (input && input.url) || '';
    const isAdmin = ADMIN_API.test(u);
    const token = getToken();
    if (isAdmin && token) {
      init = Object.assign({}, init, { headers: Object.assign({}, init && init.headers, { Authorization: 'Bearer ' + token }) });
    }
    return nativeFetch(input, init).then((res) => {
      if (isAdmin && token && res.status === 401) {
        clearToken();
        updateLocks();
        App.toast('Yönetici oturumu sona erdi.');
        const page = currentPage();
        if (ADMIN_PAGES.has(page)) openLogin().then((ok) => { if (ok) window.showPage(page); else window.showPage('analyze'); });
      }
      return res;
    });
  };

  /* ── Paylaşım adresi ── */
  let shareBase = null;
  nativeFetch('/api/public-config', { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => ({}))
    .then((cfg) => {
      shareBase = String((cfg && cfg.baseUrl) || window.location.origin).replace(/\/+$/, '');
      document.dispatchEvent(new Event('arc-share-ready'));
    });
  App.shareReady = () => shareBase !== null;
  App.shareUrl = (id) => (shareBase ? `${shareBase}/agent/${id}` : null);

  App.copyLink = async function (id) {
    const url = App.shareUrl(id);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      App.toast('Link kopyalandı.');
    } catch {
      window.prompt('Linki kopyala:', url);
    }
  };
  App.shareLink = async function (id, text) {
    const url = App.shareUrl(id);
    if (!url) return;
    if (navigator.share) {
      try { await navigator.share({ title: `Agent #${id} güven raporu`, text, url }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    App.copyLink(id);
  };

  /* ── Adres yönlendirme: /agent/:id ve /explore ── */
  let routing = false;
  let lastAgentPath = null;
  const origShow = window.showPage;

  function setPath(path, push) {
    if (window.location.pathname === path) return;
    try { (push ? history.pushState : history.replaceState).call(history, null, '', path); } catch { /* yok say */ }
  }

  window.showPage = function (name) {
    if (ADMIN_PAGES.has(name) && !getToken()) {
      openLogin().then((ok) => { if (ok) window.showPage(name); });
      return;
    }
    origShow(name);
    syncNav(name);
    if (name === 'explore') {
      if (App.loadExplore) App.loadExplore();
      if (!routing) setPath('/explore', true);
    } else if (name === 'analyze') {
      if (!routing) setPath(lastAgentPath || '/', false);
    } else if (!routing) {
      setPath('/', false);
    }
  };

  const origRun = window.runAnalysis;
  window.runAnalysis = async function (agentId, container) {
    const main = $('analyzeResult');
    const input = $('agentInput');
    const id = String(agentId || (input && input.value) || '').trim();
    const isMain = !container || container === main;
    let quick = null;
    if (isMain && /^\d{1,15}$/.test(id)) {
      App.setLanding(false);
      if (input) input.value = id;
      lastAgentPath = '/agent/' + id;
      setPath(lastAgentPath, true);

      // Önce kimlik kaydına hızlı bak: kayıtsız ID için 20-30 sn beklemeyi önler.
      const btn = $('analyzeBtn');
      if (btn) btn.disabled = true;
      if (main) main.innerHTML = '<div class="quick-card" role="status"><div class="quick-title">Kimlik kaydı kontrol ediliyor</div></div>';
      quick = App.quickRead ? await App.quickRead(id) : null;
      if (quick && quick.registered === false) {
        if (btn) btn.disabled = false;
        App.showNotRegistered(id, quick, main);
        return null;
      }
      if (btn) btn.disabled = false;
    }
    const pending = origRun(id, container);
    if (quick && App.injectQuick) App.injectQuick(quick, main);
    const data = await pending;
    if (isMain && data && App.enhance) App.enhance(data, main);
    return data;
  };

  App.open = function (id) {
    const input = $('agentInput');
    if (input) input.value = id;
    window.showPage('analyze');
    window.runAnalysis(String(id));
  };

  App.resetAnalyze = function () {
    lastAgentPath = null;
    const main = $('analyzeResult');
    if (main) main.innerHTML = '';
    const input = $('agentInput');
    if (input) input.value = '';
    App.setLanding(true);
    if (App.loadLanding) App.loadLanding();
  };

  function route() {
    routing = true;
    const m = window.location.pathname.match(/^\/agent\/(\d{1,15})\/?$/);
    const q = new URLSearchParams(window.location.search).get('id');
    const id = m ? m[1] : (/^\d{1,15}$/.test(q || '') ? q : null);
    if (id) {
      window.showPage('analyze');
      routing = false;
      window.runAnalysis(id);
      return;
    }
    if (window.location.pathname === '/explore') {
      window.showPage('explore');
    } else {
      window.showPage('analyze');
      App.resetAnalyze();
    }
    routing = false;
  }

  /* ── Mobil alt gezinme ve erişilebilir gezinme durumu ── */
  const MAIN_TABS = [['analyze', 'Analiz'], ['explore', 'Keşfet'], ['history', 'Geçmiş'], ['compare', 'Karşılaştır']];
  const MORE_ITEMS = [
    ['watchlist', 'İzleme Listesi', true],
    ['webhooks', 'Webhooklar', true],
    ['blacklist', 'Kara Liste', true],
    ['metrics', 'Metrikler', false]
  ];

  function syncNav(name) {
    document.querySelectorAll('.sidebar .nav-item[data-page]').forEach((el) => {
      if (el.dataset.page === name) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    const inTabs = MAIN_TABS.some(([p]) => p === name);
    document.querySelectorAll('.bottom-nav [data-bpage]').forEach((el) => {
      if (el.dataset.bpage === name) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    const more = $('moreBtn');
    if (more) { if (inTabs) more.removeAttribute('aria-current'); else more.setAttribute('aria-current', 'page'); }
  }

  function closeMore() {
    const sheet = $('moreSheet');
    if (sheet) sheet.remove();
    const more = $('moreBtn');
    if (more) { more.setAttribute('aria-expanded', 'false'); more.focus(); }
  }

  function openMore() {
    if ($('moreSheet')) return;
    const more = $('moreBtn');
    if (more) more.setAttribute('aria-expanded', 'true');
    const lock = '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
    const rows = MORE_ITEMS.map(([p, l, admin]) => `<button type="button" data-more="${p}">${esc(l)}${admin ? `<span class="more-lock" title="Yönetici girişi gerekir">${lock}</span>` : ''}</button>`).join('');
    const overlay = document.createElement('div');
    overlay.id = 'moreSheet';
    overlay.className = 'more-overlay';
    overlay.innerHTML = `<div class="more-sheet" role="dialog" aria-modal="true" aria-label="Daha fazla">
      ${rows}
      <a href="/docs.html" target="_blank" rel="noopener noreferrer">API Dokümantasyonu</a>
      <button type="button" data-more="__theme">Tema değiştir</button>
      <button type="button" class="close" data-more="__close">Kapat</button>
    </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) return closeMore();
      const b = e.target.closest('[data-more]');
      if (!b) return;
      const key = b.dataset.more;
      if (key === '__close') return closeMore();
      if (key === '__theme') { if (window.toggleTheme) window.toggleTheme(); return; }
      closeMore();
      window.showPage(key);
    });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMore(); });
    const first = overlay.querySelector('button');
    if (first) first.focus();
  }

  function buildMobileNav() {
    const iconOf = (p) => {
      const svg = document.querySelector(`.sidebar .nav-item[data-page="${p}"] svg`);
      return svg ? svg.outerHTML.replace('<svg ', '<svg aria-hidden="true" ') : '';
    };
    const nav = document.createElement('nav');
    nav.className = 'bottom-nav';
    nav.setAttribute('aria-label', 'Alt gezinme');
    nav.innerHTML = MAIN_TABS.map(([p, l]) => `<button type="button" data-bpage="${p}">${iconOf(p)}<span>${esc(l)}</span></button>`).join('')
      + '<button type="button" id="moreBtn" aria-haspopup="dialog" aria-expanded="false"><svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg><span>Daha fazla</span></button>';
    document.body.appendChild(nav);
    nav.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.bpage) window.showPage(b.dataset.bpage);
      else openMore();
    });
  }

  window.addEventListener('popstate', route);
  App.init = function () {
    buildMobileNav();
    syncNav('analyze');
    updateLocks();
    route();
  };
})();
