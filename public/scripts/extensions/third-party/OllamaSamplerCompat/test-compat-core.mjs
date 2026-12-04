// Ollama Sampler Compat tests — run: node test-compat-core.mjs
import assert from 'node:assert';
import { REJECTED_SAMPLERS, TARGET_API_TYPE, stripRejectedSamplers, applyCompat } from './compat-core.js';

// The live shape: an Ollama-bound text-completion request built from
// a preset whose typical_p is 1. Both spellings ride along.
{
    const params = { prompt: 'x', api_type: 'ollama', typical_p: 1, typical: 1, temperature: 1, top_p: 1 };
    const removed = applyCompat(params, true);
    assert.deepEqual(removed, ['typical_p', 'typical']);
    assert.ok(!('typical_p' in params) && !('typical' in params));
    // Nothing else is touched.
    assert.strictEqual(params.temperature, 1);
    assert.strictEqual(params.top_p, 1);
    assert.strictEqual(params.prompt, 'x');
    assert.strictEqual(params.api_type, 'ollama');
}

// Only one spelling present: only that one is reported removed.
{
    const params = { api_type: 'ollama', typical_p: 0.95, temperature: 0.7 };
    assert.deepEqual(applyCompat(params, true), ['typical_p']);
    assert.strictEqual(params.temperature, 0.7);
}

// No-op for other API types — backends that implement typical
// sampling for real keep the keys exactly as the preset set them.
for (const apiType of ['koboldcpp', 'ooba', 'aphrodite', 'llamacpp', 'generic', 'openrouter', undefined]) {
    const params = { api_type: apiType, typical_p: 1, typical: 1 };
    assert.deepEqual(applyCompat(params, true), [], `api_type ${apiType} must not be stripped`);
    assert.strictEqual(params.typical_p, 1);
    assert.strictEqual(params.typical, 1);
}

// No-op when the keys are absent (nothing to fix, nothing invented).
{
    const params = { api_type: 'ollama', temperature: 0.7 };
    assert.deepEqual(applyCompat(params, true), []);
    assert.deepEqual(Object.keys(params), ['api_type', 'temperature']);
}

// No-op when the extension is disabled.
{
    const params = { api_type: 'ollama', typical_p: 1, typical: 1 };
    assert.deepEqual(applyCompat(params, false), []);
    assert.strictEqual(params.typical_p, 1);
}

// Coexistence with a Consistent-Story-style gated strip: CS strips
// the same two keys from its own calls behind an in-flight flag.
// Whichever listener runs first, the second finds nothing to do and
// the end state is identical — no errors, no double-strip damage.
{
    const csStrip = (params) => { // mirrors story-core's stripUnsupportedSamplers
        const removed = [];
        for (const key of ['typical_p', 'typical']) {
            if (key in params) { delete params[key]; removed.push(key); }
        }
        return removed;
    };
    const a = { api_type: 'ollama', typical_p: 1, typical: 1, temperature: 1 };
    csStrip(a);
    assert.deepEqual(applyCompat(a, true), []);
    assert.deepEqual(a, { api_type: 'ollama', temperature: 1 });

    const b = { api_type: 'ollama', typical_p: 1, typical: 1, temperature: 1 };
    applyCompat(b, true);
    assert.deepEqual(csStrip(b), []);
    assert.deepEqual(b, { api_type: 'ollama', temperature: 1 });

    // Applying our own strip twice is equally inert.
    const c = { api_type: 'ollama', typical_p: 1, typical: 1 };
    applyCompat(c, true);
    assert.deepEqual(applyCompat(c, true), []);
}

// Degenerate inputs never throw.
{
    assert.deepEqual(applyCompat(null, true), []);
    assert.deepEqual(applyCompat(undefined, true), []);
    assert.deepEqual(stripRejectedSamplers(null), []);
    assert.deepEqual(stripRejectedSamplers('nope'), []);
}

// The exported contract itself.
assert.deepEqual(REJECTED_SAMPLERS, ['typical_p', 'typical']);
assert.strictEqual(TARGET_API_TYPE, 'ollama');

console.log('test-compat-core: all assertions passed');
