// The home page's two demos: envelopes to fund and cover, and what each feature sends out.

const PAYCHECK = 2400;
const DINNER = 165;
// Name, amount to assign, the note drawn in the envelope, and how many notes show.
const PLAN = [
  ["Rent", 1400, 100, 4],
  ["Groceries", 320, 20, 4],
  ["Electric", 95, 20, 2],
  ["Gas", 110, 20, 3],
  ["Dining out", 120, 20, 3],
  ["Car repairs", 75, 20, 2],
  ["Vacation", 130, 20, 3],
  ["Emergency fund", 150, 50, 3],
];
const DINING = PLAN.findIndex(([name]) => name === "Dining out");
const SHORT = DINNER - PLAN[DINING][1];
// How far down each note sits, and its tilt. The front notes are the last ones.
const LAYERS = [
  [2, -2.2],
  [7, 1.6],
  [12, -0.7],
  [16, 0.9],
];
const MAIN_BUTTON = {
  fund: "Assign the rest",
  funded: "Now go out to dinner",
  overspent: "Start over",
  covered: "Start over",
};

let envelopes;
let phase;

const money = (n) =>
  (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2 });
const unassigned = () => PAYCHECK - envelopes.reduce((sum, e) => sum + e.assigned, 0);
const canPress = (e, i) =>
  (phase === "fund" && !e.assigned) || (phase === "overspent" && i !== DINING);

const note = (value) => `
  <svg viewBox="0 0 200 96" preserveAspectRatio="none" aria-hidden="true">
    <rect x=".5" y=".5" width="199" height="95" rx="3" fill="#b9cbb0" stroke="#7f9a7a"/>
    <g fill="none" stroke="#64835f">
      <rect x="7" y="7" width="186" height="82" rx="2" stroke-width="1.2"/>
      <rect x="10" y="10" width="180" height="76" rx="1" stroke-width=".5"/>
      <ellipse cx="100" cy="48" rx="27" ry="32" fill="#a8bd9f"/>
      <ellipse cx="100" cy="48" rx="23" ry="28" stroke-width=".5"/>
      <path d="M48 20h18M48 24h18M48 28h13M134 20h18M134 24h18M139 28h13" stroke-width=".8"/>
    </g>
    <g fill="#3f5f3c" font-family="Georgia,serif" font-weight="700" font-size="15">
      <text x="14" y="26">${value}</text><text x="186" y="26" text-anchor="end">${value}</text>
    </g>
  </svg>`;

const notes = (value, count, side) =>
  LAYERS.slice(-count)
    .map(
      ([y, tilt], i) =>
        `<span class="nt" style="--y:${y}px;--r:${tilt * side}deg;transition-delay:${i * 60}ms">${note(value)}</span>`,
    )
    .join("");

$("#envs").innerHTML = PLAN.map(
  ([name, , value, count], i) => `
  <button type="button" class="env" data-i="${i}">
    <span class="bk"></span>${notes(value, count, i % 2 ? -1 : 1)}
    <span class="iou"><span>DINNER</span><span>${DINNER}.00</span></span>
    <span class="pk"><i></i></span>
    <span class="tx"><span class="n">${name}</span><span class="a num"></span><span class="s num"></span></span>
  </button>`,
).join("");
const buttons = [...document.querySelectorAll(".env")];

function status(e, i, available) {
  if (phase === "fund") return e.assigned ? "Funded" : `Put in $${PLAN[i][1]}`;
  if (available < 0) return "Overspent";
  if (phase === "overspent") return `Take $${SHORT}`;
  return e.spent ? "Covered" : "Available";
}

function draw(message) {
  if (message) $("#say").textContent = message;
  const left = unassigned();
  $("#left").textContent = money(left);
  $("#left").classList.toggle("z", left === 0);
  $("#go").textContent = MAIN_BUTTON[phase];
  buttons.forEach((button, i) => {
    const e = envelopes[i];
    const available = e.assigned - e.spent;
    button.classList.toggle("on", available > 0);
    button.classList.toggle("bad", available < 0);
    button.querySelector(".a").textContent = money(available);
    button.querySelector(".s").textContent = status(e, i, available);
    button.querySelector(".s").classList.toggle("pill2", canPress(e, i));
    button.setAttribute("aria-disabled", !canPress(e, i));
  });
}

