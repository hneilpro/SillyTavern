// Story Chat — pure core logic (no SillyTavern imports, unit-testable).
// A side conversation with the storyteller model about the current
// story: questions and suggestions, answered out of character, with
// NOTHING written into the story chat itself.

export const THREAD_LIMIT = 20;   // saved Q&A pairs per chat
export const THREAD_IN_PROMPT = 6; // prior pairs fed back for follow-ups

export const STORY_SYSTEM = `You are the storyteller AI behind a roleplay story. The user has stepped OUT of the story to talk to you directly, out of character.

Rules:
- Answer the user's question about the story directly, as yourself (the storyteller / assistant), in plain language. Do NOT continue the scene. Do NOT write story prose, dialogue, or actions for any character. Do NOT slip back into roleplay.
- Use the story history provided as canon. Base answers about what happened, why a character acted, or what a character knows ONLY on that history (and the character / scene notes when given).
- If the story does not establish something, say so plainly instead of inventing it. You may offer clearly-labelled speculation when the user asks for ideas.
- For suggestions ("what next", "what could I do"), give concrete, specific options tied to the current scene — who is present, where they are, what is unresolved — and briefly say what each option would likely lead to.
- In the story history, speech is written in "quotes", actions / narration / sound effects in *asterisks*, and inner thoughts as *'...'* (private and unspoken — other characters do not know them unless the history shows otherwise).
- Keep the answer focused and reasonably concise — a few short paragraphs or a short list at most, unless the user asks for detail.
- No preamble about being an AI and no recap of these rules. Just answer.`;

export const PRESETS = [
    {
        id: 'next',
        label: 'What can I do next?',
        question: 'What could I do next in this scene? Give me 3-4 concrete options for my character\'s next move, tied to who is present and what is unresolved, and briefly say what each would likely lead to.',
    },
    {
        id: 'summary',
        label: 'Summarize so far',
        question: 'Summarize the story so far: where we are now, the key things that have happened, and any open or unresolved threads.',
    },
    {
        id: 'why',
        label: 'Why did they do that?',
        question: 'Explain why the character acted the way they did in the most recent reply, based only on what the story has established about them and the situation.',
    },
];

export function getPreset(id) {
    return PRESETS.find(p => p.id === String(id || '').toLowerCase()) || null;
}

export function normalizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    let responseLength = Number.isFinite(r.responseLength) ? Math.floor(r.responseLength) : 800;
    responseLength = Math.max(200, Math.min(2000, responseLength));
    return {
        enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
        responseLength,
    };
}

// What a typed /chat argument means.
// '' / whitespace      -> { action: 'open' }   (panel, no model call)
// 'clear'              -> { action: 'clear' }  (wipe this chat's thread)
// a preset id          -> { action: 'ask', question: <preset>, preset: id }
// anything else        -> { action: 'ask', question: <text> }
export function resolveQuestion(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return { action: 'open' };
    if (text.toLowerCase() === 'clear') return { action: 'clear' };
    const preset = getPreset(text);
    if (preset) return { action: 'ask', question: preset.question, preset: preset.id };
    return { action: 'ask', question: text };
}

export function estimateTokens(text) {
    return Math.ceil(String(text || '').length / 4);
}

export function cleanMessage(m) {
    if (!m || m.is_system) return null;
    const text = String((m.extra && m.extra.display_text) || m.mes || '').trim();
    if (!text) return null;
    return { name: String(m.name || ''), mes: text, is_user: !!m.is_user };
}

export function formatTranscript(msgs) {
    return (msgs || []).map(m => `${m.name}: ${m.mes}`).join('\n\n');
}

// Tail-select cleaned chat messages that fit the token budget, walking
// newest -> oldest, then restoring story order. The newest message is
// always kept (it is the current state of the scene), even if it alone
// exceeds the budget.
export function selectHistory(chat, budgetTokens) {
    if (!Array.isArray(chat) || !chat.length) return [];
    const cleaned = chat.map(cleanMessage).filter(Boolean);
    if (!cleaned.length) return [];
    const budget = Number.isFinite(budgetTokens) && budgetTokens > 0 ? Math.floor(budgetTokens) : 8000;
    const picked = [];
    let used = 0;
    for (let i = cleaned.length - 1; i >= 0; i--) {
        const cost = estimateTokens(`${cleaned[i].name}: ${cleaned[i].mes}`) + 2;
        if (picked.length && used + cost > budget) break;
        picked.push(cleaned[i]);
        used += cost;
    }
    return picked.reverse();
}

// ---- Side thread (per chat) ------------------------------------------

export function parseThread(raw) {
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!Array.isArray(v)) return [];
        return v.filter(p => p && typeof p.q === 'string' && typeof p.a === 'string' && p.q && p.a)
            .map(p => ({ q: p.q, a: p.a, at: Number.isFinite(p.at) ? p.at : 0 }));
    } catch (e) { return []; }
}

export function appendThread(thread, q, a, at, limit = THREAD_LIMIT) {
    const out = [...parseThread(thread), { q: String(q), a: String(a), at: Number.isFinite(at) ? at : 0 }];
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : THREAD_LIMIT;
    while (out.length > cap) out.shift();
    return out;
}

export function formatThread(thread, maxPairs = THREAD_IN_PROMPT) {
    const pairs = parseThread(thread).slice(-maxPairs);
    if (!pairs.length) return '';
    return pairs.map(p => `User asked: ${p.q}\nStoryteller answered: ${p.a}`).join('\n\n');
}

export function buildPrompt({ question, historyText = '', sceneText = '', charText = '', threadText = '' } = {}) {
    const parts = [];
    if (charText && String(charText).trim()) {
        parts.push(`CHARACTER NOTES (the character in this story):\n${String(charText).trim()}`);
    }
    if (sceneText && String(sceneText).trim()) {
        parts.push(`CURRENT SCENE (tracked):\n${String(sceneText).trim()}`);
    }
    parts.push(historyText && String(historyText).trim()
        ? `STORY HISTORY (canon — oldest to newest):\n${String(historyText).trim()}`
        : 'STORY HISTORY: (no story messages yet — the story has not started)');
    if (threadText && String(threadText).trim()) {
        parts.push(`EARLIER SIDE QUESTIONS (out of character, NOT part of the story):\n${String(threadText).trim()}`);
    }
    parts.push(`USER'S QUESTION (out of character — answer it, do not continue the story):\n${String(question || '').trim()}`);
    return parts.join('\n\n');
}

export function parseAnswer(raw) {
    const text = String(raw ?? '').trim();
    return text ? text : null;
}

// Token budget for the story history: the model's whole context minus
// room for the system prompt, character/scene notes, the side thread,
// the question, and the answer itself.
export function historyBudget(maxContext, responseLength) {
    const total = Number.isFinite(maxContext) && maxContext > 0 ? Math.floor(maxContext) : 16384;
    const answer = Number.isFinite(responseLength) && responseLength > 0 ? Math.floor(responseLength) : 800;
    return Math.max(2000, total - 1800 - answer);
}
