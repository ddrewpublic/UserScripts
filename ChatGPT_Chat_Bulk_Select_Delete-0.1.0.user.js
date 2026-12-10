// ==UserScript==
// @name         ChatGPT Chat Bulk Select & Delete (Safe)
// @namespace    https://github.com/ddrewprivate/UserScripts
// @version      0.1.2
// @updateURL    https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js
// @downloadURL  https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js
// @description  Select specific chats from the sidebar and delete them only after explicit confirmation.
// @author       ddrewprivate
// @license      MIT
// @match        https://chatgpt.com/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    // Read-only configuration. The batch limit and pause help prevent
    // accidental large deletions and rapid-fire requests to ChatGPT.
    const CONFIG = Object.freeze({
        panelId: 'cgpt-chat-bulk-delete-panel',
        checkboxClass: 'cgpt-chat-bulk-checkbox',
        maxBatchSize: 100,
        deleteDelayMs: 900,
        scanDelayMs: 250,
        fallbackScanMs: 2000,
        // Only conversation IDs with this shape are accepted for requests.
        chatIdPattern: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
    });

    const selected = new Map();   // Conversation ID -> displayed chat title.
    const deleted = new Set();    // Locally confirmed deletions for this tab.
    const originalStyles = new WeakMap();
    const logPrefix = '[ChatGPT Chat Bulk Select]';

    let panel = null;
    let shadow = null;
    let scanTimer = null;
    let running = false;
    let stopRequested = false;
    let dismissed = false;
    let lastStatus = 'Select chats from the sidebar. Nothing is deleted automatically.';
    let visibleCount = 0;

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    /**
     * Parse an ordinary ChatGPT conversation link without trusting arbitrary
     * text or permitting third-party URLs. Project chat routes are accepted.
     *
     * @param {string} href - The link's href attribute.
     * @returns {string|null} Normalised conversation UUID, or null.
     */
    function chatIdFromHref(href) {
        if (!href) return null;
        try {
            const url = new URL(href, location.origin);
            if (url.origin !== location.origin) return null;
            const match = url.pathname.match(/(?:^|\/)c\/([^/]+)\/?$/i);
            if (!match || !CONFIG.chatIdPattern.test(match[1])) return null;
            return match[1].toLowerCase();
        } catch (error) {
            console.debug(logPrefix, 'Skipped invalid chat href:', error);
            return null;
        }
    }

    /**
     * Restrict checkbox injection to sidebar history entries, never chat
     * messages, linked content, project cards, or the main conversation view.
     *
     * @param {Element} item - History link or history item element.
     * @returns {boolean} Whether it belongs to the sidebar history.
     */
    function isSidebarChat(item) {
        // Reject links inside message content, menus and editable areas.
        // An encompassing <main> element is NOT sufficient grounds for
        // rejection: ChatGPT's sidebar may itself be nested inside <main>.
        if (item.closest(
            '[data-message-author-role], ' +
            '[data-testid^="conversation-turn"], [role="dialog"], ' +
            '[role="menu"], [contenteditable="true"]'
        )) return false;

        // ChatGPT has used both named sidebar landmarks and generic <nav>
        // containers. Its current slideover sidebar uses a separate ID.
        return Boolean(item.closest(
            '#history, #stage-slideover-sidebar, #sidebar, ' +
            'nav, [role="navigation"], ' +
            '[data-testid="chat-history"], [data-testid="history-list"], ' +
            'li[data-testid^="history-item-"], [data-sidebar-item="true"], ' +
            'aside, [data-testid="sidebar"]'
        ));
    }

    /**
     * Discover actual sidebar chat anchors. Prefer semantic landmarks. When
     * none exist, accept only a visible, left-side cluster of at least three
     * valid conversation links. This accommodates sidebar wrappers changing
     * without treating arbitrary links in message content as deletable chats.
     *
     * @returns {HTMLAnchorElement[]} Confirmed chat-history links.
     */
    function sidebarChatLinks() {
        const links = [...document.querySelectorAll('a[href*="/c/"]')]
            .filter(link => Boolean(chatIdFromHref(link.getAttribute('href'))));

        // Keep recognized sidebar landmarks as the preferred identification.
        const marked = links.filter(isSidebarChat);
        if (marked.length) return marked;

        // ChatGPT can render its conversation history without recognizable
        // sidebar landmarks. v0.1.1 also required link geometry, which may
        // report zero-size or unexpected coordinates for React/virtualized
        // rows. User diagnostics confirmed 23 valid conversation links but
        // zero recognizable sidebar rows. Do not require layout coordinates.
        //
        // Treat a group of at least three real, same-origin conversation
        // anchors as selectable candidates, but exclude actual message
        // content, menus, dialogs and editable areas.
        //
        // This is an explicit-selection fallback: nothing is deleted merely
        // because a link is recognized. Each chat must first be selected,
        // followed by the existing typed DELETE confirmation.
        const unmarked = links.filter(link => !link.closest(
            '[data-message-author-role], ' +
            '[data-testid^="conversation-turn"], ' +
            '[role="dialog"], [role="menu"], [contenteditable="true"]'
        ));

        const uniqueChats = new Set(unmarked.map(link =>
            chatIdFromHref(link.getAttribute('href'))
        ));
        return uniqueChats.size >= 3 ? unmarked : [];
    }

    /**
     * Resolve the smallest safe containing row, so that our checkbox is a
     * sibling of the chat link, not an interactive element nested inside it.
     *
     * @param {Element} element - An anchor or identified history item.
     * @returns {Element|null} Sidebar row.
     */
    function chatRow(element) {
        const row = element.closest(
            'li[data-testid^="history-item-"], [data-sidebar-item="true"], li, [role="listitem"]'
        );
        if (row && !row.closest('main, article')) return row;
        return element.tagName === 'A' ? element.parentElement : element;
    }

    /**
     * Gather only chats presently represented by DOM items. Unloaded history
     * is never silently selected. Existing selections survive virtualisation.
     *
     * @returns {Map<string, {row: Element, title: string}>} Loaded chats.
     */
    function loadedChats() {
        const found = new Map();
        const links = sidebarChatLinks();
        for (const link of links) {
            const id = chatIdFromHref(link.getAttribute('href'));
            if (!id || deleted.has(id)) continue;
            const row = chatRow(link);
            if (!row || !row.isConnected || found.has(id)) continue;
            const title = (
                link.getAttribute('title') ||
                link.getAttribute('aria-label') ||
                link.textContent ||
                row.getAttribute('aria-label') ||
                `Chat ${id.slice(0, 8)}`
            ).trim().replace(/\s+/g, ' ').slice(0, 200);
            found.set(id, {row, title: title || `Chat ${id.slice(0, 8)}`});
        }

        // Fallback for ChatGPT history rows whose link is not yet rendered.
        // Only a valid UUID in the history-item test ID is accepted.
        for (const row of document.querySelectorAll('li[data-testid^="history-item-"]')) {
            if (!isSidebarChat(row)) continue;
            const id = row.getAttribute('data-testid').replace(/^history-item-/, '').toLowerCase();
            if (!CONFIG.chatIdPattern.test(id) || found.has(id) || deleted.has(id)) continue;
            const title = (row.getAttribute('aria-label') || row.textContent ||
                `Chat ${id.slice(0, 8)}`).trim().replace(/\s+/g, ' ').slice(0, 200);
            found.set(id, {row, title: title || `Chat ${id.slice(0, 8)}`});
        }
        return found;
    }

    /** Update the floating panel without replacing buttons or event handlers. */
    function refreshPanel() {
        if (!shadow) return;
        const count = selected.size;
        const summary = shadow.querySelector('[data-part="count"]');
        const status = shadow.querySelector('[data-part="status"]');
        const deleteButton = shadow.querySelector('[data-action="delete"]');
        const stopButton = shadow.querySelector('[data-action="stop"]');

        if (summary) summary.textContent = `${count} selected · ${visibleCount} loaded`;
        if (status) status.textContent = lastStatus;
        if (deleteButton) {
            deleteButton.textContent = `Delete (${count})`;
            deleteButton.disabled = running || count === 0;
        }
        if (stopButton) stopButton.disabled = !running;
        shadow.querySelectorAll('[data-action="select"], [data-action="clear"]')
            .forEach(button => { button.disabled = running; });
    }

    /** Report progress and errors both visibly and in the browser console. */
    function setStatus(message, error = false) {
        lastStatus = message;
        if (error) console.error(logPrefix, message);
        else console.info(logPrefix, message);
        refreshPanel();
    }

    /** Keep checkboxes synced with the selection map after React rerenders. */
    function refreshCheckboxes() {
        for (const checkbox of document.querySelectorAll(`.${CONFIG.checkboxClass}`)) {
            const id = checkbox.dataset.chatId;
            if (!id || deleted.has(id)) {
                checkbox.remove();
                continue;
            }
            checkbox.checked = selected.has(id);
        }
    }

    /**
     * Insert one checkbox for a real sidebar chat. Capture and restore the
     * few inline styles changed to make space for the checkbox.
     */
    function addCheckbox(id, title, row) {
        const existing = row.querySelector(`.${CONFIG.checkboxClass}`);
        if (existing) {
            existing.dataset.chatId = id;
            existing.checked = selected.has(id);
            return;
        }

        const link = [...row.querySelectorAll('a[href]')]
            .find(anchor => chatIdFromHref(anchor.getAttribute('href')) === id);
        if (!originalStyles.has(row)) {
            originalStyles.set(row, {
                position: row.style.position,
                paddingLeft: row.style.paddingLeft,
            });
        }

        // Relative positioning anchors the checkbox beside the row text.
        if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
        row.style.paddingLeft = '28px';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = CONFIG.checkboxClass;
        checkbox.dataset.chatId = id;
        checkbox.checked = selected.has(id);
        checkbox.setAttribute('aria-label', `Select chat: ${title}`);
        checkbox.title = `Select chat: ${title}`;
        checkbox.style.cssText = [
            'position:absolute', 'left:5px', 'top:50%', 'transform:translateY(-50%)',
            'width:16px', 'height:16px', 'margin:0', 'z-index:5', 'cursor:pointer',
            'accent-color:#10a37f',
        ].join(';');

        // A checkbox click must never trigger the chat link underneath.
        for (const eventName of ['click', 'mousedown', 'pointerdown', 'keydown']) {
            checkbox.addEventListener(eventName, event => event.stopPropagation());
        }
        checkbox.addEventListener('change', event => {
            event.stopPropagation();
            if (running) {
                checkbox.checked = selected.has(id);
                return;
            }
            if (checkbox.checked) selected.set(id, title);
            else selected.delete(id);
            refreshPanel();
        });
        // A row is only used as a sibling container, not clicked by us.
        row.insertBefore(checkbox, row.firstChild);
    }

    /** Scan for newly loaded history rows without selecting them by default. */
    function scan() {
        if (dismissed || !document.body) return;
        try {
            const chats = loadedChats();
            visibleCount = chats.size;
            for (const [id, chat] of chats) addCheckbox(id, chat.title, chat.row);
            refreshCheckboxes();
            refreshPanel();
        } catch (error) {
            setStatus(`Could not inspect sidebar: ${error.message}`, true);
        }
    }

    /** Debounce mutation observer callbacks caused by React and this script. */
    function scheduleScan() {
        if (dismissed || scanTimer !== null) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            scan();
        }, CONFIG.scanDelayMs);
    }

    /** Select only loaded rows, never undisplayed or archived conversations. */
    function selectLoaded() {
        if (running) return;
        const chats = loadedChats();
        for (const [id, chat] of chats) selected.set(id, chat.title);
        refreshCheckboxes();
        setStatus(`Selected ${chats.size} currently loaded chats. Review before deleting.`);
    }

    /** Clear all selections, including chats no longer present in the DOM. */
    function clearSelected() {
        if (running) return;
        selected.clear();
        refreshCheckboxes();
        setStatus('Selection cleared.');
    }

    /**
     * Fetch an access token using ChatGPT's own logged-in browser session.
     * Tokens are never stored, persisted or sent to another domain.
     *
     * @returns {Promise<string>} Ephemeral access token.
     */
    async function accessToken() {
        const response = await fetch('/api/auth/session', {
            method: 'GET', credentials: 'include', cache: 'no-store',
        });
        if (!response.ok) {
            throw new Error(`Session check returned HTTP ${response.status}.`);
        }
        const session = await response.json();
        if (!session || typeof session.accessToken !== 'string' || !session.accessToken) {
            throw new Error('ChatGPT did not return an access token. Sign in and reload.');
        }
        return session.accessToken;
    }

    /**
     * Request deletion of exactly one conversation. A successful HTTP status
     * is not enough when the server explicitly reports success=false.
     *
     * @param {string} id - Validated conversation UUID.
     * @param {string} token - Session token, held only during the batch.
     * @returns {Promise<void>} Resolves only after a successful response.
     */
    async function deleteChat(id, token) {
        if (!CONFIG.chatIdPattern.test(id)) {
            throw new Error('Refusing to delete an invalid conversation ID.');
        }
        const response = await fetch(`/backend-api/conversation/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({is_visible: false}),
        });

        // Do not continue after authentication, rate-limit, or server errors.
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} deleting chat ${id.slice(0, 8)}.`);
        }
        const text = await response.text();
        if (text) {
            let data;
            try {
                data = JSON.parse(text);
            } catch (error) {
                throw new Error(`Unrecognised deletion response for ${id.slice(0, 8)}.`);
            }
            if (data?.success === false || data?.error) {
                throw new Error(`ChatGPT rejected deletion of ${id.slice(0, 8)}.`);
            }
        }
    }

    /**
     * Delete a snapshot of the explicitly selected chat IDs. Nothing starts
     * without a user-initiated, typed confirmation. On any error, stop early
     * and leave remaining conversations selected for manual review/retry.
     */
    async function deleteSelected() {
        if (running || selected.size === 0) return;
        const batch = [...selected.entries()];
        if (batch.length > CONFIG.maxBatchSize) {
            setStatus(`Select at most ${CONFIG.maxBatchSize} chats per batch.`, true);
            return;
        }

        const preview = batch.slice(0, 6).map(([, title]) => `• ${title}`).join('\n');
        const more = batch.length > 6 ? `\n… plus ${batch.length - 6} more.` : '';
        const answer = window.prompt(
            `Delete ${batch.length} selected chat(s)?\n\n${preview}${more}` +
            '\n\nDeletion cannot be undone. Type DELETE to confirm:',
            ''
        );
        if (answer !== 'DELETE') {
            setStatus('Deletion cancelled; selections retained.');
            return;
        }

        running = true;
        stopRequested = false;
        let succeeded = 0;
        let failure = null;
        refreshPanel();
        try {
            // Fetch the token only after deliberate confirmation.
            const token = await accessToken();
            for (const [id] of batch) {
                if (stopRequested) break;
                try {
                    await deleteChat(id, token);
                    succeeded++;
                    deleted.add(id);
                    selected.delete(id);
                    refreshCheckboxes();
                    setStatus(`Deleted ${succeeded}/${batch.length}; ${selected.size} still selected.`);
                } catch (error) {
                    failure = error;
                    console.error(logPrefix, `Deletion failed for ${id}:`, error);
                    break;
                }
                // Pause between calls to reduce rate-limit failures.
                if (!stopRequested) await sleep(CONFIG.deleteDelayMs);
            }
        } catch (error) {
            failure = error;
            console.error(logPrefix, 'Batch did not start:', error);
        } finally {
            running = false;
            refreshPanel();
            if (failure) {
                setStatus(`Stopped after ${succeeded} deletions: ${failure.message}`, true);
            } else if (stopRequested) {
                setStatus(`Stopped: ${succeeded} deleted. Remaining chats stay selected.`);
            } else {
                setStatus(`Completed: ${succeeded} deleted. Reload ChatGPT to refresh the sidebar.`);
            }
        }
    }

    /** Dismiss the toolbar and its checkboxes until the next page reload. */
    function dismiss() {
        stopRequested = true;
        dismissed = true;
        if (scanTimer !== null) clearTimeout(scanTimer);
        for (const checkbox of document.querySelectorAll(`.${CONFIG.checkboxClass}`)) {
            const row = checkbox.parentElement;
            checkbox.remove();
            const styles = row && originalStyles.get(row);
            if (styles) {
                row.style.position = styles.position;
                row.style.paddingLeft = styles.paddingLeft;
            }
        }
        panel?.remove();
    }

    /**
     * Collect a compact DOM diagnosis with counts only (no chat titles or
     * conversation IDs). This avoids asking users to run console commands.
     */
    function diagnosticReport() {
        const links = [...document.querySelectorAll('a[href*="/c/"]')];
        return {
            scriptVersion: '0.1.2',
            pageType: location.pathname.includes('/c/') ? 'conversation' : 'other',
            conversationLinks: links.length,
            validConversationLinks: links.filter(link =>
                Boolean(chatIdFromHref(link.getAttribute('href')))
            ).length,
            landmarkConversationLinks: links.filter(isSidebarChat).length,
            sidebarConversationLinks: sidebarChatLinks().length,
            // Count reasons instead of assuming a layout-based fallback works.
            excludedMessageLinks: links.filter(link => Boolean(link.closest(
                '[data-message-author-role], ' +
                '[data-testid^="conversation-turn"], ' +
                '[role="dialog"], [role="menu"], [contenteditable="true"]'
            ))).length,
            historyItems: document.querySelectorAll('li[data-testid^="history-item-"]').length,
            recognizedLoadedChats: loadedChats().size,
            injectedCheckboxes: document.querySelectorAll(`.${CONFIG.checkboxClass}`).length,
            selectedCount: selected.size,
        };
    }

    /** Copy one diagnostic report without opening developer tools. */
    async function copyDiagnostics() {
        try {
            await navigator.clipboard.writeText(JSON.stringify(diagnosticReport(), null, 2));
            setStatus('Diagnostics copied. Paste them into the issue or chat.');
        } catch (error) {
            setStatus(`Could not copy diagnostics: ${error.message}`, true);
        }
    }

    /** Create a dismissible UI distinct from the Library userscript. */
    function mountPanel() {
        if (dismissed || !document.body || panel?.isConnected) return;
        panel = document.createElement('div');
        panel.id = CONFIG.panelId;
        panel.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:2147483647';
        shadow = panel.attachShadow({mode: 'open'});
        shadow.innerHTML = `
            <style>
                .panel { width:310px; box-sizing:border-box; padding:12px; border:1px solid #777;
                    border-radius:12px; background:#252525; color:#f2f2f2;
                    box-shadow:0 6px 24px #0008; font:13px/1.45 system-ui,sans-serif; }
                .header { display:flex; justify-content:space-between; align-items:center; gap:8px; }
                .title { font-weight:700; font-size:14px; }
                .count { margin:7px 0; color:#dedede; }
                .buttons { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
                button { cursor:pointer; background:#353535; color:#fff; border:1px solid #777;
                    border-radius:7px; padding:8px; font:inherit; }
                button:hover:not(:disabled) { background:#505050; }
                button:disabled { opacity:.45; cursor:default; }
                button:focus-visible { outline:2px solid #9cf; outline-offset:2px; }
                .delete { background:#742c2c; border-color:#c77; }
                .delete:hover:not(:disabled) { background:#9c3333; }
                .dismiss { flex-shrink:0; border:0; background:transparent;
                    font-size:20px; width:28px; height:28px; padding:0; }
                .status { margin-top:8px; overflow-wrap:anywhere; white-space:pre-wrap;
                    max-height:100px; overflow-y:auto; font-size:12px; color:#ccc; }
                .diagnostic { margin-top:7px; padding:4px 7px; font-size:11px;
                    border-color:#555; background:transparent; }
            </style>
            <section class="panel" aria-label="Chat bulk selection and deletion">
                <div class="header">
                    <div class="title">Chat bulk selection</div>
                    <button type="button" class="dismiss" data-action="dismiss"
                        aria-label="Hide chat bulk selection panel" title="Hide until reload">×</button>
                </div>
                <div class="count" data-part="count">0 selected · 0 loaded</div>
                <div class="buttons">
                    <button type="button" data-action="select">Select loaded</button>
                    <button type="button" data-action="clear">Clear selection</button>
                    <button type="button" class="delete" data-action="delete" disabled>Delete (0)</button>
                    <button type="button" data-action="stop" disabled>Stop</button>
                </div>
                <div class="status" data-part="status" role="status" aria-live="polite"></div>
                <button type="button" class="diagnostic" data-action="diagnostics">
                    Copy diagnostics
                </button>
            </section>`;
        shadow.querySelector('[data-action="select"]').addEventListener('click', selectLoaded);
        shadow.querySelector('[data-action="clear"]').addEventListener('click', clearSelected);
        shadow.querySelector('[data-action="delete"]').addEventListener('click', () => {
            // Keep the promise rejection observable without crashing the UI.
            deleteSelected().catch(error => setStatus(error.message, true));
        });
        shadow.querySelector('[data-action="stop"]').addEventListener('click', () => {
            stopRequested = true;
            setStatus('Stopping after the current request…');
        });
        shadow.querySelector('[data-action="dismiss"]').addEventListener('click', dismiss);
        shadow.querySelector('[data-action="diagnostics"]').addEventListener('click', () => {
            copyDiagnostics().catch(error => setStatus(error.message, true));
        });
        document.body.append(panel);
        refreshPanel();
    }

    /** ChatGPT is a SPA; monitor late-rendered sidebar entries. */
    function initialise() {
        mountPanel();
        scan();
        const observer = new MutationObserver(scheduleScan);
        observer.observe(document.body, {childList: true, subtree: true});
        setInterval(() => {
            if (!dismissed) {
                mountPanel();
                scan();
            }
        }, CONFIG.fallbackScanMs);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialise, {once: true});
    } else {
        initialise();
    }
})();