/* ============================================================
   SwitchSafe — interact.js
   The interaction layer: motion, feedback and micro-states.
   Progressive enhancement ONLY — every checking, kit and
   license decision still lives in the engine modules and
   app.js, untouched. This file observes the DOM app.js builds
   and decorates it: count-up numerals, a staggered results
   reveal, loading spinners, toasts, animated FAQ accordions,
   nav scroll state, and (only where the browser lacks the
   CSS view-timeline reveals) an IntersectionObserver fallback.
   If this file failed to load, the tool would work exactly
   as before — just quieter. Nothing here ever blocks, delays
   or re-decides a result: animations are transform/opacity
   only, and prefers-reduced-motion turns the motion off.
   ============================================================ */
(function () {
  'use strict';

  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* older browser */ }
  var hasIO = 'IntersectionObserver' in window;
  var viewTimelineOK = false;
  try { viewTimelineOK = !!(window.CSS && CSS.supports && CSS.supports('animation-timeline: view()')); } catch (e) { /* no CSS.supports */ }

  function $(id) { return document.getElementById(id); }
  function on(el, evt, fn, opts) { if (el) el.addEventListener(evt, fn, opts || false); }
  function raf(fn) {
    if (window.requestAnimationFrame) requestAnimationFrame(fn);
    else setTimeout(fn, 16);
  }
  function each(list, fn) { Array.prototype.forEach.call(list || [], fn); }

  /* ---------------- toasts ----------------
     Small dark pills, bottom centre, for the moments the page
     used to change silently: a pair confirmed, a file on its
     way down, the kit unlocked. Text is set with textContent —
     file names can never inject markup. */
  var toastBox = null;
  function toast(msg) {
    if (!toastBox) {
      toastBox = document.createElement('div');
      toastBox.className = 'ss-toasts';
      toastBox.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastBox);
    }
    while (toastBox.children.length >= 3) toastBox.removeChild(toastBox.firstChild);
    var t = document.createElement('div');
    t.className = 'ss-toast';
    t.textContent = msg;
    toastBox.appendChild(t);
    raf(function () { t.classList.add('is-in'); });
    setTimeout(function () {
      t.classList.remove('is-in');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 400);
    }, 3400);
  }

  /* ---------------- count-up numerals ----------------
     The stat numbers (and the hero window's) tick from 0 to
     the real value the engine produced. The final textContent
     is always exactly the rendered number — animation never
     changes a figure, only how it arrives. */
  function countUp(el, dur) {
    var target = parseInt(String(el.textContent).replace(/[^\d]/g, ''), 10);
    if (isNaN(target)) return;
    if (reduced || target <= 0 || !window.requestAnimationFrame) {
      el.textContent = String(target);
      return;
    }
    var t0 = null;
    function frame(ts) {
      if (t0 === null) t0 = ts;
      var t = Math.min((ts - t0) / dur, 1);
      var eased = 1 - Math.pow(1 - t, 3);
      el.textContent = String(Math.round(target * eased));
      if (t < 1) requestAnimationFrame(frame);
      else el.textContent = String(target);
    }
    requestAnimationFrame(frame);
  }
  function countStats() {
    var cards = $('stat-cards');
    if (cards) each(cards.querySelectorAll('.stat-num'), function (n) { countUp(n, 700); });
  }

  /* ---------------- the results reveal cascade ----------------
     app.js re-renders the results on every run; a MutationObserver
     on the four containers it rewrites replays the cascade each
     time: banner → stat cards (with count-up) → chooser → rows
     in sequence (per-row delay capped, so a 200-row table still
     lands fast) → the sticky summary. Classes are removed on
     animationend, handing hover/transition control back to CSS. */
  var resultsEl = $('results');
  function arm(el, delayMs) {
    if (!el) return;
    el.classList.remove('ss-in');
    void el.offsetWidth; // restart the animation on a persistent element
    el.style.animationDelay = delayMs + 'ms';
    el.classList.add('ss-in');
  }
  function playCascade() {
    countStats();
    if (reduced || !resultsEl) return;
    arm($('verdict'), 0);
    var cards = $('stat-cards');
    if (cards) each(cards.children, function (c, i) { arm(c, 110 + i * 90); });
    arm($('truth-row'), 270);
    var body = $('results-body');
    if (body) each(body.querySelectorAll('tr'), function (tr, i) {
      tr.style.animationDelay = Math.min(320 + i * 40, 800) + 'ms';
      tr.classList.add('ss-row-in');
    });
    arm($('sticky-summary'), 400);
  }
  on(resultsEl, 'animationend', function (ev) {
    var t = ev.target;
    if (!t.classList) return;
    if (t.classList.contains('ss-in') || t.classList.contains('ss-row-in')) {
      t.classList.remove('ss-in');
      t.classList.remove('ss-row-in');
      t.style.animationDelay = '';
    }
    if (t.classList.contains('ss-pulse')) t.classList.remove('ss-pulse');
  });

  var cascadeQueued = false;
  function queueCascade() {
    if (cascadeQueued) return;
    cascadeQueued = true;
    raf(function () { cascadeQueued = false; playCascade(); clearCheckLoading(); });
  }
  if (window.MutationObserver && resultsEl) {
    var renderObserver = new MutationObserver(queueCascade);
    each(['verdict', 'stat-cards', 'results-body', 'sticky-summary'], function (id) {
      var el = $(id);
      if (el) renderObserver.observe(el, { childList: true });
    });
  }

  /* ---------------- check button: working state ---------------- */
  var checkBtn = $('btn-check');
  var checkTimer = null;
  function clearCheckLoading() {
    if (!checkBtn) return;
    checkBtn.classList.remove('is-loading');
    checkBtn.removeAttribute('aria-busy');
  }
  on(checkBtn, 'click', function () {
    if (checkBtn.disabled) return;
    checkBtn.classList.add('is-loading');
    checkBtn.setAttribute('aria-busy', 'true');
    clearTimeout(checkTimer);
    checkTimer = setTimeout(clearCheckLoading, 2500); // safety net; the render observer clears it first
  });

  /* ---------------- table pulse (chooser switch / pair answer) ---------------- */
  function pulseTable() {
    if (reduced) return;
    var sc = document.querySelector('.results .table-scroll');
    if (!sc) return;
    sc.classList.remove('ss-pulse');
    void sc.offsetWidth;
    sc.classList.add('ss-pulse');
  }
  on($('truth-row'), 'change', function (ev) {
    if (ev.target && ev.target.name === 'truth') pulseTable();
  });
  on($('results-body'), 'click', function (ev) {
    var t = ev.target;
    if (!t.closest) return;
    if (t.closest('[data-confirm]')) {
      pulseTable();
      toast('Same product — confirmed. The check has been re-run with them linked.');
    } else if (t.closest('[data-dismiss]')) {
      pulseTable();
      toast('Not the same product — noted. The check has been re-run.');
    }
  });

  /* ---------------- kit: unlock spinner, success toast, download feedback ---------------- */
  var keyForm = $('key-form');
  var submitBtn = keyForm ? keyForm.querySelector('button[type="submit"]') : null;
  var unlockTimer = null;
  function clearUnlockLoading() {
    if (!submitBtn) return;
    submitBtn.classList.remove('is-loading');
    submitBtn.removeAttribute('aria-busy');
  }
  on(keyForm, 'submit', function () {
    if (!submitBtn) return;
    submitBtn.classList.add('is-loading');
    submitBtn.setAttribute('aria-busy', 'true');
    clearTimeout(unlockTimer);
    unlockTimer = setTimeout(clearUnlockLoading, 15000); // the endpoint answering clears it first
  });
  if (window.MutationObserver) {
    var keyObserver = new MutationObserver(function () {
      var success = $('key-success');
      var err = $('key-error');
      var unlocked = success && !success.hidden;
      if (unlocked || (err && !err.hidden) || (keyForm && keyForm.hidden)) {
        clearUnlockLoading();
        if (unlocked && !success._ssToasted) {
          success._ssToasted = true;
          toast('Kit unlocked — your files are ready below.');
        }
      }
    });
    each(['key-success', 'key-error', 'key-form'], function (id) {
      var el = $(id);
      if (el) keyObserver.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    });
  }
  on($('dl-rows'), 'click', function (ev) {
    var t = ev.target;
    if (!t.closest) return;
    var btn = t.closest('button');
    if (!btn || /Print checklist/.test(btn.textContent)) return;
    var row = btn.closest('.dl-row');
    var name = row ? row.querySelector('.dl-name') : null;
    toast('Downloading ' + (name ? name.textContent : 'your file') + ' — made on this device.');
  });
  on($('btn-download-all'), 'click', function () { toast('Downloading all your kit files.'); });
  on($('btn-recheck'), 'click', function () { toast('Rechecked — the new numbers are in the line above.'); });

  /* ---------------- FAQ: smooth height accordions ----------------
     Native <details> snaps open; here the summary click is
     intercepted and the panel's height is animated with the
     Web Animations API, the chevron turning as it goes. Any
     environment without element.animate keeps the native
     behaviour, and reduced motion keeps it too. */
  function animateDetails(d, summary) {
    if (d._ssAnim) d._ssAnim.cancel();
    var opening = !d.open;
    var cs = window.getComputedStyle(d);
    var padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var closedH = summary.offsetHeight + padV;
    var startH, endH;
    if (opening) {
      d.open = true; // chevron + open styling land now; height catches up
      endH = d.offsetHeight;
      startH = closedH;
    } else {
      startH = d.offsetHeight;
      endH = closedH;
    }
    if (!startH || !endH || startH === endH) { d.open = opening; return; }
    d.style.overflow = 'hidden';
    d.style.height = startH + 'px';
    var anim = d.animate(
      [{ height: startH + 'px' }, { height: endH + 'px' }],
      { duration: 300, easing: 'cubic-bezier(.22,.68,.32,1)' }
    );
    d._ssAnim = anim;
    var p = d.querySelector('p');
    if (opening && p && p.animate) {
      p.animate(
        [{ opacity: 0, transform: 'translateY(-5px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 320, easing: 'ease-out' }
      );
    }
    function settle(finished) {
      d._ssAnim = null;
      d.style.overflow = '';
      d.style.height = '';
      if (finished && !opening) d.open = false;
    }
    anim.onfinish = function () { settle(true); };
    anim.oncancel = function () { settle(false); };
  }
  if (!reduced) {
    each(document.querySelectorAll('.faq details'), function (d) {
      var summary = d.querySelector('summary');
      if (!summary || !d.animate) return;
      summary.addEventListener('click', function (ev) {
        ev.preventDefault();
        animateDetails(d, summary);
      });
    });
  }

  /* ---------------- nav: scroll state + active section ---------------- */
  var head = document.querySelector('.site-head');
  function onScroll() {
    if (head) head.classList.toggle('is-scrolled', window.scrollY > 10);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  if (hasIO) {
    var linkFor = {};
    each(document.querySelectorAll('.head-link'), function (a) {
      linkFor[a.getAttribute('href')] = a;
    });
    var sectionObserver = new IntersectionObserver(function (entries) {
      each(entries, function (en) {
        if (!en.isIntersecting) return;
        var a = linkFor['#' + en.target.id];
        if (!a) return;
        each(document.querySelectorAll('.head-link.is-active'), function (x) {
          x.classList.remove('is-active');
        });
        a.classList.add('is-active');
      });
    }, { rootMargin: '-38% 0px -55% 0px' });
    each(['checks', 'faq'], function (id) {
      var s = $(id);
      if (s && linkFor['#' + id]) sectionObserver.observe(s);
    });
  }

  /* ---------------- scroll reveals (fallback only) ----------------
     Ultra+ already reveals on scroll with CSS view timelines
     where the browser supports them. Only where it doesn't
     (and motion is welcome) do we hide-then-reveal with an
     IntersectionObserver — elements are hidden by this script
     itself, so no-JS and reduced-motion readers never lose
     content to a reveal that never fires. */
  if (hasIO && !viewTimelineOK && !reduced) {
    var revealEls = document.querySelectorAll(
      '.check-item, .section h2, .section-sub, .kit-card, .faq details, .site-foot h3'
    );
    each(revealEls, function (el) { el.classList.add('ss-rvl'); });
    var revealObserver = new IntersectionObserver(function (entries) {
      each(entries, function (en) {
        if (en.isIntersecting) {
          en.target.classList.add('ss-rvl-in');
          revealObserver.unobserve(en.target);
        }
      });
    }, { threshold: 0.12 });
    each(revealEls, function (el) { revealObserver.observe(el); });
  }

  /* ---------------- first paint ----------------
     The worked example is already rendered when this file runs;
     count its numbers up (the hero window where they're in
     view, the stat cards for when the seller scrolls down). */
  countStats();
  each(document.querySelectorAll('.hv-num'), function (n) { countUp(n, 850); });
})();
