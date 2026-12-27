/* ============================================================
   KANBO CRM KIT: the props that contracts.ts leaves to the kit.
   The rest (ValueViewProps, FilterEditorProps…) live in contracts.ts;
   index.ts exports both, so a screen needs one import.
   ============================================================ */
import type { ReactNode, RefObject } from "react";
import type {
  Attribute, AttrOption, AttrType, ColumnFormat, ColumnRef, CrmRecord, FilterGroup, Id, IsoTime, Level, OptionColor, Row, Strength, Value,
} from "../../../supabase/functions/_shared/crm/types";
import type { ColumnPickerProps as BaseColumnPickerProps, FilterEditorProps as BaseFilterEditorProps, MenuItem, MemberPickerProps as BaseMemberPickerProps, Src, TokenFieldProps as BaseTokenFieldProps, ValueViewProps as BaseValueViewProps } from "../contracts";

/** `format`: how this view shows the column (ViewColumn.format), over the attribute's own number or date style. */
export interface ValueViewProps extends BaseValueViewProps { format?: ColumnFormat | null }
export interface ColumnPickerProps extends Omit<BaseColumnPickerProps, "onCreate"> {
  /** offers "New attribute", and hands over what was typed to look for it */ onCreate?(typed?: string): void;
  /** the columns already on screen: ticked, so nobody adds one twice */ shown?: ColumnRef[];
  /** "Time in stage" for each status (on; a filter kept for a workflow turns it off) */ since?: boolean;
}
export interface FilterEditorProps extends BaseFilterEditorProps {
  /** how many rows match now */ matches?: number;
  /** who "Current user" stands for here, when it isn't whoever is looking: "whoever publishes this workflow" */ me?: string;
  /** offers "Time in stage" (a view can work it out; a workflow and a rule can't, so it's off unless asked for) */ since?: boolean;
  /** a table's or a board's own filter: conditions on an archived attribute are kept, not shown */ view?: boolean;
}
export interface TokenFieldProps extends Omit<BaseTokenFieldProps, "onChange"> {
  /** the plain text; with `rich`, the same words as clean email HTML beside it ("" when there are none) */
  onChange(text: string, html?: string): void;
  /** bold, italic, links and lists (always several lines) */ rich?: boolean;
  /** rich: the formatted words to show. Without them the plain text opens as paragraphs. */ html?: string | null;
  /** look, don't type */ disabled?: boolean;
}
export interface MemberPickerProps extends BaseMemberPickerProps { /** offers "Current user"; `me` says who that will be */ token?: boolean; me?: string; /** everyone but the person using it: who else may do something of theirs */ others?: boolean }

/** A label with its value under or beside it. Click (or Enter) edits in place; Enter, Tab or a click away saves. */
export interface ValueFieldProps {
  attr: Attribute;
  value: Value | null | undefined;
  onChange(v: Value | null): void;
  /** needed to show formulas, interactions and anything else worked out from the record */
  row?: Row;
  recordId?: Id;
  /** look, don't touch (no write access, or a read-only attribute) */
  readOnly?: boolean;
  /** a message under the field: what the save said, or "Fill this in" */
  error?: string | null;
  /** side (default): label left, value right, for side panels · stack: a form field with its input always open */
  layout?: "side" | "stack";
  label?: ReactNode; hideLabel?: boolean;
  onOpenRecord?(id: Id): void;
  /** stack: what's typed can't be read as a value (null once it can): hold the form back */
  onInvalid?(message: string | null): void;
  /** trailing slot in the label (value history, a menu) */
  extra?: ReactNode;
  autoFocus?: boolean;
}
export interface RecordChipProps { id: Id; /** the record, when you already have it (saves a lookup) */ record?: CrmRecord; onOpen?(id: Id): void; size?: "sm" | "md"; onRemove?(): void; /** -1 in a list that is one stop for Tab */ tabIndex?: number }
export interface RecordAvatarProps { record: (Pick<CrmRecord, "name" | "logoUrl" | "objectId"> & Partial<Pick<CrmRecord, "values">>) | undefined; size?: number }
export interface MemberChipProps { id: Id | null | undefined; size?: number; nameless?: boolean; onRemove?(): void }
export interface OptionPillProps { option: Pick<AttrOption, "title" | "color"> & Partial<AttrOption>; size?: "sm" | "md"; /** a status shows a filled dot */ dot?: boolean; onRemove?(): void }
export interface AttrIconProps { type: AttrType | "id" | "tasks" | "lists"; size?: number }
export interface ObjectIconProps { icon: string; color: OptionColor; size?: number }
export interface StrengthMeterProps { value: Strength; label?: boolean }
export interface MenuProps {
  anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void; items: MenuItem[];
  align?: "start" | "end"; side?: "bottom" | "top"; label?: string;
  /** a search box on top; by default only shown for long menus (12+) */
  search?: boolean; searchPlaceholder?: string; width?: number;
}
export interface ConfirmQuestion { title: string; body?: ReactNode; action: string; danger?: boolean; cancel?: string; /** the person types this word first (for what can't be undone) */ typed?: string }
export interface DatePickerProps {
  /** "2026-12-26", or an ISO time with `withTime` */
  value: string | null; onChange(v: string | null): void;
  anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void;
  withTime?: boolean; label?: string; clearable?: boolean; min?: string; initialText?: string;
}
export interface RelTimeProps { iso: IsoTime | null | undefined; /** "3 days ago" (default) or the date in words, with the other in its tooltip */ mode?: "ago" | "date"; className?: string }
export interface SkeletonProps { rows?: number; kind?: "rows" | "cards" | "text"; label?: string }
export interface LevelPickerProps { value: Level; onChange(l: Level): void; label: string; disabled?: boolean; /** hide "No access" and friends */ min?: Level; max?: Level; /** it's for an object or a list: say what each level allows in its records */ records?: boolean }
export interface IconPickerProps { value: string; color?: OptionColor; onChange(icon: string): void; onColor?(c: OptionColor): void; label?: string; disabled?: boolean }
export interface ColorPickerProps { value: OptionColor; onChange(c: OptionColor): void; label?: string; size?: "sm" | "md" }
export interface FilterChipsProps {
  src: Src; value: FilterGroup | null; onChange(f: FilterGroup | null): void;
  /** "Matches 128" beside the chips */ matches?: number;
  /** more of them may still be on their way: that's how many there are so far */ counting?: boolean;
  /** also draw the "Filter" button that adds one (default true) */ addable?: boolean;
}
export interface TokenDef { token: string; label: string; group?: string }
