// Ollama Sampler Compat — pure decision logic (no DOM, no imports).
//
// Why this exists: the text-completion param builder
// (createTextGenGenerationData in textgen-settings.js) unconditionally
// copies the active preset's typical_p into EVERY outgoing text
// completion request, under both keys 'typical_p' and 'typical'. The
// SillyTavern server forwards 'typical_p' to Ollama (it is in the
// server's OLLAMA_KEYS allow-list in upstream 1.19.1), and current
// Ollama versions reject the whole request with HTTP 400
// {"error":"typical_p is no longer supported"} — verified live against
// Ollama 0.34.1: the same /api/generate call succeeds the moment the
// key is removed.
//
// Stripping is behaviour-safe on this backend, for two independent
// reasons:
//  1. Ollama does not implement typical sampling at all in these
//     versions — the key is a hard error, never an input — so it
//     cannot be influencing any successful generation.
//  2. The preset value is typical_p = 1, and typical sampling at
//     p = 1 keeps 100% of the token distribution: a mathematical
//     no-op even on backends that do implement it.
//
// Scope: only requests whose api_type is 'ollama'. Other textgen
// backends either implement typical sampling for real (oobabooga,
// KoboldCpp, Aphrodite — their param builders emit it deliberately)
// or never receive the key (the server filters the OpenAI-compatible
// 'generic' path through OPENAI_KEYS, which excludes it). Chat
// Completion APIs are a different event and a different param shape;
// they never carried this key from the text-completion builder.

// Sampler keys Ollama rejects outright. Both spellings ride in every
// text-completion request (createTextGenGenerationData emits both
// from the single typical_p preset value).
export const REJECTED_SAMPLERS = ['typical_p', 'typical'];

// The only api_type whose requests reach an Ollama /api/generate call
// with the key forwarded by the server.
export const TARGET_API_TYPE = 'ollama';

// Remove the rejected keys from an outgoing generation-params object.
// Mutates and returns the keys actually removed (like Consistent
// Story's stripUnsupportedSamplers, which this mirrors on purpose:
// both listeners may fire on the same request, and the composition
// must be idempotent — whoever runs second finds nothing to do).
export function stripRejectedSamplers(params) {
    if (!params || typeof params !== 'object') return [];
    const removed = [];
    for (const key of REJECTED_SAMPLERS) {
        if (key in params) { delete params[key]; removed.push(key); }
    }
    return removed;
}

// The full gate: strip only when the extension is enabled AND the
// request is Ollama-bound AND it actually carries a rejected key.
// Returns the keys removed ([] for every no-op case).
export function applyCompat(params, enabled) {
    if (!enabled) return [];
    if (!params || typeof params !== 'object') return [];
    if (params.api_type !== TARGET_API_TYPE) return [];
    return stripRejectedSamplers(params);
}
