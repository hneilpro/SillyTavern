import { getContext, saveMetadataDebounced } from '../../../../../extensions.js';
import { eventSource, event_types, generateRaw, chat_metadata } from '../../../../../../script.js';
// ?v=1.0.11: cache-bust — ST loads extension JS with no cache-buster,
// so a stale cached copy of this core file could survive a deploy.
import { normalizeSettings, planReview, buildCriticPrompt, criticSystemPrompt, parseReview, normalizeReview, isTracked, reviewKey, parseCache, getCachedReview, putCachedReview, targetLabels } from './critic-core-v15.js?v=1.0.11';
// v1.5.4: esc / setStatus and the two waits now come from the shared
// helpers (public/scripts/extensions/ext-utils-v100.js) instead of
// local copies — same behaviour, one copy for all modules.
import { esc, makeSetStatus, waitForGenerationIdle as sharedWaitForGenerationIdle, waitForAutoFormat as sharedWaitForAutoFormat } from '../../../../ext-utils-v100.js';

// Harsh Critic v1.3 (the user's request): a left-docked panel that, when
// enabled, auto-reviews the latest 2 assistant replies after each new
// reply and delivers a harsh critique in four sections:
//   1. PLOT HOLES — hard contradictions / continuity breaks vs canon
//   2. MOVEMENT   — blocking breaks: teleports, lost support, bad geometry
//   3. OBJECTS    — object continuity: appears / vanishes / state flips
//   4. WARNINGS   — everything else: voice drift, weak writing, risks
// The review runs one quiet generateRaw pass (same model as the chat),
// judged against the 12 messages before the targets as ground truth.
// The critic first builds a movement tracker (position / posture /
// support per character) and an object tracker (place / holder / state
// per object) from that context, then checks the targets against them.
// v1.1 per-swipe saves: every review is cached per chat under a key that
// fingerprints the exact context + target swipe combination + harshness.
// Flipping through swipes re-shows that swipe's saved critique instantly
// with NO model call; a generation only runs for a swipe combination
// that has never been reviewed. "Review now" is the one manual override
// that forces a fresh pass for the current view. Tracking is re-derived
// from scratch inside each review — there is no persistent tracker
// state for a swipe or an edit to corrupt; an edit changes the key,
// which generates one fresh tracked review for the edited view. The v3
// key namespace means pre-tracking saves are never hit again and prune
// out at the cap. Design: DESIGN.md.
// v1.4 (the user's ask — wait for Auto Format): arrival-driven reviews
// (new reply, swipe misses, and the edit events an auto format write
// itself produces) now wait for AutoFormatter's settled signal
// before the plan/key are computed, when — and only when — Auto
// Quick Format will actually run (shared extensionSettings say
// AutoFormatter is enabled and its auto box is on; the decision is
// autoFormatWillRun in the shared helpers). The wait is capped at 120s
// and always falls through to a normal review, so it can never
// deadlock; with Auto Quick Format off or AutoFormatter absent,
// reviews run exactly as in v1.3, with no added delay. Net effect
// per reply: ONE review, of the final formatted text, instead of
// one of the raw reply plus a second after the format edit changed
// the key. scheduleReview also coalesces a burst of events into
// one pending review instead of one 700ms timer per event.
// v1.5 (the user's ask — streaming safety): every review first waits
// for any in-progress generation to finish (waitForGenerationIdle,
// below), so a review only ever judges a complete message — with
// streaming on, a trigger landing mid-generation no longer plans
// on the partial reply and then re-runs at the end. Idle = zero
// delay, so non-streaming behaviour is unchanged.

const EXT_ID = 'harshCritic';
const META = {
    review: 'harsh_critic_review', // legacy/display pointer: last shown review JSON
    key: 'harsh_critic_key',
    reviews: 'harsh_critic_reviews', // map: reviewKey -> review (per-swipe saves)
};
let initialized = false;
let running = false;
let dirty = false;
let lastKey = '';

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = normalizeSettings({});
    }
    return ctx.extensionSettings[EXT_ID];
}

