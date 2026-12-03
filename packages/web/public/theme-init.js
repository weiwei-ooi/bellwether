// Applies the saved theme before first paint (no flash). Static file, no data from the page.
(function () {
  try {
    var t = localStorage.getItem("bw-theme");
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  } catch (e) {}
})();
