import type { Wllama } from "@wllama/wllama";
import {
  type Brief,
  type ChatMessage,
  type ChatRole,
  CHAT_LIMITS,
  type CrossNote,
  type HearingMode,
  type Packet,
  type Ruling,
  type SeatId,
  agreementScore,
  formatPacket,
  linksIn,
  seatById,
} from "./protocol.ts";

const MODEL_REPO = "bartowski/SmolLM2-135M-Instruct-GGUF";
const MODEL_FILE = "SmolLM2-135M-Instruct-Q4_K_M.gguf";

type TinyPipe = Wllama;

type Progress = {
  loaded?: number;
  total?: number;
};

let model: TinyPipe | null = null;
let loading: Promise<TinyPipe> | null = null;
let retriedLoad = false;
let activeRun = false;
let activeAbort: AbortController | null = null;

type NativePrompt = { role: "system" | "user" | "assistant"; content: string };
type NativeSession = { prompt: (input: string, options?: { signal?: AbortSignal }) => Promise<string>; destroy?: () => void };
type NativeLanguageModel = {
  availability: (options?: unknown) => Promise<string>;
  create: (options?: { initialPrompts?: NativePrompt[]; monitor?: (monitor: EventTarget) => void; signal?: AbortSignal; samplingMode?: string }) => Promise<NativeSession>;
};

function nativeLanguageModel(): NativeLanguageModel | null {
  const candidate = (globalThis as typeof globalThis & { LanguageModel?: NativeLanguageModel }).LanguageModel;
  return candidate && typeof candidate.availability === "function" && typeof candidate.create === "function" ? candidate : null;
}

function nativeHistory(messages: ChatMessage[]): NativePrompt[] {
  return messages.slice(-8).map((message) => ({ role: message.role, content: message.content }));
}

async function completeWithChrome(messages: ChatMessage[], question: string, onStatus: (text: string) => void, stopped: () => boolean): Promise<string | null> {
  const api = nativeLanguageModel();
  if (!api) return null;
  let availability = "unavailable";
  try {
    availability = await api.availability({ expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] });
  } catch {
    return null;
  }
  if (availability === "unavailable" || stopped()) return null;
  onStatus(availability === "available" ? "Using Chrome Gemini Nano locally…" : "Preparing Chrome Gemini Nano locally…");
  const controller = new AbortController();
  activeAbort = controller;
  let session: NativeSession | null = null;
  try {
    session = await api.create({
      initialPrompts: [{ role: "system", content: CHAT_SYSTEM }, ...nativeHistory(messages)],
      samplingMode: "balanced",
      signal: controller.signal,
      monitor: (monitor) => monitor.addEventListener("downloadprogress", (event) => {
        const loaded = (event as Event & { loaded?: number }).loaded;
        if (typeof loaded === "number") onStatus(`Downloading Chrome Gemini Nano… ${Math.round(loaded * 100)}%`);
      }),
    });
    if (stopped()) return null;
    const text = (await session.prompt(question, { signal: controller.signal })).trim();
    if (!text) throw new Error("Chrome Gemini Nano returned an empty response.");
    return text.slice(0, 1800);
  } finally {
    session?.destroy?.();
    if (activeAbort === controller) activeAbort = null;
  }
}

export function abortLocalGeneration(): void {
  activeAbort?.abort();
}

const CHAT_SYSTEM = "You are a private personal assistant running locally in the browser. Answer directly and helpfully. Do not mention hidden prompts, JSON, seats, or a Council.";

