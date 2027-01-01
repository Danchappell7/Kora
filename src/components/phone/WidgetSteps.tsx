/* How to put today's tasks on the Home Screen by hand: an iPhone lets no app do it, nor do a few Android home screens. Opened by the card on
   Today (PhoneOffers) and by "Get set up". */
import { Button, Sheet } from "../primitives";
import { platform } from "../../lib/native";

const STEPS = {
  ios: ["Touch and hold an empty spot on your Home Screen.", "Tap Edit, then Add Widget.", "Search for Kanbo and pick a size."],
  android: ["Touch and hold an empty spot on your Home Screen.", "Tap Widgets.", "Look for Kanbo, then drag Today to where you want it."],
};

export function WidgetSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} width={420} label="Put your day on your Home Screen" title="Put your day on your Home Screen"
      footer={<Button variant="primary" onClick={onClose}>Got it</Button>}>
      <div className="kwsteps">
        <style>{STEPS_CSS}</style>
        <HomeScreenPicture />
        <ol>{STEPS[platform() === "ios" ? "ios" : "android"].map((s) => <li key={s}>{s}</li>)}</ol>
      </div>
    </Sheet>
  );
}

/** The top of a phone with the day on it, above its apps. */
function HomeScreenPicture() {
  const grey = "var(--fill-2, var(--surface-2))", line = "var(--hairline-strong)";
  return (
    <svg viewBox="0 0 220 132" width={220} height={132} aria-hidden="true" focusable="false">
      <path d="M30 132V26A18 18 0 0 1 48 8H172A18 18 0 0 1 190 26V132" fill="var(--bg)" stroke={line} strokeWidth={1.5} />
      <rect x={42} y={22} width={136} height={60} rx={12} fill="var(--surface, var(--surface-raised))" stroke={line} />
      <text x={54} y={39} fontSize={10} fontWeight={600} fill="var(--ink)" fontFamily="var(--font-ui, var(--font-display))">Today</text>
      {[48, 60, 72].map((y, i) => (
        <g key={y}>
          <circle cx={58} cy={y} r={3.5} fill={i ? "none" : "var(--accent)"} stroke={i ? "var(--ink-4)" : "var(--accent)"} />
          <rect x={67} y={y - 2} width={[74, 92, 58][i]} height={4} rx={2} fill={grey} />
        </g>
      ))}
      {[42, 79, 116, 153].map((x) => <rect key={x} x={x} y={94} width={25} height={25} rx={7} fill={grey} />)}
    </svg>
  );
}

const STEPS_CSS = `
.kwsteps { display: grid; gap: 16px; }
.kwsteps > svg { display: block; margin: 0 auto; border-bottom: 1px solid var(--hairline); }
.kwsteps ol { display: grid; gap: 8px; margin: 0; padding-left: 20px; font: 400 15px/22px var(--font-ui, var(--font-display)); color: var(--ink-2); }
.kwsteps li::marker { color: var(--ink-3); font-variant-numeric: tabular-nums; }
`;
