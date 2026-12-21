import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  AtSign,
  Bot,
  ChevronDown,
  Hash,
  Home,
  Menu,
  MessageSquare,
  Paperclip,
  RotateCcw,
  SendHorizontal,
  Trash2,
  X,
} from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./styles.css";

const CHANNELS = ["general", "projects", "engineering"] as const;
const PROMPTS = [
  "Draft a launch update for the team.",
  "Turn this idea into a two-week plan.",
  "Summarize the decisions and next steps from this channel.",
];
const SLACK_COMMANDS = [
  { name: "/ask", description: "Ask the assistant directly (starts a thread in channels)" },
  { name: "/new", description: "Start a fresh Orcha session in this DM or thread" },
  { name: "/reset", description: "Reset the current Orcha session" },
] as const;

type ComposerSuggestion = {
  id: string;
  kind: "mention" | "command";
  label: string;
  description: string;
  insert: string;
  replaceStart: number;
};

const DEVICE_HEADER = "X-Device-Id";
const DEVICE_KEY = "orcha.slack.preview.device";
const HISTORY_KEY = "orcha.slack.preview.history.v2";
const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let fallbackDeviceId: string | undefined;

/** Stable per-browser identifier. The server scopes web preview conversations to it. */
function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (stored && DEVICE_ID_PATTERN.test(stored)) return stored;
    const created = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, created);
    return created;
  } catch {
    fallbackDeviceId ??= crypto.randomUUID();
    return fallbackDeviceId;
  }
}

async function api(path: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set(DEVICE_HEADER, getDeviceId());
  return fetch(path, { ...init, headers });
}

type AttachmentDraft = {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
};

type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  time: number;
  attachments?: Array<{ name: string; mimeType: string }>;
  error?: string;
  notice?: string;
};

type ThreadMeta = {
  channel: string;
  root: Message;
};

type PreviewHistory = {
  threads: Record<string, ThreadMeta>;
  messages: Record<string, Message[]>;
  sessions: Record<string, string>;
};

function readHistory(): PreviewHistory {
  try {
    const saved = sessionStorage.getItem(HISTORY_KEY);
    if (saved) {
      const history = JSON.parse(saved) as PreviewHistory;
      for (const list of Object.values(history.messages)) {
        for (const msg of list) {
          if (msg.role === "assistant" && !msg.text && !msg.error) {
            msg.error = "The preview reloaded before the assistant finished.";
          }
        }
      }
      return history;
    }
  } catch { /* ignore */ }
  return { threads: {}, messages: {}, sessions: {} };
}

type StreamEvent =
  | { type: "session"; sessionId: string }
  | { type: "snapshot" | "result"; text: string }
  | { type: "error"; error: string };

async function consume(response: Response, receive: (event: StreamEvent) => void) {
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === "string" ? body.error : `Request failed (${response.status}).`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  function processLine(text: string) {
    if (!text.trim()) return;
    const event = JSON.parse(text) as StreamEvent;
    if (event.type === "error") throw new Error(event.error);
    if (event.type === "result") completed = true;
    receive(event);
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const text of lines) processLine(text);
      if (done) break;
    }
    processLine(buffer);
    if (!completed) throw new Error("The response ended before the agent finished.");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function formatTime(ms: number) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(ms);
}

