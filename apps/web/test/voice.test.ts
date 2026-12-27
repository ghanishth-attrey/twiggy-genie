import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

/**
 * There is no real microphone or speech service here. Each test plays one kind of browser and checks what the person
 * sees.
 * It always has to end with words or with a helpful sentence, and never in silence.
 */
type Script = (r: Fake) => void;
let script: Script[] = [],
  made: Fake[] = [],
  allowed: string | undefined;
class Fake {
  lang = '';
  continuous = false;
  onstart?: () => void;
  onspeechstart?: () => void;
  onresult?: (e: unknown) => void;
  onerror?: (e: { error: string }) => void;
  onend?: () => void;
  did: string[] = [];
  /** What this browser does when it is told to stop. A dead one does nothing. */
  onStop: () => void = () => this.onend?.();
  constructor() {
    made.push(this);
  }
  start() {
    this.did.push('start');
    (script.shift() ?? (() => {}))(this);
  }
  stop() {
    this.did.push('stop');
    this.onStop();
  }
  abort() {
    this.did.push('abort');
  }
  says(...pieces: string[]) {
    this.onresult?.({ results: pieces.map(transcript => Object.assign([{ transcript }], { isFinal: false })) });
  }
  fails(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}
const browser = (agent: string, more: object = {}) =>
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: agent,
      onLine: true,
      permissions: { query: async () => (allowed ? { state: allowed } : Promise.reject(new TypeError())) },
      ...more,
    },
  });
const CHROME = 'Mozilla/5.0 (Windows NT 10.0) Chrome/159.0 Safari/537.36';
const saved = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) },
});
const { canListen, HEARD_MS, LIMITS, voice, voiceState, wordsOf } = await import('../src/voice.ts');
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const pass = async (ms: number) => {
  await settle();
  mock.timers.tick(ms);
  await settle();
};
let sent: string[] = [];
const listen = async (...what: Script[]) => {
  script = what;
  voice.listen(text => sent.push(text));
  await settle();
};
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  Object.assign(globalThis, { SpeechRecognition: Fake, isSecureContext: true });
  browser(CHROME);
  allowed = 'granted';
  sent = [];
  made = [];
});
afterEach(async () => {
  voice.quiet();
  await pass(LIMITS.closing);
  mock.timers.reset();
});
/** Nothing is running any more and there is a message to read. */
const told = (what: RegExp, elsewhere = false) => {
  const s = voiceState();
  assert.equal(s.phase, 'idle');
  assert.match(s.problem, what);
  assert.equal(s.elsewhere, elsewhere);
  assert.deepEqual(sent, []);
};

test('a sentence with a pause in it is one sentence, and is sent after the person stops', async () => {
  await listen(r => r.onstart!());
  const [r] = made;
  assert.equal(voiceState().phase, 'listening');
  r!.onspeechstart!();
  assert.equal(voiceState().hearing, true, 'the page shows that a voice arrives, before there are words');
  r!.says('two masala dosas');
  await pass(LIMITS.pause - 100);
  r!.says('two masala dosas', 'under three hundred');
  await pass(LIMITS.pause - 100);
  assert.deepEqual(r!.did, ['start'], 'still listening');
  await pass(200);
  assert.equal(voiceState().phase, 'heard');
  assert.deepEqual(sent, [], 'there is a moment to correct it');
  await pass(HEARD_MS);
  assert.deepEqual(sent, ['two masala dosas under three hundred']);
  assert.equal(voiceState().phase, 'idle');
});

test('words are used even if the browser never says that it has finished', async () => {
  await listen(r => {
    r.onStop = () => {};
    r.onstart!();
    r.says('order a dosa');
  });
  await pass(LIMITS.pause);
  await pass(LIMITS.ending);
  await pass(HEARD_MS);
  assert.deepEqual(sent, ['order a dosa']);
});

test('an empty last answer does not wipe out the words before it', async () => {
  await listen(r => {
    r.onstart!();
    r.says('order a dosa');
    r.says('');
    r.onend!();
  });
  await pass(HEARD_MS);
  assert.deepEqual(sent, ['order a dosa']);
});

test('phones repeat what they heard, and it is still said once', () => {
  const of = (...pieces: string[]) =>
    wordsOf(pieces.map(transcript => Object.assign([{ transcript }], { isFinal: true })));
  assert.equal(of('two', 'two masala', 'two masala dosas'), 'two masala dosas');
  assert.equal(of('Two masala ', ' dosas', '', 'under 300'), 'Two masala dosas under 300');
  assert.equal(of(), '');
});