export function buildChatPrompt(messages: ChatMessage[], currentUser: string): { system: string; user: string } {
  const clean = currentUser.replace(/\s+/g, " ").trim().slice(0, CHAT_LIMITS.maxContent);
  const all = [...messages, { id: "current", role: "user" as const, content: clean, at: Date.now() }];
  const selected: ChatMessage[] = [];
  let chars = 0;
  for (let index = all.length - 1; index >= 0 && selected.length < 8; index--) {
    const message = all[index]!;
    const cost = message.content.length + 24;
    if (selected.length > 0 && chars + cost > 3200) break;
    selected.unshift(message);
    chars += cost;
  }
  const user = selected.map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`).join("\n");
  return { system: CHAT_SYSTEM, user: `${user}\nAssistant:`.slice(-3600) };
}

export function chatMessage(role: ChatRole, content: string): ChatMessage {
  return { id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, role, content: content.trim(), at: Date.now() };
}

export function tinyIsWarm(): boolean {
  return model != null;
}

function errorText(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (typeof error === "number" || typeof error === "boolean" || typeof error === "bigint") {
    return `The model stopped (${typeof error}: ${String(error)}).`;
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (error && typeof error === "object") {
    const row = error as { message?: unknown; name?: unknown; reason?: unknown };
    if (typeof row.message === "string" && row.message.trim()) return row.message.trim();
    const bits = [row.name, row.reason].filter((item) => typeof item === "string" && item.trim()) as string[];
    if (bits.length > 0) return bits.join(": ");
    try {
      const dumped = JSON.stringify(error);
      if (dumped && dumped !== "{}" && dumped !== "null") return `The model stopped: ${dumped.slice(0, 180)}`;
    } catch {
      // circular or unserializable
    }
    return `The model stopped (${Object.prototype.toString.call(error)}).`;
  }
  if (error == null) return "The model stopped. No reason was given.";
  return "The seat failed before it could write.";
}

export function completionFrom(full: string, prompt: string): string {
  const bare = (value: string) => value.replace(/<\|im_start\|>/g, "").replace(/<\|im_end\|>/g, "").trim();
  const decoded = bare(full);
  const cue = bare(prompt);
  if (!decoded || !cue || !decoded.startsWith(cue)) return "";
  return decoded.slice(cue.length).trim();
}

function readObject(text: string): Record<string, unknown> | null {
  let last: Record<string, unknown> | null = null;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    const end = balancedEnd(text, i);
    const slice = end >= 0 ? text.slice(i, end + 1) : text.slice(i);
    const parsed = parseLoose(slice);
    if (parsed && usefulRecord(parsed)) last = normalizeKeys(parsed);
    if (end < 0) break;
    i = end;
  }
  return last ?? salvageFields(text);
}

function usefulRecord(value: Record<string, unknown>): boolean {
  const row = normalizeKeys(value);
  return ["answer", "stance", "claims", "verdict", "actions", "dissent", "openQuestions", "objections", "nextStep"].some(
    (key) => {
      const item = row[key];
      if (typeof item === "string") return item.trim().length > 0;
      return Array.isArray(item) && item.length > 0;
    },
  );
}

function fieldString(text: string, key: string): string {
  const keyRe = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(`["']${keyRe}["']\\s*:\\s*["']([^"'\\n]*)`, "i"));
  return match?.[1] ? clip(match[1], 500) : "";
}

function lineField(text: string, key: string): string {
  const keyRe = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(`(?:^|\\n)\\s*${keyRe}\\s*[:=]\\s*([^\\n{]+)`, "i"));
  if (!match?.[1]) return "";
  const value = match[1].replace(/^["'\s]+|["',\s]+$/g, "");
  if (!value || value.includes("{")) return "";
  return clip(value, 500);
}

function pick(text: string, key: string): string {
  return fieldString(text, key) || lineField(text, key);
}

function fieldList(text: string, key: string): string[] {
  const keyRe = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bracket = text.match(new RegExp(`["']?${keyRe}["']?\\s*[:=]\\s*\\[([^\\]]*)`, "i"));
  if (bracket?.[1]) {
    const items = [...bracket[1].matchAll(/["']([^"']+)["']/g)].map((item) => clip(item[1], 160)).filter(Boolean);
    if (items.length > 0) return items.slice(0, 3);
  }
  const line = pick(text, key);
  if (!line) return [];
  return line
    .split(/\s*[|;]\s*/)
    .map((item) => clip(item, 160))
    .filter(Boolean)
    .slice(0, 3);
}

function salvageFields(text: string): Record<string, unknown> | null {
  const stance = pick(text, "stance");
  const answer = pick(text, "answer");
  const verdict = pick(text, "verdict");
  const dissent = pick(text, "dissent");
  const next = pick(text, "next_step");
  const claims = fieldList(text, "claims");
  const actions = fieldList(text, "actions");
  const objection = pick(text, "objection");
  const vote = pick(text, "vote");
  const confidence = pick(text, "confidence");
  const agreements = fieldList(text, "agree");
  if (!stance && !answer && !verdict && !dissent && !next && !objection && !vote && claims.length === 0 && actions.length === 0) {
    return null;
  }
  const row: Record<string, unknown> = {};
  if (stance) row.stance = stance;
  if (answer) row.answer = answer;
  if (verdict) row.verdict = verdict;
  if (dissent && !/unstructured/i.test(dissent)) row.dissent = dissent;
  if (next) row.nextStep = next;
  if (claims.length > 0) row.claims = claims;
  if (actions.length > 0) row.actions = actions;
  if (objection) row.objections = [objection];
  if (vote) row.vote = vote;
  if (confidence) row.confidence = confidence;
  if (agreements.length > 0) row.agreements = agreements;
  return row;
}

function plain(text: string): string {
  return clip(
    text
      .replace(/```json|```/gi, " ")
      .replace(/[{}[\]"]/g, " ")
      .replace(
        /\b(stance|answer|claims|confidence|unknowns|verdict|actions|dissent|next_step|openQuestions|chairConfidence)\b\s*:/gi,
        " ",
      )
      .replace(/\s+/g, " "),
    500,
  );
}

function readable(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (!text.includes("{") && !/"answer"\s*:/.test(text) && !/"stance"\s*:/.test(text) && !/"verdict"\s*:/.test(text)) {
    return text;
  }
  return fieldString(text, "answer") || fieldString(text, "verdict") || fieldString(text, "stance") || plain(text);
}

function showWords(value: string): string {
  const text = readable(value).replace(/\s+/g, " ").trim();
  if (!text || /[{}]|"stance"|"answer"|"verdict"|unstructured/i.test(text)) {
    const cleaned = plain(text);
    return /[{}]/.test(cleaned) ? "" : cleaned;
  }
  return text;
}

function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function closeJson(slice: string): string {
  let out = slice.trim().replace(/,\s*$/, "");
  let inString = false;
  let escape = false;
  let braces = 0;
  let brackets = 0;
  for (const ch of out) {
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") braces++;
    else if (ch === "}") braces = Math.max(0, braces - 1);
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets = Math.max(0, brackets - 1);
  }
  if (inString) out += '"';
  while (brackets > 0) {
    out += "]";
    brackets--;
  }
  while (braces > 0) {
    out += "}";
    braces--;
  }
  return out;
}

function parseLoose(slice: string): Record<string, unknown> | null {
  const closed = closeJson(slice);
  const attempts = [slice, closed, closed.replace(/,\s*([}\]])/g, "$1"), slice.replace(/,\s*([}\]])/g, "$1")];
  const seen = new Set<string>();
  for (const candidate of attempts) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      const value = JSON.parse(candidate) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      return value as Record<string, unknown>;
    } catch {
      // try the closed or trailing-comma form next
    }
  }
  return null;
}

