/* Shipsite measurement runtime — the site's own first-party analytics.
 * One mount per page (mounted by components/PageRenderer.tsx):
 *   - replaces the legacy visit beacons (navigator.sendBeacon to /api/_site/events
 *     and fetch) and the independent countPageView paths with one path: this
 *     runtime intercepts those calls locally, and every /api/_site/events POST
 *     the page makes (this runtime's own, the legacy helper's, or a caller's)
 *     goes through here, so the route is observed on first load and on every
 *     SPA navigation rather than only through window.__shipsiteEvents;
 *   - sends the kit's page_view once per navigation (once per document on
 *     first load, once per history change, never a duplicate visit);
 *   - sends the kit's entrance flag on the first external landing only;
 *   - keeps every event anonymous: no sid, no attempt_id, no checkout
 *     references, no raw URLs or titles, no free text;
 *   - respects Do Not Track and Global Privacy Control (no event is sent);
 *   - marks an automated browser's events (navigator.webdriver === true)
 *     with props.probe = 1;
 *   - carries the rendered version as props.site_version_id only when it is
 *     a validated site version id (/^ver_[a-zA-Z0-9_.-]{1,124}$/), read from
 *     meta[name="shipsite-version"]; it is never invented, never sent to any
 *     vendor and never accepted from a page claim we cannot validate.
 * This file records nothing itself: window.__shipsiteEvents stays the
 * in-page record the helper and the kit write, and this file adds no second
 * copy of it.
 */
