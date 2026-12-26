# Developing Villages

Use Node 24 with Corepack (CI pins Node 24.21.0 with npm 11.19.0). The checked-in [Villages Codex environment](.codex/environments/environment.toml) selects the npm version from `packageManager` before locked installation and creates npm shims in that worktree’s ignored `node_modules/.bin` so nested scripts use it too. Select this environment for development worktrees; run its setup before implementation, builds or tests, and rerun after dependency changes or removing `node_modules`. Read-only source inspection needs no dependency installation. Run the npm commands below as `corepack npm` in local Codex shells. Global Node/npm installations are unchanged; strict version and install-script checks remain enabled. Maintained source is in `packages/villages/src`; package identity, version, permissions and entry points are in `packages/villages/package-definition.mjs`. [AGENTS.md](AGENTS.md) owns development principles.

## Ordinary work

When inspecting a deployed environment, verify its installed package identity and deployed revision against its deployment records before using matching source for analysis. Report the identity and any mismatch or unverifiable correspondence. A branch, checkout, preview or version number alone does not establish what is deployed. Use read-only inspection and preserve runtime and saved-data boundaries.

Before any audit, review, investigation or implementation that depends on current staging, run `git fetch origin staging` and require success, then record the verified revision with `git rev-parse --verify origin/staging`. For read-only work, inspect that commit (for example, `git show <commit>:<path>`) rather than assuming a checkout is current, and identify the inspected commit when reporting findings. If fetching fails, explicitly report that staging freshness could not be verified and do not present cached code as current.

1. For each independently shippable change, create an owned worktree and unique `codex/...` branch from verified staging. Confirm HEAD and run platform setup. Reuse the checkout for implementation, testing, review and feedback.
2. Implement the smallest coherent change. Inspect callers and shared fixture defaults across regression and browser tests before selecting affected tests. Run `npm run check:changed` and those explicit tests, for example `npm test -- --filter=venue-access` or `npm run test:browser -- --case=settings/package`. Empty and unknown selections fail.
3. Build with `npm run build` and verify with `npm run verify:package` when package inputs or build behavior change, or a package is needed for a preview. Removing an unused helper or editing instructions needs the affected static checks and regressions; runtime, saved-state and layout tests apply when those behaviors change. Open a PR to staging as soon as the change is reviewable, with a concise description of the final behavior and relevant validation. Let CI run while preparing any required preview.
4. Apply the [preview and acceptance rule](AGENTS.md). CI validates the combined merge candidate. Resolve failures and conflicts, then merge with the owner's approval once required checks and any applicable acceptance are complete. Use a final summary for the merge commit rather than a list of intermediate commit titles. Main promotion is a separate explicit decision.
5. Confirm the PR is merged and the review targets the owned checkout before reporting source delivery. Complete each independent change without waiting for other work in the request. Report deployment separately, including any deferral; verify the installed package before claiming deployment. Release and housekeeping remain separate outcomes.

### GM gameplay review

Apply this gate when a feature changes what the Scene GM can choose or must express. Explain which judgment needs a character and which facts the game supplies. Preserve character voice and natural reactions. Separate the story from optional assessments. Compare the original provider reply with public playback, the saved Episode, each witness’s view and subsequent recall. Account for every omitted passage and every private field. Publication alone cannot establish that the full conversation survived. Keep the normal Send flow. Start with the concrete saved outcome and its authority. Reuse the existing reply form wherever it can express the outcome. Add a new form or distinction only for a consequential difference that the existing contract cannot express. Keep freeform speech and narration. Use current captured facts and eligible choices. Let the character ask or defer when intent is unclear. Keep game authority out of prose, keyword lists, stock lines, and model-specific branches.

The feature PR shows one representative fitted GM request before and after, with private material removed. For a new decision, name the eligible Scene mode, the player-visible outcome, and why code cannot derive it. Report which prompt section changes first, stable prefix bytes, and total fitted size under the same conditions. Include an ordinary follow-up and an audience or history-window change. Provider cache reads require provider usage counters. Explain what the game saves, which existing choices the feature reuses, what it adds or removes, and the change in required context size using the same Scene conditions. Review the choices together with their nearest neighbors. Simplify overlapping paths before expanding the shared prompt.

Add or extend a provider-free regression through ordinary Send when a change adds a choice, alters one, or changes how the GM expresses it. Put the new behavior beside the closest existing gameplay choice. Exercise the valid outcome and an irrelevant, ambiguous, unavailable, or stale one as appropriate. Check the fitted choices, one GM request, what the player reads, saved consequences and witnesses, and what reaches the next Scene's recall. The existing CI inventory runs these assertions. [The Scene appointment regression](tests/villages-scene-pending-proposals.regression.ts) is an example.

