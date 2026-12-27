/* KANBO CRM — ready-made sequences to begin from, in Kanbo's own words. [Square brackets] are for the writer to fill in. */
import type { SequenceStep } from "../../../../supabase/functions/_shared/crm/types";

export interface Starter { id: string; name: string; about: string; steps: Omit<SequenceStep, "id">[] }
export const STARTERS: Starter[] = [
  {
    id: "hello", name: "First hello", about: "Three short emails to someone who doesn't know you yet.",
    steps: [
      { delayDays: 0, reply: false, subject: "A quick question for {{company.name|you}}", body: "Hi {{first_name|there}},\n\nI'm {{sender.first_name}}. We help teams like {{company.name|yours}} with [the one thing you do].\n\nThe reason I'm writing to you: [what you noticed about them].\n\nIs this something you're looking at this quarter? A yes or a no is just as useful to me.\n\nThanks,\n{{sender.first_name}}" },
      { delayDays: 3, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nOne thing I left out: [a result a similar customer had, with a number].\n\nIf it would help, I can show you how they did it in 15 minutes. Does any morning next week suit?\n\n{{sender.first_name}}" },
      { delayDays: 5, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nI don't want to crowd your inbox, so this is the last one from me.\n\nIf someone else at {{company.name|your company}} looks after this, I'd be grateful for a name. And if the timing is wrong, tell me when to come back and I will.\n\nAll the best,\n{{sender.first_name}}" },
    ],
  },
  {
    id: "after-meeting", name: "After a first meeting", about: "Thank them, share what you promised, and agree what happens next.",
    steps: [
      { delayDays: 0, reply: false, subject: "Good to meet you, {{first_name|and thank you}}", body: "Hi {{first_name|there}},\n\nThank you for your time. What I took away:\n\n1. [What matters most to them]\n2. [What's in the way]\n3. [What we agreed]\n\nHave I got that right? I'll send [what you promised] by [day].\n\n{{sender.first_name}}" },
      { delayDays: 2, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nHere's what I promised: [the link].\n\nIf you only have two minutes, look at [the best part]. What questions does it leave you with?\n\n{{sender.first_name}}" },
      { delayDays: 4, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nWho else at {{company.name|your end}} should see this before you decide? I'm happy to join a short call with them so you don't have to repeat it all.\n\n{{sender.first_name}}" },
    ],
  },
  {
    id: "gone-quiet", name: "Gone quiet", about: "Two calm nudges for a deal that has stopped moving.",
    steps: [
      { delayDays: 0, reply: false, subject: "Where we got to", body: "Hi {{first_name|there}},\n\nWe last spoke about [what you were working on together], and I haven't heard where it landed.\n\nWhich is closest?\n\nA. Still on, just busy\nB. Later in the year\nC. Not going ahead\n\nA single letter is fine.\n\n{{sender.first_name}}" },
      { delayDays: 6, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nI'll take this off my list for now so I'm not chasing you. Nothing is lost: write back whenever it's useful and we'll pick up from where we were.\n\n{{sender.first_name}}" },
    ],
  },
  {
    id: "event", name: "Met at an event", about: "Follow up while they still remember the conversation.",
    steps: [
      { delayDays: 0, reply: false, subject: "From [the event]", body: "Hi {{first_name|there}},\n\nIt was good to talk at [the event]. You mentioned [what they said], and I said I'd send [what you offered]: here it is.\n\nWould a proper conversation be useful? I have [day] and [day] free.\n\n{{sender.first_name}}" },
      { delayDays: 4, reply: true, subject: "", body: "Hi {{first_name|there}},\n\nHow was the rest of [the event]? If you'd like to carry on where we left off, tell me a day that works and I'll fit around you.\n\n{{sender.first_name}}" },
    ],
  },
  {
    id: "check-in", name: "Customer check-in", about: "Ask how it's going, a month apart, before they have to ask you.",
    steps: [
      { delayDays: 0, reply: false, subject: "How is it going, {{first_name|honestly}}?", body: "Hi {{first_name|there}},\n\nYou've been with us a little while now. What's working, and what's getting on your nerves?\n\nI read every reply myself.\n\n{{sender.first_name}}" },
      { delayDays: 20, reply: false, subject: "One idea for {{company.name|your team}}", body: "Hi {{first_name|there}},\n\nA customer much like you has started [what they do differently]. It saves them [what it saves].\n\nWould you like me to show your team?\n\n{{sender.first_name}}" },
    ],
  },
];