function saveSettings() {
    getContext().saveSettingsDebounced();
}

const setStatus = makeSetStatus('#hc_status', '#hc_panel_status');

function hasChat() {
    const ctx = getContext();
    return ctx.characterId !== undefined || !!ctx.groupId;
}

// (esc now lives in the shared helpers — see the import above.)

function reviewsCache() {
    return parseCache(chat_metadata[META.reviews]);
}

function currentPlanKey() {
    const ctx = getContext();
    if (!hasChat() || !Array.isArray(ctx.chat)) return { plan: null, key: '' };
    const plan = planReview(ctx.chat);
    if (!plan) return { plan: null, key: '' };
    return { plan, key: reviewKey(ctx.chatId, plan, getSettings().harshness) };
}

// The review to display for the CURRENT view: the per-swipe cache entry
// for this exact swipe combination when one exists, else the last shown
// review (legacy fallback so a chat reviewed under v1 still shows it).
function storedReview() {
    const { key } = currentPlanKey();
    if (key) {
        const hit = getCachedReview(reviewsCache(), key);
        if (hit) return hit;
        // v1.5.1 fix: the legacy fallback used to show the last shown
        // review for ANY cache miss — a different swipe view's
        // critique (possibly different harshness) presented as the
        // current view's. Only fall back when the legacy pointer is
        // recorded against THIS view's key.
        if (chat_metadata[META.key] !== key) return null;
    }
    try {
        const raw = chat_metadata[META.review];
        if (!raw) return null;
        const r = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return normalizeReview(r);
    } catch (e) { return null; }
}

// If the current swipe combination already has a saved critique, show it
// immediately (no debounce, no model call). Returns true on a cache hit.
function tryShowCached(reason) {
    const { key } = currentPlanKey();
    if (!key) return false;
    const hit = getCachedReview(reviewsCache(), key);
    if (!hit) return false;
    lastKey = key;
    chat_metadata[META.review] = JSON.stringify(hit);
    chat_metadata[META.key] = key;
    saveMetadataDebounced();
    renderReview();
    setStatus(`Saved critique for this swipe — shown without regenerating (${reason}).`);
    return true;
}

function persistReview(key, review) {
    const cache = putCachedReview(reviewsCache(), key, review);
    chat_metadata[META.reviews] = JSON.stringify(cache);
    chat_metadata[META.review] = JSON.stringify(review);
    chat_metadata[META.key] = key;
    saveMetadataDebounced();
    return Object.keys(cache).length;
}

// Panel visibility is the enabled flag AND a view-only hidden flag:
// 1.0.6 — Show/hide is a view choice, it never disables the module.
// 1.0.5's Show/hide button called setEnabled(), so the first click hid
// the panel AND flipped the module from Loaded to Off. panelHidden is
// session-only (not a setting): reloads show the panel again when the
// module is enabled.
let panelHidden = false;
function syncPanelVisibility() {
    const panel = document.querySelector('#harshCriticPanel');
    if (!panel) return;
    const show = !!getSettings().enabled && !panelHidden;
    panel.style.display = show ? 'flex' : 'none';
    if (show) renderReview();
    const btn = document.querySelector('#hc_open_panel');
    if (btn) btn.textContent = !getSettings().enabled ? 'Show / hide panel' : (panelHidden ? 'Show panel' : 'Hide panel');
}

