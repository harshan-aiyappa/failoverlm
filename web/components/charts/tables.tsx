import type { Bar } from "./bars";
import type { Line } from "./time-series";

/** The table views behind the charts: the same numbers, readable without a pointer. */
export function SeriesTable({ lines, format }: { lines: Line[]; format: (value: number) => string }) {
  const times = lines[0]?.points.map(([t]) => t) ?? [];
  return (
    <table className="w-full text-xs">
      <thead className="sticky top-0 bg-card text-left text-muted-foreground">
        <tr>
          <th scope="col" className="py-1.5 pr-3 font-medium">Time</th>
          {lines.map((line) => (
            <th key={line.key} scope="col" className="py-1.5 pr-3 text-right font-medium">
              {line.name}
              {line.raw ? <span className="block font-mono text-[10px] font-normal">{line.raw}</span> : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {times.map((t, row) => (
          <tr key={t} className="border-t">
            <td className="py-1 pr-3 whitespace-nowrap text-muted-foreground">{new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td>
            {lines.map((line) => {
              const value = line.points[row]?.[1] ?? null;
              return (
                <td key={line.key} className="py-1 pr-3 text-right">{value === null ? "—" : format(value)}</td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function BarsTable({ bars, format, labelHeader, valueHeader }: { bars: Bar[]; format: (value: number) => string; labelHeader: string; valueHeader: string }) {
  return (
    <table className="w-full text-xs">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th scope="col" className="py-1.5 pr-3 font-medium">{labelHeader}</th>
          <th scope="col" className="py-1.5 text-right font-medium">{valueHeader}</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {bars.map((bar) => (
          <tr key={bar.raw ?? bar.label} className="border-t">
            <td className="py-1 pr-3 break-words">
              {bar.label}
              {/* The raw values too, so a row can be matched against the gateway's logs. */}
              {bar.raw ? <span className="block font-mono text-[10px] break-all text-muted-foreground">{bar.raw}</span> : null}
            </td>
            <td className="py-1 text-right">{format(bar.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
