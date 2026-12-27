import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { count, inr, leftOut, phone, toYou } from './format.ts';
import { Bowl, fly, Mark, Mic, Send, Stop, VoiceProblem } from './parts.tsx';
import {
  ask,
  check,
  empty,
  forget,
  get,
  goHome,
  openMenu,
  pack,
  set,
  signOut,
  toggleSound,
  track,
  useApp,
} from './store.ts';
import type { Look, Span } from './types.ts';
import { canListen, useVoice, voice } from './voice.ts';

/**
 * One bar for everything. Type to see matching dishes at once. Press Enter or speak to send the sentence to Genie, or
 * name something the app can do. The words it understood are underlined while you type.
 */
interface Option {
  id: string;
  run: (row: Element | null) => void;
  body: ReactNode;
  keep?: boolean;
}

const COMMANDS: { label: string; also: RegExp; when?: () => boolean; run: () => void }[] = [
  {
    label: 'Check the order',
    also: /check|order it|done|pay|bill/,
    when: () => get().cart.items.length > 0 && !get().preview,
    run: () => void check(),
  },
  {
    label: 'Track my order',
    also: /track|where|status|order/,
    when: () => !!get().order,
    run: () => track(get().order!),
  },
  {
    label: 'Go to the home screen',
    also: /^(home|another|else|new|back)$/,
    when: () => get().turns.length > 0 && !get().home,
    run: goHome,
  },
  {
    label: 'Order with friends',
    also: /friend|group|together|share|office|party|everyone/,
    run: () => set({ dialog: 'friends' }),
  },
  { label: 'See past orders', also: /past|history|previous|again|last|orders/, run: () => set({ dialog: 'orders' }) },
  {
    label: 'Open my profile',
    also: /allerg|diet|rule|address|city|budget|profile|account|name|setting|veg|jain|move/,
    run: () => set({ dialog: 'profile' }),
  },
  {
    label: 'Sign up',
    also: /sign ?up|register|account|keep|save/,
    when: () => !get().user.email,
    run: () => set({ dialog: 'keep' }),
  },
  {
    label: 'Log in',
    also: /log ?in|sign ?in/,
    when: () => !get().user.email,
    run: () => set({ dialog: 'login' }),
  },
  {
    label: 'Connect an assistant',
    also: /connect|claude|cursor|chatgpt|mcp|token|assistant/,
    run: () => set({ dialog: 'connect' }),
  },
  {
    label: 'Empty my tiffin',
    also: /empty|clear|remove all/,
    when: () => get().cart.items.length > 0,
    run: () => void empty(),
  },
  {
    label: 'Start a new chat',
    also: /new chat|clear|forget|delete chat|start over|reset/,
    when: () => get().turns.length > 0,
    run: () => void forget(),
  },
  { label: 'Turn sound on or off', also: /sound|mute|noise/, run: toggleSound },
  { label: 'Log out', also: /log ?out|sign ?out/, when: () => !!get().user.email, run: () => void signOut() },
];
const commandsFor = (text: string) => {
  const t = text.trim().toLowerCase();
  if (t.length < 3 || t.split(/\s+/).length > 4) return [];
  return COMMANDS.filter(
    c =>
      (c.when?.() ?? true) &&
      (c.label.toLowerCase().includes(t) || t.split(/\s+/).some(w => w.length > 2 && c.also.test(w))),
  ).slice(0, 2);
};

/** The parts we understood, kept on screen while the next answer is on its way. */
function spansFor(text: string, look: (Look & { text: string }) | null): Span[] {
  if (!look) return [];
  let same = 0;
  while (same < text.length && text[same] === look.text[same]) same++;
  return look.spans.filter(s => s.end <= same);
}
export function Marked({ text, spans }: { text: string; spans: Span[] }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const s of spans) {
    out.push(
      text.slice(at, s.start),
      <mark key={s.start} className={s.kind === 'allergen' || s.kind === 'diet' ? 'rule' : undefined}>
        {text.slice(s.start, s.end)}
      </mark>,
    );
    at = s.end;
  }
  return (
    <>
      {out}
      {text.slice(at)}
    </>
  );
}

/** The first message moves the bar from the middle of the page to the bottom. Keyboard users can keep typing there. */
let typing = false;

