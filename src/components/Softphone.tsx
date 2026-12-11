"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Delete, Grid3x3, Mic, MicOff, Minus, Pause, Phone, PhoneOff, Play } from "lucide-react";
import { formatAsYouType, formatPhone, toE164 } from "@/lib/phone";
import { Avatar, Select } from "./ui";

export type BusinessNumber = { id: string; e164: string; label: string };

type Status = "connecting" | "ready" | "offline" | "error";

// Minimal shape of the @telnyx/webrtc Call object we use
type RtcCall = {
  id: string;
  state: string;
  direction: "inbound" | "outbound";
  options: {
    remoteCallerNumber?: string;
    remoteCallerName?: string;
    customHeaders?: { name: string; value: string }[];
  };
  answer(): void;
  hangup(): void;
  muteAudio(): void;
  unmuteAudio(): void;
  hold(): Promise<unknown>;
  unhold(): Promise<unknown>;
  dtmf(digit: string): void;
};

type ActiveCall = {
  rtc: RtcCall | null; // null while an outbound call waits for the server to ring this browser
  state: string;
  direction: "inbound" | "outbound";
  remote: string;
  remoteName?: string;
  muted: boolean;
  held: boolean;
  connected: boolean; // audio is flowing with the other party
  activeSince?: number;
  serverCallId?: string; // outbound: our Call id, whose status we poll
};

type SoftphoneApi = {
  status: Status;
  error?: string;
  numbers: BusinessNumber[];
  call: ActiveCall | null;
  dial(to: string, fromNumberId?: string): Promise<void>;
  hangup(): void;
  open: boolean;
  setOpen(open: boolean): void;
};

const SoftphoneContext = createContext<SoftphoneApi | null>(null);

export function useSoftphone() {
  const ctx = useContext(SoftphoneContext);
  if (!ctx) throw new Error("useSoftphone must be used inside SoftphoneProvider");
  return ctx;
}

const ENDED = ["hangup", "destroy", "purge"];
const FINISHED = ["COMPLETED", "NO_ANSWER", "MISSED", "VOICEMAIL", "AI_HANDLED"];

/** The outbound call this browser asked the server to place, waiting for the server to ring us back. */
type Pending = { callId?: string; from: string; at: number; canceled: boolean };

const headerCallId = (rtc: RtcCall) =>
  rtc.options.customHeaders?.find((h) => h.name.toLowerCase() === "x-callwell-call-id")?.value;

function isLegFor(rtc: RtcCall, p: Pending | null) {
  if (!p || rtc.direction !== "inbound") return false;
  const id = headerCallId(rtc);
  if (id) return id === p.callId || !p.callId;
  // Fallback when headers aren't surfaced: the server rings us from the business number we chose
  return rtc.options.remoteCallerNumber === p.from && Date.now() - p.at < 30_000;
}

