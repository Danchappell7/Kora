/* The typefaces, asked for beside the page. As an @import in kanbo.css they held every page back, blank, for as long as
   Google's font host took to answer. */
const sheet = document.createElement("link");
sheet.rel = "stylesheet";
sheet.href = "https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&family=Manrope:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap";
document.head.append(sheet);