When a feature materially expands the choices the GM must interpret, compare a small representative sample of natural turns with the current baseline before merging. Record first-Send publication, missed or wrong consequences, and cost per delivered turn, including held attempts. Obtain separate authorization for paid calls where needed. CI verifies the contracts with scripted replies. Review and live evidence establish whether the choices are clear enough in play. Simplify or narrow the change if the evidence shows avoidable holds, wrong consequences, or wasted requests.

### Staging turns

Use the GitHub PR label `staging-turn` to coordinate final validation and merging across sessions. This is an advisory convention; the strict current-base ruleset and required checks remain the final merge safeguards.

- Claim the label only when ready to merge. Check open staging PRs for another claim or enabled auto-merge, wait if either is active, then label and recheck. The lowest PR number keeps a simultaneous claim. Leave waiting branches on their current base.
- While holding the turn, update to current staging and obtain the required checks. Reuse passing checks for the same head and base. Recheck ownership and base immediately before merging. Avoid competing auto-merges.
- Release the turn on merge, failure, required changes or pending acceptance. Recover a clearly stale or closed claim after checking activity. Ask the owner if ownership is unclear and leave other sessions alone.

On resume inspect the owned checkout and PR, and read current tracked guidance before edits. Preserve other branches and unrelated work when updating checkouts. Do not interrupt or move another task without explicit user authorization.

Task scratch files belong in `.build-tmp/`; generated conversation assets belong in ignored `output/`. Technical review is proportional to risk as described in AGENTS.md.

Keep routine planning to the outcome, scope and affected checks. Review material assumptions when they change; do not restart a full review for cosmetic follow-ups or repeat an unchanged local package proof without a concrete unresolved question. Required CI still qualifies the current merge candidate.

Worktree archival is separate housekeeping. Preserve active, unknown and unrelated dirty checkouts.

## Commands and coverage

```sh
npm run audit:dependencies # dependency changes; fail on low-or-higher advisories
npm run check             # format, lint, types, Engine declarations, architecture
npm run check:changed     # affected static checks; optional --base=<ref> or --file=<path>
npm test -- --filter=name # explicit regression feedback
npm run test:browser -- --case=settings/package # focused provider-free browser test
npm run test:windows      # fixed path, process, declaration and packaged-runtime smoke
npm run test:inventory    # all suites and available cases
```

The normal local loop is `check:changed` plus explicit affected tests. Select by file (`--test=PATH`), filename substring (`--filter=NAME`), or named case (`--case=NAME`). Build and verify the package when its inputs change or a package is needed. CI runs the full inventory automatically.

For a full local diagnostic, pass `--full-reason` with the question focused checks and available CI evidence cannot answer. For example, `npm test -- "--full-reason=Which other suites contend for the checkout lock on this Windows host after the focused pair passed?"`. The runner saves the reason in its run report. The same option works with `npm run test:browser` and `npm run validate`. Without a selection or reason, the runner exits before loading the inventory or starting validation. Listing available tests is always allowed. Do not duplicate an in-flight or unchanged passing CI inventory for reassurance.

Install the locked Chromium runtime locally with `npx playwright install chromium`. CI runs full static and regression validation on Linux, plus the complete browser inventory in two fixed Linux partitions (`--shard=1/2`, `--shard=2/2`). Linux browser jobs use the official Playwright Noble image pinned by version and digest, with its preinstalled browsers at `/ms-playwright`; update that pin together with the locked Playwright dependency. Windows builds and verifies the package and runs `test:windows`: path/glob resolution, child-process checkout locks, public declaration generation and actual packaged-server behavior. Windows does not repeat the full static, regression or Chromium inventory. Add to that short fixed smoke only for a demonstrated platform-specific failure.

Each platform builds once, verifies its package and rejects tracked-source mutation. Package parity compares their archive hashes and waits for both validation jobs and both Linux browser partitions. Node is pinned and npm downloads are cached. Required job names remain `validate`, `validate-windows`, and `package-parity`. A new PR head cancels its superseded run. CI runs on PRs and manual dispatch. Protected current-base requirements apply.

Before replacing a failed candidate, inspect available diagnostics across its jobs, including canceled jobs, and consolidate related fixture corrections before repushing. A pending job conclusion means its result is unknown; report only failures or passes supported by the available diagnostics. Running-job logs may be unavailable through the API, so missing logs do not establish success.

