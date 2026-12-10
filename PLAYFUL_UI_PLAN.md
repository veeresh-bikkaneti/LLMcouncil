# Playful UI redesign plan

Keep the existing local runtime and Council/chat state untouched. Change only presentation and small interaction affordances.

The visual system will move from pale utility UI to a dark navy studio dashboard. Use a deep navy shell, warm off-white text, indigo/coral/mint role accents, crisp cards, and subtle gradients. Long-form answers remain on high-contrast surfaces with generous line height.

Add a compact phase rail for Council runs: Intake, Evidence only when a GitHub packet is being opened, Perspectives, and Comparison. Map `sources`, `sealed`, `cross`, `ruling`, and `done` explicitly from existing state. Quick mode must not imply two perspectives. The current phase receives an accent dot and completed phases receive a check. This is a visual projection only; it must not create a second state machine.

Add lightweight original role badges using CSS shapes and initials rather than image downloads. Lens, Stacks, and the deterministic comparison get distinct colors. Use small entrance animations and a restrained completion shimmer. Respect `prefers-reduced-motion` by disabling all decorative motion.

Make the local status more prominent. Keep the honest copy about the one-time model download and browser cache. Add a small “local / cached” meter that uses existing `tinyIsWarm()` state only. It must not imply readiness before the model is warm or imply cloud availability. Preserve the existing one-time-download and GitHub public-request explanation.

Improve chat presentation with a welcome panel, clearer message bubbles, a colorful assistant badge, and a visible local-only label. Keep clear chat and stop behavior unchanged.

Add Cmd/Ctrl+Enter to the Council textarea with the same guards as the buttons; chat already supports it. Keep mobile layouts single-column with no horizontal overflow. Long answers must retain readable line height, break long links/tokens, and never be squeezed by grid children.

All badges, rail states, meters, shimmer, and entrance effects are nonessential. Keep focus rings visible on the dark palette and explicitly remove shimmer and entrance movement under `prefers-reduced-motion`. Keep the answer and local status visually primary instead of stacking every decoration above the first result.

Do not add sound, external fonts, image downloads, cloud requests, or new dependencies. Validate with source lint, typecheck, focused tests, production build, Pages build, and a served-page smoke test.
