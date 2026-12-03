// Panel Tweaks v1.0.0 — Extensions panel readability for this fork.
// Three jobs, all presentation-only (no settings, no data touched):
//  1. Highlight: in the Manage Extensions popup, every third-party
//     (custom) extension block gets the .pt_custom class -> yellow
//     wash + CUSTOM tag (see style.css). A block is third-party when
//     its toggle input's data-name starts with "third-party".
//  2. Auto-sort: both lists in that popup (Built-in / Installed) are
//     re-sorted by display name whenever the popup renders.
//  3. Balance: the settings drawer's two columns (#extensions_settings
//     and #extensions_settings2) collect extension settings in load
//     order, which leaves them uneven and unsorted. After extensions
//     load, all .extension_container blocks are sorted by name and
//     redistributed greedily to whichever column is currently shorter.
// The popup is rebuilt on every open, so a MutationObserver re-applies
// jobs 1-2 whenever it appears. Moving DOM nodes preserves their event
// listeners, so toggles and drawer inputs keep working after a re-sort.
import { eventSource, event_types } from '../../../../script.js';

const LOG = '[PanelTweaks]';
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

function balanceColumns() {
    if (balanceBusy) { balanceQueued = true; return; }
    const colA = document.getElementById('extensions_settings');
    const colB = document.getElementById('extensions_settings2');
    if (!colA || !colB) return;
    const containers = [...colA.querySelectorAll(':scope > .extension_container'),
        ...colB.querySelectorAll(':scope > .extension_container')];
    if (containers.length < 2) return;
    balanceBusy = true;
    try {
        const sorted = containers.sort((a, b) => containerName(a).localeCompare(containerName(b)));
        // Detach all, then greedily append each to the shorter column.
        sorted.forEach(el => el.remove());
        for (const el of sorted) {
            const target = colA.scrollHeight <= colB.scrollHeight ? colA : colB;
            target.appendChild(el);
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
    // rebalance (debounced) when the columns gain new containers.
    const drawerObserver = new MutationObserver(() => {
        if (!balanceBusy) scheduleBalance();
    });
    const watchDrawer = () => {
        const colA = document.getElementById('extensions_settings');
        const colB = document.getElementById('extensions_settings2');
        if (colA && colB) {
            drawerObserver.observe(colA, { childList: true });
            drawerObserver.observe(colB, { childList: true });
        } else {
            setTimeout(watchDrawer, 1000);
        }
    };
    watchDrawer();

    window.PanelTweaks = { processPanel, balanceColumns };
    console.log(LOG, 'active: custom highlight + panel sort + drawer balance');
}
