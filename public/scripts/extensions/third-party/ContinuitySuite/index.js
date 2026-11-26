// Continuity Suite v1.0.11 — one extension, five stability tools that keep
// a roleplay consistent. The tools used to be four separate extensions;
// they are now modules inside this one folder, each in its own files,
// each loaded separately so one failing module cannot take the others
// down with it.
// 1.0.11 (2026-11-26, Track C): Invention Detector detail button —
// the "Check the latest reply now" button rendered as a 54px min-content
// column (core .menu_button width) in the drawer at 1280px and 360px;
// the 1.0.6 stacked one-line recipe now covers #cs_detail_invention.
// See DESIGN.md "Fix 1.0.11" for the full list and the evidence.
// 1.0.10 (2026-11-26, Track D): Scene Anchor guard — 'quiet' and
// 'impersonate' generations no longer clobber the pre-reply anchor
// (a quiet generation between a reply and a swipe used to overwrite it
// with the post-reply window key). Stale "?v=1.0.7" comments fixed.
// See DESIGN.md "Fix 1.0.10" for the full list and the evidence.
// 1.0.9 (2026-11-26, Invention Detector): new module — deterministic
// check for invented objects, people, deadlines and locations in each
// reply (the ghost-towel class), plus blocking of invented items from
// the Scene Anchor (the scene module sanitises every derived scene
// through the detector's core before saving it). No extra model calls.
// See DESIGN.md "Fix 1.0.9" for the full list and the evidence.
// 1.0.8 (2026-11-26, swipe isolation + Scene Anchor two-version anchor):
// Scene Anchor v2.8 — anchors ONLY the pre-reply scene, stores it
// explicitly, and runs a full anchor pass only on a genuinely new turn;
// swipes reuse the older anchor with no model call. Grounding Checker
// v1.1.1 — correction note and poisoned-source mark are per-swipe now,
// and the auto-regen timer re-checks the flagged swipe is still active.
// Harsh Critic v1.5.3 — a swipe to an unreviewed combination clears the
// panel instead of leaving the previous swipe's critique up. See
// DESIGN.md "Fix 1.0.8" for the full list and the evidence.
// 1.0.7: the "?" help button is now a standard info icon — a lowercase
// "i" in a circle (CSS circle, deterministic rendering, no font
// dependency). Same button, same title, same pop-up; only the glyph
// changed. Applied to all three custom extensions for consistency
// (AI Chat Helper 2.0.1, Auto Formatter 1.7.3 use the same icon).
// 1.0.6: layout fixes for the live 1.0.5 drawer check (Nov 25, 9:36 PM).
// Rows wrapped to 3-4 lines and detail buttons wrapped/cut off, because
// the row's minimum width exceeded the narrow drawer column and the
// name refused to shrink (min-width:auto), and detail buttons sat
// side-by-side at ~130px. Rows are now explicit nowrap with min-width:0
// on the name (ellipsizes) and fixed-size controls; detail buttons stack
// one per line, nowrap, full width. Also fixed: Harsh Critic "Show /
// hide panel" called setEnabled(), so it flipped the module Off — it now
// only flips a session-only panelHidden flag, never the enabled flag or
// the suite row toggle.
// 1.0.5: the drawer shows ONE Continuity Suite bar, not five. In 1.0.4
// each module appended its own settings block (with its own yellow
// header and paragraphs) to #extensions_settings, so the drawer showed
// Grounding Checker, Scene Anchor, Harsh Critic and Story Chat as
// separate bars — which made the Suite look pointless. Now the suite
// renders one compact panel: one line per module (toggle + status),
// Details expands that module's controls inline, and the info button
// (circled "i") opens a
// standard SillyTavern pop-up (callGenericPopup, POPUP_TYPE.TEXT —
// the same pattern official extensions like Regex use) with the short
// explanation. No paragraphs in the main view. The modules' own
// floating panels (Scene Anchor panel, Harsh Critic left panel,
// Story Chat overlay) are untouched — they are not drawer bars.
// AI Chat Helper stays a separate extension on purpose — it is a
// copy-paste helper for another AI chat, not a stability tool.
//
// What each tool does (one line each; full text lives in HELP below):
//   Grounding Checker — after each reply, checks it against the card
//     and the chat for invented details; regenerates once with a
//     correction note. No model call (deterministic).
//   Scene Anchor — after each reply, one quiet pass notes where the
//     scene is, who is present, what everyone is wearing/holding, and
//     the key objects, and reminds the model of it before the next
//     reply. One short model call per new reply / view.
//   Harsh Critic — after each reply, reviews the last two replies for
//     plot holes, movement/blocking breaks, and object continuity,
//     and shows the critique in a left panel. Display only. One quiet
//     model call per new swipe combination.
//   Story Chat — /chat asks the story's own model a question about the
//     story so far (out of character). One model call per question.
//   Invention Detector — after each reply, checks it against the card
//     and the chat for invented objects, people, deadlines and
//     locations; flags only, never regenerates. Also sanitises every
//     derived scene against the transcript before Scene Anchor saves
//     it. No model call (deterministic).
//
// Failure isolation: each module is loaded with a dynamic import inside
// its own try/catch. If one module fails to load or throws during init,
// the other four still load, and the suite row shows which one failed
// (full error in the browser console).
// Settings are kept under each module's original key (groundingChecker,
// sceneAnchor, harshCritic, storyChat, inventionDetector), so saved settings survive the
// merge. No settings were renamed, no prompts changed, no event wiring
// changed, no extra model calls were added.

