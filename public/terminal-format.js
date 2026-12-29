import { esc, sandbox } from "./app.js";
const short = (s) => (s ? s.slice(0, 5) + "…" + s.slice(-4) : "—");
const compact = (v) =>
  v == null
    ? "—"
    : v.toLocaleString("en-US", {
        notation: "compact",
        maximumFractionDigits: 2,
      });
const fmt = (n, d = 9) =>
  n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: d });
const price = (v) => (v == null ? "—" : fmt(+v.toPrecision(6), 19));
function usdPrice(value) {
  if (value >= 0.0001 || value <= 0) return "$" + fmt(+value.toPrecision(5), 9);
  const [digits, power] = value.toExponential(4).split("e");
  return "$0.0<sub>" + (-Number(power)-1) + "</sub>" + digits.replace(".", "");
}
const href = (type, val) =>
  "https://explorer.solana.com/" +
  type +
  "/" +
  encodeURIComponent(val) +
  (sandbox ? "?cluster=devnet" : "");
const ext = (type, val, text) =>
  '<a href="' +
  href(type, val) +
  '" title="' +
  esc(val) +
  '" target="_blank" rel="noopener">' +
  text +
  "</a>";
const options = (key, values, selected) =>
  values
    .map(
      ([id, text]) =>
        '<button type="button" data-' +
        key +
        '="' +
        id +
        '" aria-pressed="' +
        (selected === id) +
        '">' +
        text +
        "</button>",
    )
    .join("");
const date = (t) =>
  new Date(t).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }) + " UTC";

export { short, compact, fmt, price, usdPrice, ext, options, date };
