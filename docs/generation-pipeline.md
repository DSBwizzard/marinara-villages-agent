# Runtime generation lifecycle

A model response, a validated result, a committed effect and a playable Scene are separate milestones. A failed observer or cancelled request does not establish that a provider failed or that no charge occurred.

## Standalone saved requests

Founding Venue details, opening ideas and Private Space preparation keep a format-2 standalone receipt under the stable request key and exact input fingerprint. It retains provider-reported cache reads and writes alongside other usage; replay integrity covers those fields too. This receipt is distinct from Scene and background receipts even though all use the native `generation-response` kind. An unsupported receipt format fails closed; no legacy reader is provided.

The dispatch intent commits before provider work. Its token remains pending until an actual response conclusively settles it; after interruption or restart, pending means uncertain, never unbilled. Only explicit Retry can authorize a replacement when no reusable response exists. Cancellation, timeouts, another successful attempt and diagnostic retention cannot remove uncertain tokens.

A valid completion is recoverable without purchasing work. The first completion returned for application is selected in the same CAS that records it, or a previously saved late candidate is selected by the read that adopts it. Every later caller receives that immutable selection. A late callback saves evidence only and cannot replace a selected result or apply effects. A newer live result may win over an unadopted late candidate, but it must return an already selected result if another caller adopted first.

Each consumer projects accepted content with its application parser, retaining exact accepted fields, finish reason and usage. Venue details use the frozen target Zone and the complete 4,000-character description limit; live source conflicts retain the selected response for reconciliation. Selection is separate from successful application. Its replay body remains local indefinitely, including after restoring a checkpoint from before its effects. No application acknowledgment, timer or current-world scope alone releases it.

Conclusive rejection means the same application parser cannot apply this response. It requires explicit replacement. Its body moves to the latest 100 private standalone rejection diagnostics, each capped at 24,000 characters and redacted with the existing helper; these diagnostics never authorize effects or replay. Settled unselected valid bodies are also dispensable because they were never returned for effects. Both settle their known token exactly once and keep per-request counts, a chained response digest and known token-usage totals with separate unknown-usage counts. Unknown or duplicate callback tokens cannot recreate bodies or change accounting. Receipt and uncertainty protection never depend on a diagnostic surviving.

Standalone, Scene and background receipts retain their own ownership and uncertainty boundaries.

## Scenes

An ordinary Send uses one GM response. The GM writes the public exchange as dialogue and narration. When a lasting feeling changes, a separate optional private record identifies the listener and the change. Villages links it to witnessed evidence. A single reaction to another resident can draw on several of that resident’s spoken lines and explicitly attributed deeds in the exchange. Each must stand on its own and have the right audience. A resident gets one change per direction, regardless of how many times they spoke. The writer follows the current exchange. A resident can answer again, join in or listen quietly. Each spoken turn has a named line. The original exchange establishes who said what. A later change of mind leaves earlier choices intact. The person whose feelings change owns the assessment. A mixed paragraph can identify a contributor without establishing who performed a deed. Villages updates a private Perspective only when the listener witnessed evidence for it. See [Scene response recovery](scene-response-recovery.md).

A local resident with an Agenda and an unambiguous speaker label can invite the player to meet later. The optional `Name: [plan]` cue opens planning from their witnessed contribution. It carries no terms or consent. After the cache markers the writer sees short work and availability ranges for today and the next two days. The server checks times, access and commitments when the player opens planning and rechecks exact terms before booking. Only player confirmation reserves time.

Public requests reuse the same authored character profiles and prose format ahead of the witnessed conversation. A change of audience can invalidate that history. Current facts follow the transcript, including the local time, shared bookings and applicable permissions. Villages computes appointment timing independently of what characters said. An elapsed slot alone cannot establish attendance. Native actions use their existing command rules. Test character judgment and continuity in play.

The server retains the exact submitted text for playback, identity and evidence offsets. On a mixed ordinary Send with local characters, only speech and visible attempts select recall. After the cache markers, the GM receives unquoted Say in order as private subtext. The separate player message keeps the order of speech and attempts and labels each part with the player's name on mixed turns. The writer continues with reactions and outcomes. A thought alone or in a solo Scene can still guide a playback-only reply. The model does not classify the whole submission. Only consequential excerpts need grounding as actual speech, visible action or private input. Code derives source offsets, positions, witnesses, identities and revisions. Generated narration cannot invent the Player's speech, consent or travel. History and playback may display original source input to Engine users; those rows have no resident audience and never establish character speech.

The prompt places stable rules and complete authored identities before witnessed history, with a captured Scene reference and current circumstances. Context fitting preserves required identities, exact input and required evidence. Only actually fitted sources can support later effects. Optional recall and standing initiative are bounded selections, not saved-history deletion. Cache markers remain provider hints; stable prefixes do not establish cache hits or real cost savings.

The writing request captures its fitted messages, source readset, protection scope, native authority and any sprite catalog before purchase. The server filters cues by routed Zone attendance and chooses a concrete sprite from the captured catalog. That choice is stable across retries. Provider responses retain their original request ownership and accounting. Fresh chat and contact turns save the draft and request identity. Their fitted prompts and raw replies stay in memory. Operations with a durable response receipt can replay that response against its original source.

Code prepares native commands and common keeps against a detached candidate, resolves their explicit dependencies, and publishes a coherent accepted result through one Village root CAS. That publication contains the canonical Episode, per-holder immutable meaning versions, native receipts and gameplay effects. Paged bodies precede the CAS; acknowledging the Scene follows it. A lost acknowledgement recovers the accepted Episode without repeating effects or purchasing another response.