export function SoftphoneProvider({ numbers, children }: { numbers: BusinessNumber[]; children: ReactNode }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const clientRef = useRef<any>(null);
  const callRef = useRef<ActiveCall | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string>();
  const [call, setCallState] = useState<ActiveCall | null>(null);
  const [open, setOpen] = useState(false);

  const setCall = (c: ActiveCall | null) => {
    callRef.current = c;
    setCallState(c);
  };

  const onCallUpdate = useCallback((rtc: RtcCall) => {
    const current = callRef.current;
    const pending = pendingRef.current;
    const ownLeg = isLegFor(rtc, pending);

    if (ownLeg && pending?.canceled) {
      if (!ENDED.includes(rtc.state)) rtc.hangup();
      return;
    }
    if (current && current.rtc?.id !== rtc.id && !(ownLeg && !current.rtc)) {
      // Busy: reject anything else that rings while we're on (or placing) a call
      if (rtc.direction === "inbound" && rtc.state === "ringing") rtc.hangup();
      return;
    }

    if (ENDED.includes(rtc.state)) {
      if (current?.serverCallId) pendingRef.current = null;
      setCall(null);
      return;
    }

    if (current?.direction === "outbound") {
      // The server's leg for our own outbound call: pick it up silently
      if (rtc.state === "ringing") rtc.answer();
      setCall({ ...current, rtc, state: rtc.state });
      return;
    }

    const connected = rtc.state === "active";
    setCall({
      rtc,
      state: rtc.state,
      direction: "inbound",
      remote: rtc.options.remoteCallerNumber ?? "Unknown",
      remoteName: rtc.options.remoteCallerName,
      muted: current?.muted ?? false,
      held: current?.held ?? false,
      connected,
      activeSince: current?.activeSince ?? (connected ? Date.now() : undefined),
    });
    if (rtc.state === "ringing") {
      setOpen(true);
      notifyIncoming(rtc.options.remoteCallerName || rtc.options.remoteCallerNumber || "Unknown caller");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let client: any;
    (async () => {
      const res = await fetch("/api/telnyx/token");
      const data = await res.json();
      if (!res.ok || !data.token) throw new Error(data.error ?? "Could not get softphone token");
      const { TelnyxRTC } = await import("@telnyx/webrtc");
      if (cancelled) return;
      client = new TelnyxRTC({ login_token: data.token });
      client.remoteElement = "cw-remote-audio";
      client.on("telnyx.ready", () => {
        setStatus("ready");
        setError(undefined);
      });
      client.on("telnyx.error", (e: { error?: { message?: string } }) => {
        setStatus("error");
        setError(e?.error?.message ?? "Softphone error");
      });
      client.on("telnyx.socket.close", () => setStatus("offline"));
      client.on("telnyx.notification", (n: { type: string; call?: RtcCall }) => {
        if (n.type === "callUpdate" && n.call) onCallUpdate(n.call);
      });
      client.connect();
      clientRef.current = client;
    })().catch((e) => {
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    });
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    return () => {
      cancelled = true;
      client?.disconnect();
    };
  }, [onCallUpdate]);

  // Outbound calls: the server knows when the customer picks up or the call ends
  const serverCallId = call?.serverCallId;
  useEffect(() => {
    if (!serverCallId) return;
    const poll = async () => {
      const res = await fetch(`/api/calls/${serverCallId}`).catch(() => null);
      if (!res?.ok) return;
      const data: { status: string; answeredAt: string | null } = await res.json();
      const current = callRef.current;
      if (current?.serverCallId !== serverCallId) return;
      if (FINISHED.includes(data.status)) {
        current.rtc?.hangup();
        pendingRef.current = null;
        setCall(null);
      } else if (data.status === "IN_PROGRESS" && !current.connected) {
        setCall({ ...current, connected: true, activeSince: data.answeredAt ? Date.parse(data.answeredAt) : Date.now() });
      }
    };
    const t = setInterval(poll, 1500);
    return () => clearInterval(t);
  }, [serverCallId]);

  const dial = useCallback(
    async (to: string, fromNumberId?: string) => {
      const from = numbers.find((n) => n.id === fromNumberId) ?? numbers[0];
      // 2–4 digits = a teammate's extension; anything longer is a phone number
      const extension = /^\d{2,4}$/.test(to.trim()) ? to.trim() : null;
      const destination = extension ?? toE164(to);
      if (!clientRef.current || status !== "ready") throw new Error("Softphone is not connected");
      if (!from) throw new Error("Add a phone number in Settings first");
      if (!destination) throw new Error("Invalid phone number");
      if (callRef.current) throw new Error("Already on a call");

      setOpen(true);
      const pending: Pending = { from: from.e164, at: Date.now(), canceled: false };
      pendingRef.current = pending;
      setCall({ rtc: null, state: "dialing", direction: "outbound", remote: extension ? `ext ${extension}` : destination, muted: false, held: false, connected: false });

      const res = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumberId: from.id, to: destination }),
      });
      const data = await res.json().catch(() => ({}));
      // Re-read: the server's leg may have arrived (or the user hung up) while we awaited the response
      const latest = callRef.current as ActiveCall | null;
      if (!res.ok) {
        pendingRef.current = null;
        if (latest?.direction === "outbound") setCall(null);
        throw new Error(data.error ?? "Could not start call");
      }
      pending.callId = data.id;
      if (latest?.direction === "outbound" && !pending.canceled) setCall({ ...latest, serverCallId: data.id });
    },
    [numbers, status],
  );

  const hangup = useCallback(() => {
    const current = callRef.current;
    if (!current) return;
    if (current.rtc) current.rtc.hangup();
    else if (pendingRef.current) pendingRef.current.canceled = true;
    setCall(null);
  }, []);

  return (
    <SoftphoneContext.Provider value={{ status, error, numbers, call, dial, hangup, open, setOpen }}>
      {children}
      <audio id="cw-remote-audio" autoPlay />
      <Ringtone active={call?.direction === "inbound" && call.state === "ringing"} />
      <SoftphonePanel onChange={setCall} />
    </SoftphoneContext.Provider>
  );
}

