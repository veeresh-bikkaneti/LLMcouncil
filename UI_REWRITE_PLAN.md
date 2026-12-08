# UI rewrite plan: modern local Council

## Goal

Replace the remaining “hearing room” theatre with a calm, modern local-tool interface that makes the browser-local model status, input, progress, and result immediately understandable. The UI should feel designed, not generated: no mascot, no fake institutional language, no decorative gradients, no excessive labels, and no visual promises the 135M local model cannot keep.

## Scope

- Rewrite the rendered UI in `hearing-room/src/components/council/chamber.tsx` while preserving the existing run/history/export behavior and legacy docket compatibility.
- Replace the visual system in `hearing-room/src/styles.css` with a restrained neutral palette, one accent, clearer type scale, and minimal motion.
- Keep inference/runtime behavior unchanged except for UI-facing status copy and state presentation.
- Do not add a UI library or cloud service.
- Do not redesign auth, server infrastructure, extensions, or the legacy app.

## Design direction

Use a quiet productivity-tool aesthetic: warm white/soft graphite background, thin neutral borders, compact top bar, one blue-violet or cobalt accent, 12–16px body text, and generous but controlled spacing. Use a single primary content column with a clear input card and result card. Avoid gradients, glassmorphism, glowing borders, mascot imagery, fake stamps, pseudo-editorial headlines, and excessive monospace uppercase labels.

The page should communicate four states in order: model readiness, question input, local processing, and answer. Secondary evidence, response details, history, and export should be visually subordinate and collapsed or placed below the primary result.

## Layout

1. Compact header: product name “Council”, a small “Runs locally” status pill, and a text link/button for model cache information.
2. Main hero/input card: short heading “Ask a question.”, one textarea, character count, example chips, one primary “Ask locally” action, and a secondary “Use two perspectives” action.
3. Privacy/model note: concise text that the first run downloads approximately 105 MB into this browser cache and that GitHub links trigger a small public evidence request.
4. Processing panel: one progress row with a clear status message, no three-step courtroom tracker, and a stop control using honest wording.
5. Result panel: answer first, then confidence/response count/timing metadata, then optional evidence and response details.
6. History: a low-contrast “Recent questions” list below the result, not a primary navigation surface.

## Component behavior

- Remove `Mascot` and its asset dependency from the active screen.
- Preserve `HISTORY_KEY`, the `Docket` shape, seat IDs, `toMarkdown()` inputs, and legacy three-seat/cross-note records exactly as stored.
- Make the local/cache status real: distinguish not loaded, loading, ready in this browser, and error using runtime state/copy rather than a decorative “local” badge.
- Replace “Hearing room”, “Clerk”, “Ruling”, “On the record”, “Sealed”, and “Cross-exam” language with plain product language: “Council”, “Evidence”, “Answer”, “Recent questions”, and “Responses”.
- Render only active responses for new Quick/Full runs; preserve old three-seat records when viewing history.
- Show a useful empty state before the first run rather than placeholder cards.
- Keep `role=status` for progress and `role=alert` for errors.
- Keep status transitions specific: public evidence, model download, local response one/two, deterministic answer, stopped, and error.
- Use a narrow status live region rather than putting the entire result tree under `aria-live`; add visible `:focus-visible` treatment to every interactive control.
- Keep Save markdown as a quiet secondary action.
- Make all buttons at least 44px tall and preserve visible focus rings.
- Support mobile width without horizontal scrolling.

## Acceptance criteria

- No mascot, decorative background gradients, fake courtroom metaphor, or excessive uppercase microcopy remains in the active Council screen.
- The first viewport has one obvious primary action and a clear local/cache explanation.
- A new run presents one Quick response or two Full responses, never three empty seat cards.
- Processing has one clear status and a truthful stop affordance.
- Results put the answer before metadata and details.
- Plain questions visibly identify local-only provenance; GitHub questions visibly identify the public evidence request separately.
- Seeded legacy records containing Pulse or cross-notes still render and export unchanged.
- Legacy history records remain readable and exportable.
- `npm run typecheck`, `npm run lint`, focused Council tests, and `npm run build` pass.
- Served HTML still contains the main product title and local download explanation.
