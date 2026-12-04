// Panel Tweaks v1.2.0 — Extensions panel readability for this fork.
// Presentation-only (no settings, no data touched):
//  1. Highlight: third-party (custom) extensions get the .pt_custom
//     class -> yellow wash + CUSTOM tag, in BOTH surfaces:
//       - the Manage Extensions popup (.extensions_info blocks), and
//       - the settings drawer (the two #extensions_settings columns),
//         where a block counts as custom when it is not one of the
//         built-in containers hardcoded in index.html.
//  2. Auto-sort: the popup lists and the drawer blocks are re-sorted
//     by display name whenever they render.
//  3. Balance: the drawer blocks that actually render content are
//     redistributed between the two columns, balanced by count AND
//     by measured height, alphabetical within each column.
//
// v1.2.0 root cause (diagnosed in the live rendered DOM, 2026-12-03;
// v1.1.0's 17/16 "verified" split was the hidden-drawer count split,
// which is not what the owner sees): upstream styles every built-in
// .extension_container with `display: contents`
// (public/css/extensions-panel.css), so those elements have no box
// and offsetHeight is always 0. v1.1.0 weighted by offsetHeight, so
// every built-in block weighed 1 while the plain-div third-party
// block (Consistent Story) weighed its real 34px; the greedy
// visible-drawer pass parked it in one column and dumped all 29
// remaining weight-1 blocks into the other — 4/29 by count, 2 vs 11
// visible rows. Fixes: weights come from balance-core's blockWeight
// (a boxless block weighs its rendered children's heights), only
// content-bearing blocks participate (selectLive; the ~22 empty
// built-in containers are invisible ghosts), distribute() caps each
// column at ceil(n/2) blocks, and the drawer observer watches
// subtree changes too, so a container populated in place (its own
// childList, not the column's) still triggers a re-balance.
// Moving DOM nodes preserves their event listeners, so toggles and
// drawer inputs keep working after a move.
import { eventSource, event_types } from '../../../../script.js';
import { distribute, blockWeight, selectLive } from './balance-core.js';

const LOG = '[PanelTweaks]';
const VERSION = '1.2.0';
// The built-in settings containers hardcoded in index.html (ST 1.19.1).
// Any other settings block in the drawer columns is third-party.
const BUILTIN_CONTAINERS = new Set([
    'assets_container', 'typing_indicator_container', 'expressions_container',
    'sd_container', 'tts_container', 'rvc_container', 'stt_container',
    'audio_container', 'silence_container', 'objective_container',
    'blip_container', 'live2d_container', 'vrm_container',
    'timelines_container', 'webllm_container', 'rss_container',
    'websearch_container', 'emulatorjs_container', 'qr_container',
    'translation_container', 'caption_container', 'idle_container',
    'summarize_container', 'hypebot_container', 'regex_container',
    'vectors_container', 'randomizer_container', 'chromadb_container',
    'message_limit_container', 'injects_container', 'accuweather_container',
    'dice_container',
]);

let panelBusy = false;
let balanceBusy = false;
let balanceQueued = false;
let balanceTimer = null;

function blockName(block) {
    return (block.querySelector('.extension_name')?.textContent || '').trim().toLowerCase();
}

function processPanel() {
    if (panelBusy) return;
    const panel = document.querySelector('.extensions_info');
    if (!panel) return;
    panelBusy = true;
    try {
        panel.querySelectorAll('.extension_block').forEach(block => {
            const toggle = block.querySelector('.extension_toggle input');
            if (toggle?.dataset?.name?.startsWith('third-party')) {
                block.classList.add('pt_custom');
            }
        });
        // Sort each section's blocks by display name. Sections are the
        // direct container divs of .extensions_info that hold blocks.
        panel.querySelectorAll('div').forEach(container => {
            const blocks = [...container.children].filter(el => el.classList?.contains('extension_block'));
            if (blocks.length < 2) return;
            const sorted = [...blocks].sort((a, b) => blockName(a).localeCompare(blockName(b)));
            if (sorted.some((el, i) => el !== blocks[i])) {
                sorted.forEach(el => container.appendChild(el));
            }
        });
    } finally {
        panelBusy = false;
    }
}

function containerName(container) {
    // Prefer the drawer's own title span (the SD header's <b> also
    // carries a "?" docs-link span — never let it into the sort key).
    const header = container.querySelector('h3, h4, .inline-drawer-header b > span:not(.note-link-span), .inline-drawer-header b, .inline-drawer-header span, .inline-drawer-header');
    const text = (header?.textContent || container.id || '').trim().toLowerCase();
    return text.replace(/\s+/g, ' ').replace(/\s*\?$/, '');
}

