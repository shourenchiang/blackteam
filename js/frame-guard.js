/*
 * Clickjacking guard. CSP `frame-ancestors` is ignored in <meta> tags and GitHub Pages cannot send
 * headers, so: if this page is framed by a *different* origin, hide it and try to break out.
 * Same-origin frames (e.g. html2canvas' internal clone iframe) are left alone.
 */
(function () {
  'use strict';
  if (window.top === window.self) return;
  try {
    // Reading top.location.href only works when the top window is same-origin.
    if (window.top.location.href) return;
  } catch (e) { /* cross-origin parent */ }
  document.documentElement.style.display = 'none';
  try {
    window.top.location.replace(window.self.location.href);
  } catch (e) { /* sandboxed / blocked: page stays hidden */ }
})();
