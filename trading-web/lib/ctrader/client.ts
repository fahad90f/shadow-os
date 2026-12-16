// SPDX-License-Identifier: GPL-3.0-or-later
// A short cTrader Open API session over WebSocket (JSON on port 5036): the
// bot opens one when it has something to do on the broker, sends its
// requests, and closes it. Each request carries its own clientMsgId; the
// reply with that id settles it. The transport is a parameter so that the
// tests can stand in for the cTrader server.
import { HOSTS, PT, num, str, type Message } from "./proto";

export interface Transport {
  send(text: string): void;
  close(): void;
  onMessage(handler: (text: string) => void): void;
  onClose(handler: (why: string) => void): void;
}

export type Connect = (url: string) => Promise<Transport>;

// The runtime's own WebSocket client (Node 22 and later, Workers).
export const webSocketConnect: Connect = (url) => new Promise((resolve, reject) => {
  const WS = (globalThis as { WebSocket?: new (url: string) => WebSocket }).WebSocket;
  if (!WS) {
    reject(new Error("This server has no WebSocket client (Node 22 or later is needed)."));
    return;
  }
  const ws = new WS(url);
  let opened = false;
  const messages: ((text: string) => void)[] = [];
  const closes: ((why: string) => void)[] = [];
  const timer = setTimeout(() => {
    if (opened) return;
    try { ws.close(); } catch { /* already gone */ }
    reject(new Error("cTrader did not answer the connection within 10 seconds."));
  }, 10_000);
  ws.onopen = () => {
    opened = true;
    clearTimeout(timer);
    resolve({
      send: (text) => ws.send(text),
      close: () => { try { ws.close(); } catch { /* already gone */ } },
      onMessage: (h) => { messages.push(h); },
      onClose: (h) => { closes.push(h); },
    });
  };
  ws.onmessage = (e: MessageEvent) => {
    const text = typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer);
    for (const h of messages) h(text);
  };
  ws.onerror = () => {
    if (!opened) {
      clearTimeout(timer);
      reject(new Error("The connection to cTrader failed."));
    }
  };
  ws.onclose = (e: CloseEvent) => {
    for (const h of closes) h(e.reason || `closed (${e.code})`);
  };
});

// An error cTrader answered with (ProtoErrorRes, ProtoOAErrorRes, ProtoOAOrderErrorEvent).
export class CtraderError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// How a reply settles a request: done, an error, or not yet (wait for more).
type Verdict = "done" | "wait" | Error;

interface Pending { judge: (m: Message) => Verdict; resolve: (m: Message) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

const ERRORS: number[] = [PT.ERROR_RES, PT.OA_ERROR_RES, PT.ORDER_ERROR_EVENT];

export function errorOf(m: Message): CtraderError {
  const p = m.payload ?? {};
  const code = str(p.errorCode) || "ERROR";
  const description = str(p.description);
  return new CtraderError(code, description ? `${code}: ${description}` : code);
}

export class Client {
  private seq = 0;
  private pending = new Map<string, Pending>();
  private events: ((m: Message) => void)[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private gone = "";

  private constructor(private transport: Transport) {
    transport.onMessage((text) => this.receive(text));
    transport.onClose((why) => this.fail(new Error(`cTrader closed the connection: ${why}.`)));
    // The server drops a connection that says nothing for 30 seconds.
    this.heartbeat = setInterval(() => this.send(PT.HEARTBEAT_EVENT, {}), 10_000);
  }

  static async open(host: keyof typeof HOSTS, connect: Connect = webSocketConnect): Promise<Client> {
    return new Client(await connect(HOSTS[host]));
  }

  private send(payloadType: number, payload: Record<string, unknown>, clientMsgId?: string): void {
    if (this.gone) return;
    this.transport.send(JSON.stringify(clientMsgId ? { clientMsgId, payloadType, payload } : { payloadType, payload }));
  }

  private receive(text: string): void {
    let m: Message;
    try {
      const raw = JSON.parse(text) as { clientMsgId?: unknown; payloadType?: unknown; payload?: unknown };
      m = { clientMsgId: str(raw.clientMsgId) || undefined, payloadType: num(raw.payloadType), payload: (raw.payload ?? {}) as Record<string, unknown> };
    } catch {
      return; // not JSON: not ours to read
    }
    if (m.payloadType === PT.HEARTBEAT_EVENT) return;
    const p = m.clientMsgId ? this.pending.get(m.clientMsgId) : undefined;
    if (p) {
      const verdict = ERRORS.includes(m.payloadType) ? errorOf(m) : p.judge(m);
      if (verdict === "wait") return;
      this.pending.delete(m.clientMsgId!);
      clearTimeout(p.timer);
      if (verdict instanceof Error) p.reject(verdict);
      else p.resolve(m);
      return;
    }
    for (const h of this.events) h(m);
  }

  private fail(e: Error): void {
    if (this.gone) return;
    this.gone = e.message;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(e);
      this.pending.delete(id);
    }
  }

  // Sends a request and waits for the reply 'judge' accepts (by default, one
  // of the payload types 'expect'), up to 'timeoutMs'.
  request(payloadType: number, payload: Record<string, unknown>, expect: number | ((m: Message) => Verdict), timeoutMs = 10_000): Promise<Message> {
    if (this.gone) return Promise.reject(new Error(this.gone));
    const id = `afb-${++this.seq}`;
    const judge = typeof expect === "number" ? (m: Message): Verdict => (m.payloadType === expect ? "done" : "wait") : expect;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`cTrader did not answer within ${Math.round(timeoutMs / 1000)} seconds.`));
      }, timeoutMs);
      this.pending.set(id, { judge, resolve, reject, timer });
      this.send(payloadType, payload, id);
    });
  }

  // Messages that answer no request of ours (spots, account events).
  onEvent(h: (m: Message) => void): void {
    this.events.push(h);
  }

  close(): void {
    this.fail(new Error("closed"));
    this.transport.close();
  }
}
