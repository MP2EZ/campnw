// PostHog loader + config. A file rather than an inline <script> so the CSP
// can drop script-src 'unsafe-inline' (SEC-12). Loaded as a classic blocking
// script in <head>, so window.posthog exists before the app bundle runs.
//
// The native shells serve this page from capacitor://localhost (iOS) or
// https://localhost (Android). There the stub below would download
// array.full.js and its extensions from PostHog at runtime, next to the
// Capacitor bridge, so native skips it: the config is left on
// window.__campablePosthog and the native build initializes posthog-js
// bundled from npm (src/lib/nativePosthog.ts). MAINT-15.
(function () {
var phNative = location.protocol === 'capacitor:' || (location.protocol === 'https:' && location.hostname === 'localhost');
if (!phNative) {
!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.full.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug getPageviewId captureTraceFeedback captureTraceMetric".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
}
(function () {
  // Search URLs carry the typed origin address (from_location; from in API
  // URLs) and the natural-language question (q). None of it may reach
  // PostHog, web or native. SEC-16, DEBUG-39. Two layers:
  //
  // 1. mask_personal_data_properties + custom_personal_data_properties (in the
  //    config below) make posthog-js mask these params itself wherever it
  //    builds a URL: $current_url, $initial_*, $session_entry_*, heatmap and
  //    web-vitals URLs, and the person properties sent with the /flags
  //    request, which never goes through before_send.
  // 2. before_send masks them in every other string the event carries, at any
  //    depth: $referrer, autocapture's $elements hrefs and $elements_chain
  //    (relative links like "Edit search" on the map), and any URL prop a
  //    future posthog-js adds.
  var PERSONAL_PARAMS = ['from', 'from_location', 'q'];
  var MASK = '<masked>';
  var PARAM_VALUE = new RegExp('([?&](?:' + PERSONAL_PARAMS.join('|') + ')=)[^&#"]*', 'g');

  function scrubParams(value) {
    return value.indexOf('=') === -1 ? value : value.replace(PARAM_VALUE, '$1' + MASK);
  }

  function scrub(value, depth) {
    if (typeof value === 'string') {
      // Autocapture's $el_text and $elements_chain carry button text, which
      // can hold a typed origin ("Where Near 123 Main St").
      return maskPersonal(scrubParams(value));
    }
    if (value && typeof value === 'object' && depth < 6) {
      Object.keys(value).forEach(function (key) {
        // Replay snapshots are the whole DOM; their URLs are handled below.
        if (key === '$snapshot_data') return;
        var next = scrub(value[key], depth + 1);
        if (next !== value[key]) value[key] = next;
      });
    }
    return value;
  }

  // Replays mask inputs, but a typed origin address comes back as page text
  // and attributes (answer headline, live region, "Near …" labels). The app
  // lists such strings on window.__campablePersonalText (src/lib/
  // replayPrivacy.ts); every recorded text node and attribute value has them
  // masked, and the rest of the page stays readable. MAINT-40.
  function maskPersonal(value) {
    var list = window.__campablePersonalText;
    if (!list || !list.length || typeof value !== 'string' || !value) return value;
    var lower = value.toLowerCase();
    // Longest first: a shorter entry ("Tacoma") replaced first would leave a
    // longer one ("123 Main St, Tacoma") unmatched and its street exposed.
    var items = list.slice().sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < items.length; i++) {
      if (lower.indexOf(items[i].toLowerCase()) === -1) continue;
      var literal = items[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // A fixed mask, so the replay doesn't show the address's length.
      value = value.replace(new RegExp(literal, 'gi'), '***');
      lower = value.toLowerCase();
    }
    return value;
  }

  // Attributes that never hold text a person typed. Masking them could only
  // break the replay (a town named "Index" would rewrite z-index in CSS).
  var STRUCTURAL_ATTR = /^(?:_cssText|style|class|src|srcset|rr_.*)$/;

  var token = 'phc_1csJVtTghShxkA6tijYci9FoTouefkhN1vbrQCj5iDl';
  var config = {
    // Native has no relative /ingest (the page is the local bundle), so it
    // uses the campable.co proxy directly; its CORS allows the app's origin.
    api_host: phNative ? 'https://campable.co/ingest' : '/ingest',
    ui_host: 'https://eu.posthog.com',
    person_profiles: 'always',
    mask_personal_data_properties: true,
    custom_personal_data_properties: PERSONAL_PARAMS,
    capture_exceptions: true,
    session_recording: {
      maskAllInputs: true,
      // '*' sends every text node through maskTextFn, which changes only
      // the personal strings above (the default masks every character).
      maskTextSelector: '*',
      maskTextFn: function (text) {
        return maskPersonal(text);
      },
      // Links carry the search in their query string, URL-encoded
      // (from_location=123+Main+St) and with the raw question (q), so the
      // param scrub runs first. Setting maskAttributeFn makes rrweb send
      // whole style attributes instead of diffs; a small cost for this.
      maskAttributeFn: function (name, value) {
        if (typeof value !== 'string' || STRUCTURAL_ATTR.test(name)) return value;
        return maskPersonal(scrubParams(value));
      },
      // Replays record network requests. Drop every query string: search
      // URLs carry the typed origin address and the question. SEC-16.
      maskCapturedNetworkRequestFn: function (request) {
        if (request && typeof request.name === 'string') {
          request.name = request.name.split('?')[0];
        }
        return request;
      },
    },
    before_send: function (event) {
      if (event) {
        scrub(event.properties, 0);
        scrub(event.$set, 0);
        scrub(event.$set_once, 0);
        // Replays record the page URL, which can hold a typed origin address:
        // rrweb's Meta event (type 4) and the recorder's $url_changed and
        // $pageview custom events (type 5). Current recorders already pass
        // these through maskCapturedNetworkRequestFn; this covers any that
        // don't. Same rule as replay network requests.
        var snapshot = event.event === '$snapshot' && event.properties && event.properties.$snapshot_data;
        if (Array.isArray(snapshot)) {
          snapshot.forEach(function (e) {
            var holder = e && e.data && (e.type === 4 ? e.data : e.type === 5 ? e.data.payload : null);
            if (holder && typeof holder.href === 'string') {
              holder.href = holder.href.split('?')[0];
            }
          });
        }
      }
      return event;
    },
  };

  // The app's upgrade link opens this site in a browser sheet with
  // ?analytics=off when the person didn't allow analytics in the app: the
  // site honours that answer too (item 53). Nothing is sent unless they
  // later opt in here.
  var handoffOff = /[?&]analytics=off(&|$)/.test(location.search);
  var handoffOn = /[?&]analytics=on(&|$)/.test(location.search);
  if (handoffOff) {
    config.opt_out_capturing_by_default = true;
    config.disable_session_recording = true;
    config.advanced_disable_flags = true;
  }

  if (phNative) {
    // No remote code in the app: nothing is fetched as script, and the
    // features that need it (session recording, surveys) are off.
    config.disable_external_dependency_loading = true;
    config.disable_session_recording = true;
    config.disable_surveys = true;
    // Nothing is sent until the person says yes to the app's one-time
    // prompt (App Review 5.1.1(ii), item 14): src/lib/analyticsConsent.ts.
    config.opt_out_capturing_by_default = true;
    // The app reads no feature flags, and the /flags request would carry
    // the person's id and properties even while opted out.
    config.advanced_disable_flags = true;
    window.__campablePosthog = { token: token, config: config };
    return;
  }
  posthog.init(token, config);
  // Remember the app's answer in this browser sheet's own cookie jar, so
  // the pages Stripe returns to (no flag) don't track either; a later yes
  // in the app clears it.
  if (handoffOff) posthog.opt_out_capturing();
  else if (handoffOn) posthog.clear_opt_in_out_capturing();
})();
})();
