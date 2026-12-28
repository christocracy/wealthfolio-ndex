import { useEffect, useRef, useState } from "react";
import { dollars } from "./format";

export interface Line {
  id: string;
  name: string;
  values: string[];
  /** CSS variable name for the stroke. */
  color: string;
  dashed?: boolean;
}

/** Validated for colour-blind readers against both backgrounds. */
export const CHART_COLORS = ["--ndex-1", "--ndex-2", "--ndex-3"];
const THEME = `
.ndex-chart { --ndex-own: #191919; --ndex-muted: #8a8a8a; --ndex-grid: #00000014; --ndex-1: #257de0; --ndex-2: #f47230; --ndex-3: #00b894; }
.dark .ndex-chart { --ndex-own: #efefef; --ndex-muted: #8a8a8a; --ndex-grid: #ffffff1a; --ndex-1: #338ced; --ndex-2: #e76624; --ndex-3: #00a888; }`;

const HEIGHT = 320;
const MARGIN = { top: 12, right: 12, bottom: 24, left: 56 };

/** Values over time. Positions on screen are plain numbers; every figure shown is the exact one. */
export function LineChart({ dates, lines, label }: { dates: string[]; lines: Line[]; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, entry!.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const all = lines.flatMap((l) => l.values.map(Number));
  const ticks = niceTicks(Math.min(...all), Math.max(...all));
  const [low, high] = [ticks[0]!, ticks[ticks.length - 1]!];
  const plot = { w: width - MARGIN.left - MARGIN.right, h: HEIGHT - MARGIN.top - MARGIN.bottom };
  const start = Date.parse(dates[0]!);
  const span = Date.parse(dates[dates.length - 1]!) - start || 1;
  const x = (i: number) => MARGIN.left + ((Date.parse(dates[i]!) - start) / span) * plot.w;
  const y = (v: number) => MARGIN.top + (1 - (v - low) / (high - low || 1)) * plot.h;
  const long = span > 6 * 365 * 86_400_000;
  const months = timeTicks(dates, width, long ? 4 : 7);
  const monthly = dates.every((d) => d.endsWith("-01"));

  const move = (clientX: number) => {
    const at = clientX - box.current!.getBoundingClientRect().left;
    let nearest = 0;
    for (let i = 1; i < dates.length; i++) if (Math.abs(x(i) - at) < Math.abs(x(nearest) - at)) nearest = i;
    setHover(nearest);
  };

  return (
    <div className="ndex-chart space-y-2">
      <style>{THEME}</style>
      <ul className="flex flex-wrap gap-4 text-sm">
        {lines.map((l) => (
          <li key={l.id} className="flex items-center gap-2">
            <svg width="18" height="4" aria-hidden><line x1="0" x2="18" y1="2" y2="2" strokeWidth="3" style={{ stroke: `var(${l.color})` }} strokeDasharray={l.dashed ? "4 3" : undefined} /></svg>
            {l.name}
          </li>
        ))}
      </ul>
      <div ref={box} className="relative" onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)}>
        <svg width={width} height={HEIGHT} role="img" aria-label={label} style={{ display: "block", fontSize: 12 }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(t)} y2={y(t)} style={{ stroke: "var(--ndex-grid)" }} />
              <text x={MARGIN.left - 8} y={y(t) + 4} textAnchor="end" style={{ fill: "var(--ndex-muted)" }}>{shortDollars(t)}</text>
            </g>
          ))}
          {months.map((i) => (
            <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor="middle" style={{ fill: "var(--ndex-muted)" }}>{dates[i]!.slice(0, long ? 4 : 7)}</text>
          ))}
          {lines.map((l) => (
            <polyline key={l.id} fill="none" strokeWidth={2} strokeLinejoin="round" strokeDasharray={l.dashed ? "5 4" : undefined}
              style={{ stroke: `var(${l.color})` }} points={l.values.map((v, i) => `${x(i).toFixed(1)},${y(Number(v)).toFixed(1)}`).join(" ")} />
          ))}
          {hover !== null && (
            <>
              <line x1={x(hover)} x2={x(hover)} y1={MARGIN.top} y2={MARGIN.top + plot.h} style={{ stroke: "var(--ndex-muted)" }} />
              {lines.map((l) => (
                <circle key={l.id} cx={x(hover)} cy={y(Number(l.values[hover]))} r={4} strokeWidth={2} className="stroke-background" style={{ fill: `var(${l.color})` }} />
              ))}
            </>
          )}
        </svg>
        {hover !== null && (
          <div className="bg-popover text-popover-foreground pointer-events-none absolute rounded-md border p-2 text-xs shadow-md"
            style={{ top: 8, ...(x(hover) > width / 2 ? { right: width - x(hover) + 12 } : { left: x(hover) + 12 }), fontVariantNumeric: "tabular-nums" }}>
            <p className="font-medium">{monthly ? dates[hover]!.slice(0, 7) : dates[hover]}</p>
            {[...lines].sort((a, b) => Number(b.values[hover]) - Number(a.values[hover])).map((l) => (
              <p key={l.id} className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-2"><span style={{ width: 8, height: 8, borderRadius: 4, background: `var(${l.color})` }} />{l.name}</span>
                <span>{dollars(l.values[hover]!)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function niceTicks(min: number, max: number): number[] {
  const rough = (max - min || Math.abs(max) || 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const first = Math.floor(min / step);
  return Array.from({ length: Math.ceil(max / step) - first + 1 }, (_, i) => (first + i) * step);
}

const shortDollars = (v: number): string =>
  Math.abs(v) >= 1e6 ? `${Number((v / 1e6).toFixed(2))}M` : Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}K` : String(Math.round(v));

/** The first day of some months or years, spaced so that labels do not touch. `part` is how much of the date must change. */
function timeTicks(dates: string[], width: number, part: number): number[] {
  const firsts = dates.flatMap((d, i) => (i > 0 && d.slice(0, part) !== dates[i - 1]!.slice(0, part) ? [i] : []));
  const every = Math.max(1, Math.ceil(firsts.length / Math.max(1, Math.floor((width - 80) / 90))));
  // The last label would run past the edge.
  return firsts.filter((_, n) => n % every === 0).filter((i) => i < dates.length - dates.length / 25);
}
