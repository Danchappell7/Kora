/* A cell that shows something of a linked record (Company › Industry) is edited there: the row its value is kept on, or why it can't be reached from here. */
import type { Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { resolve, targetOf } from "../../../../supabase/functions/_shared/crm/filter";
import type { EvalCtx } from "../../contracts";
import type { GridColumn } from "./GridParts";
import { stored } from "./edits";

type Cell = Pick<GridColumn, "col" | "linked">;
export function rowBehind(row: Row, column: Cell, ctx: EvalCtx): { row: Row } | { why: string } {
  if (!column.linked) return { row };
  const to = targetOf(row, column.col, ctx);
  if ("why" in to) return to;
  const record = ctx.record(to.recordId);
  return record ? { row: { record, entry: null } } : { why: "The linked record is still loading." };
}
/** What a cell that can be edited holds, wherever it's kept. */
export function valueIn(row: Row, column: Cell & Pick<GridColumn, "attr">, ctx: EvalCtx): Value | null {
  const at = column.attr ? rowBehind(row, column, ctx) : { why: "" };
  return "row" in at ? stored(at.row, column.attr!) : resolve(row, column.col, ctx);
}
