import { useSyncExternalStore } from 'react';

/**
 * Speech in and speech out, using what the browser already has. Nothing is recorded or sent to our server:
 * the browser turns speech into text, and that text is sent like anything typed.
 *
 * Browsers are bad at saying that this went wrong. They end without a word, end without an error, or never end. So every
 * way out of here leaves either words or a sentence that says what to do, and nothing waits for the browser for good.
 */
interface Heard {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: Heard) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onspeechstart: (() => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
export type Phase = 'idle' | 'opening' | 'listening' | 'heard' | 'speaking';
export type Language = 'en-IN' | 'hi-IN';
export interface VoiceState {
  phase: Phase;
  words: string;
  language: Language;
  problem: string;
  /** The trouble is this browser or window, so the way out is to open the page in another one. */
  elsewhere: boolean;
  /** The browser noticed a voice, even if it has no words yet. */
  hearing: boolean;
  /** Goes up with every new word, so the bar can move with your voice. */
  beat: number;
}

const here = globalThis as {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
export const canListen = () => !!(here.SpeechRecognition ?? here.webkitSpeechRecognition);

/** Time to notice a mistake and tap the words before they are sent. */
export const HEARD_MS = 1300;
export const LIMITS = {
  /** A pause this long after the last word is the end of the sentence. */
  pause: 1600,
  /** Listening without a single word. Browsers give up after about 8 seconds by themselves, if they work. */
  nothing: 12_000,
  /** From "stop" to the last words. */
  ending: 2500,
  /** Opening a microphone that is allowed already. */
  opening: 6000,
  /** The browser is asking, and somebody has to read that first. */
  asking: 45_000,
  /** The old microphone has to close before a new one opens, or the browser drops the new one. */
  closing: 500,
  /** How often it listens again after hearing a voice and no words. */
  again: 2,
};

const ELSEWHERE = 'Open this page in Chrome, Edge or Safari, or type instead.';
const PROBLEMS: Record<string, [text: string, elsewhere?: boolean]> = {
  'cannot-listen': [`This browser can't listen. ${ELSEWHERE}`, true],
  'not-secure': ['The microphone only works on an https address. You can type instead.'],
  'not-allowed': [
    'The microphone is blocked for this page. Allow it from the icon beside the web address, then try again.',
  ],
  'blocked-by-window': [`This window can't use the microphone. ${ELSEWHERE}`, true],
  'blocked-by-system': [
    'Your device keeps the microphone from this browser. Allow it in the privacy settings of your device, then try again.',
  ],
  'service-not-allowed': [
    `Speech is switched off in this browser. On an iPhone, turn on Dictation in the keyboard settings. Otherwise: ${ELSEWHERE}`,
    true,
  ],
  'audio-capture': ['No microphone was found. Plug one in or type instead.'],
  network: [`This browser can't reach a speech service. ${ELSEWHERE}`, true],
  offline: ["You're offline, and speech needs a connection. Try again when you're back."],
  'no-speech': [
    'No voice reached me. Your browser listens to its default microphone, so check that the right one is chosen and not muted.',
  ],
  'no-words': ["I heard a voice but couldn't make out the words. Try again a little closer, or type instead."],
  'language-not-supported': ['Your browser does not know this language. Try the other one.'],
  stuck: [`The speech service of this browser doesn't answer. Try again. If that doesn't help: ${ELSEWHERE}`, true],
  dropped: ['Something else took the microphone. Close other tabs or calls that use it, then try again.'],
};
/** Chat apps and desktop apps show pages in a window of their own. It looks like a browser, but there is no way to allow a microphone. */
const IN_AN_APP = /Electron|Claude\/|; wv\)|FBA[NV]|Instagram|Line\/|Snapchat|LinkedInApp/;

let state: VoiceState = {
  phase: 'idle',
  words: '',
  language: globalThis.localStorage?.getItem('twiggy-voice') === 'hi-IN' ? 'hi-IN' : 'en-IN',
  problem: '',
  elsewhere: false,
  hearing: false,
  beat: 0,
};
interface Session {
  r?: Recognition;
  tries: number;
  heardVoice: boolean;
  error?: string;
  /** One clock at a time: opening, silence, a pause, or the wait for an end that may never come. */
  clock?: ReturnType<typeof setTimeout>;
}
let active: Session | undefined,
  closing: Promise<void> | undefined,
  timer: ReturnType<typeof setTimeout> | undefined,
  send: (text: string) => void = () => {},
  talking = 0,
  /** Chrome forgets a sentence nobody holds on to, and then never says that it was finished. */
  spoken: SpeechSynthesisUtterance | undefined;
const listeners = new Set<() => void>();
const set = (patch: Partial<VoiceState>) => {
  state = { ...state, ...patch };
  listeners.forEach(l => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const voiceState = () => state;
export const useVoice = () => useSyncExternalStore(subscribe, voiceState);

/** Phones give every new guess as a piece of its own: "two", "two masala", "two masala dosas". */
export function wordsOf(results: Heard['results']): string {
  let all = '';
  for (const { 0: best } of Array.from(results)) {
    const piece = (best?.transcript ?? '').replace(/\s+/g, ' ').trim();
    if (!piece) continue;
    all = piece.toLowerCase().startsWith(all.toLowerCase()) ? piece : `${all} ${piece}`;
  }
  return all;
}

const permission = async (): Promise<string | undefined> => {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
  } catch {
    return undefined; // some browsers don't tell
  }
};
const fail = (code: string) => {
  const [problem, elsewhere = false] = PROBLEMS[code] ?? PROBLEMS.stuck!;
  set({ phase: 'idle', words: '', hearing: false, problem, elsewhere });
};
/** "Not allowed" can be the page, the window it is in, or the computer. Each has its own way out. */
async function blocked() {
  if (IN_AN_APP.test(navigator.userAgent)) return fail('blocked-by-window');
  fail('not-allowed');
  const shown = state.problem;
  if ((await permission()) === 'granted' && state.problem === shown) fail('blocked-by-system');
}

function arm(session: Session, ms: number, then: () => void) {
  clearTimeout(session.clock);
  session.clock = setTimeout(() => {
    if (active === session) then();
  }, ms);
}
/** Asks for the last words, and goes on without the browser if it never answers. */
function stop(session: Session, error?: string) {
  session.tries = LIMITS.again; // this is the end, so it doesn't listen again
  arm(session, LIMITS.ending, () => {
    session.error ??= error;
    ended(session);
  });
  try {
    session.r?.stop();
  } catch {
    // it had stopped already
  }
}
function open(session: Session) {
  const Recognizer = here.SpeechRecognition ?? here.webkitSpeechRecognition,
    r = new Recognizer!(),
    mine = () => active === session && session.r === r;
  session.r = r;
  session.error = undefined;
  Object.assign(r, {
    lang: state.language,
    // A computer may wait through a pause in the middle of a sentence. Phones repeat themselves when asked to do that.
    continuous: !/Android|iPhone|iPad|Mobile/.test(navigator.userAgent),
    interimResults: true,
    maxAlternatives: 1,
  });
  r.onstart = () => {
    if (!mine()) return;
    set({ phase: 'listening' });
    arm(session, LIMITS.nothing, () => stop(session, session.heardVoice ? 'no-words' : 'stuck'));
  };
  r.onspeechstart = () => {
    if (!mine()) return;
    session.heardVoice = true;
    set({ hearing: true });
  };
  r.onresult = e => {
    if (!mine()) return;
    const words = wordsOf(e.results);
    // The last answer is sometimes empty, although words came before it.
    if (!words) return;
    session.heardVoice = true;
    if (words !== state.words)
      set({ phase: 'listening', words, hearing: true, problem: '', elsewhere: false, beat: state.beat + 1 });
    arm(session, LIMITS.pause, () => stop(session));
  };
  r.onerror = e => {
    if (mine()) session.error = e.error;
  };
  r.onend = () => {
    if (!mine()) return;
    session.r = undefined; // it has closed, so the next one doesn't have to wait for it
    ended(session);
  };
  void permission().then(allowed => {
    if (mine() && state.phase === 'opening')
      arm(session, allowed === 'granted' ? LIMITS.opening : LIMITS.asking, () => {
        session.error = 'stuck';
        ended(session);
      });
  });
  try {
    r.start();
  } catch {
    session.error = 'aborted';
    ended(session);
  }
}
/** The browser stopped listening, or was given up on. */
function ended(session: Session) {
  clearTimeout(session.clock);
  const { r, error } = session;
  session.r = undefined;
  if (state.words) {
    active = undefined;
    hangUp(r);
    set({ phase: 'heard', hearing: false, problem: '', elsewhere: false });
    timer = setTimeout(voice.sendNow, HEARD_MS);
    return;
  }
  // It ended without words, and nothing that lasts is in the way. Listening again is what the person would do.
  const quiet = !error || error === 'aborted' || (error === 'no-speech' && session.heardVoice);
  if (quiet && session.tries < LIMITS.again) {
    session.tries++;
    if (session.heardVoice) set({ hearing: false, problem: "I didn't catch that. Please say it again." });
    arm(session, 250, () => open(session));
    return;
  }
  active = undefined;
  hangUp(r);
  if (error === 'not-allowed') return void blocked();
  if (error === 'network' && !navigator.onLine) return fail('offline');
  if (error === 'aborted') return fail('dropped');
  fail(quiet ? (session.heardVoice ? 'no-words' : 'no-speech') : error!);
}
/** Lets go of a microphone, and remembers that it is still closing. */
function hangUp(r: Recognition | undefined) {
  if (!r) return;
  const mine = new Promise<void>(done => {
    r.onend = () => done();
    setTimeout(done, LIMITS.closing);
  }).then(() => {
    if (closing === mine) closing = undefined;
  });
  closing = mine;
  try {
    r.abort();
  } catch {
    // it had closed already
  }
}

export const voice = {
  /** Starts listening. `onSend` gets the words once the person has finished and not changed their mind. */
  listen(onSend: (text: string) => void) {
    voice.quiet();
    if (!canListen()) return fail('cannot-listen');
    if (globalThis.isSecureContext === false) return fail('not-secure');
    const session: Session = { tries: 0, heardVoice: false };
    active = session;
    send = onSend;
    set({ phase: 'opening', words: '', problem: '', elsewhere: false, hearing: false });
    // At once if possible: Safari only opens a microphone in the moment of the tap.
    if (!closing) return open(session);
    void closing.then(() => {
      if (active === session) open(session);
    });
  },
  /** "That's all": stop listening and use what was heard. */
  finish() {
    if (active) stop(active);
  },
  sendNow() {
    clearTimeout(timer);
    const words = state.words;
    set({ phase: 'idle', words: '' });
    if (words) send(words);
  },
  /** Stops everything and gives back what was heard, so it can be edited by hand. */
  quiet(): string {
    clearTimeout(timer);
    talking++;
    const words = state.words,
      old = active;
    active = undefined;
    clearTimeout(old?.clock);
    hangUp(old?.r);
    globalThis.speechSynthesis?.cancel();
    if (state.phase !== 'idle' || state.words || state.problem)
      set({ phase: 'idle', words: '', problem: '', elsewhere: false, hearing: false });
    return words;
  },
  language(language: Language) {
    globalThis.localStorage?.setItem('twiggy-voice', language);
    const again = state.phase === 'listening' || state.phase === 'opening';
    set({ language });
    if (again) voice.listen(send);
  },
  /** Reads a reply aloud, then calls `after`. */
  say(text: string, after: () => void = () => {}) {
    const synth = globalThis.speechSynthesis,
      mine = ++talking;
    if (!synth || !text) return after();
    synth.cancel();
    const hindi = /[\u0900-\u097f]/.test(text),
      lang = hindi ? 'hi-IN' : 'en-IN',
      voices = synth.getVoices();
    const u = new SpeechSynthesisUtterance(
      text.replace(/₹\s?([\d,]+)/g, hindi ? '$1 रुपये' : '$1 rupees').replace(/[*_`]/g, ''),
    );
    spoken = u;
    u.lang = lang;
    u.rate = 1.03;
    u.voice =
      voices.find(v => v.lang.replace('_', '-') === lang) ??
      voices.find(v => v.lang.startsWith(hindi ? 'hi' : 'en')) ??
      null;
    // Some browsers never say that they have finished. Nobody speaks slower than this.
    const late = setTimeout(() => done(), 5000 + u.text.length * 130);
    const done = () => {
      clearTimeout(late);
      if (spoken === u) spoken = undefined;
      if (mine !== talking) return;
      talking++;
      synth.cancel();
      set({ phase: 'idle' });
      after();
    };
    u.onend = u.onerror = done;
    set({ phase: 'speaking' });
    synth.speak(u);
  },
};