function App() {
  const [history] = useState(readHistory);
  const [config, setConfig] = useState({
    name: "Orbit",
    description: "A thoughtful Slack teammate powered by OrchaJS.",
    status: "",
  });
  const [channel, setChannel] = useState<string>("general");
  const [navOpen, setNavOpen] = useState(false);
  const [openThreadId, setOpenThreadId] = useState<string | undefined>();
  const [threads, setThreads] = useState(history.threads);
  const [messages, setMessages] = useState(history.messages);
  const [sessions, setSessions] = useState<Record<string, string>>(history.sessions);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [menuState, setMenuState] = useState<Record<string, { index: number; dismissed?: string }>>({});
  const [attachments, setAttachments] = useState<Record<string, AttachmentDraft[]>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  const sessionsRef = useRef<Record<string, string>>(history.sessions);
  const pendingRef = useRef(new Set<string>());
  const configReady = useRef<Promise<void>>(Promise.resolve());
  const mainBottom = useRef<HTMLDivElement>(null);
  const threadBottom = useRef<HTMLDivElement>(null);
  const mainFileInput = useRef<HTMLInputElement>(null);
  const threadFileInput = useRef<HTMLInputElement>(null);
  const mainTextarea = useRef<HTMLTextAreaElement>(null);
  const threadTextarea = useRef<HTMLTextAreaElement>(null);

  const mainScope = channel === "dm" ? "dm" : `channel:${channel}`;
  const mainMessages = messages[mainScope] ?? [];
  const activeThread = openThreadId ? threads[openThreadId] : undefined;
  const threadMessages = openThreadId ? (messages[openThreadId] ?? []) : [];
  const mention = `@${config.name}`;

  useEffect(() => {
    const controller = new AbortController();
    configReady.current = api("/api/config", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((value) => {
        if (value && typeof value.name === "string") {
          setConfig({
            name: value.name,
            description: typeof value.description === "string" ? value.description : "",
            status: typeof value.status === "string" ? value.status : "",
          });
          document.title = `${value.name} · Slack Preview`;
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => { mainBottom.current?.scrollIntoView({ block: "end" }); }, [mainMessages.length, mainScope]);
  useEffect(() => { threadBottom.current?.scrollIntoView({ block: "end" }); }, [threadMessages.length, openThreadId]);

  useEffect(() => {
    if (busy.size) return;
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify({ threads, messages, sessions: sessionsRef.current }));
    } catch { /* ignore */ }
  }, [busy, messages, threads, sessions]);

  function setSessionFor(scopeKey: string, sessionId: string | undefined) {
    if (sessionId) {
      sessionsRef.current = { ...sessionsRef.current, [scopeKey]: sessionId };
    } else {
      const next = { ...sessionsRef.current };
      delete next[scopeKey];
      sessionsRef.current = next;
    }
    setSessions(sessionsRef.current);
  }

  function append(scopeKey: string, message: Message) {
    setMessages((cur) => ({ ...cur, [scopeKey]: [...(cur[scopeKey] ?? []), message] }));
  }

  function update(scopeKey: string, id: string, patch: Partial<Message>) {
    setMessages((cur) => ({
      ...cur,
      [scopeKey]: (cur[scopeKey] ?? []).map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }

  function openThreadFor(root: Message) {
    const key = `thread:${root.id}`;
    setThreads((cur) => (cur[key] ? cur : { ...cur, [key]: { channel, root } }));
    setOpenThreadId(key);
    return key;
  }

  function resetScopeSession(scopeKey: string) {
    setSessionFor(scopeKey, undefined);
    append(scopeKey, {
      id: crypto.randomUUID(),
      role: "assistant",
      text: "Started a fresh Orcha session. Your next message will begin a new conversation.",
      time: Date.now(),
    });
  }

  function clearPreview() {
    setThreads({});
    setMessages({});
    setDrafts({});
    setAttachments({});
    setOpenThreadId(undefined);
    sessionsRef.current = {};
    setSessions({});
    try { sessionStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ }
  }

  function handleFilePick(scopeKey: string, event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []).slice(0, 4);
    event.target.value = "";
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.includes(",") ? result.split(",")[1] ?? "" : "";
        if (!base64) return;
        setAttachments((cur) => ({
          ...cur,
          [scopeKey]: [
            ...(cur[scopeKey] ?? []).slice(0, 3),
            { id: crypto.randomUUID(), name: file.name, mimeType: file.type || "application/octet-stream", dataBase64: base64 },
          ],
        }));
      };
      reader.readAsDataURL(file);
    }
  }

  function toContextList(list: Message[]) {
    return list.slice(-30).map((m) => ({
      author: m.role === "assistant" ? config.name : "You",
      role: m.role,
      text: m.text,
      timestamp: new Date(m.time).toISOString(),
    }));
  }

  async function sendTo(scopeKey: string, input: string, isThreadPane: boolean) {
    const text = input.trim();
    const files = attachments[scopeKey] ?? [];
    if ((!text && !files.length) || pendingRef.current.has(scopeKey)) return;

    const user: Message = {
      id: crypto.randomUUID(),
      role: "user",
      text: text || "(attached file)",
      time: Date.now(),
      attachments: files.length ? files.map((f) => ({ name: f.name, mimeType: f.mimeType })) : undefined,
    };

    const mentionPattern = new RegExp(`${mention.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\s|[,:.!?])`, "gi");
    const askMatch = /^\/ask(?:\s+([\s\S]*))?$/i.exec(text);
    const withoutMention = askMatch
      ? (askMatch[1] ?? "").trim()
      : text.replace(mentionPattern, "").trim();
    const mentioned = Boolean(askMatch) || withoutMention !== text;

    setDrafts((cur) => ({ ...cur, [scopeKey]: "" }));
    setAttachments((cur) => ({ ...cur, [scopeKey]: [] }));
    append(scopeKey, user);

    // Handle /new or /reset command locally in DM or active thread.
    if (/^\/(?:new|reset)(?:\s|$)/i.test(withoutMention)) {
      if (scopeKey === "dm" || isThreadPane) {
        resetScopeSession(scopeKey);
      }
      return;
    }

    const isDm = scopeKey === "dm";
    const threadHasSession = isThreadPane && Boolean(sessionsRef.current[scopeKey]);

    // In channels, ordinary messages without @mention stay local.
    // In unstarted threads, only @mention brings the bot in.
    if (!isDm && !mentioned && !threadHasSession) return;

    // Slack behavior: @mentioning in a channel opens a thread anchored on the user's message.
    const targetScope = !isDm && !isThreadPane ? openThreadFor(user) : scopeKey;
    const parentChannelKey = isThreadPane && activeThread ? `channel:${activeThread.channel}` : mainScope;
    const channelCtx = toContextList(messages[parentChannelKey] ?? []);
    const threadCtx = targetScope.startsWith("thread:")
      ? toContextList([
          ...(threads[targetScope]?.root ? [threads[targetScope].root] : []),
          ...(messages[targetScope] ?? []),
          ...(isThreadPane ? [user] : []),
        ])
      : [];

    const assistantId = crypto.randomUUID();
    append(targetScope, { id: assistantId, role: "assistant", text: "", time: Date.now() });
    pendingRef.current.add(targetScope);
    setBusy(new Set(pendingRef.current));

    try {
      await configReady.current;
      const sendRequest = (sessionId?: string) => api("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: withoutMention || (files.length ? "Please inspect the attached file." : "Hello! How can you help?"),
          scope: targetScope,
          sessionId,
          channelMessages: channelCtx,
          threadMessages: threadCtx,
          attachments: files.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 })),
        }),
      });

      const existingSessionId = sessionsRef.current[targetScope];
      let response = await sendRequest(existingSessionId);
      if (existingSessionId && response.status === 404) {
        await response.body?.cancel();
        setSessionFor(targetScope, undefined);
        update(targetScope, assistantId, { notice: "Previous session expired; starting a new session." });
        response = await sendRequest(undefined);
      }
      await consume(response, (event) => {
        if (event.type === "session") setSessionFor(targetScope, event.sessionId);
        if (event.type === "snapshot" || event.type === "result") {
          update(targetScope, assistantId, { text: event.text });
        }
      });
    } catch (error) {
      update(targetScope, assistantId, {
        error: error instanceof Error ? error.message : "The assistant could not respond.",
      });
    } finally {
      pendingRef.current.delete(targetScope);
      setBusy(new Set(pendingRef.current));
    }
  }

  function renderMessage(message: Message, scopeKey: string, options: { isThreadPane?: boolean; isRoot?: boolean } = {}) {
    const bot = message.role === "assistant";
    const threadKey = `thread:${message.id}`;
    const replyCount = (messages[threadKey] ?? []).length;
    const isThinking = bot && !message.text && !message.error && busy.has(scopeKey);

    return (
      <article className="slack-message" key={message.id}>
        <div className={`avatar ${bot ? "agent-avatar" : "user-avatar"}`}>
          {bot ? <img src="/bot-avatar.svg" alt={config.name} className="bot-logo" /> : "Y"}
        </div>
        <div className="message-body">
          <div className="byline">
            <strong>{bot ? config.name : "You"}</strong>
            {bot && <span className="app-badge">APP</span>}
            <time dateTime={new Date(message.time).toISOString()}>{formatTime(message.time)}</time>
          </div>
          {message.notice && <p className="notice">{message.notice}</p>}
          {bot ? (
            <div className="markdown">
              <Markdown remarkPlugins={[remarkGfm]}>{message.text}</Markdown>
            </div>
          ) : (
            <p className="plain-text">{message.text}</p>
          )}
          {message.attachments?.length ? (
            <div className="attachment-chips">
              {message.attachments.map((att, idx) => (
                <span className="attachment-chip" key={`${att.name}-${idx}`}>
                  <Paperclip size={12} /> {att.name}
                </span>
              ))}
            </div>
          ) : null}
          {message.error && <p className="error" role="alert">{message.error}</p>}
          {isThinking && <span className="typing">Thinking…</span>}

          {!options.isThreadPane && !options.isRoot && channel !== "dm" && replyCount > 0 && (
            <button type="button" className="thread-bar" onClick={() => openThreadFor(message)}>
              <span className="mini-avatar"><img src="/bot-avatar.svg" alt={config.name} className="bot-logo" /></span>
              <strong>{replyCount} {replyCount === 1 ? "reply" : "replies"}</strong>
              <span className="thread-bar-hint">View thread</span>
            </button>
          )}
        </div>

        {!options.isThreadPane && !options.isRoot && channel !== "dm" && (
          <div className="hover-actions">
            <button type="button" title="Reply in thread" onClick={() => openThreadFor(message)}>
              <MessageSquare size={15} />
            </button>
          </div>
        )}
      </article>
    );
  }

  function getSuggestions(text: string): ComposerSuggestion[] {
    if (/^\/[^\s]*$/.test(text)) {
      const q = text.toLowerCase();
      return SLACK_COMMANDS.filter((cmd) => cmd.name.startsWith(q)).map((cmd) => ({
        id: cmd.name,
        kind: "command",
        label: cmd.name,
        description: cmd.description,
        insert: `${cmd.name} `,
        replaceStart: 0,
      }));
    }
    const match = /(?:^|\s)(@[^\s@]*)$/.exec(text);
    if (match) {
      const token = match[1];
      const query = token.slice(1).toLowerCase();
      const nameLower = config.name.toLowerCase();
      const slugLower = nameLower.replace(/\s+/g, "-");
      if (!query || nameLower.startsWith(query) || slugLower.startsWith(query) || nameLower.includes(query)) {
        const replaceStart = match.index + (match[0].length - token.length);
        return [{
          id: `mention:${config.name}`,
          kind: "mention",
          label: mention,
          description: config.description || "Orcha assistant",
          insert: `${mention} `,
          replaceStart,
        }];
      }
    }
    return [];
  }

  function renderComposer(scopeKey: string, placeholder: string, isThreadPane: boolean) {
    const draft = drafts[scopeKey] ?? "";
    const files = attachments[scopeKey] ?? [];
    const waiting = busy.has(scopeKey);
    const inputRef = isThreadPane ? threadFileInput : mainFileInput;
    const textareaRef = isThreadPane ? threadTextarea : mainTextarea;
    const state = menuState[scopeKey];
    const suggestions = state?.dismissed === draft ? [] : getSuggestions(draft);
    const activeIndex = suggestions.length ? Math.min(state?.index ?? 0, suggestions.length - 1) : 0;

    const applySuggestion = (item: ComposerSuggestion) => {
      const next = `${draft.slice(0, item.replaceStart)}${item.insert}`;
      setDrafts((cur) => ({ ...cur, [scopeKey]: next }));
      setMenuState((cur) => ({ ...cur, [scopeKey]: { index: 0, dismissed: undefined } }));
      requestAnimationFrame(() => textareaRef.current?.focus());
    };

    const onSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      void sendTo(scopeKey, draft, isThreadPane);
    };

    return (
      <div className="composer-container">
        {suggestions.length > 0 && (
          <div className="composer-menu" role="listbox" aria-label="Suggestions">
            {suggestions.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                className={idx === activeIndex ? "active" : undefined}
                onMouseDown={(e) => { e.preventDefault(); applySuggestion(item); }}
              >
                {item.kind === "mention" ? (
                  <img src="/bot-avatar.svg" alt="" className="bot-logo-sm" />
                ) : (
                  <span className="menu-badge">/</span>
                )}
                <strong>{item.label}</strong>
                <span>{item.description}</span>
              </button>
            ))}
          </div>
        )}
        <form className="composer" onSubmit={onSubmit}>
        {files.length > 0 && (
          <div className="composer-attachments">
            {files.map((file) => (
              <span className="attachment-chip" key={file.id}>
                <Paperclip size={12} /> {file.name}
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setAttachments((cur) => ({
                    ...cur,
                    [scopeKey]: (cur[scopeKey] ?? []).filter((f) => f.id !== file.id),
                  }))}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          rows={2}
          placeholder={placeholder}
          value={draft}
          onChange={(e) => {
            setDrafts((cur) => ({ ...cur, [scopeKey]: e.target.value }));
            setMenuState((cur) => ({ ...cur, [scopeKey]: { index: 0, dismissed: undefined } }));
          }}
          onKeyDown={(e) => {
            if (suggestions.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMenuState((cur) => ({
                  ...cur,
                  [scopeKey]: { index: (activeIndex + 1) % suggestions.length },
                }));
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMenuState((cur) => ({
                  ...cur,
                  [scopeKey]: { index: (activeIndex - 1 + suggestions.length) % suggestions.length },
                }));
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)) {
                e.preventDefault();
                applySuggestion(suggestions[activeIndex]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMenuState((cur) => ({ ...cur, [scopeKey]: { index: 0, dismissed: draft } }));
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void sendTo(scopeKey, draft, isThreadPane);
            }
          }}
        />
        <div className="composer-bar">
          <div className="composer-tools">
            <input
              ref={inputRef}
              type="file"
              hidden
              multiple
              accept="image/*,.pdf,.txt,.md,.json,.csv"
              onChange={(e) => handleFilePick(scopeKey, e)}
            />
            <button type="button" className="tool-btn" title="Attach file" onClick={() => inputRef.current?.click()}>
              <Paperclip size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              title={`Mention ${config.name}`}
              onClick={() => {
                setDrafts((cur) => ({
                  ...cur,
                  [scopeKey]: `${cur[scopeKey] ? `${cur[scopeKey]} ` : ""}${mention} `,
                }));
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            >
              <AtSign size={16} />
            </button>
          </div>
          <button
            type="submit"
            className="send-btn"
            disabled={waiting || (!draft.trim() && !files.length)}
            aria-label="Send message"
          >
            <SendHorizontal size={16} />
          </button>
        </div>
        </form>
      </div>
    );
  }

  const dmSessionId = sessions["dm"];
  const threadSessionId = openThreadId ? sessions[openThreadId] : undefined;

  return (
    <div className="slack-shell">
      <aside className="workspace-rail" aria-label="Workspace navigation">
        <div className="rail-logo" title="Orcha Workspace">
          <img src="/bot-avatar.svg" alt="Orcha Workspace" />
        </div>
        <button type="button" className={`rail-btn ${channel !== "dm" ? "active" : ""}`} onClick={() => setChannel("general")}>
          <Home size={19} />
          <span>Home</span>
        </button>
        <button type="button" className={`rail-btn ${channel === "dm" ? "active" : ""}`} onClick={() => { setChannel("dm"); setOpenThreadId(undefined); }}>
          <MessageSquare size={19} />
          <span>DMs</span>
        </button>
      </aside>

      {navOpen && <div className="mobile-backdrop" onClick={() => setNavOpen(false)} />}

      <aside className={`channel-sidebar ${navOpen ? "open" : ""}`}>
        <div className="workspace-header">
          <span>Orcha Workspace</span>
          <ChevronDown size={16} />
        </div>
        <nav aria-label="Channels and direct messages">
          <h2>Channels</h2>
          {CHANNELS.map((item) => (
            <button
              key={item}
              type="button"
              aria-current={channel === item ? "page" : undefined}
              onClick={() => { setChannel(item); setOpenThreadId(undefined); setNavOpen(false); }}
            >
              <Hash size={15} /> {item}
            </button>
          ))}
          <h2>Direct messages</h2>
          <button
            type="button"
            aria-current={channel === "dm" ? "page" : undefined}
            onClick={() => { setChannel("dm"); setOpenThreadId(undefined); setNavOpen(false); }}
          >
            <span className="presence-dot" />
            <img src="/bot-avatar.svg" alt="" className="bot-logo-sm" /> {config.name}
          </button>
        </nav>
        <div className="sidebar-footer">
          <div className="status-line">{config.status || "Slack preview mode"}</div>
          <button type="button" className="clear-btn" onClick={clearPreview}>
            <Trash2 size={13} /> Clear preview
          </button>
        </div>
      </aside>

      <div className="workspace-main">
        <main className="channel-pane">
          <header className="pane-header">
            <button type="button" className="icon-btn mobile-only" aria-label="Toggle sidebar" onClick={() => setNavOpen(!navOpen)}>
              <Menu size={20} />
            </button>
            {channel === "dm" ? <img src="/bot-avatar.svg" alt="" className="bot-logo-md" /> : <Hash size={19} />}
            <strong className="pane-title">{channel === "dm" ? config.name : channel}</strong>
            {channel === "dm" && (
              <div className="session-controls">
                <span className="session-pill" title={dmSessionId ?? "Next message starts a new Orcha session"}>
                  {dmSessionId ? `Session ${dmSessionId.slice(0, 12)}…` : "New session"}
                </span>
                {dmSessionId && (
                  <button type="button" className="reset-btn" onClick={() => resetScopeSession("dm")} title="Start a fresh DM session (/new)">
                    <RotateCcw size={13} /> New session
                  </button>
                )}
              </div>
            )}
            <span className="preview-tag">Preview</span>
          </header>

          <section className="timeline" aria-label="Channel messages">
            {!mainMessages.length && (
              <div className="intro">
                <div className="intro-icon">{channel === "dm" ? <img src="/bot-avatar.svg" alt={config.name} className="bot-logo" /> : <Hash size={28} />}</div>
                <h1>{channel === "dm" ? config.name : `#${channel}`}</h1>
                <p>
                  {channel === "dm"
                    ? `${config.description} Direct messages continue one Orcha session until you click New session or send /new.`
                    : `Mention ${mention} to start a thread with ${config.name}. Ordinary channel messages stay local and can be fetched via the agent's context tool.`}
                </p>
                <div className="prompts">
                  {PROMPTS.map((prompt) => (
                    <button
                      type="button"
                      key={prompt}
                      disabled={busy.has(mainScope)}
                      onClick={() => void sendTo(mainScope, channel === "dm" ? prompt : `${mention} ${prompt}`, false)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {mainMessages.map((msg) => renderMessage(msg, mainScope))}
            <div ref={mainBottom} />
          </section>

          <div className="composer-wrap">
            {renderComposer(
              mainScope,
              channel === "dm" ? `Message ${config.name} (or /new to reset)` : `Message #${channel} — mention ${mention} to start a thread`,
              false,
            )}
            <div className="legal-note">Local Slack preview powered by OrchaJS. No messages are posted to Slack.</div>
          </div>
        </main>

        {activeThread && openThreadId && (
          <aside className="thread-pane" aria-label="Thread">
            <header className="pane-header">
              <strong className="pane-title">Thread</strong>
              <span className="thread-channel-tag">#{activeThread.channel}</span>
              <div className="session-controls">
                <span className="session-pill" title={threadSessionId ?? "Mention the bot to start a thread session"}>
                  {threadSessionId ? `Session ${threadSessionId.slice(0, 12)}…` : "New session"}
                </span>
                {threadSessionId && (
                  <button type="button" className="reset-btn" onClick={() => resetScopeSession(openThreadId)} title="Start a fresh thread session">
                    <RotateCcw size={13} />
                  </button>
                )}
              </div>
              <button type="button" className="icon-btn" aria-label="Close thread" onClick={() => setOpenThreadId(undefined)}>
                <X size={18} />
              </button>
            </header>

            <section className="timeline">
              {renderMessage(activeThread.root, openThreadId, { isThreadPane: true, isRoot: true })}
              <div className="thread-divider">
                <span>{threadMessages.length} {threadMessages.length === 1 ? "reply" : "replies"}</span>
              </div>
              {threadMessages.map((msg) => renderMessage(msg, openThreadId, { isThreadPane: true }))}
              {!threadSessionId && !busy.has(openThreadId) && (
                <p className="thread-hint">Mention {mention} to bring {config.name} into this thread (starts a new Orcha session).</p>
              )}
              <div ref={threadBottom} />
            </section>

            <div className="composer-wrap">
              {renderComposer(openThreadId, "Reply in thread…", true)}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
