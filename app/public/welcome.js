(function () {
  var ua = navigator.userAgent, touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  var device = /Android/.test(ua) ? "android" : /iPhone|iPod|iPad/.test(ua) || touchMac ? "iphone" : "desktop";
  var shell = window.__slircNative || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var installed = !!(shell || navigator.standalone || matchMedia("(display-mode: standalone)").matches);
  if (device !== "desktop" && installed) device = "installed";
  document.documentElement.dataset.device = device;
  document.documentElement.dataset.installed = installed ? "1" : "0";
})();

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
