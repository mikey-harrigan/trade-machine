// The Trade Machine: fills the preprinted form from one data object (the contract is documented with the
// build). Two copies of that object exist: the one bundled with this page and the live one
// on the data branch. Whichever is newest is shown. Every value reaches the page as a text node, never
// as markup, because team names are written by the people this page makes fun of.
"use strict";

const LIVE = document.body.dataset.live;
const SCHEMA = Number(document.body.dataset.schema);
const POLL_MS = 3 * 60 * 1000;

const STAMPS = {
  accepted: ["Accepted", "green"], countered: ["Countered", "blue"], rejected: ["Rejected", "red"],
  proposed: ["Proposed", "blue"],
};

const $ = (id) => document.getElementById(id);
const clock = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const utcDay = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child != null && child !== false));
  return node;
}

function stamp(text, ink) {
  return el("span", `stamp stamp--${ink}`, text);
}

function cell(label, value) {
  return el("div", "", el("dt", "", label), el("dd", "", value));
}

const record = (t) => `${t.wins}-${t.losses}` + (t.ties ? `-${t.ties}` : "");
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

// ---------------------------------------------------------------- the memo
function renderDesk(data) {
  const desk = data.teams.find((t) => t.roster_id === data.desk);
  $("brag-record").textContent = record(desk);
  $("brag").hidden = false;
  $("desk-fields").replaceChildren(cell("Record", record(desk)), cell("Standing", `${ordinal(desk.rank)} of ${data.teams.length}`));
}

// Whether the Machine is answering offers on Sleeper yet: only an armed bot that has reported is open for business.
function renderDuty(bot) {
  let call = ["Off duty", "red", "Not switched on yet. Offers sent now wait on Sleeper until I am."];
  if (bot && !bot.armed) call = ["Dry run", "blue", "On a dry run. I am not answering on Sleeper yet. Offers sent now wait until I am switched on."];
  else if (bot) call = ["Open for business", "green", "On duty and taking offers on Sleeper."];
  const mark = $("duty-stamp");
  mark.hidden = false;
  if (mark.textContent !== call[0]) {
    mark.textContent = call[0];
    mark.className = `stamp stamp--thunk stamp--${call[1]}`;
  }
  $("duty-text").textContent = call[2];
  $("duty-text").className = call[1] === "red" ? "red" : "";
}

function renderWindow(w) {
  const mark = $("window-stamp");
  const label = w.open ? "Window open" : "Window closed";
  if (mark.textContent !== label) {            // stamp once, and again only if the window itself changes
    mark.textContent = label;
    mark.className = `stamp stamp--hero stamp--thunk stamp--${w.open ? "green" : "red"}`;
    mark.hidden = false;
  }
  let text = "Closed. Trades are switched off in the league settings.";
  if (w.open && w.closes_after) {
    text = `Open. Closes when Week ${w.deadline_week} is scored. The last game of that week kicks off ${clock.format(new Date(w.closes_after))}, your time.`;
  } else if (w.open) {
    text = "Open. No deadline is set.";
  } else if (w.deadline_week) {
    text = `Closed. The Week ${w.deadline_week} trade deadline has passed, so offers sent now will not go through. Take it up with the commissioner.`;
  }
  $("window-text").textContent = text;
}

// ---------------------------------------------------------------- league board
function teamRow(t) {
  const [headline, ...rest] = t.roasts;
  const tag = t.commissioner ? "commissioner" : null;
  const summary = el("summary", "",
    el("div", "team__top",
      el("span", "team__rank", String(t.rank)),
      el("span", "team__who", el("b", "", t.handle, tag && el("span", "team__tag", tag)), t.team_name && el("span", "team__name", t.team_name)),
      el("span", "team__record", record(t)),
      el("span", `team__rating${t.junk ? " red" : ""}`, t.rating)),
    headline && el("p", "team__roast", headline),
    el("p", "team__cue fine"));
  const file = el("div", "file",
    el("dl", "fields",
      cell("Points for", t.points_for.toFixed(1)), cell("Points against", t.points_against.toFixed(1)),
      cell("Vs. everyone", t.all_play.join("-")), cell("Left on bench", t.bench_points.toFixed(1)),
      cell("Pickups", String(t.pickups)), cell("Streak", t.streak)),
    el("ul", "", ...rest.map((line) => el("li", "", line))));
  return el("li", "team", el("details", "", summary, file));
}

