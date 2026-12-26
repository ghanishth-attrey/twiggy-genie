import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { bowlMarkup } from './bowls.ts';
import { ALLERGENS, CITIES, DIETS, inr, phone, still } from './format.ts';
import { copy, set } from './store.ts';
import type { Profile } from './types.ts';

/** Every dish is drawn, looking straight down into a steel katori. */
export function Bowl({ dish, className = 'bowl' }: { dish: string; className?: string }) {
  const id = useId(),
    html = useMemo(() => ({ __html: bowlMarkup(dish, id) }), [dish, id]);
  // biome-ignore lint/security/noDangerouslySetInnerHtml: our own drawing. A dish name only picks which one
  return <svg className={className} viewBox="0 0 100 104" aria-hidden="true" dangerouslySetInnerHTML={html} />;
}
export const Mark = ({ type }: { type: string }) => (
  <span
    className={type === 'veg' ? 'veg' : type === 'egg' ? 'nv egg' : 'nv'}
    role="img"
    aria-label={type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian'}
  />
);

/** Sends a copy of the drawing in an arc to the tiffin, or to the bar that stands for it on a phone. */
export function fly(from: Element | null | undefined) {
  const to = document.querySelector(phone() ? '.peek' : '#tiers');
  if (still() || !from || !to) return;
  const a = from.getBoundingClientRect(),
    b = to.getBoundingClientRect(),
    copy = from.cloneNode(true) as SVGElement;
  copy.classList.add('fly');
  Object.assign(copy.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px` });
  document.body.append(copy);
  const x = b.left + b.width / 2 - a.left - a.width / 2,
    y = b.top - a.top - a.height / 2;
  copy.animate(
    [
      { transform: 'none' },
      { transform: `translate(${x * 0.55}px,${Math.min(y, 0) - 110}px) scale(1.05) rotate(70deg)`, offset: 0.5 },
      { transform: `translate(${x}px,${y}px) scale(.45) rotate(170deg)` },
    ],
    { duration: 560, easing: 'cubic-bezier(.45,.05,.55,.95)', fill: 'forwards' },
  );
  setTimeout(() => copy.remove(), 560);
}

/** A password that can be looked at. */
export function Secret({ id, label, fresh }: { id: string; label: string; fresh?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <label className="line" htmlFor={id}>
        {label}
      </label>
      <div className="secret">
        <input
          id={id}
          name="password"
          type={shown ? 'text' : 'password'}
          className="field"
          autoComplete={fresh ? 'new-password' : 'current-password'}
          minLength={fresh ? 10 : 1}
          maxLength={200}
          required
        />
        <button type="button" aria-pressed={shown} onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
          <span className="sr"> password</span>
        </button>
      </div>
      {fresh && <p className="hint">At least 10 characters.</p>}
    </>
  );
}

export function Sheet({
  title,
  children,
  wide,
  back,
}: {
  title: string;
  children: ReactNode;
  wide?: boolean;
  /** Opened from the profile, so it can go back there. */
  back?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click beside the sheet closes it, and Escape already does the same
    <dialog
      ref={ref}
      className={wide ? 'sheet wide' : 'sheet'}
      aria-labelledby={id}
      onClose={() => set({ dialog: null, menu: null })}
      onClick={e => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="inner">
        <header>
          <h2 id={id}>{title}</h2>
          {back && (
            <button type="button" className="quiet" onClick={() => set({ dialog: 'profile' })}>
              Back
            </button>
          )}
          <button type="button" className="quiet" onClick={() => ref.current?.close()}>
            Close
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const Option = ({
  type,
  name,
  value,
  label,
  on,
  onChange,
}: {
  type: 'radio' | 'checkbox';
  name: string;
  value: string;
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) => (
  <label>
    <input type={type} name={name} value={value} checked={on} onChange={e => onChange(e.target.checked)} />
    <span>{label}</span>
  </label>
);

export interface Rules {
  diet: string;
  allergens: string[];
  other: string;
  city: string;
  budget: number;
  address?: string;
}
export const rulesFrom = (p: Profile): Rules => ({
  diet: p.diet,
  allergens: [...p.allergens],
  other: p.unverifiedAllergens.join(', '),
  city: p.city,
  budget: p.budget ?? 500,
  address: p.address,
});
export const toProfile = (r: Rules) => ({
  diet: r.diet,
  allergens: [
    ...r.allergens,
    ...r.other
      .split(',')
      .map(x => x.trim())
      .filter(Boolean),
  ],
  city: r.city,
  budget: r.budget,
  ...(r.address && { address: r.address }),
});

/** Shared by the first screen, the rules sheet and the page friends see. */
export function RulesFields({
  rules,
  onChange,
  parts = ['diet', 'allergens', 'city', 'address', 'budget'],
  guest,
}: {
  rules: Rules;
  onChange: (r: Rules) => void;
  parts?: string[];
  /** Someone looking around may leave the address out. An account needs one. */
  guest?: boolean;
}) {
  const id = useId();
  return (
    <>
      {parts.includes('diet') && (
        <fieldset>
          <legend>What you eat</legend>
          <div className="opts">
            {Object.entries(DIETS).map(([k, l]) => (
              <Option
                key={k}
                type="radio"
                name={`${id}diet`}
                value={k}
                label={l}
                on={rules.diet === k}
                onChange={() => onChange({ ...rules, diet: k })}
              />
            ))}
          </div>
        </fieldset>
      )}
      {parts.includes('allergens') && (
        <fieldset>
          <legend>Never include</legend>
          <div className="opts">
            {Object.entries(ALLERGENS).map(([k, l]) => (
              <Option
                key={k}
                type="checkbox"
                name={`${id}allergen`}
                value={k}
                label={l}
                on={rules.allergens.includes(k)}
                onChange={on =>
                  onChange({ ...rules, allergens: on ? [...rules.allergens, k] : rules.allergens.filter(a => a !== k) })
                }
              />
            ))}
          </div>
          <label className="line" htmlFor={`${id}other`}>
            Anything else you must avoid
          </label>
          <input
            id={`${id}other`}
            className="field"
            value={rules.other}
            maxLength={120}
            placeholder="Sesame, mustard"
            autoComplete="off"
            onChange={e => onChange({ ...rules, other: e.target.value })}
          />
          {rules.other.trim() && (
            <p className="hint">Menus don't list these, so Genie can't check for them. It will tell you each time.</p>
          )}
        </fieldset>
      )}
      {parts.includes('city') && (
        <fieldset>
          <legend>Deliver to</legend>
          <div className="opts">
            {CITIES.map(c => (
              <Option
                key={c}
                type="radio"
                name={`${id}city`}
                value={c}
                label={c}
                on={rules.city === c}
                onChange={() => onChange({ ...rules, city: c, address: undefined })}
              />
            ))}
          </div>
        </fieldset>
      )}
      {parts.includes('address') && (
        <div>
          <label className="line" htmlFor={`${id}address`}>
            Address in {rules.city}
          </label>
          <input
            id={`${id}address`}
            className="field"
            value={rules.address ?? ''}
            maxLength={200}
            placeholder="House, street, area"
            autoComplete="street-address"
            required={!guest}
            onChange={e => onChange({ ...rules, address: e.target.value })}
          />
          {guest && !rules.address?.trim() && (
            <p className="hint">Leave this empty to use the middle of {rules.city}.</p>
          )}
        </div>
      )}
      {parts.includes('budget') && (
        <fieldset>
          <legend>
            <label htmlFor={`${id}budget`}>
              Usual budget: <output>{inr(rules.budget)}</output>
            </label>
          </legend>
          <input
            id={`${id}budget`}
            type="range"
            min="100"
            max="2000"
            step="50"
            value={rules.budget}
            onChange={e => onChange({ ...rules, budget: Number(e.target.value) })}
          />
        </fieldset>
      )}
    </>
  );
}

/** Whose tiffin this is: the first letter of a name on a steel bowl. A guest's bowl is only an outline. */
export const Badge = ({ name }: { name: string }) => (
  <span className={name ? 'badge' : 'badge loose'} aria-hidden="true">
    {name ? (
      [...name][0]!.toLocaleUpperCase()
    ) : (
      <Icon d="M12 11.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.500 20.500a7.500 7.500 0 0 1 15 0" />
    )}
  </span>
);

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
/** What stopped the microphone, and the address to take along if another browser is the way out. */
export const VoiceProblem = ({ problem, elsewhere }: { problem: string; elsewhere: boolean }) =>
  problem && (
    <span className="problem">
      {problem}
      {elsewhere && (
        <>
          {' '}
          <button type="button" className="link" onClick={() => void copy(location.href, 'The address')}>
            Copy the address
          </button>
        </>
      )}
    </span>
  );
export const Send = () => <Icon d="M4 12h15M13 5.5 19.5 12 13 18.500" />;
export const Mic = () => (
  <Icon d="M12 3.200a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3ZM5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21" />
);
export const Stop = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <rect x="6.500" y="6.500" width="11" height="11" rx="2" fill="currentColor" />
  </svg>
);
