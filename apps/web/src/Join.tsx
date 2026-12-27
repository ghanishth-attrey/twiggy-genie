import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, Refused } from './api.ts';
import { count, HEAT, inr, toYou } from './format.ts';
import { openLine } from './live.ts';
import { Bowl, Mark, type Rules, RulesFields } from './parts.tsx';
import { People } from './Sheets.tsx';
import { toast } from './store.ts';
import type { Group, GuestPage } from './types.ts';

/** What a friend sees after opening the link. No account, their own rules and the menu of one kitchen. */
const NOW: Record<string, string> = {
  PLACED: 'Ordered',
  ACCEPTED: 'The kitchen accepted it',
  PREPARING: 'Cooking now',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
export function Join({ code }: { code: string }) {
  const [page, setPage] = useState<GuestPage>(),
    [problem, setProblem] = useState(''),
    path = `/join/${encodeURIComponent(code)}`;
  const [joined, setJoined] = useState(0),
    [cutOff, setCutOff] = useState(false),
    have = useRef(false),
    load = () =>
      api<GuestPage>(path).then(
        next => {
          have.current = true;
          setPage(next);
          setProblem('');
        },
        (error: Refused) => {
          // When the connection is lost, we keep showing the page they are choosing from.
          if (!have.current || error.status) setProblem(error.message);
        },
      );
  useEffect(() => {
    void load();
    const live = openLine(
      `/api${path}/live`,
      {
        group: (group: Group) => (have.current ? setPage(p => p && { ...p, group }) : void load()),
      },
      // A link that leads nowhere stays that way. After any other error it is worth trying again.
      {
        lost: setCutOff,
        refused: () =>
          api(path).then(
            () => true,
            (error: Refused) => ![400, 404, 409].includes(error.status),
          ),
      },
    );
    return live.close;
  }, [code, joined]); // after joining, the live connection starts again with your own token
  if (problem)
    return (
      <main className="talk join">
        <Top />
        <div className="log">
          <h2 className="said">{problem}</h2>
        </div>
      </main>
    );
  if (!page)
    return (
      <main className="talk join">
        <Top />
      </main>
    );
  const { group, dishes } = page,
    me = group.people.find(p => p.you),
    packed = (id: string) => me?.items.find(i => i.dish_id === id)?.quantity ?? 0;
  const change = async (dish_id: string, quantity: number) => {
    try {
      const next = await api<Group>(`${path}/items`, { method: 'PUT', body: { dish_id, quantity } });
      setPage(p => p && { ...p, group: next });
    } catch (error) {
      toast(toYou((error as Error).message));
      void load();
    }
  };
  const yes = dishes.filter(d => d.orderable),
    no = dishes.filter(d => !d.orderable);
  return (
    <main className="talk join">
      <Top />
      <div className="log">
        <h2 className="said">
          {group.order
            ? `${NOW[group.order.status]}.${group.order.minutes_left === null ? '' : ` About ${count(group.order.minutes_left, 'minute')} to go.`}`
            : group.open
              ? me
                ? `What would you like, ${me.name}?`
                : `${group.host} is ordering from ${group.restaurant_name}`
              : `${group.host} has stopped taking dishes`}
        </h2>
        {cutOff && (
          <p className="hint" role="status">
            No connection. This catches up when you are back.
          </p>
        )}
        {me && (
          <>
            <People people={group.people} />
            {group.open && <p className="hint">{group.host} orders for everyone. You can change yours until then.</p>}
          </>
        )}
        {!me && group.open && (
          <JoinForm
            host={group.host}
            hostRules={group.host_rules}
            onJoin={async body => {
              const r = await api<{ unverified: string[] }>(path, { body });
              if (r.unverified.length)
                toast(`This menu doesn't list ${r.unverified.join(' or ')}. Please ask the restaurant.`);
              setJoined(n => n + 1);
            }}
          />
        )}
        {me && group.open && (
          <>
            <ul className="menu">
              {yes.map(d => {
                const n = packed(d.dish_id);
                return (
                  <li key={d.dish_id}>
                    <Bowl dish={d.name} />
                    <div>
                      <b>{d.name}</b>
                      <small>
                        <Mark type={d.veg_type} />
                        {HEAT[d.spice_level]}, {d.rating.toFixed(1)}★
                      </small>
                    </div>
                    {n ? (
                      <span className="count">
                        <button aria-label={`One less ${d.name}`} onClick={() => void change(d.dish_id, n - 1)}>
                          −
                        </button>
                        <b>{n}</b>
                        <button aria-label={`One more ${d.name}`} onClick={() => void change(d.dish_id, n + 1)}>
                          +
                        </button>
                      </span>
                    ) : (
                      <button
                        className="pack"
                        aria-label={`Add ${d.name}, ${inr(d.price)}`}
                        onClick={() => void change(d.dish_id, 1)}
                      >
                        Add <span>{inr(d.price)}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {!yes.length && (
              <p className="reply">Nothing on this menu fits. Ask {group.host} to pick another kitchen.</p>
            )}
            {no.length > 0 && (
              <details className="tools reasons">
                <summary>{no.length} not shown because of the rules.</summary>
                <ol>
                  {no.map(d => (
                    <li key={d.dish_id}>
                      <span>
                        <b>{d.name}</b>: {toYou(d.blocked_because ?? '')}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </div>
    </main>
  );
}
const Top = () => (
  <header className="top">
    <h1>
      Twiggy <b>Genie</b>
    </h1>
  </header>
);

function JoinForm({
  host,
  hostRules,
  onJoin,
}: {
  host: string;
  hostRules: boolean;
  onJoin: (body: object) => Promise<void>;
}) {
  const [rules, setRules] = useState<Rules>({ diet: 'nonveg', allergens: [], other: '', city: '', budget: 0 }),
    [name, setName] = useState(''),
    [problem, setProblem] = useState(''),
    [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await onJoin({
        name,
        diet: rules.diet,
        allergens: [
          ...rules.allergens,
          ...rules.other
            .split(',')
            .map(x => x.trim())
            .filter(Boolean),
        ],
      });
    } catch (error) {
      setProblem(error instanceof Refused ? error.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={e => void submit(e)}>
      <p className="reply">
        Add your own dishes to the same order. No account needed.
        {hostRules && ` The food will be shared, so it also has to fit ${host}'s rules.`}
      </p>
      <label className="line" htmlFor="guest">
        Your first name
      </label>
      <input
        id="guest"
        className="field"
        value={name}
        maxLength={30}
        required
        autoComplete="given-name"
        onChange={e => setName(e.target.value)}
      />
      <RulesFields rules={rules} onChange={setRules} parts={['diet', 'allergens']} />
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <button className="go" disabled={busy}>
        See the menu
      </button>
    </form>
  );
}
