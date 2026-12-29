import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { tooltipPosition } from "./tooltip-position";

// What the hovered column draws, in the chart's viewBox units: `top` and
// `bottom` bound its marks (every series' point, or a bar from its top to the
// baseline), `floor` is the bottom of the plot, and `halfWidth` is how far the
// marks reach either side of `x`.
export type TooltipTarget = {
  x: number;
  top: number;
  bottom: number;
  floor: number;
  halfWidth: number;
};

// The tooltip's default spot, above the plot: matches `top` in chart.module.scss.
const EDGE = 4;
// Clear space kept between the tooltip and the marks it describes.
const GAP = 10;

// Keeps the tooltip off the marks it describes. It sits above the plot as
// before while that leaves the marks clear. Over a high point it moves beside
// the column, on whichever side has more room, so it keeps its height and only
// slides across. On a chart too narrow for that it drops below the marks if
// there's room before the axis, and if nothing fits it stays above.
//
// This measures, which the charts otherwise avoid: a static export can't
// measure before paint. A tooltip only exists after a pointer has moved over
// a painted chart, and the layout effect places it before the browser paints
// it, so it never flashes in the old spot.
export function useTooltipPlacement(
  svgRef: RefObject<SVGSVGElement | null>,
  viewWidth: number,
  target: TooltipTarget | null,
): {
  tooltipRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
} {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);

  const { x, top, bottom, floor, halfWidth } = target ?? {
    x: 0,
    top: 0,
    bottom: 0,
    floor: 0,
    halfWidth: 0,
  };
  const active = target !== null;

  useLayoutEffect(() => {
    const svg = svgRef.current;
    const tooltip = tooltipRef.current;
    const wrap = tooltip?.offsetParent;
    if (!active || !svg || !tooltip || !wrap) {
      setPlacement(null);
      return;
    }

    const svgRect = svg.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    // The viewBox keeps its aspect ratio, so one factor serves both axes.
    const scale = svgRect.width / viewWidth;
    const offsetX = svgRect.left - wrapRect.left;
    const offsetY = svgRect.top - wrapRect.top;
    const columnX = offsetX + x * scale;
    const marksTop = offsetY + top * scale;
    const marksBottom = offsetY + bottom * scale;
    const plotFloor = offsetY + floor * scale;
    const reach = halfWidth * scale + GAP;
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;

    if (EDGE + height + GAP <= marksTop) {
      setPlacement(null);
      return;
    }
    const roomRight = wrapRect.width - (columnX + reach);
    const roomLeft = columnX - reach;
    const right = { left: columnX + reach, transform: "none" };
    const left = { left: columnX - reach - width, transform: "none" };
    const sideways =
      roomRight >= roomLeft
        ? width <= roomRight
          ? right
          : width <= roomLeft
            ? left
            : null
        : width <= roomLeft
          ? left
          : width <= roomRight
            ? right
            : null;
    if (sideways) {
      setPlacement(sideways);
      return;
    }
    setPlacement(
      marksBottom + GAP + height <= plotFloor
        ? { top: marksBottom + GAP }
        : null,
    );
  }, [svgRef, viewWidth, active, x, top, bottom, floor, halfWidth]);

  return {
    tooltipRef,
    style: { ...tooltipPosition(x / viewWidth), ...placement },
  };
}
