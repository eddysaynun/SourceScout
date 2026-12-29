export const $ = (id) => document.getElementById(id);
const paths = {
  web: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3Q4 12 12 21Q20 12 12 3",
  library: "M3 4v16M7 4v16M11 5v15M15 5l5 15",
  bookmark: "M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4Z",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  edit: "M4 20l4-1L20 7l-3-3L5 16Z M14 7l3 3",
  share: "M12 15V3m-5 5 5-5 5 5M5 11H3v10h18V11h-2",
  folder: "M3 5h7l2 3h9v12H3Z",
  lock: "M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 15v2",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  back: "M20 12H4m7-7-7 7 7 7",
  film: "M3 4h18v16H3z M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  software: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  paper: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h6",
  model: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  refresh: "M20 7V3m0 4h-4M4 17v4m0-4h4M20 7a9 9 0 0 0-16 2m0 8a9 9 0 0 0 16-2",
  chart: "M4 19V13m6 6V9m6 10V5m5 14H2",
  rising: "M3 17l6-6 4 4 8-9m-6 0h6v6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  options:
    "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  moon: "M20.5 14a9 9 0 0 1-10.6-11A9.2 9.2 0 1 0 20.5 14Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5",
  pass: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  fail: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9l6 6m0-6-6 6",
  wait: "M21 12a9 9 0 1 1-9-9",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7v.3",
  open: "M14 3h7v7M21 3 10 14M18 14v6H4V6h6",
  copy: "M8 8h13v13H8zM4 15H3V3h12v1",
};
export function icon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  Object.entries({
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": true,
  }).forEach(([k, v]) => svg.setAttribute(k, v));
  path.setAttribute("d", paths[name]);
  svg.append(path);
  if (name === "wait") svg.classList.add("spin");
  return svg;
}
export function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
