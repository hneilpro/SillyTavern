// Ollama Sampler Compat v1.0.0 — removes the preset's typical_p /
// typical sampler keys from outgoing Ollama text-completion requests.
//
// The bug (proven live, 2026-12-03): on the owner's Ollama
// text-completion setup, EVERY generation that reaches Ollama with
// typical_p in its options fails with
//   Error: {"error":"typical_p is no longer supported"}
// because createTextGenGenerationData emits the key unconditionally
// and the server forwards it (upstream 1.19.1 OLLAMA_KEYS). Main
// replies, quiet prompts (Summarize), and raw calls (Consistent Story
// extraction) all funnel through getTextGenGenerationData, which
// fires TEXT_COMPLETION_SETTINGS_READY with the mutable params —
// params.api_type says where the request is going. Consistent Story
// survived only by stripping the keys from its own calls behind an
// in-flight flag; this extension is the general fix: same hook, gated
// on api_type === 'ollama' instead of on one extension's call, so
// every generation path is covered. The two strips compose safely
// (idempotent — see compat-core.js and the tests).
//
// Why stripping cannot change generation behaviour on Ollama:
// Ollama (verified 0.34.1) does not implement typical sampling — the
// key is a hard error, not an input — and the preset value is 1,
// which is a no-op for typical sampling on any backend. Full
// research notes in DESIGN.md.
import { getContext } from '../../../extensions.js';
import { eventSource, event_types } from '../../../../script.js';
import { applyCompat } from './compat-core.js';

const MODULE = 'ollama_sampler_compat';
const LOG = '[OllamaSamplerCompat]';

const defaultSettings = {
    enabled: true,
};

function settings() {
    const ctx = getContext();
    const stored = ctx.extensionSettings[MODULE];
    if (!stored) {
        ctx.extensionSettings[MODULE] = { ...defaultSettings };
        return ctx.extensionSettings[MODULE];
    }
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (stored[key] === undefined) stored[key] = value;
    }
    return stored;
}

function onSettingsReady(params) {
    const removed = applyCompat(params, settings().enabled);
    if (removed.length) {
        console.debug(LOG, `stripped ${removed.join(', ')} from an Ollama-bound generation request`);
    }
}

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('osc_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'osc_settings_block';
    block.classList.add('osc_settings');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Ollama Sampler Compat</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="osc_body">
                    <label class="checkbox_label"><input type="checkbox" id="osc_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span><i class="fa-solid fa-circle-info opacity50p" title="Removes the typical_p sampler from requests sent to a local Ollama backend. Current Ollama versions reject any request carrying it, which silently breaks the main reply, Summarize, and other extensions' background calls. Ollama does not use this sampler, so removing it changes nothing about how replies are generated. Default: on. Turn off only if you switch away from Ollama."></i></label>
                    <div class="osc_note">Fixes “typical_p is no longer supported” errors on Ollama. No effect on other backends.</div>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    block.querySelector('#osc_enabled').addEventListener('change', (e) => {
        settings().enabled = e.target.checked;
        getContext().saveSettingsDebounced();
    });
}

export function init() {
    renderSettings();
    if (event_types?.TEXT_COMPLETION_SETTINGS_READY) {
        eventSource.on(event_types.TEXT_COMPLETION_SETTINGS_READY, onSettingsReady);
    }
}
