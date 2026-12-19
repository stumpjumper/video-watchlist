// Registers the service worker and moves the page to a new version by itself.
// Static files are served cache-first, so without a reload the page would keep
// running the old code until it had been closed and opened twice.

(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;

  let registration = null;
  let updateReady  = false;
  let touched      = false;
  let forced       = false;
  // No controller means a first visit. The page already has the current files.
  const hadController = !!navigator.serviceWorker.controller;

  function mark() { touched = true; }
  document.addEventListener('pointerdown', mark, { capture: true, once: true });
  document.addEventListener('keydown', mark, { capture: true, once: true });

  // Something on screen that a reload would lose. Only matters once touched.
  function unsaved() {
    const el = document.activeElement;
    return !!document.querySelector('.overlay.open') ||
      location.hash === '#settings' ||              // may hold unsaved changes
      !!(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  // Reload only where it cannot be noticed: before the first tap, or in the background.
  function maybeReload() {
    if (!updateReady) return;
    if (!forced) {
      if (window.Player && window.Player.isPlaying) return;
      if (touched && (!document.hidden || unsaved())) return;
    }
    updateReady = false;
    location.reload();
  }

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController) return;
    updateReady = true;
    maybeReload();
  });

  document.addEventListener('visibilitychange', function () {
    maybeReload();
    // The Home Screen app is usually resumed, not reopened, so look for updates here too.
    if (!document.hidden && registration) registration.update().catch(function () {});
  });

  // "Update now" in Settings.
  window.AppUpdate = {
    now: function () {
      forced = true;
      if (updateReady) { maybeReload(); return; }
      if (registration) registration.update().catch(function () {});
      setTimeout(function () { location.reload(); }, 8000);
    },
  };

  navigator.serviceWorker.register('/sw.js').then(function (r) { registration = r; }).catch(function () {});
})();
