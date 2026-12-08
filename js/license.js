/* ============================================================
   SwitchSafe — license.js
   The one place the kit talks to the outside world: checking a
   buyer's key. The free check NEVER touches this module —
   diagnosis is free, only the file-writing is sold.

   HOW THE KEY FLOWS
   · The buyer pays once at Whop's checkout. Their key is their
     Whop membership ID — after buying, they open Whop, go to
     their memberships, open SwitchSafe, and copy the
     membership ID from that page.
   · The key reaches this page three ways: pasted into the key
     field, carried in the URL hash (#k=…) from a link, or
     remembered in localStorage from last time.
   · verify() asks our validation endpoint — a tiny proxy (see
     ../../api) that holds the company's Whop API key, because
     a company API key must never sit in a public web page —
     and resolves to
     { status: 'valid' | 'invalid' | 'unconfigured' | 'error', … }.
     The endpoint answers only {"valid": true|false}; it never
     says why a key failed, and neither do we.

   SHIPPED STATE (launch wiring)
   · There is NO dev bypass in this file any more. The QA test
     door that lived here during development was removed, not
     merely switched off: nothing typed into this page can
     unlock the kit except a real buyer's membership ID that
     the endpoint confirms. DEV_MODE / DEV_KEYS remain in
     CONFIG only as inert records of that removal.
   · VALIDATION_ENDPOINT below is the deployed validation
     service. (A copy still carrying the placeholder host would
     report 'unconfigured' without making any network call, and
     an unreachable endpoint reports 'error' — never a false
     'valid'.)
   ============================================================ */
(function (root) {
  'use strict';

  var SS = root.SS = root.SS || {};

  var CONFIG = {
    /* LAUNCH: set by parent */
    VALIDATION_ENDPOINT: 'https://switchsafe-api-production.up.railway.app/validate',
    PRODUCT_SLUG: 'switchsafe-kit',
    DEV_MODE: false,   // inert — the dev bypass was removed at launch wiring
    DEV_KEYS: [],       // inert — no dev keys exist in the shipped source
    STORAGE_KEY: 'switchsafe_key'
  };

  function normaliseKey(k) { return String(k || '').trim(); }

  function endpointConfigured() {
    return !!CONFIG.VALIDATION_ENDPOINT &&
      CONFIG.VALIDATION_ENDPOINT.indexOf('VALIDATION-HOST-NOT-YET-KNOWN') === -1;
  }

  function verifyWithEndpoint(key) {
    // The single network call in the whole product.
    return fetch(CONFIG.VALIDATION_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: key })
    }).then(function (res) {
      if (!res.ok) return { status: 'invalid', reason: 'That key was not recognised.' };
      return res.json().then(function (data) {
        return data && data.valid
          ? { status: 'valid', source: 'whop' }
          : { status: 'invalid', reason: 'That key was not recognised.' };
      });
    }).catch(function () {
      return { status: 'error', reason: 'The key check could not be reached. Check your connection and try again.' };
    });
  }

  function verify(key) {
    var k = normaliseKey(key);
    if (k === '') return Promise.resolve({ status: 'invalid', reason: 'That key field is empty.' });
    if (!endpointConfigured()) {
      return Promise.resolve({
        status: 'unconfigured',
        reason: 'Key checking is not wired up on this copy of SwitchSafe yet.'
      });
    }
    return verifyWithEndpoint(k);
  }

  function remember(key) {
    try { root.localStorage.setItem(CONFIG.STORAGE_KEY, normaliseKey(key)); } catch (e) { /* private mode */ }
  }
  function recalled() {
    try { return root.localStorage.getItem(CONFIG.STORAGE_KEY) || ''; } catch (e) { return ''; }
  }
  function forget() {
    try { root.localStorage.removeItem(CONFIG.STORAGE_KEY); } catch (e) { /* private mode */ }
  }
  function keyFromHash() {
    var m = /[#&]k=([^&]+)/.exec(root.location ? root.location.hash : '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  SS.license = {
    verify: verify,
    remember: remember,
    recalled: recalled,
    forget: forget,
    keyFromHash: keyFromHash,
    CONFIG: CONFIG
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SS.license;
})(typeof window !== 'undefined' ? window : globalThis);
