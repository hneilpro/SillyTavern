// Muse AI Assist — pure logic core (no SillyTavern imports).
// Imported by index.js (browser) and by test-muse-ai-assist.mjs (node).
// Everything here is framework-free so the tests run anywhere.
// See README.md for the annotation schema and DESIGN.md for the design.

export const MAA_VERSION = '1.0.0';

export const ISSUE_TYPES = ['contradiction', 'continuity', 'clothing', 'place', 'time', 'wording', 'other'];
export const SEVERITIES = ['low', 'medium', 'high'];
export const STATUSES = ['open', 'resolved'];

export const EXPORT_FORMAT_VERSION = 1;

/** Storage key for one (message, swipe) pair. */
export function annotationKey(messageIndex, swipe) {
    return `${messageIndex}:${swipe}`;
}

export function newAnnotationId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `maa-${crypto.randomUUID()}`;
    }
    return `maa-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(16)}`;
}

function isNonEmptyString(v) {
    return typeof v === 'string' && v.trim().length > 0;
}

function isInt(v) {
    return typeof v === 'number' && Number.isInteger(v);
}

/**
 * Validate raw annotation input and return a normalized annotation.
 * Never throws on bad input — returns { ok:false, errors:[...] }.
 * Rules: quote and whatsWrong must be non-empty; messageIndex must be
 * an integer >= 0; swipe defaults to 0; issueType/severity/status must
 * be from the known lists (defaults: contradiction / medium / open).
 * Quote is trimmed at the ends; the inner text is kept exactly, because
 * highlighting matches it verbatim against the rendered message.
 */
export function validateAnnotationInput(input) {
    const errors = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, errors: ['annotation must be an object'], annotation: null };
    }
    if (!isNonEmptyString(input.chatId)) errors.push('chatId must be a non-empty string');
    if (!isInt(input.messageIndex) || input.messageIndex < 0) errors.push('messageIndex must be an integer >= 0');
    const swipe = input.swipe === undefined ? 0 : input.swipe;
    if (!isInt(swipe) || swipe < 0) errors.push('swipe must be an integer >= 0');
    if (!isNonEmptyString(input.quote)) errors.push('quote must be a non-empty string');
    if (!isNonEmptyString(input.whatsWrong)) errors.push('whatsWrong must be a non-empty string');
    const issueType = input.issueType === undefined ? 'contradiction' : input.issueType;
    if (!ISSUE_TYPES.includes(issueType)) errors.push(`issueType must be one of: ${ISSUE_TYPES.join(', ')}`);
    const severity = input.severity === undefined ? 'medium' : input.severity;
    if (!SEVERITIES.includes(severity)) errors.push(`severity must be one of: ${SEVERITIES.join(', ')}`);
    const status = input.status === undefined ? 'open' : input.status;
    if (!STATUSES.includes(status)) errors.push(`status must be one of: ${STATUSES.join(', ')}`);
    if (input.suggestedRewrite !== undefined && typeof input.suggestedRewrite !== 'string') {
        errors.push('suggestedRewrite must be a string');
    }
    if (input.createdBy !== undefined && typeof input.createdBy !== 'string') {
        errors.push('createdBy must be a string');
    }
    if (errors.length) return { ok: false, errors, annotation: null };
    const annotation = {
        id: isNonEmptyString(input.id) ? input.id : newAnnotationId(),
        chatId: input.chatId,
        messageIndex: input.messageIndex,
        swipe,
        quote: input.quote.trim(),
        issueType,
        severity,
        whatsWrong: input.whatsWrong.trim(),
        suggestedRewrite: (input.suggestedRewrite || '').trim(),
        status,
        createdBy: input.createdBy || 'muse-ai',
        createdAt: input.createdAt || new Date().toISOString(),
    };
    return { ok: true, errors: [], annotation };
}

/**
 * Exact verbatim search of `quote` inside `text`.
 * Returns { start, end } offsets or null. Empty quote never matches.
 * Matching is deliberately exact only: a quote that does not match
 * verbatim is reported as "unmatched" in the panel, never fuzzy-matched.
 */
export function findQuote(text, quote) {
    if (typeof text !== 'string' || typeof quote !== 'string') return null;
    if (!quote) return null;
    const start = text.indexOf(quote);
    if (start === -1) return null;
    return { start, end: start + quote.length };
}

