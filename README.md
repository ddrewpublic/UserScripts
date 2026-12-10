## Userscripts for Tampermonkey

Small browser enhancements and quality-of-life improvements. Install [Tampermonkey](https://www.tampermonkey.net/) first.

| Script | Description | Install |
| --- | --- | --- |
| [ChatGPT Beacon Banner Auto-Dismiss](ChatGPT_Beacon_Banner_Auto-Dismiss-0.2.0.user.js) | Dismisses ChatGPT beacon banners. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Beacon_Banner_Auto-Dismiss-0.2.0.user.js) |
| [ChatGPT Bottom Area Resizer](ChatGPT_Bottom_Area_Resizer_v0.06.js) | Adds a draggable handle to resize the ChatGPT input area. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Bottom_Area_Resizer_v0.06.js) |
| [ChatGPT Chat Bulk Select & Delete](ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js) | Select and individually unselect sidebar/Project chats with visible highlights and a draggable review panel before confirmed deletion. | [Install after public release](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js) |
| [ChatGPT Library Bulk Select](ChatGPT_Library_Bulk_Select-0.1.0.user.js) | Select or clear items in ChatGPT's Library/Space All view, including loaded and scrolled items; never deletes anything. | [Install / update](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Library_Bulk_Select-0.1.0.user.js) |
| [ChatGPT Conversation Compact Export](ChatGPT_conversation_compact_export-0.0.1.user.js) | Export complete saved conversations as HTML, JSON, readable JSON/TXT, or deduplicated work archives. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_conversation_compact_export-0.0.1.user.js) |
| [ChatGPT Stream Capture](ChatGPT_Stream_Capture-1.1.user.js) | Captures visible ChatGPT text snapshots and exports JSON. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Stream_Capture-1.1.user.js) |
| [Hide LinkedIn Suggested Posts](Hide_LinkedIn_Suggested_Posts-1.0.user.js) | Hides LinkedIn posts labelled Suggested. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/Hide_LinkedIn_Suggested_Posts-1.0.user.js) |
| [Link Rewriter](Link_Rewriter_v0.02.js) | Applies configurable URL rewriting rules. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/Link_Rewriter_v0.02.js) |
| [Mistral AI Widescreen](Mistral_AI_Widescreen_(Compact_Toggle)-1.3.user.js) | Expands the Mistral chat interface with a toggle. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/Mistral_AI_Widescreen_(Compact_Toggle)-1.3.user.js) |
| [Redlib Ad Post Filter](Redlib_Ad_Post_Filter_v0.01.user.js) | Filters suspected advertising posts on Redlib. | [Install](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/Redlib_Ad_Post_Filter_v0.01.user.js) |

Install links use the public distribution repository, `ddrewpublic/UserScripts`.



## ChatGPT Chat Bulk Select & Delete

[Source](ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js) · [Public install/update URL (after release)](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Chat_Bulk_Select_Delete-0.1.0.user.js)

**Safety:** Deleting a chat cannot be undone. Test on one unimportant conversation before attempting a larger batch. The script uses ChatGPT's same-origin, undocumented conversation API and may need maintenance when ChatGPT changes it. It never auto-deletes chats.

### Usage

1. Install the userscript in Firefox/Tampermonkey. Open `https://chatgpt.com/` with the chat sidebar expanded, or open a Project overview at `/g/<project-id>/project` and select its **Chats** tab.
2. Tick specific conversation checkboxes, or use **Select loaded** to select only chats represented in the detected sidebar or Project chat list. **Selected rows are highlighted green**, and the expanded **Selected chats (N)** section in the floating panel lists every selected chat title. Collapse/expand the list as needed; it is scrollable for long selections. Untick any checkbox **or click Unselect beside its title in the review list** to remove that chat immediately from both the highlight and the review list. Scroll to load additional conversations if necessary. Previously selected conversation IDs remain selected while scrolling.
3. Review **all titles** in **Selected chats (N)** before deletion. Use **Clear selection** to reset all highlights and checkboxes, or **Delete (N)** to review the count and a sample of titles in the confirmation dialog. Type **DELETE** to confirm.
4. **Move the floating panel** by dragging its header, labelled **Chat bulk selection · drag to move**. Its position is saved in local browser storage and restored on reload; it is clamped inside the visible viewport. The header's **×** button still dismisses the panel until reload. During deletion, keep the tab open: **Stop** halts between individual requests.
5. Reload ChatGPT after completion to refresh the sidebar. If no chats are detected, click **Copy diagnostics** and share its counts; no console commands are required.

