// The guide page: the roadmap's steps, with the details of the chosen one.
const YOU_ARE_HERE = 2;
const STEPS = [
  {
    name: "Cover your essentials",
    color: "--text-secondary",
    why: "Know where your money goes, then cover the things that keep you housed, fed and earning.",
    facts: [
      ["A budget", "Yes"],
      ["Essential spending", "$1,990 a month"],
    ],
  },
  {
    name: "Build a starter emergency fund",
    color: "--chart-1",
    why: "A small buffer so the next surprise does not become debt.",
    facts: [
      ["Target", "$1,990"],
      ["In the fund", "$2,150"],
    ],
  },
  {
    name: "Take the full employer match",
    color: "--chart-2",
    why: "If your employer matches retirement contributions, this is the highest-return step on the roadmap.",
    facts: [["Employer match", "IGAB cannot see this. Tell it."]],
  },
  {
    name: "Clear high-interest debt",
    color: "--chart-3",
    why: "Debt above roughly 10% grows faster than almost anything you could earn elsewhere.",
    facts: [["Debt above 10%", "One card, $1,240"]],
  },
  {
    name: "Grow the emergency fund to 3–6 months",
    color: "--chart-1",
    why: "Enough to absorb a job loss, not just a broken appliance.",
    facts: [
      ["Target", "$5,970 to $11,940"],
      ["In the fund", "$2,150"],
    ],
  },
  {
    name: "Clear moderate-interest debt",
    color: "--chart-3",
    why: "Remaining debt above roughly 4–5%, setting your mortgage aside.",
    facts: [["Debt above 4%", "Car loan, 5.9%"]],
  },
  {
    name: "Work up to saving 15% for retirement",
    color: "--chart-5",
    why: "Counting everything you put toward retirement, including the employer match.",
    facts: [["Saving now", "6%"]],
  },
];

const place = (i) => (i < YOU_ARE_HERE ? "Looks done" : i === YOU_ARE_HERE ? "You are here" : "");
$("#st").innerHTML = STEPS.map(
  (step, i) => `
  <li class="${i < YOU_ARE_HERE ? "d" : ""}" style="--c:var(${step.color})">
    <button type="button"><i></i><span>${step.name}</span><em>${place(i)}</em></button>
  </li>`,
).join("");
const steps = [...document.querySelectorAll("#st button")];

function show(index) {
  const { name, why, facts } = STEPS[index];
  steps.forEach((button, i) => button.setAttribute("aria-pressed", i === index));
  const rows = facts.map(
    ([label, value]) => `<div><dt>${label}</dt><dd class="num">${value}</dd></div>`,
  );
  $("#sc").innerHTML = `<h3>${name}</h3><p>${why}</p><dl>${rows.join("")}</dl>
    <p class="cap">Sample household. Educational, not financial advice.</p>`;
}
steps.forEach((button, i) => button.addEventListener("click", () => show(i)));
show(YOU_ARE_HERE);
