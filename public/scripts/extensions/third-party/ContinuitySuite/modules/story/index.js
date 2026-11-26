import { getContext, saveMetadataDebounced } from '../../../../../extensions.js';
import { eventSource, event_types, generateRaw, chat_metadata } from '../../../../../../script.js';
import { SlashCommandParser } from '../../../../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../../../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from '../../../../../slash-commands/SlashCommandArgument.js';
// ?v=1.0.11: cache-bust — ST loads extension JS with no cache-buster,
// so a stale cached copy of this core file could survive a deploy.
import { PRESETS, getPreset, normalizeSettings, resolveQuestion, selectHistory, formatTranscript, formatThread, parseThread, appendThread, buildPrompt, parseAnswer, historyBudget, STORY_SYSTEM } from './story-core.js?v=1.0.11';
// v1.0.2: esc / toast / setStatus now come from the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) instead of local
// copies — same behaviour, one copy for all modules.
import { esc, createToast, makeSetStatus } from '../../../../ext-utils-v100.js';

// Story Chat v1 (the user's request): /chat talks to the STORYTELLER — the
// chat's own model — out of character, about the story so far.
//   /chat <question>   one quiet generateRaw pass, answer in a panel
//   /chat              opens the panel (saved Q&A + presets, no call)
//   /chat next|summary|why   preset questions
//   /chat clear        wipes this chat's saved side thread
// Nothing is ever added to the story chat array: the Q&A lives in this
// chat's metadata (story_chat_thread) and is fed back on follow-ups.
// Note: core ST already has a /ask command — it asks a *different*
// character card a prompt — so this extension deliberately does not
// touch /ask. Design: DESIGN.md.

const EXT_ID = 'storyChat';
const META_THREAD = 'story_chat_thread';
let initialized = false;
let running = false;
// v1.0.1 fix: ask epoch — bumped on chat change and on thread clear.
// chat_metadata is a singleton ST re-points at the newly opened
// chat, so an ask that was in flight across a chat switch (or a
// clear) used to save the OLD chat's Q&A into the NEW chat.
let askEpoch = 0;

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

function isEnabled() { return getSettings().enabled !== false; }

function hasChat() {
    const ctx = getContext();
    return ctx.characterId !== undefined || !!ctx.groupId;
}

const setStatus = makeSetStatus('#sc_status', '#sc_panel_status');
const toast = createToast('Story Chat');

// (esc now lives in the shared helpers — see the import above.)

function getThread() {
    return parseThread(chat_metadata[META_THREAD]);
}

function saveThread(thread) {
    chat_metadata[META_THREAD] = JSON.stringify(thread);
    saveMetadataDebounced();
}

function charText() {
    try {
        const ctx = getContext();
        const ch = Array.isArray(ctx.characters) ? ctx.characters[ctx.characterId] : null;
        if (!ch) return '';
        const parts = [];
        if (ch.name) parts.push(`Name: ${ch.name}`);
        if (ch.description) parts.push(`Description: ${ch.description}`);
        if (ch.personality) parts.push(`Personality: ${ch.personality}`);
        if (ch.scenario) parts.push(`Scenario: ${ch.scenario}`);
        return parts.join('\n').slice(0, 2400);
    } catch (e) { return ''; }
}

function storyGenerating() {
    const stopBtn = document.querySelector('#mes_stop');
    return !!(stopBtn && window.getComputedStyle(stopBtn).display !== 'none');
}

// ---------- The ask ----------

async function runAsk(question) {
    if (!isEnabled()) { setStatus('Story Chat is disabled — enable it in Extensions settings.'); toast('warning', 'Story Chat is disabled.'); return; }
    if (running) { setStatus('Already thinking — wait for the current answer.'); return; }
    const ctx = getContext();
    if (!hasChat() || !Array.isArray(ctx.chat)) { setStatus('Open a chat first, then /chat your question.'); toast('warning', 'Open a chat first.'); return; }
    if (storyGenerating()) { setStatus('The story is still generating — ask again when the reply finishes.'); toast('warning', 'Wait for the story reply to finish first.'); return; }
    openPanel();
    running = true;
    setBusy(true);
    setStatus('Asking the storyteller…');
    const epochAtStart = askEpoch;
    const chatIdAtStart = ctx.chatId;
    try {
        const s = getSettings();
        const history = selectHistory(ctx.chat, historyBudget(ctx.maxContext, s.responseLength));
        const thread = getThread();
        const raw = await generateRaw({
            prompt: buildPrompt({
                question,
                historyText: formatTranscript(history),
                sceneText: chat_metadata.scene_anchor_text || '',
                charText: charText(),
                threadText: formatThread(thread),
            }),
            systemPrompt: STORY_SYSTEM,
            responseLength: s.responseLength,
        });
        const answer = parseAnswer(raw);
        if (!answer) {
            console.warn('[StoryChat] empty/unparseable answer. Raw:', raw);
            setStatus('The storyteller returned nothing usable — previous Q&A kept. Try again.');
            return;
        }
        // v1.0.1: the chat changed (or the thread was cleared) while
        // the model was answering — saving now would write this
        // chat's Q&A into a different chat / resurrect a cleared
        // thread. Drop the save; the answer is not persisted.
        if (askEpoch !== epochAtStart || getContext().chatId !== chatIdAtStart) {
            setStatus('The chat changed while the storyteller was answering — that answer was not saved anywhere.');
            return;
        }
        saveThread(appendThread(thread, question, answer, Date.now()));
        renderThread();
        setStatus('Answered. The story itself was not changed — nothing was added to the chat.');
        console.log('[StoryChat] answered:', question);
    } catch (e) {
        console.error('[StoryChat] ask failed', e);
        setStatus('Ask failed — previous Q&A kept, the story was not changed.');
    } finally {
        running = false;
        setBusy(false);
    }
}