function notifyIncoming(caller: string) {
  if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
    new Notification("Incoming call", { body: caller });
  }
}

/** Classic two-tone ring generated with WebAudio, so there are no audio assets to ship. */
function Ringtone({ active }: { active: boolean }) {
  useEffect(() => {
    if (!active) return;
    const ctx = new AudioContext();
    const ring = () => {
      const gain = ctx.createGain();
      gain.gain.value = 0.08;
      gain.connect(ctx.destination);
      for (const freq of [440, 480]) {
        const osc = ctx.createOscillator();
        osc.frequency.value = freq;
        osc.connect(gain);
        osc.start();
        osc.stop(ctx.currentTime + 2);
      }
    };
    ring();
    const timer = setInterval(ring, 6000);
    return () => {
      clearInterval(timer);
      ctx.close();
    };
  }, [active]);
  return null;
}

const KEYS: [string, string][] = [
  ["1", ""], ["2", "ABC"], ["3", "DEF"],
  ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
  ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"],
  ["*", ""], ["0", "+"], ["#", ""],
];

const STATUS_STYLE: Record<Status, { dot: string; label: string }> = {
  ready: { dot: "bg-success", label: "Ready" },
  connecting: { dot: "bg-warning", label: "Connecting…" },
  offline: { dot: "bg-subtle", label: "Offline" },
  error: { dot: "bg-danger", label: "Not connected" },
};

