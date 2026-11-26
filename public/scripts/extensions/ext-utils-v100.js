// Shared helpers for the custom third-party extensions (AI Chat Helper,
// Auto Formatter, Continuity Suite). Pure + DOM-guarded, unit-testable
// in node — no SillyTavern imports, no network, no storage.
//
// One copy here replaces the local copies that used to live in each
// extension: hashText (x4), esc (x3), autoFormatWillRun /
// shouldWaitForAutoFormat (x3), toast (x3), setStatus (x5),
// waitForGenerationIdle (x2), waitForAutoFormat (x2). Extensions never
// import each other — they all import this file instead, so a missing
// extension can never break another one.
//
// Location: a loose file at public/scripts/extensions/, NOT a folder
// under third-party/. ST's /discover lists every third-party subfolder
// and warns for each one without a manifest.json; a loose file is
// invisible to discovery and is served statically like any other
// script under public/.
//
// Cache busting: the VERSIONED FILENAME is the bust — ST loads
// extension JS with no cache-buster of its own. When this file
// changes, rename it to ext-utils-v101.js (etc.) and update every
// import. Never edit it in place and expect the browser to pick it up.

// ---- hashing ----------------------------------------------------------
// djb2-style, 32-bit, returned as a string. Used for cache keys and
// dedupe keys only — never for security. Identical to the local copies
// it replaces (AIChatHelper, Scene Anchor hashTextV24, Harsh Critic,
// Grounding Checker); AutoFormatter's autoFormatKey uses a different
// hash (seed 5381, base 33, base-36) and keeps its own.
export function hashText(s) {
    let h = 0;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
    return String(h);
}

// Escape text for insertion into HTML (panel lists, review bullets).
export function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- AutoFormatter coordination ---------------------------------------
// Same decision the consumers make from the shared extensionSettings:
// will an auto format run for the next character reply? Consumers wait
// for the settled signal ONLY when this is true; otherwise they run
// exactly as they always have, with no added delay. autoFormatterSettings
// is the autoFormatter entry of the shared extensionSettings, or
// undefined when AutoFormatter is not installed. Kept in both names:
// formatter-core calls it autoFormatWillRun, scene-core and
// critic-core call it shouldWaitForAutoFormat.
export function autoFormatWillRun(autoFormatterSettings) {
    if (!autoFormatterSettings || typeof autoFormatterSettings !== 'object') return false;
    return autoFormatterSettings.enabled !== false && autoFormatterSettings.autoQuickFormat !== false;
}
export { autoFormatWillRun as shouldWaitForAutoFormat };

// ---- toast / status ----------------------------------------------------
// Both are no-ops outside a browser (node tests), so shared code can
// call them unconditionally.
export function createToast(title) {
    return function toast(type, text) {
        if (typeof window !== 'undefined' && window.toastr && typeof window.toastr[type] === 'function') {
            window.toastr[type](text, title);
        }
    };
}

export function makeSetStatus(...selectors) {
    return function setStatus(text) {
        if (typeof document === 'undefined') return;
        for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (el) el.textContent = text;
        }
    };
}

// ---- generation-idle wait ----------------------------------------------
// Same detector every module already used: the stop button is visible
// exactly while SillyTavern is generating, streaming or not. The wait
// resolves on GENERATION_ENDED / GENERATION_STOPPED, or by polling (in
// case the end event fired before the listener attached), or at a cap —
// it can never hang the extension. Deps are injected so node tests can
// drive it with fakes: eventSource/eventTypes are ST's, isGenerating
// defaults to the stop-button check, setStatus is the caller's status
// writer (may be a no-op), label prefixes the status text.
// Returns true when a wait happened, false when already idle.
export const GENERATION_WAIT_CAP_MS = 600000;

export function generationInProgress() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return false;
    const b = document.querySelector('#mes_stop');
    return !!(b && window.getComputedStyle(b).display !== 'none');
}

export async function waitForGenerationIdle({ eventSource, eventTypes, isGenerating = generationInProgress, setStatus = () => {}, label = '', pollMs = 1000, capMs = GENERATION_WAIT_CAP_MS } = {}) {
    if (!isGenerating()) return false;
    setStatus(`${label ? label + ': ' : ''}waiting for the current reply to finish generating…`);
    await new Promise(resolve => {
        let done = false;
        let poll = null;
        let cap = null;
        const finish = () => {
            if (done) return;
            done = true;
            if (poll) clearInterval(poll);
            if (cap) clearTimeout(cap);
            try {
                if (eventTypes && eventTypes.GENERATION_ENDED) eventSource.removeListener(eventTypes.GENERATION_ENDED, finish);
                if (eventTypes && eventTypes.GENERATION_STOPPED) eventSource.removeListener(eventTypes.GENERATION_STOPPED, finish);
            } catch (e) { /* cleanup is best-effort; the done flag makes a stray call a no-op */ }
            resolve();
        };
        try {
            if (eventTypes && eventTypes.GENERATION_ENDED) eventSource.on(eventTypes.GENERATION_ENDED, finish);
            if (eventTypes && eventTypes.GENERATION_STOPPED) eventSource.on(eventTypes.GENERATION_STOPPED, finish);
        } catch (e) { /* polling below still covers it */ }
        poll = setInterval(() => { if (!isGenerating()) finish(); }, pollMs);
        cap = setTimeout(() => { console.warn(`[${label || 'ext-utils'}] generation wait hit the cap — proceeding.`); finish(); }, capMs);
    });
    return true;
}

// ---- AutoFormatter settled wait ----------------------------------------
// Wait for a pending Auto Quick Format run to settle, when one will
// actually run (see autoFormatWillRun). Hard-capped: on timeout — or
// if AutoFormatter's coordination API is missing (older build) after
// a short grace — the caller proceeds on the current text; the format
// edit's own trigger re-runs the caller on the final text in that
// case. Returns true when a wait happened, false when no auto format
// will run.
//
// MUST NEVER REJECT: a synchronous throw from whenSettled() or a
// rejected whenSettled() promise used to escape this race and kill
// the caller's update/review silently (Scene Anchor had this hole;
// Harsh Critic's copy was fixed 2026-10-25). Wrapping the call in
// Promise.resolve().then() converts a sync throw into a rejection,
// and the rejection branch converts it into an 'error' outcome, so
// the race always resolves.
export const AUTO_FORMAT_WAIT_CAP_MS = 120000;
export const AUTO_FORMAT_GRACE_MS = 1200;

export async function waitForAutoFormat({ autoFormatterSettings, autoFormatApi, setStatus = () => {}, label = '', capMs = AUTO_FORMAT_WAIT_CAP_MS, graceMs = AUTO_FORMAT_GRACE_MS } = {}) {
    if (!autoFormatWillRun(autoFormatterSettings)) return false;
    const api = autoFormatApi;
    if (!api || typeof api.whenSettled !== 'function') {
        await new Promise(r => setTimeout(r, graceMs));
        return true;
    }
    setStatus(`${label ? label + ': ' : ''}waiting for Auto Format to finish before updating…`);
    let timer = null;
    const timeout = new Promise(r => { timer = setTimeout(() => r('timeout'), capMs); });
    const settled = Promise.resolve()
        .then(() => api.whenSettled())
        .then(() => 'settled', () => 'error');
    const result = await Promise.race([settled, timeout]);
    if (timer) clearTimeout(timer);
    if (result === 'timeout') console.warn(`[${label || 'ext-utils'}] Auto Format did not settle within ${capMs}ms — proceeding on the current text.`);
    if (result === 'error') console.warn(`[${label || 'ext-utils'}] Auto Format wait failed — proceeding on the current text.`);
    return true;
}