Locked installs use `--no-audit`; explicit audits own advisory reporting. Linux PR CI audits changes to dependency manifests, the install policy and audit/CI workflows; manual full CI also audits. The separate dependency-audit workflow audits staging weekly and on explicit dispatch without installing dependencies. GitHub activates scheduled workflows only from the repository default branch: its weekly schedule starts after an authorized main promotion includes that workflow. Until then, the repository maintainer owns the weekly fallback. Run `audit:dependencies` on current staging and record the date, revision and result, or use a successful full staging dispatch as the record. No main promotion is implied by workflow changes.

Only regular UTF-8 edits to root `AGENTS.md`, `DEVELOPMENT.md`, `README.md`, `packages/villages/README.md` and Markdown guides directly under `docs/` qualify for documentation-only CI. These paths have been verified as prose, not runtime or package inputs; keep executable fixtures and build inputs elsewhere. The exact PR merge parent must match the event base; missing history, mode changes, new/deleted/renamed files, mixed or other paths and manual dispatch use full CI. Both platforms must independently confirm qualification, every required job must succeed and the final gate must check their agreement. This path performs no dependency installation, product builds, tests or artifact comparison. It produces no qualified package and reuses no prior results. Executable and ambiguous changes retain the Linux inventory, Windows smoke, verified artifacts and package parity.

Manual workflow operations must explicitly select the intended ref, for example `gh workflow run ci.yml --ref staging` or an explicitly chosen task branch. Default `main` still contains older workflow machinery; do not rely on an implicit default ref.

Unexpected build warnings, test stderr, browser console warnings/errors and uncaught page exceptions fail validation. Deliberate negative browser responses use the shared fixture helper to allow at most one diagnostic for that exact URL and response; other messages fail. Full and filtered runs verify the completion of every declared selected case. Dependency install scripts require the reviewed package.json policy; new scripts fail installation.

The runner executes selected tests afresh. Focused local tests are feedback; passing CI describes the tested merge candidate. The runner defaults to four workers and up to two local browser workers. `--jobs=1`, `--browser-jobs=1`, `--keep-going` and `--fail-fast` control execution. Resource locks prevent unsafe overlap; unknown suites run exclusively. While an exclusive suite waits, isolated suites can fill available workers. Start order can change; result order and the selected inventory remain unchanged. Logs, progress, first failure and coverage are under `.build-tmp/test-results`. Inspect the owner before recovering an interrupted checkout lock.

`npm run test:engine` is separate integration coverage. Its tests require an explicitly supplied compatible Engine root, existing built runtime or isolated Engine URL. They do not authorize Engine changes, builds, upgrades or personal installation operations. Mocked tests do not prove real-provider quality. Private Docker tooling verifies the delivery package once through actual activation, desktop/phone mounting and a package setting that survives restart in disposable provider-free storage. Run full Founding navigation, storage recovery or saved-world rehearsals when those behaviors change. Run private runtime regressions when their tooling changes, not for ordinary product PRs. Reuse unchanged proof for the same package and Engine identity.

`npm run bench:scene` runs synthetic Scene cases through the built package's HTTP handlers, including consequential events, long history, rich Wishes/Memories and saved-response replay. Build first. It verifies the archive and receipt inputs, then writes `.build-tmp/scene-cost/provider-free.json` with their identities, prompt bytes, explicitly estimated tokens, mocked completion count and accepted-state assertions. This command purchases no provider requests. Its estimates and local timings do not establish provider cache hits, real latency or cost parity; those require an authorized matched run through the actual Engine Game Mode and Villages providers with all retries included.

`npm run bench:scene:live -- <private-config.json> [report.json]` deliberately purchases model requests through actual Villages and Game Mode HTTP paths. Prepare a quiet synthetic Village and native Game chat on the same isolated Engine and saved connection first. Set `VILLAGES_ENGINE_URL` to its loopback URL (8500 is refused) and `VILLAGES_ENGINE_ADMIN_SECRET` when required. The private JSON supplies `sessionId`, `chatId`, `connectionId` and `pairs: [{id, message}]`; optional `runtimeIdentity` records externally verified package/image identities, while `rate` and `pricingProvider` supply separately verified current pricing. The driver never changes model settings or resets progress. It retains every tracked attempt, unknown billing, replay checks, provider usage and actual Game prompt hashes; rated costs remain distinct from invoices and provider-internal retries are explicitly unobservable. Human review of consequences and identity correspondence remains necessary.