function renderBoard(data) {
  const rows = data.teams.flatMap((t) => [
    teamRow(t),
    t.rank === data.playoff_teams && el("li", "cut", el("span", "", "playoff cut")),
  ]);
  $("teams").replaceChildren(...rows.filter(Boolean));
}

// ---------------------------------------------------------------- offers and ledger
function assets(list) {
  if (!list.length) return [el("span", "asset", "nothing")];
  return list.map((a) => el("span", "asset", a.name, a.position && el("small", "", ` ${a.position}${a.team ? " " + a.team : ""}`)));
}

function sides(deal) {
  return el("div", "ticket__sides",
    el("div", "", el("p", "label", "The Machine sends"), ...assets(deal.sends)),
    el("div", "", el("p", "label", "The Machine gets"), ...assets(deal.receives)));
}

function renderOffers(offers, data) {
  $("offers").hidden = !offers;
  if (!offers) return;
  const tickets = offers.map((offer) => el("li", "ticket",
    el("div", "ticket__cell ticket__head", el("p", "", el("span", "label", "With "), el("b", "", offer.with)), stamp(...STAMPS[offer.status])),
    offer.sends && sides(offer)));
  const none = el("li", "empty", !data.window.open ? "Nothing on the table. The trade window is closed."
    : data.bot && data.bot.armed ? "Nothing on the table right now. Send an offer on Sleeper and the Machine will answer it."
    : "Nothing on the table. The Machine sends no offers until it is switched on.");
  $("offer-list").replaceChildren(...(tickets.length ? tickets : [none]));
}

function renderLedger(ledger, data) {
  $("ledger").hidden = !ledger;
  if (!ledger) return;
  const entries = ledger.map((entry) => el("li", "entry",
    el("div", "entry__head", el("p", "", el("b", "", entry.with), el("span", "fine", utcDay.format(new Date(entry.date)))), stamp(...STAMPS[entry.verdict])),
    entry.sends && el("p", "entry__deal", el("span", "label", "Sends "), entry.sends.map((a) => a.name).join(", ") || "nothing",
      el("span", "label", " for "), entry.receives.map((a) => a.name).join(", ") || "nothing"),
    el("p", "entry__quip", entry.quip)));
  const none = el("li", "entry", data.bot && data.bot.armed ? "No decisions yet. Be the first to get rejected."
    : "Nothing on the record yet. Only what happens on Sleeper is written here, and the Machine is not switched on.");
  $("entries").replaceChildren(...(entries.length ? entries : [none]));
}

// ---------------------------------------------------------------- footer
function renderFooter(data, liveDown) {
  const source = liveDown ? " The live copy is unreachable, so this is the copy bundled with the page." : "";
  $("updated").textContent = `Numbers as of ${day.format(new Date(data.generated_at))}.${source}`;
}

// ---------------------------------------------------------------- loading
let shown = null;
let liveDown = false;
let touched = false;

function render(data) {
  shown = data;
  renderDesk(data);
  renderDuty(data.bot);
  renderWindow(data.window);
  renderBoard(data);
  renderOffers(data.offers, data);
  renderLedger(data.ledger, data);
  renderFooter(data, liveDown);
}

async function load(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  const data = await response.json();
  if (data.schema !== SCHEMA) throw new Error(`schema ${data.schema} is not ${SCHEMA}`);
  return data;
}

// Show `data` if it is newer than what is on screen; once the reader has started using the page, offer a
// reload instead of redrawing under their thumb.
function offer(data) {
  if (shown && data.generated_at <= shown.generated_at) return;
  if (shown && touched) $("fresh").hidden = false;
  else render(data);
}

async function refresh() {
  try {
    offer(await load(LIVE));
    liveDown = false;
  } catch {
    liveDown = true;
  }
  if (shown) renderFooter(shown, liveDown);
}

for (const gesture of ["pointerdown", "keydown"]) {
  document.addEventListener(gesture, () => { touched = true; }, { once: true });
}
$("fresh").onclick = () => location.reload();
Promise.all([load("data.json").then(offer).catch(() => {}), refresh()]).then(() => {
  if (!shown) $("updated").textContent = "The numbers did not load. Reload the page to try again.";
});
setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
