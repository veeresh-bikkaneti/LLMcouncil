import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, CircleAlert, Cpu, Database, Eye, HeartPulse, Library, LoaderCircle, Square } from "lucide-react";
import { abortLocalGeneration, chatMessage, runBrowserHearing, runPersonalChat, tinyIsWarm } from "@/lib/council/browserHearing";
import {
  type Brief,
  type ChatMessage,
  CHAT_LIMITS,
  type CrossNote,
  type Docket,
  type HearingMode,
  type Packet,
  type Ruling,
  type SeatId,
  SEATS,
  linksIn,
  seatById,
  toMarkdown,
  validChatMessages,
} from "@/lib/council/protocol";

const HISTORY_KEY = "llmcouncil.docket.v1";
const CHAT_KEY = "llmcouncil.chat.v1";

const PRESETS = [
  {
    label: "LLMcouncil repo",
    text: "Read https://github.com/veeresh-bikkaneti/LLMcouncil and name the orchestration bugs worth fixing first. Do not tell me to install anything.",
  },
  {
    label: "Greyed-out login",
    text: "The login button is greyed out and I can't access my account. I reset my password twice. Chrome, latest. There is no error message.",
  },
  {
    label: "Ship or wait",
    text: "We can ship the council panel this week with one model wearing three hats, or wait two weeks to call three providers. Traffic is internal only. What should we do?",
  },
] as const;

function say(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || /[{}]|"stance"|"answer"|"verdict"|unstructured/i.test(text)) return "";
  return text;
}

const ICONS = {
  lens: Eye,
  stacks: Library,
  pulse: HeartPulse,
} as const;

type Phase = "idle" | "sources" | "sealed" | "cross" | "ruling" | "done";

type Session = {
  phase: Phase;
  mode: HearingMode;
  question: string;
  briefs: Partial<Record<SeatId, Brief>>;
  notes: Partial<Record<SeatId, CrossNote>>;
  ruling: Ruling | null;
  agreement: number | null;
  packet: Packet | null;
  error: string | null;
  at: number | null;
};

const EMPTY: Session = {
  phase: "idle",
  mode: "quick",
  question: "",
  briefs: {},
  notes: {},
  ruling: null,
  agreement: null,
  packet: null,
  error: null,
  at: null,
};

function loadHistory(): Docket[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Docket[];
    return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveHistory(docket: Docket) {
  const next = [docket, ...loadHistory().filter((item) => item.id !== docket.id)].slice(0, 6);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  return next;
}

function loadChat(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    if (!raw || new TextEncoder().encode(raw).byteLength > CHAT_LIMITS.maxStoredBytes) return [];
    return validChatMessages(JSON.parse(raw));
  } catch {
    return [];
  }
}

function saveChat(messages: ChatMessage[]) {
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(validChatMessages(messages))); } catch { /* storage is optional */ }
}

