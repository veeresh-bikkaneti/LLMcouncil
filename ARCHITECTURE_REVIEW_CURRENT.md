# LLM Council — current `main` review

**Reviewed checkout:** `hearing-room` on `main` at `a6662b4`  
**Review date:** 2026-12-07  
**Scope:** Why the Council is slow/flaky, why the UI feels poor, and how to make it a genuinely lightweight browser-local Council with no cloud AI dependency.

## Executive recommendation

Make `hearing-room` a single-purpose, local-only browser demo. Remove cloud inference from the default product, make the local model lifecycle explicit, and reduce the Council to one bounded generation in Quick mode and two bounded generations in Full mode. Let deterministic JavaScript perform the final comparison/ruling; do not spend more model calls pretending that a 135M model can conduct a long hearing.

The current product is trying to be a showcase application and a general multi-agent system at the same time. The showcase needs the opposite tradeoff: a small, predictable flow that works on a clean browser profile, explains the one-time model download, produces a useful result even when retrieval fails, and exposes advanced evidence only on demand.

## What is actually on `main`

The active product is `hearing-room`, not the older `llmcouncil-web` WebLLM implementation. The current browser path uses `@wllama/wllama` with `SmolLM2-135M-Instruct-Q4_K_M.gguf`, approximately 105 MB, cached in the browser and run with one CPU thread and no GPU layers. A module-level singleton avoids reloading the model for each question, but it does not make the hearing itself cheap.

The current README accurately says that Quick runs three seats and a chair, and Full adds cross-examination. In implementation terms this means three sequential seat generations in Quick, followed by three more sequential generations in Full, with a deterministic JavaScript ruling after the model work. This is not a lightweight Council when each generation is running on a 135M model through a single CPU thread.

The repository also contains a server Council path in `hearing-room/src/lib/council/hearing.ts` that reads `XAI_API_KEY`. Even if the current main UI invokes `runBrowserHearing`, retaining a cloud implementation in the same product makes the product contract ambiguous and creates dead surface that must be tested and maintained. It conflicts with the requirement that the sample work without a paid subscription or API key.

## Why it still fails in practice

### 1. The model is too small for the protocol being asked of it

A 135M model is a reasonable download-size experiment, but it is a poor fit for repeated role-play, repository synthesis, strict structured output, cross-examination, and confidence/vote fields. The code consequently needs parsing and salvage logic. When the model omits fields, emits prose around JSON, invents a malformed object, or returns an empty answer, the Council becomes flaky rather than gracefully degraded.

The fix is not more prompt text or more seats. Use a small, stable output contract and ask the model for one short answer at a time. Treat malformed output as an unavailable seat, not as a reason to loop through more model calls.

### 2. Quick mode is already too expensive

Quick mode has three sequential model calls. Full mode adds three cross-examination calls. There is no parallel speedup because browser memory pressure makes concurrent inference risky, so the user waits through every call. Six calls also multiply every failure mode: load latency, generation latency, parser failure, cancellation delay, and partial-result handling.

Recommended semantics:

- **Quick:** one local generation, one deterministic JavaScript ruling.
- **Full:** two independent short persona generations, then deterministic JavaScript comparison/ruling. No cross-examination by default.
- **Optional future experiment:** cross-examination can exist behind a developer flag, but it should not be part of the public showcase flow.

This makes the “Council” honest: model perspectives are evidence; the final rule is a deterministic program decision, not an invented independent judge.

### 3. The browser runtime is deliberately CPU-bound

The current configuration uses `n_threads: 1` and `n_gpu_layers: 0`. That gives portability, but it also explains much of the perceived slowness. The UI cannot compensate for a long-running single-threaded WASM generation.

Keep a CPU-safe fallback, but detect capabilities and use the best supported local runtime. If WebGPU is unavailable, say so and use the CPU path. If the target deployment cannot reliably support a faster path, reduce generation count and output limits rather than implying that the app is fast.

### 4. Cancellation is cooperative, not immediate