function renderReview() {
    const plotEl = document.querySelector('#hc_plot_list');
    const moveEl = document.querySelector('#hc_move_list');
    const objEl = document.querySelector('#hc_obj_list');
    const warnEl = document.querySelector('#hc_warn_list');
    const metaEl = document.querySelector('#hc_reviewed');
    if (!plotEl || !warnEl) return;
    const r = storedReview();
    const renderList = (el, items) => {
        if (!el) return;
        el.innerHTML = items && items.length
            ? items.map(i => `<li>${esc(i)}</li>`).join('')
            : '<li class="hc_none">None found — for now.</li>';
    };
    const renderTracked = (el, items) => {
        if (!el) return;
        if (!Array.isArray(items)) {
            el.innerHTML = '<li class="hc_none">Not tracked in this saved review (older save) — “Review now (force fresh)” regenerates with movement + object tracking.</li>';
            return;
        }
        renderList(el, items);
    };
    if (!r) {
        plotEl.innerHTML = '<li class="hc_none">No review yet — waiting for the next reply.</li>';
        if (moveEl) moveEl.innerHTML = '<li class="hc_none">No review yet.</li>';
        if (objEl) objEl.innerHTML = '<li class="hc_none">No review yet.</li>';
        warnEl.innerHTML = '<li class="hc_none">No review yet.</li>';
        if (metaEl) metaEl.textContent = hasChat() ? 'Not reviewed yet.' : 'Open a chat to start reviewing.';
        // v1.5.2 fix: the header badge (#hc_counts) was only ever
        // written in the reviewed branch below — the no-review
        // branch returned without clearing it, so a fresh chat kept
        // displaying the PREVIOUS chat's counts ("7 movement ·
        // 7 objects") above four "No review yet" sections. Verified
        // live twice (pre- and post- the CHAT_CHANGED re-render fix:
        // the sections cleared, the badge did not).
        const countEl0 = document.querySelector('#hc_counts');
        if (countEl0) countEl0.textContent = '';
        return;
    }
    renderList(plotEl, r.plotHoles);
    renderTracked(moveEl, r.movement);
    renderTracked(objEl, r.objects);
    renderList(warnEl, r.warnings);
    const tracked = isTracked(r);
    if (metaEl) {
        const when = r.at ? new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const saved = Object.keys(reviewsCache()).length;
        metaEl.textContent = `Reviewed replies ${r.labels || ''}${when ? ` · ${when}` : ''} — ${r.plotHoles.length} plot hole(s)${tracked ? `, ${r.movement.length} movement, ${r.objects.length} object(s)` : ' (pre-tracking save)'}, ${r.warnings.length} warning(s).${saved ? ` ${saved} saved review(s) in this chat.` : ''}`;
    }
    const countEl = document.querySelector('#hc_counts');
    if (countEl) {
        const total = r.plotHoles.length + (tracked ? r.movement.length + r.objects.length : 0);
        countEl.textContent = total ? `⚠ ${r.plotHoles.length} plot · ${tracked ? r.movement.length : '–'} movement · ${tracked ? r.objects.length : '–'} objects` : 'No breaks found';
    }
}

// v1.4/v1.5 waits (AutoFormatter settle + generation idle) now live in
// the shared helpers (ext-utils-v100.js) — sharedWaitForAutoFormat /
// sharedWaitForGenerationIdle, called from runReview below.

