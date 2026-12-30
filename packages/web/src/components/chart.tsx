import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Candle, CandleInterval } from '@tickforge/client';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  TickMarkType,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useText } from '../i18n/language.tsx';
import { formatDay, formatMinute, formatQuantity, formatTicks } from '../lib/format.ts';
import { Slice, useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';
import type { CandleHistory } from '../market/candle-history.ts';
import { Empty, Loading, Num, Segmented } from './basics.tsx';

const INTERVALS: readonly CandleInterval[] = ['1m', '5m', '15m'];
/** Older candles are requested when fewer than this many are left on that side. */
const LOAD_MARGIN = 20;
/** Half the height of the pointer's price label, rounded up, in pixels. */
const LABEL_MARGIN = 10;

const COLORS = {
  card: '#1b1b1f',
  grid: '#242429',
  border: '#303038',
  text: '#a5a3b0',
  raised: '#303038',
  buy: '#7fe3b5',
  sell: '#ff8a8f',
  buyVolume: 'rgba(127, 227, 181, 0.35)',
  sellVolume: 'rgba(255, 138, 143, 0.35)',
};

const toTime = (candle: Candle) => (candle.openTime / 1_000) as UTCTimestamp;
const toBar = (candle: Candle) => ({
  time: toTime(candle),
  open: candle.open,
  high: candle.high,
  low: candle.low,
  close: candle.close,
});
const toVolume = (candle: Candle) => ({
  time: toTime(candle),
  value: candle.volume,
  color: candle.close >= candle.open ? COLORS.buyVolume : COLORS.sellVolume,
});

function createMarketChart(container: HTMLElement) {
  const chart = createChart(container, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: COLORS.card },
      textColor: COLORS.text,
      fontFamily: "'Hanken Grotesk Variable', system-ui, sans-serif",
      fontSize: 12,
      // The page shows the attribution next to the chart. The built-in logo needs
      // an inline style sheet, which the content security policy forbids.
      attributionLogo: false,
    },
    // A finger that moves up or down scrolls the page, not the chart.
    handleScroll: { vertTouchDrag: false },
    grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: COLORS.text, labelBackgroundColor: COLORS.raised },
      horzLine: { color: COLORS.text, labelBackgroundColor: COLORS.raised },
    },
    rightPriceScale: {
      borderColor: COLORS.border,
      scaleMargins: { top: 0.08, bottom: 0.24 },
      // Leaves out a price that the edge would cut off.
      entireTextOnly: true,
    },
    timeScale: {
      borderColor: COLORS.border,
      rightOffset: 4,
      barSpacing: 9,
      timeVisible: true,
      tickMarkFormatter: (time: UTCTimestamp, type: TickMarkType) =>
        type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds
          ? formatMinute(time * 1_000)
          : formatDay(time * 1_000),
    },
    localization: {
      timeFormatter: (time: UTCTimestamp) =>
        `${formatDay(time * 1_000)} ${formatMinute(time * 1_000)}`,
    },
  });
  // Rising candles are hollow, so that color is not the only difference.
  const candles = chart.addSeries(CandlestickSeries, {
    upColor: COLORS.card,
    downColor: COLORS.sell,
    borderUpColor: COLORS.buy,
    borderDownColor: COLORS.sell,
    wickUpColor: COLORS.buy,
    wickDownColor: COLORS.sell,
    priceLineColor: COLORS.text,
    priceFormat: {
      type: 'custom',
      minMove: 1,
      formatter: (ticks: number) => formatTicks(Math.round(ticks)),
    },
  });
  const volume = chart.addSeries(HistogramSeries, {
    priceScaleId: '',
    lastValueVisible: false,
    priceLineVisible: false,
    priceFormat: { type: 'volume' },
  });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  return { chart, candles, volume };
}

/** Values of the candle under the pointer, otherwise of the latest one. */
function Legend({ candle }: { readonly candle: Slice<Candle | null> }) {
  const text = useText().chart;
  const shown = useSlice(candle);
  if (shown === null) {
    return null;
  }
  const values = [
    [text.open, formatTicks(shown.open)],
    [text.high, formatTicks(shown.high)],
    [text.low, formatTicks(shown.low)],
    [text.close, formatTicks(shown.close)],
    [text.volume, formatQuantity(shown.volume)],
  ] as const;
  return (
    <dl className="chart-legend">
      {values.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <Num>{value}</Num>
          </dd>
        </div>
      ))}
    </dl>
  );
}

type Phase = 'loading' | 'empty' | 'ready';

