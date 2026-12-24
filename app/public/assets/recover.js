document.getElementById('f').addEventListener('submit', function (e) {
  e.preventDefault();
  var f = e.target;
  fetch('/papi/recovery/finish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: f.token.value, passphrase: f.passphrase.value }) })
    .then(function (r) { f.insertAdjacentText('afterend', r.ok ? 'Saved. You can sign in now.' : 'That link is invalid or expired.'); });
});
