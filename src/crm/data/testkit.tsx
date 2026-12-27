/* ============================================================
   KANBO CRM — a demo workspace for component tests.

     const { Wrapper, backend } = makeTestCrm();
     render(<Thing />, { wrapper: Wrapper });

   The model is there on the first render (no waiting for boot); records and
   side data arrive a tick later, so use `await screen.findBy…`. `backend` is
   the demo backend: spy on it (vi.spyOn(backend, "sendEmail")), read what was
   saved (await backend.records(id)), or make the next call fail
   (backend.failNext("saveRecords", new CrmError(…))).
   ============================================================ */
import { type ReactNode } from "react";
import type { Attribute, CrmObject, CrmRecord } from "../../../supabase/functions/_shared/crm/types";
import { ToastProvider } from "../../components/Toast";
import { createDemoBackend, type DemoBackend, type DemoOptions } from "./demoBackend";
import type { CrmEngine } from "./engine";
import { CrmProvider } from "./store";

export interface TestCrmOptions extends DemoOptions { workspaceId?: string }

export interface TestCrm {
  Wrapper: (p: { children: ReactNode }) => JSX.Element;
  backend: DemoBackend;
  workspaceId: string;
  /** the store, once something has rendered */
  engine: () => CrmEngine;
  /** commits deletes still waiting behind an Undo toast, and waits for every save */
  flush: () => Promise<void>;
  // shorthands into the demo's data (by slug, by title, by name)
  object: (slug: string) => CrmObject;
  attr: (objectSlug: string, attrSlug: string) => Attribute;
  record: (name: string) => CrmRecord;
}

export function makeTestCrm(opts: TestCrmOptions = {}): TestCrm {
  const workspaceId = opts.workspaceId ?? "ws-foundrise";
  const backend = createDemoBackend({ quiet: true, ...opts });
  const boot = backend.bootSync(workspaceId);
  let engine: CrmEngine | null = null;
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <ToastProvider>
      <CrmProvider workspaceId={workspaceId} backend={backend} boot={boot} engineRef={(e) => { engine = e; }}>{children}</CrmProvider>
    </ToastProvider>
  );
  const get = () => { if (!engine) throw new Error("Render something inside Wrapper first."); return engine; };
  return {
    Wrapper, backend, workspaceId, engine: get,
    flush: () => get().flush(),
    object: (slug) => boot.objects.find((o) => o.slug === slug)!,
    attr: (o, a) => { const id = boot.objects.find((x) => x.slug === o)!.id; return boot.attributes.find((x) => x.objectId === id && x.slug === a)!; },
    record: (name) => backend.recordByName(name),
  };
}
