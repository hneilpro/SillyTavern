// Panel Tweaks — cache-clear core (no DOM), unit-tested by
// test-paneltweaks.mjs. The DOM layer in index.js hands in the
// browser storage surfaces; this module decides what happens.
//
// v1.3.0 — why this exists: stock SillyTavern has no built-in way
// to flush its own browser cache. When an extension update ships,
// the owner could not tell a stale cached asset from a real bug
// without clearing site data by hand for the whole origin (a stale
// stored-data hang on 2026-12-03 was exactly this). The button in
// the Panel Tweaks drawer block runs clearOriginCaches():
//   - every Cache Storage entry for this origin is deleted,
//   - every service worker registration for this origin is
//     unregistered,
//   - a marker is left in sessionStorage so the page that comes
//     back after the reload can prove it reloaded fresh.
// localStorage, IndexedDB, settings, chats and the login are NOT
// touched — they are the app's data, not its cache. sessionStorage
// is left alone except for the one marker key below.

export const RELOAD_MARKER_KEY = 'panelTweaksCacheReload';

// clearOriginCaches({ caches, serviceWorker }) — both surfaces are
// the standard browser objects (window.caches /
// navigator.serviceWorker); either may be undefined on a browser
// without support, which is a no-op for that surface, not an error.
// Resolves to { cachesDeleted: [names], workersUnregistered: n }.
export async function clearOriginCaches({ caches, serviceWorker } = {}) {
    const result = { cachesDeleted: [], workersUnregistered: 0 };
    if (caches?.keys) {
        const names = await caches.keys();
        for (const name of names) {
            if (await caches.delete(name)) {
                result.cachesDeleted.push(name);
            }
        }
    }
    if (serviceWorker?.getRegistrations) {
        const registrations = await serviceWorker.getRegistrations();
        for (const registration of registrations) {
            if (await registration.unregister()) {
                result.workersUnregistered += 1;
            }
        }
    }
    return result;
}

// stampReloadMarker(storage, now): records that a cache-clear
// reload was requested, so the next page load can show it happened
// (and when). Storage is sessionStorage-shaped ({ setItem }).
export function stampReloadMarker(storage, now = Date.now()) {
    storage?.setItem?.(RELOAD_MARKER_KEY, String(now));
}

// readReloadMarker(storage): the timestamp stamped before the
// reload, or null when this load was not a cache-clear reload.
export function readReloadMarker(storage) {
    const raw = storage?.getItem?.(RELOAD_MARKER_KEY);
    const value = Number(raw);
    return raw != null && Number.isFinite(value) && value > 0 ? value : null;
}

// clearReloadMarker(storage): consumes the marker once shown.
export function clearReloadMarker(storage) {
    storage?.removeItem?.(RELOAD_MARKER_KEY);
}
