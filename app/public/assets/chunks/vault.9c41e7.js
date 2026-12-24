(function () {
  'use strict';
  var route = '/papi/vault/{owner}/files/{path}';
  function fileUrl(owner, p) { return route.replace('{owner}', encodeURIComponent(owner)).replace('{path}', p.split('/').map(encodeURIComponent).join('/')); }
  window.HalyardVault = {
    open: function (owner, p) { return Halyard.api(fileUrl(owner, p)); },
    list: function () { return Halyard.api('/papi/vault/me'); },
    save: function (p, content) { return Halyard.api('/papi/vault/me/files/' + p, { method: 'PUT', json: { content: content } }); },
  };
})();
