/* What a control deep in the side panel may need from the editor around it. */
import { createContext } from "react";
import type { WebhookSample } from "./Webhook";
export interface EditorCtx { readOnly: boolean; /** published and on, so a request to its address starts a run */ live: boolean; setSample(s: WebhookSample): void }
export const EditorContext = createContext<EditorCtx | null>(null);
