# Chrome built-in AI notes

Sources:
- https://developer.chrome.com/docs/ai/prompt-api
- https://developer.chrome.com/docs/ai/built-in
- https://developer.chrome.com/docs/ai/understand-built-in-model-management

The official Prompt API uses Gemini Nano in Chrome. On the web, the current documentation lists Chrome 148 as the target and the Prompt API can be unavailable depending on browser version, device eligibility, storage, and policy. The API is exposed as `LanguageModel`.

Official flow: call `await LanguageModel.availability(options)` with the same options used for prompting. If available, call `LanguageModel.create({ monitor(m) { m.addEventListener('downloadprogress', ...); } })`, then call `session.prompt(text, { signal })` or `session.promptStreaming(text)`. The Prompt API supports an `AbortSignal` for stopping prompts. Sessions retain conversation context, expose `contextUsage` and `contextWindow`, and can emit `contextoverflow`.

Chrome requirements documented for foundation-model APIs include Windows 10/11, macOS 13+, Linux, or supported Chromebook Plus; at least 22 GB free storage; GPU over 4 GB VRAM or CPU with at least 16 GB RAM and 4 cores; and an unmetered connection for the initial download. After download, inference is local and does not send data to Google or a third party. Chrome manages downloads, updates, and purges automatically.

Implementation implication: add an optional feature-detected Chrome-native chat adapter using `globalThis.LanguageModel`, with download progress and AbortSignal, but retain Wllama as the browser-local fallback for unsupported Chrome, other browsers, and devices that report `unavailable`. Do not call cloud APIs. The user should see which local engine is active: Chrome Gemini Nano or cached Wllama.
