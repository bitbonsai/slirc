// Welcome page script. Loaded from a file, not inline, so the page works under the app's CSP.
// Pick the first step before paint: a computer adds a phone, a phone saves Slirc to its Home
// Screen, and the installed app skips that step. iPadOS reports a Mac user agent with touch.
// The iOS app shell counts as installed: Capacitor puts its bridge on every workspace host.
(function () {
  var ua = navigator.userAgent, touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  var device = /Android/.test(ua) ? "android" : /iPhone|iPod|iPad/.test(ua) || touchMac ? "iphone" : "desktop";
  var shell = window.__slircNative || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var installed = !!(shell || navigator.standalone || matchMedia("(display-mode: standalone)").matches);
  if (device !== "desktop" && installed) device = "installed";
  document.documentElement.dataset.device = device;
  document.documentElement.dataset.installed = installed ? "1" : "0";
})();

// Only the video for this device loads. With reduced motion it waits for a tap on its controls.
document.addEventListener("DOMContentLoaded", function () {
  var video = document.querySelector('.step[data-for="' + document.documentElement.dataset.device + '"] video');
  if (video) {
    video.src = video.dataset.src;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { video.controls = true; video.preload = "metadata"; }
    else {
      video.autoplay = true;
      var playing = video.play();
      if (playing) playing.catch(function () { video.controls = true; });
    }
  }

  // Progressive enhancement: Web Install API (Chromium 158+). Stays hidden on Safari, Firefox,
  // older Chromium, and already-installed standalone/native sessions.
  if (typeof navigator.install !== "function" || document.documentElement.dataset.installed === "1") return;
  var buttons = document.querySelectorAll ? document.querySelectorAll("[data-web-install]") : [];
  for (var i = 0; i < buttons.length; i++) {
    (function (button) {
      button.hidden = false;
      button.addEventListener("click", function () {
        if (button.disabled) return;
        button.disabled = true;
        var pending;
        try {
          // Must be invoked synchronously inside the click handler to keep user activation.
          pending = navigator.install();
        } catch (_err) {
          button.disabled = false;
          return;
        }
        Promise.resolve(pending).then(function () {
          button.textContent = "Installed";
        }, function () {
          button.disabled = false;
        });
      });
    })(buttons[i]);
  }
});