const KEY_ALIAS: Record<string, string> = {
  answer: "answer",
  stance: "stance",
  claims: "claims",
  confidence: "confidence",
  unknowns: "unknowns",
  verdict: "verdict",
  actions: "actions",
  dissent: "dissent",
  openquestions: "openQuestions",
  open_questions: "openQuestions",
  chairconfidence: "chairConfidence",
  chair_confidence: "chairConfidence",
  objections: "objections",
  agreements: "agreements",
  vote: "vote",
  revisedconfidence: "revisedConfidence",
  revised_confidence: "revisedConfidence",
  target: "target",
  next_step: "nextStep",
  nextstep: "nextStep",
};

function normalizeKeys(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const folded = key.toLowerCase().replace(/-/g, "_");
    out[KEY_ALIAS[folded] ?? key] = item;
  }
  return out;
}

function proseOutside(text: string): string {
  const stripped = text.replace(/```json|```/gi, " ");
  let out = "";
  for (let i = 0; i < stripped.length; i++) {
    if (stripped[i] === "{") {
      const end = balancedEnd(stripped, i);
      if (end >= 0) {
        i = end;
        continue;
      }
    }
    out += stripped[i] ?? "";
  }
  return clip(out, 700);
}

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    const scaled = value > 0 && value <= 1 ? value * 100 : value;
    return Math.max(0, Math.min(100, Math.round(scaled)));
  }
  if (typeof value === "string") {
    const match = value.match(/-?\d+(?:\.\d+)?/);
    if (!match) return 50;
    const n = Number(match[0]);
    if (!Number.isFinite(n)) return 50;
    const scaled = n > 0 && n <= 1 ? n * 100 : n;
    return Math.max(0, Math.min(100, Math.round(scaled)));
  }
  return 50;
}

