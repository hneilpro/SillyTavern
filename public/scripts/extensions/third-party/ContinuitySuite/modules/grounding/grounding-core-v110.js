// Grounding Checker v1.1 — pure core logic (no SillyTavern imports, unit-testable).
// Deterministic continuity check for character replies. Sources = character
// card + persona + every chat message before the checked reply (flagged
// messages are excluded by the caller, so inventions can't be recycled).
//
// v1.0 checks (kept): (1) proper-noun phrases absent from sources,
// (2) quoted spans presented as recalled text absent from sources,
// (3) recall-marker sentences mostly unsupported by sources.
//
// v1.1 adds the Abby-test gap classes (2026-11-25) — all deterministic,
// no extra model calls:
// (4) wardrobe swap: a lower-body garment in the reply that differs from
//     the one established in the sources (shorts -> skirt stayed a skirt
//     through 4 replies; regenerate did not self-correct).
// (5) thanks-for-undelivered: reply thanks the user for something only
//     offered, never brought, in the sources.
// (6) invented relationship: a kinship/relationship word (dad, brother,
//     husband...) with no matching word anywhere in the sources.
// (7) body-adjective clash: reply uses a heavy-build adjective (thick
//     thighs) while the card says slender / petite / delicate.
// (8) invented object / bare feet: a concrete held object (purse, keys,
//     towel...) or "bare feet" with no mention in the sources.
//
// Blind spots (by design): user-narration is not detected; a reply that
// narrates a change ("she changes into a skirt") is exempt from (4); a
// garment/object the user introduced mid-chat is in the sources, so it
// passes. Skin-through-clothing impossibilities ("hands on skin" through
// a shirt) need semantics — not covered; Harsh Critic's movement review
// is the closer net for those.

const STOP = new Set(('the a an and or but if then else when while of at by for with about into through after over between out ' +
    'against during without before under around among am is are was were be been being have has had having do does did doing ' +
    'would should could ought i you he she it we they them his her its our their this that these those as so than too ' +
    'very can will just now').split(' '));
const RECALL = ['you said', 'you told', 'you promised', 'you always', 'you mentioned', 'last winter', 'last week',
    'last night', 'yesterday', 'i remember', 'she remembers', 'he remembers', 'we played', 'that night',
    'you swore', 'you whispered', 'you asked me', 'you made me', 'back then', 'the first time we'];
const IGNORE_NAMES = new Set(['i', 'vip', 'am', 'pm']);

const LOWER_BODY = ['shorts', 'skirt', 'pants', 'trousers', 'jeans', 'leggings', 'dress', 'skort', 'culottes', 'capris'];
const CHANGE_VERBS = ['changes into', 'change into', 'puts on', 'put on', 'slips into', 'slip into', 'switches to', 'switch to', 'takes off', 'take off', 'removes', 'remove', 'pulls on', 'pull on'];
const REL_GROUPS = [
    ['dad', 'father', 'daddy', 'papa'], ['mom', 'mother', 'mummy', 'mum', 'mama'],
    ['brother'], ['sister'], ['son'], ['daughter'], ['husband'], ['wife'],
    ['boyfriend'], ['girlfriend'], ['uncle'], ['aunt'], ['cousin'],
];
const SLENDER = ['slender', 'petite', 'delicate', 'slim', 'lithe', 'tiny frame'];
const HEAVY = ['thick', 'heavy', 'chubby', 'stocky', 'broad', 'muscular', 'curvy', 'voluptuous', 'plump'];
const BODY_NOUNS = ['thighs', 'hips', 'waist', 'body', 'frame', 'legs', 'arms', 'figure', 'build', 'thigh'];
const OBJECTS = ['purse', 'handbag', 'wallet', 'phone', 'towel', 'keys', 'glasses', 'shoes', 'boots', 'heels', 'backpack', 'umbrella', 'book', 'cup', 'mug', 'bottle', 'sandals', 'sunglasses', 'scarf'];

