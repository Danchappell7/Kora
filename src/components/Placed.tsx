/* A task that waited on the phone for a connection is in, but not in the project that was chosen for it (lib/places): one line says so,
   over whichever area is open. And while this is here, the phone's own window for a new task knows their projects. */
import { useEffect } from "react";
import { arrive } from "../lib/native";
import { keepPlaces } from "../lib/places";
import { useToast } from "./Toast";

export function Placed({ uid }: { uid: string | null }) {
  const { action, toast } = useToast();
  useEffect(() => keepPlaces(uid, ({ words, title, task }) => {
    const line = title ? `“${title}” was added. ${words}` : words;
    if (task) action(line, "Open", () => arrive(`/?task=${task}`), { key: `placed:${task}` }); else toast(line, "info");
  }), [uid, action, toast]);
  return null;
}