export function Chamber() {
  const [draft, setDraft] = useState<string>(PRESETS[0].text);
  const [session, setSession] = useState<Session>(EMPTY);
  const [history, setHistory] = useState<Docket[]>([]);
  const [mode, setMode] = useState<"council" | "chat">("council");
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatLive, setChatLive] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatRunning, setChatRunning] = useState(false);
  const [live, setLive] = useState<string | null>(null);
  const [viewingRecord, setViewingRecord] = useState(false);
  const stopRef = useRef(false);
  const chatStopRef = useRef(false);
  const mountedRef = useRef(true);
  const chatRequestRef = useRef(0);

  useEffect(() => {
    setHistory(loadHistory());
    setChat(loadChat());
    return () => { mountedRef.current = false; };
  }, []);

  const running =
    session.phase === "sources" ||
    session.phase === "sealed" ||
    session.phase === "cross" ||
    session.phase === "ruling";

  async function convene(nextMode: HearingMode) {
    const question = draft.trim();
    if (question.length < 8 || running) return;
    stopRef.current = false;
    setViewingRecord(false);
    setLive(null);
    const openLinks = linksIn(question).length > 0;
    setSession({
      ...EMPTY,
      phase: openLinks ? "sources" : "sealed",
      mode: nextMode,
      question,
    });

    try {
      const result = await runBrowserHearing({
        question,
        mode: nextMode,
        stopped: () => stopRef.current,
        onStatus: (text) => {
          setLive(text);
          if (text.startsWith("Filing the ruling")) {
            setSession((current) => (current.phase === "done" ? current : { ...current, phase: "ruling" }));
          }
        },
        onPacket: (packet) => {
          setSession((current) => ({ ...current, phase: "sealed", packet }));
        },
        onBrief: (brief) => {
          setSession((current) => ({
            ...current,
            phase: current.phase === "cross" || current.phase === "ruling" ? current.phase : "sealed",
            briefs: { ...current.briefs, [brief.seatId]: brief },
          }));
        },
        onNote: (note) => {
          setSession((current) => ({
            ...current,
            phase: "cross",
            notes: { ...current.notes, [note.seatId]: note },
          }));
        },
      });
      if (result.stopped) {
        setLive(null);
        setSession((current) => ({ ...current, phase: "idle" }));
        return;
      }
      const docket: Docket = {
        id: `docket-${Date.now()}`,
        at: Date.now(),
        question,
        mode: nextMode,
        briefs: result.briefs,
        notes: result.notes,
        ruling: result.ruling,
        agreement: result.agreement,
        packet: result.packet,
      };
      setHistory(saveHistory(docket));
      setLive(null);
      setSession({
        phase: "done",
        mode: nextMode,
        question,
        briefs: Object.fromEntries(result.briefs.map((brief) => [brief.seatId, brief])),
        notes: Object.fromEntries(result.notes.map((note) => [note.seatId, note])),
        ruling: result.ruling,
        agreement: result.agreement,
        packet: result.packet,
        error: null,
        at: docket.at,
      });
    } catch (error) {
      setLive(null);
      setSession((current) => ({
        ...current,
        phase: "idle",
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  function stop() {
    stopRef.current = true;
  }

  async function sendChat() {
    const question = chatDraft.trim();
    if (!question || running || chatRunning) return;
    const request = ++chatRequestRef.current;
    const user = chatMessage("user", question);
    const next = [...chat, user];
    setChat(next);
    saveChat(next);
    setChatDraft("");
    setChatError(null);
    chatStopRef.current = false;
    setChatRunning(true);
    try {
      const result = await runPersonalChat({
        messages: next,
        question,
        stopped: () => chatStopRef.current || !mountedRef.current || request !== chatRequestRef.current,
        onStatus: (text) => { if (mountedRef.current && request === chatRequestRef.current) setChatLive(text); },
      });
      if (!mountedRef.current || request !== chatRequestRef.current) return;
      if (result.status === "completed") {
        const withAnswer = [...next, result.message];
        setChat(withAnswer);
        saveChat(withAnswer);
      } else if (result.status === "failed") {
        const failed = [...next, chatMessage("assistant", `Local response failed: ${result.error}`)];
        setChat(failed);
        saveChat(failed);
        setChatError(result.error);
      }
    } catch (error) {
      if (mountedRef.current && request === chatRequestRef.current) setChatError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current && request === chatRequestRef.current) { setChatRunning(false); setChatLive(null); }
    }
  }

  function stopChat() {
    chatStopRef.current = true;
    abortLocalGeneration();
    setChatLive("Stopping after the current local generation…");
  }

  function clearChat() {
    chatRequestRef.current += 1;
    chatStopRef.current = true;
    setChat([]);
    setChatError(null);
    setChatLive(null);
    try { localStorage.removeItem(CHAT_KEY); } catch { /* storage is optional */ }
  }

  function openRecord(docket: Docket) {
    setViewingRecord(true);
    setDraft(docket.question);
    setSession({
      phase: "done",
      mode: docket.mode,
      question: docket.question,
      briefs: Object.fromEntries(docket.briefs.map((brief) => [brief.seatId, brief])),
      notes: Object.fromEntries(docket.notes.map((note) => [note.seatId, note])),
      ruling: docket.ruling,
      agreement: docket.agreement,
      packet: docket.packet ?? null,
      error: null,
      at: docket.at,
    });
  }

  function download() {
    if (!session.ruling || !session.at) return;
    const docket: Docket = {
      id: "export",
      at: session.at,
      question: session.question,
      mode: session.mode,
      briefs: SEATS.map((seat) => session.briefs[seat.id]).filter((brief): brief is Brief => !!brief),
      notes: SEATS.map((seat) => session.notes[seat.id]).filter((note): note is CrossNote => !!note),
      ruling: session.ruling,
      agreement: session.agreement,
      packet: session.packet,
    };
    const blob = new Blob([toMarkdown(docket)], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "llm-council.md";
    link.click();
    URL.revokeObjectURL(url);
  }

  const legacyRecord = viewingRecord && (Boolean(session.briefs.pulse) || Object.keys(session.notes).length > 0);
  const visibleSeatIds: SeatId[] = legacyRecord
    ? SEATS.map((seat) => seat.id)
    : session.mode === "full"
      ? ["lens", "stacks"]
      : ["lens"];
  const modelReady = tinyIsWarm();
  const hasOutput = Boolean(session.ruling || Object.keys(session.briefs).length > 0 || session.packet);
  const hasEvidencePhase = session.phase === "sources" || Boolean(session.packet);
  const phaseIndex = session.phase === "sources" ? 1 : session.phase === "sealed" || session.phase === "cross" ? (hasEvidencePhase ? 2 : 1) : session.phase === "ruling" || session.phase === "done" ? (hasEvidencePhase ? 3 : 2) : 0;
  const phaseSteps = ["Intake", ...(hasEvidencePhase ? ["Evidence"] : []), session.mode === "full" ? "Perspectives" : "Perspective", "Comparison"];

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Council home">
          <span className="brand-mark">C</span>
          <span>Council</span>
        </a>
        <div className="topbar-status">
          <span className={"status-pill " + (modelReady ? "status-pill-ready" : "")}>
            <Cpu className="icon-xs" aria-hidden />
            {modelReady ? "Model cached" : "Runs locally"}
          </span>
          <details className="model-details">
            <summary>About local mode</summary>
            <div className="model-popover">
              <p><strong>Private by default.</strong> The model runs in this browser after a one-time download of about 105 MB.</p>
              <p>Plain questions stay local. A GitHub link makes a small public request for evidence; the source is shown below.</p>
            </div>
          </details>
        </div>
      </header>

      <div className="app-content">
        <section className="intro-block">
          <p className="eyebrow">Local reasoning tool</p>
          <h1>{mode === "council" ? <>Ask a question.<br /><span>Get a considered answer.</span></> : <>Talk it through.<br /><span>Keep it local.</span></>}</h1>
          <p className="intro-copy">A small browser-local tool that runs without an API key. Your conversation stays in this browser.</p>
        </section>

        <div className="mode-switch" role="tablist" aria-label="Local tool mode">
          <button type="button" role="tab" aria-selected={mode === "council"} onClick={() => setMode("council")} className={mode === "council" ? "mode-button mode-button-active" : "mode-button"}>Council</button>
          <button type="button" role="tab" aria-selected={mode === "chat"} onClick={() => setMode("chat")} className={mode === "chat" ? "mode-button mode-button-active" : "mode-button"}>Personal chat</button>
        </div>

        {mode === "council" ? (
          <>
        <div className="phase-rail" aria-label="Council progress">
          {phaseSteps.map((label, index) => <span key={label} className={index < phaseIndex ? "phase-step phase-step-done" : index === phaseIndex ? "phase-step phase-step-current" : "phase-step"}><span className="phase-dot" aria-hidden>{index < phaseIndex ? "✓" : index + 1}</span>{label}</span>)}
        </div>

        <section className="composer-card" aria-labelledby="ask-heading">
          <div className="composer-heading">
            <div>
              <p className="eyebrow">Your question</p>
              <h2 id="ask-heading">What should the Council look at?</h2>
            </div>
            <span className="character-count">{draft.length}/4000</span>
          </div>
          <label htmlFor="matter" className="sr-only">Question or public GitHub URL</label>
          <textarea
            id="matter"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={5}
            maxLength={4000}
            disabled={running}
            onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !running && draft.trim().length >= 8) void convene("quick"); }}
            placeholder="Ask a question or paste a public GitHub URL…"
            className="question-input"
          />
          <div className="example-row" aria-label="Example questions">
            <span className="example-label">Try an example</span>
            {PRESETS.map((preset) => (
              <button key={preset.label} type="button" disabled={running} onClick={() => setDraft(preset.text)} className="chip-button">
                {preset.label}
              </button>
            ))}
          </div>
          <div className="composer-actions">
            <button type="button" disabled={running || draft.trim().length < 8} onClick={() => void convene("quick")} className="primary-button">
              Ask locally
              <ArrowUpRight className="icon-sm" aria-hidden />
            </button>
            <button type="button" disabled={running || draft.trim().length < 8} onClick={() => void convene("full")} className="secondary-button">
              Use two perspectives
            </button>
          </div>
          <p className="privacy-note">
            <Database className="icon-sm" aria-hidden />
            The first run downloads about 105 MB into this browser cache. GitHub links use a small public evidence request.
          </p>
          {running ? (
            <div className="status-card" role="status">
              <LoaderCircle className="icon-sm spin" aria-hidden />
              <span>{live ?? "Preparing your local Council…"}</span>
              <button type="button" onClick={stop} className="stop-button">
                <Square className="icon-xs" aria-hidden /> Stop after this generation
              </button>
            </div>
          ) : null}
          {session.error ? (
            <div className="error-card" role="alert">
              <CircleAlert className="icon-sm" aria-hidden />
              <span>{session.error}</span>
            </div>
          ) : null}
        </section>

        <section className="results-area" aria-labelledby="results-heading">
          <div className="results-heading">
            <div>
              <p className="eyebrow">{session.phase === "done" ? "Your result" : "Council output"}</p>
              <h2 id="results-heading">{session.phase === "done" ? "Answer" : "Ready when you are"}</h2>
            </div>
            {session.phase === "done" ? <span className="complete-label"><CheckCircle2 className="icon-sm" aria-hidden /> Complete</span> : null}
          </div>

          {!hasOutput && !running ? (
            <div className="empty-card">
              <div className="empty-icon"><Cpu className="icon-md" aria-hidden /></div>
              <div>
                <h3>Nothing here yet.</h3>
                <p>Ask a question above. Quick mode uses one local response; two perspectives gives you a second view before the deterministic comparison.</p>
              </div>
            </div>
          ) : null}

          {session.phase === "sources" && live ? <div className="status-card status-card-large" role="status"><LoaderCircle className="icon-sm spin" aria-hidden />{live}</div> : null}

          {session.packet && (session.packet.summary || session.packet.tools.length > 0) ? (
            <details className="details-card" open={session.phase !== "done"}>
              <summary><span>Evidence used</span><span className="summary-meta">{session.packet.sources.length ? `${session.packet.sources.length} source${session.packet.sources.length === 1 ? "" : "s"}` : "Local-only"}</span></summary>
              <div className="details-body">
                {session.packet.summary ? <p>{session.packet.summary}</p> : null}
                {session.packet.sources.length > 0 ? (
                  <ul className="source-list">
                    {session.packet.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}<ArrowUpRight className="icon-xs" aria-hidden /></a></li>)}
                  </ul>
                ) : <p className="muted-copy">No public source was opened. This answer uses only the question and the local model.</p>}
              </div>
            </details>
          ) : null}

          {Object.keys(session.briefs).length > 0 ? (
            <div className={"response-grid " + (visibleSeatIds.length > 1 ? "response-grid-two" : "response-grid-one")}>
              {visibleSeatIds.map((seatId, index) => (
                <SeatCard key={seatId} seatId={seatId} delay={index} brief={session.briefs[seatId]} note={session.notes[seatId]} thinking={session.phase === "sealed" && !session.briefs[seatId]} />
              ))}
            </div>
          ) : null}

          {session.ruling ? <RulingSheet ruling={session.ruling} agreement={session.agreement} onRecord={viewingRecord} onDownload={download} /> : null}
        </section>

        {history.length > 0 ? (
          <section className="history-section" aria-labelledby="history-heading">
            <div className="results-heading"><div><p className="eyebrow">Saved in this browser</p><h2 id="history-heading">Recent questions</h2></div></div>
            <div className="history-list">
              {history.map((docket) => (
                <button key={docket.id} type="button" onClick={() => openRecord(docket)} className="history-item">
                  <span className="history-question">{docket.question}</span>
                  <span className="history-meta">{docket.mode === "full" ? "Two perspectives" : "Quick"}{docket.agreement === null ? "" : ` · ${docket.agreement}% shared wording`}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
          </>
        ) : (
          <ChatPanel messages={chat} draft={chatDraft} running={chatRunning} live={chatLive} error={chatError} onDraft={setChatDraft} onSend={() => void sendChat()} onStop={stopChat} onClear={clearChat} />
        )}
      </div>
    </main>
  );
}

function ChatPanel({ messages, draft, running, live, error, onDraft, onSend, onStop, onClear }: { messages: ChatMessage[]; draft: string; running: boolean; live: string | null; error: string | null; onDraft: (value: string) => void; onSend: () => void; onStop: () => void; onClear: () => void }) {
  return (
    <section className="chat-panel" aria-labelledby="chat-heading">
      <div className="chat-heading"><div><p className="eyebrow">Personal chat</p><h2 id="chat-heading">A private local conversation</h2></div><button type="button" className="text-button" onClick={onClear} disabled={messages.length === 0 || running}>Clear chat</button></div>
      <p className="chat-note">One local response per turn. The conversation is saved only in this browser.</p>
      <div className="chat-messages" aria-live="polite">
        {messages.length === 0 ? <div className="chat-empty"><Cpu className="icon-md" aria-hidden /><p>Ask for a second opinion, a rewrite, or help thinking through a decision.</p></div> : messages.map((message) => <article key={message.id} className={message.role === "user" ? "chat-message chat-message-user" : "chat-message chat-message-assistant"}><span className="chat-role">{message.role === "user" ? "You" : "Local assistant"}</span><p>{message.content}</p></article>)}
      </div>
      <textarea aria-label="Chat message" value={draft} onChange={(event) => onDraft(event.target.value)} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") onSend(); }} maxLength={CHAT_LIMITS.maxContent} rows={4} disabled={running} placeholder="Write a message…" className="question-input chat-input" />
      <div className="composer-actions"><button type="button" className="primary-button" onClick={onSend} disabled={running || draft.trim().length === 0}>Send locally <ArrowUpRight className="icon-sm" aria-hidden /></button>{running ? <button type="button" className="secondary-button" onClick={onStop}><Square className="icon-xs" aria-hidden /> Stop after this generation</button> : null}</div>
      {live ? <div className="status-card" role="status"><LoaderCircle className="icon-sm spin" aria-hidden />{live}</div> : null}
      {error ? <div className="error-card" role="alert"><CircleAlert className="icon-sm" aria-hidden />{error}</div> : null}
    </section>
  );
}

function SeatCard({ seatId, brief, note, thinking, delay }: { seatId: SeatId; brief?: Brief; note?: CrossNote; thinking: boolean; delay: number }) {
  const seat = seatById(seatId);
  const Icon = ICONS[seatId];
  return (
    <article className={"response-card rise d" + Math.min(delay + 2, 4)}>
      <div className="response-card-heading"><div className="agent-heading"><span className={"agent-avatar agent-avatar-" + seatId} aria-hidden>{seat.name.slice(0, 1)}</span><div><p className="response-role">{seat.office}</p><h3>{seat.name}</h3></div></div><Icon className="icon-md muted-icon" aria-hidden /></div>
      {!brief ? <p className="muted-copy">{thinking ? "Writing a local response…" : seat.mandate}</p> : brief.status === "error" ? <p className="error-copy">{brief.error}</p> : <div className="response-copy"><p className="response-answer">{say(brief.answer) || "No response returned."}</p>{brief.claims.filter((claim) => say(claim)).length > 0 ? <ul className="claim-list">{brief.claims.filter((claim) => say(claim)).map((claim) => <li key={claim}>{say(claim)}</li>)}</ul> : null}<span className="response-confidence">Local response · confidence {brief.confidence}</span>{note?.status === "done" ? <span className="response-confidence">Historical cross-note: {seatById(note.vote).name}</span> : null}</div>}
    </article>
  );
}

function RulingSheet({ ruling, agreement, onRecord, onDownload }: { ruling: Ruling; agreement: number | null; onRecord: boolean; onDownload: () => void }) {
  return (
    <article className="answer-card">
      <div className="answer-card-heading"><div className="judge-heading"><span className="judge-badge" aria-hidden>J</span><div><p className="eyebrow">Deterministic comparison{onRecord ? " · saved result" : ""}</p><h2>Answer</h2></div></div><button type="button" onClick={onDownload} className="text-button">Save markdown <ArrowUpRight className="icon-xs" aria-hidden /></button></div>
      <p className="answer-text">{say(ruling.verdict) || "No answer returned."}</p>
      <div className="answer-meta"><span>Confidence {ruling.chairConfidence}</span><span>{agreement === null ? "One local response" : `${agreement}% shared wording`}</span><span>Generated in this browser</span></div>
      {ruling.actions.filter((action) => say(action)).length > 0 ? <div className="next-steps"><p className="eyebrow">Suggested next steps</p><ul>{ruling.actions.filter((action) => say(action)).map((action) => <li key={action}>{say(action)}</li>)}</ul></div> : null}
      {say(ruling.dissent) || ruling.openQuestions.some((question) => say(question)) ? <details className="answer-details"><summary>Uncertainty and dissent</summary>{say(ruling.dissent) ? <p>{say(ruling.dissent)}</p> : null}{ruling.openQuestions.some((question) => say(question)) ? <ul>{ruling.openQuestions.filter((question) => say(question)).map((question) => <li key={question}>{say(question)}</li>)}</ul> : null}</details> : null}
    </article>
  );
}
