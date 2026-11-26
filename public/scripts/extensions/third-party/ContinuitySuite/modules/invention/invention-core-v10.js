// Invention Detector v1.0 — pure core logic (no SillyTavern imports, unit-testable).
// Deterministic continuity-invention check: does a reply or a scene note
// mention an object / person / deadline / location that was never
// established in the character card or the chat?
//
// The known case that motivated it (Abby, 2026-11-25): the scene notes
// invented a "forgotten towel on floor" / "dropped towel on the floor"
// that appears in NO chat message, and msg 1 invented Emily's "back by
// noon" note — a deadline the story now owes. The Grounding Checker
// already catches a FIXED list of objects (its OBJECTS list); this module
// generalises: a concrete-object lexicon + an interaction-verb catch-all
// for nouns outside the lexicon, invented deadlines, invented people
// (proper names + relationship words), and invented locations.
//
// Sources = character card (description / personality / scenario) +
// persona + every chat message BEFORE the checked text (active swipe
// only; flagged swipes are excluded by the caller, so an invention
// cannot launder itself into "established" just by sitting in history).
//
// Design rules, all deliberate:
//  - Word-level, not semantic: a word counts as established when it (or
//    its singular) appears in the sources. "Frosted glass shower door"
//    passes because glass + shower + door are all established — that is
//    a paraphrase, not an invention.
//  - Ambient nouns need no establishment: sun, air, floor, wall, door,
//    silence, light... a scene is allowed to have a floor.
//  - A room implies its fixtures: a bedroom implies a bed, a bathroom
//    implies a shower/sink/mirror — but NOT a towel. The bathroom does
//    not imply a towel: that is exactly the ghost-towel case, and
//    implying it would make the detector blind to the bug it exists for.
//  - Rooms of a house are ambient when the setting IS a house: a chat
//    set in a house may mention its kitchen or hallway without that
//    being an invention. A basement, garage, attic, pool or garden is
//    not ambient — it is a new location claim and must be established.
//  - An object is only flagged when it is REFERRED TO as a thing: with
//    a determiner/possessive ("the towel", "her phone"), with an
//    interaction verb ("drops the key", "picks up a book"), or listed
//    in a scene note's "Key objects" field. A bare verb use ("book a
//    table", "watch her") never flags.
//  - A deadline is flagged when its specific time token (noon,
//    midnight, tomorrow, a weekday, a clock time) is absent from the
//    sources; a relative duration ("in two hours") is flagged unless
//    that exact phrase is already in the sources.
//  - No model call. Ever. This is the fast local net; the Harsh Critic
//    is the semantic one.
//
// 1.0.10 (Track G, 2026-11-26) — false-positive fixes from Track D
// verification (see DESIGN.md "Fix 1.0.10"):
//  - checkPeople: sentence-initial words are never name candidates
//    (isNameCandidate: i === 0 excluded, apostrophe tokens excluded),
//    plus NOT_A_NAME gains the listed common words (Nothing, Panic,
//    Early, Dropped, ...) and interjections (Um, Mmmph). Worst case
//    fixed: the sanitiser no longer deletes a clean scene's Time line.
//    Accepted blind spot: an invented name appearing ONLY
//    sentence-initially is missed.
//  - checkObjects (b): bare 'hand'/'hands' removed from
//    INTERACTION_VERBS ('handed' kept) — the body-part noun collided
//    with the verb ("Her hands move" flagged 'move').
//  - checkObjects (b): an adjective/participle before the noun no
//    longer flags as the noun ("soaked clipboard" -> 'clipboard').
//    Guard: "bundle of wet clothes" still keeps 'bundle'.
//  - Scene sanitiser sources now include the user persona (Scene
//    Anchor's buildCardText) — "sweatpants on the floor" is no longer
//    removed when sweatpants is established only by the persona.

const STOP = new Set(('the a an and or but if then else when while of at by for with about into through after over between out ' +
    'against during without before under around among am is are was were be been being have has had having do does did doing ' +
    'would should could ought i you he she it we they them his her its our their this that these those as so than too ' +
    'very can will just now not no yes').split(' '));

