/**
 * The page backdrop: hairline tracks, signals running along them, and on one track a hand-over at
 * the switch (a cyan signal stops, a violet one carries on below). Decoration only: hidden from
 * assistive tech, never in the way of a click, and still under prefers-reduced-motion.
 */
const TRACKS = [56, 112, 168, 224] as const;

export function Backdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden [mask-image:linear-gradient(to_bottom,black_0,black_14rem,transparent_22rem)]"
    >
      <div className="backdrop-glow" />
      {/* Tracks fade in from the middle, so they run on the right and stay clear of the page title. */}
      <div className="absolute inset-0 [mask-image:linear-gradient(to_right,transparent_0,transparent_38%,black_72%)]">
      <svg className="absolute inset-x-0 top-0 h-[22rem] w-full" preserveAspectRatio="none" viewBox="0 0 1000 352">
        {TRACKS.map((y) => (
          <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
        {/* The switch: from the second track down to the third. */}
        <line x1="760" x2="820" y1={TRACKS[1]} y2={TRACKS[2]} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="backdrop-signal" style={{ top: TRACKS[0] - 1, animation: "signal-run 11s linear infinite", animationDelay: "-3s" }} />
      <span className="backdrop-signal" style={{ top: TRACKS[1] - 1, animation: "signal-handed 14s linear infinite" }} />
      <span className="backdrop-signal" data-kind="failover" style={{ top: TRACKS[2] - 1, animation: "signal-takes-over 14s linear infinite" }} />
      <span className="backdrop-signal" style={{ top: TRACKS[3] - 1, animation: "signal-run 17s linear infinite", animationDelay: "-9s" }} />
      </div>
    </div>
  );
}
