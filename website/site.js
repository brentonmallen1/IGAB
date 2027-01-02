// On every page: the theme button, and the buttons that copy a command.
const $ = (selector) => document.querySelector(selector);

const nameLookButton = () => {
  $("#look").setAttribute("aria-label", look.light ? "Use the dark theme" : "Use the light theme");
};
$("#look").addEventListener("click", () => look.flip());
document.addEventListener("look", nameLookButton);
nameLookButton();

for (const button of document.querySelectorAll("[data-copy]")) {
  const label = button.textContent;
  button.addEventListener("click", async () => {
    const command = document.getElementById(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(command.textContent.trim());
      button.textContent = "Copied";
    } catch {
      // Copying is blocked: select the command, so the visitor's own copy key works.
      getSelection().selectAllChildren(command);
      button.textContent = "Command selected";
    }
    setTimeout(() => (button.textContent = label), 1800);
  });
}
