// The reports page: pick a question, see the report that answers it.
const bars = (rows, max, kind = "") =>
  rows
    .map(
      ([name, value]) => `
      <div class="bar ${kind}"><span>${name}</span><i style="width:${(value / max) * 100}%"></i>
      <b class="num">$${value.toLocaleString("en-US")}</b></div>`,
    )
    .join("");

// Net worth at the end of each month, in thousands.
const WORTH = [41.2, 42.0, 41.6, 43.1, 44.4, 44.0, 45.6, 46.9, 47.3, 48.8, 49.5, 51.3];
const line = WORTH.map((v, i) => `${(i * 900) / 11},${230 - (v - 40) * 18}`).join(" ");

const REPORTS = {
  "Where did it go?": `
    <h3>Two categories are 80% of the month.</h3>
    ${bars(
      [
        ["Rent", 1400],
        ["Groceries", 341],
      ],
      1400,
    )}
    <div class="cut">80% of spending</div>
    ${bars(
      [
        ["Dining out", 165],
        ["Gas", 98],
        ["Electric", 87],
        ["Coffee", 44],
        ["Streaming", 27],
      ],
      1400,
      "x",
    )}`,
  "What could we do without?": `
    <h3>$236 went to things you marked Dispensable.</h3>
    ${bars(
      [
        ["Dining out", 165],
        ["Coffee", 44],
        ["Streaming", 27],
      ],
      165,
    )}
    <p class="sub">You decide what carries the tag. The report does not judge it.</p>`,
  "Are we getting ahead?": `
    <h3>Net worth is up $10,100 in twelve months.</h3>
    <svg class="line" viewBox="0 0 900 260" role="img" aria-label="Net worth rising from $41,200 to $51,300">
      <polygon points="0,240 ${line} 900,240" fill="var(--chart-1)" opacity=".16"/>
      <polyline points="${line}" fill="none" stroke="var(--chart-1)" stroke-width="3" vector-effect="non-scaling-stroke"/>
      <line x1="0" x2="900" y1="240" y2="240" stroke="var(--border-color)"/>
    </svg>
    <div class="ends num"><span>January: $41,200</span><b>December: $51,300</b></div>`,
};

const names = Object.keys(REPORTS);
$("#qs").innerHTML = names.map((name) => `<button type="button">${name}</button>`).join("");
const questions = [...document.querySelectorAll("#qs button")];

function show(index) {
  questions.forEach((button, i) => button.setAttribute("aria-pressed", i === index));
  $("#rep").innerHTML = REPORTS[names[index]] + '<p class="cap">Sample figures.</p>';
}
questions.forEach((button, i) => button.addEventListener("click", () => show(i)));
show(0);
