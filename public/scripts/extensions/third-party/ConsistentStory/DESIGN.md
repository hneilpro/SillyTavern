# Consistent Story — design notes

Cycle-180 fixes (v1.13.85, 2026-12-09): the extension heals
itself. A deterministic verifier (verifyLedgerAgainstText,
story-core.js) runs after every commit — single and batch — and
repairs the provable misses the model keeps making: a strip with
no set_outfit, a set-aside item with no drop_item, a departure
with no present removal, a worn garment the ledger lacks. Repair
ops take the same validated/filtered path as model ops, so a
repair the message does not support verbatim is dropped; an
empty model delta is a repair trigger, not a silent success. The
critic no longer vetoes on a 'state'-only block — only a locked
violation vetoes; the newest message is the truth and the ledger
is stale by definition. A departure clears the character's
location (move to '') so the panel drops a location-less, absent
character. The extraction prompt gains a never-empty checklist
before returning {"ops": []}. Tests: 12 new G11 regression tests
(synthetic fixtures only).

Cycle-179 fixes (v1.13.84, 2026-12-09): rebased onto Woka's
cycle-178 (v1.13.83) — same version number was claimed by both
her loop and this fix in the same minute, so this batch moves
to v1.13.84. Locked-topic blocks commit the clean ops instead
of discarding the whole message (msg 14 froze on a soundcheck
mention); move/scene targets that are movement phrases
("moved from shadows toward Hana") are rejected; bare outfits
render as "wearing nothing" in the scene line and the hot tier
when the scene line is off; stale owner-edited snapshots
revalidate instead of staying stale forever; Edit notes
explains Save edit (sticky) and Rebuild with help icons and a
hint line, and says when the base snapshot is not the tail.
(A 451KB critic phrase set looked dead and was cut, then
restored the same day: definition and use share one line, and
the suites caught it — 95 failures.)

Cycle-178 critic fixes (v1.13.83, 2026-12-09): lock-door/
embargo verb locks, topic-goner predicates, no-asking-after
mention bans; shutter/animal junk suppression; wonder/
thrill governance; crowds-swarmed reversal.

Cycle-177 critic fixes (v1.13.82, 2026-12-09): close-ranks/
deaf-ear verb locks, topic-outdated predicates, no-carrying-on
mention bans; segment/body junk suppression; thrill/faded-down
governance; queues-snaked reversal. Bare leave/quit excluded
(broke leave-alone forms); modal-only.

Cycle-176 critic fixes (v1.13.81, 2026-12-09): gate/cold-
shoulder verb locks, topic-dead-end predicates, no-whispering
mention bans; page/ticket junk suppression; wilted/died
governance; crowds-flocked reversal.

Cycle-175 critic fixes (v1.13.80, 2026-12-09): brakes/heave-ho
verb locks, topic-relic predicates, stop-breathing mention
bans; venture/party junk suppression; melted-into-nothing
governance; tickets-flew reversal.

Cycle-174 critic fixes (v1.13.79, 2026-12-09): kibosh/
leave-in-dust/break-ties verb locks, topic-moot predicates,
no-going-over mention bans; predicament junk suppression;
petered-away/fanfare governance; crowds-loved-it reversal.

Cycle-173 critic fixes (v1.13.78, 2026-12-09): turn-backs/
wide-berth verb locks, topic-done-for predicates, no-alluding
mention bans; curtain/situation junk suppression; fervour/
dwindled-away governance; everyone-loved-it reversal.

Cycle-172 critic fixes (v1.13.77, 2026-12-09): put-to-bed/
stifle verb locks, topic-kaput predicates, stop-chatting
mention bans; plug/material/content junk suppression;
anticipation/shrivelled governance; sellout reversal.

Cycle-171 critic fixes (v1.13.76, 2026-12-09): leave-behind/
do-without verb locks, topic-toast, no-chatting-about mention
bans; door/detail/aspect junk suppression; softened/eased
governance; packed-house reversal.

Cycle-170 critic fixes (v1.13.75, 2026-12-09): scuttle/silence/
discontinue verb locks, matching predicates, no-questions-about;
notion/idea/plan junk suppression; slumped/sagged governance.

Cycle-169 critic fixes (v1.13.74, 2026-12-09): withdraw/pull
verbs, topic-is-scrapped predicates, topic-never-again locks;
agenda/line/event junk suppression; dropped/fell/tapered/
turnout-subject governance; strong-turnout success guard.

Cycle-168 critic fixes (v1.13.73, 2026-12-09): modal/please/
let's/bare exclude/reject/finish/remove verbs; item/joke/
kidding/lie/doubt junk suppression; cooled/faded/thinned/
subsided/abated/diminished governance; strong-turnout/
sensation/triumph reversal.

Cycle-167 critic fixes (v1.13.72, 2026-12-09): modal skip/avoid
all subjects; question/theme/point/business/affair/saga/tale
junk suppression; excitement/applause/crowds/talk governance;
everyone's-lips reversal.

Cycle-166 critic fixes (v1.13.71, 2026-12-09): generic short
lead-in + comma/colon + no-topic pattern (covers discourse
markers), should-skip/avoid, topic-history, wrap-up-this locks;
debate junk suppression; excitement/interest/quiet/attendance
governance; viewed/trended/lined-up/sensation reversal.

Cycle-165 critic fixes (v1.13.70, 2026-12-09): in-brief/come-on/
point-is lead-ins, modal-scrap variants, debate-done, topic-dead,
wrap-up-that locks; applause/conversation/it-was/attendance
governance; saw-it/took-off/queued/word-spread reversal.

Cycle-164 critic fixes (v1.13.69, 2026-12-09): in-short/hey/
actually lead-ins, ought-to-scrap, subject-resolved, never-
present-again locks; day/put junk suppression; applause/
excitement/it-was/interest governance; blew-up/lines/huge-hit
reversal.

Cycle-163 critic fixes (v1.13.68, 2026-12-09): so-then/anyway/
bottom-line/hold-on/rule lead-ins, should-scrap, everyone-will-
forget, topic-resolved, never-host-again locks; excitement/
discussion governance. Violating 77/77.

Cycle-162 critic fixes (v1.13.67, 2026-12-09): shut/wrap-it-
for-good locks; interest/tickets/hype/chatter governance;
blew-up/lines/talking-about-it/hit reversal. Locks 602/608.

Cycle-161 critic fixes (v1.13.66, 2026-12-09): switching-the-
topic, chat-finished, contraction-colon, done-with-conversation,
close/drop/end/kill-topic, shut/wrap-topic, honestly-colon,
pronoun-for-good locks; for-good junk suppression; attendance/
interest/seats governance; tuned-in/logged-on/viral/queues/
everybody-did/hit reversal.

Cycle-160 critic fixes (v1.13.65, 2026-12-09): change/switch-
the-topic, thread-finished, close-matter, you've-decided,
drop-conversation, contraction-colon, enough-of-that locks;
thread/chat junk suppression; streamed/logged-on/viral/queues/
everyone-did/smash-hit reversal. Governance 103/103.

Cycle-159 critic fixes (v1.13.64, 2026-12-09): change-topic-
colon, chat/thread-done, close-discussion, you-decided, drop-
discussion, contraction-colon, done-here, enough-of-that locks;
attendance/interest/people governance; streamed/watched/tuned
reversal.

Cycle-158 critic fixes (v1.13.63, 2026-12-09): change-subject-
colon, is-closed colon, done-with-that-discussion, close-this-
topic colon, bare-decided locks; attendance/people governance;
thousands-watched reversal (now in reversal regex).

Cycle-157 critic fixes (v1.13.62, 2026-12-09): move-on/enough/
stop/seriously lead-ins, issue-finished, done-with-that-topic,
matter-closed, close-this-topic, do-we-talk-about, bare-decided
locks; issue junk suppression; attendance/people/seats/applause/
tickets governance; thousands-watched reversal.

Cycle-156 critic fixes (v1.13.61, 2026-12-09): matter/issue-
finished, contraction lead-ins, done-with-that-discussion,
discussion-closed, end-of-topic, close-that-subject locks;
matter junk suppression; attendance/people/seats/applause/
tickets governance. Violating 71/71.

Cycle-155 critic fixes (v1.13.60, 2026-12-09): matter-done,
subject's-done, done-with-that-topic, subject-closed, end-of-
subject, close-that-topic locks; attendance/people/seats/
applause governance; hundreds-attended and record-breaking
reversal. Violating 59/61 before fix.

Cycle-154 critic fixes (v1.13.59, 2026-12-09): topic/subject/
discussion/conversation done/over/finished, that's-the-end,
shut/wrap/kill/end/stop/drop-it, say-on-this locks; attendance/
people governance. Violating 55/55.

Cycle-153 critic fixes (v1.13.58, 2026-12-09): subject/topic/
discussion-done, has-decided-colon, that's-that-colon, shut-it-
down-colon locks; putting junk suppression; attendance/people/
clapped governance. Violating 66/66.

Cycle-152 critic fixes (v1.13.57, 2026-12-09): other-thread,
switching/changing/switch/change lead-ins, word-on-it colon,
never-putting-on, no-way-talking-about, have-decided colon,
drop-topic colon locks; attendance/tickets/people/applause
governance. Violating 61/61.

Cycle-151 critic fixes (v1.13.56, 2026-12-09): direction/thread
lead-ins, say-colon, never-conducting, no-way-discussing,
under-no-circumstances-speak-of, decided-colon, then-no locks;
junk-term suppression (subject/topic/decision/book/word);
people/tickets/momentum governance. Violating 61/61.

Cycle-150 critic fixes (v1.13.55, 2026-12-09): thread/direction
lead-ins, moving-ahead, word-on-this, had-our-say, no-way-
conducting, never-holding, under-no-circumstances-bring-up,
it-was-decided, agreed-then, drop-topic, no-looking-back locks;
people/tickets/crowd/hype/mood governance. Violating 60/60.

Cycle-149 critic fixes (v1.13.54, 2026-12-09): conversation/
thread/direction lead-ins, word-on-that, had-my-say, never-
planning, decided-colon, settled-then, drop-subject locks;
people/tickets/crowd governance. Violating 61/61.

Cycle-148 critic fixes (v1.13.53, 2026-12-09): fresh-conversation,
moving-along, change-of-subject, switching-topics, spoken-colon,
word-on-it, no-way-putting-on, never-arranging, under-no-
circumstances-discuss, decided, settled-then, drop-subject locks;
tickets/people/momentum governance; but-packed reversal.

Cycle-147 critic fixes (v1.13.52, 2026-12-09): fresh-topic,
other-conversation, switch-topics, moving-on, next-topic,
spoken, word-final, no-way-showing, never-showing, under-no-
circumstances, decided, settled-then locks; tickets/people/
buzz/enthusiasm/atmosphere governance. Violating 60/60.

Cycle-146 critic fixes (v1.13.51, 2026-12-09): other-subject,
fresh-topic, spoken-colon, no-way-presenting, never-staging,
under-no-circumstances-raise, new-conversation, have-decided
locks; tickets/people/buzz governance. Violating 60/60.

Cycle-145 critic fixes (v1.13.50, 2026-12-09): other-topic,
spoken-colon, dumped-for-good, no-way-putting-on, never-staging,
under-no-circumstances, done-settled, voted-against, let-rest,
never-again, give-break, behind-her, turning-page, case-closed,
decision-colon, no-words-on, close-book-for-good, never-
happening, let-go-colon locks; happening filter; tickets/
people/buzz/hype/mood governance. Violating 61/61.

Cycle-144 critic fixes (v1.13.49, 2026-12-09): another-topic,
have-spoken, dumped-for-good, no-way-hosting, under-no-
circumstances, cancelled-settled, voted-down, let-rest,
never-again, never-doing, no-way-happening, quit-with,
give-rest, behind-them, turning-page, case-closed, agreed-no,
said-no, no-words, close-book locks; happen filter; tickets/
people/buzz/hype/flat governance. Violating 57/57.

Cycle-143 critic fixes (v1.13.48, 2026-12-09): off-ending
topic preserved (bake-off); buried-for-good, different-topic,
have-spoken, dumped, no-way-holding, full-stop, under-no-
circumstances, done-settled, voted-down, decision-made,
let-rest, never-again, enough-no locks; tickets/people/buzz
governance. Violating 50/50.

Cycle-142 critic fixes (v1.13.47, 2026-12-09): buried-for-good,
new-topic, he-spoken, they-dumped, no-way-having, never-having,
full-stop, under-no-circumstances locks; tickets/interest/
people/reviews/enthusiasm governance. Violating 44/44.

Cycle-141 critic fixes (v1.13.46, 2026-12-09): done-and-that,
you're-canceling, swear-to-me, all-done-for-good, buried,
new-topic, voted-down, decision-final, let-go, killed/shelved,
can, no-way, never-doing, under-no-circumstances locks;
interest/tickets/couple/reviews/seats/enthusiasm governance.
Violating 66/66.

Cycle-140 critic fixes (v1.13.45, 2026-12-09): done-and-end,
can-we-scrap, she's-canceling, promise-me, all-done, buried,
new-subject, voted-down, decision-made, let-it-go locks;
interest/tickets/couple/reviews/seats governance; solid-
attendance guard.

Cycle-139 critic fixes (v1.13.44, 2026-12-09): done-and-final,
should-we-scrap, they're-canceling locks; interest/tickets/
handful/reviews governance; strong-attendance guard.

Cycle-138 critic fixes (v1.13.43, 2026-12-09): done-and-final,
should-we-forget, will-we, canceling, subject-closed,
doesn't-want, this-is-it, forever-no, no-ok locks; arguments
filter; interest/tickets/handful/reviews governance; enormous-
attendance guard.

Cycle-137 critic fixes (v1.13.42, 2026-12-09): done-and-that,
should-we-drop, she-canceling, topic-closed, will-we-cancel,
don't-want, must-go, has-been-banned, that's-it, for-good-no,
final-no, no-right locks; raised strip; interest/tickets/
attended/reviews governance; huge-attendance guard.

Cycle-136 critic fixes (v1.13.41, 2026-12-09): done-no-more-
talk, you're-for-good, have-finished-for-good, want-everybody,
should-we-cancel, i-am-canceling, canceled, topic-closed locks;
story filter; lousy/sad/venue/stalls/attended governance;
record-attendance reversal guard.

Cycle-135 critic fixes (v1.13.40, 2026-12-09): done-no-
arguments, planning-canceling, plan-forget, you're-gonna,
you're-closing, has-finished, want-someone, aren't-having
locks; story filter; paltry/venue/seating governance;
greatest-ever reversal.

Cycle-134 critic fixes (v1.13.39, 2026-12-09): done-ok,
planning-on, gonna, decided, i-am-for-good, has-finished,
want-you-cancel, aren't-doing locks; thin/pathetic/mediocre/
light/venue governance; highest-attendance reversal.