async function runReview(reason, { manual = false, waitForAuto = false } = {}) {
    const s = getSettings();
    if (!s.enabled) return;
    // v1.5: wait for any in-progress generation to complete first,
    // so the plan and its key always cover the FULL reply.
    // (Shared helper — see the pointer comment above runReview.)
    await sharedWaitForGenerationIdle({ eventSource, eventTypes: event_types, setStatus, label: 'Harsh Critic' });
    if (!getSettings().enabled) return;
    if (!s.auto && !manual) {
        // Auto off: flipping swipes should still swap to a saved critique.
        tryShowCached(reason);
        return;
    }
    // v1.4: an arrival-driven review judges the FINAL text — wait for
    // Auto Quick Format (when it will run) BEFORE the plan and its
    // key are computed, so one review covers the reply. The context
    // is re-read after the wait (see ctx below) for the same reason.
    if (!manual && waitForAuto) {
        let afSettings;
        try { afSettings = getContext().extensionSettings?.autoFormatter; } catch (e) { afSettings = undefined; }
        await sharedWaitForAutoFormat({ autoFormatterSettings: afSettings, autoFormatApi: (typeof window !== 'undefined' ? window.AutoFormatter : undefined), setStatus, label: 'Harsh Critic' });
    }
    const ctx = getContext();
    if (!hasChat() || !Array.isArray(ctx.chat)) return;
    const plan = planReview(ctx.chat);
    if (!plan) { setStatus('Nothing to review yet — no character reply in this chat.'); return; }
    const key = reviewKey(ctx.chatId, plan, s.harshness);
    // Per-swipe save: this exact swipe combination was reviewed before —
    // show the saved critique, never regenerate. Only a manual
    // "Review now" click bypasses the cache.
    if (!manual && tryShowCached(reason)) return;
    if (!manual && key === lastKey) return;
    if (running) { dirty = true; return; }
    running = true;
    try {
        setStatus('Reviewing the latest replies… (new swipe — generating)');
        const raw = await generateRaw({
            prompt: buildCriticPrompt(plan, s.harshness),
            systemPrompt: criticSystemPrompt(s.harshness),
            responseLength: 1000,
        });
        // v1.5.1 fix: mid-flight view guard (SceneAnchor has had one;
        // HarshCritic did not). If the user swiped, edited, or
        // switched chats while the model was reviewing, this result
        // belongs to a view that is no longer current — persisting
        // it would write it into the NOW-current chat's metadata
        // under the old chat's key and render it in the wrong chat.
        // Drop it; the follow-up pass reviews the current view.
        {
            const now = currentPlanKey();
            if (!now.key || now.key !== key) {
                dirty = true;
                setStatus('The view changed while reviewing — that review was discarded, the current view will be reviewed instead.');
                return;
            }
        }
        const parsed = parseReview(raw);
        if (!parsed) {
            console.warn('[HarshCritic] unparseable review, keeping previous. Raw:', raw);
            setStatus('Review failed (unparseable) — previous critique kept.');
            return;
        }
        const savedCount = persistReview(key, { ...parsed, labels: targetLabels(plan), at: Date.now() });
        lastKey = key;
        renderReview();
        setStatus(`Reviewed (${reason}): ${parsed.plotHoles.length} plot hole(s), ${(parsed.movement || []).length} movement, ${(parsed.objects || []).length} object(s), ${parsed.warnings.length} warning(s). Saved (${savedCount} in this chat).`);
        console.log('[HarshCritic] review done:', parsed);
    } catch (e) {
        console.error('[HarshCritic] review failed', e);
        setStatus('Review failed — previous critique kept.');
    } finally {
        running = false;
        if (dirty) { dirty = false; setTimeout(() => runReview('follow-up'), 500); }
    }
}

// v1.4: coalesced scheduling — a burst of events (a reply lands, the
// auto format edits it, a swipe fires) used to arm one 700ms timer
// EACH, waking runReview repeatedly for the guards to absorb. Now a
// burst shares one timer; the wait flag merges, and the latest
// reason wins.
let reviewTimer = null;
let queuedReview = null;
function scheduleReview(reason, opts = {}) {
    if (queuedReview) {
        queuedReview.reason = reason;
        queuedReview.opts = { waitForAuto: !!(queuedReview.opts.waitForAuto || opts.waitForAuto) };
    } else {
        queuedReview = { reason, opts: { waitForAuto: !!opts.waitForAuto } };
    }
    if (reviewTimer) return;
    reviewTimer = setTimeout(() => {
        reviewTimer = null;
        const q = queuedReview;
        queuedReview = null;
        runReview(q.reason, q.opts);
    }, 700);
}

// ---------- Left panel ----------