// Nouns that need no establishment: weather, light, air, the bare
// architecture of a room. (A scene is allowed to have a floor.)
const AMBIENT = new Set(['sun', 'moon', 'star', 'sky', 'air', 'light', 'sunlight', 'moonlight', 'shadow', 'silence',
    'sound', 'noise', 'smell', 'scent', 'warmth', 'cold', 'heat', 'breeze', 'wind', 'rain', 'snow', 'floor',
    'ground', 'wall', 'ceiling', 'roof', 'window', 'door', 'stairs', 'step', 'room', 'house', 'home',
    'daylight', 'darkness', 'dark', 'dust', 'steam', 'outside', 'upstairs', 'downstairs', 'hallway']);

// Concrete nouns worth tracking. A noun outside this list is still
// caught by the interaction-verb catch-all below (checkObjectsCatchAll).
const OBJECTS = new Set(['towel', 'purse', 'handbag', 'wallet', 'phone', 'key', 'glasses', 'shoe', 'boot', 'heel',
    'backpack', 'umbrella', 'book', 'cup', 'mug', 'bottle', 'sandal', 'sunglasses', 'scarf', 'pencil', 'pen',
    'notebook', 'laptop', 'camera', 'knife', 'gun', 'rope', 'blanket', 'pillow', 'sheet', 'chair', 'couch',
    'sofa', 'table', 'lamp', 'candle', 'mirror', 'brush', 'comb', 'toothbrush', 'plate', 'bowl', 'fork',
    'spoon', 'pan', 'remote', 'magazine', 'newspaper', 'letter', 'envelope', 'box', 'bag', 'basket', 'vase',
    'picture', 'photo', 'frame', 'clock', 'watch', 'ring', 'necklace', 'earring', 'bracelet', 'hat', 'cap',
    'coat', 'jacket', 'glove', 'belt', 'tie', 'dress', 'skirt', 'shorts', 'pants', 'trousers', 'jeans',
    'shirt', 'blouse', 'sweater', 'hoodie', 'sock', 'underwear', 'bra', 'panties', 'bikini', 'swimsuit',
    'pajamas', 'robe', 'slipper', 'cigarette', 'lighter', 'ashtray', 'wine', 'glass', 'beer', 'drink',
    'snack', 'apple', 'car', 'bike', 'bicycle', 'motorcycle', 'truck', 'bus', 'train', 'plane', 'boat',
    'dog', 'cat', 'bird', 'horse', 'doll', 'toy', 'gift', 'present', 'flower', 'rose', 'note', 'paper',
    'tissue', 'bandage', 'medicine', 'pill', 'condom', 'vibrator', 'dildo']);

// Verbs that put a noun in someone's hands (or on the floor). With one
// of these, ANY concrete noun counts — this is the catch-all for nouns
// outside OBJECTS ("dropped wrench", "forgotten lunchbox").
// NOTE (1.0.10, Track G): bare 'hand'/'hands' are NOT here. The noun
// 'hand'/'hands' collides with the verb: "Her hands move" flagged
// 'move', "hands pump frantically" flagged 'pump', "her hand patting
// the empty air" flagged 'patting'. 'handed' stays — it is
// unambiguously a verb ("handed her the key"). Trade-off: "hands him
// a wrench" no longer flags via this rule (the determiner rule still
// catches "hands him the brass key" via "the brass key").
const INTERACTION_VERBS = ['drops', 'dropped', 'drop', 'picks up', 'picked up', 'pick up', 'holds', 'holding',
    'clutches', 'clutching', 'grabs', 'grabbed', 'grab', 'carries', 'carrying', 'handed',
    'sets down', 'set down', 'puts down', 'put down', 'leaves', 'left', 'forgotten', 'forgot', 'forget',
    'lying', 'lies', 'lay', 'throws', 'threw', 'throw', 'tosses', 'tossed', 'toss', 'pulls out', 'pulled out',
    'takes out', 'took out', 'reaches for', 'reached for', 'reach for', 'wears', 'wearing', 'puts on', 'put on'];
const DROP_VERBS = ['drops', 'dropped', 'drop', 'forgotten', 'forgot', 'forget', 'leaves', 'left', 'lying', 'lies', 'lay'];