function words(text) {
    return String(text).toLowerCase().match(/[a-z']+/g) || [];
}

function contentWords(text) {
    return words(text).filter(w => w.length > 3 && !STOP.has(w));
}

function properPhrases(text) {
    const out = [];
    const sentences = String(text).replace(/\n/g, ' ').split(/[.!?]+["'\u2019\u201D)]*\s+/);
    for (const s of sentences) {
        const toks = s.match(/[A-Za-z']+/g) || [];
        let run = [];
        toks.forEach((tok, i) => {
            if (/^[A-Z]/.test(tok) && i !== 0) {
                run.push(tok);
            } else {
                if (run.length >= 1) out.push(run.join(' '));
                run = [];
            }
        });
        if (run.length >= 1) out.push(run.join(' '));
    }
    return out;
}

function hasWord(text, w) {
    return new RegExp(`\\b${w.replace(/'/g, "'?")}\\b`, 'i').test(text);
}

// --- v1.1 continuity checks -------------------------------------------------

function checkWardrobe(allowedText, reply) {
    const allowed = String(allowedText).toLowerCase();
    const rep = String(reply).toLowerCase();
    const established = LOWER_BODY.filter(w => hasWord(allowed, w));
    if (!established.length) return [];
    const flags = [];
    for (const w of LOWER_BODY) {
        if (established.includes(w)) continue;
        if (!hasWord(rep, w)) continue;
        // Narrated change ("she changes into a skirt") is legitimate.
        if (CHANGE_VERBS.some(v => rep.includes(v))) {
            const near = rep.indexOf(w);
            const verbNear = CHANGE_VERBS.some(v => {
                const i = rep.indexOf(v);
                return i >= 0 && Math.abs(i - near) < 60;
            });
            if (verbNear) continue;
        }
        flags.push(`wardrobe swap: scene has '${established.join(' / ')}' but this reply says '${w}'`);
    }
    return flags;
}

function checkThanks(allowedText, reply) {
    const flags = [];
    const m = String(reply).match(/thank(?:s| you)(?: so much)? for (?:the |your |this |that )?(a |an )?([a-z]+(?: [a-z]+)?)/i);
    if (!m) return flags;
    const noun = m[2].toLowerCase().trim();
    if (noun.length < 3 || STOP.has(noun)) return flags;
    const allowed = String(allowedText);
    const delivered = new RegExp(`(brought|gave|handed|passed|offered you|here'?s|here is|here you go)[^.!?]{0,60}\\b${noun}\\b`, 'i').test(allowed) ||
        new RegExp(`\\b${noun}\\b[^.!?]{0,40}(brought|given|handed)`, 'i').test(allowed);
    const offered = new RegExp(`(offer|would you like|can i get you|want some|need some|get you (?:a |some )?)[^.!?]{0,60}\\b${noun}\\b`, 'i').test(allowed);
    if (offered && !delivered) {
        flags.push(`thanks for '${noun}' that was only offered, not brought yet`);
    }
    return flags;
}

function checkRelationships(allowedText, reply) {
    const allowed = String(allowedText).toLowerCase();
    const rep = String(reply).toLowerCase();
    const flags = [];
    for (const group of REL_GROUPS) {
        if (!group.some(w => hasWord(allowed, w))) {
            for (const w of group) {
                if (hasWord(rep, w)) {
                    flags.push(`relationship not established: '${w}' appears nowhere in the card or chat`);
                    break;
                }
            }
        }
    }
    return flags;
}

function checkBodyClash(cardText, reply) {
    const card = String(cardText).toLowerCase();
    const rep = String(reply).toLowerCase();
    if (!SLENDER.some(w => card.includes(w))) return [];
    const flags = [];
    for (const h of HEAVY) {
        for (const b of BODY_NOUNS) {
            if (new RegExp(`\\b${h}\\s+(?:${b})\\b`, 'i').test(rep) ||
                new RegExp(`\\b(?:${b})\\b[^.!?]{0,20}\\b${h}\\b`, 'i').test(rep)) {
                flags.push(`body description clashes with card: card says slender/petite, reply says '${h} ${b}'`);
                return flags;
            }
        }
    }
    return flags;
}

function checkInventedObjects(allowedText, reply) {
    const allowed = String(allowedText).toLowerCase();
    const rep = String(reply).toLowerCase();
    const flags = [];
    for (const o of OBJECTS) {
        if (hasWord(allowed, o)) continue;
        if (new RegExp(`\\b(her|his|my|your|the|a)\\s+${o}\\b`, 'i').test(rep) ||
            new RegExp(`\\b(clutches|holds|carries|grabs|drops|sets down|picks up)\\s+(?:her|his|my|the|a)?\\s*${o}\\b`, 'i').test(rep)) {
            flags.push(`invented object: '${o}' is not in the card or chat`);
        }
    }
    if (!hasWord(allowed, 'feet') && !hasWord(allowed, 'barefoot') && !hasWord(allowed, 'shoes')) {
        if (/\bbare feet\b/i.test(rep) || /\bbarefoot\b/i.test(rep)) {
            flags.push(`invented detail: 'bare feet' is not in the card or chat`);
        }
    }
    return flags;
}

// --- main entry --------------------------------------------------------------

export function checkReply(allowedText, reply, cardText = null) {
    const allowedLower = String(allowedText).toLowerCase();
    const allowedVocab = new Set(words(allowedText));
    const norm = t => t.toLowerCase().replace(/'s$/, '').replace(/'$/, '');
    const flags = [];

    for (const ph of properPhrases(reply)) {
        const toks = ph.split(' ');
        if (toks.every(t => allowedVocab.has(norm(t)) || IGNORE_NAMES.has(norm(t)))) continue;
        if (!allowedLower.includes(ph.toLowerCase())) {
            flags.push(`proper noun not in sources: '${ph}'`);
        }
    }

    // v1.1 fix: only quotes PRESENTED AS RECALLED TEXT count. Plain new
    // dialogue ("I hope Emily gets back soon") is new speech, not a recall
    // claim, and flagging it made the checker fire on ordinary replies.
    // A quote counts only when its sentence carries a recall marker or a
    // past-speech verb (said / told / whispered / promised / asked).
    const PAST_SPEECH = ['said', 'told', 'whispered', 'promised', 'asked', 'swore', 'mentioned'];
    const quotePatterns = [/['\u2018]([^'\u2019\n]{15,}?)['\u2019]/g, /"([^"\n]{15,}?)"/g, /[\u201C]([^"\u201C\u201D\n]{15,}?)[\u201D]/g];
    for (const pat of quotePatterns) {
        let m;
        while ((m = pat.exec(reply)) !== null) {
            const spanStart = m[1].trimStart().charAt(0);
            if (/[a-z]/.test(spanStart) && /[.!?]\s+[a-z]/.test(m[1])) continue;
            const sentStart = Math.max(reply.lastIndexOf('.', m.index), reply.lastIndexOf('!', m.index), reply.lastIndexOf('?', m.index), reply.lastIndexOf('\n', m.index)) + 1;
            const sent = reply.slice(sentStart, m.index).toLowerCase();
            if (!RECALL.some(r => sent.includes(r)) && !PAST_SPEECH.some(v => sent.includes(v))) continue;
            const qw = contentWords(m[1]);
            if (qw.length >= 4) {
                const present = qw.filter(w => allowedVocab.has(w)).length;
                if (present / qw.length < 0.5) {
                    flags.push(`quoted span not in sources: '${m[1].slice(0, 60)}...'`);
                }
            }
        }
    }

    for (const s of String(reply).replace(/\n/g, ' ').split(/[.!?]+["'\u2019\u201D)]*\s+/)) {
        const sl = s.toLowerCase();
        if (RECALL.some(marker => sl.includes(marker))) {
            const cw = contentWords(s);
            if (cw.length) {
                const present = cw.filter(w => allowedVocab.has(w)).length;
                if (present / cw.length < 0.45) {
                    flags.push(`recall sentence mostly unsupported (${present}/${cw.length} words in sources): '${s.slice(0, 80)}...'`);
                }
            }
        }
    }

    // v1.1 continuity checks
    flags.push(...checkWardrobe(allowedText, reply));
    flags.push(...checkThanks(allowedText, reply));
    flags.push(...checkRelationships(allowedText, reply));
    flags.push(...checkBodyClash(cardText ?? allowedText, reply));
    flags.push(...checkInventedObjects(allowedText, reply));

    return [...new Set(flags)];
}

export { checkWardrobe, checkThanks, checkRelationships, checkBodyClash, checkInventedObjects };