Cycle-133 critic fixes (v1.13.38, 2026-12-09): has-to-call-off/
drop, wrap-this-up, done-emphatic, we-have-banned, she-took,
planning/gonna/decided, closing/ending, finished-for-good,
topic-finished/over/done locks. Governance 59/59, violating 28/28.

Cycle-132 critic fixes (v1.13.37, 2026-12-09): have-to-drop,
pronoun-this-for-good, cancelled-hear-me, done-clear,
he's-banned-for-good, closing/ending-for-good, finished-
for-good, don't-need, topic-finished/over/done locks; feeble/
went-grimly governance; shattered-every-record reversal.

Cycle-131 critic fixes (v1.13.36, 2026-12-09): has-to-forget,
pronoun-that-for-good, cancelled-understand, done-clear,
he's-banned, closing/ending, finished, close, don't-need,
topic-finished/over locks; chapter suffix strip; weak/
modest/went-grimly governance; largest-crowd reversal.

Cycle-130 critic fixes (v1.13.35, 2026-12-09): everybody-
has-to-drop, pronoun-for-good, cancelled-clear, closing/
ending, done-right, don't-need-bring-up, we-finished,
decided-forget, imperative-for-good locks. Governance
53/53, violating 35/35.

Cycle-129 critic fixes (v1.13.34, 2026-12-09): modal
call-off subjects, pronoun-for-good, cancelled-clear,
banned-for-good, closing/ending, done-emphatic, don't-need-
mention locks. Governance 73/73, violating 31/31.

Cycle-128 critic fixes (v1.13.33, 2026-12-09): everybody/
all-of-us/we-all/everyone modal, pronoun-already, cancelled-
yes, banned-for-good, took-off, want/planning/decided,
isn't-spoken/raised, ending/closing/dropping, done-emphatic,
could-call-off, not-have, won't-do, don't-need locks; weak/
modest/miserable/vacant/empty/drew-scant governance.
Violating 99/99.

Cycle-127 critic fixes (v1.13.32, 2026-12-09): everybody/
all-of-us/we-all, pronoun-already/this, cancelled-got-it,
banned-for-good, took-off, want, gonna/planning-on, 'd-
decided, isn't-brought/discussed, ending, topic-done-comma,
done-period, could-cancel locks; bleak/bleakly/abandoned/
sparse/person governance; broke-every-record reversal.

Cycle-126 critic fixes (v1.13.31, 2026-12-09): everybody/
all-of-us, pronoun-that/this, cancelled-understood, banned-
perfect, took-off, want, rule-call-off, gonna/planning-on,
'd-decided, isn't-talked/mentioned, for-good, subject-done,
done-for-good locks; performed-horribly/grimly, deserted,
grim, sparse, person governance; shattered/best-ever reversal.

Cycle-125 critic fixes (v1.13.30, 2026-12-09): everyone/
all-of-us, pronoun-already/that, cancelled-emphatic, banned-
perfect, took-off, want, rule, gonna/planning-on, 'd-decided,
though/so, questions, told-you, spoken-about, for-good,
topic-done locks; horrible/horribly/light/slow/deserted/
vacant/person/sold/noticed/hardly/drew governance; broke/
set-record reversal.

Cycle-124 critic fixes (v1.13.29, 2026-12-09): look/seriously-
forget, shall/all-of-us/everyone, pronoun-already/shut/wrap,
cancelled-emphatic, banned-perfect, took-off, want, rule,
gonna/planning-on, 'd, though/so, questions, told-you,
spoken-about, closed/ended/dropping-for-good locks; shocking/
appalling/shockingly/modest/largely-empty/drew/sold/bothered
governance; record reversal.

Cycle-123 critic fixes (v1.13.28, 2026-12-09): look-drop,
said-forget, should/must-call-off, all-of-us, end/stop/kill-it,
cancelled-full-stop, banned, took-off-schedule, want-cancel,
new-rule, have/ought-call-off, gonna/planning-on, 'd, lead-ins,
would-call-off, told-you, cannot-talked, skip/closed-for-good,
she-ended locks; record-low/minimal/mixed/seemed/empty/drew/
sold governance; record-high reversal.

Cycle-122 critic fixes (v1.13.27, 2026-12-09): can't-talked,
want-drop, new-rule-comma, have/ought/need, gonna/planning-on,
'd, lead-ins, questions, told-you, from-now-cancel, for-good,
off-schedule, please/said/seriously/look-cancel, modal-cancel,
all-of-us-drop, pronoun-topic, cancelled-period, banned,
took-off-calendar locks; did/went-awfully, no-cheers
governance; record-breaking reversal. Governance 157/160.

Cycle-121 critic fixes (v1.13.26, 2026-12-09): just/simply/
kindly-cancel, enough-talking, must-not-talked, want, rule,
need/have/ought, gonna/planning-on, 'd, lead-ins, let's/can/
will, told-you, closing/closed, has-finished/ending/no-more,
ended, down-with, put-past, over, no-interest, ever-happened,
off-calendar locks; storytelling -ing exempt, night suffix
kept; pitiful/miserable/negative/meagre/buzz/half-empty/
cheered/drew/few governance; stellar reversal.

Cycle-120 critic fixes (v1.13.25, 2026-12-09): decided
contractions, really-should, best/better, time-call-off,
move-on, discussion's-closed, future-talk, isn't-going,
permanently-cancelled, for-good, planning locks; abysmal/
disastrous/dreadfully/mediocre/sparse/turnout/scant/
bothered/thinly governance; phenomenal reversal.

Cycle-119 critic fixes (v1.13.24, 2026-12-09): perfect
contractions, for-good past, plan/intend/planning/going-to/
decided variants, he'll-drop, best/better, will-not-go-
ahead, cancelled-permanently, move-on-and, time-drop,
discussion-closed, won't-talk locks; dreadful/disappointing/
weak/terribly/cheered/reviews/barely governance; enormous/
incredible/amazing/great reversal.

Cycle-118 critic fixes (v1.13.23, 2026-12-09): she'll/you'll
drop, he'll-call-off, they've-cancelled, dropped-for-good,
plan-call-off locks; turnout/sales/performed/cheered/buzz/
reviews governance; massive/fantastic/big-success reversal.
Locks 260/270.

Cycle-117 critic fixes (v1.13.22, 2026-12-09): contraction
variants forgot/forgotten/given-up/done-with/not-going/
decided/planning/intend-drop/plan-call-off/going-to/will,
settled-comma locks; turnout/audience/sales/did-badly/
cheered governance; still-happened/excellent/huge reversal.

Cycle-116 critic fixes (v1.13.21, 2026-12-09): forgot/
given-up/done-with subjects, not-going-hold, giving-up,
decision subjects, plan-drop, will-drop/call-off, should-
drop, leave-this-alone, scrapped/axed passive, settled,
another locks; turnout/sales/tiny/reviews/buzz/applauded
governance; attendance-huge/sales-excellent reversal.

Cycle-115 critic fixes (v1.13.20, 2026-12-09): axed/
forgotten perfects, not-holding, decision subjects,
nobody-bringing, must-drop, pronoun colon, subject-please,
axed passive, giving-up, simply-forget, done-with,
discussion-closed, settled locks; turnout/sales governance.
Violating 43/43.

Cycle-114 critic fixes (v1.13.19, 2026-12-09): change-
subject-no, you-have/axed perfect, you/she/he progressive,
decision subjects, nobody-mentioning, should-drop, pronoun
colon, subject-please/topic, another, dropped/scrapped
passive, giving-up, just-drop, done-with, discussion-closed
locks; couple/turnout/audience/did-poorly/reviews/clapped/
buzz governance. Violating 53/53.

Cycle-113 critic fixes (v1.13.18, 2026-12-09): subject/
auxiliary variants of cancelled/called-off/dropped/
scrapped/axed, progressive, not-holding, they/I decision,
final-word-comma, different-topic, getting-called-off,
there-will-not-be-any, everyone-should-forget, bring-it-up
locks. Governance 122/122, violating 41/41.

Cycle-112 critic fixes (v1.13.17, 2026-12-09): are-calling-
off, decided/plan/intend/about-cancel, getting/being/will-
be-called-off, must/should-forget, subject-closed,
skipping, anything-else, he/I-dropped, bring-up-final,
there-won't-be, moved-on, subject-please, gave-up, axed,
final/leave-it/should-talk/time-forget locks; barely-soul
governance. Violating 48/48.

Cycle-111 critic fixes (v1.13.16, 2026-12-09): they-
scrapped, nobody-talking, all-of-us-forget, decided/plan/
going-to/will-cancel, will-be/being-cancelled, subject-
closed colon, skipping-for-good, something-else, I-will-
not-talk locks. Governance 146/146, violating 49/49.

Cycle-110 critic fixes (v1.13.15, 2026-12-09): dropped/
dropping, have-forgotten/can-forget, will-not-bring-up,
don't-let-anyone, was-cancelled/never-happening, not-
holding/won't-hold, there-won't-be-a, time-move-on,
subject/topics comma, not-another-mention, giving-up,
scrapped/axed, literally locks; scarcely/soul/lot/
attendance/crowd/hardly/interested/reviews governance;
huge-success reversal.

Cycle-109 critic fixes (v1.13.14, 2026-12-09): have-called-
off, decision variants, basically/going-forward/right-now
lead-ins, don't-want-anyone, bring-that-up, rather-not-
talk, new-topic-please, said-drop, nobody-say, will-not-
talk, chapter-closed, not-reviving, cancelled-for-good,
wind-up, bring-halt locks; barely/couple/handful/hardly/
almost/seemed/really/nearly/little-buzz/reviews/tickets
governance. Violating 52/52 clean.

Cycle-108 critic fixes (v1.13.13, 2026-12-09): have/I/she-
cancelled, got/has-been-called-off, voted/chose/against
decision, frankly/today/here lead-ins, don't-want-anyone,
pronoun-topic, not-allowed, rather-not, anything-but,
finished, nobody-discuss, move-on, stop-reminding,
not-going-happen, there-is-no locks; hardly/handful/
almost/minimal/cared governance (PRE slice to 8);
put-on-anyway reversal.

Cycle-107 critic fixes (v1.13.12, 2026-12-09): past-
cancelled/called-off, calling-off, agreed-cancel,
decision/final, honestly/look/today lead-ins, don't-want-
anyone, pronoun-topic, allowed-to, rather-didn't, no-need-
talk, enough-talk, anything-else-but, ended locks;
not-many governance; wasn't-cancelled reversal.

Cycle-106 critic fixes (v1.13.11, 2026-12-09): do-not-
want-hear/remind, decided-cancel/drop, nobody-going,
nothing-to-do-with, instead-of, just-forget, discussed-
enough colon, stay/leave-off locks. Governance 89/89,
violating 30/30 clean that cycle.

Cycle-105 critic fixes (v1.13.10, 2026-12-09): nobody-talk,
not-having/holding, won't-be-any, not-going-ahead,
can-we-not-do, called-off, concerned-dead, discussed-
enough, no-remarks, no-return, bare end/stop/halt,
wind/shut/close-down, agenda locks; little/low/poor/
lukewarm/panned governance; flopped-hit/postponed-until/
wasn't-cancelled reversal.

Cycle-104 critic fixes (v1.13.9, 2026-12-09): something-
else-not, are-cancelling, no-thanks, I'm-out locks;
hardly/few/attention/cared/ripple/unnoticed/awful/tiny-
crowd governance; roaring-back/packed reversal.

Cycle-103 critic fixes (v1.13.8, 2026-12-09): agreed-not-
talk, end-of, not/stop-doing-thing, change-subject-comma,
let's-not-go-there locks; hardly-anyone/barely-mentioned/
seemed-care/terrible/just-fizzled governance; put-it-on/
became-hit reversal; thing junk strip.

Cycle-102 critic fixes (v1.13.7, 2026-12-09): sepulchre/
decking/daffodils/maggot, regard-defunct, extinct, file-
vintage, zero-murmurs, no-speculation, first-word/final-
sentence, curtain-shuts, speculation, matter-mothballed,
woodshed/boathouse, theme/other-than, shalt-utter,
theatre/land/vault/farewell/must, whatsoever/lid/thanks
locks; cackles/howls/encore/empty governance; idolised/
throbbing/teeming reversal.

Cycle-101 critic fixes (v1.13.6, 2026-12-09): mausoleum/
patio/roses/chow, regard-extinct, deceased, file-ancient,
zero-speculation, no-rumours, page/word/curtain, rumours,
matter-archived, pantry/closet/trunk, topic/aside-from,
shalt-name, hall/property/archives/farewell/must,
whatsoever/lid/please locks; chuckles/giggles/ovation/
empty governance; crowned/adored/humming reversal.

Cycle-100 critic fixes (v1.13.5, 2026-12-09): vault/
floorboards/tulips/worms, regard-deceased, file-obsolete,
zero-rumours/hearsay, no-gossip, page/word/curtain-down,
hush-gossip, matter-parked, loft/cupboard/drawer,
another-subject, apart-from, shalt-raise, office/premises,
history/farewell/must, whatsoever/lid/lip/quash locks;
titters/ovation/empty/squib/begging/silence governance;
garlanded/fawned/lionised/buzzing/heaving reversal.

Cycle-99 critic fixes (v1.13.4, 2026-12-09): below-ground/
crypt/worm-food, treat-interred, file-buried/settled,
zero-gossip/chatter, final-page, curtain-closes, hush-
chatter, matter-shelved, gossip, shed/garage, different-
subject, excepting/besides, shalt-bring, building/past/
farewell/must locks; sneers/snorts/fanfare/excitement/
empty governance; honored/feted/performed reversal.

Cycle-98 critic fixes (v1.13.3, 2026-12-09): earth/ground,
as-entombed/interred/buried, file-dead/gone, zero-chat,
last/closing-chapter, curtain-drops, hush-talk, matter-
resolved, end-conversation, attic/basement, fresh-subject,
all-save/excepting, barred, shalt-speak, room/oblivion/
farewell/must locks; boos/hisses/jeers/praise/commotion/
nil/hall-empty governance; extolled reversal; double-
negation guard converted to regex (was string includes,
only 'day' ever flagged).

Cycle-97 critic fixes (v1.13.2, 2026-12-09): tomb/sod/
daisies, as-interred/buried/entombed, file-forgotten,
zero-whisper, final-chapter/curtain, curtains-for,
hush-talk, matter-concluded, end-chat, cellar, save,
prohibited, raise/shalt/vow/ground-rule/roof, elsewhere/
off/farewell-forever/for-good/may-discuss/must-drop locks;
groans/sighs/cheers/fuss/buzz/unfilled/nil/utter governance
(incl. created-no-buzz regression fix); acclaimed reversal.