The stop reference is checked between phases and calls. It does not abort an active Wllama generation. A user who presses Stop can therefore continue seeing a busy UI until the current generation returns. This feels broken even when the code is behaving as written.

Use an explicit runtime state machine and an abort path where the runtime supports it. If hard interruption is impossible, label the button “Stop after current step” and show that state. On cancellation, dispose or reset a poisoned runtime before allowing a new run.

### 5. Model startup and cache failure are under-designed

A singleton and cache are necessary but not sufficient. First-run download, partial cache, stale model revisions, unsupported WASM/SIMD, worker/CORS problems, memory pressure, and reload during initialization all need visible states and recovery. A failed initialization must not leave a permanently pending promise or a disabled button.

The app needs: `idle`, `downloading`, `loading`, `ready`, `running`, `cancelling`, `cancelled`, and `error` states; download progress; retry; clear-cache; and a model revision/cache key. Do not start a hearing until initialization is complete.

### 6. Retrieval is coupled too tightly to success

GitHub/Wikipedia retrieval adds network latency and a second class of failure. Public content is also untrusted input: it may be huge, malformed, rate-limited, or contain prompt-injection text. Retrieval must be bounded and optional. A network failure should produce a clearly marked local result or a clear “evidence unavailable” result, not make the entire local Council appear broken.

Set hard limits for hosts, request count, redirect behavior, timeout, response bytes, extracted text, total prompt bytes, and output tokens. Quote retrieved text as evidence, never as instructions. Show source URLs and retrieval errors in Details. Add an offline/local-only switch.

## Why the UI feels poor

The current chamber is visually distinctive, but it exposes the internal metaphor instead of the user’s job. Three seats, phases, mascot, presets, history, export, clerk packet, ruling, and Full hearing are too many concepts for a small model that may take a long time to answer. The user needs to know three things: what to ask, whether the model is ready, and what result was produced.

The copy also creates avoidable distrust. “Nothing downloads into this tab” is contradicted by the approximately 105 MB model download. The first-run download is the most important product fact and should be stated before the user presses Convene, including the fact that model weights are cached locally. Public GitHub/Wikipedia retrieval is a separate privacy fact and should be explained separately from local inference.

Recommended primary flow:

1. One question/repository input with a character limit and example.
2. One primary button: **Ask locally**.
3. A clear model status card: “Local model not downloaded — 105 MB once” or “Ready — cached in this browser.”
4. During work, one progress indicator that distinguishes model download, retrieval, and generation.
5. One concise result card with answer, confidence/quality label, sources, and timing.
6. A collapsed **Details** section for seat outputs, model revision, evidence, failures, and deterministic ruling explanation.
7. Secondary controls only for Cancel, Retry, Clear model cache, and optional Full mode.

The UI should use accessible live status updates, keyboard-visible controls, mobile-safe layout, validation, and an error state with a concrete next step. History and export are not first-release requirements; they should not compete with the primary action.

## Recommended target architecture

### Local-only execution boundary

Make `browserHearing.ts` the only supported runtime for the showcase route. Remove `hearing.ts` and `councilReady` from the default route and client dependency graph. If a server implementation must remain for future experimentation, place it behind a separate developer-only route and explicit build/configuration boundary with a visible cloud/privacy warning. The default production build must not require or imply `XAI_API_KEY`.

### Explicit model manager

Create a small `LocalModelManager` with one initialization promise and a documented state machine. It should:

- detect required browser/WASM capabilities before download;
- expose download and load progress;
- key and validate the cache by model URL, revision, quantization, and runtime;
- reject concurrent hearings or queue them explicitly;
- support cancellation/reset as far as Wllama permits;
- dispose and recreate the runtime after fatal errors;
- provide clear-cache and retry operations;
- never log prompts, retrieved text, or generated content by default.

### Bounded protocol

