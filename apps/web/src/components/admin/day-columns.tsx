// A column per day, for the pages that count visits (/admin/origins and /admin/analytics).
//
// One series is one colour; two series are stacked, with a legend. Drawn by the server from plain
// elements, so it needs no script: a column shows its figures when the pointer is on it or when it has
// the keyboard focus, and the same figures are in the table under the chart.
//
// The two colours are a fixed pair, in this order, checked for readers who see colours differently
// (blue #257de0 next to orange #f47230 on white). The orange is light against white, which is why the
// legend, the figures on hover and the table are there: a colour never carries a number alone.

export const SERIES_COLORS = ["#257de0", "#f47230"] as const;

/** The plot, in pixels. The axis labels are outside it. */
const PLOT_HEIGHT = 176;
const GRID = "#e7e7e7";
const BASELINE = "#c2c2c2";

export type DayFigures = { day: string; values: number[] };

/** A round number at or above the highest column, with a round number halfway. */
export function axisTop(highest: number): number {
  if (highest <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(highest));
  for (const step of [1, 2, 4, 6, 8, 10]) {
    const top = step * magnitude;
    if (highest <= top && top % 2 === 0) return top;
  }
  return 10 * magnitude;
}

/** Which days get a date under them: the last one, and every so many days before it. */
function labelled(count: number): Set<number> {
  const step = count <= 10 ? 1 : count <= 31 ? 7 : 14;
  const picked = new Set<number>();
  for (let index = count - 1; index >= 0; index -= step) picked.add(index);
  return picked;
}

export function DayColumns({
  days,
  series,
  shortDay,
  longDay,
  number,
  texts,
}: {
  days: DayFigures[];
  /** In the order of `values`: the first series is at the bottom of a column. */
  series: { name: string; color: string }[];
  /** "14 Dec", under the axis. */
  shortDay: (day: string) => string;
  /** "Monday 14 December 2026", in the figures of one column and in the table. */
  longDay: (day: string) => string;
  number: (value: number) => string;
  texts: { table: string; day: string };
}) {
  const totals = days.map((day) => day.values.reduce((sum, value) => sum + value, 0));
  const top = axisTop(Math.max(0, ...totals));
  const ticks = [top, top / 2, 0];
  const dated = labelled(days.length);
  const stacked = series.length > 1;

  return (
    <figure className="mt-4" data-day-columns={days.length}>
      {stacked ? (
        <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600" data-legend>
          {series.map((entry) => (
            <li key={entry.name} className="inline-flex items-center gap-2">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px]" style={{ background: entry.color }} />
              {entry.name}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex">
        <div className="relative w-11 shrink-0 text-[11px] tabular-nums text-slate-500" style={{ height: PLOT_HEIGHT }} aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} className="absolute end-2 -translate-y-1/2" style={{ top: `${(1 - tick / top) * 100}%` }}>
              {number(tick)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height: PLOT_HEIGHT }}>
          {ticks.map((tick) => (
            <div key={tick} aria-hidden="true" className="absolute inset-x-0 border-t" style={{ top: `${(1 - tick / top) * 100}%`, borderColor: tick === 0 ? BASELINE : GRID }} />
          ))}
          <div className="absolute inset-0 flex items-stretch">
            {days.map((day, index) => {
              const total = totals[index];
              const shown = day.values.map((value, slot) => ({ value, slot })).filter((part) => part.value > 0);
              // Near an edge the figures open inwards, so they stay inside the card.
              const side = index < days.length * 0.2 ? "start-0" : index > days.length * 0.8 ? "end-0" : "start-1/2 -translate-x-1/2 rtl:translate-x-1/2";
              const spoken = series.map((entry, slot) => `${number(day.values[slot] ?? 0)} ${entry.name}`).join(", ");
              return (
                <div
                  key={day.day}
                  tabIndex={0}
                  role="img"
                  aria-label={`${longDay(day.day)}: ${spoken}`}
                  data-day={day.day}
                  data-total={total}
                  className="group relative flex min-w-0 flex-1 items-end justify-center outline-none hover:bg-slate-50 focus-visible:bg-slate-50"
                >
                  {/* At most 24px wide, with a pixel of card on either side: two columns never touch. */}
                  <div className="flex w-full max-w-[24px] flex-col-reverse gap-[2px] px-[1px]" style={{ height: `${(total / top) * 100}%` }}>
                    {shown.map((part, position) => (
                      <div
                        key={part.slot}
                        className={`min-h-[2px] group-hover:brightness-110 group-focus-visible:brightness-110 ${position === shown.length - 1 ? "rounded-t-[4px]" : ""}`}
                        style={{ flexGrow: part.value, flexBasis: 0, background: series[part.slot]?.color }}
                      />
                    ))}
                  </div>
                  <div
                    className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-xs shadow-[0_12px_28px_-18px_rgba(15,23,42,0.45)] group-hover:block group-focus-visible:block ${side}`}
                  >
                    <p className="text-slate-500">{longDay(day.day)}</p>
                    {series.map((entry, slot) => (
                      <p key={entry.name} className="mt-1 flex items-center gap-2">
                        <span aria-hidden="true" className="h-0.5 w-3 shrink-0" style={{ background: entry.color }} />
                        <span className="font-semibold tabular-nums text-slate-900">{number(day.values[slot] ?? 0)}</span>
                        <span className="text-slate-500">{entry.name}</span>
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="ms-11 mt-2 flex h-4 text-[11px] text-slate-500" aria-hidden="true">
        {days.map((day, index) => (
          <div key={day.day} className="relative min-w-0 flex-1">
            {dated.has(index) ? (
              <span className={`absolute top-0 whitespace-nowrap ${index === days.length - 1 ? "end-0" : index === 0 ? "start-0" : "start-1/2 -translate-x-1/2 rtl:translate-x-1/2"}`}>
                {shortDay(day.day)}
              </span>
            ) : null}
          </div>
        ))}
      </div>

      <details className="mt-4 text-xs text-slate-600">
        <summary className="cursor-pointer font-medium text-blue-700 hover:underline">{texts.table}</summary>
        <div className="mt-3 max-h-72 overflow-auto rounded-[2px] border border-slate-200">
          <table className="w-full text-left" data-day-table>
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 font-semibold">{texts.day}</th>
                {series.map((entry) => (
                  <th key={entry.name} className="px-3 py-2 text-end font-semibold">
                    {entry.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {[...days].reverse().map((day) => (
                <tr key={day.day}>
                  <td className="px-3 py-1.5">{longDay(day.day)}</td>
                  {series.map((entry, slot) => (
                    <td key={entry.name} className="px-3 py-1.5 text-end font-mono tabular-nums">
                      {number(day.values[slot] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** One bar of a ranked list: as long as its share of the longest one, with its figure at the tip. */
export function RankBar({ value, longest, label }: { value: number; longest: number; label: string }) {
  const width = longest > 0 && value > 0 ? Math.max(2, Math.round((value / longest) * 140)) : 0;
  return (
    <span className="flex items-center gap-2">
      {width > 0 ? <span aria-hidden="true" className="h-2 shrink-0 rounded-e-[4px]" style={{ width, background: SERIES_COLORS[0] }} /> : null}
      <span className="font-mono text-xs tabular-nums text-slate-900">{label}</span>
    </span>
  );
}