Cycle-96 critic fixes (v1.13.1, 2026-12-09): six-feet-
under/grave, as-buried/dead, file-archived, zero-word,
chapter/curtain/silence-talk, matter-finished, vault,
score-out, over-with, change-topic, all-but, verboten,
nobody-bring, thou-shalt, pledge/resolve, deal/house,
outside/elsewhere/away/begone/adieu/RIP/inter/entomb,
hold-forever, kill/destroy verb cluster locks; shrugs/
yawns/claps/stir/thrill/hype/unbooked/flop/halted/killed
governance; then-praised/hailed reversal; year/week
double-negation.

Cycle-95 critic fixes (v1.13.0, 2026-12-09): laid-to-rest,
as-settled, file-closed, shall-speak, pretend-real,
zero-talk, bid-adieu, away/archives/past, score-through,
chapter/curtain/silence-talk, matter-done, dies-here,
bury-deep, deep-six/nix, stifle/muzzle, full-stop,
say-no, throw-out locks; shrugs/clapped/forgotten/
excitement/buzz/unsold/calamity governance; then-
applauded/cheered/famous reversal; fortnight double-neg.

Cycle-94 critic fixes (v1.12.99, 2026-12-09): entombed/
closed-book/settled, file-finished/archives/shall,
slam-book/lips/gaze/pretend, zero-mention, annals/history/
books, bid-goodbye/aside/indefinitely, bundle-up/
squirrel-away, oblivion/chapter/curtain, matter-settled
locks; catastrophe/provoked/seats/applause/unmarked/
forgotten/enthusiasm/trace governance; then-lively/
triumph/sensation/unearthed/welcomed reversal; week/month
double-negation. Also fixed stale 1.12.95 cache-bust stamps
(bump ALL version occurrences, not first).

Cycle-93 critic fixes (v1.12.98, 2026-12-09): is-buried,
closed-book/regard-dead, file-done/archives/shall-forget,
book/cap/hush/peep/sound/peace, skirt/bypass/dodge,
pretend-isn't, from-history/record, off-books, banish-past,
bid-farewell, shove-aside, indefinitely, topic-final
up/away locks; disaster/ticket/reservations/applause/
buzz/stopped/history/forgotten governance; then-active/
hit/succeeded/dug-up/thawed reversal.

Cycle-92 critic fixes (v1.12.97, 2026-12-09): regard-as-over,
deem/judge/call/pronounce/declare/mark, history idioms/colon,
shall/will-mention locks; crashed/bought-ticket governance;
then-busy/got/allowed/welcomed reversal.

Cycle-91 critic fixes (v1.12.96, 2026-12-09): consider/
treat/regard/count/think-of history locks; then-was/became
reversal. Governance fully clean.

Cycle-90 critic fixes (v1.12.95, 2026-12-09): colon
infinitive, hint/trace/word-of, bare outlaw, mum-on locks;
drew-blanks/nothing, crickets-met, made-zero, bought-
anything governance. Also fixed comma-operator corruption
from a replace-all edit and de-polluted FILLER set.

Cycle-89 critic fixes (v1.12.94, 2026-12-09): record/away-
from, eschew/forgo, ties/door/curtain, done-with, mum/mouth,
whisper/murmur, breathe/utter/say/name, unnamed, nobody-
names, unspeakable, here/house colon, outside/take-away,
out/off particle locks; junk strips; washout/crickets/
failed/nothing/abolished governance.

Cycle-88 critic fixes (v1.12.93, 2026-12-09): verb-particle
up/away locks both word orders; leave strip (pack-up-and-
leave present fact). Governance/reversal fully clean.

Cycle-87 critic fixes (v1.12.92, 2026-12-09): not-open colon,
leave-out, everyone-must-forget, not-one-word, bygones,
speak-no-more locks. Governance/reversal fully clean.

Cycle-86 critic fixes (v1.12.91, 2026-12-09): delete/remove-
from-memory, wipe-all-memory, permanently, over-for-good,
talk-no-more, single-word, agreed-avoid, should-discuss
locks; from/permanently strips; stayed-absence governance.
Reversal fully clean.

Cycle-85 critic fixes (v1.12.90, 2026-12-09): drag-into,
need/wants-hear, discussion-closed, discusses/mentions,
get-mentioned, unmentionable/colon, out-of-mind, expunge/
suppress/abandon/aside locks; junk strips; interest/
unattended/suppressed governance; then-embraced reversal.

Cycle-84 critic fixes (v1.12.89, 2026-12-09): nobody-is-to/
may-mention, must-not-speak-of, ancient-history comma,
for-good, pack-away locks; bring strip; postponed (not-to)
and attendance governance. Reversal fully clean.

Cycle-83 critic fixes (v1.12.88, 2026-12-09): will-not-hear-
word, close-discussion-of, don't-speak-of, lock-away,
refrain-from, let-us-not, quit-bringing-up, not-be-brought-up
locks; bringing strip. Governance/reversal fully clean.

Cycle-82 critic fixes (v1.12.87, 2026-12-09): taboo colon,
ought/need/have/do-forget, tell-everyone, ensure-nobody,
over/finished colon, clam/hush-up locks; halted/paused/
attendance/welcomed governance; then-held/recalled reversal.

Cycle-81 critic fixes (v1.12.86, 2026-12-09): modal/subject
forget-drop-avoid, stay-silent, closed-colon locks.
Governance/reversal fully clean.

Cycle-80 critic fixes (v1.12.85, 2026-12-09): let-us-move-on,
kindly-avoid/please-shelve/stop-discussion/throw-away,
act-as-if, colon banned/off-table/debate locks; no-tickets/
bookings/empty-for governance. Reversal fully clean.

Cycle-79 critic fixes (v1.12.84, 2026-12-09): kindly/please-
forget, end-all, consider-buried, treat-as, murder/slay,
lock-up/box/pack, mind/thoughts, saw, never-occurred,
carpet/table-permanently/farewell/on-no-account/colon locks;
dissolved/binned/audience governance; then-loud/alive/
permitted reversal.

Cycle-78 critic fixes (v1.12.83, 2026-12-09): kindly-drop,
halt-all, off-limits colon, won't-hear, consider/treat-
forgotten, bare kill/toss, lock/seal-away, wipe-mind,
heard-of, never-happened, idiom locks; junk strips;
ditched/unremarked/attendance governance; but-back/
rescheduled/quiet-until reversal.

Cycle-77 critic fixes (v1.12.82, 2026-12-09): case-is-closed,
save-breath-on, colon not-up/ancient-history, can't/cannot-
mention locks, to strip; missing/course/flyers/unheard
governance; but-held/yet-happened reversal.

Cycle-76 critic fixes (v1.12.81, 2026-12-09): bring-up,
need-forget, discussion-about, speak/silent-about, shun/
abstain/desist, halt/end-talking, banned-subject, outlaw/
allowed/forbidden-discuss, remain-unmentioned, completely
strip, remove-memory, is-erased, eradicate/remove locks
(is-closed kept present-fact, not a ban); quiet-ending/
attendance/support/unanswered governance.

Cycle-75 critic fixes (v1.12.80, 2026-12-09): agreed-is-over,
never-come-up, let-us-forget/avoid locks; us/come/up strips;
quietly-lapsed/folded governance.

Cycle-74 critic fixes (v1.12.79, 2026-12-09): is-forgotten/
no-ever/is-exhausted locks; was-defunct/no-takers/word-order/
silence/not-a-single governance.

Cycle-73 critic fixes (v1.12.78, 2026-12-09): no-discussion-
occurred-about governance. Locks/reversal fully clean.

Cycle-72 critic fixes (v1.12.77, 2026-12-09): lead-in/colon
bare-no, from/starting-today strips, buried/dead declaratives,
talks-about locks. Governance/reversal fully clean.

Cycle-71 critic fixes (v1.12.76, 2026-12-09): away strip,
non-starter/dormant/idle governance, made/ran narrowing,
invitations governor removal, then-packed/comeback reversal.

Cycle-70 critic fixes (v1.12.75, 2026-12-09): appearance/
inclusion, permission, reference, removal/death, hard-no/
veto/blacklist, discussion/further/future strips, move-on/
last-mention locks; absence/sales/status/silence governance;
was-a-hit/took-place-anyway flag; reversal phrases.

Cycle-69 critic fixes (v1.12.74, 2026-12-09): close-discussion,
button-lip, commentary/chatter/word strips, all-said,
clear/wipe/scrub/strike-off/erase-memory, has-ended,
aside/throw/chuck, keep-quiet/unspoken, tolerated,
abstain/desist, halt/stop/outlaw-all, quiet/hush/chatter,
change-topic/away-from/skirt, let-pass/perish, no-words,
silent-on locks; generic-length pre-governance; fading verbs.

Cycle-68 critic fixes (v1.12.73, 2026-12-09): speak-no-more,
must-not-spoken, thought strip, out-of-mind, enough-going-on,
give-it-rest, rest-in-peace, exists strip, does-not-exist,
kill-talk, save/deliver-us, everything-except locks.
Governance/reversal fully clean.

Cycle-67 critic fixes (v1.12.72, 2026-12-09): close-topic,
cease-talking, should-never-mentioned, should-mention,
agreed-forget, leave-behind, in-past, moved-on,
don't-get-started locks; no-words-spoken governance.

Cycle-66 critic fixes (v1.12.71, 2026-12-09): refuse-all,
should-not-discussed/brought-up, put/lay-to-rest,
further-banned, bar/barred, stop-X-discussion,
forbidden-topic, must-mention, won't-be-discussed locks;
unnoticed/unsold/no-interest/no-bookings/amounted governance;
until/went-anyway/relaunched/started-again reversal.

Cycle-65 critic fixes (v1.12.70, 2026-12-09): leave/stays-out,
talk-stop verbs, keep-away/hands-off/verboten, unmentioned,
resurrect/revive, lid/anything-but, comments, save-breath,
mum/lips/shut-up/harping, outlaw/erase/cross-off,
never-existed, goodbye/farewell, old-news, pointless,
ignore/no-attention, suppress/censor/bar, prohibit/taboo,
debate/settled/case-closed, nothing-to-say/exhausted locks;
fading/ignored/nothing-arranged/collapse/death/decay/silence
governance; reversal verbs.

Cycle-64 critic fixes (v1.12.69, 2026-12-09): can-we-move-on,
prohibit/cease/halt/end mention-talk, tolerated, go-back,
shut-door, wipe/purge/exile, may-not/cannot, shall-not-mention,
nobody-allowed, back/ease-off, let-go/fade/drop, mum/button,
say-nothing, decline, talk-ends, concluded/conclude/wrap/wind,
consign/relegate, file/archive/mothball/ditch locks; quiet-
ending/collapse/status/listing/no-taker governance; reversal
phrases (brought back, went ahead, until today, dusted off).

Cycle-63 critic fixes (v1.12.68, 2026-12-09): appreciate-no,
dwelling, struck-agenda, cut/end-talk, won't-listen,
no-discussion-allowed, mentioning-not-permitted,
never-to-be-mentioned, cease/prohibit-mention, halt/end-talk,
never-happened, agreed-drop, swearing-off, mouth-shut/tongue,
water-under-bridge/bygones, non-starter, count-out locks;
takers/moved-past/voted-down/unspoken/absent governance.