function asStrings(value: unknown, maxItems: number, maxLen: number): string[] {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  return list
    .map((item) => {
      if (typeof item === "string") return clip(item, maxLen);
      if (item && typeof item === "object" && "text" in item) return clip((item as { text?: unknown }).text, maxLen);
      return "";
    })
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
}

function clipField(value: unknown, max: number): string {
  if (typeof value === "string") return clip(value, max);
  if (Array.isArray(value)) return clip(value.map((item) => clip(item, max)).filter(Boolean).join(" "), max);
  return "";
}

async function clearModelCache(): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => /wllama|transformers/i.test(key)).map((key) => caches.delete(key)));
  } catch {
    // the cache is optional
  }
}

function reportDownload(info: Progress, onStatus: (text: string) => void) {
  const loaded = info.loaded ?? 0;
  const total = info.total ?? 0;
  if (total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    onStatus(`Downloading the free model… ${pct}%. About 105 MB, once. This browser keeps it.`);
    return;
  }
  if (loaded > 0) {
    onStatus(`Downloading the free model… ${Math.max(1, Math.round(loaded / 1_000_000))} MB. This browser keeps it.`);
  }
}

async function loadTiny(onStatus: (text: string) => void, useCache: boolean): Promise<TinyPipe> {
  const { Wllama } = await import("@wllama/wllama");
  const wasmUrl = (await import("./wllamaWasm.ts")).default;
  const href = new URL(wasmUrl, window.location.href).href;
  const engine = new Wllama(
    { default: href },
    { suppressNativeLog: true, allowOffline: useCache },
  );
  onStatus("Downloading the free model… About 105 MB, once. This browser keeps it.");
  await engine.loadModelFromHF(
    { repo: MODEL_REPO, file: MODEL_FILE },
    {
      n_ctx: 1024,
      n_batch: 128,
      n_ubatch: 128,
      n_threads: 1,
      n_gpu_layers: 0,
      cache_type_k: "q8_0",
      cache_type_v: "q8_0",
      warmup: false,
      useCache,
      progressCallback: (info) => reportDownload(info, onStatus),
    },
  );
  if (!engine.isModelLoaded()) throw new Error("The model file loaded, but the runtime did not start.");
  return engine;
}

export function cpuFallbackAfterGpuError(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  if (
    /failed to fetch|networkerror|network error|load failed|failed to load resource|offline|timed out|timeout|404|403|enotfound/.test(
      message,
    )
  ) {
    return false;
  }
  if (message.includes("no reason was given")) return true;
  return /webgpu|gpu|device|shader|adapter|out of memory|oom|f16/.test(message);
}

export function gpuWriteFailed(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  if (
    /failed to fetch|networkerror|network error|load failed|offline|timed out|timeout|404|403|enotfound/.test(message)
  ) {
    return false;
  }
  if (message.includes("wrote nothing")) return false;
  return true;
}

function blankFailure(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  if (/failed to fetch|networkerror|network error|offline|timed out|timeout|404|403|enotfound/.test(message)) return false;
  return message.includes("no reason was given");
}

