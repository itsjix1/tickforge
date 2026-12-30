import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Side } from '@tickforge/client';
import { useText } from '../i18n/language.tsx';
import { prefersReducedMotion, useIsOnline } from '../lib/hooks.ts';
import { DirectionIcon } from './icons.tsx';

/** Numbers and prices read from left to right in every language. */
export function Num({
  children,
  className = '',
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <bdi dir="ltr" className={`num ${className}`}>
      {children}
    </bdi>
  );
}

const TRANSITION_MS = 320;

/** Moves to a new amount instead of jumping there. The last frame is exact. */
export function MovingNumber({
  value,
  format,
}: {
  readonly value: bigint;
  readonly format: (value: bigint) => string;
}) {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(value);

  useLayoutEffect(() => {
    const element = ref.current;
    const start = shown.current;
    if (element === null) {
      return;
    }
    const show = (next: bigint) => {
      shown.current = next;
      element.textContent = format(next);
    };
    if (start === value || prefersReducedMotion()) {
      show(value);
      return;
    }
    const startedAt = performance.now();
    let frame = requestAnimationFrame(function step(now: number) {
      const progress = Math.min(1, Math.max(0, now - startedAt) / TRANSITION_MS);
      const eased = BigInt(Math.round((1 - (1 - progress) ** 3) * 1_000));
      show(progress === 1 ? value : start + ((value - start) * eased) / 1_000n);
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [value, format]);

  return <bdi dir="ltr" className="num" ref={ref} />;
}

export function SideLabel({ side, children }: { readonly side: Side; readonly children: ReactNode }) {
  return (
    <span className={`side side-${side}`}>
      <DirectionIcon isUp={side === 'buy'} />
      {children}
    </span>
  );
}

export interface Option<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** Longer name for assistive technology. */
  readonly name?: string;
  readonly className?: string;
}

/** A pill-shaped choice made of radio buttons, so that arrow keys work. */
export function Segmented<Value extends string>({
  legend,
  options,
  value,
  onChange,
  disabled = false,
  className = '',
}: {
  readonly legend: string;
  readonly options: readonly Option<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={`segmented ${className}`} disabled={disabled}>
      <legend className="visually-hidden">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className={`segment ${option.className ?? ''}`}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => {
              onChange(option.value);
            }}
            {...(option.name !== undefined && { 'aria-label': option.name })}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export interface Tab<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly count?: number;
}

/** Pill-shaped tabs. The panel needs `tabPanelProps` with the same prefix. */
export function Tabs<Id extends string>({
  label,
  prefix,
  tabs,
  selected,
  onSelect,
}: {
  readonly label: string;
  readonly prefix: string;
  readonly tabs: readonly Tab<Id>[];
  readonly selected: Id;
  readonly onSelect: (id: Id) => void;
}) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const isRtl = document.documentElement.dir === 'rtl';
    const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
    const back = isRtl ? 'ArrowRight' : 'ArrowLeft';
    const current = tabs.findIndex((tab) => tab.id === selected);
    const target = {
      [forward]: (current + 1) % tabs.length,
      [back]: (current - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    const tab = target === undefined ? undefined : tabs[target];
    if (tab !== undefined) {
      event.preventDefault();
      onSelect(tab.id);
      document.getElementById(`${prefix}-tab-${tab.id}`)?.focus();
    }
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={move}>
      {tabs.map(({ id, label: name, count }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`${prefix}-tab-${id}`}
          aria-selected={id === selected}
          aria-controls={`${prefix}-panel`}
          tabIndex={id === selected ? 0 : -1}
          onClick={() => {
            onSelect(id);
          }}
        >
          {name}
          {count !== undefined && count > 0 && (
            <>
              {' '}
              <Num className="tab-count">{count}</Num>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

export const tabPanelProps = (prefix: string, selected: string) => ({
  role: 'tabpanel',
  id: `${prefix}-panel`,
  'aria-labelledby': `${prefix}-tab-${selected}`,
});

/** Without a network nothing is on its way, so that nothing may look like it. */
export function Loading({ children }: { readonly children: ReactNode }) {
  const { unavailable } = useText().status;
  if (!useIsOnline()) {
    return <Empty>{unavailable}</Empty>;
  }
  return (
    <p className="state" role="status">
      <span className="spinner" aria-hidden="true" />
      {children}
    </p>
  );
}

export function Empty({ children }: { readonly children: ReactNode }) {
  return <p className="state">{children}</p>;
}

export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly tone: 'info' | 'error';
}

const NOTICE_MS = 7_000;

/** Short messages about events. Everything they say is also visible elsewhere. */
export function Notices({
  notices,
  onDismiss,
  children,
}: {
  readonly notices: readonly Notice[];
  /** Shown before the messages, and stays until it goes away by itself. */
  readonly children?: ReactNode;
  readonly onDismiss: (id: number) => void;
}) {
  const text = useText();
  const oldest = notices[0]?.id;
  useEffect(() => {
    if (oldest === undefined) {
      return;
    }
    const timer = setTimeout(() => {
      onDismiss(oldest);
    }, NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [oldest, onDismiss]);
  return (
    <div className="notices" role="status" aria-live="polite">
      {children}
      {notices.map((notice) => (
        <div key={notice.id} className={`notice notice-${notice.tone}`}>
          <span>{notice.text}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              onDismiss(notice.id);
            }}
          >
            {text.dismiss}
          </button>
        </div>
      ))}
    </div>
  );
}
