/**
 * Lightweight PostHog init + one scrubbed $pageview for marketing/legal pages.
 * Expects window._POSTHOG_KEY (+ optional _POSTHOG_HOST) injected by the server.
 */
(function () {
  'use strict';
  var key = window._POSTHOG_KEY;
  if (!key || /^__/.test(String(key))) return;

  var host = window._POSTHOG_HOST || 'https://us.i.posthog.com';

  function scrubUrl() {
    try {
      return location.origin + (location.pathname || '/');
    } catch (_) {
      return '';
    }
  }

  function scrubProps(props) {
    try {
      for (var k in props) {
        var v = props[k];
        if (typeof v === 'string' && /^https?:\/\//.test(v)) {
          props[k] = v.split('?')[0].split('#')[0];
        }
      }
    } catch (_) {}
    return props;
  }

  var fired = false;
  function firePageview() {
    if (fired) return;
    try {
      if (!window.posthog || typeof window.posthog.capture !== 'function') return;
      fired = true;
      window.posthog.capture('$pageview', {
        $current_url: scrubUrl(),
        path: location.pathname || '/',
      });
    } catch (_) {}
  }

  !function (t, e) {
    var o, n, p, r;
    e.__SV || (window.posthog = e, e._i = [], e.init = function (i, s, a) {
      function g(t, e) {
        var o = e.split('.');
        2 == o.length && (t = t[o[0]], e = o[1]);
        t[e] = function () {
          t.push([e].concat(Array.prototype.slice.call(arguments, 0)));
        };
      }
      (p = t.createElement('script')).type = 'text/javascript';
      p.async = !0;
      p.src = s.api_host + '/static/array.js';
      (r = t.getElementsByTagName('script')[0]).parentNode.insertBefore(p, r);
      var u = e;
      for (void 0 !== a ? u = e[a] = [] : a = 'posthog', u.people = u.people || [], u.toString = function (t) {
        var e = 'posthog';
        return 'posthog' !== a && (e += '.' + a), t || (e += ' (stub)'), e;
      }, u.people.toString = function () {
        return u.toString(1) + '.people (stub)';
      }, o = 'capture identify alias people.set people.set_once set_config register register_once unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled onFeatureFlags getFeatureFlag getFeatureFlagPayload reloadFeatureFlags group'.split(' '), n = 0; n < o.length; n++) g(u, o[n]);
      e._i.push([i, s, a]);
    }, e.__SV = 1);
  }(document, window.posthog || []);

  window.posthog.init(key, {
    api_host: host,
    capture_pageview: false,
    autocapture: false,
    sanitize_properties: scrubProps,
    loaded: firePageview,
  });
  // Queue via stub so the event is not lost if array.js is slow.
  firePageview();
})();