function SoftphonePanel({ onChange }: { onChange: (c: ActiveCall) => void }) {
  const { status, error, numbers, call, dial, hangup, open, setOpen } = useSoftphone();
  // Raw dial string (digits, leading +, * and #); shown formatted
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [fromId, setFromId] = useState(numbers[0]?.id);
  const [dialError, setDialError] = useState<string>();
  const [showKeypad, setShowKeypad] = useState(false);
  const [dtmf, setDtmf] = useState("");

  useEffect(() => {
    if (!call) {
      setShowKeypad(false);
      setDtmf("");
    }
  }, [call]);

  const place = async () => {
    setDialError(undefined);
    try {
      await dial(input, fromId);
      setInput("");
    } catch (e) {
      setDialError(e instanceof Error ? e.message : String(e));
    }
  };

  const press = (key: string) => {
    if (call?.connected) {
      call.rtc?.dtmf(key);
      setDtmf((d) => d + key);
    } else if (!call) setInput((v) => appendDial(v, key));
  };

  /** Shared by the dial input and the page-wide listener, so the dialer works without clicking into it. */
  const onKey = (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; preventDefault(): void }) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const ringing = call?.direction === "inbound" && call.state === "ringing";
    if (/^[0-9*#+]$/.test(e.key) && (!call || call.connected)) {
      e.preventDefault();
      if (call) setShowKeypad(true);
      press(e.key);
    } else if (e.key === "Backspace" && !call) {
      e.preventDefault();
      setInput((v) => v.slice(0, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (ringing) call.rtc?.answer();
      else if (!call && input) place();
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;

  useEffect(() => {
    if (!open) return;
    if (!call) inputRef.current?.focus();
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
    const keydown = (e: KeyboardEvent) => !isTyping(e.target) && onKeyRef.current(e);
    const paste = (e: ClipboardEvent) => {
      if (isTyping(e.target) || callRefLocal.current) return;
      const text = e.clipboardData?.getData("text") ?? "";
      if (/\d/.test(text)) setInput(sanitizeDial(text));
    };
    document.addEventListener("keydown", keydown);
    document.addEventListener("paste", paste);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("paste", paste);
    };
  }, [open, call]);
  const callRefLocal = useRef(call);
  callRefLocal.current = call;

  const toggleMute = () => {
    if (!call?.rtc) return;
    if (call.muted) call.rtc.unmuteAudio();
    else call.rtc.muteAudio();
    onChange({ ...call, muted: !call.muted });
  };

  const toggleHold = async () => {
    if (!call?.rtc) return;
    await (call.held ? call.rtc.unhold() : call.rtc.hold());
    onChange({ ...call, held: !call.held });
  };

  const s = STATUS_STYLE[status];
  const ringing = call?.direction === "inbound" && call.state === "ringing";

  if (!open) return null;

  const name = call ? call.remoteName || formatPhone(call.remote) : "";

  return (
    <div className="fixed right-6 bottom-6 z-50 w-[340px] overflow-hidden rounded-3xl border bg-surface shadow-card">
      <div className="flex items-center justify-between px-5 pt-4">
        <span className="flex items-center gap-2 text-xs font-medium text-muted">
          <span className={`h-2 w-2 rounded-full ${s.dot}`} />
          {s.label}
        </span>
        <button onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-subtle hover:bg-surface-2 hover:text-fg" aria-label="Minimize">
          <Minus size={16} />
        </button>
      </div>
      {error && status !== "ready" && (
        <p className="mx-5 mt-3 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>
      )}

      {call ? (
        <div className="px-5 pt-6 pb-6 text-center">
          <div className={`mx-auto w-fit rounded-full ${ringing ? "animate-pulse ring-8 ring-success/20" : ""}`}>
            <Avatar name={call.remoteName || "#"} size={72} />
          </div>
          <p className="mt-4 text-xl font-semibold tracking-tight">{name}</p>
          {call.remoteName && <p className="text-sm text-muted">{formatPhone(call.remote)}</p>}
          <p className="mt-1 text-sm text-muted">
            {ringing ? (
              "Incoming call"
            ) : call.connected ? (
              call.held ? "On hold" : <Elapsed since={call.activeSince ?? Date.now()} />
            ) : (
              "Calling…"
            )}
          </p>

          {ringing ? (
            <div className="mt-8 flex justify-center gap-12">
              <RoundButton label="Decline" tone="danger" onClick={hangup}>
                <PhoneOff size={24} />
              </RoundButton>
              <RoundButton label="Answer" tone="success" onClick={() => call.rtc?.answer()}>
                <Phone size={24} />
              </RoundButton>
            </div>
          ) : (
            <>
              {call.connected &&
                (showKeypad ? (
                  <div className="mt-4">
                    <p className="h-6 font-mono text-lg tracking-widest">{dtmf}</p>
                    <Keypad onPress={press} />
                  </div>
                ) : (
                  <div className="mt-8 grid grid-cols-3 gap-3">
                    <ControlButton label={call.muted ? "Unmute" : "Mute"} active={call.muted} onClick={toggleMute}>
                      {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
                    </ControlButton>
                    <ControlButton label="Keypad" active={false} onClick={() => setShowKeypad(true)}>
                      <Grid3x3 size={20} />
                    </ControlButton>
                    <ControlButton label={call.held ? "Resume" : "Hold"} active={call.held} onClick={toggleHold}>
                      {call.held ? <Play size={20} /> : <Pause size={20} />}
                    </ControlButton>
                  </div>
                ))}
              <div className="mt-6 flex items-center justify-center gap-6">
                {showKeypad && (
                  <button onClick={() => setShowKeypad(false)} className="w-14 text-sm text-muted hover:text-fg">
                    Hide
                  </button>
                )}
                <RoundButton label="" tone="danger" onClick={hangup}>
                  <PhoneOff size={24} />
                </RoundButton>
                {showKeypad && <span className="w-14" />}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="px-5 pt-4 pb-6">
          {numbers.length > 0 ? (
            <Select value={fromId} onChange={(e) => setFromId(e.target.value)} className="h-9 text-xs">
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  Calling from {n.label} · {formatPhone(n.e164)}
                </option>
              ))}
            </Select>
          ) : (
            <p className="rounded-xl bg-surface-2 px-3 py-2 text-xs text-muted">Add a phone number in Settings to start calling.</p>
          )}
          <div className="relative mt-4 flex items-center">
            <input
              ref={inputRef}
              value={formatAsYouType(input)}
              onChange={(e) => setInput(sanitizeDial(e.target.value))}
              onKeyDown={onKey}
              onPaste={(e) => {
                e.preventDefault();
                setInput(sanitizeDial(input + e.clipboardData.getData("text")));
              }}
              inputMode="tel"
              autoComplete="off"
              placeholder="Number or extension"
              className={`h-12 w-full bg-transparent px-8 text-center font-light tracking-wide caret-brand outline-none placeholder:text-base placeholder:text-subtle ${
                input.length > 12 ? "text-xl" : "text-2xl"
              }`}
            />
            {input && (
              <button onClick={() => setInput((v) => v.slice(0, -1))} className="absolute right-0 p-2 text-subtle hover:text-fg" aria-label="Delete">
                <Delete size={20} />
              </button>
            )}
          </div>
          {/^\d{2,4}$/.test(input) && <p className="-mt-1 text-center text-xs text-muted">Teammate extension</p>}
          <Keypad onPress={press} />
          {dialError && <p className="mt-3 text-center text-xs text-danger">{dialError}</p>}
          <div className="mt-5 flex justify-center">
            <RoundButton label="" tone="success" onClick={place} disabled={status !== "ready" || !input}>
              <Phone size={24} />
            </RoundButton>
          </div>
        </div>
      )}
    </div>
  );
}

/** Keep only dialable characters; "+" only as the first character. */
function sanitizeDial(text: string) {
  const cleaned = text.replace(/[^0-9*#+]/g, "");
  return (cleaned.startsWith("+") ? "+" : "") + cleaned.replace(/\+/g, "").slice(0, 20);
}

const appendDial = (current: string, key: string) =>
  key === "+" ? (current ? current : "+") : sanitizeDial(current + key);

function Keypad({ onPress }: { onPress: (key: string) => void }) {
  return (
    <div className="mx-auto mt-3 grid max-w-[264px] grid-cols-3 gap-x-6 gap-y-2.5">
      {KEYS.map(([k, letters]) => (
        <button
          key={k}
          onClick={() => onPress(k)}
          className="flex h-16 w-16 flex-col items-center justify-center justify-self-center rounded-full bg-surface-2 transition hover:bg-line active:scale-95"
        >
          <span className="text-2xl leading-none font-light">{k}</span>
          <span className="mt-0.5 h-3 text-[9px] font-semibold tracking-[0.15em] text-subtle">{letters}</span>
        </button>
      ))}
    </div>
  );
}

function RoundButton({
  tone,
  label,
  onClick,
  disabled,
  children,
}: {
  tone: "success" | "danger";
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        onClick={onClick}
        disabled={disabled}
        aria-label={label || (tone === "success" ? "Call" : "Hang up")}
        className={`flex h-16 w-16 items-center justify-center rounded-full text-white shadow-lg transition hover:brightness-110 active:scale-95 disabled:opacity-30 ${
          tone === "success" ? "bg-success shadow-success/30" : "bg-danger shadow-danger/30"
        }`}
      >
        {children}
      </button>
      {label && <span className="text-xs text-muted">{label}</span>}
    </div>
  );
}

function ControlButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className="flex flex-col items-center gap-1.5">
      <span
        className={`flex h-14 w-14 items-center justify-center rounded-full transition ${
          active ? "bg-fg text-surface" : "bg-surface-2 text-fg hover:bg-line"
        }`}
      >
        {children}
      </span>
      <span className="text-xs text-muted">{label}</span>
    </button>
  );
}

export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="font-mono tabular-nums">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}
