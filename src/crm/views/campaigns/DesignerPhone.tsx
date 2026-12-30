/* ============================================================
   KANBO CRM — Campaigns: the designer on a phone. The email's blocks in a
   list, in the order they're read: drag one by its grip, press one to change
   it in a sheet of its own, words and all.
   ============================================================ */
import type { Block, ColumnsBlock, Design, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { Icon } from "../../../components/primitives";
import type { TokenDef } from "../../kit";
import { Grip, SortList } from "../settings/bits";
import { Glyph, nameOf, saysWhat, titleOf, type Spot } from "./blocks";
import type { Upload } from "./PictureField";

interface ListProps { design: Design; tokens: TokenDef[]; problems: ReadonlyMap<string, Problem>; uploads: Record<string, Upload>; onOpen(id: string): void; onMove(id: string, to: Spot): void; onAdd(s: Spot, by: HTMLElement): void }
export function PhoneList({ design, ...p }: ListProps) {
  return (
    <SortList className="kcm-d-plist" label="Blocks in this email" items={design.blocks} keyOf={(b) => b.id} nameOf={(b) => titleOf(b, p.tokens).replace(/[.…]+$/, "")} onMove={(from, to) => p.onMove(design.blocks[from].id, { list: null, at: to > from ? to + 1 : to })}>
      {(b, handle) => (<>
        <div className="kcm-d-prow"><Grip {...handle} /><RowMain block={b} {...p} /></div>
        {b.type === "columns" && <Sides block={b} {...p} />}
      </>)}
    </SortList>
  );
}
function RowMain({ block, tokens, problems, uploads, onOpen }: { block: Block } & Omit<ListProps, "design">) {
  const says = saysWhat(block, tokens), problem = problems.get(block.id), up = uploads[block.id];
  return (
    <button type="button" className="kcm-d-pmain" data-id={block.id} data-problem={problem?.level} onClick={() => onOpen(block.id)}>
      {block.type === "image" && (up?.look || block.url) ? <img src={up?.look || block.url} alt="" /> : <span className="kcm-d-picon"><Glyph name={block.type} size={18} /></span>}
      <span><b>{nameOf(block.type)}</b><em>{up ? (up.error ? "It didn’t arrive" : "Uploading…") : problem ? problem.message : says || (block.type === "logo" || block.type === "divider" ? "" : "Nothing yet")}</em></span>
      {problem ? <Icon name="alert" size={16} sw={1.75} /> : <Icon name="chevronRight" size={16} sw={1.75} />}
    </button>
  );
}
function Sides({ block, onAdd, ...p }: { block: ColumnsBlock } & Omit<ListProps, "design">) {
  return (
    <div className="kcm-d-psides">
      {(["left", "right"] as const).map((side) => (
        <div key={side} role="group" aria-label={side === "left" ? "Left column" : "Right column"}>
          <p>{side === "left" ? "Left" : "Right"}</p>
          {block[side].map((c) => <RowMain key={c.id} block={c} onAdd={onAdd} {...p} />)}
          <button type="button" className="kcm-d-padd" aria-label={`Add a block to the ${side} column`} onClick={(e) => onAdd({ list: { id: block.id, side }, at: block[side].length }, e.currentTarget)}><Icon name="plus" size={14} sw={2} />Add</button>
        </div>
      ))}
    </div>
  );
}
