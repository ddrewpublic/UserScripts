// ==UserScript==
// @name         ChatGPT Chat Bulk Select & Delete (Safe)
// @namespace    https://github.com/ddrewprivate/UserScripts
// @version      0.1.7
// @updateURL    https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js
// @downloadURL  https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js
// @description  On-demand bulk chat selection on Project overview pages, with a draggable and resizable panel.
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
        launcherId: 'cgpt-chat-bulk-open-button',
        panelSizeKey: 'cgpt-chat-bulk-delete-size-v1',
        projectRoutePattern: /^\/g\/[^/]+\/project\/?$/i,
        panelPositionKey: 'cgpt-chat-bulk-delete-position-v1',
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
    let launcher = null; // Small on-demand opener, shown on Project overviews only.
    let activeProjectPath = null; // Change of Project clears selection safely.
    let resizeState = null; // Pointer state for the lower-right resize handle.
    let lastStatus = 'Select chats from the sidebar or Project list. Nothing is deleted automatically.';
    let visibleCount = 0;
    let selectionListSignature = null; // Avoid rebuilding the preview on scans.
    let dragState = null; // Current header pointer drag, when active.

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    /**
     * Identify a Project overview, excluding individual chat conversations.
     * Matching the full path avoids any controls on /g/<project>/c/<chat>.
     *
     * @returns {boolean} Whether the current route is a Project overview.
     */
    function isProjectOverview() {
        return CONFIG.projectRoutePattern.test(location.pathname);
    }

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
     * Only match Project chat lists on an actual Project overview page.
     * ChatGPT renders this as an OL of LI.group/project-chat rows within
     * a role=tabpanel element (confirmed from the supplied Firefox report).
     *
     * @param {Element} link - Candidate conversation anchor.
     * @returns {boolean} Whether the link represents a Project list item.
     */
    function isProjectChat(link) {
        // Do not confuse arbitrary /c/ hyperlinks with Project chat rows.
        if (!isProjectOverview()) return false;
        if (link.closest(
            '[data-message-author-role], [data-testid^="conversation-turn"], ' +
            '[role="dialog"], [role="menu"], [contenteditable="true"]'
        )) return false;

        const row = link.closest('li[class~="group/project-chat"]');
        if (!row || row.parentElement?.tagName !== 'OL') return false;
        if (!row.closest('[role="tabpanel"]')) return false;

        // Avoid accepting a nested link in a different/secondary control.
        return row.querySelector('a[href*="/c/"]') === link;
    }

    /**
     * Identify loaded chat links only from known navigational containers.
     * On Project overviews we deliberately operate on the Project list,
     * not any globally visible sidebar links. No screen-position guesses.
     *
     * @returns {HTMLAnchorElement[]} Links to selectable chat rows.
     */
    function loadedChatLinks() {
        const links = [...document.querySelectorAll('a[href*="/c/"]')]
            .filter(link => Boolean(chatIdFromHref(link.getAttribute('href'))));

        // Scope selection strictly to the currently opened Project list.
        // On chat conversations or any other page, return no candidates.
        return isProjectOverview() ? links.filter(isProjectChat) : [];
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
        const links = loadedChatLinks();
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
        refreshSelectionReview();
        // The selected-title viewport follows any resized popup height.
        syncSelectionListHeight();
        // Selection cannot change in the middle of a deletion batch.
        shadow.querySelectorAll('[data-action="unselect-one"]')
            .forEach(button => { button.disabled = running; });
        if (deleteButton) {
            deleteButton.textContent = `Delete (${count})`;
            deleteButton.disabled = running || count === 0;
        }
        if (stopButton) stopButton.disabled = !running;
        shadow.querySelectorAll('[data-action="select"], [data-action="clear"]')
            .forEach(button => { button.disabled = running; });
        // If the review list grows while floating near the bottom, keep the
        // dragged panel accessible instead of letting it leave the viewport.
        clampPanelPosition();
    }

    /**
     * Use the resized popup's spare height for its selected-chat list.
     *
     * Native <details> does not reliably size a scrollable child via flex
     * alone (including in Firefox), so compute the available height from
     * the actual details box. Keep the old 190px cap before first resize.
     * The list's own scrollbar remains independent of the popup.
     */
    function syncSelectionListHeight() {
        const body = panelBody();
        const details = shadow?.querySelector('[data-part="selection-details"]');
        const heading = shadow?.querySelector('[data-part="selection-heading"]');
        const items = shadow?.querySelector('[data-part="selection-list"]');
        if (!body || !details || !heading || !items) return;

        // Default sizing remains compact; closing or clearing the list must
        // not leave any stale explicit height behind.
        if (!body.style.height || !details.open || details.hidden) {
            items.style.removeProperty('height');
            items.style.removeProperty('max-height');
            return;
        }

        const detailStyle = getComputedStyle(details);
        const listStyle = getComputedStyle(items);
        const px = value => Number.parseFloat(value) || 0;
        const available = Math.max(0, Math.floor(
            details.clientHeight - heading.getBoundingClientRect().height
            - px(detailStyle.paddingTop) - px(detailStyle.paddingBottom)
            - px(listStyle.marginTop) - px(listStyle.marginBottom)
        ));

        // Only this inner list scrolls as the panel grows; buttons, status,
        // and the header retain their positions at the outer edges.
        items.style.maxHeight = 'none';
        items.style.height = String(available) + 'px';
    }

    /**
     * Show every selected chat title in an expandable, scrollable review list.
     * Titles are inserted with textContent, not interpreted as HTML. Retain
     * the list's scroll position and user's expanded/collapsed preference.
     */
    function refreshSelectionReview() {
        if (!shadow) return;
        const details = shadow.querySelector('[data-part="selection-details"]');
        const heading = shadow.querySelector('[data-part="selection-heading"]');
        const items = shadow.querySelector('[data-part="selection-list"]');
        if (!details || !heading || !items) return;

        details.hidden = selected.size === 0;
        heading.textContent = `Selected chats (${selected.size})`;
        const signature = JSON.stringify([...selected.entries()]);
        if (signature === selectionListSignature) return;
        selectionListSignature = signature;

        // Preserve the user's scroll position while updating the list.
        // Chat titles are always treated as text, never interpreted as HTML.
        const previousScroll = items.scrollTop;
        items.replaceChildren();
        for (const [id, title] of selected) {
            const item = document.createElement('li');
            const name = document.createElement('span');
            name.className = 'selected-chat-title';
            name.textContent = title;
            name.title = title;

            // Users can remove one selection here without scrolling back to
            // its checkbox. This changes selection only; it never deletes.
            const unselect = document.createElement('button');
            unselect.type = 'button';
            unselect.className = 'unselect-one';
            unselect.dataset.action = 'unselect-one';
            unselect.textContent = 'Unselect';
            unselect.setAttribute('aria-label', `Unselect chat: ${title}`);
            unselect.disabled = running;
            unselect.addEventListener('click', () => {
                if (running || !selected.delete(id)) return;
                refreshCheckboxes();
                setStatus('One chat unselected.');
            });

            item.append(name, unselect);
            items.append(item);
        }
        items.scrollTop = previousScroll;
    }

    /** Report progress and errors both visibly and in the browser console. */
    function setStatus(message, error = false) {
        lastStatus = message;
        if (error) console.error(logPrefix, message);
        else console.info(logPrefix, message);
        refreshPanel();
    }

    /**
     * Apply a clear visual cue to selected rows without permanently changing
     * ChatGPT's styling. Inline original colours/shadows are restored when
     * a chat is deselected, deleted or the panel is dismissed.
     *
     * @param {Element} row - The containing chat list item.
     * @param {boolean} isSelected - Current selection state.
     */
    function highlightRow(row, isSelected) {
        const original = originalStyles.get(row);
        if (!original) return;
        row.style.backgroundColor = isSelected
            ? 'rgba(16, 163, 127, 0.22)' : original.backgroundColor;
        row.style.boxShadow = isSelected
            ? 'inset 5px 0 0 #10a37f, inset 0 0 0 1px #10a37f'
            : original.boxShadow;
    }

    /** Restore all inline properties touched by the userscript. */
    function restoreRow(row) {
        const original = row && originalStyles.get(row);
        if (!original) return;
        row.style.position = original.position;
        row.style.paddingLeft = original.paddingLeft;
        row.style.backgroundColor = original.backgroundColor;
        row.style.boxShadow = original.boxShadow;
        originalStyles.delete(row);
    }

    /** Keep checkboxes and highlighting synced after React rerenders. */
    function refreshCheckboxes() {
        for (const checkbox of document.querySelectorAll(`.${CONFIG.checkboxClass}`)) {
            const id = checkbox.dataset.chatId;
            if (!id || deleted.has(id)) {
                const row = checkbox.parentElement;
                checkbox.remove();
                restoreRow(row);
                continue;
            }
            checkbox.checked = selected.has(id);
            highlightRow(checkbox.parentElement, checkbox.checked);
        }
    }

    /**
     * Insert one checkbox for a verified sidebar or Project chat. Preserve
     * and restore the inline styles changed to make space for the checkbox.
     */
    function addCheckbox(id, title, row) {
        const existing = row.querySelector(`.${CONFIG.checkboxClass}`);
        if (existing && existing.dataset.chatId !== id) {
            // Virtualised lists can reuse an LI for a different conversation.
            // Remove its old checkbox/handler rather than relabeling an event
            // listener that still closes over the previous chat ID.
            existing.remove();
            restoreRow(row);
        } else if (existing) {
            existing.checked = selected.has(id);
            highlightRow(row, existing.checked);
            return;
        }

        const link = [...row.querySelectorAll('a[href]')]
            .find(anchor => chatIdFromHref(anchor.getAttribute('href')) === id);
        if (!originalStyles.has(row)) {
            originalStyles.set(row, {
                position: row.style.position,
                paddingLeft: row.style.paddingLeft,
                backgroundColor: row.style.backgroundColor,
                boxShadow: row.style.boxShadow,
            });
        }

        // Relative positioning anchors the checkbox beside the row text.
        if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
        row.style.paddingLeft = '32px';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = CONFIG.checkboxClass;
        checkbox.dataset.chatId = id;
        checkbox.checked = selected.has(id);
        checkbox.setAttribute('aria-label', `Select chat: ${title}`);
        checkbox.title = `Select chat: ${title}`;
        checkbox.style.cssText = [
            'position:absolute', 'left:5px', 'top:50%', 'transform:translateY(-50%)',
            'width:19px', 'height:19px', 'margin:0', 'z-index:5', 'cursor:pointer',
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
            refreshCheckboxes();
            refreshPanel();
        });
        // A row is only used as a sibling container, not clicked by us.
        row.insertBefore(checkbox, row.firstChild);
        highlightRow(row, checkbox.checked);
    }

    /** Scan for newly loaded history rows without selecting them by default. */
    function scan() {
        // Never inject checkboxes while the panel is closed or off-project.
        if (!isProjectOverview() || !panel?.isConnected || !document.body) return;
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
        if (scanTimer !== null) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            // ChatGPT changes routes without full reloads. Observe navigation
            // even when the panel is closed, but only scan once explicitly open.
            syncRoute();
            scan();
        }, CONFIG.scanDelayMs);
    }

    /** Select only loaded rows, never undisplayed or archived conversations. */
    function selectLoaded() {
        if (running || !isProjectOverview() || !panel?.isConnected) return;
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
        if (running || selected.size === 0 || !isProjectOverview() ||
            !panel?.isConnected || activeProjectPath !== location.pathname) return;
        const startingProject = activeProjectPath;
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
        // The user might have navigated while the native prompt was open.
        if (!isProjectOverview() || location.pathname !== startingProject) {
            setStatus('Deletion cancelled because the Project page changed.', true);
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
                // Never start a new delete after navigating away or changing
                // Projects. An already-started request cannot be undone.
                if (stopRequested || !isProjectOverview() ||
                    location.pathname !== startingProject) break;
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

    /**
     * Hide the panel and clear its injected controls without deleting chats.
     * Existing selections remain available if reopened on the same Project.
     */
    function dismiss() {
        stopRequested = true;
        dragState = null;
        resizeState = null;
        if (scanTimer !== null) {
            clearTimeout(scanTimer);
            scanTimer = null;
        }
        for (const checkbox of document.querySelectorAll(`.${CONFIG.checkboxClass}`)) {
            const row = checkbox.parentElement;
            checkbox.remove();
            restoreRow(row);
        }
        panel?.remove();
        panel = null;
        shadow = null;
        selectionListSignature = null;
        // A compact opener remains available on the Project overview.
        mountLauncher();
    }

    /** Create a minimal on-demand launcher; never create the full panel here. */
    function mountLauncher() {
        if (!isProjectOverview() || !document.body || panel?.isConnected ||
            launcher?.isConnected) return;
        launcher = document.createElement('button');
        launcher.id = CONFIG.launcherId;
        launcher.type = 'button';
        launcher.textContent = selected.size
            ? `Bulk select chats (${selected.size})` : 'Bulk select chats';
        launcher.setAttribute('aria-label', 'Open Project chat bulk selection');
        launcher.title = 'Open Project chat bulk selection';
        launcher.style.cssText = [
            'position:fixed', 'bottom:16px', 'left:16px',
            'z-index:2147483647', 'padding:7px 11px', 'border-radius:9px',
            'border:1px solid #777', 'background:#252525', 'color:#fff',
            'font:12px system-ui,sans-serif', 'cursor:pointer',
            'box-shadow:0 2px 8px #0006',
        ].join(';');
        launcher.addEventListener('click', showPanel);
        document.body.append(launcher);
    }

    /** Open the full selection panel only after the launcher is clicked. */
    function showPanel() {
        if (!isProjectOverview() || !document.body || panel?.isConnected) return;
        launcher?.remove();
        launcher = null;
        mountPanel();
        scan();
    }

    /**
     * Reconcile SPA navigation with our project-only UI. Selections are
     * project-specific and must not leak into a different Project's list.
     */
    function syncRoute() {
        const projectPath = isProjectOverview() ? location.pathname : null;
        if (projectPath !== activeProjectPath) {
            // An in-flight request may complete, but no further deletes begin.
            stopRequested = true;
            if (panel?.isConnected) dismiss();
            launcher?.remove();
            launcher = null;
            selected.clear();
            deleted.clear();
            visibleCount = 0;
            activeProjectPath = projectPath;
        }
        if (projectPath && !panel?.isConnected) mountLauncher();
        if (!projectPath) {
            // Remove stale controls if React reuses previously rendered rows.
            for (const checkbox of document.querySelectorAll(`.${CONFIG.checkboxClass}`)) {
                const row = checkbox.parentElement;
                checkbox.remove();
                restoreRow(row);
            }
        }
    }

    /**
     * Collect a compact DOM diagnosis with counts only (no chat titles or
     * conversation IDs). This avoids asking users to run console commands.
     */
    function diagnosticReport() {
        const links = [...document.querySelectorAll('a[href*="/c/"]')];
        return {
            scriptVersion: '0.1.7',
            panelOpen: Boolean(panel?.isConnected),
            launcherVisible: Boolean(launcher?.isConnected),
            pageType: isProjectOverview()
                ? 'project' : (location.pathname.includes('/c/') ? 'conversation' : 'other'),
            conversationLinks: links.length,
            validConversationLinks: links.filter(link =>
                Boolean(chatIdFromHref(link.getAttribute('href')))
            ).length,
            landmarkConversationLinks: links.filter(isSidebarChat).length,
            sidebarConversationLinks: links.filter(isSidebarChat).length,
            projectChatLinks: links.filter(isProjectChat).length,
            loadedChatLinks: loadedChatLinks().length,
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
            highlightedSelectedRows: [...document.querySelectorAll(`.${CONFIG.checkboxClass}`)]
                .filter(checkbox => checkbox.checked && checkbox.parentElement &&
                    originalStyles.has(checkbox.parentElement)).length,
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

    /**
     * Clamp an explicit floating position to the current viewport.
     * An undragged panel remains bottom-left anchored by CSS.
     *
     * @param {number} left - Desired x-coordinate.
     * @param {number} top - Desired y-coordinate.
     */
    function positionPanel(left, top) {
        if (!panel?.isConnected || !Number.isFinite(left) || !Number.isFinite(top)) {
            return;
        }
        const rect = panel.getBoundingClientRect();
        const margin = 8;
        const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
        panel.style.left = `${Math.max(margin, Math.min(left, maxLeft))}px`;
        panel.style.top = `${Math.max(margin, Math.min(top, maxTop))}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
    }

    /** Keep an already moved panel visible as its height or viewport changes. */
    function clampPanelPosition() {
        if (panel?.isConnected && panel.style.top) {
            const rect = panel.getBoundingClientRect();
            positionPanel(rect.left, rect.top);
        }
    }

    /** Store coordinates only, never selection state, chat IDs, or titles. */
    function rememberPanelPosition() {
        if (!panel?.isConnected || !panel.style.top) return;
        try {
            window.localStorage.setItem(CONFIG.panelPositionKey, JSON.stringify({
                left: Number.parseFloat(panel.style.left),
                top: Number.parseFloat(panel.style.top),
            }));
        } catch (error) {
            console.debug(logPrefix, 'Could not save panel position:', error);
        }
    }

    /** Restore saved coordinates after the panel is attached and measured. */
    function restorePanelPosition() {
        try {
            const stored = JSON.parse(
                window.localStorage.getItem(CONFIG.panelPositionKey) || 'null'
            );
            if (stored && Number.isFinite(stored.left) && Number.isFinite(stored.top)) {
                positionPanel(stored.left, stored.top);
            }
        } catch (error) {
            console.debug(logPrefix, 'Could not restore panel position:', error);
        }
    }

    /** Begin dragging only with the main pointer on the panel header. */
    function startPanelDrag(event) {
        if (!panel?.isConnected || event.button !== 0 || event.isPrimary === false) {
            return;
        }
        // A click on the dismiss button must always dismiss, never drag.
        if (event.target.closest('button')) return;
        const rect = panel.getBoundingClientRect();
        dragState = {
            pointerId: event.pointerId,
            offsetX: event.clientX - rect.left,
            offsetY: event.clientY - rect.top,
        };
        positionPanel(rect.left, rect.top);
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault(); // Prevent text selection while dragging.
    }

    /** Move the panel, preserving the original point underneath the pointer. */
    function movePanelDrag(event) {
        if (!dragState || dragState.pointerId !== event.pointerId) return;
        positionPanel(
            event.clientX - dragState.offsetX,
            event.clientY - dragState.offsetY
        );
    }

    /** Release capture and remember the final location after a drag. */
    function finishPanelDrag(event) {
        if (!dragState || dragState.pointerId !== event.pointerId) return;
        dragState = null;
        const handle = event.currentTarget;
        if (handle.hasPointerCapture(event.pointerId)) {
            handle.releasePointerCapture(event.pointerId);
        }
        rememberPanelPosition();
    }

    /** Return the popup's resizable section inside its shadow root. */
    function panelBody() {
        return shadow?.querySelector('[data-part="panel-body"]') || null;
    }

    /** Save only numeric popup dimensions, never chat metadata or selection. */
    function rememberPanelSize() {
        const body = panelBody();
        if (!body?.style.width || !body.style.height) return;
        try {
            window.localStorage.setItem(CONFIG.panelSizeKey, JSON.stringify({
                width: Number.parseFloat(body.style.width),
                height: Number.parseFloat(body.style.height),
            }));
        } catch (error) {
            console.debug(logPrefix, 'Could not save panel size:', error);
        }
    }

    /** Apply a saved size, constrained to the available viewport. */
    function applyPanelSize(width, height) {
        const body = panelBody();
        if (!body || !Number.isFinite(width) || !Number.isFinite(height)) return;
        const margin = 8;
        const maxWidth = Math.max(1, window.innerWidth - margin * 2);
        const maxHeight = Math.max(1, window.innerHeight - margin * 2);
        const minWidth = Math.min(260, maxWidth);
        const minHeight = Math.min(190, maxHeight);
        body.style.width = `${Math.max(minWidth, Math.min(width, maxWidth))}px`;
        body.style.height = `${Math.max(minHeight, Math.min(height, maxHeight))}px`;
        // Apply height to the review list as well as the outer panel.
        syncSelectionListHeight();
        clampPanelPosition();
    }

    /** Restore dimensions after mounting, before restoring panel coordinates. */
    function restorePanelSize() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(CONFIG.panelSizeKey) || 'null');
            if (saved) applyPanelSize(saved.width, saved.height);
        } catch (error) {
            console.debug(logPrefix, 'Could not restore panel size:', error);
        }
    }

    /** Begin resizing from the lower-right handle, not from the chat list. */
    function startPanelResize(event) {
        if (!panel?.isConnected || event.button !== 0 || event.isPrimary === false) return;
        const rect = panel.getBoundingClientRect();
        // Freeze the top-left corner before changing dimensions, so a panel
        // anchored to the bottom doesn't jump upward during resizing.
        positionPanel(rect.left, rect.top);
        resizeState = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            width: rect.width,
            height: rect.height,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.stopPropagation();
        event.preventDefault();
    }

    /** Resize in both axes while keeping the handle inside the viewport. */
    function movePanelResize(event) {
        if (!resizeState || resizeState.pointerId !== event.pointerId) return;
        // The panel initially sits near the bottom-left. If we limited size
        // by its current top edge, the user could never make it taller. Let
        // applyPanelSize move the panel up/left as needed to keep it in view.
        const maxWidth = Math.max(1, window.innerWidth - 16);
        const maxHeight = Math.max(1, window.innerHeight - 16);
        const width = Math.max(Math.min(260, maxWidth),
            Math.min(resizeState.width + event.clientX - resizeState.startX, maxWidth));
        const height = Math.max(Math.min(190, maxHeight),
            Math.min(resizeState.height + event.clientY - resizeState.startY, maxHeight));
        applyPanelSize(width, height);
    }

    /** Release pointer capture and persist the final size. */
    function finishPanelResize(event) {
        if (!resizeState || resizeState.pointerId !== event.pointerId) return;
        resizeState = null;
        const handle = event.currentTarget;
        if (handle.hasPointerCapture(event.pointerId)) {
            handle.releasePointerCapture(event.pointerId);
        }
        rememberPanelSize();
        rememberPanelPosition();
    }

    /** Create a dismissible UI distinct from the Library userscript. */
    function mountPanel() {
        // The only caller is showPanel, after a user click.
        if (!isProjectOverview() || !document.body || panel?.isConnected) return;
        panel = document.createElement('div');
        panel.id = CONFIG.panelId;
        panel.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:2147483647';
        shadow = panel.attachShadow({mode: 'open'});
        selectionListSignature = null; // A new panel needs its own title list.
        shadow.innerHTML = `
            <style>
                .panel { width:min(340px, calc(100vw - 16px));
                    max-width:calc(100vw - 16px); max-height:calc(100vh - 16px);
                    min-width:min(260px, calc(100vw - 16px));
                    min-height:min(190px, calc(100vh - 16px));
                    position:relative; display:flex; flex-direction:column;
                    overflow:auto; box-sizing:border-box;
                    padding:12px 16px 20px 12px; border:1px solid #777;
                    border-radius:12px; background:#252525; color:#f2f2f2;
                    box-shadow:0 6px 24px #0008; font:13px/1.45 system-ui,sans-serif; }
                .header { display:flex; justify-content:space-between; align-items:center;
                    gap:8px; cursor:move; touch-action:none; user-select:none; }
                .header button { touch-action:auto; cursor:pointer; }
                .title { font-weight:700; font-size:14px; }
                .count { margin:7px 0; color:#dedede; }
                .selection-review { margin:8px 0; border:1px solid #656565;
                    border-radius:7px; padding:5px 8px;
                    flex:1 1 auto; min-height:0; overflow:hidden; }
                .selection-review:not([open]) { flex:0 0 auto; }
                .selection-review[hidden] { display:none; }
                .selection-review summary { cursor:pointer; font-weight:600;
                    padding:3px 0; }
                .selection-review summary:focus-visible { outline:2px solid #9cf; }
                .selection-list { margin:6px 0 3px 0; padding:0;
                    list-style:none; max-height:190px; overflow-y:auto; overflow-x:hidden; }
                .selection-list li { display:flex; align-items:center; gap:7px;
                    padding:4px 2px; border-bottom:1px solid #424242; }
                .selection-list li:last-child { border-bottom:0; }
                .selected-chat-title { flex:1; min-width:0; overflow-wrap:anywhere; }
                .unselect-one { flex-shrink:0; padding:3px 6px;
                    font-size:11px; background:#484848; }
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
                .resize-handle { position:absolute; right:3px; bottom:3px;
                    width:19px; height:19px; padding:0; border:0;
                    background:transparent; cursor:nwse-resize;
                    touch-action:none; z-index:2; }
                .resize-handle::after { content:''; position:absolute;
                    right:2px; bottom:2px; width:12px; height:12px;
                    border-right:2px solid #bcbcbc;
                    border-bottom:2px solid #bcbcbc; }
            </style>
            <section class="panel" data-part="panel-body"
                aria-label="Chat bulk selection and deletion">
                <div class="header" data-part="drag-handle"
                    title="Drag to move this panel">
                    <div class="title">Chat bulk selection · drag to move</div>
                    <button type="button" class="dismiss" data-action="dismiss"
                        aria-label="Hide chat bulk selection panel" title="Close panel">×</button>
                </div>
                <div class="count" data-part="count">0 selected · 0 loaded</div>
                <details class="selection-review" data-part="selection-details" open hidden>
                    <summary data-part="selection-heading">Selected chats (0)</summary>
                    <ol class="selection-list" data-part="selection-list"
                        aria-label="Selected chat titles"></ol>
                </details>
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
                <button type="button" class="resize-handle" data-part="resize-handle"
                    aria-label="Resize chat selection panel" title="Drag to resize"></button>
            </section>`;
        // Native details has an internal content box, so remeasure after
        // the browser applies a collapsed/expanded state change.
        shadow.querySelector('[data-part="selection-details"]').addEventListener(
            'toggle', () => requestAnimationFrame(syncSelectionListHeight)
        );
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
        // Only the header initiates movement; all other controls keep
        // their normal click, keyboard, and scrolling behaviour.
        const handle = shadow.querySelector('[data-part="drag-handle"]');
        handle.addEventListener('pointerdown', startPanelDrag);
        handle.addEventListener('pointermove', movePanelDrag);
        handle.addEventListener('pointerup', finishPanelDrag);
        handle.addEventListener('pointercancel', finishPanelDrag);
        handle.addEventListener('lostpointercapture', finishPanelDrag);
        const resizeHandle = shadow.querySelector('[data-part="resize-handle"]');
        resizeHandle.addEventListener('pointerdown', startPanelResize);
        resizeHandle.addEventListener('pointermove', movePanelResize);
        resizeHandle.addEventListener('pointerup', finishPanelResize);
        resizeHandle.addEventListener('pointercancel', finishPanelResize);
        resizeHandle.addEventListener('lostpointercapture', finishPanelResize);
        document.body.append(panel);
        restorePanelSize();
        restorePanelPosition();
        refreshPanel();
    }

    /** Initialise only the compact launcher on Project overviews. */
    function initialise() {
        // Do not create the popup or checkboxes until showPanel is clicked.
        syncRoute();
        const observer = new MutationObserver(scheduleScan);
        observer.observe(document.body, {childList: true, subtree: true});
        window.addEventListener('popstate', syncRoute);
        window.addEventListener('resize', () => {
            // Keep saved dimensions and positions usable after resizing Firefox.
            const body = panelBody();
            if (body?.style.width && body?.style.height) {
                applyPanelSize(
                    Number.parseFloat(body.style.width),
                    Number.parseFloat(body.style.height)
                );
                rememberPanelSize();
            }
            clampPanelPosition();
            rememberPanelPosition();
        });
        setInterval(() => {
            syncRoute();
            scan();
        }, CONFIG.fallbackScanMs);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialise, {once: true});
    } else {
        initialise();
    }
})();
