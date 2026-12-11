// Safety Boot Guard (Section 1): if the app shell hangs on the skeleton screen for >2.5s
// due to stale/corrupted SW cache or failed module fetch, automatically purge caches once and reload.
(function () {
  var GUARD_KEY = 'pt_boot_recovered';
  var TIMEOUT_MS = 6000;

  function purgeAndReload() {
    var ops = [];
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      ops.push(
        navigator.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(regs.map(function (r) { return r.unregister(); }));
        }).catch(function () {})
      );
    }
    if ('caches' in window && caches.keys) {
      ops.push(
        caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return caches.delete(k); }));
        }).catch(function () {})
      );
    }
    Promise.all(ops).finally(function () {
      location.reload();
    });
  }

  function showManualFallback() {
    var root = document.getElementById('app');
    if (!root || window.__PHARMTRAINER_BOOTED__) return;
    var splash = document.getElementById('pt-splash');
    if (splash) splash.remove();
    root.innerHTML =
      '<main class="page-shell"><section class="card" style="text-align:center;">' +
      '<h2 class="section-title">تعذّر تحميل التطبيق من الكاش</h2>' +
      '<p class="text-muted" style="margin:0 0 14px;font-size:14px;">تحقق من الاتصال بالإنترنت ثم اضغط لإعادة المحاولة وتنظيف الكاش.</p>' +
      '<button class="btn btn-primary btn-block" id="btn-boot-retry" type="button">تنظيف الكاش وإعادة التحميل</button>' +
      '</section></main>';
    var btn = document.getElementById('btn-boot-retry');
    if (btn) {
      btn.addEventListener('click', function () {
        try { sessionStorage.removeItem(GUARD_KEY); } catch (_) {}
        purgeAndReload();
      });
    }
  }

  function triggerRecovery() {
    if (window.__PHARMTRAINER_BOOTED__) return;
    var alreadyRetried = false;
    try { alreadyRetried = sessionStorage.getItem(GUARD_KEY) === '1'; } catch (_) {}
    if (!alreadyRetried) {
      try { sessionStorage.setItem(GUARD_KEY, '1'); } catch (_) {}
      purgeAndReload();
    } else {
      showManualFallback();
    }
  }

  var timer = setTimeout(triggerRecovery, TIMEOUT_MS);

  window.__markPharmTrainerBooted = function () {
    window.__PHARMTRAINER_BOOTED__ = true;
    clearTimeout(timer);
    try { sessionStorage.removeItem(GUARD_KEY); } catch (_) {}
  };

  window.addEventListener('error', function (e) {
    if (!window.__PHARMTRAINER_BOOTED__ && e && (e.filename || (e.target && e.target.tagName === 'SCRIPT'))) {
      clearTimeout(timer);
      triggerRecovery();
    }
  }, true);
})();