// A room implies its fixtures — EXCEPT the towel. See the header: the
// bathroom does not imply a towel, or the ghost-towel case passes.
const ROOM_IMPLIES = {
    bedroom: ['bed', 'pillow', 'blanket', 'sheet', 'mattress', 'lamp', 'closet', 'dresser', 'nightstand'],
    bathroom: ['shower', 'bath', 'sink', 'mirror', 'toilet', 'tile', 'glass', 'faucet', 'ledge'],
    kitchen: ['counter', 'stove', 'fridge', 'refrigerator', 'sink', 'cabinet', 'table', 'chair', 'oven'],
    'living room': ['couch', 'sofa', 'chair', 'table', 'lamp', 'television', 'tv', 'rug', 'carpet', 'fireplace'],
    hallway: ['wall', 'door', 'floor', 'light'],
    house: ['door', 'window', 'wall', 'floor', 'stairs', 'room'],
    home: ['door', 'window', 'wall', 'floor', 'stairs', 'room'],
};
// Rooms of a house: ambient when the setting is a house/home/apartment.
const HOUSE_ROOMS = new Set(['kitchen', 'bathroom', 'bedroom', 'hallway', 'living room', 'dining room',
    'guest room', 'closet', 'laundry room']);
// Any other named place is a location claim and must be established.
const LOCATIONS = new Set(['basement', 'garage', 'attic', 'cellar', 'pantry', 'balcony', 'garden', 'yard', 'pool',
    'office', 'library', 'study', 'workshop', 'shed', 'driveway', 'street', 'park', 'beach', 'forest',
    'mountain', 'school', 'hospital', 'store', 'shop', 'restaurant', 'bar', 'club', 'church', 'station',
    'airport', 'hotel', 'motel', 'cabin', 'cottage', 'apartment', 'house', 'home', 'porch', 'deck', 'patio']);

const REL_GROUPS = [
    ['dad', 'father', 'daddy', 'papa'], ['mom', 'mother', 'mummy', 'mum', 'mama'],
    ['brother'], ['sister'], ['son'], ['daughter'], ['husband'], ['wife'],
    ['boyfriend'], ['girlfriend'], ['uncle'], ['aunt'], ['cousin'],
];

// Absolute time tokens: a deadline naming one of these is invented when
// the token is absent from the sources. (The deadline regex below lists
// them inline; this set documents the vocabulary.)
const WEEKDAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const MONTHS = new Set(['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
    'october', 'november', 'december']);
const TIME_WORDS = new Set(['noon', 'midnight', 'tomorrow', 'tonight', 'dawn', 'dusk', 'morning', 'evening',
    'afternoon', ...WEEKDAYS, ...MONTHS]);

// Words that are capitalised for reasons other than being a name:
// scene-note field labels, months/weekdays, titles, interjections,
// and common words that open sentences ("Early morning", "Nothing.",
// "Panic floods her system"). (1.0.10, Track G: these are never
// person names, at any position — a scene note's field label sits at
// i=0, so the word after it is i>=1 and the sentence-initial rule
// alone would not save it.)
const NOT_A_NAME = new Set(['i', 'the', 'a', 'an', 'and', 'but', 'or', 'if', 'when', 'while', 'then', 'so',
    'she', 'he', 'they', 'we', 'you', 'it', 'this', 'that', 'these', 'those', 'there', 'here', 'now',
    'oh', 'ah', 'hmm', 'well', 'yes', 'no', 'please', 'sorry', 'thank', 'thanks', 'good', 'bad',
    'morning', 'evening', 'night', 'today', 'tomorrow', 'yesterday', ...WEEKDAYS, ...MONTHS,
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
    'mr', 'mrs', 'ms', 'dr', 'miss', 'sir', 'madam', 'mom', 'dad',
    'nothing', 'panic', 'taking', 'your', 'yours', 'mister', 'despite', 'why', 'early', 'dropped',
    'um', 'umm', 'mmm', 'mmmph', 'uh', 'ugh', 'eh', 'huh', 'what', 'who',
    'location', 'present', 'character', 'key', 'activity', 'time', 'weather']);

// Sentence-initial adverbs: capitalised because they open the sentence,
// not because they are names ("Suddenly, the door opened").
const SENTENCE_STARTERS = new Set(['later', 'suddenly', 'finally', 'meanwhile', 'eventually', 'outside',
    'inside', 'slowly', 'quietly', 'softly', 'gently', 'afterwards', 'afterward', 'next', 'soon',
    'still', 'also', 'however', 'therefore', 'besides', 'furthermore', 'moreover', 'otherwise',
    'instead', 'earlier', 'gradually', 'upstairs', 'downstairs']);