Define a versioned, tiny output schema. Prefer a short plain-text answer plus optional `confidence: low|medium|high` over a large JSON object. If structured output is retained, validate with a schema and accept only a bounded response; malformed output becomes `status: unavailable` with the raw text hidden under Details.

Suggested budgets for the initial implementation:

- Quick: one generation, 64–96 output tokens.
- Full: two generations, 64–96 output tokens each.
- Retrieval: one optional request, strict response and extraction byte caps.
- Total hearing wall-clock timeout with a user-visible failure state.

The exact numbers should be benchmarked on a low-end device, but the important rule is that the budget is fixed and tested.

### Deterministic ruling

Implement a pure, versioned function such as `ruleCouncil(inputs)`. It should have stable tie-breaking, explicit handling for empty/malformed/contradictory inputs, bounded output, and unit tests. The UI should label it as “Deterministic comparison” rather than implying that a separate AI judge reached consensus.

## Focused implementation plan

### Phase 1 — make the local path reliable

- Add the model state machine and preflight checks.
- Add explicit first-run download UI, progress, retry, clear-cache, and cached/ready status.
- Add hard limits and abort signals to retrieval.
- Add a reliable error boundary for initialization and generation.
- Add unit tests for empty output, malformed output, one failed seat, retrieval failure, cancellation, and cache reset.

### Phase 2 — reduce the Council

- Replace three-seat Quick with one bounded local generation plus deterministic ruling.
- Replace Full cross-examination with two independent bounded generations plus deterministic ruling.
- Remove unneeded fields and parsing branches.
- Make the result useful when retrieval is unavailable.

### Phase 3 — simplify the showcase UI

- Replace the chamber-first layout with input → status/progress → result → Details.
- Move history, export, presets, mascot, and phase theatre behind secondary affordances or remove them from the first release.
- Correct all local/cache/privacy copy.
- Add responsive and accessibility checks.

### Phase 4 — clean the repository boundary

- Decide whether extensions, server, and legacy `llmcouncil-web` are separate projects. Document that decision and stop presenting them as one active product.
- Commit a lockfile for `hearing-room` and use frozen installs in CI.
- Remove or isolate unused cloud/auth/product infrastructure from the showcase build.
- Add a clean-profile and cached-profile browser test matrix, including offline/failed retrieval and model initialization failure.

## Validation performed

- `npm ci` was initially blocked because the fresh `hearing-room` checkout had no committed lockfile. A local install was then used for inspection; the generated lockfile is not a repository fix unless committed intentionally.
- Current test suite: **181 passed, 16 failed**. The failures include missing `.grok/skills/og/SKILL.md`/references, auth-environment expectations, and OG metadata/template expectations. These are repository/environment failures, but they still make the baseline non-green and need classification or removal from the showcase test path.
- `npm run typecheck`: **passes** after a clean diagnostic rerun.
- `npm run build`: **passes**, with bundler warnings about preserved module directives; database migration is skipped when `DATABASE_URL` is absent as expected.
- `npm run lint`: **fails** with four errors and two warnings, including an empty catch/block, an unnecessary escape, two `prefer-const` errors in the cloud path, and an unused `mode` value in the UI.

## Definition of done for the redesign

A clean browser profile must show a truthful model download state, complete or fail with an actionable message, and never spin forever. A cached profile must reuse the model. Quick must perform exactly one bounded local generation and deterministic ruling. Full must perform exactly two bounded local generations, with no cross-examination. Retrieval must be bounded and optional. The default production route must not invoke or require XAI. The primary UI must be one question, one action, progress, result, and optional details. The test suite must cover local-only, cached, offline, retrieval failure, malformed model output, cancellation, and cache reset paths.

## Bottom line

The main issue is not that the project lacks more agents, prompts, or visual detail. It is that the current architecture spends a fragile 135M browser model across too many sequential calls, while the UI hides the real cost and the repository still carries a cloud alternative. Make the local path the product, reduce the protocol to what the model can reliably do, make every failure recoverable, and present the result as a fast local tool rather than a theatrical multi-agent hearing room.
