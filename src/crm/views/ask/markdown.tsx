/* Answers as real headings, lists and tables. Nothing in an answer is ever HTML: text becomes text, and only
   web, mail, phone and CRM links become links. */
import { Fragment, type ReactNode } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

export interface MdContext {
  /** a name for a record mentioned in the text; null when it isn't one we know */ record?(id: Id, text: string): ReactNode | null;
  /** a link to something else in the CRM: a note, an email, a meeting, a task; null when the address isn't ours */ thing?(href: string, text: string): ReactNode | null;
}
const CRM = /^\/crm(\/|$|\?)/, RECORD = /^\/crm\/o\/[^/]+\/[0-9a-f-]{36}/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const INLINE = /(`[^`\n]+`)|\[([^\]\n]+)\]\(([^)\s]+)\)|(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\4|(?<![\w*])([*_])(?=\S)([^*_\n]+?)(?<=\S)\6(?![\w*])|~~(?=\S)([^~\n]+)~~|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
export function inline(src: string, ctx: MdContext = {}, key = ""): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    if (m.index! > at) out.push(src.slice(at, m.index));
    const k = `${key}${m.index}`;
    if (m[1]) out.push(<code key={k}>{m[1].slice(1, -1)}</code>);
    else if (m[2] != null) out.push(link(m[2], m[3], ctx, k));
    else if (m[4]) out.push(<strong key={k}>{inline(m[5], ctx, `${k}.`)}</strong>);
    else if (m[6]) out.push(<em key={k}>{inline(m[7], ctx, `${k}.`)}</em>);
    else if (m[8] != null) out.push(<s key={k}>{m[8]}</s>);
    else if (m[9]) out.push(link(m[9], m[9], ctx, k));
    at = m.index! + m[0].length;
  }
  if (at < src.length) out.push(src.slice(at));
  return out;
}
function link(text: string, href: string, ctx: MdContext, key: string): ReactNode {
  const id = UUID.exec(href)?.[0], page = CRM.test(href);
  // a record is its own chip, whether the link is its id or its page; anything else of ours opens itself
  if (id && !/^https?:/i.test(href) && (!page || RECORD.test(href))) { const chip = ctx.record?.(id, text); if (chip) return <Fragment key={key}>{chip}</Fragment>; }
  const thing = ctx.thing?.(href, text);
  if (thing) return <Fragment key={key}>{thing}</Fragment>;
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(href)) return <Fragment key={key}>{text}</Fragment>;
  return <a key={key} href={href} title={href} target="_blank" rel="noreferrer noopener">{text}</a>;
}

/** The records an answer already links to in its own words. */
export function linkedIn(text: string): Set<Id> {
  const out = new Set<Id>();
  for (const m of text.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)) { const id = /^https?:/i.test(m[1]) || (CRM.test(m[1]) && !RECORD.test(m[1])) ? null : UUID.exec(m[1])?.[0]; if (id) out.add(id); }
  return out;
}
/** An answer to paste somewhere else: a record is its name, never its id. Web links keep their address. */
export const forCopying = (text: string) => text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, name: string, href: string) => (/^(https?:\/\/|mailto:|tel:)/i.test(href) ? all : name));

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const BULLET = /^(\s*)(?:[-*+•]|(\d+)[.)])\s+(.*)$/;

interface Item { text: string; sub: Item[]; ordered: boolean; start?: number; subOrdered?: boolean }
export function Markdown({ text, ...ctx }: { text: string } & MdContext) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i], k = out.length;
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(<pre key={k} tabIndex={0}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) { const Tag = h[1].length <= 2 ? "h3" : "h4"; out.push(<Tag key={k}>{inline(h[2], ctx)}</Tag>); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={k} />); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ""));
      out.push(<blockquote key={k}><Markdown text={body.join("\n")} {...ctx} /></blockquote>);
      continue;
    }
    if (line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const head = cells(line), align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : undefined));
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      // figures line up on the right even when the table doesn't say so
      const numeric = head.map((_, c) => rows.length > 0 && rows.every((r) => /^[-+£$€]?\s*[\d,.]+\s*(%|k|m|bn|days?)?$/i.test((r[c] ?? "").replace(/\*\*/g, ""))));
      const side = (c: number) => align[c] ?? (numeric[c] ? "right" : undefined);
      out.push(
        <div key={k} className="kcg-md-table" tabIndex={0} role="region" aria-label="Table">
          <table><thead><tr>{head.map((c, j) => <th key={j} scope="col" style={{ textAlign: side(j) }}>{inline(c, ctx)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, j) => <td key={j} data-num={numeric[j] || undefined} style={{ textAlign: side(j) }}>{inline(r[j] ?? "", ctx)}</td>)}</tr>)}</tbody></table>
        </div>);
      continue;
    }
    if (BULLET.test(line)) {
      const root: Item[] = [];
      const ordered = /^\s*\d/.test(line), start = Number(BULLET.exec(line)![2]) || undefined;
      const base = /^\s*/.exec(line)![0].length;
      for (; i < lines.length; i++) {
        const m = BULLET.exec(lines[i]);
        if (m) {
          if (m[1].length <= base && root.length && !!m[2] !== ordered) break;   // a list of the other kind starts
          const item: Item = { text: m[3], sub: [], ordered: !!m[2] };
          if (m[1].length > base + 1 && root.length) root[root.length - 1].sub.push(item); else root.push(item);
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && root.length) root[root.length - 1].text += ` ${lines[i].trim()}`;
        else if (!lines[i].trim() && BULLET.test(lines[i + 1] ?? "")) continue;
        else break;
      }
      const draw = (items: Item[], ol: boolean, from?: number): ReactNode => {
        const li = items.map((x, n) => <li key={n}>{inline(x.text, ctx)}{x.sub.length > 0 && draw(x.sub, x.sub[0].ordered)}</li>);
        return ol ? <ol start={from}>{li}</ol> : <ul>{li}</ul>;
      };
      out.push(<Fragment key={k}>{draw(root, ordered, start)}</Fragment>);
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*>)/.test(lines[i]) && (para.length === 0 || !BULLET.test(lines[i])); i++) para.push(lines[i].trim());
    out.push(<p key={k}>{para.flatMap((l, n) => (n ? [<br key={`b${n}`} />, ...inline(l, ctx, `${n}:`)] : inline(l, ctx, `${n}:`)))}</p>);
  }
  return <>{out}</>;
}