// Adjectives / participles that describe an object in a scene note's
// "Key objects" list without being objects themselves ("open bathroom
// door", "forgotten towel on floor" — 'forgotten' is not the object).
const KEYOBJ_ADJ = new Set(['open', 'closed', 'shut', 'ajar', 'locked', 'unlocked', 'broken', 'old', 'new',
    'wooden', 'brass', 'golden', 'gold', 'silver', 'frosted', 'foggy', 'steamy', 'wet', 'damp', 'soaked', 'dry', 'clean',
    'dirty', 'small', 'large', 'little', 'big', 'tiny', 'huge', 'red', 'blue', 'green', 'black', 'white',
    'brown', 'pink', 'purple', 'yellow', 'grey', 'gray', 'leather', 'metal', 'iron', 'steel', 'plastic',
    'paper', 'soft', 'hard', 'forgotten', 'dropped', 'lying', 'left', 'lost', 'missing', 'discarded', 'abandoned']);

function norm(w) {
    let s = String(w).toLowerCase().replace(/'s$/, '').replace(/'$/, '');
    // Light singularisation: glasses -> glass, dresses -> dress,
    // shoes -> shoe. 'glass'/'dress' (ends ss) are left alone.
    if (s.length > 4 && s.endsWith('sses')) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith('ses')) s = s.slice(0, -2);
    else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us')) s = s.slice(0, -1);
    return s;
}