Format 2 records ordered role and content hashes through each requested breakpoint in the provider-free report. These are pre-serialization comparisons. The live report retains raw Game generation info and includes native Claude cache reads and writes once in total input. Missing cache counters remain absent. `savedOutputCharacters` includes Game markup. Review actual playback before judging length or usability.

The report records `published` and `firstPassPublished` separately from the comparison status. A saved blank Game reply retains its usage and fails the comparison. A duplicate or ambiguous attempt can have unknown first-pass publication. `failedResponseCosts` reports the observed request count, known rated subtotal and unknown costs on confirmed unpublished turns, including a turn that stopped the run. Keep the earlier report when measuring an explicit retry.

The [Scene cost characterization](docs/scene-cost.md) records the actual staging integration target, measured provider usage, cache behavior and remaining limits.

## Preview and saved data

Villages is an unreleased prototype without a public installer or official catalog entry. Test installation is arranged separately; historical tagged downloads are not the current prototype distribution.

The current build reads format-20 Villages. The [saved-state contract](docs/architecture-migration.md#saved-work-and-compatibility) describes compatibility for earlier format-20 saves and preservation of existing storage. See [social Wishes](docs/wishes.md) for the current continuity behavior.

During development, **DEBUG Settings → Advance Village time** advances the current instance by a chosen elapsed duration. The saved offset survives restart; days are 24 hours. It runs ordinary absence catch-up across Village mechanics, including any normally enabled model work, and preserves active Scene snapshots and held failures. Operational clocks and model settings remain unchanged. It is available in every development instance. Before distributing the first external playtest build, remove the `TimeControl.tsx` UI and `/clock/advance` route. Retain saved-offset compatibility so existing development worlds do not jump backwards; resetting the offset is not an undo operation. Checkpoint retained worlds before consequential time tests.

**DEBUG Settings → Verbose runtime logging** defaults Off and can print prompts, replies and private conversation context in the server terminal. It is separate from destructive debug controls. Keep logs private. Background leases renew every 30 seconds while visible; unsettled work may use scoped status reads, while settled views have no dedicated polling timer. The [generation lifecycle](docs/generation-pipeline.md), [Scene privacy](docs/scene-response-privacy.md), [response recovery](docs/scene-response-recovery.md) and [saved-state contracts](docs/architecture-migration.md#saved-work-and-compatibility) own request, evidence, persistence and compatibility details.

Sprite setup is provider-free. Untouched Appearance uses available automatic defaults; players can adjust them manually. Ordinary Say and Do use the client’s default sprites and speaker emphasis. Dedicated modes that request expression cues still use a captured catalog. Code owns placement, mirroring and animation.

New previews copy selected setup and Villages data into independent storage. Use the verified seed, or create a fresh checkpoint through the guarded native procedure when current progress matters and 8500 is idle. Reuse a healthy preview during feedback. A broken disposable preview can be replaced in a separate empty slot without restarting or clearing the old world's held work. Preserve explicit keep requests and follow the private guide for cleanup. Deliberate paid requests and personal operations require separate authorization.

## Build and release

The builder owns generated bundles, manifests, locales and ZIPs. Commit maintained sources, tests and documentation. Locked dependencies and pinned public Engine declarations permit standard builds without an Engine checkout. `sources/engine-public/PROVENANCE.md` identifies those declarations. The standard server package requires Engine 2.5.2 and Capability API 1.818 or later.

### On-device package

A phone browser connected to a computer uses the standard package. For a phone running Engine's core in a worker, use a separate archive with the same desktop server and the additional `phoneServer` entry point. This variant requires Capability API 1.877. Creating signature artwork and editing sprite pixels also need a worker with `createImageBitmap` and a 2D `OffscreenCanvas` that can encode PNGs. If the web view lacks these APIs, Villages keeps existing artwork and declines new signature requests before spending.

1. Prepare a clean, isolated Engine checkout at the commit in `packages/villages/engine-boundary.json`. Install Engine's frozen dependencies following its repository instructions. The phone builder uses that checkout's public shared exports and upstream package builder.
2. From Villages, run `corepack npm run build:phone -- <absolute-engine-checkout>` and `corepack npm run verify:package -- --phone`. The builder writes `artifacts/villages-<version>-phone.zip` and `.build-tmp/phone/package-build.json`. The standard archive and receipt remain available separately.
3. For the optional integration test, build Engine's client and shared package with its normal `pnpm build`, run `node scripts/build-web-core.mjs --out .tmp/web-core-bed` there and install the matching Playwright Chromium and WebKit browsers. Set `MARINARA_ENGINE_ROOT` to that checkout and run `corepack npm run test:engine -- --filter=phone-engine` from Villages. Engine's test harness uses fresh in-memory storage and a local fixture provider. It covers activation, route validation, persistence across core restarts, touch navigation and prompt overrides.

### Reproducibility

`npm run verify:build` remains a focused build-tool check: it builds twice, compares archive hashes and checks that tracked source bytes are unchanged. Run it when changing the builder, archive generation or build inputs whose determinism is in question. Ordinary CI uses the two independent platform builds and package parity instead of building twice on each platform. The latest build receipt is `.build-tmp/package-build.json`; exact retained archives are under `artifacts/<version>/<source-content-hash>/<archive-sha256>.zip`. Version equality alone does not establish package identity.

### Publish to staging

With the owner's approval, merge the PR into GitHub staging through the staging turn. Confirm the merge and check whether shared Local can safely fast-forward. This completes the staging request.

### Publish to the custom Agent Organizer catalog

Follow these steps only when catalog publication is requested.

1. When publishing changed package bytes, choose a higher Villages version before final CI. A matching ZIP digest can reuse the current catalog entry.
2. For a revision already merged through the staging turn, reuse the successful full `ci.yml` run for the merged staging PR when its authenticated build receipts prove the exact merged tree; do not repeat the suite after an unchanged merge. Bind the run to the merged PR's final head and staging merge commit, and verify successful required jobs, Linux and Windows artifact digests, matching inner ZIP hashes and build receipts. If no qualifying full run and retained package artifacts exist, explicitly dispatch `ci.yml` on `staging` and qualify that exact revision. Documentation-only CI produces no release package. Verify the exact package on a compatible Engine.
3. Before advertising the version in Agent Organizer, stage both original authenticated Actions ZIPs from that run in the 8500 host's private catalog cache using the isolated runtime guide. Verify both files at their final artifact-ID paths against GitHub's artifact digests. Defer catalog publication if either check fails.
4. Create a draft prerelease tagged `agent-catalog-artifacts-<first-16-hex-of-sha256>` at the qualified staging commit. Attach the verified ZIP as `villages-<version>-<first-16-hex-of-sha256>.zip`, verify the asset digest and publish the immutable prerelease. Reuse an existing asset only when its full digest and size match. Update `catalog.json` on `agent-catalog` with the manifest, HTTPS asset URL, byte count and full SHA-256. Set `provenance.kind` to `custom` and `provenance.url` to the successful staging workflow run. Verify the published catalog and downloadable ZIP before reporting publication.
5. Report the staging merge and catalog publication. The owner selects the update in 8500 Agent Organizer, which checks and activates the chosen package. A catalog publication alone leaves the running instance available for play.

### Numbered releases

For an explicitly authorized numbered release:

1. Choose the deliberate release version once in the package definition. Do not bump it for each development edit. Preserve published numbered bytes.
2. Open the staging-to-main PR. Obtain all required checks for its current merge candidate. Record the successful Actions run URL, tested Git SHA/tree, package artifact and SHA256. Download the artifact from that successful run; verify its hash and the Linux/Windows parity job. If a merge changes executable source, validate the new candidate.
3. Rehearse the exact ZIP with guarded provider-free packaged verification and, when needed, a checkpointed copy of an existing world. Preserve rollback and review meaningful saved-data compatibility changes.
4. Obtain explicit authorization for main promotion and numbered publication. Publish the verified immutable artifact, not an unverified rebuild. Record the version, commit, run URL and archive hash in the normal release description.

Required checks must pass for the current candidate. A staging merge alone does not publish a package.

## Product contracts

Client features own screens/actions; the shell composes them. Server features coordinate requests, domain modules own rules and saved models, adapters own host I/O, and jobs own background work. Shared contracts/calculations remain explicit. `scripts/feature-interfaces.mjs` declares cross-feature contracts; architecture checks enforce client/server privacy and domain boundaries and reject missing literal relative imports in standalone scripts. These checks run through `check`, `check:changed` and CI. A new layer or interface needs a concrete purpose.

Saved-data changes must preserve existing worlds or explicitly explain the compatibility decision. The fresh-world 0.7.0 baseline is historical, not authorization for future loss. See [architecture and compatibility](docs/architecture-migration.md). Engine image styles use the public shared export and HTTP API; private Engine implementations are not bundled. Product details belong in `packages/villages/README.md` and relevant feature docs.

When changing the workflow, compare the burden of the old and new paths, including queueing and owner interventions. Measure request-to-preview or staging time when delivery speed is the reason for the change.
