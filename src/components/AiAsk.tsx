/* The iPhone and Android app asks once before Kanbo's AI is used at all: who it is, and what it's sent. (Apple 5.1.2(i): say where
   people's data goes, an outside AI included, and get their yes first.) Until then, and after "Not now", Kanbo's own rules on the
   phone do the work and nothing is sent. The answer is changed in Settings › Appearance. */
import { AiMark, Button, Sheet } from "./primitives";

export function AiAsk({ open, onAnswer }: { open: boolean; onAnswer(yes: boolean): void }) {
  return (
    <Sheet open={open} onClose={() => onAnswer(false)} width={420} label="Use Kanbo’s AI?" title="Use Kanbo’s AI?"
      footer={<><Button variant="ghost" onClick={() => onAnswer(false)}>Not now</Button><Button variant="primary" onClick={() => onAnswer(true)}>Use the AI</Button></>}>
      <div style={{ display: "grid", gap: 12, fontSize: 14, lineHeight: "21px", color: "var(--ink-2)", textWrap: "pretty" }}>
        <p style={{ margin: 0, display: "flex", gap: 10 }}><span style={{ flex: "none", paddingTop: 2 }}><AiMark size={16} /></span><span>It writes your morning brief, plans projects, sums up calls and answers questions about your work.</span></p>
        <p style={{ margin: 0 }}>The AI is Claude, made by <strong style={{ fontWeight: 500, color: "var(--ink)" }}>Anthropic</strong>. For each answer Kanbo sends them the tasks, notes, emails and records it needs, which can include people’s names.</p>
        <p style={{ margin: 0 }}>Everything else in Kanbo works without it. You can change this in Settings › Appearance.</p>
      </div>
    </Sheet>
  );
}