Memories, qualitative relationships, desires, commitments and Room meaning use the same continuity records and provenance rules. Ownership, individual knowledge and native mechanical authority remain distinct. Full conditions and terms belong in the retained meaning. A newly expressed already-completed desire can retain one final version per actual knower; it does not create an invented earlier record. See [Social Wishes](wishes.md).

Invalid required consequences can block publication. A durable request keeps its response for recovery. For a fresh chat or contact turn, Retry first checks for a committed Episode and can request a new reply if none exists. Explicitly independent optional failures may be rejected while unrelated coherent fiction commits. Correct and Forget protections, fresh actor incarnations and supplied head revisions govern both new application and recovery. Local Replay makes no provider request. A replacement preserves the original request and requires its existing explicit retry and spending authorization; it is not another domain interpretation.

Scenes refresh Village time, attendance and circumstances between exchanges. Movement between Zones retains the Scene identity. An admitted operation keeps its captured source, and running or interrupted work prevents resynchronizing that request. Later arrivals never become earlier witnesses. Provider deadlines use operational time; fictional calendars and saved effects use Village time.

Mail, offscreen encounters and private reflection retain their own delivery, attendance and activity authority while using common continuity and canonical evidence. They do not maintain separate Wish, relationship or Memory application pipelines. Current owner-held desires and perspectives can inform initiative without selecting the cast or forcing action in unrelated conversations.

Unsupported saved formats fail without conversion. Deterministic navigation and Scene closure retain their native contracts. The Venue coordinator owns cancellation, ownership fences and the watchdog. On the durable path, a late provider response must match its original request before explicit recovery can use it.

## Scene outcome boundaries

Cards and lore establish identity and abilities. Code owns time, attendance, access and construction. The Scene GM continues from the current moment and plays the part of the action the established Scene supports. If nothing can play out, the GM describes the surroundings or a resident’s response to something they actually perceived. The player's next choice stays open. The GM leaves unsupported outcomes out of the reply's story and proposed effects.

Code checks identities, protection, provenance and cited sources. Invalid required effects and an in-flight Correct or Forget can still prevent publication. An explicit Retry on an ordinary failed turn asks for a fresh reply after checking for an existing commit.

## Resident access actions

Native access commands bind actual source speech or observed action to current controllers, original parties, ledger revisions, scope and conditions. The same atomic publication retains their receipts and individual knowledge. A book entry, narrator assertion or decorative staging cannot create permission.

For decisions away from home, the GM may receive scoped fictional controllers, policies, permissions and bans relevant to present characters. Remote Room contents, attendance and receipt histories stay outside that authority context. Invitations permit entry without moving the Player or revealing unseen contents.

Invalid consequential authority holds the reply. The server validates the captured source. Operations with a saved response can replay it locally.

## Preparation

Agenda generation uses the saved Founding response contract for activities, dayparts, optional weekday restrictions and fixed rest. Code fills each dated Agenda from those activities, with stable variation from date to date. Dated edits and time reservations feed the same calendar. Scenes read current activities, relevant upcoming plans and short-lived changes during the existing Narration request.

The server checks starting history, required private rooms and each founding resident’s Agenda and Initial Wish before entry. New Foundings and **Use cited history** can omit uncited information about known people only if supported notes or a conflict remain. Starting history asks for views of other people. On a numbered reply, including saved recovery, Villages can omit a self-directed Perspective with verified citations from the owner's summary, description, appearance or personality. Personality-only notes keep their existing private recall. For omitted notes, Villages withholds the exact cited spans and matching copies from play without assigning feelings or changing the cards. A complete reply with no social ties is valid. Unknown actors, invalid citations, ambiguous recipients and self-directed claims from history or lore still block publication. A genuine conflict waits for the player's answer.

For new readings, Villages numbers the sentences in multi-sentence card fields and keeps them together in order. It captures their boundaries in the request hash. A number selects that passage, and an exact quote can narrow it further. Villages checks each selection against the original text and saves the original field and range, including for cached excerpts. The numbers add input bytes without a separate request. Earlier replies keep their original whole-field numbering. Existing protections remain in force.

Villages uses the full description as the source for a condensed preview and rebuilds the preview from the text available for play. It protects exact copies of both. If an older reply cites only a condensed preview, Villages withholds the description because the offsets may differ. An older card index that relied on that preview needs a fresh reading with the next arrival. Other unchanged indexes remain usable.

**REPAIR → Recover work** groups outstanding history by request and current resident identity. Opening a question retrieves its private text. Free recovery checks the saved reply, captured state and attempt again before applying it. It preserves validated results across storage failures, never dispatches a replacement and leaves paused connections alone. A deliberate model retry may incur another charge.

The first week can skip unusable suggestions when the remaining plans still pass each day’s coverage, variety and availability checks. A quiet Wish result completes that task. An eligible empty or malformed Wish reply can receive one automatic retry per job, including across restarts and manual retries. The first week has no automatic paid retry. **Retry** on the preparation screen reuses valid saved results and may request new answers for unfinished work. Reloading never purchases replacements.

Interior failure does not discard or prevent independent resident progress. Founding Venue/interior requests save raw responses before validation/application; these separate requests retain deliberate replacement recovery. Valid responses survive restart and application failures. The preparation marker controls entry. Completed resident results survive a failed interior so a retry can pick up the remaining work. Activation and explicit retry reconcile interrupted preparation.

Selected setup artwork finishes before entry; an explicit player skip can omit unfinished artwork. Existing automatic pictures for subsequently discovered private spaces retain their access/visibility gates. Preparing setup does not authorize revealing undiscovered interiors.

## Verification

Provider-free checks cover serial slow success, cancellation, ownership fences, restart, saved-response reuse, explicit invalid-response replacement and duplicate-effect prevention. Real-provider checks establish latency and semantic quality only; they do not replace deterministic failure-path tests.
