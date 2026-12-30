/* The typeface, asked for beside the page. As an @import in kanbo.css they held every page back, blank, for as long as
   Google's font host took to answer. */
const sheet = document.createElement("link");
sheet.rel = "stylesheet";
sheet.href = "https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&display=swap";
document.head.append(sheet);
