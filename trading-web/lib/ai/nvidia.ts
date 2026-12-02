// SPDX-License-Identifier: GPL-3.0-or-later
// One question to one of NVIDIA's hosted models, answered in full (port of
// the desktop's ModelClient). The wire protocol is the OpenAI-compatible
// /chat/completions of https://integrate.api.nvidia.com/v1; every model
// shares that endpoint and the one key.
//
// A large model can take minutes, and a hosted service sometimes drops or
// refuses a request that would succeed a moment later. So a question waits as
// long as it is given (timeoutMs, 180 s by default); one that got no answer,
// or a "too many requests" or server error, is asked once more; and with a
// limiter only so many questions are with the service at a time (6 on the
// desktop), the rest wait their turn where waiting does not count against
// their time.
//
// The key comes from the caller and goes only into the Authorization header:
// it is never logged and never part of a message.

import { qtJson, qtParseJson, qtSimplified, qtTrimmed } from "./json";

export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
// Room for a model that reasons before it answers; the answer itself is a few
// hundred tokens.
export const MAX_TOKENS = 8192;
// Low, so the same snapshot gets much the same verdict twice.
export const TEMPERATURE = 0.2;
export const DEFAULT_TIMEOUT_SECONDS = 180; // nvidia/timeout_seconds (2..600)
export const DEFAULT_PARALLEL = 6; // nvidia/parallel (1..24)
const LIST_TIMEOUT_MS = 20000;

export type FailureCode =
  | "no_key"
  | "network"
  | "timeout"
  | "auth"
  | "forbidden"
  | "not_found"
  | "rate_limit"
  | "server"
  | "refusal"
  | "bad_response"
  | "cancelled"; // the caller's signal (the desktop has no such answer: it drops the question)

export type ChatResult =
  | { ok: true; text: string; ms: number }
  | { ok: false; text: ""; ms: number; code: FailureCode; message: string };

// Questions with the service at a time; the rest wait in order.
export interface Limiter {
  run<T>(task: () => Promise<T>): Promise<T>;
  readonly active: number;
  readonly waiting: number;
}

export function createLimiter(parallel = DEFAULT_PARALLEL): Limiter {
  const limit = Math.max(1, Math.floor(parallel));
  const queue: (() => void)[] = [];
  let active = 0;
  const next = () => {
    if (active < limit && queue.length > 0) {
      ++active;
      queue.shift()!();
    }
  };
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push(() => {
          task().then(resolve, reject).finally(() => {
            --active;
            next();
          });
        });
        next();
      });
    },
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
  };
}

export interface ChatRequest {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  imagePng?: Uint8Array | string; // a picture for a model that reads pictures: PNG bytes, or their base64
  timeoutMs?: number; // how long one attempt waits for the answer; default 180 s
  signal?: AbortSignal; // the caller gives up: "cancelled"
  attempts?: number; // how often it is asked at most; default 2
  baseUrl?: string; // default NVIDIA_BASE_URL
  queue?: Limiter; // each attempt waits for a place here
  onRetry?: (why: string) => void; // the question got no usable answer and is asked once more
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; // the pause before a second attempt
}

function base(url?: string): string {
  return (url ?? NVIDIA_BASE_URL).trim().replace(/\/+$/, "");
}

function base64(image: Uint8Array | string): string {
  return typeof image === "string" ? image : Buffer.from(image.buffer, image.byteOffset, image.byteLength).toString("base64");
}

// The request body, as the desktop writes it (sorted keys, compact).
export function chatBody(model: string, system: string, user: string, imagePng?: Uint8Array | string): string {
  const content =
    imagePng === undefined || imagePng.length === 0
      ? user
      : [
          { type: "text", text: user },
          { type: "image_url", image_url: { url: "data:image/png;base64," + base64(imagePng) } },
        ];
  return qtJson({
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
    max_tokens: MAX_TOKENS,
    temperature: TEMPERATURE,
    stream: false,
  });
}