function start() {
  // Rent arrives funded, so a visitor sees what a full envelope looks like.
  envelopes = PLAN.map(([, target], i) => ({ assigned: i ? 0 : target, spent: 0 }));
  phase = "fund";
  draw("Your $2,400 paycheck came in, and rent is taken care of. Now fill the other envelopes.");
}

function afterFunding() {
  if (unassigned()) return draw();
  phase = "funded";
  draw("Nothing left to assign. Now you know what each envelope can spend.");
}

function fly(from, to) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const x = b.left - a.left;
  const y = b.top - a.top;
  const flying = document.createElement("div");
  flying.className = "fly";
  flying.style.cssText = `left:${a.left + a.width * 0.06}px;top:${a.top}px;width:${b.width * 0.88}px;height:96px`;
  flying.innerHTML = note(20);
  document.body.append(flying);
  flying.animate(
    [
      { transform: "none", opacity: 1 },
      {
        transform: `translate(${x / 2}px,${y / 2 - 60}px) rotate(${x < 0 ? -9 : 9}deg)`,
        opacity: 1,
        offset: 0.5,
      },
      { transform: `translate(${x}px,${y + 20}px)`, opacity: 0 },
    ],
    { duration: 850, easing: "cubic-bezier(.5,0,.2,1)" },
  ).onfinish = () => flying.remove();
}

$("#envs").addEventListener("click", (event) => {
  const button = event.target.closest(".env");
  const i = buttons.indexOf(button);
  if (i < 0 || !canPress(envelopes[i], i)) return;
  if (phase === "fund") {
    fly($("#left"), button);
    envelopes[i].assigned = PLAN[i][1];
    afterFunding();
    return;
  }
  envelopes[i].assigned -= SHORT;
  envelopes[DINING].assigned += SHORT;
  phase = "covered";
  fly(button, buttons[DINING]);
  draw(
    `$${SHORT} moved from ${PLAN[i][0]} to Dining out. The plan changed, and the total still adds up.`,
  );
});

$("#go").addEventListener("click", () => {
  if (phase === "fund") {
    envelopes.forEach((e, i) => (e.assigned = PLAN[i][1]));
    afterFunding();
  } else if (phase === "funded") {
    phase = "overspent";
    envelopes[DINING].spent = DINNER;
    draw(
      `Dinner came to $${DINNER}, so Dining out is $${SHORT} short. Which envelope should cover it?`,
    );
  } else {
    start();
  }
});
start();

// What each feature sends out of the server. Keep this in step with privacy.html.
const FEATURES = [
  ["Bank sync", "SimpleFIN is asked for your transactions. Nothing from your budget is sent."],
  ["AI on your own server", null],
  ["House value lookup", "The address you ask about goes to RealtyAPI."],
  ["Update check", "GitHub is asked for the latest version number."],
];
const COUNTS = ["Nothing", "One thing", "Two things", "Three things"];

$("#tg").innerHTML = FEATURES.map(
  ([name]) =>
    `<button type="button" role="switch" aria-checked="false"><span>${name}</span><i></i></button>`,
).join("");
const switches = [...document.querySelectorAll("#tg button")];

function drawConnections() {
  const on = FEATURES.filter((_, i) => switches[i].getAttribute("aria-checked") === "true");
  const sent = on.map(([, what]) => what).filter(Boolean);
  const list = sent.map((what) => `<li>${what}</li>`).join("");
  let comment = "";
  if (on.length > sent.length) {
    comment = "AI is on, and it adds nothing here. The model runs on hardware you own.";
  } else if (!sent.length) {
    comment = "This is how IGAB arrives.";
  }
  $("#lv").innerHTML =
    `<span>Leaves your server</span><b>${COUNTS[sent.length]}</b>` +
    (list && `<ul>${list}</ul>`) +
    (comment && `<p>${comment}</p>`);
}
$("#tg").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  button.setAttribute("aria-checked", button.getAttribute("aria-checked") !== "true");
  drawConnections();
});
drawConnections();