function setBusy(busy) {
    for (const sel of ['#sc_ask_btn', '.sc_preset']) {
        document.querySelectorAll(sel).forEach(el => { el.disabled = busy; });
    }
    const askBtn = document.querySelector('#sc_ask_btn');
    if (askBtn) askBtn.textContent = busy ? 'Thinking…' : 'Ask';
}

async function handleSlash(rawArg) {
    const resolved = resolveQuestion(rawArg);
    if (resolved.action === 'open') {
        if (!isEnabled()) { toast('warning', 'Story Chat is disabled — enable it in Extensions settings.'); return ''; }
        openPanel();
        renderThread();
        setStatus(getThread().length ? 'Your saved Q&A for this chat. Ask a follow-up below, or type /chat in the chat box.' : 'No questions yet for this chat. Type one below, pick a preset, or use /chat <question> in the chat box.');
        return '';
    }
    if (resolved.action === 'clear') {
        askEpoch++;
        delete chat_metadata[META_THREAD];
        saveMetadataDebounced();
        renderThread();
        setStatus('Side Q&A for this chat cleared. The story was not changed.');
        toast('success', 'Story Chat thread cleared for this chat.');
        return '';
    }
    await runAsk(resolved.question);
    return '';
}

// ---------- Panel ----------

function renderThread() {
    const el = document.querySelector('#sc_thread');
    if (!el) return;
    const thread = getThread();
    if (!thread.length) {
        el.innerHTML = '<div class="sc_empty">No questions yet for this chat.<br>Ask about the story, or get suggestions for what to do next — the storyteller answers out of character, and nothing is added to the story.</div>';
        return;
    }
    el.innerHTML = thread.map(p => `
        <div class="sc_pair">
            <div class="sc_q"><b>You asked</b><div>${esc(p.q)}</div></div>
            <div class="sc_a"><b>Storyteller</b><div>${esc(p.a)}</div></div>
        </div>`).join('');
    el.scrollTop = el.scrollHeight;
}

function openPanel() {
    const overlay = document.querySelector('#storyChatOverlay');
    if (!overlay) return;
    overlay.style.display = 'flex';
    renderThread();
}

function closePanel() {
    const overlay = document.querySelector('#storyChatOverlay');
    if (overlay) overlay.style.display = 'none';
}

async function copyLastAnswer() {
    const thread = getThread();
    const last = thread[thread.length - 1];
    if (!last) { setStatus('Nothing to copy yet — ask something first.'); return; }
    try {
        await navigator.clipboard.writeText(last.a);
        setStatus('Last answer copied.');
    } catch (e) {
        setStatus('Copy was blocked by the browser — select the answer text manually.');
    }
}

