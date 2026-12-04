// Applies the saved theme before first paint (no flash). Static file, no data from the page.
(function () {
  try {
    var t = localStorage.getItem("bw-theme");
    if (t === "light" || t === "dark") {
      document.documentElement.setAttribute("data-theme", t);
      // The phone toolbar colour too (ThemeToggle keeps it in step after load).
      var c = t === "dark" ? "#141412" : "#f7f6f2";
      var metas = document.querySelectorAll('meta[name="theme-color"]');
      for (var i = 0; i < metas.length; i++) metas[i].setAttribute("content", c);
    }
  } catch (e) {}
})();
