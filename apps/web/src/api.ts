/** JSON from the server, read field by field. */
// biome-ignore lint/suspicious/noExplicitAny: this is the one place that says so
export type Json = any;

export class Refused extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const OFFLINE = 'You seem to be offline. Nothing was changed.',
  PATIENCE_MS = 20_000,
  /** Genie's line carries a beat every 10 seconds, so a longer silence is a dead line and not a slow answer. */
  QUIET_MS = 25_000;
/** The request may have arrived and only its answer got lost. */
export const UNSURE = 'UNSURE',
  DROPPED = 'DROPPED';

export async function api<T>(
  path: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? (options.body ? 'POST' : 'GET'),
    wasOnline = navigator.onLine;
  const lost = () =>
    wasOnline
      ? new Refused(
          0,
          UNSURE,
          method === 'GET'
            ? 'No answer came back. Check your connection and try again.'
            : 'The connection dropped, so this may not have gone through. Look before you try again.',
        )
      : new Refused(0, 'OFFLINE', OFFLINE);
  let res: Response, text: string;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: options.body && JSON.stringify(options.body),
      signal: options.signal ?? AbortSignal.timeout(PATIENCE_MS),
    });
    text = await res.text();
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw lost();
  }
  let data: { error?: string; message?: string } = {};
  try {
    data = JSON.parse(text);
  } catch {
    // The sign-in page of a café's wifi answers everything with "200, here is some HTML". That is not our server.
    if (res.ok) throw lost();
  }
  if (!res.ok)
    throw new Refused(
      res.status,
      data.error ?? 'INTERNAL',
      data.message ?? 'Something went wrong on our side. Please try again.',
    );
  return data as T;
}

/** Sends one message to Genie and hands back each event as it arrives. */
export async function stream(path: string, body: object, on: (event: string, data: Json) => void) {
  const line = new AbortController(),
    dropped = () => new Refused(0, DROPPED, 'The connection dropped before Genie finished.');
  let res: Response,
    quiet = 0;
  const wait = () => {
    clearTimeout(quiet);
    quiet = window.setTimeout(() => line.abort(), QUIET_MS);
  };
  wait();
  try {
    res = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: line.signal,
    });
  } catch {
    clearTimeout(quiet);
    throw dropped();
  }
  if (!res.ok || !res.body) {
    clearTimeout(quiet);
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Refused(
      res.status,
      data.error ?? 'INTERNAL',
      data.message ?? 'Something went wrong on our side. Please try again.',
    );
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '',
    ended = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      wait();
      text += value;
      const blocks = text.split('\n\n');
      text = blocks.pop()!;
      for (const block of blocks) {
        const event = /^event: (.+)$/m.exec(block)?.[1],
          data = /^data: (.+)$/m.exec(block)?.[1];
        if (event && data) {
          ended ||= event === 'done' || event === 'error';
          on(event, JSON.parse(data));
        }
      }
    }
  } catch {
    /* handled below: the connection dropped */
  }
  clearTimeout(quiet);
  if (!ended) throw dropped();
}
