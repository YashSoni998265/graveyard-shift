// The Night Board's SonarQube chart: open issues over the night as step lines in one small SVG (no script, no library),
// each line named at its end with its newest number, so it reads in a glance on a laptop and on a phone.
import { hhmmIn } from '../report/when.ts';
import type { IssueSeries } from './night.ts';

const WIDTH = 640;
const HEIGHT = 240;
const LEFT = 40;
const RIGHT = 190;
const TOP = 14;
const BOTTOM = 28;
/** At least this far apart, the end labels never overlap. */
const LABEL_GAP = 15;
const COLORS = ['#58a6ff', '#d2a8ff', '#3fb950', '#f0883e', '#ff7b72', '#79c0ff'];

export interface ChartOptions {
  /** The span the chart covers (ms). */
  readonly from: number;
  readonly to: number;
  /** The run's own zone, for the times under it. */
  readonly zone: string;
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A round top for the scale: 1, 2, 5, 10, 20, 50, 100, 200, … at least `value`. */
export function scaleTop(value: number): number {
  let step = 1;
  for (;;) {
    for (const factor of [1, 2, 5]) {
      if (step * factor >= value) return step * factor;
    }
    step *= 10;
  }
}

/** The end labels' heights, moved apart so no two are closer than LABEL_GAP, and kept inside the chart. */
export function spreadLabels(ys: readonly number[], top = TOP + 4, bottom = HEIGHT - BOTTOM): number[] {
  const order = ys.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  for (let at = 1; at < order.length; at += 1) {
    const before = order[at - 1];
    const item = order[at];
    if (before !== undefined && item !== undefined && item.y - before.y < LABEL_GAP) item.y = before.y + LABEL_GAP;
  }
  const overflow = (order.at(-1)?.y ?? bottom) - bottom;
  const shift = overflow > 0 ? overflow : 0;
  const placed: number[] = [...ys];
  for (const item of order) placed[item.index] = Math.max(top, item.y - shift);
  return placed;
}

/** The chart as one SVG; empty when there is no reading to draw. */
export function issueChart(series: readonly IssueSeries[], options: ChartOptions): string {
  const drawn = series.filter((line) => line.points.length > 0);
  if (drawn.length === 0) return '';
  const from = options.from;
  const to = Math.max(options.to, from + 60_000);
  const top = scaleTop(Math.max(1, ...drawn.flatMap((line) => line.points.map((point) => point.value))));
  const x = (at: number): number => LEFT + ((Math.min(Math.max(at, from), to) - from) / (to - from)) * (WIDTH - LEFT - RIGHT);
  const y = (value: number): number => HEIGHT - BOTTOM - (value / top) * (HEIGHT - TOP - BOTTOM);
  const fixed = (value: number): string => value.toFixed(1);
  const grid = [0, top / 2, top].map(
    (value) =>
      `<line x1="${String(LEFT)}" x2="${String(WIDTH - RIGHT)}" y1="${fixed(y(value))}" y2="${fixed(y(value))}" stroke="#30363d"/><text x="${String(LEFT - 6)}" y="${fixed(y(value) + 4)}" text-anchor="end" fill="#9da7b3" font-size="11">${String(value)}</text>`,
  );
  const ends = spreadLabels(drawn.map((line) => y(line.points.at(-1)?.value ?? 0)));
  const lines = drawn.map((line, index) => {
    const color = COLORS[index % COLORS.length] ?? '#58a6ff';
    const [first, ...rest] = line.points;
    const start = first ?? { at: from, value: 0 };
    const steps = rest.map((point) => `H${fixed(x(point.at))}V${fixed(y(point.value))}`).join('');
    const path = `M${fixed(x(start.at))} ${fixed(y(start.value))}${steps}H${fixed(x(to))}`;
    const label = `${line.name} ${String(line.points.at(-1)?.value ?? 0)}`;
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2.5"/><text x="${String(WIDTH - RIGHT + 8)}" y="${fixed((ends[index] ?? 0) + 4)}" fill="${color}" font-size="12">${escapeHtml(label)}</text>`;
  });
  const times = [from, to].map(
    (at, index) => `<text x="${fixed(x(at))}" y="${String(HEIGHT - 8)}" text-anchor="${index === 0 ? 'start' : 'end'}" fill="#9da7b3" font-size="11">${hhmmIn(new Date(at), options.zone)}</text>`,
  );
  const title = 'SonarQube open issues over the night';
  return `<svg viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" width="100%" role="img" aria-label="${title}"><title>${title}</title>${grid.join('')}${lines.join('')}${times.join('')}</svg>`;
}
