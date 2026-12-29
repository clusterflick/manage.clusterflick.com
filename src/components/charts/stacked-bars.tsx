"use client";

import { useMemo, useRef, useState } from "react";
import { niceStep } from "./scale";
import { tickFormatter, VALUE_FORMAT, type FormatKey } from "./formatters";
import styles from "./chart.module.scss";
import { useTooltipPlacement } from "./tooltip-placement";

export type StackSeries = {
  key: string;
  label: string;
  slot: number;
  values: number[];
};

// A second measure drawn as a line over the bars, on its own axis at the
// right. For the context that says how to read a bar's height - how many runs
// a day's spend was spread over - rather than another part of the stack.
export type StackOverlay = {
  label: string;
  values: number[];
  format: FormatKey;
};

// A dated change drawn as a dashed vertical line on the boundary before the bar
// at `index` - the first day the change applied - so a shift in the bars can
// be read against what caused it.
export type StackMarker = {
  index: number;
  label: string;
};

// A span of time shaded behind the bars, for something that was going on
// while they were counted - a job running while the bandwidth was used.
// `start` and `end` are in bars, 0 being the left edge of the first, so a band
// can begin partway through one. `label` is what the tooltip says over a bar
// the band touches; `legend` names every band at once.
export type StackBand = {
  start: number;
  end: number;
  label: string;
};

type Props = {
  series: StackSeries[];
  labels: string[];
  height?: number;
  format: FormatKey;
  overlay?: StackOverlay;
  markers?: StackMarker[];
  bands?: StackBand[];
  bandLegend?: string;
  // How long each bar counted for, when that varies. Each bar is then drawn
  // as wide as its time and as tall as its value per hour, so its area is
  // still its value: an interval twice as long as the rest - a reading that
  // never happened - reads as two ordinary hours rather than a spike. The
  // tooltip keeps the bar's actual value.
  minutes?: number[];
};

// A stacked bar per label. Only ever used where the parts genuinely sum to a
// meaningful whole - here, per-call-site cost summing to the day's spend.
// Labelled indices are counted back from the last point, so the final label is
// always drawn and is a full step away from its neighbour. Stepping forward
// from zero and then forcing the last one in collides whenever the count is
// not a multiple of the step - which is most of the time.
// "2h 00m", for a bar's length in the tooltip.
function duration(minutes: number): string {
  const whole = Math.round(minutes);
  return `${Math.floor(whole / 60)}h ${String(whole % 60).padStart(2, "0")}m`;
}

function labelledIndices(length: number, maximum = 6): Set<number> {
  const step = Math.max(1, Math.ceil(length / maximum));
  const indices = new Set<number>();
  for (let index = length - 1; index >= 0; index -= step) indices.add(index);
  return indices;
}