function buildPanel() {
    if (document.querySelector('#harshCriticPanel')) return;
    const html = `
    <div id="harshCriticPanel" class="drawer-content flexGap5">
        <div class="panelControlBar flex-container alignItemsBaseline">
            <div class="fa-fw fa-solid fa-grip drag-grabber"></div>
            <div class="inline-drawer-maximize">
                <i class="floating_panel_maximize fa-fw fa-solid fa-window-maximize"></i>
            </div>
            <div id="hc_panel_close" class="fa-fw fa-solid fa-circle-xmark floating_panel_close" title="Disable / hide"></div>
        </div>
        <div class="hc_title">
            <i class="fa-solid fa-gavel"></i><b>Harsh Critic</b>
            <small id="hc_counts"></small>
        </div>
        <small>Auto-reviews the <b>latest 2 replies</b> against the chat so far — including a <b>movement tracker</b> (position / posture / support per character) and an <b>object tracker</b> (place / holder / state per object) built from the context and checked against the replies. No praise, no softening. Each swipe combination gets its <b>own saved critique</b> — flipping back to a reviewed swipe shows its save instantly, no regeneration. Only a brand-new swipe generates.</small>
        <small id="hc_reviewed">Not reviewed yet.</small>
        <div class="hc_section hc_plot">
            <b class="hc_plot_title">1 · PLOT HOLES</b>
            <ul id="hc_plot_list"><li class="hc_none">No review yet.</li></ul>
        </div>
        <div class="hc_section hc_move">
            <b class="hc_move_title">2 · MOVEMENT</b>
            <ul id="hc_move_list"><li class="hc_none">No review yet.</li></ul>
        </div>
        <div class="hc_section hc_obj">
            <b class="hc_obj_title">3 · OBJECTS</b>
            <ul id="hc_obj_list"><li class="hc_none">No review yet.</li></ul>
        </div>
        <div class="hc_section hc_warn">
            <b class="hc_warn_title">4 · WARNINGS</b>
            <ul id="hc_warn_list"><li class="hc_none">No review yet.</li></ul>
        </div>
        <label class="checkbox_label" for="hc_auto">
            <input type="checkbox" id="hc_auto">
            <span>Auto-review after each reply</span>
        </label>
        <div class="flex-container alignItemsCenter flexGap5">
            <label for="hc_harshness"><small>Harshness</small></label>
            <select id="hc_harshness" class="text_pole widthNatural">
                <option value="harsh">Harsh</option>
                <option value="brutal">Brutal</option>
            </select>
        </div>
        <div class="hc_actions">
            <button id="hc_review_now" class="menu_button" type="button">Review now (force fresh)</button>
            <button id="hc_clear" class="menu_button" type="button">Clear</button>
        </div>
        <small id="hc_panel_status">Idle.</small>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    const s = getSettings();
    const auto = document.querySelector('#hc_auto');
    if (auto) auto.checked = !!s.auto;
    const harsh = document.querySelector('#hc_harshness');
    if (harsh) harsh.value = s.harshness;

    $('#hc_auto').on('change', function () {
        getSettings().auto = !!$(this).prop('checked');
        saveSettings();
        setStatus(getSettings().auto ? 'Auto-review ON.' : 'Auto-review OFF — use Review now.');
        if (getSettings().auto) scheduleReview('auto re-enabled');
    });
    $('#hc_harshness').on('change', function () {
        getSettings().harshness = $(this).val() === 'brutal' ? 'brutal' : 'harsh';
        saveSettings();
        setStatus(`Harshness: ${getSettings().harshness}. Checking saved critiques…`);
        // Harshness is part of the cache key: a level reviewed before is
        // restored from its save, a new level generates exactly once.
        if (!tryShowCached('harshness changed')) scheduleReview('harshness changed');
    });
    $('#hc_review_now').on('click', () => runReview('manual', { manual: true }));
    $('#hc_clear').on('click', () => {
        delete chat_metadata[META.review];
        delete chat_metadata[META.key];
        delete chat_metadata[META.reviews];
        saveMetadataDebounced();
        lastKey = '';
        renderReview();
        setStatus('All saved critiques for this chat cleared.');
    });
    // The X disables the extension (that is what "when enabled it has a
    // window" implies in reverse); re-enable from Extensions settings
    // or the wand menu.
    $('#hc_panel_close').on('click', () => {
        getSettings().enabled = false;
        saveSettings();
        const cb = document.querySelector('#hc_enabled');
        if (cb) cb.checked = false;
        syncPanelVisibility();
    });

    const menu = document.querySelector('#extensionsMenu');
    if (menu && !document.querySelector('#hc_wand_container')) {
        menu.insertAdjacentHTML('beforeend', `
        <div id="hc_wand_container" class="extension_container">
            <div id="hc_wand_item" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
                <i class="fa-solid fa-gavel"></i><span>Harsh Critic</span>
            </div>
        </div>`);
        $('#hc_wand_item').on('click', () => {
            const now = !getSettings().enabled;
            getSettings().enabled = now;
            saveSettings();
            const cb = document.querySelector('#hc_enabled');
            if (cb) cb.checked = now;
            syncPanelVisibility();
            if (now) scheduleReview('enabled from wand');
        });
    }
}

// ---------- Settings drawer ----------

// 1.0.5: the suite owns the only drawer row for this tool (one line:
// toggle + status). When `host` is given, render only the controls
// into it — no separate drawer block, no enabled checkbox (the suite
// row toggle drives setEnabled), no explanation paragraphs (those live
// in the suite's help pop-up). Without `host`, keep the old standalone
// rendering as a fallback.
function buildSettingsUi(host) {
    const s = getSettings();
    if (host) {
        const html = `
                <label class="checkbox_label" for="hc_auto_settings">
                    <input type="checkbox" id="hc_auto_settings" ${s.auto ? 'checked' : ''}>
                    <span>Auto-review after each reply</span>
                </label>
                <div class="flex-container alignItemsCenter">
                    <button id="hc_open_panel" class="menu_button" type="button">Show / hide panel</button>
                    <button id="hc_review_now_settings" class="menu_button" type="button">Review now</button>
                </div>
                <small id="hc_status">Idle.</small>`;
        $(host).append(html);
        $('#hc_auto_settings').on('change', function () {
            getSettings().auto = !!$(this).prop('checked');
            saveSettings();
            const panelCb = document.querySelector('#hc_auto');
            if (panelCb) panelCb.checked = getSettings().auto;
        });
        $('#hc_open_panel').on('click', () => {
            // 1.0.6: Show/hide only flips panel visibility. It must
            // never touch the module's enabled flag or the suite row
            // toggle — 1.0.5 called setEnabled(!isEnabled()) here and
            // then dispatched a change on the row toggle, so one click
            // hid the panel AND turned the module Off.
            panelHidden = !panelHidden;
            syncPanelVisibility();
        });
        $('#hc_review_now_settings').on('click', () => runReview('manual', { manual: true }));
        return;
    }
    if (document.querySelector('#harsh_critic_settings')) return;
    const html = `
    <div id="harsh_critic_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Harsh Critic</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="hc_enabled">
                    <input type="checkbox" id="hc_enabled" ${s.enabled ? 'checked' : ''}>
                    <span>Enabled — show the critic panel on the left and auto-review</span>
                </label>
                <label class="checkbox_label" for="hc_auto_settings">
                    <input type="checkbox" id="hc_auto_settings" ${s.auto ? 'checked' : ''}>
                    <span>Auto-review after each reply</span>
                </label>
                <div class="flex-container alignItemsCenter">
                    <button id="hc_open_panel" class="menu_button" type="button">Show / hide panel</button>
                    <button id="hc_review_now_settings" class="menu_button" type="button">Review now</button>
                </div>
                <small id="hc_status">Idle.</small>
                <br>
                <small>When enabled, a panel docks on the <b>left</b> and after each reply one quiet pass harshly reviews the <b>latest 2 character replies</b> against the previous ~12 messages as canon. The critic first builds a <b>movement tracker</b> (where each character is, posture, what supports them) and an <b>object tracker</b> (where each object is, who holds it, its state) from the context, then checks the replies against them. Sections: 1 <b>plot holes</b> (hard contradictions), 2 <b>movement</b> (teleports, lost support, impossible geometry), 3 <b>objects</b> (appears / vanishes / state flips), 4 <b>warnings</b> (voice drift, weak writing, risks). Reviews are <b>saved per swipe combination</b> (up to 40 per chat): flipping through swipes re-shows each swipe's own tracked critique with no new model call — a call only runs for a swipe combination never reviewed before, plus when you force one with Review now. An edit changes the combination, so it generates one fresh review for the edited view; undoing the edit restores the original save. When Auto Formatter's Auto Quick Format is on, a review waits for the format to finish first, so it judges the final text and runs once per reply; with it off, reviews run immediately as before. Note: the panel shares the left gutter with the Author's Note panel — they will overlap if both are open.</small><br><small>Full off (don't load at all): Extensions → Manage extensions (top right) → toggle off → reload page.</small>
            </div>
        </div>
    </div>`;
    const hcTarget = document.querySelector('#extensions_settings2') ? '#extensions_settings2' : '#extensions_settings';
    $(hcTarget).append(html);
    $('#hc_enabled').on('change', function () {
        setEnabled(!!$(this).prop('checked'));
    });
    $('#hc_auto_settings').on('change', function () {
        getSettings().auto = !!$(this).prop('checked');
        saveSettings();
        const panelCb = document.querySelector('#hc_auto');
        if (panelCb) panelCb.checked = getSettings().auto;
    });
    $('#hc_open_panel').on('click', () => {
        // 1.0.6: same as the host branch — Show/hide only flips panel
        // visibility, never the enabled flag.
        panelHidden = !panelHidden;
        syncPanelVisibility();
    });
    $('#hc_review_now_settings').on('click', () => runReview('manual', { manual: true }));
}

export function isEnabled() { return !!getSettings().enabled; }

export function setEnabled(v) {
    getSettings().enabled = !!v;
    saveSettings();
    syncPanelVisibility();
    if (getSettings().enabled) scheduleReview('enabled');
}

export async function init(host) {
    if (initialized) return;
    initialized = true;
    // Coerce any junk persisted settings into the valid shape.
    const ctx = getContext();
    ctx.extensionSettings[EXT_ID] = normalizeSettings(ctx.extensionSettings[EXT_ID]);
    buildSettingsUi(host);
    buildPanel();
    syncPanelVisibility();
    renderReview();

    eventSource.on(event_types.MESSAGE_RECEIVED, () => scheduleReview('new reply', { waitForAuto: true }));
    eventSource.on(event_types.CHAT_CHANGED, () => {
        lastKey = '';
        // v1.5.1 fix: re-render for the NEW chat immediately. Without
        // this, the panel (including the header badge counts) kept
        // showing the PREVIOUS chat's review until a new review
        // completed — and when reviews were off for the new chat,
        // forever. Verified live: a fresh test chat's badge showed
        // the canon chat's "7 movement · 7 objects" counts.
        renderReview();
        // Restore this chat's saved critique for the current swipes
        // instantly if one exists; only schedule a pass for a miss.
        if (!tryShowCached('chat opened')) scheduleReview('chat opened');
    });
    // Swipe flips: show the saved critique for that swipe combination
    // immediately when there is one — generation happens ONLY for a
    // swipe combination never reviewed before (handled in runReview).
    // v1.5.3: on a cache miss, clear the panel to the empty state first.
    // Without this it kept showing the PREVIOUS swipe's critique until
    // the new review landed — a cross-swipe display leak.
    if (event_types.MESSAGE_SWIPED) {
        eventSource.on(event_types.MESSAGE_SWIPED, () => {
            if (!tryShowCached('swipe flipped')) { renderReview(); scheduleReview('swipe flipped', { waitForAuto: true }); }
        });
    }
    for (const [key, reason] of [
        ['MESSAGE_EDITED', 'message edited'],
        ['MESSAGE_DELETED', 'message deleted'],
        ['MESSAGE_SWIPE_DELETED', 'swipe deleted'],
    ]) {
        if (event_types[key]) {
            // Text changed = a new key = a cache miss in runReview, which
            // generates once and saves; unchanged views stay cached.
            // v1.4: an edit can BE the auto format write — wait for it
            // to settle (when it will run) so the review keys on the
            // final text.
            eventSource.on(event_types[key], () => { lastKey = ''; scheduleReview(reason, { waitForAuto: true }); });
        }
    }
    console.log('[HarshCritic] initialized (v1.5.4, movement + object tracking, per-swipe saves + shared waits for Auto Format and for generation to finish)');
}
