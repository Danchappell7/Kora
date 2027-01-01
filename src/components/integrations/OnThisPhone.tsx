/* Settings › Shortcuts in the phone app: the ways to Kanbo that don't start with opening it. (The website shows its keys there,
   SettingsModal.) What Android lets an app offer has a button: KanboPlugin.java asks the phone, and the phone asks the person. The rest
   says where it is. An iPhone lets no app offer any of it. */
import { useEffect, useState } from "react";
import { Button, Icon, Pill, Toggle } from "../primitives";
import { inHand, isIPad, phone, platform, setVibrates, vibrates } from "../../lib/native";
import { useKnown } from "../../hooks/useKnown";
import { SetGroup, SetIntro, SetRow } from "./settingsBits";

export function OnThisPhone() {
  const iphone = platform() === "ios", known = useKnown();
  const [can, setCan] = useState<{ widget?: unknown; tile?: unknown }>({});
  const [tile, setTile] = useState(false);
  const [feel, setFeel] = useState(vibrates);
  useEffect(() => {
    if (iphone) return;
    let here = true;
    phone("Kanbo", "offers").then((c) => { if (here) setCan(c); }, () => { /* an app from before it could */ });
    return () => { here = false; };
  }, [iphone]);
  const add = (what: string, press: () => void) => <Button size="sm" variant="secondary" aria-label={`Add ${what}`} onClick={press}>Add</Button>;
  const icon = (name: "plus" | "send" | "message" | "sun" | "sliders" | "kanbo" | "phone") => <Icon name={name} size={16} />;
  const share = <SetRow icon={icon("send")} label="Share" desc="Press Share in another app and pick Kanbo. A page’s address goes into the task’s notes; pictures and files go on the task when you next open Kanbo." />;
  const held = <SetRow icon={icon("kanbo")} label="Kanbo’s icon" desc="Touch and hold it for New task, Search and Inbox." />;

  return (
    <>
      <SetIntro>Quicker ways to Kanbo, without opening it first.</SetIntro>
      <SetGroup title="Add a task from anywhere">
        {/* (Kanbo's icon only opens it. The others ask the server, with this phone's key) */}
        {!known ? null : iphone ? (
          <>
            <SetRow icon={icon("message")} label="Siri" desc={`Say “Add a task in Kanbo”, on a locked ${inHand()} too. Or ask “What’s on today in Kanbo?”`} />
            <SetRow icon={icon("sliders")} label={`Control Center, Lock Screen${isIPad() ? "" : ", Action button"}`} desc="Where you choose their controls, look for Kanbo and pick “Add a Task”." />
          </>
        ) : (
          <>
            <SetRow icon={icon("sliders")} label="Quick settings" desc={can.tile || tile ? "Swipe down from the top and press “Add a task”, in any app." : "Swipe down from the top twice, press the pencil and drag “Add a task” up."}>
              {tile ? <Pill tone="ok">Added</Pill> : can.tile ? add("“Add a task” to quick settings", () => { phone("Kanbo", "tile").then((a) => setTile(a.added === true), () => {}); }) : null}
            </SetRow>
          </>
        )}
        {known && share}
        {held}
      </SetGroup>
      {known && <SetGroup title="Your day at a glance">
        <SetRow icon={icon("sun")} label="Today on your Home Screen"
          desc={iphone ? "Touch and hold the Home Screen, press Edit, then Add Widget, and look for Kanbo. You tick tasks off right there."
            : can.widget ? "What’s due today. You tick tasks off right there." : "Touch and hold the Home Screen, press Widgets and look for Kanbo. You tick tasks off right there."}>
          {!iphone && can.widget ? add("Today to your Home Screen", () => { phone("Kanbo", "widget").catch(() => {}); }) : null}
        </SetRow>
        {iphone && <SetRow icon={icon("phone")} label="Today on your Lock Screen" desc="Touch and hold the Lock Screen, press Customise, then the space above or below the time, and look for Kanbo." />}
      </SetGroup>}
      <SetGroup title="Under your finger">
        <Toggle checked={feel} label="Vibrate" description="A light tap when you tick something off or pick something up." onChange={(on) => { setVibrates(on); setFeel(on); if (on) navigator.vibrate?.(8); }} />
      </SetGroup>
    </>
  );
}