import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';

const VERSION = '1.0.11';
const MODULES = [
    { key: 'grounding', name: 'Grounding Checker', file: './modules/grounding/index.js',
      help: '<b>Grounding Checker</b><br><br>Checks each character reply against the character card and the chat history for invented details: changed clothes, invented objects, thanks for things only offered, new relationships, body descriptions that clash with the card. When a reply is flagged it regenerates once with a correction note (or flags only, if you pick that). Runs locally — no extra model calls. It does not detect user-narration.' },
    { key: 'invention', name: 'Invention Detector', file: './modules/invention/index.js',
      help: '<b>Invention Detector</b><br><br>Checks each character reply against the character card and the chat for invented objects, people, deadlines and locations — the phantom-object class (a scene note inventing a dropped towel that never appears in any message, a reply inventing a “back by noon” deadline). Flags only: it shows a toast and a note on the reply, and never regenerates (Grounding Checker already owns the one-regen path). It also blocks invented items from entering the Scene Anchor: every derived scene is sanitised against the chat transcript before it is saved. Runs locally — no extra model calls. It does not detect user-narration.' },
    { key: 'scene', name: 'Scene Anchor', file: './modules/scene/index.js',
      help: '<b>Scene Anchor</b><br><br>After each reply, one quiet pass extracts the current location, who is present, what everyone is wearing and holding, and the key objects, and reminds the model of it before the next reply. Scenes are saved per swipe view, so flipping back restores that view instantly with no model call. The anchor is always the scene from BEFORE the latest reply — a swipe reuses that older anchor with no model call. Costs one short extra model call per new turn.' },
    { key: 'critic', name: 'Harsh Critic', file: './modules/critic/index.js',
      help: '<b>Harsh Critic</b><br><br>After each reply, one quiet pass reviews the latest two replies for plot holes, movement breaks and object breaks, and shows the critique in a panel on the left. Display only — it never changes a reply. Reviews are saved per swipe combination, so a call only runs for a combination never reviewed before.' },
    { key: 'story', name: 'Story Chat', file: './modules/story/index.js',
      help: '<b>Story Chat</b><br><br>Type <b>/chat &lt;question&gt;</b> to ask the story\u2019s own model about the story so far, out of character. <b>/chat</b> alone opens the panel; <b>/chat next</b>, <b>/chat summary</b> and <b>/chat why</b> are presets; <b>/chat clear</b> wipes the saved Q&amp;A. Answers are never added to the story. One model call per question.' },
];