export default function StackedBars({
  series,
  labels,
  height = 240,
  format,
  overlay,
  markers = [],
  bands = [],
  bandLegend,
  minutes,
}: Props) {
  if (minutes && minutes.length !== labels.length) {
    throw new Error(
      `StackedBars got ${minutes.length} durations for ${labels.length} bars`,
    );
  }
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const width = 720;
  // Marker labels get a band of their own above the plot, a row each, so no
  // bar or overlay point can reach up and run through them. The band is added
  // to the chart's height rather than taken out of the plot.
  const markerBand = markers.length > 0 ? markers.length * 14 + 4 : 0;
  const svgHeight = height + markerBand;
  const padding = {
    top: 12 + markerBand,
    right: overlay ? 40 : 14,
    bottom: 26,
    left: 52,
  };

  const {
    totals,
    max,
    spans,
    offsets,
    scale,
    heightOf,
    innerWidth,
    innerHeight,
  } = useMemo(() => {
    const sums = labels.map((_, index) =>
      series.reduce((total, entry) => total + (entry.values[index] ?? 0), 0),
    );
    // Each bar's share of the axis: its minutes, or one apiece.
    const lengths = labels.map((_, index) => minutes?.[index] ?? 1);
    const starts = lengths.map((_, index) =>
      lengths.slice(0, index).reduce((total, length) => total + length, 0),
    );
    // What a value is drawn as: per hour when bars have durations. A bar
    // with no time to it has no width either, so its height doesn't matter.
    const toHeight = (value: number, index: number) =>
      minutes
        ? lengths[index] > 0
          ? (value * 60) / lengths[index]
          : 0
        : value;
    const plotWidth = width - padding.left - padding.right;
    const totalLength = lengths.reduce((total, length) => total + length, 0);
    return {
      totals: sums,
      max: Math.max(...sums.map(toHeight), 0) || 1,
      spans: lengths,
      offsets: starts,
      scale: plotWidth / Math.max(totalLength, 1),
      heightOf: toHeight,
      innerWidth: plotWidth,
      innerHeight: svgHeight - padding.top - padding.bottom,
    };
  }, [
    series,
    labels,
    minutes,
    svgHeight,
    padding.left,
    padding.right,
    padding.top,
    padding.bottom,
  ]);

  // Nice steps rather than quarters of the maximum, so the axis reads $0.20,
  // $0.40 … instead of $0.23, $0.45 …. The domain is raised to the top tick so
  // the highest gridline sits at the top of the plot rather than above it.
  const { ticks, domainMax } = (() => {
    const step = niceStep(max / 4);
    const top = Math.ceil(max / step) * step;
    const result: number[] = [];
    for (let value = 0; value <= top + step * 0.001; value += step) {
      result.push(Math.round(value / step) * step);
    }
    return { ticks: result, domainMax: top || 1 };
  })();

  // A position along the bars - 0 the left edge of the first, 1.5 halfway
  // through the second - as an x coordinate.
  const xAt = (position: number) => {
    if (position >= spans.length) return padding.left + innerWidth;
    const index = Math.max(Math.floor(position), 0);
    const within = Math.max(position - index, 0);
    return padding.left + (offsets[index] + within * spans[index]) * scale;
  };
  const xOf = (index: number) => xAt(index + 0.5);
  const barWidthOf = (index: number) => Math.max(spans[index] * scale - 3, 2);
  const hOf = (value: number) => (value / domainMax) * innerHeight;
  const baseline = padding.top + innerHeight;
  const formatValue = VALUE_FORMAT[format];
  const tickLabel = tickFormatter(format, ticks);
  const showLabel = labelledIndices(labels.length, 8);

  // The overlay's axis shares the gridlines already drawn for the bars, so a
  // right-hand label sits on a line rather than floating between two. Its step
  // is the smallest nice value that fits the overlay's maximum into the same
  // number of intervals.
  const overlayAxis = (() => {
    if (!overlay) return null;
    const intervals = Math.max(ticks.length - 1, 1);
    const overlayMax = Math.max(...overlay.values, 0);
    // A count can't step by half a run, so its step is at least one.
    const whole = overlay.format === "count" || overlay.format === "compact";
    const rough = niceStep(overlayMax / intervals);
    const step = whole ? Math.max(1, Math.ceil(rough)) : rough;
    const domain = Math.max(step * intervals, 1);
    const yOf = (value: number) => baseline - (value / domain) * innerHeight;
    const values = ticks.map((_, index) => step * index);
    return {
      yOf,
      values,
      label: tickFormatter(overlay.format, values),
      path: overlay.values
        .map(
          (value, index) =>
            `${index === 0 ? "M" : "L"}${xOf(index)},${yOf(value)}`,
        )
        .join(" "),
    };
  })();

  // Each marker's line starts at its own label, capped with a dot, so a label
  // belongs to the line it touches. Labels are staggered a row apart in the
  // band above the plot, and the rows are handed out so a label only ever runs
  // across lines that start below it: past the middle labels read leftwards
  // (clear of the right-hand axis) and the rightmost takes the top row; before
  // it they read rightwards and the leftmost does.
  const placedMarkers = (() => {
    const placed = markers.map((marker) => {
      const x = xAt(marker.index);
      return { marker, x, leftwards: x > padding.left + innerWidth / 2 };
    });
    const ordered = [
      ...placed.filter((entry) => entry.leftwards).sort((a, b) => b.x - a.x),
      ...placed.filter((entry) => !entry.leftwards).sort((a, b) => a.x - b.x),
    ];
    return ordered.map((entry, row) => ({ ...entry, y: 8 + row * 14 }));
  })();

  // The hovered bar's marks run from its top - or the overlay's point, if
  // that's higher - down to the baseline.
  const { tooltipRef, style: tooltipStyle } = useTooltipPlacement(
    svgRef,
    width,
    hover === null
      ? null
      : {
          x: xOf(hover),
          top: Math.min(
            baseline - hOf(heightOf(totals[hover], hover)),
            overlay && overlayAxis
              ? overlayAxis.yOf(overlay.values[hover] ?? 0) - 4
              : baseline,
          ),
          bottom: baseline,
          floor: baseline,
          halfWidth: barWidthOf(hover) / 2,
        },
  );

  return (
    <div className={styles.wrap}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${svgHeight}`}
        className={styles.svg}
        style={{ aspectRatio: `${width} / ${svgHeight}` }}
        role="img"
        aria-label={`${series.map((entry) => entry.label).join(", ")} stacked across ${labels.length} days`}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={padding.left}
              x2={width - padding.right}
              y1={baseline - hOf(tick)}
              y2={baseline - hOf(tick)}
              stroke="var(--grid)"
              strokeWidth={1}
            />
            <text
              x={padding.left - 6}
              y={baseline - hOf(tick)}
              textAnchor="end"
              dominantBaseline="middle"
              className={styles.axisText}
            >
              {tickLabel(tick)}
            </text>
          </g>
        ))}

        {/* Behind the bars, so a bar inside a band reads as part of it. */}
        {bands.map((band) => (
          <rect
            key={`band-${band.start}-${band.end}`}
            x={xAt(band.start)}
            y={padding.top}
            width={Math.max(xAt(band.end) - xAt(band.start), 1)}
            height={innerHeight}
            className={styles.band}
            pointerEvents="none"
          />
        ))}

        {labels.map((label, index) => {
          let cursor = 0;
          const barWidth = barWidthOf(index);
          return (
            <g key={`${label}-${index}`}>
              {series.map((entry) => {
                const value = heightOf(entry.values[index] ?? 0, index);
                if (value <= 0) return null;
                const segmentHeight = hOf(value);
                const y = baseline - hOf(cursor) - segmentHeight;
                cursor += value;
                return (
                  <rect
                    key={entry.key}
                    x={xOf(index) - barWidth / 2}
                    y={y}
                    width={barWidth}
                    // A 2px gap of surface between segments, so neighbouring
                    // fills read as separate bands rather than one blur.
                    height={Math.max(segmentHeight - 2, 1)}
                    fill={`var(--series-${entry.slot})`}
                    opacity={hover === null || hover === index ? 1 : 0.4}
                  />
                );
              })}
              <rect
                x={xOf(index) - (barWidth + 3) / 2}
                y={padding.top}
                width={barWidth + 3}
                height={innerHeight}
                fill="transparent"
                onPointerEnter={() => setHover(index)}
              />
            </g>
          );
        })}

        {placedMarkers.map(({ marker, x, y, leftwards }) => (
          <g
            key={`marker-${marker.index}-${marker.label}`}
            pointerEvents="none"
          >
            <line
              x1={x}
              x2={x}
              y1={y}
              y2={baseline}
              stroke="var(--axis)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <circle cx={x} cy={y} r={2.5} fill="var(--text-secondary)" />
            <text
              x={leftwards ? x - 6 : x + 6}
              y={y}
              textAnchor={leftwards ? "end" : "start"}
              dominantBaseline="middle"
              className={styles.markerText}
            >
              {marker.label}
            </text>
          </g>
        ))}

        {overlay && overlayAxis && (
          <g pointerEvents="none">
            {overlayAxis.values.map((value) => (
              <text
                key={`overlay-tick-${value}`}
                x={width - padding.right + 6}
                y={overlayAxis.yOf(value)}
                textAnchor="start"
                dominantBaseline="middle"
                className={styles.axisText}
              >
                {overlayAxis.label(value)}
              </text>
            ))}
            <path
              d={overlayAxis.path}
              fill="none"
              stroke="var(--text-primary)"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {overlay.values.map((value, index) => (
              <circle
                key={`overlay-point-${index}`}
                cx={xOf(index)}
                cy={overlayAxis.yOf(value)}
                r={hover === index ? 4 : 2.5}
                fill="var(--text-primary)"
                stroke="var(--surface-1)"
                strokeWidth={1.5}
              />
            ))}
          </g>
        )}

        {labels.map((label, index) =>
          showLabel.has(index) ? (
            <text
              key={`label-${index}`}
              x={xOf(index)}
              y={svgHeight - 8}
              textAnchor="middle"
              className={styles.axisText}
            >
              {label}
            </text>
          ) : null,
        )}
      </svg>

      {hover !== null && (
        <div
          ref={tooltipRef}
          className={styles.tooltip}
          style={tooltipStyle}
          role="status"
        >
          <div className={styles.tooltipTitle}>{labels[hover]}</div>
          {/* Only for a bar that isn't about an hour, which is the one whose
              height and value differ enough to need saying. */}
          {minutes && Math.abs(spans[hover] - 60) >= 10 && (
            <div className={styles.tooltipNote}>
              Over {duration(spans[hover])}, drawn per hour
            </div>
          )}
          {markers
            .filter((marker) => marker.index === hover)
            .map((marker) => (
              <div key={marker.label} className={styles.tooltipNote}>
                {marker.label}
              </div>
            ))}
          {bands
            .filter((band) => band.start < hover + 1 && band.end > hover)
            .map((band) => (
              <div
                key={`band-${band.start}-${band.end}`}
                className={styles.tooltipNote}
              >
                {band.label}
              </div>
            ))}
          {series
            .map((entry) => ({ entry, value: entry.values[hover] ?? 0 }))
            .filter(({ value }) => value > 0)
            .sort((a, b) => b.value - a.value)
            .map(({ entry, value }) => (
              <div key={entry.key} className={styles.tooltipRow}>
                <span
                  className={styles.swatch}
                  style={{ background: `var(--series-${entry.slot})` }}
                  aria-hidden="true"
                />
                <span className={styles.tooltipLabel}>{entry.label}</span>
                <span className={`${styles.tooltipValue} numeric`}>
                  {formatValue(value)}
                </span>
              </div>
            ))}
          <div className={styles.tooltipRow}>
            <span
              className={styles.swatch}
              style={{ opacity: 0 }}
              aria-hidden="true"
            />
            <span className={styles.tooltipLabel}>Total</span>
            <span className={`${styles.tooltipValue} numeric`}>
              {formatValue(totals[hover])}
            </span>
          </div>
          {overlay && (
            <div className={styles.tooltipRow}>
              <span
                className={styles.swatch}
                style={{
                  background: "var(--text-primary)",
                  borderRadius: "50%",
                }}
                aria-hidden="true"
              />
              <span className={styles.tooltipLabel}>{overlay.label}</span>
              <span className={`${styles.tooltipValue} numeric`}>
                {VALUE_FORMAT[overlay.format](overlay.values[hover] ?? 0)}
              </span>
            </div>
          )}
        </div>
      )}

      <ul className={styles.legend}>
        {series.map((entry) => (
          <li key={entry.key} className={styles.legendItem}>
            <span
              className={styles.swatch}
              style={{ background: `var(--series-${entry.slot})` }}
              aria-hidden="true"
            />
            {entry.label}
          </li>
        ))}
        {bandLegend && bands.length > 0 && (
          <li className={styles.legendItem}>
            <span
              className={`${styles.swatch} ${styles.bandSwatch}`}
              aria-hidden="true"
            />
            {bandLegend} (shaded)
          </li>
        )}
        {overlay && (
          <li className={styles.legendItem}>
            <span
              className={styles.swatch}
              style={{ background: "var(--text-primary)", borderRadius: "50%" }}
              aria-hidden="true"
            />
            {overlay.label} (line, right axis)
          </li>
        )}
      </ul>
    </div>
  );
}
