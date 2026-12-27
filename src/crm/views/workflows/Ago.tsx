/* KANBO CRM — when something happened. The server's clock can be a moment ahead of this one, and a line that was here before
   a new run took it over keeps an old "now": neither may read "in a moment". */
import { RelTime } from "../../kit";
export function Ago({ iso }: { iso: string }): JSX.Element { return <RelTime key={iso} iso={Date.parse(iso) > Date.now() ? new Date().toISOString() : iso} />; }