**v0.1.3 Project chat-list detection:** A Firefox DOM diagnostic from a Project overview confirmed 23 chat links in an ordered list, using `li.group/project-chat` rows inside a `[role="tabpanel"]` container. The script now detects those rows **only on Project overview routes** (`/g/<project-id>/project`). It retains known sidebar selectors elsewhere, but no longer guesses that every group of 3+ conversation links is a chat list. This prevents arbitrary conversation hyperlinks from appearing as deletion candidates. `Copy diagnostics` reports `pageType: "project"` and `projectChatLinks` when applicable. Test checkbox selection before any deletion. The filename stays at `0.1.0` for stable update URLs; check `@version` for the installed version.

**v0.1.4 selection visibility:** When a chat is selected its row receives a green background and left accent, with its original styles restored on deselection, deletion, or dismissal. The floating panel shows all selected titles in a scrollable, expandable list; the list is updated only when selection changes, preserving user scrolling between scans. `Copy diagnostics` additionally reports `highlightedSelectedRows` without including chat titles or IDs. The deletion API and its confirmation requirements are unchanged.

**v0.1.5 unselection and movable panel:** Every selected chat in the review list has its own **Unselect** button, so individual chats can be removed without finding their original row. This does not delete chats. Unselection synchronises row checkboxes, row highlights, the title list, and the selected count; controls are disabled during a running deletion batch. The panel can be repositioned using a mouse or touch drag from its header, without dragging the dismiss button; its last position (coordinates only, no chat data) is stored locally and clamped on window resize. These changes do not modify the deletion API or its confirmation safeguards. Test in Firefox/Tampermonkey before release.

The maximum is **100 selected chats per batch**, with a 900 ms delay between deletion requests. The script stops on API errors or rate limits, reports how many requests succeeded, and preserves unsuccessful/unprocessed selections. It retrieves the browser session token only after confirmation; the token stays in memory and is sent solely to ChatGPT.

**Release process:** The userscript `@updateURL` and `@downloadURL` refer to the public `ddrewpublic/UserScripts` repository. Merge and publish the script and README publicly before expecting automatic Tampermonkey installation or updates. The private PR is a development build, not a public release. Automated tests cover selector parsing, mock sidebar selection, deletion confirmation, API payloads and stop-on-failure behaviour; a live Firefox/Tampermonkey smoke test remains necessary.

## ChatGPT Library Bulk Select

[Source](ChatGPT_Library_Bulk_Select-0.1.0.user.js) · [Install or update from public distribution](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_Library_Bulk_Select-0.1.0.user.js)

The filename remains `ChatGPT_Library_Bulk_Select-0.1.0.user.js` for link compatibility. Check `@version` in the script metadata for the current release; the filename does **not** indicate its version.

### Use

