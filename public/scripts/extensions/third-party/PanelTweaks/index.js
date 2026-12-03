// Panel Tweaks v1.1.0 — Extensions panel readability for this fork.
// Presentation-only (no settings, no data touched):
//  1. Highlight: third-party (custom) extensions get the .pt_custom
//     class -> yellow wash + CUSTOM tag, in BOTH surfaces:
//       - the Manage Extensions popup (.extensions_info blocks), and
//       - the settings drawer (the two #extensions_settings columns),
//         where a block counts as custom when it is not one of the
//         built-in containers hardcoded in index.html.
//  2. Auto-sort: the popup lists and the drawer blocks are re-sorted
//     by display name whenever they render.
//  3. Balance: ALL drawer settings blocks are redistributed between
//     the two columns — .extension_container blocks AND plain blocks
//     that carry an inline drawer (third-party extensions such as
//     Consistent Story append those, and v1.0 never moved them, which
//     left one sitting alone in column 2). Weights are real heights
//     when the drawer is visible; when it is hidden every block weighs
//     1, so the split alternates instead of piling into column 1 the
//     way v1.0 did (a hidden column's scrollHeight is 0, so the old
//     greedy choice picked column 1 every time). An
//     IntersectionObserver re-runs the balance with real heights the
//     moment the drawer becomes visible.
// The popup is rebuilt on every open, so a MutationObserver re-applies
// job 1-2 whenever it appears. Moving DOM nodes preserves their event
// listeners, so toggles and drawer inputs keep working after a move.
import { eventSource, event_types } from '../../../../script.js';
import { distribute } from './balance-core.js';

const LOG = '[PanelTweaks]';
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
    const header = container.querySelector('h3, h4, .inline-drawer-header b, .inline-drawer-header span');
    const text = (header?.textContent || container.id || '').trim().toLowerCase();
    return text.replace(/\s+/g, ' ');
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

function balanceColumns() {
    if (balanceBusy) { balanceQueued = true; return; }
    const colA = document.getElementById('extensions_settings');
    const colB = document.getElementById('extensions_settings2');
    if (!colA || !colB) return;
    const blocks = [...colA.children, ...colB.children].filter(isSettingsBlock);
    if (blocks.length < 2) return;
    balanceBusy = true;
    try {
        for (const el of blocks) {
            el.classList.toggle('pt_custom', isCustomBlock(el));
        }
        const visible = (colA.offsetHeight > 0 || colB.offsetHeight > 0);
        const items = blocks.map(el => ({
            el,
            name: containerName(el),
            weight: visible ? Math.max(1, el.offsetHeight) : 1,
        }));
        const { a, b } = distribute(items);
        const current = [...colA.children].filter(isSettingsBlock);
        const wanted = a.map(x => x.el);
        const changed = wanted.length !== current.length || wanted.some((el, i) => el !== current[i]);
        if (changed || b.some(x => x.el.parentElement !== colB)) {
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

    const scheduleBalance = () => setTimeout(balanceColumns, 250);
    if (eventSource && event_types?.APP_READY) {
        eventSource.on(event_types.APP_READY, () => {
            scheduleBalance();
            setTimeout(balanceColumns, 1500);
            setTimeout(balanceColumns, 4000);
        });
    } else {
        scheduleBalance();
    }
    // Late-loading extensions land in the drawer after APP_READY;
    // rebalance (debounced) when either column gains or loses blocks.
    const drawerObserver = new MutationObserver(() => {
        if (!balanceBusy) scheduleBalance();
    });
    const watchDrawer = () => {
        const colA = document.getElementById('extensions_settings');
        const colB = document.getElementById('extensions_settings2');
        if (colA && colB) {
            drawerObserver.observe(colA, { childList: true });
            drawerObserver.observe(colB, { childList: true });
            // The drawer starts hidden, where heights are all 0 and the
            // split can only alternate by count. As soon as it becomes
            // visible, redo the split with real measured heights.
            if ('IntersectionObserver' in window) {
                const visObserver = new IntersectionObserver(entries => {
                    if (entries.some(e => e.isIntersecting)) scheduleBalance();
                });
                visObserver.observe(colA);
            }
        } else {
            setTimeout(watchDrawer, 1000);
        }
    };
    watchDrawer();

    window.PanelTweaks = { processPanel, balanceColumns };
    console.log(LOG, 'active: custom highlight (popup + drawer) + sort + height/count column balance');
}