const status = {}; // key -> 'loaded' | 'failed'
const mods = {}; // key -> loaded module (or undefined)

function buildSuiteSettingsUi() {
    const rows = MODULES.map(m => `
        <div class="cs_row">
            <input type="checkbox" class="cs_toggle" id="cs_toggle_${m.key}" title="On/off: ${m.name}">
            <span class="cs_name">${m.name}</span>
            <span class="cs_status" id="cs_status_${m.key}">Loading\u2026</span>
            <button class="menu_button cs_btn" id="cs_details_${m.key}" type="button">Details</button>
            <button class="menu_button cs_btn cs_help" id="cs_help_${m.key}" type="button" title="About ${m.name}" aria-label="About ${m.name}"><span class="st_info_icon" aria-hidden="true">i</span></button>
        </div>
        <div class="cs_detail" id="cs_detail_${m.key}" hidden></div>`).join('');
    const html = `
    <div id="continuity_suite_settings" class="extension_settings_block">
        <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Continuity Suite</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
        ${rows}
        <small class="cs_ver">v${VERSION} — Details holds each tool\u2019s controls.</small>
        </div>
        </div>
    </div>`;
    $('#extensions_settings').append(html);
}

function updateStatus(key) {
    const el = document.querySelector(`#cs_status_${key}`);
    if (!el) return;
    if (status[key] === 'failed') {
        el.textContent = 'Failed';
        el.className = 'cs_status cs_bad';
        return;
    }
    const on = mods[key] && typeof mods[key].isEnabled === 'function' ? mods[key].isEnabled() : true;
    el.textContent = on ? 'Loaded' : 'Off';
    el.className = 'cs_status' + (on ? ' cs_ok' : ' cs_off');
}

function wireRow(m) {
    const toggle = document.querySelector(`#cs_toggle_${m.key}`);
    const detailsBtn = document.querySelector(`#cs_details_${m.key}`);
    const helpBtn = document.querySelector(`#cs_help_${m.key}`);
    const detail = document.querySelector(`#cs_detail_${m.key}`);
    if (toggle) {
        toggle.checked = !!(mods[m.key] && typeof mods[m.key].isEnabled === 'function' ? mods[m.key].isEnabled() : true);
        toggle.addEventListener('change', () => {
            if (mods[m.key] && typeof mods[m.key].setEnabled === 'function') {
                mods[m.key].setEnabled(toggle.checked);
            }
            updateStatus(m.key);
        });
    }
    if (detailsBtn && detail) {
        detailsBtn.addEventListener('click', () => {
            detail.hidden = !detail.hidden;
            detailsBtn.textContent = detail.hidden ? 'Details' : 'Hide';
        });
    }
    if (helpBtn) {
        helpBtn.addEventListener('click', () => {
            callGenericPopup(m.help, POPUP_TYPE.TEXT, '', { okButton: 'Close' });
        });
    }
}

export async function init() {
    buildSuiteSettingsUi();
    for (const m of MODULES) {
        try {
            // ?v= busts browser/edge cache for the module file: ST loads
            // extension JS with no cache-buster of its own, so without
            // this a deploy can leave an old broken module in place.
            const mod = await import(`${m.file}?v=${VERSION}`);
            mods[m.key] = mod;
            const detail = document.querySelector(`#cs_detail_${m.key}`);
            await mod.init(detail || undefined);
            status[m.key] = 'loaded';
        } catch (e) {
            status[m.key] = 'failed';
            console.error(`[ContinuitySuite] ${m.name} failed to load:`, e);
        }
        wireRow(m);
        updateStatus(m.key);
    }
    console.log('[ContinuitySuite] initialized (v1.0.11):', status);
}
