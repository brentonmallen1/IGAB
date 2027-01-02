// Runs before the page is drawn, so a saved theme never flashes the other one first.
// With nothing saved, the page follows the system.
const look = {
  saved: null,
  system: matchMedia("(prefers-color-scheme: light)"),
  get light() {
    return this.saved ? this.saved === "light" : this.system.matches;
  },
  apply() {
    document.documentElement.dataset.theme = this.light ? "nord-light" : "nord";
    document.dispatchEvent(new Event("look"));
  },
  flip() {
    this.saved = this.light ? "dark" : "light";
    try {
      localStorage.setItem("igab-site-look", this.saved);
    } catch {
      // Storage is blocked: the choice lasts for this page.
    }
    this.apply();
  },
};
try {
  look.saved = localStorage.getItem("igab-site-look");
} catch {
  // Storage is blocked: follow the system.
}
look.system.addEventListener("change", () => look.apply());
look.apply();