(function () {
  "use strict";
  var ROUTE = "/api/_site/events";
  var VERSION_PATTERN = /^ver_[a-zA-Z0-9_.-]{1,124}$/;
  var win = typeof window !== "undefined" ? window : null;
  if (!win || win.__shipsiteRuntime) return; // mounted once per page
  win.__shipsiteRuntime = true;

  // Do Not Track / Global Privacy Control: the aggregate mode's privacy page
  // promises these browsers are not counted.
  function privacySignal() {
    try {
      var nav = win.navigator || {};
      return nav.doNotTrack === "1" || nav.doNotTrack === "yes" ||
        nav.msDoNotTrack === "1" || win.doNotTrack === "1" ||
        nav.globalPrivacyControl === true;
    } catch (e) {
      return false;
    }
  }

  // Every allowed view from an automated browser carries props.probe = 1.
  function automated() {
    try {
      return (win.navigator || {}).webdriver === true;
    } catch (e) {
      return false;
    }
  }

  // The rendered site version, validated. Absent -> no version is sent.
  function siteVersion() {
    try {
      var meta = win.document && win.document.querySelector('meta[name="shipsite-version"]');
      var value = meta && meta.content ? String(meta.content) : "";
      return VERSION_PATTERN.test(value) ? value : "";
    } catch (e) {
      return "";
    }
  }

  function currentPath() {
    try {
      return (win.location && win.location.pathname) || "/";
    } catch (e) {
      return "/";
    }
  }

  // A property is allowed when its key is a short word and its value is a
  // short word, a finite number or a boolean. Free text (what the visitor
  // typed or a title) never passes: a title carries the raw URL of the page.
  var ALLOWED_KEY = /^[a-z][a-z0-9_.-]{0,63}$/;
  var ALLOWED_WORD = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,63}$/;
  var DENIED = /^(sid|shipsite_sid|attempt_id|attemptid|checkout_id|checkoutid|order_id|orderid|session_id|sessionid|ref|sfr|shipsite_ref|title|url|href|document_url|page_url|full_url|referrer_url)$/i;

  function allowProp(key, value) {
    if (!ALLOWED_KEY.test(key) || DENIED.test(key)) return false;
    if (typeof value === "boolean" || typeof value === "number") return Number.isFinite(value) || typeof value === "boolean";
    if (typeof value === "string") {
      if (value.length > 64) return false; // never a title, a URL or free text
      if (/[<>"\\\u0000-\u001f]/.test(value)) return false;
      return ALLOWED_WORD.test(value);
    }
    return false;
  }

  function cleanProps(props) {
    var clean = {};
    if (!props || typeof props !== "object") return clean;
    for (var key in props) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
      var value = props[key];
      if (allowProp(key, value)) clean[key] = value;
    }
    return clean;
  }

  // Keep only the events route's own fields; everything else is dropped.
  function bodyOf(input) {
    var raw = null;
    if (typeof input === "string") {
      try { raw = JSON.parse(input); } catch (e) { return null; }
    } else if (input && typeof input === "object") {
      raw = input;
    }
    if (!raw || typeof raw !== "object") return null;
    var name = typeof raw.name === "string" ? raw.name : "";
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) return null;
    return { name: name, path: typeof raw.path === "string" ? raw.path : currentPath(), props: cleanProps(props, name) };
  }

  // The page never keeps a sid: this runtime is aggregate and anonymous, and
  // the Worker deletes sid from the row anyway.
  function send(body) {
    if (privacySignal()) return; // DNT / GPC: nothing is counted
    var props = cleanProps(body.props);
    var version = siteVersion();
    if (version) props.site_version_id = version;
    if (automated()) props.probe = 1;
    var payload;
    try {
      payload = JSON.stringify({ name: body.name, path: body.path, props: props, sid: "" });
    } catch (e) {
      return;
    }
    try {
      if (win.navigator && typeof win.navigator.sendBeacon === "function" &&
          win.navigator.sendBeacon(ROUTE, new Blob([payload], { type: "application/json" }))) return;
    } catch (e) { /* falls through to fetch */ }
    try {
      var response = win.fetch(ROUTE, { method: "POST", body: payload, keepalive: true, headers: { "content-type": "application/json" } });
      if (response && typeof response.then === "function") response.then(function (r) { try { r && r.body && r.body.cancel && r.body.cancel(); } catch (e) {} }, function () {});
    } catch (e) { /* the page keeps working without its count */ }
  }

  // One page_view per navigation: once per document on first load, once per
  // history change. A -> B -> A is three views, one per shown route, and a
  // re-render of the same route is never a second view.
  var viewPath = "";
  var firstView = true;
  function sendView(path) {
    if (privacySignal()) return;
    if (viewPath === path) return; // same route: never a duplicate view
    var props = {};
    var referrerHost = "";
    try {
      var ref = win.document && win.document.referrer ? new URL(win.document.referrer) : null;
      referrerHost = ref && ref.hostname ? ref.hostname : "";
    } catch (e) { referrerHost = ""; }
    var navigation = null;
    try {
      var entries = win.performance && win.performance.getEntriesByType ? win.performance.getEntriesByType("navigation") : [];
      navigation = entries && entries.length ? entries[0] : null;
    } catch (e) { navigation = null; }
    var navigated = navigation && navigation.type !== "reload" && navigation.type !== "back_forward";
    // The visit's first page, arriving from another host: the entrance.
    if (firstView && navigated && referrerHost && referrerHost !== win.location.hostname) {
      props.entrance = true;
      // Never a raw URL or host: the first-party allowlist keeps the source
      // word, so a referrer host and every utm tag travel only as an
      // aggregate value — not as an address, not as free text.
      try {
        var query = new URLSearchParams(win.location.search);
        var utm = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];
        for (var i = 0; i < utm.length; i++) {
          var key = utm[i];
          if (key !== "utm_source" && !props.utm_source) break;
          var all = query.getAll(key);
          var tag = all[0];
          var duplicate = all.length > 1 ? all[1] : undefined;
          if (!tag || duplicate != null || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tag)) continue;
          if (key === "utm_content" && !/^bl_[0-9a-f]{8}-[0-9a-f]{3}$/.test(tag)) continue;
          props[key] = tag.toLowerCase();
        }
      } catch (e) { /* no query string: no source */ }
    }
    firstView = false;
    viewPath = path;
    send({ name: "page_view", path: path, props: props });
  }

  // Intercept the actual POSTs, not just the in-page record: every fetch to
  // /api/_site/events (the legacy helper's sendBeacon and fetch included) is
  // read here, so a first load and every SPA navigation is seen.
  var reading = false;
  function observe(url, input) {
    if (reading) return;
    reading = true;
    try {
      var href = typeof url === "string" || (typeof URL !== "undefined" && url instanceof URL) ? String(url) : (url && url.url) || "";
      if (!href) return;
      var target = new URL(href, win.location.href);
      if (target.origin !== win.location.origin || target.pathname !== ROUTE) return;
      var body = bodyOf(input);
      if (body) send(body);
    } catch (e) { /* not an event body */ } finally {
      reading = false;
    }
  }

  // page_view on first load and on SPA navigation.
  try {
    var realPush = win.history.pushState;
    var realReplace = win.history.replaceState;
    win.history.pushState = function () {
      var result = realPush.apply(this, arguments);
      try { sendView(currentPath()); } catch (e) {}
      return result;
    };
    win.history.replaceState = function () {
      var result = realReplace.apply(this, arguments);
      try { sendView(currentPath()); } catch (e) {}
      return result;
    };
  } catch (e) { /* history unavailable: the full load still reports */ }

  try {
    var realFetch = win.fetch;
    if (typeof realFetch === "function") {
      win.fetch = function (url) {
        try { observe(url, arguments[1] && arguments[1].body); } catch (e) {}
        return realFetch.apply(this, arguments);
      };
    }
    var realBeacon = win.navigator && win.navigator.sendBeacon;
    if (typeof realBeacon === "function") {
      win.navigator.sendBeacon = function (url, data) {
        try { observe(url, data); } catch (e) {}
        return realBeacon.apply(win.navigator, arguments);
      };
    }
  } catch (e) { /* the page keeps its own transport */ }

  // First load: one view for the route now shown.
  try {
    sendView(currentPath());
  } catch (e) { /* no view, no error for the page */ }
})();