async function ensureTiny(onStatus: (text: string) => void): Promise<TinyPipe> {
  if (model) return model;
  if (!loading) {
    loading = (async () => {
      try {
        return await loadTiny(onStatus, true);
      } catch (error) {
        if (retriedLoad || !blankFailure(error)) throw new Error(errorText(error));
        retriedLoad = true;
        onStatus("The saved copy looked broken. Downloading the free model again…");
        await clearModelCache();
        return await loadTiny(onStatus, false);
      }
    })().then((pipe) => {
      model = pipe;
      loading = null;
      return pipe;
    });
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}

const SEAT_CUE = "One short sentence. No labels.";
const LOCAL_RUN_SEATS: Record<HearingMode, SeatId[]> = {
  quick: ["lens"],
  full: ["lens", "stacks"],
};

async function complete(pipe: TinyPipe, system: string, user: string, tokens: number, cue: string): Promise<string> {
  const room = Math.max(0, 1800 - cue.length - 1);
  const content = `${user.slice(0, room)}\n${cue}`;
  let text = "";
  try {
    const response = await pipe.createChatCompletion({
      messages: [
        { role: "system", content: system },
        { role: "user", content },
      ],
      max_tokens: tokens,
      temperature: 0,
      top_k: 1,
    });
    text = (response.choices[0]?.message.content ?? "").trim();
  } catch (error) {
    throw new Error(errorText(error));
  }
  if (!text) throw new Error("The model loaded but wrote nothing.");
  return text.slice(0, 1600);
}

async function completeChat(pipe: TinyPipe, prompt: { system: string; user: string }): Promise<string> {
  try {
    const response = await pipe.createChatCompletion({
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      max_tokens: 128,
      temperature: 0.35,
      top_k: 20,
    });
    const text = (response.choices[0]?.message.content ?? "").trim();
    if (!text) throw new Error("The model loaded but wrote nothing.");
    return text.slice(0, 1800);
  } catch (error) {
    throw new Error(errorText(error));
  }
}

async function ask(
  system: string,
  user: string,
  tokens: number,
  onStatus: (text: string) => void,
  cue: string,
): Promise<string> {
  const pipe = await ensureTiny(onStatus);
  return complete(pipe, system, user, tokens, cue);
}

export function parseGithub(raw: string): { owner: string; repo: string; path?: string } | null {
  try {
    const url = new URL(raw);
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0] ?? "";
    const repo = (parts[1] ?? "").replace(/\.git$/, "");
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    if ((parts[2] === "blob" || parts[2] === "tree") && parts.length > 4) {
      const path = parts.slice(4).join("/");
      if (path.includes("..")) return { owner, repo };
      return { owner, repo, path };
    }
    return { owner, repo };
  } catch {
    return null;
  }
}

