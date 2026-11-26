// Story Chat core tests — node, no SillyTavern needed.
// Run: node test-story-core.mjs
// Covers resolveQuestion (/chat routing), selectHistory (budget tail),
// the per-chat side thread (parse/append/cap/format), buildPrompt,
// historyBudget, and settings normalisation. The model call itself
// is never involved. Added 2026-11-26 (Track B): this core
// previously had no test file at all.
import {
    getPreset, normalizeSettings, resolveQuestion, selectHistory,
    formatTranscript, formatThread, parseThread, appendThread,
    buildPrompt, parseAnswer, historyBudget, estimateTokens,
    THREAD_LIMIT, THREAD_IN_PROMPT,
} from './story-core.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

const U = (mes) => ({ name: 'John Doe', mes, is_user: true });
const A = (mes) => ({ name: 'Abby', mes, is_user: false });

// --- resolveQuestion ---
console.log('resolveQuestion');
{
    check('empty -> open', eq(resolveQuestion(''), { action: 'open' }));
    check('whitespace -> open', eq(resolveQuestion('   '), { action: 'open' }));
    check('clear -> clear', eq(resolveQuestion('clear'), { action: 'clear' }));
    check('CLEAR (case) -> clear', eq(resolveQuestion('CLEAR'), { action: 'clear' }));
    const next = resolveQuestion('next');
    check('next -> ask preset', next.action === 'ask' && next.preset === 'next' && next.question.length > 20);
    check('summary -> ask preset', resolveQuestion('summary').preset === 'summary');
    check('why -> ask preset', resolveQuestion('why').preset === 'why');
    check('NEXT (case) -> preset', resolveQuestion('NEXT').preset === 'next');
    const free = resolveQuestion('Why did she hide the letter?');
    check('free text -> ask as-is', free.action === 'ask' && free.question === 'Why did she hide the letter?' && !free.preset);
    check('unknown preset id is not a preset', getPreset('nope') === null);
    check('presets exist', ['next', 'summary', 'why'].every(id => !!getPreset(id)));
}

// --- selectHistory ---
console.log('selectHistory');
{
    check('empty -> []', eq(selectHistory([], 8000), []));
    check('non-array -> []', eq(selectHistory(null, 8000), []));
    const chat = [U('a'.repeat(100)), A('b'.repeat(100)), U('c'.repeat(100)), A('d'.repeat(100))];
    const all = selectHistory(chat, 8000);
    check('fits -> all, in story order', all.length === 4 && all[0].mes.startsWith('a') && all[3].mes.startsWith('d'));
    const tail = selectHistory(chat, 60);
    check('tight budget -> newest kept, oldest dropped', tail.length >= 1 && tail[tail.length - 1].mes.startsWith('d'));
    check('newest alone over budget -> still kept', selectHistory([A('x'.repeat(5000))], 100).length === 1);
    check('system + empty dropped', selectHistory([{ name: '', mes: 'sys', is_system: true }, U(''), A('real')], 8000).length === 1);
}

// --- thread ---
console.log('thread');
{
    check('parse garbage -> []', eq(parseThread('nope'), []));
    check('parse drops bad pairs', parseThread('[{"q":"a"},{"q":"a","a":"b"}]').length === 1);
    let t = appendThread([], 'q1', 'a1', 1);
    check('append one', t.length === 1 && t[0].q === 'q1' && t[0].at === 1);
    t = appendThread(t, 'q2', 'a2', 2);
    check('append keeps order', t[1].q === 'q2');
    let big = [];
    for (let i = 0; i < THREAD_LIMIT + 5; i++) big = appendThread(big, `q${i}`, `a${i}`, i);
    check(`cap is ${THREAD_LIMIT}`, big.length === THREAD_LIMIT);
    check('cap evicts oldest first', big[0].q === `q5`);
    check('formatThread caps at THREAD_IN_PROMPT pairs', (() => {
        const many = [];
        for (let i = 0; i < THREAD_IN_PROMPT + 4; i++) many.push({ q: `q${i}`, a: `a${i}`, at: i });
        const f = formatThread(many);
        return (f.match(/User asked:/g) || []).length === THREAD_IN_PROMPT && f.includes(`q${THREAD_IN_PROMPT + 3}`);
    })());
    check('formatThread empty -> empty', formatThread([]) === '');
}

// --- buildPrompt / parseAnswer / budget ---
console.log('prompt + budget');
{
    const p = buildPrompt({ question: 'Why?', historyText: 'John: hi\n\nAbby: hello', sceneText: 'Location: hall', charText: 'Name: Abby', threadText: 'User asked: x\nStoryteller answered: y' });
    check('prompt has all sections in order', ['CHARACTER NOTES', 'CURRENT SCENE', 'STORY HISTORY', 'EARLIER SIDE QUESTIONS', "USER'S QUESTION"].every(s => p.includes(s)));
    check('question is last', p.endsWith("USER'S QUESTION (out of character — answer it, do not continue the story):\nWhy?"));
    const bare = buildPrompt({ question: 'Hi?' });
    check('no history -> placeholder line', bare.includes('(no story messages yet'));
    check('parseAnswer trims', parseAnswer('  hello  ') === 'hello');
    check('parseAnswer empty -> null', parseAnswer('   ') === null);
    check('parseAnswer null -> null', parseAnswer(null) === null);
    check('historyBudget: 16384 - 1800 - 800', historyBudget(16384, 800) === 13784);
    check('historyBudget: floor is 2000', historyBudget(3000, 800) === 2000);
    check('historyBudget: defaults when junk', historyBudget(0, 0) === 16384 - 1800 - 800);
    check('estimateTokens: 4 chars per token', estimateTokens('abcd'.repeat(10)) === 10);
    check('formatTranscript joins Name: mes', formatTranscript([U('hi'), A('yo')]) === 'John Doe: hi\n\nAbby: yo');
}

// --- settings ---
console.log('settings');
{
    check('defaults', eq(normalizeSettings({}), { enabled: true, responseLength: 800 }));
    check('responseLength clamps low', normalizeSettings({ responseLength: 50 }).responseLength === 200);
    check('responseLength clamps high', normalizeSettings({ responseLength: 99999 }).responseLength === 2000);
    check('enabled false survives', normalizeSettings({ enabled: false }).enabled === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
