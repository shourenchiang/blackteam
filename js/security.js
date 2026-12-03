/*
 * Output-encoding helpers shared by the app (browser global) and the node tests (CommonJS).
 * Every piece of data inserted with innerHTML / template literals must go through one of these.
 */
(function (root) {
  'use strict';

  var HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  var ATTR_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;', '=': '&#61;' };

  /** Escape text for HTML element content (and quoted attribute values). null/undefined → ''. */
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (c) { return HTML_ESCAPES[c]; });
  }

  /** Escape a value for use inside a quoted HTML attribute (data-*, value, title, href …). */
  function escapeAttr(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"'`=]/g, function (c) { return ATTR_ESCAPES[c]; });
  }

  /**
   * Returns a normalized absolute https: URL, or '' if the input is anything else
   * (javascript:, data:, http:, protocol-relative, relative, credentials, malformed …).
   * Callers render '' as plain text instead of a link. The result still needs escapeAttr().
   */
  function safeHttpsUrl(value) {
    if (typeof value !== 'string') return '';
    var raw = value.trim();
    if (!raw || raw.length > 2048) return '';
    // Reject anything containing control characters or whitespace that the URL parser would silently strip.
    if (/[\x00-\x20\x7f-\x9f\u2028\u2029]/.test(raw)) return '';
    // Must literally start with https:// (case-insensitive); blocks entity / encoding tricks like "https&#58;//".
    if (!/^https:\/\//i.test(raw)) return '';
    var URLCtor = root.URL || (typeof URL !== 'undefined' ? URL : null);
    if (!URLCtor) return '';
    var u;
    try {
      u = new URLCtor(raw);
    } catch (e) {
      return '';
    }
    if (u.protocol !== 'https:' || !u.hostname) return '';
    if (u.username || u.password) return '';
    return u.href;
  }

  var api = { escapeHtml: escapeHtml, escapeAttr: escapeAttr, safeHttpsUrl: safeHttpsUrl };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else {
    root.escapeHtml = escapeHtml;
    root.escapeAttr = escapeAttr;
    root.safeHttpsUrl = safeHttpsUrl;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