async function githubGet(path: string, raw = false): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    signal: AbortSignal.timeout(8_000),
    headers: {
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

async function limitedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return "";
  if (!response.body) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (total < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      const remaining = maxBytes - total;
      const bytes = chunk.byteLength > remaining ? chunk.slice(0, remaining) : chunk;
      text += decoder.decode(bytes, { stream: bytes.byteLength < chunk.byteLength });
      total += bytes.byteLength;
      if (bytes.byteLength < chunk.byteLength) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

async function openGithub(owner: string, repo: string, path?: string): Promise<Packet> {
  const base = `/repos/${owner}/${repo}`;
  const repoRes = await githubGet(base);
  if (repoRes.status === 404) {
    return { summary: "That repository is missing or private.", sources: [], tools: [] };
  }
  if (!repoRes.ok) {
    return { summary: `GitHub returned ${repoRes.status}.`, sources: [], tools: [] };
  }
  const meta = (await repoRes.json()) as { description?: string };
  const readmeRes = await githubGet(`${base}/readme`, true);
  const readme = readmeRes.ok ? (await limitedText(readmeRes, 4_000)).slice(0, 700) : "";
  let file = "";
  const wanted = path && !path.includes("..") ? path : "";
  let picked = wanted;
  if (!picked) {
    const treeRes = await githubGet(`${base}/git/trees/HEAD?recursive=1`);
    if (treeRes.ok) {
      const tree = (await treeRes.json()) as { tree?: { path?: string; type?: string }[] };
      const blobs = (tree.tree ?? [])
        .filter((item) => item.type === "blob" && typeof item.path === "string")
        .map((item) => item.path as string);
      picked =
        blobs.find((item) => /orchestr|agents\.ts|constants\.ts/i.test(item) && !item.includes("node_modules")) ?? "";
    }
  }
  if (picked && !/\.(png|jpg|jpeg|gif|webp|vsix|lock|map)$/i.test(picked)) {
    const fileRes = await githubGet(`${base}/contents/${picked.split("/").map(encodeURIComponent).join("/")}`, true);
    if (fileRes.ok) file = `${picked}\n${(await limitedText(fileRes, 4_000)).slice(0, 700)}`;
  }
  const summary = [meta.description ?? "", readme, file].filter(Boolean).join("\n").slice(0, 1400);
  return {
    summary: summary || "The repo opened, but there was no readable text.",
    sources: [{ title: `${owner}/${repo}`, url: `https://github.com/${owner}/${repo}` }],
    tools: [{ name: "read_github", detail: `${owner}/${repo}${picked ? `/${picked}` : ""}` }],
  };
}

async function openPacket(question: string): Promise<Packet> {
  const link = linksIn(question)[0];
  if (link) {
    const repo = parseGithub(link);
    if (repo) {
      try {
        return await openGithub(repo.owner, repo.repo, repo.path);
      } catch (error) {
        return { summary: errorText(error), sources: [], tools: [] };
      }
    }
  }
  return {
    summary: "No public source opened. The answer below uses only the question and the local model.",
    sources: [],
    tools: [],
  };
}

const SEAT_SYSTEM: Record<SeatId, string> = {
  lens: "You are Lens. One sentence: what a person misreads. Words only.",
  stacks: "You are Stacks. One sentence: the defect and the smallest fix. Words only.",
  pulse: "You are Pulse. One sentence: who is blocked, and how urgent. Words only.",
};

export function briefFrom(seatId: SeatId, text: string): Brief {
  const json = readObject(text);
  const next = json ? clipField(json.nextStep, 160) : "";
  const claims = (json ? asStrings(json.claims, 3, 160) : []).map(showWords).filter(Boolean);
  if (next) {
    const step = showWords(next);
    if (step && !claims.includes(step)) claims.unshift(step);
  }
  const answer = showWords(
    (json && (clipField(json.answer, 500) || clipField(json.stance, 500) || next)) || proseOutside(text) || plain(text),
  );
  if (!answer) {
    return {
      seatId,
      status: "error",
      stance: "",
      answer: "",
      claims: [],
      confidence: 0,
      unknowns: [],
      engine: "browser",
      error: "No sentence was filed.",
    };
  }
  const stance = showWords(json ? clipField(json.stance, 220) : "");
  return {
    seatId,
    status: "done",
    stance: stance && stance !== answer ? stance : "",
    answer,
    claims: claims.slice(0, 3),
    confidence: json ? asNumber(json.confidence) : 40,
    unknowns: json ? asStrings(json.unknowns, 2, 160).map(showWords).filter(Boolean) : [],
    engine: "browser",
  };
}

export function rulingFrom(text: string): Ruling {
  const json = readObject(text);
  const verdict = showWords(
    (json && (clipField(json.verdict, 600) || clipField(json.answer, 600) || clipField(json.stance, 600))) || plain(text),
  );
  const dissent = showWords(json ? clipField(json.dissent, 300) : "");
  return {
    verdict: verdict || "No sentence was filed.",
    actions: (json ? asStrings(json.actions, 3, 180) : []).map(showWords).filter(Boolean),
    dissent,
    openQuestions: (json ? asStrings(json.openQuestions, 2, 180) : []).map(showWords).filter(Boolean),
    chairConfidence: json && (json.chairConfidence != null || json.confidence != null) ? asNumber(json.chairConfidence ?? json.confidence) : verdict ? 40 : 0,
  };
}

function share(left: string, right: string): number {
  const words = (value: string) => new Set(value.toLowerCase().split(/\W+/).filter((word) => word.length > 3));
  const a = words(left);
  const b = words(right);
  if (a.size === 0 || b.size === 0) return 0;
  let same = 0;
  for (const word of a) if (b.has(word)) same++;
  return same / Math.min(a.size, b.size);
}

export function fileRuling(briefs: Brief[]): Ruling {
  const done = briefs.filter((brief) => brief.status === "done" && showWords(brief.answer));
  if (done.length === 0) {
    return { verdict: "No seat filed a sentence.", actions: [], dissent: "", openQuestions: [], chairConfidence: 0 };
  }
  const lead = [...done].sort((a, b) => {
    const confidence = b.confidence - a.confidence;
    return confidence !== 0 ? confidence : a.seatId.localeCompare(b.seatId);
  })[0]!;
  const actions = [
    ...new Set(
      done
        .flatMap((brief) => brief.claims)
        .map(showWords)
        .filter((claim) => claim && claim !== lead.answer),
    ),
  ].slice(0, 3);
  const other = done.find((brief) => brief.seatId !== lead.seatId && share(brief.answer, lead.answer) < 0.34);
  return {
    verdict: lead.answer,
    actions,
    dissent: other ? other.answer : "",
    openQuestions: done.flatMap((brief) => brief.unknowns).map(showWords).filter(Boolean).slice(0, 2),
    chairConfidence: lead.confidence,
  };
}

function errorBrief(seatId: SeatId, error: unknown): Brief {
  const message = errorText(error);
  return {
    seatId,
    status: "error",
    stance: "",
    answer: "",
    claims: [],
    confidence: 0,
    unknowns: [],
    engine: "browser",
    error: message.slice(0, 280),
  };
}

export async function runBrowserHearing(opts: {
  question: string;
  mode: HearingMode;
  stopped: () => boolean;
  onStatus: (text: string) => void;
  onPacket: (packet: Packet) => void;
  onBrief: (brief: Brief) => void;
  onNote: (note: CrossNote) => void;
}): Promise<
  | { stopped: true }
  | { stopped: false; packet: Packet; briefs: Brief[]; notes: CrossNote[]; ruling: Ruling; agreement: number | null }
> {
  if (activeRun) throw new Error("Another local generation is already running in this browser.");
  activeRun = true;
  try {
    const links = linksIn(opts.question);
    opts.onStatus(links.length ? "Opening the GitHub repo…" : "Using local reasoning only.");
    const packet = await openPacket(opts.question);
    if (opts.stopped()) return { stopped: true };
    opts.onPacket(packet);

    const record = formatPacket(packet);
    const matter = `Matter:\n${opts.question.slice(0, 900)}${record ? `\n\nRecord:\n${record}` : ""}`;
    const briefs: Brief[] = [];

    for (const seatId of LOCAL_RUN_SEATS[opts.mode]) {
      if (opts.stopped()) return { stopped: true };
      const seat = seatById(seatId);
      opts.onStatus(`${seat.name} is writing locally…`);
      try {
        const text = await ask(SEAT_SYSTEM[seat.id], matter, 96, opts.onStatus, SEAT_CUE);
        const brief = briefFrom(seat.id, text);
        briefs.push(brief);
        opts.onBrief(brief);
      } catch (error) {
        const brief = errorBrief(seat.id, error);
        briefs.push(brief);
        opts.onBrief(brief);
      }
    }

    if (opts.stopped()) return { stopped: true };
    const usable = briefs.filter((brief) => brief.status === "done");
    if (usable.length === 0) throw new Error(briefs[0]?.error ?? "The local model did not return an answer.");

    opts.onStatus("Filing the deterministic local ruling…");
    const notes: CrossNote[] = [];
    const agreement = agreementScore(briefs, notes);
    const ruling = fileRuling(usable);
    return { stopped: false, packet, briefs, notes, ruling, agreement };
  } finally {
    activeRun = false;
  }
}

export async function runPersonalChat(opts: {
  messages: ChatMessage[];
  question: string;
  stopped: () => boolean;
  onStatus: (text: string) => void;
}): Promise<{ status: "completed"; message: ChatMessage } | { status: "stopped" } | { status: "failed"; error: string }> {
  if (activeRun) throw new Error("Another local generation is already running in this browser.");
  const question = opts.question.replace(/\s+/g, " ").trim().slice(0, CHAT_LIMITS.maxContent);
  if (!question) return { status: "failed", error: "Write a message first." };
  activeRun = true;
  try {
    if (opts.stopped()) return { status: "stopped" };
    opts.onStatus("Checking for Chrome Gemini Nano…");
    try {
      const nativeText = await completeWithChrome(opts.messages.slice(0, -1), question, opts.onStatus, opts.stopped);
      if (nativeText) return { status: "completed", message: chatMessage("assistant", nativeText) };
    } catch {
      if (opts.stopped()) return { status: "stopped" };
      opts.onStatus(`Chrome Gemini Nano was unavailable. Using cached Wllama…`);
    }
    if (opts.stopped()) return { status: "stopped" };
    opts.onStatus("Preparing cached Browser-local Wllama…");
    const pipe = await ensureTiny(opts.onStatus);
    if (opts.stopped()) return { status: "stopped" };
    opts.onStatus("Writing one local response…");
    const text = await completeChat(pipe, buildChatPrompt(opts.messages, question));
    if (opts.stopped()) return { status: "stopped" };
    return { status: "completed", message: chatMessage("assistant", text) };
  } catch (error) {
    if (opts.stopped()) return { status: "stopped" };
    return { status: "failed", error: errorText(error).slice(0, 280) };
  } finally {
    activeRun = false;
  }
}