// What the service said went wrong, shortened.
function serviceMessage(raw: string): string {
  const root = objectOf(raw);
  const error = root.error;
  let text =
    error !== null && typeof error === "object" && !Array.isArray(error)
      ? stringOf((error as Record<string, unknown>).message)
      : stringOf(error);
  if (text === "") text = stringOf(root.detail);
  if (text === "") text = stringOf(root.message);
  if (text === "") text = stringOf(root.title);
  text = qtSimplified(text);
  if (text.length > 200) text = text.slice(0, 200) + "…";
  return text;
}

// The body's top-level object, read as the desktop reads it; {} if it is none.
function objectOf(raw: string): Record<string, unknown> {
  const value = qtParseJson(raw);
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// The answer of a 200: the text, or why there is none.
function answerOf(raw: string): { text: string } | { code: FailureCode; message: string } {
  const choices = objectOf(raw).choices;
  const first = Array.isArray(choices) ? choices[0] : undefined;
  const message =
    first !== null && typeof first === "object" && !Array.isArray(first)
      ? (first as Record<string, unknown>).message
      : undefined;
  const m = message !== null && typeof message === "object" && !Array.isArray(message) ? (message as Record<string, unknown>) : {};
  if (stringOf(m.refusal) !== "") return { code: "refusal", message: "The model declined to answer." };
  // The answer is "content". A reasoning model's thinking arrives in a field
  // of its own ("reasoning_content") and is not the answer.
  let text = "";
  if (Array.isArray(m.content)) {
    // Some models answer in parts.
    for (const part of m.content)
      if (part !== null && typeof part === "object" && !Array.isArray(part)) text += stringOf((part as Record<string, unknown>).text);
  } else {
    text = stringOf(m.content);
  }
  if (qtTrimmed(text) === "") return { code: "bad_response", message: "The model sent an empty answer." };
  return { text };
}

// "Retry-After" in whole seconds, as QByteArray::toInt reads it; null if not.
function retryAfter(header: string | null): number | null {
  const s = (header ?? "").trim();
  if (!/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return Math.abs(n) <= 2147483647 ? n : null;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

type Attempt =
  | { kind: "timeout" }
  | { kind: "cancelled" }
  | { kind: "network" }
  | { kind: "http"; status: number; retryAfter: string | null; raw: string };

// One request, the whole answer read within 'waitMs'.
async function attemptOnce(url: string, init: RequestInit, waitMs: number, signal?: AbortSignal): Promise<Attempt> {
  if (signal?.aborted) return { kind: "cancelled" };
  const controller = new AbortController();
  let why: "timeout" | "cancelled" | null = null;
  const timer = setTimeout(() => {
    why = "timeout";
    controller.abort();
  }, waitMs);
  const cancel = () => {
    why ??= "cancelled";
    controller.abort();
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const raw = await response.text();
    return { kind: "http", status: response.status, retryAfter: response.headers.get("Retry-After"), raw };
  } catch {
    return why === null ? { kind: "network" } : { kind: why };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Ask one model; the answer's text or why there is none, and the time taken
// since the call (waiting for a place in the queue included).
export async function chatCompletion(request: ChatRequest): Promise<ChatResult> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const fail = (code: FailureCode, message: string, ms = elapsed()): ChatResult => ({ ok: false, text: "", ms, code, message });
  if (request.model === "") return fail("bad_response", "No model named.", 0);
  if (request.apiKey === "") return fail("no_key", "No API key.", 0);

  const attempts = request.attempts ?? 2;
  const waitMs = request.timeoutMs !== undefined && request.timeoutMs > 0 ? request.timeoutMs : DEFAULT_TIMEOUT_SECONDS * 1000;
  const seconds = Math.max(1, Math.trunc(waitMs / 1000));
  const sleep = request.sleep ?? defaultSleep;
  const url = base(request.baseUrl) + "/chat/completions";
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: "Bearer " + request.apiKey,
    },
    body: chatBody(request.model, request.system, request.user, request.imagePng),
  };

  for (let attempt = 1; ; ++attempt) {
    const send = () => attemptOnce(url, init, waitMs, request.signal);
    const result = await (request.queue ? request.queue.run(send) : send());
    if (result.kind === "cancelled" || request.signal?.aborted) return fail("cancelled", "Cancelled.");

    // Ask again after 'delayMs' if the question may be asked once more (the
    // next attempt notices a cancel during the pause).
    const retried = async (why: string, delayMs: number) => {
      if (attempt >= attempts) return false;
      request.onRetry?.(why);
      await sleep(delayMs, request.signal);
      return true;
    };

    if (result.kind === "timeout") {
      if (await retried(`No answer in ${seconds} s. Asking once more.`, 1000)) continue;
      return fail("timeout", attempt > 1 ? `No answer in ${seconds} s, asked twice.` : `No answer in ${seconds} s.`);
    }
    if (result.kind === "network") {
      if (await retried("Could not reach NVIDIA's service. Trying once more.", 2000)) continue;
      return fail("network", "Could not reach NVIDIA's service.");
    }
    const status = result.status;
    if (status === 429 || status >= 500) {
      // "Too many requests" says when to come back; not later than half a minute.
      const after = retryAfter(result.retryAfter);
      const delayMs = status === 429 ? Math.min(Math.max(after ?? 5, 1), 30) * 1000 : 2000;
      const why =
        status === 429
          ? "NVIDIA says too many requests. Asking again shortly."
          : `NVIDIA's service has a problem (error ${status}). Asking once more.`;
      if (await retried(why, delayMs)) continue;
    }
    if (status !== 200) {
      // For a rejected key the service's own words are not repeated: a service
      // may quote part of the key back.
      if (status === 401) return fail("auth", "NVIDIA did not accept the API key.");
      if (status === 403) return fail("forbidden", "NVIDIA refused this key for this model.");
      if (status === 404) return fail("not_found", "NVIDIA does not offer this model (any more).");
      if (status === 429) return fail("rate_limit", "Too many requests, or the account is out of credit.");
      if (status >= 500) return fail("server", `NVIDIA's service has a problem (error ${status}).`);
      const said = serviceMessage(result.raw);
      return fail(
        "bad_response",
        said === "" ? `NVIDIA's service answered with error ${status}.` : `NVIDIA's service answered with error ${status}: ${said}`,
      );
    }
    const answer = answerOf(result.raw);
    if ("code" in answer) return fail(answer.code, answer.message);
    return { ok: true, text: answer.text, ms: elapsed() };
  }
}

export interface ModelList {
  ok: boolean;
  models: string[]; // the ids, sorted
  error: string;
}

// The models the service offers (GET /models). NVIDIA's list is public; the
// key is sent when there is one.
export async function listModels(
  apiKey = "",
  options: { baseUrl?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ModelList> {
  const headers: Record<string, string> = {};
  if (apiKey !== "") headers.Authorization = "Bearer " + apiKey;
  const result = await attemptOnce(
    base(options.baseUrl) + "/models",
    { method: "GET", headers },
    options.timeoutMs ?? LIST_TIMEOUT_MS,
    options.signal,
  );
  const failed = (error: string): ModelList => ({ ok: false, models: [], error });
  if (result.kind !== "http") return failed("Could not reach NVIDIA's service.");
  if (result.status === 401 || result.status === 403) return failed("NVIDIA did not accept the API key.");
  if (result.status !== 200) return failed(`NVIDIA's service answered with error ${result.status}.`);
  const data = objectOf(result.raw).data;
  const ids: string[] = [];
  for (const entry of Array.isArray(data) ? data : []) {
    const id =
      entry !== null && typeof entry === "object" && !Array.isArray(entry) ? stringOf((entry as Record<string, unknown>).id) : "";
    if (id !== "" && id.length <= 160) ids.push(id);
  }
  ids.sort();
  if (ids.length === 0) return failed("NVIDIA's service listed no models.");
  return { ok: true, models: ids, error: "" };
}