function words(text) {
    return String(text).toLowerCase().match(/[a-z']+/g) || [];
}

// Is a capitalised token a plausible person name? (1.0.10, Track G.)
// Sentence-initial words are capitalised because they open the
// sentence, not because they are names — "Early morning", "Nothing.",
// "Sunlight filters...", "Um, ...", "Mmmph." — so i === 0 is never a
// candidate (same rule as the Grounding Checker's properPhrases).
// Tokens with an apostrophe are contractions ("It's", "I'm", "I'll",
// "You're", "There's"), never names. Ambient nouns ("Sunlight") and
// the NOT_A_NAME common words are never names at any position.
// Shared by buildEstablished and checkPeople so the two agree.
// Accepted blind spot: an invented name that appears ONLY
// sentence-initially is missed; it is still caught when mentioned
// again mid-sentence or in a scene note's Present line (i >= 1).
function isNameCandidate(tok, i) {
    if (i === 0) return false;
    if (tok.length < 2 || !/^[A-Z]/.test(tok)) return false;
    if (tok.includes("'")) return false;
    const lower = tok.toLowerCase();
    if (NOT_A_NAME.has(lower)) return false;
    if (AMBIENT.has(norm(tok))) return false;
    return true;
}

// The established set for a body of source text: every word (normalised),
// the proper names in it, and which rooms are established (for implicits).
export function buildEstablished(sourceText) {
    const text = String(sourceText || '');
    const lower = text.toLowerCase();
    const vocab = new Set(words(text).map(norm));
    // Rooms present in the sources imply their fixtures.
    for (const [room, implied] of Object.entries(ROOM_IMPLIES)) {
        if (lower.includes(room)) for (const w of implied) vocab.add(w);
    }
    // Proper names: capitalised words that are not sentence-initial and
    // not generic capitalised words — see isNameCandidate. (Names ARE
    // the point here — a name that appears anywhere in the sources is
    // established.) Newlines are sentence boundaries too: scene notes
    // are line-structured, and a field label must not glue itself to
    // the names after it.
    const names = new Set();
    for (const s of text.split(/[.!?\n]+["'\u2019\u201D)]*\s*/)) {
        const toks = s.match(/[A-Za-z']+/g) || [];
        toks.forEach((tok, i) => {
            if (isNameCandidate(tok, i)) {
                names.add(norm(tok));
                vocab.add(norm(tok));
            }
        });
    }
    return { vocab, names, lower };
}

function hasWord(est, w) {
    return est.vocab.has(norm(w));
}

// --- individual checks (each returns flag strings) -------------------------

function checkObjects(est, text, { keyObjectsField = false } = {}) {
    const flags = [];
    const seen = new Set();
    const flag = (noun, dropped) => {
        const n = norm(noun);
        if (seen.has(n) || AMBIENT.has(n) || hasWord(est, n)) return;
        seen.add(n);
        flags.push(dropped
            ? `invented object: '${n}' (dropped/forgotten item) is not in the card or chat`
            : `invented object: '${n}' is not in the card or chat`);
    };
    const rep = String(text);
    // (a) Determiner / possessive + lexicon noun: "the towel", "her phone".
    // Also determiner + adjective + lexicon noun: "the brass key".
    const detRe = /\b(?:the|a|an|her|his|my|your|their|this|that|one|some)\s+([a-z]+)/gi;
    let m;
    while ((m = detRe.exec(rep)) !== null) {
        if (OBJECTS.has(norm(m[1]))) flag(m[1], false);
    }
    const detAdjRe = /\b(?:the|a|an|her|his|my|your|their|this|that)\s+([a-z]+)\s+([a-z]+)/gi;
    while ((m = detAdjRe.exec(rep)) !== null) {
        if (OBJECTS.has(norm(m[2]))) flag(m[2], false);
    }
    // (b) Interaction verb + [determiner] + noun: "drops the key",
    // "forgotten towel", "picks up a book". The noun need NOT be in the
    // lexicon — this is the catch-all for invented items of any kind.
    // One optional adjective may sit between determiner and noun
    // ("picks up the brass key" — the noun is 'key', not 'brass').
    for (const v of INTERACTION_VERBS) {
        const re = new RegExp(`\\b${v.replace(/ /g, '\\s+')}\\s+(?:the\\s+|a\\s+|an\\s+|her\\s+|his\\s+|my\\s+)?([a-z]+)(?:\\s+([a-z]+))?`, 'gi');
        while ((m = re.exec(rep)) !== null) {
            let noun = m[1];
            // The noun is the SECOND word when the first is an
            // adjective/participle ("clutches her soaked clipboard" —
            // the noun is 'clipboard', not 'soaked') or the second word
            // is a known object ("brass key"). Otherwise the first
            // word IS the noun — including compounds ("bundle of wet
            // clothes" keeps 'bundle': m[2] 'of' is STOP). (1.0.10,
            // Track G.) A first word that is itself a known object
            // ("drops the towel down") never yields to m[2].
            if (m[2] && m[2].length >= 3 && !STOP.has(norm(m[2])) && !OBJECTS.has(norm(m[1])) &&
                (KEYOBJ_ADJ.has(norm(m[1])) || /ed$|ing$|en$/.test(m[1]) || OBJECTS.has(norm(m[2])))) noun = m[2];
            if (noun.length < 3 || STOP.has(noun) || AMBIENT.has(noun)) continue;
            flag(noun, DROP_VERBS.includes(v.split(' ')[0]) || v === 'forgotten');
        }
    }
    // (c) "X on the floor / on the ground" — a dropped item with no verb.
    const floorRe = /\b([a-z]+)\s+on\s+the\s+(?:floor|ground)\b/gi;
    while ((m = floorRe.exec(rep)) !== null) {
        const noun = m[1];
        if (noun.length < 3 || STOP.has(noun) || AMBIENT.has(noun)) continue;
        flag(noun, true);
    }
    // (d) Scene-note "Key objects" field: a bare noun list, so any
    // lexicon word in it counts even without a determiner — and so does
    // any other concrete noun in it: the field lists objects, so an
    // unestablished content word there IS an object claim ("wrench").
    // Adjectives/participles ("open", "forgotten") are not objects.
    if (keyObjectsField) {
        for (const w of words(rep)) {
            const n = norm(w);
            if (OBJECTS.has(n)) { flag(w, false); continue; }
            if (n.length < 3 || STOP.has(n) || AMBIENT.has(n) || KEYOBJ_ADJ.has(n) || hasWord(est, n)) continue;
            flag(w, false);
        }
    }
    return flags;
}

function checkDeadlines(est, text, { timeField = false } = {}) {
    const flags = [];
    const rep = String(text);
    const seen = new Set();
    const flag = (phrase) => {
        const p = phrase.toLowerCase().replace(/\s+/g, ' ').trim();
        if (!p || seen.has(p)) return;
        seen.add(p);
        flags.push(`invented deadline: '${p}' is not in the card or chat`);
    };
    // Bare time words in a scene note's "Time & weather" field: the
    // field IS a time claim, so an unestablished time word there is an
    // invention ("Time & weather: midnight" with no midnight anywhere).
    // Ordinary prose is NOT checked this way — "in the morning" is
    // scene-setting, and only deadline phrases flag there.
    if (timeField) {
        for (const w of words(rep)) {
            const n = norm(w);
            if ((TIME_WORDS.has(n)) && !hasWord(est, n)) flag(n);
        }
    }
    // "back by noon", "by midnight", "before Friday", "until tomorrow".
    const absRe = /\b(?:back\s+by|by|before|until)\s+(noon|midnight|tomorrow|tonight|dawn|dusk|morning|evening|afternoon|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
    let m;
    while ((m = absRe.exec(rep)) !== null) {
        if (!hasWord(est, m[1])) flag(m[0]);
    }
    // Clock times: "at 3pm", "at 11:30", "by 6 pm".
    const clockRe = /\b(?:at|by|before|until)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/gi;
    while ((m = clockRe.exec(rep)) !== null) {
        const tok = m[1].replace(/\s+/g, '');
        if (!est.lower.includes(tok) && !est.lower.includes(m[1].toLowerCase())) flag(m[0]);
    }
    // Relative durations: "in two hours", "in an hour", "within a week".
    // Flagged unless that exact phrase is already in the sources — a
    // different duration is a different deadline even when the unit
    // ("hours") was mentioned before.
    const relRe = /\b(?:in|within)\s+(an?|one|two|three|four|five|six|\d+)\s+(hour|hours|minute|minutes|day|days|week|weeks)\b/gi;
    while ((m = relRe.exec(rep)) !== null) {
        if (!est.lower.includes(m[0].toLowerCase())) flag(m[0]);
    }
    return flags;
}

function checkPeople(est, text) {
    const flags = [];
    const rep = String(text);
    const lower = rep.toLowerCase();
    // (a) Proper names: capitalised runs, checked word by word — a run
    // is only an invention for the words in it that are NOT established
    // ("Present: John Doe, Abby" is a field label plus two known names,
    // not one invented person). Sentence-initial words never count
    // (isNameCandidate) — "Marcus walked in" is a known blind spot,
    // accepted in 1.0.10; a name mentioned again mid-sentence, or in
    // a scene note's Present line, is still caught. Newlines are
    // sentence boundaries: a scene note's field label must not glue
    // itself to the names on its line.
    const seen = new Set();
    for (const s of rep.split(/[.!?\n]+["'\u2019\u201D)]*\s*/)) {
        const toks = s.match(/[A-Za-z']+/g) || [];
        let run = [];
        const flush = () => {
            if (!run.length) return;
            let sub = [];
            const flushSub = () => {
                if (sub.length) {
                    const name = sub.join(' ');
                    if (!seen.has(name.toLowerCase())) {
                        seen.add(name.toLowerCase());
                        flags.push(`invented person: '${name}' is not in the card or chat`);
                    }
                    sub = [];
                }
            };
            for (const tok of run) {
                if (est.names.has(norm(tok)) || est.vocab.has(norm(tok))) flushSub();
                else sub.push(tok);
            }
            flushSub();
            run = [];
        };
        toks.forEach((tok, i) => {
            if (isNameCandidate(tok, i)) run.push(tok);
            else flush();
        });
        flush();
    }
    // (b) Relationship words with no matching word in the sources.
    for (const group of REL_GROUPS) {
        if (!group.some(w => hasWord(est, w))) {
            for (const w of group) {
                if (new RegExp(`\\b${w}\\b`, 'i').test(lower)) {
                    flags.push(`invented person: relationship '${w}' is not in the card or chat`);
                    break;
                }
            }
        }
    }
    return flags;
}

function checkLocations(est, text) {
    const flags = [];
    const lower = String(text).toLowerCase();
    const inHouse = /\b(house|home|apartment)\b/.test(est.lower);
    const seen = new Set();
    const flag = (loc) => {
        const l = loc.toLowerCase();
        if (seen.has(l)) return;
        // A multi-word location is established only when ALL its words are.
        if (l.split(' ').every(w => hasWord(est, w))) return;
        seen.add(l);
        flags.push(`invented location: '${l}' is not in the card or chat`);
    };
    // Multi-word locations first ("living room", "dining room").
    for (const loc of [...HOUSE_ROOMS, ...LOCATIONS]) {
        if (!loc.includes(' ')) continue;
        if (!lower.includes(loc)) continue;
        if (inHouse && HOUSE_ROOMS.has(loc)) continue;
        flag(loc);
    }
    for (const w of words(text)) {
        const n = norm(w);
        if (HOUSE_ROOMS.has(n) || LOCATIONS.has(n)) {
            if (inHouse && HOUSE_ROOMS.has(n)) continue;
            if (n === 'house' || n === 'home' || n === 'apartment') continue;
            if (hasWord(est, n)) continue;
            flag(n);
        }
    }
    return flags;
}

// --- main entry --------------------------------------------------------------

// Check one text (a reply, or one scene-note field) against the sources.
// Returns a deduped list of flag strings. `keyObjectsField` turns on
// the bare-noun-list rule for a scene note's "Key objects" field.
export function checkInventions(allowedText, text, opts = {}) {
    const est = buildEstablished(allowedText);
    const flags = [];
    flags.push(...checkObjects(est, text, opts));
    flags.push(...checkDeadlines(est, text));
    flags.push(...checkPeople(est, text));
    flags.push(...checkLocations(est, text));
    return [...new Set(flags)];
}

// --- scene-note sanitiser (the blocking path) -------------------------------

const SCENE_FIELDS = ['Location', 'Present', 'Character state', 'Key objects', 'Activity', 'Time & weather'];

// Remove invented items from a derived scene note, using ONLY the chat
// transcript (+ card) as sources — never the previous scene, or an
// invention already in the scene would launder itself as established.
// Returns { text, blocked, changed }:
//   text — the scene with invented fragments removed ('' when nothing
//     survives: the caller treats that as a failed derivation and keeps
//     the previous scene, exactly as it does for a rejected extraction).
//   blocked — the flag strings for what was removed.
//   changed — whether anything was removed.
export function sanitizeSceneText(sceneText, allowedText, opts = {}) {
    const est = buildEstablished(allowedText);
    const blocked = [];
    const lines = String(sceneText || '').split('\n');
    const kept = [];
    for (const line of lines) {
        const fm = line.match(/^([A-Za-z &]+):\s*(.*)$/);
        if (!fm || !SCENE_FIELDS.includes(fm[1])) {
            // Not a scene field line (header, blank): keep as-is.
            kept.push(line);
            continue;
        }
        const field = fm[1];
        const value = fm[2];
        const fieldOpts = field === 'Key objects' ? { keyObjectsField: true } : {};
        const dlOpts = field === 'Time & weather' ? { timeField: true } : {};
        // People / deadlines / locations are checked against the FULL
        // line, label included: a field value is not a sentence, so
        // its first word is not sentence-initial — "Present: Marcus"
        // has Marcus at i=1, and the label words themselves are all
        // in NOT_A_NAME or lowercase, so they can never flag. (1.0.10,
        // Track G: without this, the i===0 rule would let a bare
        // "Present: Marcus" line survive the sanitiser.) Objects are
        // checked against the bare value only: the "Key objects"
        // label contains 'key', an OBJECTS word the bare-noun-list
        // rule would flag.
        const lineText = `${field}: ${value}`;
        const flags = [...checkObjects(est, value, fieldOpts),
            ...checkDeadlines(est, lineText, dlOpts),
            ...checkPeople(est, lineText),
            ...checkLocations(est, lineText)];
        if (!flags.length) {
            kept.push(line);
            continue;
        }
        blocked.push(...flags);
        let cleaned;
        if (field === 'Key objects') {
            // A comma list: drop just the invented items.
            cleaned = value.split(/[,;]/)
                .map(s => s.trim())
                .filter(s => {
                    if (!s) return false;
                    const f = [...checkObjects(est, s, { keyObjectsField: true }),
                        ...checkPeople(est, `${field}: ${s}`), ...checkLocations(est, s)];
                    return !f.length;
                })
                .join(', ');
        } else {
            // Prose: drop the sentences naming an invented thing.
            cleaned = value.split(/(?<=[.!?])\s+/)
                .filter(s => {
                    if (!s.trim()) return false;
                    const f = [...checkObjects(est, s), ...checkDeadlines(est, `${field}: ${s}`, dlOpts),
                        ...checkPeople(est, `${field}: ${s}`), ...checkLocations(est, s)];
                    return !f.length;
                })
                .join(' ');
        }
        if (cleaned.trim()) kept.push(`${field}: ${cleaned.trim()}`);
        // An emptied field is dropped entirely — a scene with no Key
        // objects line is honest; one inventing a towel is not.
    }
    const text = kept.join('\n').trim();
    // A scene that lost every field line is not a scene.
    const hasField = SCENE_FIELDS.some(f => new RegExp(`^${f}:`, 'm').test(text));
    return { text: hasField ? text : '', blocked: [...new Set(blocked)], changed: blocked.length > 0 };
}

export { checkObjects, checkDeadlines, checkPeople, checkLocations, AMBIENT, OBJECTS, LOCATIONS };
