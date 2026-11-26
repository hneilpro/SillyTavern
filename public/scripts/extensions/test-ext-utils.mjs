// Shared extension helpers — node tests. Run: node test-ext-utils.mjs
// Exit 0 when every case passes. Covers hashText, esc, the
// auto-format coordination decision, the DOM-guarded toast/status
// factories (no-ops in node), and both waits with fake event sources:
// waitForGenerationIdle (idle / polling / event / cap) and
// waitForAutoFormat (no-run / missing API / settle / sync throw /
// rejection / timeout — the never-reject guarantee is the point).
import {
    hashText, esc, autoFormatWillRun, shouldWaitForAutoFormat,
    createToast, makeSetStatus, generationInProgress,
    waitForGenerationIdle, waitForAutoFormat,
    AUTO_FORMAT_WAIT_CAP_MS, AUTO_FORMAT_GRACE_MS, GENERATION_WAIT_CAP_MS,
} from './ext-utils-v100.js';

let pass = 0, fail = 0;
function check(name, actual, expected) {
    const ok = actual === expected;
    ok ? pass++ : fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) { console.log(`   got: ${JSON.stringify(actual)}`); console.log(`   exp: ${JSON.stringify(expected)}`); }
}
function checkBool(name, ok) { check(name, ok, true); }
async function checkAsync(name, fn, expected) {
    try {
        const actual = await fn();
        check(name, actual, expected);
    } catch (e) {
        fail++;
        console.log(`FAIL  ${name} — threw: ${e.message}`);
    }
}

// ---- hashText: byte-identical to the four local copies it replaces ----
check('hash: empty -> "0"', hashText(''), '0');
check('hash: null -> "0"', hashText(null), '0');
check('hash: "abc" -> 96354 (djb2, h=0)', hashText('abc'), '96354');
check('hash: deterministic', hashText('chat|2|hello') === hashText('chat|2|hello'), true);
check('hash: different input -> different value', hashText('a') !== hashText('b'), true);
check('hash: returns a string', typeof hashText('x'), 'string');

