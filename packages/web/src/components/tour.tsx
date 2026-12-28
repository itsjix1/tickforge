import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useText } from '../i18n/language.tsx';
import { useIsCompact } from '../lib/hooks.ts';

export const TOUR_STEPS = ['chart', 'book', 'order', 'orders'] as const;
export type TourStep = (typeof TOUR_STEPS)[number];

const GAP = 16;

/** Next to the target on the side with more room, and always inside the window. */
function placeNextTo(target: DOMRect, width: number, height: number): CSSProperties {
  const fitsBefore = target.left - GAP - width >= GAP;
  const fitsAfter = target.right + GAP + width <= innerWidth - GAP;
  const left = fitsBefore
    ? target.left - GAP - width
    : fitsAfter
      ? target.right + GAP
      : (innerWidth - width) / 2;
  const top = Math.min(Math.max(target.top, GAP), innerHeight - height - GAP);
  return { left, top };
}

/** Explains the trading screen. The page stays usable, and Escape ends the tour. */
export function Tour({
  step,
  onStep,
  onEnd,
}: {
  readonly step: TourStep;
  readonly onStep: (step: TourStep) => void;
  readonly onEnd: () => void;
}) {
  const text = useText().tour;
  const isCompact = useIsCompact();
  const card = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [position, setPosition] = useState<CSSProperties>({});
  const index = TOUR_STEPS.indexOf(step);
  const previous = TOUR_STEPS[index - 1];
  const next = TOUR_STEPS[index + 1];

  useLayoutEffect(() => {
    const target = document.querySelector(`[data-tour="${step}"]`);
    if (target === null) {
      return;
    }
    target.setAttribute('data-highlighted', '');
    target.scrollIntoView({ block: isCompact ? 'start' : 'nearest' });
    const place = () => {
      if (isCompact || card.current === null) {
        setPosition({});
      } else {
        const { width, height } = card.current.getBoundingClientRect();
        setPosition(placeNextTo(target.getBoundingClientRect(), width, height));
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true });
    return () => {
      target.removeAttribute('data-highlighted');
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
    };
  }, [step, isCompact]);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onEnd();
      }
    };
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('keydown', close);
    };
  }, [onEnd]);

  return (
    <div className="tour" role="dialog" aria-label={text.label} ref={card} style={position}>
      <p className="tour-step">{text.step(index + 1, TOUR_STEPS.length)}</p>
      <h2 ref={heading} tabIndex={-1}>
        {text.steps[step].heading}
      </h2>
      <p>{text.steps[step].text}</p>
      <div className="tour-actions">
        {next !== undefined && (
          <button type="button" className="link-button" onClick={onEnd}>
            {text.skip}
          </button>
        )}
        <span className="spacer" />
        {previous !== undefined && (
          <button
            type="button"
            className="small-button"
            onClick={() => {
              onStep(previous);
            }}
          >
            {text.back}
          </button>
        )}
        <button
          type="button"
          className="small-button small-button-primary"
          onClick={() => {
            if (next === undefined) {
              onEnd();
            } else {
              onStep(next);
            }
          }}
        >
          {next === undefined ? text.done : text.next}
        </button>
      </div>
    </div>
  );
}