export function Bar({ centre }: { centre: boolean }) {
  const busy = useApp(s => s.busy),
    draft = useApp(s => s.draft),
    v = useVoice(),
    box = useRef<HTMLTextAreaElement>(null),
    root = useRef<HTMLFormElement>(null);
  const [look, setLook] = useState<(Look & { text: string }) | null>(null),
    [at, setAt] = useState(0),
    [open, setOpen] = useState(false);
  const spoken = v.phase === 'listening' || v.phase === 'heard' || v.phase === 'opening',
    words = spoken ? v.words : draft,
    trimmed = words.trim();

  useEffect(() => {
    if (typing) box.current?.focus();
    typing = false;
  }, []);

  useEffect(() => {
    if (trimmed.length < 2) {
      setLook(null);
      return;
    }
    const stop = new AbortController(),
      timer = setTimeout(
        () =>
          void api<Look>(`/look?q=${encodeURIComponent(words)}`, { signal: stop.signal })
            .then(r => {
              setLook({ ...r, text: words });
              setAt(0);
            })
            .catch(() => {}),
        110,
      );
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [words, trimmed.length]);

  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
        const typing =
          /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as Element).tagName) || document.querySelector('dialog[open]');
        if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
          e.preventDefault();
          set({ tiffinUp: false });
          box.current?.focus();
        }
      },
      away = (e: PointerEvent) => {
        if (!root.current?.contains(e.target as Node)) setOpen(false);
      };
    addEventListener('keydown', key);
    addEventListener('pointerdown', away);
    return () => {
      removeEventListener('keydown', key);
      removeEventListener('pointerdown', away);
    };
  }, []);

  /**
   * The rest of a half typed dish, shown in grey ("chicken bir" + "yani"). Tab or the right arrow accepts it, and
   * Enter sends it.
   */
  const rest = !spoken && look && look.text === words ? look.finished.slice(words.length) : '',
    whole = (words + rest).trim();
  const send = (text = whole) => {
    if (!text || busy) return;
    typing = centre && !phone() && !!root.current?.contains(document.activeElement);
    setOpen(false);
    setLook(null);
    void ask(text);
  };
  const talk = () => {
    setOpen(false);
    voice.listen(text => void ask(text, { aloud: true }));
  };
  /** Tapping the words while they are being sent takes them back for editing. */
  const edit = (e: MouseEvent) => {
    if ((e.target as Element).closest('button')) return;
    if (!spoken) return box.current?.focus();
    const heard = voice.quiet();
    set({ draft: heard });
    requestAnimationFrame(() => box.current?.focus());
  };

  const options = useMemo<Option[]>(() => {
    if (!trimmed || !look || look.text !== words)
      return trimmed ? [{ id: 'ask', run: () => send(), body: <AskRow text={trimmed} /> }] : [];
    const done = () => {
      set({ draft: '' });
      setOpen(false);
    };
    return [
      { id: 'ask', run: () => send(), body: <AskRow text={whole} /> },
      ...commandsFor(trimmed).map(c => ({
        id: c.label.replace(/ /g, '-'),
        run: () => {
          done();
          c.run();
        },
        body: (
          <span className="row do">
            <b>{c.label}</b>
          </span>
        ),
      })),
      ...(look.dishes.length ? look.dishes : look.alternatives).slice(0, 5).map(d => ({
        id: d.dish_id,
        run: (row: Element | null) => {
          fly(row?.querySelector('.bowl'));
          void pack(d, { quantity: look.quantity }).then(ok => {
            if (!ok) setOpen(false);
          });
        },
        keep: true,
        body: (
          <span className="row dishrow">
            <Bowl dish={d.name} />
            <span>
              <b>{d.name}</b>
              <small>
                {'label' in d && !/^(Something different|Also)/.test(d.label as string) && <em>{d.label as string}</em>}
                <Mark type={d.veg_type} />
                {d.eta_minutes} min, {d.rating.toFixed(1)}★, {d.restaurant_name}
              </small>
            </span>
            <i>
              Pack {look.quantity > 1 && look.quantity} <b>{inr(d.price * look.quantity)}</b>
            </i>
          </span>
        ),
      })),
      ...look.places.map(p => ({
        id: p.restaurant_id,
        run: () => {
          done();
          void openMenu(p.restaurant_id);
        },
        body: (
          <span className="row do">
            <b>{p.name}</b>
            <small>
              {p.cuisine}, {p.rating.toFixed(1)}★{p.is_open ? '' : ', closed now'}
            </small>
            <i>Menu</i>
          </span>
        ),
      })),
    ];
  }, [trimmed, words, look, busy]);

  const showing = open && !spoken && options.length > 0,
    active = Math.min(at, options.length - 1),
    left = leftOut(look?.excluded);
  const choose = (i: number) => {
    const o = options[i];
    if (!o) return;
    o.run(document.getElementById(`bar-${o.id}`));
    if (!o.keep) setAt(0);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const end = e.currentTarget as HTMLTextAreaElement;
    if (rest && ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && end.selectionStart === words.length))) {
      e.preventDefault();
      set({ draft: words + rest });
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!showing) {
        setOpen(true);
        return;
      }
      e.preventDefault();
      setAt((active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
    } else if (e.key === 'Escape') {
      if (showing) setOpen(false);
      else box.current?.blur();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (showing && active > 0) choose(active);
      else send();
    }
  };
  const say =
    v.phase === 'opening'
      ? 'Opening the microphone. Press Allow if your browser asks.'
      : v.phase === 'listening'
        ? v.hearing
          ? 'I can hear you'
          : 'Listening'
        : v.phase === 'heard'
          ? 'Sending. Tap the words to change them.'
          : v.phase === 'speaking'
            ? 'Genie is speaking'
            : '';

  return (
    <form
      ref={root}
      className={`bar${centre ? ' centre' : ''}`}
      data-phase={v.phase}
      onSubmit={e => {
        e.preventDefault();
        send();
      }}
    >
      {showing && (
        <div className="found">
          <ul id="bar-options" role="listbox" aria-label="Matches">
            {options.map((o, i) => (
              <li
                key={o.id}
                id={`bar-${o.id}`}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => i !== active && setAt(i)}
                onPointerDown={e => e.preventDefault()}
                onClick={() => choose(i)}
              >
                {o.body}
              </li>
            ))}
          </ul>
          {look?.searching && look.text === words && (
            <p>
              {look.total_matches ? `${count(look.total_matches, 'dish fits', 'dishes fit')}.` : toYou(look.message)}
              {look.total_matches > 0 && left && ` Left out ${left}.`}
            </p>
          )}
        </div>
      )}
      <div className="slot" onClick={edit}>
        <label className="sr" htmlFor="say">
          Search for food, or tell Genie what to do
        </label>
        <div className="words">
          <div className="ghost" aria-hidden="true">
            <Marked text={words} spans={spansFor(words, look)} />
            {rest && <span>{rest}</span>}
            {'\u200b'}
          </div>
          <textarea
            ref={box}
            id="say"
            rows={1}
            value={words}
            readOnly={spoken}
            maxLength={1000}
            autoComplete="off"
            enterKeyHint="send"
            spellCheck={false}
            role="combobox"
            aria-expanded={showing}
            aria-controls="bar-options"
            aria-autocomplete="list"
            aria-activedescendant={showing ? `bar-${options[active]!.id}` : undefined}
            placeholder={
              v.phase === 'opening' || v.phase === 'listening'
                ? 'Say what you want to eat'
                : centre
                  ? 'Search or ask for food'
                  : 'Ask, search or change something'
            }
            onFocus={() => setOpen(true)}
            onKeyDown={keys}
            onChange={e => {
              set({ draft: e.target.value.replace(/\n/g, ' ') });
              setOpen(true);
            }}
          />
        </div>
        {v.phase === 'speaking' ? (
          <button type="button" className="round" aria-label="Stop speaking" onClick={() => voice.quiet()}>
            <Stop />
          </button>
        ) : v.phase === 'opening' || v.phase === 'listening' ? (
          <button
            type="button"
            className="round main"
            aria-label="Done speaking"
            key={v.phase}
            onClick={() => (v.words ? voice.finish() : voice.quiet())}
          >
            <Stop />
            <i key={v.beat} />
          </button>
        ) : v.phase === 'heard' ? (
          <button type="button" className="round main sending" aria-label="Send now" onClick={voice.sendNow}>
            <Send />
          </button>
        ) : (
          <>
            {/* Also shown in a browser that can't listen. Pressing it says so and names the ones that can. */}
            <button
              type="button"
              className={trimmed || !canListen() ? 'round' : 'round main'}
              aria-label="Speak"
              title="Speak"
              onClick={talk}
              disabled={busy}
            >
              <Mic />
            </button>
            {(trimmed || !canListen()) && (
              <button type="submit" className="round main" aria-label="Ask Genie" disabled={busy || !trimmed}>
                <Send />
              </button>
            )}
          </>
        )}
      </div>
      <div className="state" role="status">
        {say && <span>{say}</span>}
        {(v.phase === 'listening' || v.phase === 'opening') && (
          <span className="tongue" role="group" aria-label="Language">
            <button type="button" aria-pressed={v.language === 'en-IN'} onClick={() => voice.language('en-IN')}>
              English or Hinglish
            </button>
            <button
              type="button"
              aria-pressed={v.language === 'hi-IN'}
              lang="hi"
              onClick={() => voice.language('hi-IN')}
            >
              हिंदी
            </button>
          </span>
        )}
        <VoiceProblem {...v} />
      </div>
    </form>
  );
}
const AskRow = ({ text }: { text: string }) => (
  <span className="row askrow">
    <Send />
    <span>
      Ask Genie: <b>{text}</b>
    </span>
    <kbd>Enter</kbd>
  </span>
);