// ---- esc ----
check('esc: all five chars', esc(`<a href="x">&'y'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;y&#39;&lt;/a&gt;');
check('esc: plain text unchanged', esc('Hello world'), 'Hello world');
check('esc: null -> empty', esc(null), '');

// ---- autoFormatWillRun / shouldWaitForAutoFormat (same function) ----
checkBool('willRun: same function under both names', autoFormatWillRun === shouldWaitForAutoFormat);
checkBool('willRun: undefined -> false', autoFormatWillRun(undefined) === false);
checkBool('willRun: null -> false', autoFormatWillRun(null) === false);
checkBool('willRun: {} -> true (defaults on)', autoFormatWillRun({}) === true);
checkBool('willRun: enabled + auto -> true', autoFormatWillRun({ enabled: true, autoQuickFormat: true }) === true);
checkBool('willRun: enabled false -> false', autoFormatWillRun({ enabled: false, autoQuickFormat: true }) === false);
checkBool('willRun: auto false -> false', autoFormatWillRun({ enabled: true, autoQuickFormat: false }) === false);
checkBool('willRun: non-object -> false', autoFormatWillRun('yes') === false);

// ---- toast / status factories are safe with no DOM (node) ----
{
    const toast = createToast('Test');
    toast('info', 'hello'); // must not throw without window
    toast('nope', 'hello'); // unknown type must not throw either
    checkBool('toast: no-op without window', true);
    const setStatus = makeSetStatus('#x_status', '#x_panel_status');
    setStatus('hi'); // must not throw without document
    checkBool('setStatus: no-op without document', true);
    checkBool('generationInProgress: false without document', generationInProgress() === false);
}

// ---- constants ----
check('cap: auto-format wait 120s', AUTO_FORMAT_WAIT_CAP_MS, 120000);
check('cap: auto-format grace 1.2s', AUTO_FORMAT_GRACE_MS, 1200);
check('cap: generation wait 10min', GENERATION_WAIT_CAP_MS, 600000);

// ---- waitForGenerationIdle ----
function fakeEvents() {
    const listeners = {};
    return {
        on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
        removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter(f => f !== fn); },
        emit: (ev) => { (listeners[ev] || []).slice().forEach(f => f()); },
        count: (ev) => (listeners[ev] || []).length,
    };
}
const ET = { GENERATION_ENDED: 'gen_ended', GENERATION_STOPPED: 'gen_stopped' };

await checkAsync('genIdle: already idle -> false, no wait, no listeners', async () => {
    const es = fakeEvents();
    const r = await waitForGenerationIdle({ eventSource: es, eventTypes: ET, isGenerating: () => false, pollMs: 5, capMs: 100 });
    return r === false && es.count('gen_ended') === 0;
}, true);

await checkAsync('genIdle: generating then idle via poll -> true', async () => {
    let calls = 0;
    const r = await waitForGenerationIdle({
        eventSource: fakeEvents(), eventTypes: ET,
        isGenerating: () => ++calls < 3, pollMs: 5, capMs: 500,
    });
    return r === true && calls >= 3;
}, true);

await checkAsync('genIdle: GENERATION_ENDED resolves even while still "generating"', async () => {
    const es = fakeEvents();
    const p = waitForGenerationIdle({ eventSource: es, eventTypes: ET, isGenerating: () => true, pollMs: 50, capMs: 500 });
    setTimeout(() => es.emit('gen_ended'), 20);
    return (await p) === true;
}, true);

await checkAsync('genIdle: cap fires -> true, no hang', async () => {
    const t0 = Date.now();
    const r = await waitForGenerationIdle({ eventSource: fakeEvents(), eventTypes: ET, isGenerating: () => true, pollMs: 5, capMs: 30 });
    return r === true && Date.now() - t0 < 500;
}, true);

await checkAsync('genIdle: listeners removed after finish', async () => {
    const es = fakeEvents();
    await waitForGenerationIdle({ eventSource: es, eventTypes: ET, isGenerating: () => false, pollMs: 5, capMs: 100 });
    return es.count('gen_ended') === 0 && es.count('gen_stopped') === 0;
}, true);

// ---- waitForAutoFormat ----
await checkAsync('autoWait: no auto settings -> false, no wait', async () => {
    return (await waitForAutoFormat({ autoFormatterSettings: undefined, autoFormatApi: { whenSettled: () => Promise.resolve() } })) === false;
}, true);

await checkAsync('autoWait: auto off -> false', async () => {
    return (await waitForAutoFormat({ autoFormatterSettings: { enabled: true, autoQuickFormat: false }, autoFormatApi: { whenSettled: () => Promise.resolve() } })) === false;
}, true);

await checkAsync('autoWait: API missing -> true after grace', async () => {
    const t0 = Date.now();
    const r = await waitForAutoFormat({ autoFormatterSettings: { enabled: true, autoQuickFormat: true }, autoFormatApi: undefined, graceMs: 10 });
    return r === true && Date.now() - t0 >= 10;
}, true);

await checkAsync('autoWait: whenSettled resolves -> true', async () => {
    return (await waitForAutoFormat({
        autoFormatterSettings: { enabled: true, autoQuickFormat: true },
        autoFormatApi: { whenSettled: () => Promise.resolve({ settled: true, ran: true }) },
    })) === true;
}, true);

await checkAsync('autoWait: whenSettled THROWS sync -> still resolves true (never rejects)', async () => {
    return (await waitForAutoFormat({
        autoFormatterSettings: { enabled: true, autoQuickFormat: true },
        autoFormatApi: { whenSettled: () => { throw new Error('boom'); } },
    })) === true;
}, true);

await checkAsync('autoWait: whenSettled REJECTS -> still resolves true', async () => {
    return (await waitForAutoFormat({
        autoFormatterSettings: { enabled: true, autoQuickFormat: true },
        autoFormatApi: { whenSettled: () => Promise.reject(new Error('boom')) },
    })) === true;
}, true);

await checkAsync('autoWait: timeout -> true, no hang', async () => {
    const t0 = Date.now();
    const r = await waitForAutoFormat({
        autoFormatterSettings: { enabled: true, autoQuickFormat: true },
        autoFormatApi: { whenSettled: () => new Promise(() => {}) },
        capMs: 30,
    });
    return r === true && Date.now() - t0 < 500;
}, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
