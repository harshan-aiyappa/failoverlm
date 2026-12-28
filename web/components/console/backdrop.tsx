/**
 * The page backdrop: two hairline tracks at the top of the page and, between them, a switch where
 * a cyan signal stops and a violet one carries on below: a failover, the product's one idea. It sits
 * in the page (it scrolls away with the header area), runs between the lead text and the first card,
 * and on phones keeps only the glow, so no track crosses a control. Decoration only: hidden from
 * assistive tech, never in the way of a click, and still under prefers-reduced-motion.
 *
 * The signals move in container units (cqw): the backdrop is its own size container, so the switch
 * drawn at 76% of its width and the signals that meet it line up at every width.
 */
const TRACKS = [100, 186] as const;
/** Where the switch leaves the upper track and joins the lower one, in viewBox units (0–1000). */
export const SWITCH = { from: 760, to: 820 } as const;

export function Backdrop() {
  return (
    <div
      aria-hidden="true"
      data-backdrop
      className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[16rem] overflow-hidden [container-type:inline-size] [mask-image:linear-gradient(to_bottom,black_0,black_9rem,transparent_15rem)]"
    >
      <div className="backdrop-glow" />
      {/* Tracks fade in from the middle, so they run on the right and stay clear of the page title. */}
      <div data-tracks className="absolute inset-0 hidden [mask-image:linear-gradient(to_right,transparent_0,transparent_38%,black_72%)] md:block">
        <svg className="absolute inset-x-0 top-0 h-[16rem] w-full" preserveAspectRatio="none" viewBox="0 0 1000 256">
          {TRACKS.map((y) => (
            <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          <line x1={SWITCH.from} x2={SWITCH.to} y1={TRACKS[0]} y2={TRACKS[1]} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="backdrop-signal" style={{ top: TRACKS[0] - 1, animation: "signal-handed 14s linear infinite" }} />
        <span className="backdrop-signal" data-kind="failover" style={{ top: TRACKS[1] - 1, animation: "signal-takes-over 14s linear infinite" }} />
      </div>
    </div>
  );
}