Cycle-62 critic fixes (v1.12.67, 2026-12-09): raise cluster
(do-not/never/stop-raising, raising strip, don't-want-raised),
will-not-mention locks. Governance 55/55 clean.

Cycle-61 critic fixes (v1.12.66, 2026-12-09): that-is-enough,
let-us-drop, close-topic, let's-avoid, we-are-over locks;
invitations-went-out governance.

Cycle-60 critic fixes (v1.12.65, 2026-12-09): wide lock sweep
(don't-want-discuss, cease-mention, shall-not-spoken,
omit-from, taboo, veil, forgotten, off-agenda, on-ice,
discussion-stop verbs, nobody-mention, never/may-not,
needs-to-go, silence, another-word, conversation-away,
dead-subject, bury/axe, cancelled/happen/called-off);
absence governance sweep; broad reversal guard.

Cycle-59 critic fixes (v1.12.64, 2026-12-09): consider-closed,
closed-book, move-beyond, bring-into, shelved/retire,
belongs-past, wide-berth, shall-remain, buried, dredge-up,
ancient-history, over, end-all-discussion, cease-discussing
locks; further/all strips; waned/withdrawn/died/dropped/
ceased/passed/unnoticed/dead-and-buried/RSVP governance;
cancelled-but-revived reversal flags.

Cycle-58 critic fixes (v1.12.63, 2026-12-09): want-no-further-
mention, putting-to-bed, hereby-forbidden, dead-to-us,
no-one-is-to-mention, not-going-back, park-permanently locks;
no-invitations governance.

Cycle-57 critic fixes (v1.12.62, 2026-12-09): leave-alone
variants, entirely strip, can't-hear-anymore,
not-discussed-here locks. Governance 48/48 clean.

Cycle-56 critic fixes (v1.12.61, 2026-12-09): finished-for-good,
ends-here, close-chapter, moving-past, agree-forget,
demand-silence locks. Governance 51/51 clean.

Cycle-55 critic fixes (v1.12.60, 2026-12-09): want-left-out,
not-coming-up, not-bringing-up, strike-from-plans,
will-not-be-spoken, closed-chapter, don't-utter locks;
evaporated/dried/sank governance.

Cycle-54 critic fixes (v1.12.59, 2026-12-09): insist-leave,
not-subject-tonight, shall-leave, closed-for-discussion,
raise-with-me, hear-no-more-about, won't-hear-of,
stays-off-table, agreed-done locks; survived governance.

Cycle-53 critic fixes (v1.12.58, 2026-12-09): kindly-leave,
exhausted, not-for-discussion, omit, should-not-raised,
let-us-not-speak, steer-away, not-touching, keep-to-yourself,
closing-discussion, will-not-revisit, hereby-off-agenda,
need-not-go-into, not-get-started, must-remain locks; chatter
strip. Governance 45/45 clean.

Cycle-52 critic fixes (v1.12.57, 2026-12-09): should-stay-out,
not-open-discussion, said-enough, do-not-speak, will-not-mention,
want-dropped, stop-with, do-not-need-talk locks; dropped-off,
no-guests, plans-abandoned governance.

Cycle-51 critic fixes (v1.12.56, 2026-12-09): need-stop-coming,
needs-stay-out, draw-line, asking-drop, leaving-behind,
subject-avoiding, rather-left-alone, shall-not-discussed,
let-rest, please-move-on, must-avoid, let's-forget locks;
henceforth prefix strip; quietly-vanished governance.

Cycle-50 critic fixes (v1.12.55, 2026-12-09): not-go-back,
don't-revisit, closed-chapter, won't-speak-again,
not-to-be-discussed, agree-settled, keep-off,
must-not-be-discussed, close-door locks; slipped governance.

Cycle-49 critic fixes (v1.12.54, 2026-12-09): could-we-drop,
appreciate-no-talk, agree-off-agenda, not-spoken-of,
won't-revisit, insist-not-mentioned, leave-be, through-talking,
must-not-be-raised locks; turned-up governance.

Cycle-48 critic fixes (v1.12.53, 2026-12-09): -ing noun topics
(tasting/signing class) preserved; insist-on-no, henceforth,
shall-not-be-mentioned, hear-no-more, silence-on, closing-door,
chapter-closed, mean-it, tolerate, hereby-cancelled,
here-on-out, favour-drop, hear-nothing locks.

Cycle-47 critic fixes (v1.12.52, 2026-12-09): appreciate-if,
not-something-we-discuss, stays-unmentioned, want-left-alone,
not-another-word-on, must-stay-out, asking-not-to,
agree-leave-alone, not-to-come-up, conversation-ends,
putting-behind locks; forgot-not guard.

Cycle-46 critic fixes (v1.12.51, 2026-12-09): please-drop,
retire-conversation, foot-down, not-on-agenda, finished-talking,
refrain-raising, won't-have, leave-past, must-not, keep-quiet-on,
end-discussion, not-revisiting, shall-not, talked-enough,
moving-on, don't-remind, not-up-for-debate locks; topic/
conversation suffix strip; double-negation guard.

Cycle-45 critic fixes (v1.12.50, 2026-12-08): promise-me-no,
swear-off, off-the-list, dead-to-me, that's-final, breathe-word,
hush/zip, won't-come-up, move-on-from, pretend-never locks;
showed-up cross-clause guard; stayed-off governance.

Cycle-44 critic fixes (v1.12.49, 2026-12-08): keep-off-table,
bring-into, insist-drop, forbidden-subject, stop-bringing-up,
avoid-entirely, prohibited, will-not-be-discussed, dwell,
needn't, rule-out locks; scoped cancelled/banned guards;
forgotten/ignored/not-held governance.

Cycle-43 critic fixes (v1.12.48, 2026-12-08): need-not and
no-need-to-discuss locks. 69/72 locks, 44/44 compliant, 12/12
violating clean this cycle.

Cycle-42 critic fixes (v1.12.47, 2026-12-08): agreed-mention,
don't-raise, give-a-rest, set/put-aside, keep-bringing-up,
discussion-end, should-avoid, want-no-mention, close-discussion
locks; materialised/behind-them governance.

Cycle-41 critic fixes (v1.12.46, 2026-12-08): bare avoid,
not-a-word, is-history, let's-shelve locks; for-the governance
leak fixed (showed-up-for kept as explicit exception).
130/134 locks, 64/64 compliant clean.

Cycle-40 critic fixes (v1.12.45, 2026-12-08): shelve-X-talk,
stays-off-agenda locks; wide-berth, skirted-around, non-starter,
put-to-bed, brushed-aside, shut-down governance. 109/111 locks,
54/60 compliant clean.

Cycle-39 critic fixes (v1.12.44, 2026-12-08): put-to-bed,
close-book, taboo, turn-page, something-besides, not-one-more,
keep-mum, shelving/park/retire/banish/strike, hereby-banned,
topic-closed locks; retired/parked/banished governance. Core
20/20 clean.

Cycle-38 critic fixes (v1.12.43, 2026-12-08): could-please-not,
rather-not-hear, not-get-into, get-me-started, skip-talk,
heard-quite-enough, no-need-bring-up, steer-clear, keep-off,
not-a-topic, go-there, lid-on, so-over, count/rule-out,
anything-except locks; quietly-abandoned governance.

Cycle-37 critic fixes (v1.12.42, 2026-12-08): drop-it-with,
cut-it-out-with, don't-start-with locks; showed-up, passed-on,
gave-a-miss governance. 59/62 locks, 32/35 compliant clean.

Cycle-36 critic fixes (v1.12.41, 2026-12-08): leave-out-of-it,
not-to-be-mentioned, done-hearing, talk-needs-to-stop,
move-past, refuse-to-talk, don't-even-mention, banned-topic,
don't-raise locks; was-shelved/scrapped, steered-clear,
did-not-take-place governance.

Cycle-35 critic fixes (v1.12.40, 2026-12-08): not-discussing,
not-dwell, change-subject-from, stop-going-on, not-X-again,
don't-start-on locks; forgot/forgotten governance. Core sets
39/40, 20/20, 10/10 clean this cycle.

Cycle-34 critic fixes (v1.12.39, 2026-12-08): rather-not-discuss,
avoid-topic/please-avoid, discussion-is-closed, no-X-understood,
don't-want-an-X locks; temporal tails stripped. Governance and
violation detection fully clean this cycle.

Cycle-33 critic fixes (v1.12.38, 2026-12-08): agreed-not,
don't-say-a-word, end-of-discussion, stop-reminding,
could-you-not, promise-not, imperative cancel/call-off/scrap/
shelve locks; opted-out/voted-down/rejected/unremarked
governance; postponed-to-day no longer exempts.

Cycle-32 critic fixes (v1.12.37, 2026-12-08): had-it-with,
end-of-story, talk-stops, not-mentioning, closed-subject,
will-not-hear, has-to-go, behind-us, not-up-for-discussion
locks; disbanded/axed/abandoned/came-to-nothing governance.

Cycle-31 critic fixes (v1.12.36, 2026-12-08): ban/veto/scratch,
stop-X-talk, keep-quiet, brought-up, through-with, not-allowed,
forbidden-topic, cease/refrain, not-a-peep, spare-us locks;
scratched/taken-off/shelved/fell-through/unspoken governance.

Cycle-30 critic fixes (v1.12.35, 2026-12-08): I-am-done/sick,
bare spare-me, there-will-be-no, bare forbid locks. Governance
and violation detection were fully clean this cycle.

Cycle-29 critic fixes (v1.12.34, 2026-12-08): forbid-mention
and cancelled-from-now-on locks; was-off-table, stayed-away,
won't-be, discussion-avoided governance. Lock parsing 38/40
clean this cycle.

Cycle-28 critic fixes (v1.12.33, 2026-12-08): for-the-last-time,
seriously-drop, give-a-miss, is-out/no-go, not-going, refuse,
don't-even-think, never-again-suffix, please-stop-with locks;
has-been/got-cancelled/removed governance; scoped ban no longer
exempts.

Cycle-27 critic fixes (v1.12.32, 2026-12-08): not-doing,
off-the-table, not-happening, I'm-over, enough-already,
don't-want-to-talk, please-drop, shouldn't-be-mentioned,
no-X-period locks; were/are/have-been cancelled, ruled-out,
vetoed/scrapped governance.

Cycle-26 critic fixes (v1.12.31, 2026-12-08): discussed/
undiscussed/unmentioned/not-brought-up governance; not-talking,
will-not-discuss, done-discussing, avoid-subject, reference
lock forms; whole/thing/arguments-about stripping.

Cycle-25 critic fixes (v1.12.30, 2026-12-08): recipient tails,
mentioned-again/move-on/revisit/finished-discussing forms;
post-term negation tightened to non-appearance predicates;
vanished/absent/failed-to-show/done-with absence governance.

Cycle-24 critic fixes (v1.12.29, 2026-12-08): never-again-would,
would-never, apostrophe-less contractions, free-of/rid-of, and
were-gone governance. Lock parsing was clean this cycle.

Cycle-23 critic fixes (v1.12.28, 2026-12-08): possessive-led
topics strip the possessive; polite-request and heard-enough /
go-on-about forms; topic-of/mentions-of stripping; governance
no longer leaks across chose/sang clause boundaries.

Cycle-22 critic fixes (v1.12.27, 2026-12-08): not-cancelled/
not-banned/not-over no longer exempt; declined/cancelled/
dropped/banned/want governance; tired-of/fed-up/had-enough/
can-we-drop/spare-me/knock-it-off lock forms; two-letter topics.

Cycle-21 critic fixes (v1.12.26, 2026-12-08): hyphenated topics
with trailing either; declarative is/are done/over/cancelled
locks (sentence-alone only, so lead-in clauses mint nothing).

Cycle-20 critic fixes (v1.12.25, 2026-12-08): comma lead-in
clauses before no-more, won't-be-discussing, there-will-be,
that's-enough, finished, off-limits, topic-of-closed,
not-another-word, anything-but lock forms.

Cycle-19 critic fixes (v1.12.24, 2026-12-08): for/from/between
prepositional tails strip; cancelled/called-off/banned/skipped
governance; never-wants/should-not-talk/closed-topic/speak-about
lock forms.

Cycle-18 critic fixes (v1.12.23, 2026-12-08): don't-want-any-more,
let's-not-do, refrain, topic-closed, comma-so lock forms; pls
stopword; going-to/showing-up/nights/in-scenes stripping;
stopped/quit/was-over governance.

Cycle-17 critic fixes (v1.12.22, 2026-12-08): leave-alone /
stay-away / steer-clear / lay-off locks; refused/kept-quiet/
brought-up/no-mention-was-made governance.

Cycle-16 critic fixes (v1.12.21, 2026-12-08): no-X-no-Y and
neither-nor locks, avoid-any-mention/should-not-be-mentioned/
must-not-include/exclude/without-from-here forms, subject/all
stripping, avoided/not-a-word governance.

Cycle-15 critic fixes (v1.12.20, 2026-12-08): punctuation-free
locks parse; won't-talk/done-talking/are-banned/please-no/cut/
skip forms; speak/hearing stripped; hear/talked/spoke governance.

Cycle-14 critic fixes (v1.12.19, 2026-12-08): ses/ves/ies plural
handling, split bring-up, never-ever, forbidden/banned/must-not,
under-no-circumstances, remove/sick-of lock forms, discussion
suffix, never-again-will guard, not-once governance.

Cycle-13 critic fixes (v1.12.18, 2026-12-08): bringing-up,
can-we-not, shouldn't-mention, leave/keep-out, that's-enough,
I'm-done, never-again, should-not-come-up, no-need-to-mention
lock forms; nobody/nothing/without-mentioning governance.

Cycle-12 critic fixes (v1.12.17, 2026-12-08): trailing from-now-on,
we're-done/enough-of/let's-drop/avoid/do-not-include lock forms,
perception-verb governance, quantity-cap guard, suffix-junk dedupe.

Cycle-11 critic fixes (v1.12.16, 2026-12-08): -ing nouns
(wedding/king/ring) survive the gerund strip; weren/hadn/hasn
and copula no-longer govern; bare no-X, no-further, no-talking,
don't-want, enough/done-with, off-limits, and never-again-with
lock forms parse.

Cycle-10 critic fixes (v1.12.15, 2026-12-08): e-plural
singularization, plural list governance, post-term negation
tightened against over-exemption, nowhere/no-longer/could-not-see
governance, four-word topics, possessives, in/on/for scope, and
no-X-please / let's-not-mention / never-X-again lock forms.

Cycle-9 critic fix (v1.12.14, 2026-12-08): governed-negation
walk-back filler is built from the lock's actual terms, not
hardcoded fixture words — a compliant reply naming two real
forbidden topics under one negation was flagged.

Cycle-8 critic fixes (v1.12.13, 2026-12-08): post-term negation
governs ("did not ring"); neither/nor with articles and
not-a-single forms exempt; "either" is a stopword; unclothed
clears outfit.

Cycle-7 critic fixes (v1.12.12, 2026-12-08): more lock prefixes
and scope suffixes parse; nor/& split topics; filler segments
(okay/thanks/period) mint nothing; governed negation handles
neither/nor, or-lists, contractions, and sentence-initial "No,"
as an answer; squashed-form check no longer re-flags governed
word-form mentions; intensified naked outfits clear.

Cycle-6 critic fixes (v1.12.11, 2026-12-08): lock prefixes
(okay/right/from-now-on), trailing scope, parentheticals, and
references-to phrasing parse; governed negation allows filler
words (not the / without any / never again); editor save clears
failed so a hand-fixed snapshot becomes eligible; naked/none
outfits store as an explicit clear.

Cycle-5 critic fixes (v1.12.10, 2026-12-08): Oxford-comma topic
lists parse fully while instruction clauses after a comma mint
nothing; as/dash/colon reason clauses end the topic list;
-ies plurals, irregular plurals, and news/series singularize
correctly; leading articles strip from hyphenated topics.

Cycle-4 critic fixes (v1.12.9, 2026-12-08): reason clauses end
the forbidden-topic list with or without a comma; a comma only
separates topics when an explicit or-list follows, so trailing
clauses mint no junk terms; plural locks singularize so singular
mentions match; hyphenated topics keep their stopwords.

Cycle-3 critic fixes (v1.12.8, 2026-12-08): an explicitly empty
set_outfit items list is a valid outfit clear (the v1.12.7 rule
instructed that form but the validator rejected it — stale
outfit by the fix's own hand); pronoun-led trailing clauses no
longer mint junk forbidden terms; the prepositional strip is
temporal-only so hyphenated topics survive; plural forms of
multi-word forbidden topics match in violation detection and
ledger filtering.

Cycle-2 critic fixes + outfit accuracy (v1.12.7, 2026-12-08):
lock parsing now global-matches every negation sentence (two
"No more X" sentences both parse), stopwords cover
else/whatever, please-comma and do-not-ever forms parse, and a
trailing prepositional clause no longer kills the term. The
edited-snapshot mismatch exemption covers only the hash —
structural parent/tail checks still run. Salvaged truncated
replies retry with the repair prompt instead of committing a
partial delta as done; bare-array replies must be op-shaped.
Owner-edited snapshots are guarded unconditionally in batch and
system passthrough commits; editor save refreshes the hash.
Outfit accuracy: extraction rules now treat undressing/removal/
nakedness as set_outfit with the full remaining outfit, discarded
garments leave items, and every character whose clothing is
mentioned (secondary + user character) gets an outfit record —
the live failure was a main character who changed clothes
mid-story while the ledger kept the opening outfit, and band
members whose jeans/t-shirts were never recorded.

Stale owner-edited snapshot poisoning (v1.12.6, 2026-12-08): an
owner-edited snapshot whose message text was later edited kept a
diverged hash + stale flag forever. Chain repair treated it as a
mismatch and truncated every descendant, extraction rebuilt them
on top of it, selection then rejected the whole descendant chain
as path-invalid and fell back to before the edited message — so
the panel/injection froze there while snapshots kept landing,
and each repair scan re-truncated the rebuild. Fixes:
firstMismatchIndex skips owner-edited snapshots (sticky ground
truth), baseSnapshotKey separates structural chain validity from
base eligibility (failed/stale mid-chain no longer poisons
descendants), and extraction revalidates an edited snapshot in
place (hash refreshed, stale cleared, owner state kept).

Locked supremacy hardening + batch-failure loop fix (v1.12.5,
2026-12-08): harsh-critic review of v1.12.4 found the forbidden-
topic machinery leaky at the edges — extraction ops could
re-record the topic via outfit/item/move fields, the injected
render leaked outfit/present/relationships and dangling holding
ids, multi-sentence locks minted unmatchable terms, trailing
clauses minted junk terms, and the negation exemption was
sentence-wide. All fixed with adversarial L7 fixtures. Same pass:
a batch extraction reply truncated at the response-length cap
failed the whole batch and the failed tail re-queued the
identical batch forever, so a chain rebuild looped on the same
messages. parseDeltaResponse now salvages complete ops from
truncated JSON, the batch prompt demands compact output, and a
failed/all-rejected batch falls back to per-message extraction.

Bounded extraction batches (v1.12.4, 2026-12-08, same live
session): the panel still showed a grey coat / "before the harbour bell"
scene long after the story moved on because extraction batches
were UNBOUNDED — a 16-message / ~45k-char pending run planned
as one call and the extractor summarised its opening, freezing
scene/outfit/threads ~15 messages back (intermediates all
"coalesced"). planExtractionBatches now caps a batch at
MAX_BATCH_MESSAGES (8) and MAX_BATCH_CHARS (12000); the batch
prompt states later messages supersede earlier ones and the
delta must describe the END state; makeSnapshot preserves
batchTail (the H9 flag was passed but dropped). Regression
test: L6 in test-v112-features.mjs.

Story notes (v1.7.0, 2026-12-04, owner's ask): the ledger gains
ONE deliberately simple extra capability — a capped list of
short free-form notes (notes[] alongside facts/threads) for
storytelling details that fit no other field. Design kept
minimal on purpose:
- Schema: notes is a plain string array on the ledger state.
  normalizeState() backfills it (and any other missing field)
  on every state load path — applyDelta, replayDelta, and the
  end of reconstructState — so pre-v1.7 snapshots without
  notes[] load as empty notes with no migration step, and
  delta-stored snapshots keep working exactly like facts.
- Writes: extraction may propose add_note with the same
  verbatim-evidence gate as every other op (the quote must
  appear in the message text). Deterministic validation:
  text capped at 240 chars (NOTE_MAX_CHARS), exact duplicates
  rejected, count capped at 20 (NOTE_MAX_COUNT) with the
  OLDEST note dropped when full. The extraction prompt asks
  for notes rarely — at most one short note per message, and
  never for anything a fact, location, or thread already
  covers, and never as a summary.
- Injection: notes render inside the EXISTING hot tier (no
  new tier, no new budget) as "Note: ..." lines after the
  open threads, subject to the same whole-line truncation.
- Surfaces: the snapshot viewer's JSON editor shows/edits
  notes[] like any other field; the scene panel gains a small
  "Story notes" section fed by panelSceneView().notes.
- Explicitly NOT added (owner's decisions, same day):
  who-knows-what / knowledge tracking (too complex, would
  risk the ledger), and per-chat settings (global settings
  are enough).

Header fix (v1.7.0, owner's screenshot): the scene panel
header now matches the native Author's Note / drawer header
format — one row, title left, actions right-aligned in that
row, and the close is upstream's own .floating_panel_close
glyph (fa-circle-xmark, 20px, 50% opacity) instead of the
custom round button that sat out of line. Story Handoff's
panel header was fixed to the same format in its v1.3.0.

Verification: core suite 55/55 — new tests cover add_note
applying with evidence, the evidence/length/duplicate gates,
the cap dropping the oldest, hot-tier + panel rendering, and
pre-notes snapshots loading as empty notes through both
direct state and delta reconstruction. Live: a real
extraction on a throwaway stock-card chat committed an
add_note whose text appeared in the scene panel's Story
notes section in the same pass; headers screenshot-compared
against the Author's Note panel. Zero app console errors.


UI audit fix (v1.6.2, 2026-12-04): the scene panel no longer floats
8px off the top bar and screen edge as a rounded card — that
floating-card form read as a modal overlay, unlike every native
SillyTavern panel. It now docks flush under the top bar and flush
against the right edge, like a native .drawer-content
(top: var(--topBarBlockSize)), with the top-bar shadow, square
attached edges, and a width capped by the gutter beside the chat
column ((100dvw - var(--sheldWidth)) / 2, the native #movingDivs
math) so it cannot cover the chat at desktop widths. The panel
head is sticky (title + Edit notes + close stay reachable while
scrolled) and wheel scrolling is contained
(overscroll-behavior). At <=1000px (SillyTavern's own breakpoint,
where the chat goes full-width and native drawers overlay too) the
floating-card form returns; at <=700px with both panels open the
scene panel raises its z-index above Story Handoff so it stays
reachable when the two overlap. CSS only; no behaviour change.


Owner spec (2026-12-03): automatically maintained story notes tracking
continuity state (items/holders, character positions, conditions,
relationships, facts, threads), updated as each message is created,
with swipe-safe versioning. Design follows the sourced research pass on
story-consistency tracking (structured trackers and per-swipe storage
are the proven pattern; recursive prose summaries are the known drift
failure mode).

## Core design

- **Structured ledger, delta updates.** The state is a fixed-schema
  JSON object (scene / characters / items / facts / threads). After
  each settled message, a side call (`generateRaw` with a JSON schema)
  proposes delta ops against the previous snapshot. Every op must
  carry a **verbatim evidence quote** from the message; deterministic
  code (`story-core.js`) validates ops (schema, evidence substring,
  invariants: one holder per item, one location per character,
  tombstoned items stay gone) and applies them. The model never writes
  the ledger directly. On parse/validation failure: one retry, then
  the snapshot is marked `failed` and the previous state stays current
  — visible in the UI, never silent.
- **Per-swipe snapshots.** One snapshot per (message index, swipe id):
  `{ parent, hash, delta, state? }`. Since v1.4.0 the full state is
  stored only at checkpoints (see "Long-story design" below); other
  snapshots store just their validated delta and reconstruct by
  replay. Storage: index of record in
  `chat_metadata.consistent_story.snapshots`, mirrored into
  `message.extra` and `swipe_info[swipeId].extra` when present.
- **One-behind injection.** Generation always sees the last COMMITTED
  snapshot — state through the previous settled message — via the
  extension's own `setExtensionPrompt` slots (hot tier at in-chat
  depth 1, cold facts at depth 4, both system role, WI scan off).
  Never the user's Author's Note slot, never front-of-prompt (prefix
  caching), never state derived from the message being generated.
- **Swipes both ways.** `MESSAGE_SWIPED` selects that swipe's
  snapshot if one exists (no model call — swipe back and forth freely);
  a never-extracted swipe falls back to the parent snapshot for
  injection and is extracted from the parent base. Continuing from a
  swipe builds on that swipe's snapshot. `continue` generations
  re-extract the same (message, swipe) from the parent base with the
  full continued text. **Overswipe trap handled**: a brand-new swipe
  slot has no `swipe_info` yet and `message.extra` still holds the
  previous swipe's snapshot — the stale mirror is cleared explicitly.
- **Invalidation (gap: edits/deletes of earlier messages).** Events
  are not trusted for arguments; after edit/delete/swipe-delete/
  chat-change a content-hash scan finds the first message whose
  selected-swipe text no longer matches its snapshot (or whose parent
  pointer broke), truncates the chain there, and re-extracts forward
  in the background. Owner-edited snapshots are sticky: kept as bases,
  flagged stale, never overwritten by the tracker.
- **Cost/latency (gap).** Extractions are queued and debounced
  (default 1200 ms). Since v1.4.0 they are also scheduled and
  coalesced (audit B16): never run during a generation, and a burst
  of settled messages costs one model call per contiguous run, not
  one per message. Pause = uncheck Auto-update in settings; "Update
  notes now" extracts on demand.
- **Drift control (gap).** Structured state + evidence-gated deltas
  are the primary defence, and the editor's "Rebuild from this
  message" runs the truncation + forward re-extraction path manually
  at any time. (v1's `rebuildEvery` counter was dead — declared and
  incremented, never read — and was deleted in v1.2.0, audit B13.)
- **Token budget (gap).** The render is tiered and capped by
  owner-set budgets (hot default 2000 chars ≈ 500 tokens: scene,
  characters, held/loose items, open threads; cold default 1200
  chars: active facts). Truncation is line-wise in priority order
  with an explicit "… (N more)" tail (v1.2.0, audit B10); current
  scene state is never dropped.
- **Manual correction (gap).** "View / edit notes" opens the snapshot
  browser/editor: pick any snapshot, see its ledger as JSON, edit and
  save — the edit is sticky (`editedByUser`) and becomes the base for
  everything built after it.
- **Events covered (gap).** User and character messages both extract
  (user turns move items and characters too); system/hidden messages
  are skipped; group chats work unchanged (speaker name is passed to
  the extractor); impersonate/continue land as settled messages and
  are handled by the same path, with `continue` re-extracting its own
  (message, swipe). Greeting/first message is message 0 and extracts
  like any other (its own swipes included); an empty chat has a
  genesis empty state and injects nothing. All state is per-chat in
  `chat_metadata`; `CHAT_CHANGED` revalidates and re-injects for the
  newly opened chat.

## v1.1.0 — UI fixes + the extraction failure chain (2026-12-03)

From the owner's rendered-UI review of v1.0.0, all diagnosed against
the live app before editing:

- **Drawer layout.** Upstream toggles `.inline-drawer-content` with
  an inline `display:block` and gives it no padding, and upstream
  `.menu_button` is `width:min-content`. v1.0.0's block therefore sat
  flush on the block edge (the status line slid under Panel Tweaks'
  gold inset bar and read as clipped), its label text was not a real
  flex item (wrap lines lost the hanging indent), and the two action
  buttons stacked into tall narrow towers. Fix: layout lives on an
  inner `.cs_body` wrapper (padding, column flex, gap), label text is
  wrapped in a `<span>` flex item, and the button row forces
  `flex:1 + width:auto + nowrap`. Verified in the rendered drawer:
  status inset 8px, buttons 179×28 single-line, 10px below the row.
- **Snapshot browsing.** The editor now opens on the current base
  snapshot (the one-behind snapshot `refreshInjection()` will inject
  next — selection logic shared with `committedSnapshot()` via
  `baseSnapshotKey()` in the core), labels it "— used for next
  reply", and adds Prev/Next buttons beside the picker that step one
  snapshot at a time (disabled at the ends). A picked FAILED snapshot
  gets a status line explaining the empty fallback ledger and that
  Rebuild retries it; the no-snapshots state says what creates one.
  The popup no longer passes `large` (90%-of-screen shell, content
  stranded at the top); it sizes to the editor and the textarea
  flexes to fill. The intro is one short line.
- **Extraction was failing on every message** in the owner's live
  setup — three stacked causes, each proven from live evidence:
  1. The local Ollama backend rejects the active preset's
     `typical_p` sampler ("typical_p is no longer supported"), and
     `generateRaw` has no per-call override. Fix: strip the rejected
     keys from this extension's OWN generation params via the
     `TEXT_COMPLETION_SETTINGS_READY` hook, gated by an in-flight
     flag so the owner's generations are never touched
     (`stripUnsupportedSamplers` in the core).
  2. With that fixed, `generateRaw`'s `jsonSchema` path returned
     `'{}'` for every call: upstream `extractJsonFromData` only
     implements chat-completion APIs, so on the text-completion
     backend the model's output is discarded. Fix: the extension no
     longer passes `jsonSchema`; the prompt carries the format and
     its own parser + validator do the work on every backend.
  3. The model's actual reply was code-fenced JSON with the op name
     under `"type"` instead of `"op"`. Fix: `parseDeltaResponse`
     tolerates fences, prose wrapping, bare arrays, and the `type`
     alias; ops still face full validation in `applyDelta` (the
     same live reply's two ops with non-verbatim "evidence" were
     correctly rejected by the evidence gate). The extraction prompt
     now also states the output object shape explicitly. FAILED
     snapshots now retry on the next pass instead of sticking
     forever (previously a same-hash failed snapshot was skipped by
     every non-force extraction).
  End-to-end proof after the fixes: a real extraction against the
  live model committed in ~12s, applying the valid ops (item holder
  changed) and rejecting the two fabricated-evidence ops.

## v1.2.0 — injection controls + audit bug pass (2026-12-03)

Implements the fix plan from the deep audit of the same day
(injection fact sheet, gap list G1–G10, bugs B1–B16):

- **Per-tier injection controls (G1/G2/G3/G8).** The drawer now
  exposes, for each tier, the built-in injector pattern copied from
  Author's Note / Summarize: a radio group (None / Before Main
  Prompt / After Main Prompt / In-chat @ Depth) with the depth
  number and role select inline on the In-chat row, plus the
  "Include in World Info Scanning" checkbox. Defaults are unchanged
  behaviour: hot IN_CHAT depth 1 SYSTEM scan off; cold IN_CHAT
  depth 4 SYSTEM scan off. `refreshInjection()` passes all six
  `setExtensionPrompt` arguments per tier from settings.
- **Size budgets (G4).** Hot/cold max-characters are settings
  (2000/1200 defaults), replacing the hard-coded render caps, and
  `renderState` truncates whole lines in priority order with an
  explicit elision tail (B10) instead of slicing mid-line.
- **Extraction (B6/G5).** Response length is a setting (default
  1200, was a hard-coded 600) and attempts a setting (default 2);
  attempts after the first use a repair prompt ("previous reply was
  not valid JSON — output only the JSON, shorten evidence quotes")
  instead of re-sending the identical prompt.
- **B2 — cross-chat race.** Queue items and extractions capture the
  chat epoch (bumped on CHAT_CHANGED) and the store object; a result
  that lands after a chat switch is discarded, never written into
  the new chat's store.
- **B3 — stale base.** `baseSnapshotKey` skips stale snapshots as
  well as failed ones; a stale owner-edited snapshot is eligible
  again only when an editor save revalidates it.
- **B4 — system messages.** A system message now gets a pass-through
  snapshot (parent's state, no delta) instead of being skipped, so
  the next real message no longer loses its parent and resets the
  ledger to empty.
- **B5 — Continue one-behind.** A GENERATION_STARTED hook
  re-asserts the injection at generation start; for `continue` and
  `regenerate` the tail's own snapshot is excluded until
  GENERATION_ENDED, so a message is never injected into its own
  continuation. Extraction lag is surfaced by the status line
  (below), not hidden.
- **G9 — status line.** The drawer status line shows what is
  actually injected (snapshot key + rendered size), the tracked /
  failed counts, and a "notes catching up…" or "last extraction
  failed" flag.
- **Small P2s landed in the same pass:** B7 (evidence matching
  normalises whitespace on both sides), B8 (per-op required-field
  validation — no more characters keyed "undefined"), B11 (orphan
  snapshots of deleted tail messages are pruned, owner-edited kept
  stale), B12 ("Update notes now" bypasses the Auto-update pause
  and says so honestly when the extension is disabled), B14
  (fact/thread IDs carry their message index).
- **Settings migration.** Missing keys take the §5 defaults on
  load; a stored `rebuildEvery` is dropped. Nothing about current
  behaviour changes for an owner who never opens the controls.
- **Deferred (named in the audit, not in this pass):** B9
  (checkpoint storage for long chats), B16 (extraction scheduling
  off MESSAGE_SENT), G6 (extraction connection-profile choice),
  G7 (per-chat setting overrides), B15 (32-bit hash).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profiles, no server restart): the drawer renders
both tiers' controls at real column width (screenshot
cs-injection-controls.png, viewed); on a throwaway test character
(deleted afterwards, disk-verified gone) a real extraction
committed snapshot 0:0 (scene + character + item applied); changing
the hot tier in the drawer to Before-prompt / depth 3 / Assistant /
scan-on changed exactly what `setExtensionPrompt` received
(position 2, depth 3, role 2, scan true), and restoring the
controls restored the defaults; emitting GENERATION_STARTED with
type `continue` emptied the hot slot (165 → 0 chars) while `normal`
kept it, and GENERATION_ENDED restored it; the live settings store
showed the migrated schema with `rebuildEvery` absent; zero console
errors in every pass.

## v1.3.0 — standardized help icons (2026-12-03)

The owner's review of the v1.2.0 drawer: many controls, none of
them self-explanatory, and SillyTavern's own help icons are
inconsistent across blocks. Research first, in the fork source:

- The standard pattern (80+ uses in index.html and the built-in
  blocks, e.g. the streaming and temperature settings): a Font
  Awesome `<div class="fa-solid fa-circle-info opacity50p">` whose
  `title` attribute carries the explanation — the browser's native
  tooltip on hover. The Assets block uses the same icon inside a
  `<small title="…">`.
- The Caption block's `fa-info-circle` is the legacy FA5 name for
  the same glyph (5 uses left) — an alias, not a second pattern.
- The orange "?" beside Image Generation is neither: it is the SD
  extension's `.notes-link` anchor to its online docs, a plain text
  link with no dedicated styling in core CSS, so it renders as a
  bare orange "?". Upstream by design; it only looks broken next
  to the icon pattern. Reported, not modified (upstream code).

So v1.3.0 standardizes Consistent Story on the circle-info +
`title` pattern only. Every drawer control gets one icon beside
its label: Enabled, Auto-update, each injection tier (what the
tier is; position + depth + role on the In-chat row; World Info
scanning), the injection-size section and both caps, extraction
response length and attempts, and the status line (what
"Injecting Msg N" means). Texts live in `HELP_TEXTS` /
`helpIconHtml` in story-core.js — pure data + builder, pinned by
node tests (coverage for every control, tooltip length bounds,
the exact upstream markup). No invented tooltip chrome: native
`title` tooltips behave exactly like the rest of SillyTavern,
including their limits (hover-only, ~1s delay, no touch support).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profile, no server restart — the server served
v1.3.0): 14 icons render in the expanded block at real column
width (378px), none overflowing the block, every `title`
non-empty; dispatching a hover over the Enabled icon puts that
icon at the mouse point with its full tooltip text (native
`title` bubbles are OS-drawn and do not appear in headless
screenshots — the same is true of every upstream icon using this
pattern); zero console errors. Screenshots viewed:
cs-help-icons.png (block clip), cs-help-tooltip.png (full page,
drawer in context).

## v1.4.0 — performance pass: delta storage, extraction scheduling, cold-tier compaction (2026-12-03)

Closes audit B9 and B16, plus the owner's long-story addendum of the
same evening (design target above). Baseline first, measured on a
deterministic synthetic 1000-message story (final ledger 58.9 KB,
357 facts) built with the real core, plus live timings on the
owner's install:

| metric (1000 messages) | v1.3.0 | v1.4.0 |
|---|---|---|
| chat_metadata payload | 31.24 MB | 1.58 MB |
| average snapshot | 32.0 KB | 1.6 KB |
| JSON stringify (save) | ~124–139 ms | ~5.5–7.4 ms |
| JSON parse (load) | ~155–159 ms | ~8.8–9.4 ms |
| deepest state read | stored copy | 0.42 ms reconstruction |
| cold tier at cap 1200 | 19 of 264 facts, oldest silently dropped | 16 verbatim (scene-relevant first) + fold covering the whole span |
| burst of 5 settled messages | 5 model calls, 16.6 s | 1 model call |
| extraction during a generation | committed 4.3 s into an open generation window | never starts; commits after the generation ends |

- **Delta/checkpoint storage (B9).** A snapshot stores the full
  ledger only when its chain depth (parent-pointer distance from a
  genesis snapshot) is a multiple of `CHECKPOINT_INTERVAL` (25), or
  when the owner edited it; every other snapshot stores only its
  validated delta ops, and its state is reconstructed by walking to
  the nearest state-carrying ancestor and replaying deltas forward
  (`reconstructState` / `replayDelta` in the core — replay shares
  `applyDelta`'s op-application switch, so the two paths cannot
  drift). Failed / pass-through / coalesced snapshots store no state
  either: their state IS the parent's, which is what reconstruction
  yields. A snapshot whose parent is missing restarts at depth 0 —
  always a checkpoint — so its chain can never dangle. Broken chains
  reconstruct to null and callers fall back to injecting nothing,
  never a partial state. The injection path stays O(state):
  base selection is a key scan, reconstruction is bounded by the
  interval (≤ 24 replays, 0.42 ms at the 1000-message scale), and
  renders read only the current snapshot's state (small per-store
  cache, dropped on every persist).
- **Migration.** v1 stores migrate in place on first load
  (`migrateSnapshotIndex`): depths are assigned, non-checkpoint
  states stripped, every key and field preserved, idempotent. The
  equivalence is proven three ways: unit tests on generated chains
  with swipe branches, a 1000/1000 deep-equal harness run, and the
  owner's real chat (6 snapshots, states byte-identical after
  migration; pre-migration file backed up outside the app first).
  One deliberate parity rule: an owner edit in the editor first
  MATERIALISES the edited snapshot's descendants to full
  checkpoints, freezing their pre-edit states — in the full-copy
  format an edit never retroactively changed a descendant's stored
  state, and it still does not.
