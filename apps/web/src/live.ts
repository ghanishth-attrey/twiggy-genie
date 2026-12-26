import type { Json } from './api.ts';

/** The server says something every 10 seconds. After this long without a word the line is dead, whatever the browser thinks. */
const QUIET_MS = 25_000;
export interface Line {
  /** Hangs up and calls again. The server then tells everything as it is now. */
  again: () => void;
  close: () => void;
}
/**
 * A live line that notices when it goes quiet. A phone that slept or changed networks can hold a dead line for minutes,
 * and an order that seems to stand still looks exactly like one that does.
 */
export function openLine(
  url: string,
  on: Record<string, (data: Json) => void>,
  { lost, refused }: { lost?: (yes: boolean) => void; refused?: () => Promise<boolean> } = {},
): Line {
  let source: EventSource | undefined,
    heard = 0,
    broken = false,
    missing = false,
    knock = 0;
  const miss = (yes: boolean) => {
      if (missing === yes) return;
      missing = yes;
      lost?.(yes);
    },
    hear = () => {
      heard = Date.now();
      broken = false;
      miss(false);
    };
  const again = () => {
    source?.close();
    clearTimeout(knock);
    heard = Date.now();
    const mine = new EventSource(url);
    source = mine;
    mine.onopen = hear;
    for (const [event, use] of Object.entries<(data: Json) => void>({ beat: () => {}, ...on }))
      mine.addEventListener(event, e => {
        hear();
        use(JSON.parse((e as MessageEvent<string>).data));
      });
    mine.onerror = () => {
      broken = true;
      // The browser calls back by itself, unless the server turned it away, as it does for a moment during an update.
      if (mine.readyState !== EventSource.CLOSED) return;
      knock = window.setTimeout(
        async () => {
          if ((await refused?.()) !== false && source === mine) again();
        },
        2000 + Math.random() * 3000,
      );
    };
  };
  const watch = window.setInterval(() => {
    const quiet = Date.now() - heard;
    if (quiet > QUIET_MS) {
      miss(true);
      again();
    } else if (broken && quiet > 6000) miss(true);
  }, 3000);
  const back = () => {
      if (!document.hidden && Date.now() - heard > 12_000) again();
    },
    gone = () => miss(true);
  again();
  document.addEventListener('visibilitychange', back);
  addEventListener('pageshow', back);
  addEventListener('online', again);
  addEventListener('offline', gone);
  return {
    again,
    close() {
      source?.close();
      source = undefined;
      clearTimeout(knock);
      clearInterval(watch);
      document.removeEventListener('visibilitychange', back);
      removeEventListener('pageshow', back);
      removeEventListener('online', again);
      removeEventListener('offline', gone);
    },
  };
}