test('a voice without words, which ended in silence before: it listens again and says so', async () => {
  const mumble = (r: Fake) => {
    r.onstart!();
    r.onspeechstart!();
    r.onend!();
  };
  await listen(mumble, r => r.onstart!());
  assert.match(voiceState().problem, /didn't catch that/);
  await pass(250);
  assert.equal(voiceState().phase, 'listening');
  made[1]!.says('pav bhaji');
  assert.equal(voiceState().problem, '');
  await pass(LIMITS.pause);
  await pass(HEARD_MS);
  assert.deepEqual(sent, ['pav bhaji']);

  sent = [];
  await listen(mumble, mumble, mumble);
  await pass(250);
  await pass(250);
  told(/couldn't make out the words/);
  assert.equal(made.length, 5, 'and it does not go on for ever');
});

test('nothing reached the microphone: says to check which one is used', async () => {
  await listen(r => {
    r.onstart!();
    r.fails('no-speech');
  });
  told(/default microphone/);
});

test('a browser that never starts, never answers or never ends is given up on', async () => {
  await listen(() => {});
  await pass(LIMITS.opening);
  told(/doesn't answer/, true);

  await listen(r => {
    r.onStop = () => {};
    r.onstart!();
  });
  await pass(LIMITS.closing);
  await pass(LIMITS.nothing);
  await pass(LIMITS.ending);
  told(/doesn't answer/, true);
});

test('while the browser is still asking for permission, nobody is hurried', async () => {
  allowed = 'prompt';
  await listen(() => {});
  await pass(LIMITS.opening * 3);
  assert.equal(voiceState().phase, 'opening');
  made[0]!.onstart!();
  assert.equal(voiceState().phase, 'listening');
});

test('every refusal has its own way out', async () => {
  const refuse = (error: string) => listen(r => r.fails(error));
  allowed = 'denied';
  await refuse('not-allowed');
  told(/icon beside the web address/);
  allowed = 'granted';
  await refuse('not-allowed');
  told(/privacy settings of your device/);
  await refuse('network');
  told(/can't reach a speech service/, true);
  await refuse('service-not-allowed');
  told(/Dictation/, true);
  await refuse('audio-capture');
  told(/No microphone was found/);
  await refuse('language-not-supported');
  told(/Try the other one/);
  await refuse('something-new');
  told(/doesn't answer/, true);
  browser(CHROME, { onLine: false });
  await refuse('network');
  told(/You're offline/);
  for (const app of [
    'Claude/20.3 Chrome/156.0 Electron/40',
    'Android 16; wv) Chrome/159.0 Mobile',
    'Instagram 400.0',
  ]) {
    browser(app);
    allowed = 'denied';
    await refuse('not-allowed');
    told(/^This window can't use the microphone/, true);
  }
});

test('a browser that cannot listen says so when asked', async () => {
  Object.assign(globalThis, { SpeechRecognition: undefined });
  assert.equal(canListen(), false);
  await listen();
  told(/can't listen.*Chrome, Edge or Safari/, true);
  Object.assign(globalThis, { SpeechRecognition: Fake, isSecureContext: false });
  await listen();
  told(/https/);
});

test('a new microphone waits until the old one has closed, or the browser would drop it', async () => {
  await listen(r => r.onstart!());
  voice.language('hi-IN');
  await settle();
  assert.equal(made.length, 1, 'the first one is still closing');
  assert.deepEqual(made[0]!.did, ['start', 'abort']);
  made[0]!.onend!();
  await settle();
  assert.equal(made.length, 2);
  assert.equal(made[1]!.lang, 'hi-IN');
  voice.language('en-IN');
  await pass(LIMITS.closing);
  assert.equal(made.length, 3, 'and not for ever, if the old one never says so');
});

test('a microphone that was taken away is tried again, then explained', async () => {
  const taken = (r: Fake) => r.fails('aborted');
  await listen(taken, r => r.onstart!());
  await pass(250);
  assert.equal(voiceState().phase, 'listening');
  await listen(taken, taken, taken);
  await pass(LIMITS.closing);
  await pass(250);
  await pass(250);
  told(/took the microphone/);
});

test('what an old microphone still says is ignored', async () => {
  await listen(r => r.onstart!());
  const old = made[0]!;
  voice.quiet();
  old.says('order everything');
  await pass(LIMITS.pause + LIMITS.closing + HEARD_MS);
  assert.deepEqual([voiceState().phase, voiceState().words, sent], ['idle', '', []]);
});

test('phones are not asked to wait through pauses, computers are', async () => {
  await listen();
  browser('Mozilla/5.0 (Linux; Android 16) Chrome/159.0 Mobile Safari/537.36');
  await listen();
  await pass(LIMITS.closing);
  assert.deepEqual(
    made.map(r => r.continuous),
    [true, false],
  );
});

test('a reply read aloud is over even if the browser never says so', async () => {
  let after = 0;
  class Utterance {
    onend?: () => void;
    text: string;
    constructor(text: string) {
      this.text = text;
    }
  }
  const spoken: Utterance[] = [];
  Object.assign(globalThis, {
    SpeechSynthesisUtterance: Utterance,
    speechSynthesis: { cancel() {}, getVoices: () => [], speak: (u: Utterance) => spoken.push(u) },
  });
  voice.say('Shall I place it for ₹272?', () => after++);
  assert.equal(voiceState().phase, 'speaking');
  assert.equal(spoken[0]!.text, 'Shall I place it for 272 rupees?');
  await pass(20_000);
  assert.deepEqual([voiceState().phase, after], ['idle', 1]);
  spoken[0]!.onend!();
  assert.equal(after, 1, 'once, even if the browser says it after all');
  voice.say('Done!', () => after++);
  spoken[1]!.onend!();
  await pass(20_000);
  assert.equal(after, 2);
  Object.assign(globalThis, { speechSynthesis: undefined });
});