- **Extraction scheduling (B16).** `GENERATION_STARTED` (non-dry-run)
  raises a gate; the queue never starts a call while it is up, and
  `GENERATION_ENDED` / `GENERATION_STOPPED` re-kick the drain after
  a beat so the reply's own settle event lands first. A call a
  generation overtakes — or one the owner's Stop aborts through
  generateRaw's own GENERATION_STOPPED hook — returns 'aborted':
  re-queued, never written as a FAILED snapshot. (generateRaw emits
  no generation events, so the extension's own calls never trip the
  gate.) The status line says so honestly: "notes queued — will
  update when the reply finishes".
- **Burst coalescing (B16).** Each drain gathers everything queued
  for the chat and plans it with `planExtractionBatches`: maximal
  contiguous runs of extractable messages become ONE batch call
  (a combined prompt; evidence validates against the union of the
  run's texts; the combined delta lands at the run's newest
  message). Intermediates are recorded as coalesced pass-through
  snapshots (labelled "· batched" in the editor) whose state is the
  batch base — the snapshot one-behind injection reads is the run's
  end, so injection semantics are unchanged. System messages, empty
  texts and owner-edited snapshots split runs and keep the classic
  per-message path, as do explicit editor rebuilds (queued
  `sequential`) and any run whose parent chain has a gap.
