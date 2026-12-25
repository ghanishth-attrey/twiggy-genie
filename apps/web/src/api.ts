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
const OFFLINE = 'You seem to be offline. Nothing was changed.';
export const DROPPED = 'The connection dropped before Genie finished.',
  DROPPED_CODE = 'DROPPED';

export async function api<T>(
  path: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? (options.body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json' },
      body: options.body && JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new Refused(0, 'OFFLINE', OFFLINE);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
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
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Refused(0, 'OFFLINE', OFFLINE);
  }
  if (!res.ok || !res.body) {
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
  if (!ended) throw new Refused(0, DROPPED_CODE, DROPPED);
}