/**
 * Split `text` into segments around the exact `quote`.
 * Returns null when the quote is not found verbatim, otherwise an array
 * of { text, highlight } in order. The renderer wraps only the
 * highlighted segment — it never rebuilds HTML from raw strings, so
 * quotes containing markup (e.g. "<script>") stay inert text.
 */
export function splitByQuote(text, quote) {
    const hit = findQuote(text, quote);
    if (!hit) return null;
    const parts = [];
    if (hit.start > 0) parts.push({ text: text.slice(0, hit.start), highlight: false });
    parts.push({ text: text.slice(hit.start, hit.end), highlight: true });
    if (hit.end < text.length) parts.push({ text: text.slice(hit.end), highlight: false });
    return parts;
}

/** Escape a string for safe insertion into an HTML string. The UI prefers
 *  textContent / createElement; this is the fallback for static templates. */
export function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Serialize annotations for export. Always an object with a version. */
export function exportAnnotations(annotations) {
    return JSON.stringify({
        format: 'muse-ai-assist-annotations',
        version: EXPORT_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        annotations: Array.isArray(annotations) ? annotations : [],
    }, null, 2);
}

/**
 * Parse imported JSON. Accepts a bare array or an object with an
 * `annotations` array. Each entry is validated individually: valid ones
 * are returned, invalid ones are listed in `errors` (with their index)
 * and skipped — one bad entry never kills the whole import.
 * Returns { ok, annotations, errors }. `ok` is false only when the JSON
 * itself is unparsable or has no annotations array at all.
 */
export function parseImportedAnnotations(jsonText) {
    let parsed;
    try {
        parsed = JSON.parse(jsonText);
    } catch (e) {
        return { ok: false, annotations: [], errors: [`invalid JSON: ${e.message}`] };
    }
    const raw = Array.isArray(parsed) ? parsed : parsed?.annotations;
    if (!Array.isArray(raw)) {
        return { ok: false, annotations: [], errors: ['expected a JSON array or an object with an "annotations" array'] };
    }
    const annotations = [];
    const errors = [];
    raw.forEach((item, i) => {
        const v = validateAnnotationInput(item);
        if (v.ok) annotations.push(v.annotation);
        else errors.push(`item ${i}: ${v.errors.join('; ')}`);
    });
    return { ok: true, annotations, errors };
}

/** Filter a list by issueType and/or status. Unknown filter values match nothing. */
export function filterAnnotations(list, { issueType = 'all', status = 'all' } = {}) {
    return (Array.isArray(list) ? list : []).filter((a) => {
        if (issueType !== 'all' && a.issueType !== issueType) return false;
        if (status !== 'all' && a.status !== status) return false;
        return true;
    });
}

/** Stable display order: message, then swipe, then creation time. */
export function sortAnnotations(list) {
    return [...(Array.isArray(list) ? list : [])].sort((a, b) =>
        (a.messageIndex - b.messageIndex) || (a.swipe - b.swipe) ||
        String(a.createdAt).localeCompare(String(b.createdAt)));
}

/** A fresh, empty annotation store: { annotationsByChat: { chatId: [...] } }. */
export function createStore() {
    return { annotationsByChat: {} };
}

export function getChatAnnotations(store, chatId) {
    if (!store || typeof store !== 'object') return [];
    if (!store.annotationsByChat || typeof store.annotationsByChat !== 'object') store.annotationsByChat = {};
    if (!Array.isArray(store.annotationsByChat[chatId])) store.annotationsByChat[chatId] = [];
    return store.annotationsByChat[chatId];
}

export function addToStore(store, annotation) {
    const list = getChatAnnotations(store, annotation.chatId);
    if (list.some((a) => a.id === annotation.id)) return false;
    list.push(annotation);
    return true;
}

export function removeFromStore(store, chatId, id) {
    const list = getChatAnnotations(store, chatId);
    const i = list.findIndex((a) => a.id === id);
    if (i === -1) return false;
    list.splice(i, 1);
    return true;
}

export function findAnnotation(store, chatId, id) {
    return getChatAnnotations(store, chatId).find((a) => a.id === id) || null;
}

export function setAnnotationStatus(store, chatId, id, status) {
    if (!STATUSES.includes(status)) return null;
    const a = findAnnotation(store, chatId, id);
    if (!a) return null;
    a.status = status;
    return a;
}
