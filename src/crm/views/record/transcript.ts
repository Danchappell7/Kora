/* ============================================================
   KANBO CRM: call transcripts. Pure. Plain text comes in as it is;
   subtitle files (.vtt, .srt) lose their numbering and become one
   paragraph per turn, "[02:15] Sana: We'd like to start in March".
   ============================================================ */

export interface ParsedTranscript { text: string; /** from the last cue, when the file has times */ durationMin: number | null }
export const TRANSCRIPT_TYPES = [".txt", ".vtt", ".srt"];
export const MAX_TRANSCRIPT = 400_000;

const CUE = /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const secs = (h: string | undefined, m: string, s: string) => (h ? +h * 3600 : 0) + +m * 60 + +s;
const stamp = (t: number) => {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  const mm = String(m).padStart(2, "0"), ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const SPEAKER = /^([\p{Lu}][\p{L}\p{M}.'’-]*(?:\s+[\p{L}\p{M}.'’()-]+){0,4}):\s+(.*)$/su;

export function parseTranscript(name: string, raw: string): ParsedTranscript {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cues = /\.(vtt|srt)$/i.test(name) || /^WEBVTT/.test(text) || text.split("\n").slice(0, 12).some((l) => CUE.test(l));
  if (!cues) return { text: text.trim(), durationMin: null };

  type Turn = { at: number; who: string; words: string[] };
  const turns: Turn[] = [];
  let end = 0;
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => CUE.test(l));
    if (at < 0) continue; // the header, a NOTE or a STYLE block
    const m = CUE.exec(lines[at])!;
    const from = secs(m[1], m[2], m[3]);
    end = Math.max(end, secs(m[5], m[6], m[7]));
    const body = lines.slice(at + 1).join(" ").trim();
    if (!body) continue;
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(body)?.[1]?.trim();
    let words = body.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
    let who = voice ?? "";
    if (!who) { const sp = SPEAKER.exec(words); if (sp) { who = sp[1]; words = sp[2]; } }
    if (!words) continue;
    const last = turns[turns.length - 1];
    if (last && (who ? last.who === who : from - last.at < 30 || !last.who)) {
      // (rolling captions repeat the line before)
      if (last.words[last.words.length - 1] !== words && (who || from - last.at < 30)) { last.words.push(words); continue; }
      if (last.words[last.words.length - 1] === words) continue;
    }
    turns.push({ at: from, who, words: [words] });
  }
  if (!turns.length) return { text: text.trim(), durationMin: null };
  return {
    text: turns.map((t) => `[${stamp(t.at)}] ${t.who ? `${t.who}: ` : ""}${t.words.join(" ")}`).join("\n\n"),
    durationMin: end ? Math.max(1, Math.round(end / 60)) : null,
  };
}

export interface TranscriptLine { at: string | null; who: string | null; text: string }
/** For showing: who spoke, when, and what they said. */
export function transcriptLines(text: string): TranscriptLine[] {
  return text.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const t = /^\[((?:\d+:)?\d{1,2}:\d{2})\]\s*/.exec(l);
    const rest = t ? l.slice(t[0].length) : l;
    const sp = SPEAKER.exec(rest);
    return { at: t?.[1] ?? null, who: sp?.[1] ?? null, text: sp ? sp[2] : rest };
  });
}