1. Install Tampermonkey and use the **Install / update** link above in Firefox.
2. Open [ChatGPT's All artifacts view](https://chatgpt.com/space?artifact=all) or an individual folder at `/space/d/<folder-id>`, then switch to List view. Legacy `/library` pages are also matched.
3. Use **Select loaded**, **Clear loaded**, or **Scroll + select** to operate on the items currently exposed by ChatGPT's page.
4. Click the **×** button in the upper-right of the floating panel to dismiss it. The panel stays hidden on the current view until you reload ChatGPT or navigate away and return. Dismissing an active selection stops further selection clicks.
5. Review your selection, then use ChatGPT's own Delete control if desired. **This userscript never initiates deletion.**

The All view can include both files and folders, and scrolling may load additional rows. The script does not claim to select items that ChatGPT has not loaded. Folder-page selection still depends on ChatGPT exposing selectable rows with checkboxes; if the panel shows `0/0` on a folder page, its row markup needs to be inspected before changing selectors.

### Updates and troubleshooting

- Tampermonkey compares the published `@version` against the installed version; pushing a commit without incrementing `@version` is not enough.
- The userscript's `@updateURL` and `@downloadURL` point to the public `ddrewpublic/UserScripts` copy. Private-repository changes do not reach existing installations until published to the public repo.
- If Tampermonkey says **"No update found"** despite a higher published `@version`, use **Install / update** above to reinstall the published file. Check the installed script's update URL, update settings and identity (`@name` and `@namespace`) if Tampermonkey offers a duplicate instead.
- Updates can change the script while ChatGPT changes can alter its page selectors. If the toolbar reports `0/0` despite visible items, the selection controls may have changed and need inspection; do not assume files were selected.

**Release checklist:** Update the script's `@version`, test the supported Library/Space page, update this README for behavioural changes, and publish both the script and README to the public distribution repository.

## ChatGPT Conversation Compact Export

[Source](ChatGPT_conversation_compact_export-0.0.1.user.js) · [Public install link](https://raw.githubusercontent.com/ddrewpublic/UserScripts/main/ChatGPT_conversation_compact_export-0.0.1.user.js)

Exports the complete **active branch** of a saved ChatGPT conversation, including unloaded history pages. It validates history pagination and does not silently export partial history. Alternative conversation branches, temporary chats, shared chats and binary attachments are not exported.

### Output formats

| Format | Extension | Contents |
| --- | --- | --- |
| HTML | `.html` | Self-contained readable page, optionally with available reasoning/tool activity |
| JSON | `.json` | Original structured export, optionally with available reasoning/tool activity |
| Readable JSON | `.readable.json` | User/assistant messages only, with original message content and timestamps |
| Readable TXT | `.readable.txt` | Numbered plain-text user/assistant transcript |
| Compact work archive | `.work-archive.json` | Conversation plus distinct GitHub file versions, write operations/results, PR summaries and unique patches |

The **Include reasoning & tools** switch affects raw HTML/JSON. Readable exports always omit activity; work-archive mode collects available activity and compacts it regardless of that switch.

### Usage

1. Install the userscript in Tampermonkey and open a saved chat at `chatgpt.com`.
2. Click **Export** beside the conversation header and choose an output format.
3. For an audit trail, export raw JSON with **Include reasoning & tools** enabled and retain that file separately.

The compact work archive deduplicates repeated GitHub file reads across matching repository/path/content versions, retains distinct read and write bodies, summarizes supported GitHub write/branch/commit/PR events, and drops repeated previews, empty execution wrappers, large listings and reasoning records. Tool output formats can change, and unrecognized operations may not be retained.

**Lossy format:** A work archive cannot reconstruct every original API response or tool event. It is not a GitHub repository backup, complete audit trail or reversible export. The amount saved depends on conversation content. Attachment references may be present, but file/image/audio binaries are not embedded.

### Development and release

The updated userscript has version `0.0.2` inside the existing `ChatGPT_conversation_compact_export-0.0.1.user.js` filename to retain current links. Its existing `@updateURL` and `@downloadURL` point to the **public distribution repository**. Merge and publish to `ddrewpublic/UserScripts` before expecting those links to deliver the new version; a private-repository PR alone does not update public installations.

The compaction functions were regression-tested against a 3,232-record archive: all 154 conversation messages preserved, 244 distinct file versions captured and all generated file-write references resolved. A **Firefox/Tampermonkey smoke test is still required** before release.
