// ==UserScript==
// @name         Trading Simulator drill lock
// @namespace    nic-trading-game
// @version      18.0
// @description  Auto-locks a TradingView chart into Bar Replay from a drill link hash: #sim=SYMBOL,YYYY-MM-DD[,RESOLUTION]. The date is the Select-date value = first bar to reveal (decision eve + 1 trading day). Verified live 2026-12-13 (MSFT + Drill 1 AOSL/SPY/SMH).
// @match        https://www.tradingview.com/chart/*
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/nburkett/public-tampermonkey-scripts/main/tv-simulator.user.js
// @downloadURL  https://raw.githubusercontent.com/nburkett/public-tampermonkey-scripts/main/tv-simulator.user.js
// @grant        none
// ==/UserScript==
(function () {
  'use strict';
  const m = location.hash.match(/sim=([A-Za-z0-9.:_-]+),(\d{4}-\d{2}-\d{2})(?:,([A-Za-z0-9]+))?/);
  if (!m) return;
  const [, symbol, date, resolution] = m;

  const badge = (text, ok) => {
    let el = document.getElementById('sim-lock-badge');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sim-lock-badge';
      el.style.cssText = 'position:fixed;top:52px;right:12px;z-index:99999;cursor:pointer;' +
        'padding:6px 14px;border-radius:6px;font:600 13px system-ui;color:#eef4f0;background:#173d2a;' +
        'border:1px solid #2ea36b;max-width:94vw;text-align:center';
      el.title = 'click to dismiss';
      el.onclick = () => el.remove();
      document.body.appendChild(el);
    }
    el.textContent = text;
    if (!ok) { el.style.background = '#4a2417'; el.style.borderColor = '#e06c3f'; }
  };
  const unwrap = v => (v && typeof v === 'object' && typeof v.value === 'function') ? v.value() : v;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function waitFor(fn, label, timeoutMs = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try { const v = fn(); if (v) return v; } catch (e) { /* not ready */ }
      await sleep(250);
    }
    throw new Error('timed out waiting for ' + label);
  }

  async function lock() {
    badge('SIM: locking ' + symbol + ' @ ' + date + ' …', true);
    const chart = await waitFor(
      () => window.TradingViewApi._activeChartWidgetWV.value(), 'chart widget');
    chart.setSymbol(symbol, {});
    if (resolution) chart.setResolution(resolution, {});
    await sleep(600);

    // _replayApi stays null on web; the controller is the real surface.
    // Replay mode must be enabled before the date dialog applies.
    const ret = await Promise.race([
      window.TradingViewApi._loadReplayController(),
      sleep(5000).then(() => null),
    ]);
    const ctrl = ret && ret.controller;
    if (ctrl && typeof ctrl.enableReplayMode === 'function') {
      const r = ctrl.enableReplayMode(new Date(date + 'T00:00:00Z').getTime());
      if (r && typeof r.then === 'function') await Promise.race([r, sleep(5000)]);
      await sleep(200);
    }

    const btn = await waitFor(
      () => document.getElementById('header-toolbar-replay'), 'replay button', 15000);
    if (btn.getAttribute('aria-pressed') !== 'true') btn.click();
    const press = el => {
      for (const t of ['pointerdown','mousedown','pointerup','mouseup','click'])
        el.dispatchEvent(new MouseEvent(t, {bubbles: true, cancelable: true}));
    };
    const findDialog = () => document.querySelector('[data-name="select-date-dialog"]');
    const waitDialog = async ms => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const d = findDialog(); if (d) return d; await sleep(150); }
      return null;
    };
    // Primary (v17): controller selectDate(ts) — desktop MCP evidence;
    // bypasses chevron/menu/dialog entirely if web controller honors it.
    let dialog = null;
    if (ctrl && typeof ctrl.selectDate === 'function') {
      try {
        const tsSec = Math.floor(new Date(date + 'T00:00:00Z').getTime() / 1000);
        const r = ctrl.selectDate(tsSec);
        if (r && typeof r.then === 'function') r.catch(() => {}); // poll state, don't await
      } catch (e) { /* fall through to dialog paths */ }
      const t0 = Date.now();
      while (Date.now() - t0 < 3000) {
        if (unwrap(ctrl.isReplayStarted()) && unwrap(ctrl.replayCurrentDate()) != null) {
          dialog = 'api';
          break;
        }
        await sleep(100);
      }
    }
    if (!dialog) dialog = await waitDialog(2500);
    if (!dialog) {
      // Primary, DOM spec verified live 2026-12-13: chevron button
      // aria-label "Select starting point" -> menuitem "Date…" -> dialog.
      let stage = 'chevron?';
      const openViaMenu = async (actChevron, actItem) => {
        const t0 = Date.now();
        let chevron = null;
        while (Date.now() - t0 < 3000 && !chevron) {
          chevron = document.querySelector(
            '[data-tooltip="Select starting point"], [data-tooltip*="starting point"],' +
            ' button[aria-label="Select starting point"], button[title="Select starting point"],' +
            ' [aria-label*="starting point"], [title*="starting point"]');
          if (!chevron) {
            // Structural fallback: first haspopup button inside replay toolbar.
            const bar = document.querySelector('[class*="replayToolbar"]');
            if (bar) chevron = bar.querySelector('button[aria-haspopup]') ||
              [...bar.querySelectorAll('button')].find(b => !b.textContent.trim());
          }
          if (!chevron) await sleep(150);
        }
        if (!chevron) {
          const bar = document.querySelector('[class*="replayToolbar"]');
          const btns = bar ? [...bar.querySelectorAll('button')].map(b =>
            (b.getAttribute('aria-label') || b.title || b.textContent.trim() || '?').slice(0, 24)) : [];
          stage = 'no-chevron btns=[' + btns.join('|') + ']';
          return null;
        }
        stage = 'chevron-found';
        actChevron(chevron);
        let item = null;
        const t1 = Date.now();
        while (Date.now() - t1 < 2000 && !item) {
          item = [...document.querySelectorAll('[role="menuitemcheckbox"], [role="menuitem"]')]
            .find(e => e.textContent.trim().startsWith('Date'));
          if (!item) await sleep(150);
        }
        if (!item) { stage = 'no-menu-item'; return null; }
        stage = 'item-found';
        actItem(item);
        const d = await waitDialog(2500);
        if (!d) stage = 'item-clicked-no-dialog';
        return d;
      };
      const click = el => el.click();
      dialog = await openViaMenu(click, click);
      if (!dialog) dialog = await openViaMenu(press, click);
      if (!dialog) dialog = await openViaMenu(click, press);
      window.__simStage = stage;
    }
    if (!dialog && ctrl) {
      // Secondary: controller API (selectDate opened the dialog in v5).
      try {
        if (ctrl.isJumpToBarModeEnabled && unwrap(ctrl.isJumpToBarModeEnabled()))
          ctrl.toggleJumpToBarMode();
      } catch (e) {}
      try { ctrl.selectDate(); } catch (e) {}
      dialog = await waitDialog(2000);
    }
    if (!dialog) throw new Error('no dialog stage=' + (window.__simStage || '?') + ' jumpToBar=' +
      (ctrl && ctrl.isJumpToBarModeEnabled ? unwrap(ctrl.isJumpToBarModeEnabled()) : '?') + ')');
    if (dialog !== 'api') {
    const input = dialog.querySelector('input');
    if (!input) throw new Error('no date input in dialog');
    input.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, date);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Enter commits the typed date into the calendar's selected state.
    for (const type of ['keydown', 'keypress', 'keyup']) {
      input.dispatchEvent(new KeyboardEvent(type,
        { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }
    await sleep(800);
    const stillOpen = document.querySelector('[data-name="select-date-dialog"]');
    if (stillOpen) {
      const submit = stillOpen.querySelector('button[data-name="submit-button"]') ||
        [...stillOpen.querySelectorAll('button')].find(b => /select|ok|apply/i.test(b.textContent));
      if (submit) { submit.click(); await sleep(1000); }
    }
    }

    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (ctrl && unwrap(ctrl.isReplayStarted()) && unwrap(ctrl.replayCurrentDate()) != null
          && !findDialog()) {
        const cur = new Date(unwrap(ctrl.replayCurrentDate()) * 1000)
          .toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
        const diffDays = (new Date(date) - new Date(cur)) / 86400000;
        if (!(diffDays >= 1 && diffDays <= 5))
          throw new Error('locked at wrong date: ' + cur);
        badge('SIM locked: ' + symbol + ' — last bar ' + cur, true);
        setTimeout(() => document.getElementById('sim-lock-badge')?.remove(), 8000);
        return;
      }
      await sleep(250);
    }
    throw new Error('replay did not initialize');
  }

  lock().catch(e => badge('SIM lock failed: ' + e.message, false));

  // Shift+Left: step back one trading day (TradingView has no native key).
  document.addEventListener('keydown', e => {
    if (!e.shiftKey || e.key !== 'ArrowLeft') return;
    if (/INPUT|TEXTAREA/.test(e.target.tagName) || e.target.isContentEditable) return;
    e.preventDefault();
    const d = new Date(date + 'T12:00:00Z');
    do { d.setUTCDate(d.getUTCDate() - 1); } while ([0, 6].includes(d.getUTCDay()));
    const prev = d.toISOString().slice(0, 10);
    location.hash = 'sim=' + symbol + ',' + prev + (resolution ? ',' + resolution : '');
    location.reload();
  });
})();
