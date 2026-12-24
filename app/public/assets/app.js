(function () {
  'use strict';
  var KEY = 'hy_grant';
  function grant() { return localStorage.getItem(KEY); }
  function api(path, opts) {
    opts = opts || {};
    var h = Object.assign({ 'Accept': 'application/json', 'X-Requested-With': 'halyard-web' }, opts.headers || {});
    if (grant()) h.Authorization = 'Bearer ' + grant();
    if (opts.employer) h['X-Employer'] = String(opts.employer); // staff tooling: act on a specific employer
    if (opts.override) { path += (path.indexOf('?') < 0 ? '?' : '&') + '_method=' + opts.override; opts.method = 'GET'; } // proxies that drop PATCH
    if (opts.json !== undefined) { h['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    return fetch((window.HALYARD_CONFIG || {}).apiBase === undefined ? path : path, { method: opts.method || 'GET', headers: h, body: opts.body, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { if (!r.ok) throw Object.assign(new Error((b.error || {}).message || r.statusText), { status: r.status, body: b }); return b; }); });
  }
  function text(el, s) { el.textContent = s == null ? '' : String(s); return el; }
  function el(tag, attrs, kids) { var e = document.createElement(tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); (kids || []).forEach(function (k) { e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k); }); return e; }
  function money(c) { return (c / 100).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' }); }
  function requireLogin() { if (!grant()) { location.href = '/?next=' + encodeURIComponent(location.pathname + location.search); return false; } return true; }
  function nav() {
    var n = document.querySelector('.top nav'); if (!n) return;
    [['/dashboard.html', 'Home'], ['/payslips.html', 'Payslips'], ['/wallets.html', 'Wallets'], ['/kudos.html', 'Kudos'], ['/cases.html', 'Support'], ['/vault.html', 'Vault'], ['/profile.html', 'Profile']]
      .forEach(function (x) { n.appendChild(el('a', { href: x[0] }, [x[1]])); });
  }
  window.Halyard = { api: api, text: text, el: el, money: money, grant: grant, KEY: KEY, requireLogin: requireLogin, nav: nav };
  document.addEventListener('DOMContentLoaded', nav);
})();
//# sourceMappingURL=app.js.map
