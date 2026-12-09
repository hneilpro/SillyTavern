// Regression guard driver (v1.13.92) — capture the panel facts
// before a rebuild, diff after, and never ship a version that
// makes a previously-correct fact worse.
//   node regression-guard.mjs capture <chatfile> <key> <outfile>
//   node regression-guard.mjs diff <chatfile> <key> <baselinefile>
// A rebuild is BLOCKED when diff reports regressions; changes are
// listed for the operator to review. Exit 1 on regressions.
import { readFileSync, writeFileSync } from 'node:fs';
import { reconstructState, capturePanelFacts, diffPanelFacts } from './story-core.js';

function loadChat(p) {
    let cs = null;
    for (const line of readFileSync(p, 'utf-8').split('\n')) {
        if (!line.trim()) continue;
        const o = JSON.parse(line);
        if (o.chat_metadata) cs = o.chat_metadata.consistent_story;
    }
    return cs;
}

const [mode, chatFile, key, file] = process.argv.slice(2);
if (!mode || !chatFile || !key || !file) {
    console.error('usage: node regression-guard.mjs capture|diff <chatfile> <key> <outfile|baselinefile>');
    process.exit(2);
}
const cs = loadChat(chatFile);
if (!cs) { console.error('no consistent_story metadata in ' + chatFile); process.exit(2); }
const state = reconstructState(cs.snapshots, key);
const facts = capturePanelFacts(state);
if (mode === 'capture') {
    writeFileSync(file, JSON.stringify({ chatFile, key, facts }, null, 1));
    console.log(`captured ${key} panel facts -> ${file}`);
} else if (mode === 'diff') {
    const base = JSON.parse(readFileSync(file, 'utf-8'));
    const { regressions, changes } = diffPanelFacts(base.facts, facts);
    console.log(`--- guard diff ${key} (baseline ${base.key}) ---`);
    if (regressions.length) {
        console.log('REGRESSIONS (blocking):');
        for (const r of regressions) console.log('  REGRESSION: ' + r);
    } else {
        console.log('no regressions');
    }
    if (changes.length) {
        console.log('CHANGES (review):');
        for (const c of changes) console.log('  change: ' + c);
    } else {
        console.log('no other changes');
    }
    if (regressions.length) process.exit(1);
} else {
    console.error('unknown mode: ' + mode);
    process.exit(2);
}
