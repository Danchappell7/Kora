/* The typeface, asked for beside the page. As an @import in kanbo.css they held every page back, blank, for as long as
   Google's font host took to answer. (The iPhone and Android app has it packed in: vite.config.ts, app/ci/pack.mjs.) */
import { isNative } from "../lib/native";

if (!isNative()) {
  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = "https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&display=swap";
  document.head.append(sheet);
}
