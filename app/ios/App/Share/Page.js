// What Safari hands over with a page that's shared into Kanbo: what it's called, its address, and the words that were selected on it.
// Safari runs this in the page (NSExtensionJavaScriptPreprocessingFile, in Info.plist); Share.swift gets the answer. Nothing else is read, and
// the page isn't changed.
var KanboPage = function () {};
KanboPage.prototype = {
  run: function (ask) {
    var said = { title: "", address: "", words: "" };
    try { said.title = String(document.title || ""); } catch (e) { /* a page without one */ }
    try { said.address = String(document.location.href || ""); } catch (e) { /* then Safari's own */ }
    // (Share.swift keeps 2,000 characters of them: a whole book needn't come)
    try { said.words = String(window.getSelection() || "").slice(0, 8000); } catch (e) { /* nothing selected */ }
    ask.completionFunction(said);
  }
};
var ExtensionPreprocessingJS = new KanboPage();
