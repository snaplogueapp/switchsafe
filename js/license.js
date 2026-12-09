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
     remembered in sessionStorage from earlier in the same tab.
     sessionStorage only — the key is never written to
     localStorage, so it dies with the tab and never lingers on
     a shared computer (round-7 marathon R7-4).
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
      if (!res.ok) {
        // A server error (5xx) means the key was never actually
        // checked — say exactly that, and still fail closed. Any
        // other refusal is the endpoint's answer about the key
        // itself, and keeps the plain "not recognised" wording.
        if (res.status >= 500) {
          return {
            status: 'error',
            reason: 'The key checker hit a server problem, so that key couldn’t be checked. Wait a moment and try again.'
          };
        }
        return { status: 'invalid', reason: 'That key was not recognised.' };
      }
      return res.json().then(function (data) {
        // The contract is a boolean, and only the boolean will
        // do: a truthy stand-in ("yes", 1, a non-empty string)
        // is a malformed answer, and a malformed answer must
        // fail closed like any other refusal (round-9 marathon
        // R9-3). Truthiness here unlocked the kit on a string.
        return data && data.valid === true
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

  /* The key is kept in sessionStorage ONLY: it survives page
     reloads inside the tab that unlocked the kit, and is gone
     for good when the tab closes. Earlier builds kept it in
     localStorage, where it outlived the visit on a shared
     computer — remember() also deletes any such legacy copy,
     so an old stored key can never linger or be recalled. */
  function remember(key) {
    try { root.sessionStorage.setItem(CONFIG.STORAGE_KEY, normaliseKey(key)); } catch (e) { /* private mode */ }
    try { root.localStorage.removeItem(CONFIG.STORAGE_KEY); } catch (e) { /* private mode */ }
  }
  function recalled() {
    try { return root.sessionStorage.getItem(CONFIG.STORAGE_KEY) || ''; } catch (e) { return ''; }
  }
  function forget() {
    try { root.sessionStorage.removeItem(CONFIG.STORAGE_KEY); } catch (e) { /* private mode */ }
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
