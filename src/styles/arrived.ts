/* Safari puts a stylesheet that has arrived into effect only once no other one is on its way (WebKit's
   Scope::didRemovePendingStylesheet). A page opened while the typeface's sheet, or another page's fetched ahead, was
   still coming stood there without its own styles, and the Calendar opened at midnight. It does look again when a
   stylesheet leaves the page, whatever is still coming: so an empty one does, whenever one has arrived without effect. */
document.addEventListener("load", (e) => {
  const link = e.target;
  if (!(link instanceof HTMLLinkElement) || !link.sheet || [...document.styleSheets].includes(link.sheet)) return;
  const nothing = document.createElement("style");
  document.head.append(nothing); nothing.remove();
}, true);
export {};
