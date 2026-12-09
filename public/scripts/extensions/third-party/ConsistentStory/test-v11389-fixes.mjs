// v1.13.89 regression tests — panel must not show departed characters.
// Synthetic fixtures only; no real-chat text.
import { panelSceneView } from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// P1 — a character NOT in present, with only a stale outfit (no location,
// no holding), must NOT appear in the panel. (Live find: a departed
// character kept showing because his outfit alone passed the filter.)
{
    const state = {
        scene: { location: 'inside the green room', time: 'after the performance', present: ['Mara'], objects: [] },
        characters: {
            'Mara': { outfit: [{ name: 'grey festival t-shirt', states: ['worn', 'bunched'] }], location: 'on the couch', holding: [] },
            'Ren': { outfit: [{ name: 'linen shirt', states: ['worn'] }], location: '', holding: [] },
        },
        items: {}, notes: [],
    };
    const view = panelSceneView(state);
    const names = view.characters.map(c => c.name);
    t('P1 departed-with-outfit hidden', !names.includes('Ren'), 'got ' + JSON.stringify(names));
    t('P1 present shown', names.includes('Mara'), 'got ' + JSON.stringify(names));
}

// P2 — a non-present character WITH a real location (elsewhere in the
// story) still shows, so the elsewhere row is not lost.
{
    const state = {
        scene: { location: 'inside the green room', time: 'after the performance', present: ['Mara'], objects: [] },
        characters: {
            'Mara': { outfit: [], location: 'on the couch', holding: [] },
            'Juno': { outfit: [], location: 'in the hallway', holding: [] },
        },
        items: {}, notes: [],
    };
    const view = panelSceneView(state);
    const names = view.characters.map(c => c.name);
    t('P2 elsewhere-with-location shown', names.includes('Juno'), 'got ' + JSON.stringify(names));
}

// P3 — a present character with no outfit, no location, no holding still
// shows (present is the source of truth).
{
    const state = {
        scene: { location: 'inside the green room', time: '', present: ['Mara', 'Pike'], objects: [] },
        characters: {
            'Mara': { outfit: [], location: '', holding: [] },
            'Pike': { outfit: [], location: '', holding: [] },
        },
        items: {}, notes: [],
    };
    const view = panelSceneView(state);
    const names = view.characters.map(c => c.name);
    t('P3 present bare shown', names.includes('Mara') && names.includes('Pike'), 'got ' + JSON.stringify(names));
}

console.log(`v11389: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
