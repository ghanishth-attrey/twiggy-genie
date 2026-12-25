import { useSyncExternalStore } from 'react';

/**
 * Speech in and speech out, using what the browser already has. Nothing is recorded or sent to our server:
 * the browser turns speech into text, and that text is sent like anything typed.
 */
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
export type Phase = 'idle' | 'opening' | 'listening' | 'heard' | 'speaking';
export type Language = 'en-IN' | 'hi-IN';
export interface VoiceState {
  phase: Phase;
  words: string;
  language: Language;
  problem: string /** Goes up with every new word, so the bar can move with your voice. */;
  beat: number;
}

const Speech = globalThis as {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const make = () => {
  const C = Speech.SpeechRecognition ?? Speech.webkitSpeechRecognition;
  return C ? new C() : undefined;
};
export const canListen = () => !!(Speech.SpeechRecognition ?? Speech.webkitSpeechRecognition);
/** Time to notice a mistake and tap the words before they are sent. */
export const HEARD_MS = 1300;

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it from the icon beside the web address, then try again.',
  'service-not-allowed': 'This browser does not allow speech. You can type instead.',
  'audio-capture': 'No microphone was found. You can type instead.',
  network: 'Your browser could not reach its speech service. You can type instead.',
  'no-speech': "I didn't hear anything. Tap the microphone and try again.",
  'language-not-supported': 'Your browser does not know this language. Try the other one.',
};

let state: VoiceState = {
  phase: 'idle',
  words: '',
  language: localStorage.getItem('twiggy-voice') === 'hi-IN' ? 'hi-IN' : 'en-IN',
  problem: '',
  beat: 0,
};
let active: Recognition | undefined,
  timer = 0,
  send: (text: string) => void = () => {},
  talking = 0;
const listeners = new Set<() => void>();
const set = (patch: Partial<VoiceState>) => {
  state = { ...state, ...patch };
  listeners.forEach(l => l());
};
export const useVoice = () =>
  useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

export const voice = {
  /** Starts listening. `onSend` gets the words once the person has finished and not changed their mind. */
  listen(onSend: (text: string) => void) {
    voice.quiet();
    const r = make();
    if (!r) return set({ problem: 'This browser cannot listen. Chrome, Edge and Safari can.' });
    active = r;
    send = onSend;
    Object.assign(r, { lang: state.language, continuous: false, interimResults: true, maxAlternatives: 1 });
    r.onstart = () => {
      if (active === r) set({ phase: 'listening' });
    };
    r.onresult = e => {
      if (active === r)
        set({
          phase: 'listening',
          words: Array.from(e.results, x => x[0]!.transcript)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim(),
          beat: state.beat + 1,
        });
    };
    r.onerror = e => {
      if (active === r && e.error !== 'aborted')
        set({ problem: PROBLEMS[e.error] ?? 'I lost the microphone. Please try again.' });
    };
    r.onend = () => {
      if (active !== r) return;
      active = undefined;
      if (!state.words) return set({ phase: 'idle' });
      set({ phase: 'heard', problem: '' });
      timer = window.setTimeout(voice.sendNow, HEARD_MS);
    };
    set({ phase: 'opening', words: '', problem: '' });
    try {
      r.start();
    } catch {
      active = undefined;
      set({ phase: 'idle', problem: 'I lost the microphone. Please try again.' });
    }
  },
  /** "That's all": stop listening and use what was heard. */
  finish() {
    active?.stop();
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
    old?.abort();
    globalThis.speechSynthesis?.cancel();
    if (state.phase !== 'idle' || state.words || state.problem) set({ phase: 'idle', words: '', problem: '' });
    return words;
  },
  language(language: Language) {
    localStorage.setItem('twiggy-voice', language);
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
    u.lang = lang;
    u.rate = 1.03;
    u.voice =
      voices.find(v => v.lang.replace('_', '-') === lang) ??
      voices.find(v => v.lang.startsWith(hindi ? 'hi' : 'en')) ??
      null;
    u.onend = u.onerror = () => {
      if (mine !== talking) return;
      set({ phase: 'idle' });
      after();
    };
    set({ phase: 'speaking' });
    synth.speak(u);
  },
};
