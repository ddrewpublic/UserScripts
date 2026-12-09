// ==UserScript==
// @name         ChatGPT Library Bulk Select (Safe)
// @namespace    https://github.com/ddrewprivate/UserScripts
// @version      0.1.6
// @description  Quickly select or clear Library items, with optional scroll-and-select. Never deletes anything.
// @updateURL    https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Library_Bulk_Select-0.1.0.user.js
// @downloadURL  https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Library_Bulk_Select-0.1.0.user.js
// @author       ddrewprivate
// @license      MIT
// @match        https://chatgpt.com/library*
// @match        https://chatgpt.com/*/library*
// @match        https://chatgpt.com/space/*
// @match        https://chatgpt.com/*/space*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    // ChatGPT is a single-page app. Restrict the toolbar to the Library,
    // not chats, images or the Recently deleted view.
    const CONFIG = Object.freeze({
        // Space's All view uses ARIA rows instead of the legacy attribute.
        rowSelector: '[data-page-table-selectable-row="true"], [role="row"][aria-selected]',
        headerSelector: '[data-testid="artifacts-surface-library-list-header"]',
        checkboxSelector: 'input[type="checkbox"], [role="checkbox"]',
        clickDelayMs: 65,
        loadDelayMs: 700,
        maxScrolls: 150,
        stableScrolls: 5,
        maxRowClicks: 3000,
    });

    const TOOLBAR_ID = 'cgpt-library-bulk-select-safe';
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    // ChatGPT exposes Library content through three route shapes:
    // /library (legacy), /space?artifact=all (all artifacts), and
    // /space/d/<folder-id> (an individual folder).
    // Keep the guard narrower than @match to exclude unrelated Space tabs.
    function isLibraryRoute(pathname, search) {
        const query = new URLSearchParams(search);
        if (query.get('deleted') === 'true') return false;

        // Match optional locale prefixes, e.g. /en-US/space/d/<folder-id>.
        if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?library\/?$/i.test(pathname)) {
            return true;
        }
        if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?space\/?$/i.test(pathname)) {
            return query.get('artifact') === 'all';
        }
        return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?space\/d\/[^/]+\/?$/i.test(pathname);
    }

    const isLibrary = () => isLibraryRoute(location.pathname, location.search);

    let busy = false;
    let stopped = false;
    // Persist dismissal across periodic remount checks, but not a reload
    // or leaving the Library view and returning.
    let dismissed = false;
    // Track SPA navigation so dismissing one folder does not hide the panel
    // in a different folder or in the All artifacts list.
    let previousRoute = null;
    let host = null;
    let shadow = null;
    let status = null;

    function visible(element) {
        if (!(element instanceof Element) || !element.isConnected) return false;
        const rect = element.getBoundingClientRect();
        const css = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && css.display !== 'none' &&
            css.visibility !== 'hidden' && css.opacity !== '0';
    }

    function enabled(element) {
        return element && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
    }

    function checkState(element) {
        if (element.matches('input[type="checkbox"]')) return element.checked;
        const aria = element.getAttribute('aria-checked') ?? element.getAttribute('data-state');
        if (aria === 'true' || aria === 'checked') return true;
        if (aria === 'false' || aria === 'unchecked') return false;
        return null;
    }

    function rows() {
        return [...document.querySelectorAll(CONFIG.rowSelector)]
            .filter(row => visible(row) && enabled(row));
    }

    function rowIsSelected(row) {
        // Do not interpret data-selected="false" as selected merely because
        // the attribute exists.
        const selected = row.getAttribute('aria-selected') ?? row.getAttribute('data-selected');
        if (selected === 'true' || selected === '') return true;
        if (selected === 'false') return false;
        const checkbox = row.querySelector(CONFIG.checkboxSelector);
        return checkbox ? checkState(checkbox) === true : false;
    }

    function itemCheckbox(row) {
        // Space item controls are BUTTON[role=checkbox], with a "Select <item>"
        // label. The control can be hidden until hover; do not filter by
        // visible() and never click the surrounding row (which may open it).
        const choices = [...row.querySelectorAll(CONFIG.checkboxSelector)]
            .filter(element => enabled(element) && element.isConnected);
        return choices.find(element =>
            element.getAttribute('role') === 'checkbox' &&
            /^Select\s+(?!all\b)/i.test(element.getAttribute('aria-label') || '')
        ) || choices.find(element => element.matches('input[type="checkbox"]'))
            || choices[0] || null;
    }

    function namedSelectAll(element) {
        const label = [element.getAttribute('aria-label'), element.getAttribute('title'),
            element.closest('label')?.textContent].filter(Boolean).join(' ').trim();
        return /^select\s+all(?:\s+(?:items|files))?$/i.test(label) ||
            /^select\s+all(?:\s+(?:items|files))?\b/i.test(label);
    }

    function headerCheckbox() {
        const header = document.querySelector(CONFIG.headerSelector);
        if (!header) return null;
        const choices = [...header.querySelectorAll(CONFIG.checkboxSelector)];
        return choices.find(element => enabled(element) && visible(element) && namedSelectAll(element)) ||
            choices.find(element => enabled(element) && visible(element)) || null;
    }

    function showHeaderCheckbox() {
        const header = document.querySelector(CONFIG.headerSelector);
        const target = header?.querySelector('[data-page-table-header-focus-target="true"]') || header;
        if (!target) return;
        const r = target.getBoundingClientRect();
        const options = { bubbles: true, clientX: r.left + 12, clientY: r.top + r.height / 2 };
        target.dispatchEvent(new MouseEvent('mouseover', options));
        target.dispatchEvent(new MouseEvent('mousemove', options));
        target.dispatchEvent(new MouseEvent('mouseenter', { ...options, bubbles: false }));
    }

    function setStatus(text, error = false) {
        if (status) {
            status.textContent = text;
            status.dataset.error = String(error);
        }
        if (error) console.warn('[ChatGPT Library Bulk Select]', text);
    }

    function refreshButtons() {
        if (!shadow) return;
        shadow.querySelectorAll('button').forEach(button => {
            // Keep the dismiss action available during an active selection.
            button.disabled = busy && !['stop', 'dismiss'].includes(button.dataset.command);
        });
        shadow.querySelector('[data-command="stop"]').disabled = !busy;
    }

    async function applyRows(wanted) {
        let clicks = 0;

        // Re-query on each iteration because React may replace DOM nodes.
        while (!stopped && isLibrary() && clicks < CONFIG.maxRowClicks) {
            const row = rows().find(item => rowIsSelected(item) !== wanted);
            if (!row) break;
            const checkbox = itemCheckbox(row);
            if (!checkbox) {
                throw new Error('A displayed item has no selectable checkbox. Stopped.');
            }

            const name = row.getAttribute('aria-label');
            checkbox.click();
            clicks++;

            // Wait for observable ARIA state rather than assuming that a
            // programmatic click was accepted by the application.
            let confirmed = false;
            for (let attempt = 0; attempt < 20 && !stopped; attempt++) {
                await sleep(CONFIG.clickDelayMs);
                const current = row.isConnected ? row : (
                    name ? rows().find(item => item.getAttribute('aria-label') === name) : null
                );
                if (current && rowIsSelected(current) === wanted) {
                    confirmed = true;
                    break;
                }
            }
            if (!confirmed && !stopped) {
                throw new Error(
                    'Selection state did not change for ' +
                    (name || 'an unnamed item') + '. Stopped without more clicks.'
                );
            }

            if (clicks % 10 === 0) {
                setStatus(`Confirmed ${clicks} selection changes…`);
            }
        }

        if (clicks >= CONFIG.maxRowClicks) {
            throw new Error(`Stopped at the safety limit of ${CONFIG.maxRowClicks} row clicks.`);
        }
        return clicks;
    }

    async function selectLoaded() {
        const initial = rows();
        if (!initial.length) throw new Error('No selectable rows detected. Use the All artifacts list view.');
        if (initial.every(rowIsSelected)) return 0;

        // Prefer ChatGPT's native Select all checkbox; this is significantly
        // faster than hundreds of simulated per-file clicks.
        showHeaderCheckbox();
        await sleep(130);
        // Dismiss may occur during the header hover delay.
        if (stopped) return 0;
        const checkbox = headerCheckbox();
        if (checkbox && checkState(checkbox) !== true) {
            checkbox.click();
            await sleep(250);
        }
        // A partial selection or changed UI may leave items unselected.
        // Only toggle controls explicitly associated with file rows.
        return applyRows(true);
    }

    async function clearLoaded() {
        const loaded = rows();
        if (!loaded.length || loaded.every(row => !rowIsSelected(row))) return 0;
        // Clear all currently loaded rows with ChatGPT's header control when
        // possible; otherwise clear only explicitly selected row checkboxes.
        if (loaded.every(rowIsSelected)) {
            showHeaderCheckbox();
            await sleep(130);
            if (stopped) return 0;
            const checkbox = headerCheckbox();
            if (checkbox && checkState(checkbox) !== false) {
                checkbox.click();
                await sleep(250);
            }
        }
        return applyRows(false);
    }

    function scroller() {
        const row = rows()[0];
        let element = row?.parentElement;
        while (element && element !== document.body) {
            const css = getComputedStyle(element);
            if (/(auto|scroll)/.test(css.overflowY) && element.scrollHeight > element.clientHeight + 25) {
                return element;
            }
            element = element.parentElement;
        }
        return document.scrollingElement || document.documentElement;
    }

    async function selectAsScrolling() {
        await selectLoaded();
        let stable = 0;
        let previousBottom = -1;
        let lastScrollHeight = -1;
        for (let i = 0; i < CONFIG.maxScrolls && !stopped && isLibrary(); i++) {
            const target = scroller();
            const before = target.scrollTop;
            target.scrollTop = Math.min(target.scrollHeight, before + Math.max(350, target.clientHeight * 0.9));
            await sleep(CONFIG.loadDelayMs);
            if (stopped) break;
            // Do not re-click the header: selecting it again could clear previous selection.
            await applyRows(true);
            const after = target.scrollTop;
            const height = target.scrollHeight;
            const atBottom = after + target.clientHeight >= height - 8;
            if (atBottom && Math.abs(after - previousBottom) < 5 && height === lastScrollHeight) {
                stable++;
            } else {
                stable = 0;
            }
            previousBottom = after;
            lastScrollHeight = height;
            setStatus(`Scrolled ${i + 1} passes; ${rows().filter(rowIsSelected).length}/${rows().length} currently loaded rows selected.${atBottom ? ' Checking for more…' : ''}`);
            if (stable >= CONFIG.stableScrolls) break;
        }
    }

    async function withBusy(task) {
        if (busy) return;
        busy = true;
        stopped = false;
        refreshButtons();
        try {
            await task();
            if (stopped) setStatus('Stopped. Existing selection is unchanged.');
            else setStatus(`${rows().filter(rowIsSelected).length}/${rows().length} currently loaded rows selected. Review the selection before using ChatGPT’s Delete button.`);
        } catch (error) {
            setStatus(error.message || String(error), true);
            console.error('[ChatGPT Library Bulk Select]', error);
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    function mount() {
        const route = location.pathname + location.search;

        // A new client-side route is a new view. Restore the panel there and
        // stop any still-running selection operation from the prior view.
        if (route !== previousRoute) {
            if (previousRoute !== null && busy) stopped = true;
            dismissed = false;
            previousRoute = route;
        }

        if (!isLibrary()) {
            if (busy) stopped = true;
            dismissed = false;
            host?.remove();
            return;
        }
        // The timer must not revive a dismissed panel.
        if (dismissed) return;
        if (!document.body) return;
        if (host?.isConnected) return;
        if (!host) {
            host = document.createElement('div');
            host.id = TOOLBAR_ID;
            host.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483647';
            shadow = host.attachShadow({ mode: 'open' });
            shadow.innerHTML = `
                <style>
                    .panel { width:310px; padding:13px; border:1px solid #777; border-radius:12px;
                        background:#242424; color:#f1f1f1; box-shadow:0 6px 24px #0007;
                        font:13px/1.45 system-ui,sans-serif; }
                    .header { display:flex; align-items:center; justify-content:space-between;
                        gap:8px; margin-bottom:9px; }
                    .title { font-size:14px; font-weight:700; }
                    .buttons { display:grid; grid-template-columns:1fr 1fr; gap:7px; }
                    button { padding:9px 7px; border:1px solid #777; border-radius:7px;
                        background:#373737; color:#fff; cursor:pointer; font:inherit; }
                    button:hover:not(:disabled) { background:#4c4c4c; }
                    button:disabled { opacity:.45; cursor:default; }
                    .dismiss { width:28px; height:28px; flex-shrink:0; padding:0;
                        border:0; background:transparent; font-size:21px; line-height:1; }
                    button:focus-visible { outline:2px solid #9cf; outline-offset:2px; }
                    .status { margin-top:9px; color:#ddd; overflow-wrap:anywhere; white-space:pre-wrap; }
                    .status[data-error="true"] { color:#ffb7b7; }
                    .hint { color:#bbb; font-size:11px; margin-top:7px; }
                </style>
                <section class="panel" aria-label="Library bulk selection helper">
                    <div class="header">
                        <div class="title">Library bulk selection</div>
                        <button class="dismiss" type="button" data-command="dismiss"
                            aria-label="Dismiss Library bulk selection panel"
                            title="Hide panel until reload">×</button>
                    </div>
                    <div class="buttons">
                        <button data-command="select">Select loaded</button>
                        <button data-command="clear">Clear loaded</button>
                        <button data-command="scroll">Scroll + select</button>
                        <button data-command="stop" disabled>Stop</button>
                    </div>
                    <div class="status" role="status" aria-live="polite">Choose List view. No deletion is automated.</div>
                    <div class="hint">Only loaded rows can be selected directly. Scroll + select tries to load more; always review before deleting.</div>
                </section>`;
            status = shadow.querySelector('.status');
            shadow.querySelector('[data-command="select"]').addEventListener('click', () => withBusy(selectLoaded));
            shadow.querySelector('[data-command="clear"]').addEventListener('click', () => withBusy(clearLoaded));
            shadow.querySelector('[data-command="scroll"]').addEventListener('click', () => withBusy(selectAsScrolling));
            shadow.querySelector('[data-command="stop"]').addEventListener('click', () => {
                stopped = true;
                setStatus('Stopping after the current selection…');
            });
            shadow.querySelector('[data-command="dismiss"]').addEventListener('click', () => {
                // Cancel ongoing selection and hide until reload/navigation.
                stopped = true;
                dismissed = true;
                host?.remove();
            });
        }
        document.body.append(host);
    }

    mount();
    // Handles ChatGPT client-side navigation and late table rendering.
    setInterval(mount, 700);
})();