function buildPanel() {
    if (document.querySelector('#storyChatOverlay')) return;
    const presetButtons = PRESETS.map(p =>
        `<button class="menu_button sc_preset" type="button" data-sc-preset="${p.id}">${esc(p.label)}</button>`).join('');
    const html = `
    <div id="storyChatOverlay">
        <div id="storyChatPanel">
            <div class="sc_header">
                <b>Story Chat — ask the storyteller</b>
                <div id="sc_panel_close" class="fa-fw fa-solid fa-circle-xmark" title="Close"></div>
            </div>
            <small>Out-of-character Q&amp;A with the AI telling this story. It answers using the story so far as canon — questions, explanations, suggestions. <b>Nothing here is added to the story chat.</b></small>
            <div id="sc_thread"></div>
            <div class="sc_presets">${presetButtons}</div>
            <label for="sc_input"><b>Your question / follow-up</b></label>
            <textarea id="sc_input" class="text_pole" rows="3" placeholder="e.g. Why did she hide the letter? / What could I do next?"></textarea>
            <div class="sc_actions">
                <button id="sc_ask_btn" class="menu_button" type="button"><b>Ask</b></button>
                <button id="sc_copy" class="menu_button" type="button">Copy last answer</button>
                <button id="sc_clear" class="menu_button" type="button">Clear thread</button>
            </div>
            <small id="sc_panel_status">Idle.</small>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    $('#sc_panel_close').on('click', closePanel);
    $('#storyChatOverlay').on('click', function (e) { if (e.target === this) closePanel(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
    document.querySelectorAll('.sc_preset').forEach(btn => {
        btn.addEventListener('click', () => {
            const preset = getPreset(btn.getAttribute('data-sc-preset'));
            if (preset) runAsk(preset.question);
        });
    });
    $('#sc_ask_btn').on('click', () => {
        const q = document.querySelector('#sc_input')?.value || '';
        if (!q.trim()) { setStatus('Type a question first — or pick a preset above.'); return; }
        document.querySelector('#sc_input').value = '';
        runAsk(q.trim());
    });
    $('#sc_copy').on('click', copyLastAnswer);
    $('#sc_clear').on('click', () => handleSlash('clear'));

    // Wand menu entry removed 2026-10-21 (user decision): /chat alone opens the panel, so the entry was redundant.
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
                <div class="flex-container alignItemsCenter">
                    <button id="sc_open_panel" class="menu_button" type="button">Open Story Chat</button>
                    <button id="sc_clear_settings" class="menu_button" type="button">Clear this chat's Q&amp;A</button>
                </div>
                <small id="sc_status">Idle.</small>`;
        $(host).append(html);
        $('#sc_open_panel').on('click', () => { openPanel(); renderThread(); });
        $('#sc_clear_settings').on('click', () => handleSlash('clear'));
        return;
    }
    if (document.querySelector('#story_chat_settings')) return;
    const html = `
    <div id="story_chat_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Story Chat</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="sc_enabled">
                    <input type="checkbox" id="sc_enabled" ${s.enabled ? 'checked' : ''}>
                    <span>Enabled — /chat talks to the storyteller</span>
                </label>
                <div class="flex-container alignItemsCenter">
                    <button id="sc_open_panel" class="menu_button" type="button">Open Story Chat</button>
                    <button id="sc_clear_settings" class="menu_button" type="button">Clear this chat's Q&amp;A</button>
                </div>
                <small id="sc_status">Idle.</small>
                <br>
                <small>Type <b>/chat &lt;question&gt;</b> in the chat box to ask the storyteller AI about the current story — why a character did something, what has happened, or what you could do next. <b>/chat</b> alone opens the panel; <b>/chat next</b>, <b>/chat summary</b> and <b>/chat why</b> are presets; <b>/chat clear</b> wipes the saved Q&amp;A. Answers use the story history (plus the character card and the Scene Anchor scene when present) as canon, come back out of character in a panel, and are <b>never added to the story</b>. Follow-ups remember earlier questions in this chat (saved per chat, up to 20 pairs). One model call per question, with the chat's own model. Note: ST's built-in <b>/ask</b> is a different thing — it asks another character card — and is untouched.</small><br><small>Full off (don't load at all): Extensions → Manage extensions (top right) → toggle off → reload page.</small>
            </div>
        </div>
    </div>`;
    const target = document.querySelector('#extensions_settings2') ? '#extensions_settings2' : '#extensions_settings';
    $(target).append(html);
    $('#sc_enabled').on('change', function () {
        setEnabled(!!$(this).prop('checked'));
    });
    $('#sc_open_panel').on('click', () => { openPanel(); renderThread(); });
    $('#sc_clear_settings').on('click', () => handleSlash('clear'));
}

function setEnabled(v) {
    getSettings().enabled = !!v;
    saveSettings();
    const wand = document.querySelector('#sc_wand_container');
    if (wand) wand.style.display = getSettings().enabled ? '' : 'none';
    setStatus(getSettings().enabled ? 'Enabled.' : 'Disabled — /chat will not run.');
}

export { isEnabled, setEnabled };

function registerSlashCommands() {
    try {
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'chat',
            callback: async (_namedArgs, question) => handleSlash(question),
            returns: 'nothing — the answer opens in the Story Chat panel',
            unnamedArgumentList: [
                new SlashCommandArgument('question', [ARGUMENT_TYPE.STRING], false, false),
            ],
            helpString: `
                <div>Ask the <b>storyteller AI</b> (this chat's model) a question about the current story, out of character. The answer opens in a panel and is <b>never added to the story</b>.</div>
                <div><strong>Examples:</strong>
                    <ul>
                        <li><pre><code>/chat Why did she hide the letter?</code></pre></li>
                        <li><pre><code>/chat next</code></pre> — suggestions for your next move</li>
                        <li><pre><code>/chat summary</code></pre> — recap + open threads</li>
                        <li><pre><code>/chat why</code></pre> — why the character did that</li>
                        <li><pre><code>/chat</code></pre> — open the panel (saved Q&amp;A, no model call)</li>
                        <li><pre><code>/chat clear</code></pre> — wipe this chat's saved Q&amp;A</li>
                    </ul>
                </div>`,
        }));
        console.log('[StoryChat] /chat registered');
    } catch (e) {
        console.error('[StoryChat] slash command registration failed', e);
    }
}

export async function init(host) {
    if (initialized) return;
    initialized = true;
    const ctx = getContext();
    ctx.extensionSettings[EXT_ID] = normalizeSettings(ctx.extensionSettings[EXT_ID]);
    buildSettingsUi(host);
    buildPanel();
    registerSlashCommands();
    const wand = document.querySelector('#sc_wand_container');
    if (wand) wand.style.display = isEnabled() ? '' : 'none';
    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => { askEpoch++; renderThread(); });
    }
    console.log('[StoryChat] initialized (v1.0.2 — /chat)');
}
