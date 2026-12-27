/* The calculations' names: in the menu, and beside the figure. */
import type { Calc } from "../../../../supabase/functions/_shared/crm/types";
export const CALC_LABELS: Record<Calc, string> = {
  none: "None", count: "Count", empty: "Empty", filled: "Filled", percent_filled: "Percent filled", unique: "Different values",
  sum: "Total", avg: "Average", median: "Median", min: "Smallest", max: "Largest", range: "Range", earliest: "Earliest", latest: "Latest", checked: "Ticked", unchecked: "Not ticked",
};
export const CALC_SHORT: Record<Calc, string> = {
  none: "", count: "Count", empty: "Empty", filled: "Filled", percent_filled: "Filled", unique: "Different",
  sum: "Total", avg: "Average", median: "Median", min: "Smallest", max: "Largest", range: "Range", earliest: "Earliest", latest: "Latest", checked: "Ticked", unchecked: "Not ticked",
};
