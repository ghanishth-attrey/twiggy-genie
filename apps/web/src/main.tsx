import '@fontsource-variable/anek-devanagari/index.css';
import '@fontsource-variable/anek-latin/wdth.css';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';
import { Connect, connecting } from './Connect.tsx';
import { STAGES } from './format.ts';
import { Join } from './Join.tsx';
import { Sheets } from './Sheets.tsx';
import { arrive, set, useApp } from './store.ts';
import { Talk } from './Talk.tsx';
import { Tiffin } from './Tiffin.tsx';
import { Welcome } from './Welcome.tsx';

const code = /^\/j\/([\w-]{4,20})\/?$/.exec(location.pathname)?.[1];

function App() {
  const stage = useApp(s => s.stage),
    toast = useApp(s => s.toast),
    dialog = useApp(s => s.dialog),
    order = useApp(s => s.order),
    // People switch to another tab while they wait. Then the tab itself tells how far the food is.
    title = !order
      ? ''
      : order.minutes_left !== null
        ? `${STAGES[order.status as keyof typeof STAGES]}, ${order.minutes_left} min`
        : order.status === 'DELIVERED'
          ? STAGES.DELIVERED
          : '';
  useEffect(() => {
    if (!code) document.title = `${title && `${title} · `}Twiggy Genie`;
  }, [title]);
  useEffect(() => {
    if (!code) void arrive();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) set({ tiffinUp: false });
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {code ? (
        <Join code={code} />
      ) : connecting && (stage === 'in' || stage === 'out') ? (
        <Connect signedIn={stage === 'in'} />
      ) : stage === 'in' ? (
        <>
          <Talk />
          <Tiffin />
          {dialog && <Sheets key={dialog} />}
        </>
      ) : stage === 'out' ? (
        <Welcome />
      ) : (
        <main className="talk">
          <header className="top">
            <h1>
              Twiggy <b>Genie</b>
            </h1>
          </header>
          {stage === 'unreachable' && (
            <div className="log">
              <h2 className="said">I can't reach the kitchen</h2>
              <p className="reply">Check your connection. Nothing you had is lost.</p>
              <button
                className="go narrow"
                onClick={() => {
                  set({ stage: 'loading' });
                  void arrive();
                }}
              >
                Try again
              </button>
            </div>
          )}
        </main>
      )}
      <div
        className="toast"
        role="status"
        popover="manual"
        data-on={!!toast}
        ref={el => {
          if (!el) return;
          if (toast) {
            if (el.matches(':popover-open')) el.hidePopover();
            el.showPopover();
          } else if (el.matches(':popover-open')) el.hidePopover();
        }}
      >
        {toast}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
