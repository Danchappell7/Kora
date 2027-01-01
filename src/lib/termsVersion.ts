/* The date of the Terms everybody is asked to agree to once ("2027-01-15"), or null: nobody is asked. It stays null until the owner has said
   yes to the text. Then it's the day the new text is on the website, and it's moved on only when the Terms change enough to ask again.
   (The phones' tests are built with a date of their own: app/ci/pretend.mjs.) */
const ASKED_SINCE: string | null = null;

export const TERMS_VERSION: string | null = ASKED_SINCE ?? ((import.meta.env.VITE_TERMS_VERSION as string | undefined) || null);
