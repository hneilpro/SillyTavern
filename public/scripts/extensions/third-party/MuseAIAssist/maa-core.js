// Muse AI Assist — pure logic core (no SillyTavern imports).
// Imported by index.js (browser) and by test-muse-ai-assist.mjs /
// test-v110-features.mjs (node). Everything here is framework-free so
// the tests run anywhere.
// See README.md for the annotation schema and DESIGN.md for the design.
//
// Attribution rule (v1.1.0, owner's call): annotations never carry a
// personal name. The reviewer is always "Muse AI Assist" — that is the
// only createdBy value the extension writes by default, and it is never
// displayed in the panel or tooltip.

export const MAA_VERSION = '1.1.1';

/** The only reviewer name the extension ever writes or displays. */
export const CREATED_BY_DEFAULT = 'Muse AI Assist';

export const ISSUE_TYPES = ['contradiction', 'continuity', 'clothing', 'place', 'time', 'wording', 'sequence', 'other'];
export const SEVERITIES = ['low', 'medium', 'high'];
export const STATUSES = ['open', 'resolved'];
/** Resolution choices offered by the Resolve dialog (v1.1.0). */
export const RESOLUTION_TYPES = ['fixed', 'not-an-issue', 'custom', 'dismissed'];

/**
 * Common resolution reasons (v1.1.1). Research conclusion (see DESIGN.md):
 * review tools converge on a hybrid — a mandatory structured reason
 * (fast to pick, consistent wording, groupable in the log) with an
 * "Other / write my own" escape hatch for the nuance a list cannot
 * anticipate. One dropdown, relevant reasons first for the chosen
 * resolution type; the free-text field appears only for the custom
 * choice, so the same phrase is never repeated in label + placeholder
 * + hint. Codes are append-only: never rename a code (old stored
 * annotations keep working), only add new ones.
 */
export const RESOLUTION_REASONS = [
    { code: 'character-card', label: 'Established by character card', types: ['not-an-issue'] },
    { code: 'earlier-story', label: 'Established earlier in the story', types: ['not-an-issue'] },
    { code: 'character-trait', label: 'Character trait, not a contradiction', types: ['not-an-issue'] },
    { code: 'fixed-story', label: 'Fixed in the story', types: ['fixed'] },
    { code: 'minor', label: 'Minor — not worth changing', types: ['dismissed'] },
    { code: 'duplicate', label: 'Duplicate of another annotation', types: ['dismissed'] },
];
export const CUSTOM_REASON_CODE = 'custom';

/** Preset reasons for a resolution type, relevant ones first, then the rest. */
export function resolutionReasonsFor(type) {
    const relevant = RESOLUTION_REASONS.filter((r) => r.types.includes(type));
    const rest = RESOLUTION_REASONS.filter((r) => !r.types.includes(type));
    return [...relevant, ...rest];
}

export function presetReasonLabel(code) {
    const r = RESOLUTION_REASONS.find((x) => x.code === code);
    return r ? r.label : '';
}

export function isPresetReasonCode(code) {
    return RESOLUTION_REASONS.some((x) => x.code === code);
}

export const EXPORT_FORMAT_VERSION = 2;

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
 * Normalize a conflictsWith value into a list of { messageIndex, quote }.
 * Accepts undefined/null (→ empty list), a single object, or an array.
 * Each entry needs messageIndex (integer >= 0) and quote (non-empty
 * string, trimmed). Exact duplicates (same message + quote) collapse to
 * one. Never throws — returns { ok, list, errors }.
 */
export function normalizeConflictsWith(value) {
    if (value === undefined || value === null) return { ok: true, list: [], errors: [] };
    const raw = Array.isArray(value) ? value : [value];
    const list = [];
    const errors = [];
    const seen = new Set();
    raw.forEach((item, i) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            errors.push(`conflictsWith[${i}] must be an object { messageIndex, quote }`);
            return;
        }
        if (!isInt(item.messageIndex) || item.messageIndex < 0) {
            errors.push(`conflictsWith[${i}].messageIndex must be an integer >= 0`);
            return;
        }
        if (!isNonEmptyString(item.quote)) {
            errors.push(`conflictsWith[${i}].quote must be a non-empty string`);
            return;
        }
        const entry = { messageIndex: item.messageIndex, quote: item.quote.trim() };
        const key = `${entry.messageIndex}::${entry.quote}`;
        if (seen.has(key)) return;
        seen.add(key);
        list.push(entry);
    });
    return { ok: errors.length === 0, list, errors };
}