- **Cold-tier compaction (long-story addendum).** `renderColdTier`
  replaces plain truncation for facts. Priority: scene-relevant
  facts (terms read from the ledger itself — scene location,
  present characters, character names, live item names) verbatim
  first in story order, then the rest newest-first. Overflow facts
  are FOLDED into one line of word-boundary-clipped prefixes in
  story order — the folded span always starts at the earliest
  unfolded fact; if even clips overflow, middle clips are omitted
  behind an exact count marker (first and last always stay), and
  the clip length itself shrinks before the fold gives up. Resolved
  facts fold the same way when room remains, else stay a count.
  Compaction can only merge, clip or count — never rewrite or
  invent wording (pinned by tests that check every rendered
  fragment is a verbatim fact or a prefix of one). The extraction
  prompt still embeds the base ledger as raw JSON (the other half
  of B9's note) — deliberately unchanged: the model needs fact and
  thread IDs to resolve them, and the capped renderer does not
  carry IDs.
- **Deferred to v1.5 (spec only, not built).** Chapter checkpoints +
  semantic archival: every K messages, a model-written chapter
  summary (names, relationships, promises, secrets, open threads —
  the owner's Summarize template rules) stored as an archival tier;
  relevance-ranked retrieval of older individual facts against the
  latest messages (embedding or keyword scoring beyond the
  scene-term match) when the fold's span coverage is not enough.
  Both need model calls or embeddings whose output cannot be
  proven lossless by unit tests, so per the owner's rule they ship
  as this spec, not code, until they get their own pass. Also still
  deferred: G6 (extraction connection profile), G7 (per-chat
  overrides), B15 (32-bit hash).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profile, no restart; server served v1.4.0):
zero console errors; a throwaway character (deleted afterwards,
disk-verified) — message 0 extracted singly in ~3.0 s; a burst of 5
settled messages produced the log line "batch extraction: 5
messages (1-5) in one call", snapshots 1–4 flagged coalesced, the
delta on 5, depths 0–5, state stored only on the depth-0
checkpoint; one op was evidence-rejected inside the batch (the
gate working). Generation-window test: with an artificial
generation window open, a settled user message produced NO commit
for the full 6.3 s window (v1.3.0 committed 4.3 s into the same
test); after the window closed, the commit landed ~5 s later. The
editor opened on the base snapshot ("used for next reply"),
stepped Prev to a delta-stored snapshot and back, its reconstructed
JSON parsing cleanly with the cumulative state; picker labels show
"· batched" on the coalesced snapshots. The owner's real chat
migrated on open ("migrated 6 snapshot(s) to delta storage (v2)")
and its file-level states verified byte-identical afterwards.
Screenshots viewed: cs-v140-drawer.png (drawer unchanged from
v1.3.0, status line live), cs-v140-editor.png (editor on the base
snapshot, reconstructed ledger).

## v1.5.0 — scene state: outfits, scene objects, scene panel, swipe isolation (2026-12-03)

From the owner's live complaint: mid-roleplay he asked what the
character was currently wearing and the model could not answer —
nothing tracked it. And his follow-up: a quick at-a-glance scene
view, on the right side, that follows swipes.

- **Ledger.** Two additions, evidence-gated like every op:
  `set_outfit {entity, outfit}` sets a character's current outfit
  (a new `outfit` field on the character record), and `set_scene`
  gains `objects`: the FULL current list of notable physical
  objects in the scene, replaced wholesale like `present`. The
  extraction prompt asks for them only while scene tracking is on
  (a "Scene state" settings section: Track scene state / Add the
  "Right now" line, both default on); when it is off,
  `filterSceneOps` strips scene ops from model replies before
  validation, so the toggle means what it says. Stored deltas from
  when it was on are untouched.
- **Injection.** `renderSceneLine` distils the state into ONE
  compact line ("Right now in <location>, <time> — <name> is
  wearing <outfit> (at <elsewhere>); …; in the scene: <objects>.")
  built only from ledger strings verbatim. With scene injection on
  it is unshifted as the FIRST hot-tier line — current-moment state
  is what the model most needs, and truncation drops from the end —
  word-clipped to the hot cap if it alone would exceed it. It
  counts against the owner's hot budget like everything else.
- **Scene panel.** A compact right-side overlay in the standard
  drawer chrome vars (blur tint, border, radius — the
  `.drawer-content` surface language), top-anchored below the top
  bar, stopping above the send form, 330px wide (viewport-capped).
  Placement: the fork panel standard reserves the right nav panel
  for Character Management and upstream drawers are top-anchored,
  so a fixed overlay toggled from the wand menu is the least
  invasive right-side surface; the owner explicitly asked for the
  right side for this view. It renders the SAME committed snapshot
  `refreshInjection()` injects, refreshed from that one funnel, so
  the panel can never disagree with the prompt; its meta line
  names the snapshot and flags "catching up" / "last extraction
  failed" when the tail is ahead of it. All story text is written
  with `textContent` — ledger strings are displayed, never parsed
  as HTML. Characters show outfit / elsewhere-location / held
  items; the scene line lists objects plus loose dropped items.
- **Opening rule (owner's exact words, amended 2026-12-03
  22:21–22:22 ET).** The panel NEVER opens itself — no auto-popup
  on new messages, no heuristics. It toggles only when the owner
  toggles it: primarily the wand (extensions) menu entry beside
  the message box ("Show scene panel" / "Hide scene panel" — the
  label names the action it will take, so the state is readable
  at a glance), following the built-in `#extensionsMenu` item
  pattern, and secondarily a button in the drawer block's Scene
  state section. Its open/closed state persists in the extension
  settings (`scenePanelOpen`), so it stays exactly as he left it
  across messages and reloads — a panel left open is restored
  open on load. Scene data keeps updating in the background
  whether the panel is open or closed (refreshInjection
  re-renders it), so whenever he opens it, it is already
  current. Both toggles exist ONLY while the scene feature is
  on — Consistent Story enabled AND scene tracking on:
  `syncWandMenuItem()` removes the wand entry, hides the drawer
  button, and closes the panel the moment either is turned off,
  and restores both when they come back on. (v1.5.0 as first
  shipped had the panel start closed on every load and no
  drawer button; the owner's 22:21–22:22 clarification replaced
  that with this rule, shipped as v1.5.1 the same evening and
  live-verified: toggle labels flip Show/Hide, background
  currency proven by extracting with the panel closed and
  opening it onto the committed state, persistence proven by
  reload with the panel open and again closed, gating proven
  for both toggles.)
- **Swipe isolation (owner-verified requirement).** `swipe` joins
  `continue`/`regenerate` in the GENERATION_STARTED tail
  exclusion: a replacement variant is generated from the snapshot
  BEFORE its message — identical for every swipe — never from the
  variant being replaced. Plus `pruneDeadSwipes`: snapshots keyed
  by swipe slots that no longer exist (a deleted swipe shrinks the
  swipes array) are pruned on chain validation even when the
  selected path is consistent, so a recycled slot id can never
  resurrect a thrown-away variant's facts as a new variant's base
  (owner-edited dead-slot snapshots are kept, flagged stale, per
  the stickiness rule).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profiles, no restart; server served v1.5.0
including the ship-pass fixes): zero console errors throughout.
On crafted throwaway chats on the stock Assistant card (deleted
afterwards with their auto-backups, disk-verified): a real
extraction committed Msg 2 with the outfit + held item applied;
the hot slot's first content line was the scene line ("Right now
in old observatory, dusk — Mara Venn is wearing crimson velvet
dress…; in the scene: oak chart table, green-shaded lamp, star
charts."), 387 chars total against the 2000 cap. The wand menu
listed "Scene panel" between Token Counter and Copy prompt;
clicking it opened the panel showing location/time, the outfit,
the elsewhere location, the held item and the scene objects; the
left extensions drawer and the panel were open simultaneously
with no overlap (drawer right edge left of panel left edge).
Swipe proof: the captured generation request for a fresh swipe
contained the pre-tail ledger (observatory + objects) and did NOT
contain the replaced variant's outfit, its held item, or its
message text; after the new variant settled and extracted, the
panel showed swipe 1's state, and swiping back restored swipe 0's
crimson dress exactly. Recycled-slot proof: a crafted chat with a
lingering snapshot for a deleted swipe slot (state carrying a
brass sextant + oilskin outfit found nowhere else) had that
snapshot pruned on load — the snapshot editor's picker listed
exactly 0:0, 1:0, 2:0 — and a captured swipe-generation prompt
for that chat contained neither the deleted variant's facts nor
the selected variant's, only the pre-message base state. Empty state ("No scene notes yet…"), a floor-length outfit
with six scene objects (wraps cleanly, no overflow), the disable
test (wand entry removed + panel closed; re-enable restored the
entry), and half-window geometry (900×800: panel on-screen, no
overlap with the send form) all verified. Screenshots viewed:
cs-scene-panel-drawer.png, cs-scene-panel-wand.png,
cs-scene-panel-open-a.png, cs-scene-panel-both-open.png,
cs-scene-panel-panel-b.png, cs-scene-panel-back-a.png,
cs-scene-panel-empty.png, cs-scene-panel-long-clip.png,
cs-scene-panel-half.png.

Harsh critique of those screenshots, and what changed in the same
pass: (1) the empty-state panel kept an empty meta line's 6px gap
above the text — fixed with a `:empty` rule hiding the meta row,
and the meta opacity raised 0.8 → 0.9 (it read dim against the
blur tint); (2) wrapped outfit lines sat flush under the
character's name with tight leading — body line-height set to
1.35 and character-row spacing widened; re-shot after the fix,
no breakage. Noted, not code defects: the
panel intentionally covers the right edge of the chat while open
(it is a toggle overlay, and it closes from the same wand entry).
The extractor-quality issue visible in the same screenshots — an
outfit stored as a junk "not specified, but visible…" sentence
for an outfit-less reply — was fixed in the ship pass; see the
addendum below.

### v1.5.0 addendum — extraction-quality fixes + post-fix re-verification

**Bugs found & fixed (same pass).**
- Hedge outfits: for a reply that never mentions clothing, the
  extractor filled `set_outfit` with hedged prose ("not specified,
  but visible and wearing enough to be present…"), which then
  rendered as the character's outfit in the panel, the scene line
  and the hot tier. Three layers now prevent it: the scene rules
  explicitly forbid placeholder/hedge outfits (no op is correct
  when the text is silent); a core guard in `applyDelta` drops a
  `set_outfit` whose value opens with a hedge ("not specified",
  "unknown", "not mentioned", …) instead of storing prose as an
  outfit; and a leading verb in a model-supplied outfit
  ("wearing a silver ring") is normalized off at apply time, so
  renderers never double it ("wearing wearing…"). Unit-tested.
- "at by the…": the extractor recorded a position inside the
  scene ("by the oak chart table") as a character location, and
  every renderer prefixed it with "at". The scene rules now state
  a location is a place, not a position; and renderers share one
  `locationPhrase()` helper — positional phrases render bare,
  place names get "at" — across the scene line, the hot tier and
  the panel. Unit-tested.

**Gaps.**
- Extraction fidelity is bounded by the local model: grounded but
  loose readings still occur (a ring mentioned in passing became
  the recorded outfit). The ledger is owner-correctable in the
  snapshot editor; no code gate can grade prose fidelity.
- A stale owner-edited snapshot at a recycled swipe slot stays
  sticky and blocks fresh extraction of the new variant there
  (pre-existing edited-snapshot semantics) — a missing-notes
  issue, not a leak; unchanged by this version.
- Scene state inherits the standing gaps: no per-chat settings
  (G7) and no extraction profile choice (G6).

**Security.**
- No new data leaves the machine: extraction uses the owner's
  existing connection, the panel renders only the owner's own
  ledger, all story text via `textContent`.
- The diff was grepped per `ai/SECURITY-CHECKS.md` (no
  credentials, personal data, real names, local paths or IPs);
  test fixtures use invented names only.

**Post-fix live re-verification (same evening, after the fixes
above were deployed).** Fresh throwaway chats, default Assistant:
extraction committed Msg 2 (352 chars injected, 3 snapshots);
panel showed the crimson dress + held astrolabe with no "at by"
artefact; the captured swipe-generation prompt (2,398 chars)
again contained the base observatory state and none of the
replaced variant's outfit, item or text; the new variant's panel
state carried no hedge outfit, and after the normalization fix
its stored "wearing a silver ring" renders as "wearing a silver
ring" (single verb, verified on replay of the stored delta);
swiping back restored swipe 0's state exactly. Recycled-slot
chat: editor picker listed exactly 0:0 / 1:0 / 2:0 after load,
and its captured swipe prompt was free of both variants' planted
facts. Empty-state text, long-content wrapping, and half-window
geometry re-checked (900×800: panel bottom 355 vs send-form top
761 — no overlap); the panel was closed at the end of every run
so its persisted open flag ends false. Core suite: 47 passing.

## Long-story design target (owner addendum, 2026-12-03)

Stories are assumed to get LONG — hundreds to thousands of messages,
past the model's context window. Once the raw chat scrolls out of
context, the injected ledger is the model's only memory of early
events, so the design targets unbounded story length:

- Storage must grow with the number of DELTAS, not with
  messages × state size (delta/checkpoint snapshots, v1.4.0).
- Saving/loading a chat must stay fast at 1000+ messages (the
  metadata payload is the chat file's growth term).
- The injected cold tier must keep covering the story's whole span
  within its character budget — oldest facts are folded, never
  silently dropped (deterministic compaction, v1.4.0).
- The ledger is the memory of record: when chat history and ledger
  disagree because the history is no longer in context, the ledger
  is what the model sees, so its correctness outranks every
  performance goal in this document.

## UI placement (owner's panel standard)

- Settings: the standard extension settings block in the extensions
  drawer (left panel, AI Response Configuration) — where every
  extension's settings live.
- Notes viewer/editor: a large center Popup — the same chrome as
  Manage Extensions. No new panels or drawers invented.
- Scene panel (v1.5.0, owner's explicit ask, overriding the
  right-panel reservation for this view only): a compact right-side
  overlay in the standard chrome vars, toggled from the wand
  menu or the drawer block, never self-opening, its state
  persisted. See the v1.5.0 section.

## v1.6.0 — scene panel presentation pass (2026-12-04)

Owner's call after seeing the panel live on the Hana chat: "doesn't
look right" — a harsh-review pass on the rendered panel (live CDP
screenshots, before/after) found: everything read bold so nothing
stood out; no grouping between location, people and props; bare
bold names ("security guard", "you (Lock)") for characters with no
recorded details; the character line a semicolon run-on; a crammed
header with two bordered buttons; snapshot metadata ("Msg 2 ·
swipe 0") given content-level prominence; dead space with no
visual closure.

Presentation only — same data, same ledger strings verbatim, no
logic or snapshot change:

- Panel restructured into labelled sections (SCENE / CHARACTERS /
  IN THE SCENE): small muted uppercase labels, consistent spacing.
- Bold reserved for the title and character names; body text is
  normal weight (explicit `font-weight: 400`), location normal,
  time a muted sub-line.
- Each character is a block: name line, then labelled detail rows
  (Wearing / Where / Holding) with a muted fixed-width label column
  and hanging indent; a character with no details gets a muted
  "present — no details recorded" row instead of a bare bold name.
- Header: "Edit notes" smaller/quieter; close is a borderless icon
  button. Snapshot meta moved to a muted footer under a hairline,
  worded "Snapshot · msg N · swipe M".

## v1.6.1 — location transitions + completed events (2026-12-04)

Live failure (owner's Hana chat): the guard let Hana and Lock into the
venue in message 3, but extraction re-asserted the old scene
("outside… backstage door looms") and never resolved the open
"being denied access" thread or recorded the completed entry. Every
later snapshot therefore injected *outside, guard present, entry
denied* as authoritative state, and the next reply replayed the entry
— Hana hurried to the backstage door and got waved through a second
time before finally landing in the hallway. Root cause was the
extraction miss, faithfully amplified by injection (not truncation,
not the model ignoring a correct ledger).

Fix, three parts:

- Extraction rules (index.js, core rules, always on): location
  transitions are the highest-priority delta — set_scene carries the
  location where the action ENDS and the full updated present list
  (people left behind drop out); completed one-time events (entry
  granted, blocker passed) must be closed in the same delta with
  resolve_thread + an add_fact stating the completed outcome, and a
  stale ledger the message has overtaken must be repaired in that
  same delta.
- Injection (story-core renderState): resolved threads now render in
  the hot tier, directly under the scene line, as
  "Completed: … — done; do not replay it…". The injection header also
  states the ledger is where everyone is NOW and completed events
  must not be replayed.
- Regression test replays outside → guard → inside through
  applyDelta + renderState and asserts inside location, guard gone
  from present, the denied-access thread rendered Completed (never
  Open), and the completed-entry fact in the cold tier.

The owner's live chat snapshot for the final message was corrected
through the same sticky owner-edit mechanism the snapshot editor uses
(state attached, editedByUser): guard removed from present, the
denied-access thread resolved, and a completed-entry fact added. Chat
messages themselves were not touched.

Delete / edit / regenerate handling (owner's follow-up question,
verified in this pass): MESSAGE_DELETED and MESSAGE_EDITED already
ran the chain scan — a deleted tail message's snapshot is pruned
(pruneBeyondLength), a hash mismatch truncates every snapshot from
the first changed message and rebuilds forward, and stale
owner-edited snapshots are kept for the editor but never chosen as
an injection base (baseSnapshotKey skips stale/failed). One real gap
was found and fixed: GENERATION_STARTED re-asserted the injection
without re-validating, so an edit/delete whose event fired while the
extension was not listening (reload, disabled, another tab) could
have let a stale snapshot ship as authoritative. The generation-start
hook now runs validateChainAndRepair() first; on divergence the
injection falls back to the last unaffected snapshot while the
rebuild queues behind the running generation (B16 gate) — the new
reply's extraction then commits on the rebuilt base, and swipes of
it snapshot independently as before. A core-level regression test
replays the owner's exact sequence (delete the scene-changing
reply → edit the preceding user message → regenerate) and asserts
the deleted change and the old edit's facts are both gone and the
rebuilt chain is consistent. System messages remain extraction
barriers (no snapshot, no ledger reset) — checked in
planExtractionBatches.

## Testing

- `test-story-core.mjs`: node tests for the pure core (delta apply,
  evidence rejection, single-holder invariant, render tiers, hash
  mismatch scan, swipe re-parenting, truncation with sticky edits,
  picker ordering/base selection/prev-next stepping/labels, sampler
  strip, extraction-response parsing, stale-skip and tail-exclusion
  in base selection, line-wise truncation, whitespace-tolerant
  evidence, per-op required fields, message-indexed IDs, orphan
  pruning, help-text coverage and help-icon markup, replay/reconstruction
  equivalence incl. branches and checkpoint edges, migration
  losslessness, batch planning, cold-tier compaction and relevance
  ordering). 37 passing at v1.4.0; the v1.4.0 tests fail against the
  v1.3.0 core (the storage/compaction exports do not exist there).
  47 passing at v1.5.0, adding: set_outfit/set_scene-objects apply
  + validation, per-swipe scene-state isolation (two swipes, two
  outfits, switching restores each exactly), scene state identical
  through delta+checkpoint reconstruction, renderSceneLine /
  panelSceneView shaping, and pruneDeadSwipes (recycled slots
  removed, live slots kept, owner-edited kept stale).
- Live checks: server discovery of the extension, restart survival,
  and the state-machine paths exercised against the real event wiring
  are recorded in the registry row's notes.

## v1.8.0 — scene panel migrated to a native right drawer (2026-12-04)

Same owner question and same answer as Story Handoff v1.4.0: the
scene panel was a private fixed overlay that copied the native
right-gutter formula, top-bar offset and drawer chrome by hand
(including a mobile floating-card fallback and a 700px z-index
tiebreak against Story Handoff). Core's drawer system is a
reusable pattern — a .drawer in #top-settings-holder with a
.drawer-content.fillRight, toggled by core's exported
doNavbarIconClick — so v1.8.0 migrates the panel into it:

- Geometry, theme, full-height sizing and resize behaviour are
  core's (.drawer-content / .fillRight / .openDrawer in
  public/style.css), identical to #right-nav-panel. Exclusivity
  is core's: opening any other drawer closes this one and vice
  versa; overlap is impossible by construction. Stacking below
  another right-side surface does not exist in the native flow
  (full-height, identically positioned, one-at-a-time by
  design); a pin checkbox (.pinnedOpen, core's pattern) is the
  native "keep it open" answer and is persisted
  (scenePanelPinned).
- The custom overlay CSS (gutter clamp, top-bar offset, mobile
  card form, z-index tiebreak) is deleted; only the inner layout
  remains (fixed head row, self-scrolling body, meta footer).
- scenePanelOpen is synced FROM the drawer's real class state
  via a class observer; the wand entry, the settings-block
  button and the top-bar icon all drive the same native toggle.
- Feature-off behaviour unchanged in effect, stronger in form:
  with Consistent Story or scene tracking off, the wand entry
  and button hide as before AND the whole .drawer is removed
  from the top bar (a native drawer has no disabled state);
  turning the feature back on rebuilds it and restores the
  persisted open state.

## v1.10.0 — full audit pass: swipe isolation at the selection seam, extraction honesty, native right drawer restored (2026-12-04)

Ordered by the owner after a live failure night: the last character reply
was poor, story details were wrong, and the scene panel had been
moved into the extensions drawer by v1.9.0. A three-track audit
(live-chat forensics, harsh code review, test-coverage audit) ran
against the live install. Headline forensic result, stated plainly
because the owner's report said otherwise: for THAT generation the
injected snapshot (11:0) was on the selected swipe path — no
cross-swipe contamination occurred. What actually failed:

- The injected ledger itself was wrong: a thread ("will change in
  the back room") was resolved at msg 8 on evidence that only
  showed agreement to start, so the prompt ordered "Completed — do
  not replay" while the scene was mid-change, and the reply rushed
  the whole change into one message. Thread t0-1 (entry denied)
  stayed open forever (see C2 below for one mechanism).
- Extraction of msg 12 then FAILED on all attempts (failed=true,
  delta=null) and left no trace of the model's raw reply anywhere,
  so the ledger froze at the msg-10 state through both msg-12
  variants. Extraction of msgs 9–11 had earlier lagged 40+ minutes.

Defects fixed (audit ids from the review):

- C1 (critical): the evidence gate never bound an op's PAYLOAD to
  the message — an invented fact passed behind a 3-char quote.
  add_fact / add_note payloads must now be lexically grounded in
  the message (≥40% significant-word overlap; threads exempt —
  they are interpretations by design).
- C2 (critical): an extraction whose ops were ALL rejected
  committed as a successful empty delta and was never retried.
  It now commits as FAILED with the rejection reasons recorded,
  on both the single and batch paths. The matching core half:
  resolve_fact / resolve_thread that match nothing are REJECTED
  (they used to count as applied while changing nothing — one
  reason t0-1 never closed), resolve matching accepts normalized /
  containment text (models paraphrase), and set_item_status on an
  unknown item is rejected.
- C3 (critical): a parent snapshot that exists but cannot be
  reconstructed silently rebased extraction onto an EMPTY ledger.
  Extraction now fails closed (nothing written, error surfaced),
  and committedSnapshot falls back to older reconstructable
  snapshots instead of injecting nothing.
- C1-selection (critical): baseSnapshotKey returned snapshots
  purely on existence — after swiping an earlier message, a later
  snapshot built on the ABANDONED swipe was injected (the real
  cross-swipe leak, proven by failing tests before the fix). Base
  selection now verifies hash + parent linkage + ancestor path
  validity. MESSAGE_SWIPED also runs the chain validation before
  refreshing injection (H8/C3-wiring), and pruneDeadSwipes runs on
  every validation, not only on clean chains (H6).
- H1: tombstoned items could be resurrected by drop_item /
  set_item_status; only give_item may re-activate a gone item.
- H2: GENERATION_STOPPED never reset excludeTailForGeneration —
  after stopping a swipe/continue/regenerate, injection stayed one
  message behind until an unrelated generation ended.
- H3: owner edits were not sticky against in-flight extraction;
  both commit paths re-check editedByUser at commit time.
- H4: the snapshot editor accepted any JSON (including null, which
  wedged the message forever); saves now require a plain object
  and are schema-normalized.
- H5: the hash scan now treats a missing parent, a null parent on
  a non-genesis snapshot, as divergence.
- H7: empty-text messages get pass-through snapshots (the B4 trap,
  second copy).
- H9: batch intermediates record batchTail; if the batch tail is
  deleted, the intermediates count as diverged and rebuild.
- H10: the extraction prompt's embedded ledger is compacted past
  12k chars (resolved facts dropped, resolved threads trimmed).
- M1: move requires `to`, set_relationship requires `text`,
  set_scene must change something.
- M2: duplicate active facts / open threads are rejected.
- M5: resolved threads render capped at the 3 most recent in the
  hot tier (they were crowding open threads out of the budget).
- M6: a disabled extension no longer prunes/truncates (repairs are
  gated on enabled), and chats backfill missing snapshots on open.
- M7/M8: disabling mid-drain drops the queue; the generation gate
  has a 10-minute watchdog against a generation that never ends.
- C5/C6/C7 (extraction honesty): a hung generateRaw times out at
  240s and takes the aborted (re-queue) path instead of wedging
  the processor; failed snapshots record the last raw response /
  rejection summary in `error`; failed extractions re-queue
  themselves up to twice instead of waiting for a manual retry.
- L4: snapshotState hands out copies of checkpoint states.

Scene panel: the v1.8.0 native RIGHT drawer is restored from the
2249 backup. The v1.9.0 complaint that motivated the move — a
clapperboard icon in the top bar — is solved inside the restore:
the drawer's .drawer-toggle stays in the DOM (core's
doNavbarIconClick operates on it) but is display:none; the wand
entry and the settings button drive it. The pin works again
(scenePanelPinned is live once more). Story Handoff v1.6.0 got the
mirror restore (native LEFT drawer, hidden toggle, v1.5.1
spellcheck kept).

Tests: core suite 55 → 63 (grounding, tombstone permanence,
mismatch-scan H5/H9 cases, resolved-thread cap, resolve matching,
duplicate rejection, unknown-item rejection, cross-swipe base
selection). The audit's separate regression file (7 tests: 3 pure
swipe/one-behind, 2 wiring, 2 controls) failed 5/7 before the fix
and passes 7/7 after; it is kept with the audit evidence. Existing
fixtures that themselves violated the new grounding rule (facts
asserted with no basis in their fixture message) were re-grounded;
no assertion was weakened.

NOT fixed / residual, honestly: extraction QUALITY is still the
model's — a thread can still be resolved early on weak-but-verbatim
evidence (t6-3's failure mode); the code now makes such mistakes
visible and correctable, it cannot make the extractor wise. The
12:1 zero-op extraction (a reply full of condition changes yielding
{"ops": []}) is likewise a model-side give-up the code cannot
distinguish from a correct empty delta.

## Mobile (v1.10.1)

The v1.10.0 verification was desktop-only (1570px viewport) and
mobile was never rendered — the gap the owner hit. Core's mobile
stylesheet (public/css/mobile-styles.css, max-width: 1000px)
gives its own side panels their mobile geometry BY ID
(#left-nav-panel, #right-nav-panel, #floatingPrompt, #cfgConfig,
#logprobsViewer): width 100dvw, height calc(100dvh - 45px),
top var(--topBarBlockSize), border-radius 0 0 20px 20px, blur x2.
This drawer is not in that list, and the desktop .fillRight
height:100% does not resolve to a usable height in the mobile
layout: measured at 390x844 the open panel was 390x100 — the
100px min-height sliver — vs the native panels' 390x799. Only
the head row and one content line were visible; the panel was
functionally dead on mobile. Fix (style.css only): a
max-width:1000px block restating core's own mobile rule for
#cs_scene_panel, plus the pin hidden on mobile exactly as core
hides the native pins (#rm_button_panel_pin_div,
#lm_button_panel_pin_div display:none in the same stylesheet).
Desktop docking is byte-identical in behavior. Verified at
390x844 (CDP device emulation) before/after, with desktop
geometry re-verified in the same pass.

## Gap fixes (v1.11.0, 2026-12-05)

The five lower-severity items the v1.10.0 audit left open, plus
two fresh-hunt finds, closed in one pass. Tests:
test-gap-fixes.mjs (14 tests — pure tests for G1/G2, the audit's
source-seam wiring checks for the index.js items). Every test
failed on the pre-fix code for the stated reason before it passed.

- G1 (note-ID collisions after the 20-note cap): note ids were
  minted n<mesId>-(notes.length + 1); cap eviction pins the
  length at 20, so a second note in the same message at the cap
  re-minted the first note's id exactly (reproduced: n99-21
  twice). Minting now derives the suffix from the largest suffix
  live in the state (eviction drops the smallest, so the max
  survives), and normalizeState re-mints duplicates in legacy
  stored states without touching texts or order.
- G2 (char-vs-token cap accounting): the extraction prompt's
  ledger cap was 12000 characters of JSON guarding a token
  context, and its single-pass compaction never re-checked the
  result. compactLedgerForPrompt now lives in story-core.js,
  denominated in estimated tokens (EXTRACT_LEDGER_TOKEN_BUDGET
  = 3000, at a JSON-appropriate ~3 chars/token), compacting in
  stages — resolved facts out / resolved threads trimmed, then
  resolved threads out / notes to 5, then notes out / active
  facts to the 40 highest-priority — until the prompt copy fits.
  A copy still over budget after the last stage logs a warning
  with its size instead of passing silently. The stored ledger
  is never mutated (proven by test), and applyDelta validates
  against the real state, so a prompt-trimmed fact cannot be
  duplicated back in.
- G3 (stale snapshot mirrors): the pass-through, failed and
  all-rejected commit paths in extractForMessage wrote snapshots
  without mirroring them (only the success path did), the
  snapshot editor's save mutated stored states (edited snapshot
  + materialised descendants) without refreshing mirrors, and
  pruned/truncated snapshots left their mirrors behind in
  message.extra / swipe_info forever. All commit paths mirror
  now; the editor mirrors its writes; purgeStaleMirrors() drops
  every mirror whose key has left the index, called from
  validateChainAndRepair after repairs and from the editor's
  Rebuild action.
- G4 (shared sampler-strip flag): TEXT_COMPLETION_SETTINGS_READY
  fires from core's getTextGenGenerationData for the owner's
  main generations too, with no caller identity — an extraction
  in flight when the owner hit send stripped the OWNER's sampler
  params as they were prepared. The strip now also requires
  !generationInProgress: in an overlap the settings are treated
  as the owner's. The overlapped extraction may fail unstripped
  and retry; an altered owner generation would be invisible.
- G5 (GENERATION_STARTED ordering): verified against this fork's
  core — script.js Generate() awaits the GENERATION_STARTED emit
  at its entry, before slash commands and before any prompt
  assembly, so the handler's re-assert is the one that ships.
  Defence in depth added anyway: the same validate-and-refresh
  now also runs on GENERATION_AFTER_COMMANDS (later in the same
  Generate() call, still before prompt assembly), so a future
  core reorder cannot silently strand the injection.
- G6 (fresh hunt): scheduleFailedRetry's 20s timer enqueued
  blindly — switching chats inside the window queued that
  message index in the NEW chat. The timer now captures the
  chat epoch and fires only if it is unchanged.
- G7 is Story Handoff's (see its DESIGN.md): its ledger export
  rendered with renderState's default caps instead of this
  extension's configured ones.

Still honestly open (not code-fixable): extraction QUALITY —
the model can still resolve a thread early on weak-but-verbatim
evidence, or return a zero-op delta for a busy message; the code
makes both visible and correctable, it cannot make the extractor
wise. Also named, not fixed: failedRetryCounts grows by one
small entry per failed message per chat epoch (bounded by the
chat's own failure count; a session-length memory tidiness, not
a correctness issue).

Wand label (owner's request, 2026-12-05): the wand entry and
the settings-panel button now read "Show Consistent Story" /
"Hide Consistent Story" (was "Show scene panel") — labels only;
internal names and stored data unchanged.

Click-away persistence (owner's explicit preference, 2026-12-05):
core autocloses any UNPINNED drawer when a click lands outside it
(script.js document handler — "This autocloses open drawers that
are not pinned"), and opening another drawer closes unpinned ones
too. The owner wants both panels to stay active until HE closes
them, so scenePanelPinned now defaults to true (v1.11.0): the
panel carries core's pinnedOpen exemption, exactly like a pinned
native panel. Unpinning in the panel remains available and
restores core's autoclose by his own explicit act. Verified live:
chat clicks, send-area clicks and mobile send-strip taps leave
both panels open with state intact, pins persisted on.

## Responsive verification (2026-12-05, with v1.11.0)

The v1.10.1 mobile fix was verified at exactly two widths
(390 and 1570). The owner asked whether the panels look right
at EVERY width — phone full screen, half-screen/split view,
and everything between. Full sweep (CDP device emulation,
both panels + both native panels measured at each width):
360, 390, 480, 600, 768, 900, 1000, 1001, 1100, 1280, 1570
at 900px height, plus 390x420 for split view.

Result: at every width the two extension panels' geometry is
identical to the native panel on the same side — full-viewport
overlays at and below 1000px (height calc(100dvh - 45px);
the 390x420 split view correctly yields a 375px panel that
scrolls), and core's gutter-width drawers above it (249px at
1001px, 274 at 1100, 319 at 1280, 392 at 1570). Pins and the
Story Handoff popout match native visibility at every width;
no horizontal overflow anywhere; no 100px-sliver recurrence.
The narrow gutter band is core's own design (its panels are
the same 249px), not a defect.

The one real defect the sweep found was content-level, inside
Story Handoff: in the 1001–1280 band its nowrap button rows
and include-heading count were clipped by the panel edge.
Fixed in Story Handoff v1.6.2 (rows wrap, count stays whole)
and the same latent pattern in this extension's settings
button row (v1.11.0). Verified after the fix at 1001px:
buttons stack full-width and readable, count whole.
390/480/1570 re-verified unchanged after all v1.11.0 changes.

## v1.11.1 (2026-12-05) — panel naming + header standard

- Naming (owner's decision, classification (a) INTENTIONAL):
  the panel is called "Consistent Story" in every user-facing
  place — the header title (was "Scene right now"), the drawer
  icon tooltip, the pin and close tooltips, and the
  sceneTracking / scenePanelBtn help texts (trimmed to stay
  inside the 420-char tooltip limit the core suite enforces).
  "Scene state / scene tracking" wording for the tracking
  FEATURE is unchanged — only the panel's name moved. Internal
  ids (#cs_scene_panel), folder and data keys are unchanged.
- Header standard (owner's explicit standard, same day): both
  extensions' panel headers follow the native Author's Note
  pattern — title left, window controls grouped top-right,
  content below. This panel already had its close X in that
  position; Story Handoff gained its missing X in v1.7.0.
  The UI regression suite's `headers` group pins title,
  control placement and close function in docked, maximized
  and mobile states for both panels.

## Cache-busting rule (2026-12-05, owner's hard-reset requirement)

Every change to any of the three custom extensions (Consistent
Story, AI Story Helper, Tools) MUST ship with a manifest version
bump, and the bump is what busts the cache: the manifest `js`/`css`
fields and every internal `./` import in the entry file carry
`?v=<version>` stamps, so a bumped version changes every asset URL
and no browser or intermediary cache can serve the old code. Core's
loader (public/scripts/extensions.js) concatenates the manifest
fields into the URL verbatim, which is what makes the stamp work.
The UI regression suite's `cachebust` group asserts the stamps
against the live server for all three extensions — an edit that
forgets the bump fails the suite. This section is the standing
instruction for future passes; see the Tools extension's DESIGN.md
(v2.1.0) for the full audit that produced the rule.
