/* ============================================================
   KANBO CRM — Campaigns: the way to the sheet "Choose from Canva"
   (CanvaPicker.tsx). It's its own piece of code: nobody who doesn't open it
   downloads it.
   ============================================================ */
import { Suspense } from "react";
import { ErrorBoundary } from "../../../components/ErrorBoundary";
import { chunk, lazyComponent } from "../../../lib/lazyLoad";
import { Skeleton } from "../../kit";
import { Sheet } from "../email/ui";
import type { CanvaPickerProps } from "./CanvaPicker";

export const pickerChunk = chunk(() => import("./CanvaPicker"));
const Picker = lazyComponent(pickerChunk, (m) => m.CanvaPicker, "CanvaPicker");
export const ChooseFromCanva = (p: CanvaPickerProps): JSX.Element => (
  <ErrorBoundary inline floating name="Choose from Canva" onHome={p.onClose} homeLabel="Close">
    <Suspense fallback={<Sheet open onClose={p.onClose} width={760} label="Choose from Canva" title="Choose from Canva"><Skeleton kind="cards" label="Loading" /></Sheet>}><Picker {...p} /></Suspense>
  </ErrorBoundary>
);
