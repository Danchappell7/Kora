/* Sample data only. On the live site Kanbo and its CRM share one database; their samples are two, each in its own area. Once
   the sample CRM has been opened in this page, this is how Kanbo's sample shows what the live site would: the CRM's tasks,
   and what each is about. (Filled in by src/crm/data/demoInKanbo.ts, so nobody with a real account downloads that.) */
import type { Project, Task } from "../data/types";
import type { AboutRecord, CrmsHere } from "./crmInKanbo";

export interface SampleCrm {
  tasks(): Task[];
  projects(): Project[];
  here(): CrmsHere;
  about(taskId: string): AboutRecord[];
  /** a repeating task's next one is about the same records */
  carry(from: string, to: string): void;
}
let sample: SampleCrm | null = null;
export const noteSampleCrm = (s: SampleCrm | null): void => { sample = s; };
export const sampleCrm = (): SampleCrm | null => sample;