// A drawer settings block: a built-in .extension_container, or any
// direct child carrying an inline drawer (how third-party extensions
// render their settings when they do not use the container class).
function isSettingsBlock(el) {
    return el.classList?.contains('extension_container') || !!el.querySelector?.(':scope > .inline-drawer, :scope .inline-drawer');
}

function isCustomBlock(el) {
    return !(el.classList?.contains('extension_container') && BUILTIN_CONTAINERS.has(el.id));
}

// A block renders content when it carries any text (a settings
// header at minimum). Empty built-in containers have none.
function hasContent(el) {
    return (el.textContent || '').trim().length > 0;
}

// Real rendered height: a display:contents container has no box of
// its own (offsetHeight 0 forever), so weigh its children instead.
function measureHeight(el) {
    return blockWeight({
        offsetHeight: el.offsetHeight,
        childHeights: [...el.children].map(c => c.offsetHeight),
    });
}

function balanceColumns() {
    if (balanceBusy) { balanceQueued = true; return; }
    const colA = document.getElementById('extensions_settings');
    const colB = document.getElementById('extensions_settings2');
    if (!colA || !colB) return;
    const blocks = [...colA.children, ...colB.children].filter(isSettingsBlock);
    if (blocks.length < 2) return;
    // Never yank a block out from under the user mid-edit: if focus
    // is inside the drawer columns, retry shortly instead.
    const active = document.activeElement;
    if (active && (colA.contains(active) || colB.contains(active)) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
        setTimeout(balanceColumns, 1000);
        return;
    }
    balanceBusy = true;
    try {
        for (const el of blocks) {
            el.classList.toggle('pt_custom', isCustomBlock(el));
        }
        const live = selectLive(blocks.map(el => ({ el, hasContent: hasContent(el) }))).map(x => x.el);
        if (live.length < 2) return;
        const visible = (colA.offsetHeight > 0 || colB.offsetHeight > 0);
        const items = live.map(el => ({
            el,
            name: containerName(el),
            weight: visible ? measureHeight(el) : 1,
        }));
        const { a, b } = distribute(items);
        const currentA = [...colA.children].filter(el => live.includes(el));
        const wantedA = a.map(x => x.el);
        const changed = wantedA.length !== currentA.length || wantedA.some((el, i) => el !== currentA[i])
            || b.some(x => x.el.parentElement !== colB);
        if (changed) {
            a.forEach(x => colA.appendChild(x.el));
            b.forEach(x => colB.appendChild(x.el));
        }
    } finally {
        balanceBusy = false;
        if (balanceQueued) { balanceQueued = false; setTimeout(balanceColumns, 300); }
    }
}

export function init() {
    const panelObserver = new MutationObserver(() => {
        if (!panelBusy) processPanel();
    });
    panelObserver.observe(document.body, { childList: true, subtree: true });

    const scheduleBalance = () => {
        if (balanceTimer) return;
        balanceTimer = setTimeout(() => { balanceTimer = null; balanceColumns(); }, 250);
    };
    if (eventSource && event_types?.APP_READY) {
        eventSource.on(event_types.APP_READY, () => {
            scheduleBalance();
            setTimeout(balanceColumns, 1500);
            setTimeout(balanceColumns, 4000);
        });
    } else {
        scheduleBalance();
    }
    // Late-loading extensions land in the drawer after APP_READY.
    // Watch subtree as well as childList: built-in extensions
    // populate their (display:contents) container in place, which is
    // a subtree change inside the container, never a childList
    // change of the columns themselves — v1.1.0 missed those.
    const drawerObserver = new MutationObserver(() => {
        if (!balanceBusy) scheduleBalance();
    });
    const watchDrawer = () => {
        const colA = document.getElementById('extensions_settings');
        const colB = document.getElementById('extensions_settings2');
        if (colA && colB) {
            drawerObserver.observe(colA, { childList: true, subtree: true });
            drawerObserver.observe(colB, { childList: true, subtree: true });
            // The drawer starts hidden, where the split can only be
            // by count. As soon as it becomes visible, redo it with
            // real measured heights (this fired reliably in the live
            // diagnosis — the v1.1.0 failure was the weights, not
            // this trigger).
            if ('IntersectionObserver' in window) {
                const visObserver = new IntersectionObserver(entries => {
                    if (entries.some(e => e.isIntersecting)) scheduleBalance();
                });
                visObserver.observe(colA);
            }
            // Belt and braces: a click on the drawer toggle also
            // schedules a visible-height balance after the open
            // animation settles.
            const toggle = document.querySelector('#extensions-settings-button .drawer-toggle');
            toggle?.addEventListener('click', () => setTimeout(balanceColumns, 450));
        } else {
            setTimeout(watchDrawer, 1000);
        }
    };
    watchDrawer();

    window.PanelTweaks = { processPanel, balanceColumns, version: VERSION };
    console.log(LOG, `active v${VERSION}: custom highlight (popup + drawer) + sort + live-block count/height column balance`);
}