const phaseOf = (history: CandleHistory): Phase =>
  history.candles.length > 0 ? 'ready' : history.isReady ? 'empty' : 'loading';

function ChartCanvas({
  history,
  legend,
}: {
  readonly history: CandleHistory;
  readonly legend: Slice<Candle | null>;
}) {
  const text = useText().chart;
  const container = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [phase, setPhase] = useState(() => phaseOf(history));

  useEffect(() => {
    if (container.current === null) {
      return;
    }
    const { chart, candles, volume } = createMarketChart(container.current);
    chartRef.current = chart;
    let isHovering = false;

    const showLatest = () => {
      if (!isHovering) {
        legend.set(history.candles.at(-1) ?? null);
      }
    };
    const showAll = () => {
      candles.setData(history.candles.map(toBar));
      volume.setData(history.candles.map(toVolume));
      setPhase(phaseOf(history));
      showLatest();
    };
    showAll();
    const unsubscribe = history.subscribe((change) => {
      if (change.type === 'reset') {
        showAll();
        return;
      }
      const latest = history.candles.at(-1);
      for (const candle of change.candles) {
        // Only the end of a series can be updated.
        if (latest !== undefined && candle.openTime >= latest.openTime) {
          candles.update(toBar(candle));
          volume.update(toVolume(candle));
        } else {
          showAll();
          return;
        }
      }
      setPhase('ready');
      showLatest();
    });

    chart.subscribeCrosshairMove(({ time, point }) => {
      if (point !== undefined) {
        // The same for the price at the pointer, which has no such option.
        const { height } = chart.paneSize();
        const labelVisible = point.y >= LABEL_MARGIN && point.y <= height - LABEL_MARGIN;
        if (labelVisible !== chart.options().crosshair.horzLine.labelVisible) {
          chart.applyOptions({ crosshair: { horzLine: { labelVisible } } });
        }
      }
      const hovered =
        time === undefined
          ? undefined
          : history.candles.find((candle) => toTime(candle) === time);
      isHovering = hovered !== undefined;
      legend.set(hovered ?? history.candles.at(-1) ?? null);
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range !== null && range.from < LOAD_MARGIN) {
        void history.loadOlder();
      }
    });
    // The canvas does not notice by itself that the web font has arrived.
    let isOpen = true;
    void document.fonts.ready.then(() => {
      if (isOpen) {
        chart.applyOptions({ layout: { fontSize: 12 } });
      }
    });
    return () => {
      isOpen = false;
      unsubscribe();
      chart.remove();
      chartRef.current = null;
    };
  }, [history, legend]);

  const move = (event: KeyboardEvent) => {
    const scale = chartRef.current?.timeScale();
    if (scale === undefined) {
      return;
    }
    const { barSpacing } = scale.options();
    switch (event.key) {
      case 'ArrowLeft':
        scale.scrollToPosition(scale.scrollPosition() - 5, false);
        break;
      case 'ArrowRight':
        scale.scrollToPosition(scale.scrollPosition() + 5, false);
        break;
      case '+':
      case '=':
        scale.applyOptions({ barSpacing: Math.min(40, barSpacing * 1.25) });
        break;
      case '-':
        scale.applyOptions({ barSpacing: Math.max(2, barSpacing / 1.25) });
        break;
      case 'End':
        scale.scrollToRealTime();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className="chart-area">
      <div
        className="chart-canvas"
        dir="ltr"
        ref={container}
        role="application"
        aria-label={text.keys}
        tabIndex={0}
        onKeyDown={move}
      />
      {phase !== 'ready' && (
        <div className="chart-overlay">
          {phase === 'loading' ? <Loading>{text.loading}</Loading> : <Empty>{text.empty}</Empty>}
        </div>
      )}
    </div>
  );
}

export function ChartCard() {
  const text = useText().chart;
  const { candles } = useSession();
  const [interval, setInterval] = useState<CandleInterval>('1m');
  const [legend] = useState(() => new Slice<Candle | null>(null));
  return (
    <section className="card chart-card" aria-label={text.heading} data-tour="chart">
      <div className="chart-top">
        <Legend candle={legend} />
        <Segmented
          legend={text.interval}
          className="segmented-small"
          value={interval}
          onChange={setInterval}
          options={INTERVALS.map((value) => ({
            value,
            label: text.intervals[value],
            name: text.intervalNames[value],
          }))}
        />
      </div>
      <ChartCanvas key={interval} history={candles[interval]} legend={legend} />
      <p className="chart-notes">
        <span>{text.rising}</span>
        <span>{text.falling}</span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
          {text.attribution}
        </a>
      </p>
    </section>
  );
}
