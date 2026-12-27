(function () {
  "use strict";

  var THEME_KEY = "tomato_theme";
  var theme = null;

  try {
    var saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") {
      theme = saved;
    }
  } catch (_err) {
    theme = null;
  }

  if (!theme) {
    var prefersDark =
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    theme = prefersDark ? "dark" : "light";
  }

  document.documentElement.setAttribute("data-theme", theme);
})();
