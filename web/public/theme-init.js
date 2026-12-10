(function () {
  try {
    var stored = localStorage.getItem("dn42-color-scheme");
    var meta = document.querySelector('meta[name="color-scheme"]');
    var isDark =
      stored === "dark" ||
      (stored !== "light" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (meta) {
      meta.setAttribute(
        "content",
        stored === "dark" || stored === "light" ? stored : "light dark",
      );
    }
    document.documentElement.classList.toggle("dark", isDark);
  } catch (err) {
    void err;
  }
})();