/**
 * Validate raw annotation input and return a normalized annotation.
 * Never throws on bad input — returns { ok:false, errors:[...] }.
 * Rules: quote and whatsWrong must be non-empty; messageIndex must be
 * an integer >= 0; swipe defaults to 0; issueType/severity/status must
 * be from the known lists (defaults: contradiction / medium / open).
 * Quote is trimmed at the ends; the inner text is kept exactly, because
 * highlighting matches it verbatim against the rendered message.
 * v1.1.0: threadId/threadTitle default to ""; conflictsWith defaults
 * to [] (single object or list accepted); createdBy defaults to
 * "Muse AI Assist" and is never a personal name. v1.0 annotations
 * without the new fields validate fine — they are simply unthreaded.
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
    const threadId = input.threadId === undefined ? '' : input.threadId;
    if (typeof threadId !== 'string') errors.push('threadId must be a string');
    const threadTitle = input.threadTitle === undefined ? '' : input.threadTitle;
    if (typeof threadTitle !== 'string') errors.push('threadTitle must be a string');
    const conflicts = normalizeConflictsWith(input.conflictsWith);
    if (!conflicts.ok) errors.push(...conflicts.errors);
    const resolutionType = input.resolutionType === undefined ? '' : input.resolutionType;
    if (typeof resolutionType !== 'string' || (resolutionType !== '' && !RESOLUTION_TYPES.includes(resolutionType))) {
        errors.push(`resolutionType must be one of: ${RESOLUTION_TYPES.join(', ')} (or empty)`);
    }
    const resolutionReason = input.resolutionReason === undefined ? '' : input.resolutionReason;
    if (typeof resolutionReason !== 'string') errors.push('resolutionReason must be a string');
    if (resolutionType !== '' && !isNonEmptyString(resolutionReason)) {
        errors.push('resolutionReason is required when resolutionType is set');
    }
    // reasonCode (v1.1.1): which preset reason was picked, 'custom' for
    // free text, '' for legacy / API resolutions without a code. Unknown
    // codes are rejected so a typo can never silently become a reason.
    const reasonCode = input.reasonCode === undefined ? '' : input.reasonCode;
    if (typeof reasonCode !== 'string' || (reasonCode !== '' && reasonCode !== CUSTOM_REASON_CODE && !isPresetReasonCode(reasonCode))) {
        errors.push(`reasonCode must be a known preset code, '${CUSTOM_REASON_CODE}', or empty`);
    }
    const resolvedAt = input.resolvedAt === undefined ? '' : input.resolvedAt;
    if (typeof resolvedAt !== 'string') errors.push('resolvedAt must be a string');
    if (input.appliedFix !== undefined && input.appliedFix !== null) {
        const f = input.appliedFix;
        if (typeof f !== 'object' || Array.isArray(f) ||
            typeof f.previousText !== 'string' || typeof f.fixedText !== 'string' ||
            typeof f.replacement !== 'string') {
            errors.push('appliedFix must be an object { previousText, fixedText, replacement }');
        }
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
        createdBy: (typeof input.createdBy === 'string' && input.createdBy.trim())
            ? input.createdBy.trim() : CREATED_BY_DEFAULT,
        createdAt: input.createdAt || new Date().toISOString(),
        threadId: threadId.trim(),
        threadTitle: threadTitle.trim(),
        conflictsWith: conflicts.list,
        resolutionType,
        resolutionReason: resolutionReason.trim(),
        reasonCode,
        resolvedAt,
    };
    if (input.appliedFix !== undefined && input.appliedFix !== null) {
        annotation.appliedFix = {
            previousText: input.appliedFix.previousText,
            fixedText: input.appliedFix.fixedText,
            replacement: input.appliedFix.replacement,
            fixedAt: input.appliedFix.fixedAt || new Date().toISOString(),
        };
    }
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

/** Count non-overlapping exact occurrences of `quote` in `text`. */
export function countOccurrences(text, quote) {
    if (typeof text !== 'string' || typeof quote !== 'string' || !quote) return 0;
    let count = 0;
    let from = 0;
    for (;;) {
        const hit = text.indexOf(quote, from);
        if (hit === -1) return count;
        count++;
        from = hit + quote.length;
    }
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
 * v1.0 exports (version 1, no thread fields) import fine — the new
 * fields default on validation.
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

/**
 * How an annotation's quote relates to the live message.
 * - 'deleted': messageIndex is past the end of the chat.
 * - 'other-swipe': the annotation is on a swipe that is not current.
 * - 'matched' / 'unmatched': exact-quote search on the rendered text.
 * The panel shows this instead of failing silently.
 */
export function matchState({ messageExists, swipeMatches, renderedText, quote }) {
    if (!messageExists) return 'deleted';
    if (!swipeMatches) return 'other-swipe';
    return findQuote(renderedText, quote) ? 'matched' : 'unmatched';
}

/**
 * Pure Apply-fix check (no ST access): can this annotation's suggested
 * rewrite be applied to the message's stored text?
 * - messageExists false → 'message-no-longer-exists'
 * - no suggestedRewrite → 'no-suggested-rewrite'
 * - quote absent from the stored text but present in the displayed
 *   text → 'quote-matches-display-only' (e.g. a display_text override)
 * - quote absent everywhere → 'quote-no-longer-matches'
 * - quote present more than once → 'quote-appears-multiple-times'
 * Otherwise { canApply: true, reason: '' }.
 */
export function checkApplyFix({ rawText, renderedText, quote, suggestedRewrite, messageExists }) {
    if (!messageExists) return { canApply: false, reason: 'message-no-longer-exists' };
    if (!isNonEmptyString(suggestedRewrite)) return { canApply: false, reason: 'no-suggested-rewrite' };
    const rawCount = countOccurrences(rawText ?? '', quote ?? '');
    if (rawCount === 0) {
        if (findQuote(renderedText ?? '', quote ?? '')) {
            return { canApply: false, reason: 'quote-matches-display-only' };
        }
        return { canApply: false, reason: 'quote-no-longer-matches' };
    }
    if (rawCount > 1) return { canApply: false, reason: 'quote-appears-multiple-times' };
    return { canApply: true, reason: '' };
}

/** Human-readable reason for a refused Apply fix (UI text). */
export function applyFixReasonText(reason) {
    switch (reason) {
        case 'message-no-longer-exists': return 'The message no longer exists, so the fix cannot be applied.';
        case 'no-suggested-rewrite': return 'There is no suggested rewrite to apply.';
        case 'quote-matches-display-only': return 'The quote matches the displayed text but not the stored message text, so the fix cannot be applied safely.';
        case 'quote-no-longer-matches': return 'The quote no longer matches the message — it was edited after this annotation was added.';
        case 'quote-appears-multiple-times': return 'The quote appears more than once in the message, so it is ambiguous which one to replace.';
        case 'annotation-not-found': return 'Annotation not found.';
        case 'no-fix-to-undo': return 'There is no applied fix to undo for this annotation.';
        case 'message-changed-since-fix': return 'The message was changed after the fix, so the undo cannot restore it safely.';
        default: return 'The fix cannot be applied.';
    }
}

/**
 * Replace the exact quote with the replacement in `text`.
 * Succeeds only when the quote occurs exactly once — the same rule as
 * checkApplyFix, re-checked here so a caller cannot apply a stale
 * check. Returns { ok: true, newText } or { ok: false, reason }.
 */
export function applyFixToText(text, quote, replacement) {
    if (!isNonEmptyString(replacement)) return { ok: false, reason: 'no-suggested-rewrite', newText: null };
    const count = countOccurrences(text ?? '', quote ?? '');
    if (count === 0) return { ok: false, reason: 'quote-no-longer-matches', newText: null };
    if (count > 1) return { ok: false, reason: 'quote-appears-multiple-times', newText: null };
    const hit = findQuote(text, quote);
    return { ok: true, reason: '', newText: text.slice(0, hit.start) + replacement + text.slice(hit.end) };
}

/** Record an applied fix on the annotation (persisted; enables Undo). */
export function recordAppliedFix(annotation, { previousText, fixedText, replacement }) {
    annotation.appliedFix = {
        previousText,
        fixedText,
        replacement,
        fixedAt: new Date().toISOString(),
    };
    annotation.status = 'resolved';
    return annotation;
}

/** Clear the applied-fix record (on Undo or reopen-after-undo). */
export function clearAppliedFix(annotation) {
    delete annotation.appliedFix;
    annotation.status = 'open';
    return annotation;
}

/**
 * Resolve an annotation with a decision (v1.1.0). Every resolution
 * needs a type and a short reason — a silent resolve is refused.
 * Returns { ok: true, annotation } or { ok: false, errors }.
 */
export function resolveInStore(store, chatId, id, options = {}) {
    const type = options.resolutionType;
    if (!RESOLUTION_TYPES.includes(type)) {
        return { ok: false, errors: [`resolutionType must be one of: ${RESOLUTION_TYPES.join(', ')}`], annotation: null };
    }
    // reasonCode (v1.1.1): a preset code is the single source of truth
    // for the reason text — the stored label can never drift from the
    // list the user picked from. 'custom' needs typed text; no code at
    // all keeps the legacy { reason } API working unchanged.
    const code = options.reasonCode === undefined ? '' : options.reasonCode;
    let reason;
    if (code === CUSTOM_REASON_CODE) {
        if (!isNonEmptyString(options.reason)) {
            return { ok: false, errors: ['a short resolution reason is required — say what was decided and why'], annotation: null };
        }
        reason = options.reason.trim();
    } else if (code !== '') {
        if (!isPresetReasonCode(code)) {
            return { ok: false, errors: [`reasonCode must be a known preset code or '${CUSTOM_REASON_CODE}'`], annotation: null };
        }
        reason = presetReasonLabel(code);
    } else {
        if (!isNonEmptyString(options.reason)) {
            return { ok: false, errors: ['a short resolution reason is required — say what was decided and why'], annotation: null };
        }
        reason = options.reason.trim();
    }
    const a = findAnnotation(store, chatId, id);
    if (!a) return { ok: false, errors: [`annotation ${id} not found in this chat`], annotation: null };
    a.status = 'resolved';
    a.resolutionType = type;
    a.resolutionReason = reason;
    a.reasonCode = code;
    a.resolvedAt = new Date().toISOString();
    return { ok: true, errors: [], annotation: a };
}

/**
 * Reopen a resolved annotation. Clears the resolution (type, reason,
 * timestamp) so the decision log entry goes away with it; an applied
 * fix record, if any, is kept so Undo is still available.
 * Returns the annotation or null.
 */
export function reopenInStore(store, chatId, id) {
    const a = findAnnotation(store, chatId, id);
    if (!a) return null;
    a.status = 'open';
    a.resolutionType = '';
    a.resolutionReason = '';
    a.reasonCode = '';
    a.resolvedAt = '';
    return a;
}

/**
 * The decision log: resolved annotations (every resolution type,
 * including dismissed) in chronological order by resolvedAt, oldest
 * first. Derived from the annotations themselves — no second store,
 * so it survives reload exactly as the annotations do.
 */
export function decisionLog(list) {
    return [...(Array.isArray(list) ? list : [])]
        .filter((a) => a.status === 'resolved')
        .sort((a, b) =>
            String(a.resolvedAt || '').localeCompare(String(b.resolvedAt || '')) ||
            (a.messageIndex - b.messageIndex));
}

// ---------- Threads ----------

/**
 * Group annotations into contradiction threads.
 * Returns [{ threadId, title, annotations (sorted), total, open,
 * byType: { issueType: openCount }, steps }] — one entry per threadId,
 * in first-appearance order. `steps` is the timeline: every
 * conflictsWith target plus each annotation's own quote, sorted by
 * messageIndex (ties: conflict steps before the annotation's own
 * step), deduplicated by messageIndex + quote. Unthreaded annotations
 * (no threadId) are not grouped here.
 */
export function groupThreads(list) {
    const groups = new Map();
    for (const a of Array.isArray(list) ? list : []) {
        if (!a.threadId) continue;
        if (!groups.has(a.threadId)) {
            groups.set(a.threadId, {
                threadId: a.threadId,
                title: a.threadTitle || a.threadId,
                annotations: [],
            });
        }
        groups.get(a.threadId).annotations.push(a);
    }
    return [...groups.values()].map((g) => {
        const annotations = sortAnnotations(g.annotations);
        const open = annotations.filter((a) => a.status === 'open');
        const byType = {};
        for (const a of open) byType[a.issueType] = (byType[a.issueType] || 0) + 1;
        const stepMap = new Map();
        for (const a of annotations) {
            for (const c of a.conflictsWith || []) {
                const key = `${c.messageIndex}::${c.quote}`;
                if (!stepMap.has(key)) {
                    stepMap.set(key, { messageIndex: c.messageIndex, quote: c.quote, self: false, annotationId: a.id });
                }
            }
            const key = `${a.messageIndex}::${a.quote}`;
            if (!stepMap.has(key)) {
                stepMap.set(key, { messageIndex: a.messageIndex, quote: a.quote, self: true, annotationId: a.id });
            }
        }
        const steps = [...stepMap.values()].sort((x, y) =>
            (x.messageIndex - y.messageIndex) || (Number(x.self) - Number(y.self)));
        return {
            threadId: g.threadId,
            title: g.title,
            annotations,
            total: annotations.length,
            open: open.length,
            byType,
            steps,
        };
    });
}

/**
 * Digest lines: one per thread, counting OPEN annotations by issue
 * type. A fully resolved thread still lists, marked resolved, so the
 * digest never silently drops a thread. Returns
 * [{ threadId, title, open, total, byType, resolved }].
 */
export function threadDigest(list) {
    return groupThreads(list).map((g) => ({
        threadId: g.threadId,
        title: g.title,
        open: g.open,
        total: g.total,
        byType: g.byType,
        resolved: g.open === 0,
    }));
}

/** Filter a list by issueType and/or status and/or threadId. Unknown filter values match nothing. */
export function filterAnnotations(list, { issueType = 'all', status = 'all', threadId = 'all' } = {}) {
    return (Array.isArray(list) ? list : []).filter((a) => {
        if (issueType !== 'all' && a.issueType !== issueType) return false;
        if (status !== 'all' && a.status !== status) return false;
        if (threadId !== 'all' && (a.threadId || '') !== threadId) return false;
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
