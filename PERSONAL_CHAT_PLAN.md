# Personal-chat implementation plan

## Goal

Add a personal-chat mode to the existing browser-local Council without adding cloud AI, paid API keys, another model download, or a second runtime. A chat turn uses the already cached Wllama model and exactly one local generation.

## Runtime design

- Add `ChatMessage` and `ChatState` types in `protocol.ts`.
- A message has a stable `id`, `role` (`user` or `assistant`), `content`, and `at` timestamp. Failed turns are represented as assistant error messages so the user can see partial failure without losing earlier turns.
- Refactor the module-level boolean into an explicit shared acquire/release boundary used by both `runBrowserHearing` and `runPersonalChat`. Acquire before any model work, release in `finally`, and return a stable busy error when Council and chat contend for the model.
- Add a browser runtime function such as `runPersonalChat` in `browserHearing.ts`.
- The function accepts the current messages, the new user text, `stopped`, and status callbacks. It calls the existing lazy `ensureTiny` path once per turn through a chat-specific completion function. It never calls `hearing.ts`, XAI, or any cloud fallback.
- Use a short chat system prompt that asks for a direct, useful answer and does not request Council JSON. Keep the output cap small enough for the 135M model and current `n_ctx`.
- Export a pure prompt builder with explicit limits for message count, characters, role delimiters, system text, and output budget. Select the newest messages, then render them in chronological order. Always preserve the current user turn, and reserve context for the response within the 1024-token model window.
- Return a typed chat result with `completed`, `stopped`, and `failed` outcomes. Stop behavior remains cooperative: the UI sets a stop ref, the runtime checks it before loading and before generation, and a stopped turn does not append an assistant answer. Wllama has no cancellation signal, so an in-flight call holds the shared lock until its promise settles and late results are ignored.

## Progress and model lifecycle

- Reuse the existing model singleton and `onStatus` download messages. Chat must show the same first-download progress and cached-model state as Council.
- Do not eagerly initialize the model on page load. The first chat or Council action loads it lazily.
- Keep the existing single active-run lock shared by Council and chat, so two generations cannot compete for Chrome memory.
- Keep partial Council results unchanged. A chat generation failure becomes a visible assistant error state and does not erase the thread.
- Use a request identity and mounted flag in the UI. Late status or completion callbacks from a stopped, cleared, superseded, or unmounted request must not mutate the visible thread.

## Persistence and UI

- Store the chat thread in a separate localStorage key, for example `llmcouncil.chat.v1`, with a bounded message count and size on load/save.
- Add strict schema validation for the version, roles, non-empty bounded content, finite timestamps, message count, and serialized byte size. Ignore malformed or oversized data, and swallow storage quota errors without breaking the UI.
- Add a visible mode switch with two modes: `Council` and `Personal chat`. Council retains its existing question composer, evidence, results, recent-question history, and Markdown export. Chat gets a message list, a compact composer, send/stop controls, model status, and a clear-chat action.
- Keep chat messages visually distinct by role. Use plain, specific copy: local, private to this browser, and no API key required.
- Disable the chat send action for empty input or while another run is active. Clear chat is local and reversible only through the user’s next message, so no confirmation is needed. Switching modes preserves both states but does not bypass the shared lock.
- Preserve chat across reloads but do not mix chat messages into Council docket history or Council Markdown exports.
- Switching modes must not delete either mode’s state. Council can remain visible as the default mode for existing users.

## Testing

Add focused tests for:

1. first chat turn: one user message produces one assistant result through the local runtime boundary;
2. multi-turn context: prior user and assistant text is included in the prompt in order;
3. context truncation: oldest content is removed under the message/character budget while the newest user turn remains;
4. empty and failed generation: empty output is reported as a failure and prior messages remain intact;
5. stopping: a stopped turn returns a stopped result and does not create an answer;
6. reload persistence: valid stored messages load and malformed/oversized data is rejected;
7. clear-chat: the storage key and in-memory thread are cleared;
8. no XAI/cloud invocation: the chat path imports only browser-local runtime code and does not call the cloud hearing path.

Also cover shared lock contention, late completion after stop or clear, malformed persisted messages, quota failures, and unmount-safe callbacks.

Run focused tests, lint, typecheck, production build, Pages build, and a served static smoke test before deployment.
