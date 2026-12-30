import { t } from "./i18n.js";
import { filmDrives, mediaSources, sharedLink, shares } from "./links.js";
import { channelNames } from "./picks.js";
import { $, el, icon } from "./ui.js";

const label = (id) => t(channelNames.get(id) || "全部来源");
const defaults = (kind) => (kind === "film" || kind === "media" ? [] : ["official"]);
const same = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

// An empty list means all sources, including any discovered after the page loaded.
// A specific selection must never add an unavailable source to a request.
export function availableSources(kind, catalog) {
  if (kind === "media") return Object.keys(mediaSources);
  const drives = Array.isArray(catalog[kind]) ? catalog[kind] : [];
  return ["official", ...shares.filter((id) => drives.includes(id))];
}

export function normalizeSources(kind, ids, available) {
  if (!ids.length) return [];
  const kept = available.filter((id) => ids.includes(id));
  if (!kept.length) return defaults(kind);
  return kept.length === available.length && kept.length > 1 ? [] : kept;
}

export function searchOptions(getKind) {
  const dialog = $("settings");
  const summary = $("sourceSummary");
  const choices = new Map();
  let catalog = { film: filmDrives };
  let available, selected, draft;
  let verify = true;
  const media = () => getKind() === "media";
  const drives = () => available.filter((id) => id !== "official");
  const changed = () => !same(draft, selected) || (!media() && $("check").checked !== verify);
  const shouldSearch = () => {
    const q = $("q").value.trim();
    return q && !sharedLink(q) && ($("results").hidden || changed());
  };

  function describe() {
    const parts = [];
    if (!same(selected, defaults(getKind()))) {
      if (!selected.length) parts.push(t("全部来源"));
      else if (selected.length > 1 && !media() && same(selected, drives())) parts.push(t("仅网盘"));
      else if (selected.length > 2)
        parts.push(t("{first} 等 {n} 个来源", { first: label(selected[0]), n: selected.length }));
      else parts.push(selected.map(label).join(" + "));
    }
    if (!media() && !verify) parts.push(t("自动检测已关闭"));
    const text = parts.join(" · ");
    summary.hidden = !text;
    summary.querySelector("span").textContent = text;
    $("options").classList.toggle("custom", !!text);
    $("options").title = $("options").ariaLabel = [t("搜索来源"), text].filter(Boolean).join(" · ");
  }

  function update() {
    for (const b of $("channels").querySelectorAll("[data-id]")) {
      const id = b.dataset.id;
      b.setAttribute("aria-pressed", String(id ? draft.includes(id) : !draft.length));
    }
    $("resetSettings").disabled = same(draft, defaults(getKind())) && (media() || $("check").checked);
    $("applySettings").textContent = t(shouldSearch() ? "搜索" : changed() ? "应用筛选" : "完成");
  }

  function option(id) {
    const b = el("button");
    b.type = "button";
    b.dataset.id = id;
    b.append(icon("check", 16), el("span", label(id)));
    b.onclick = () => {
      const next = !id ? [] : draft.includes(id) ? draft.filter((v) => v !== id) : [...draft, id];
      draft = normalizeSources(getKind(), next, available);
      update();
    };
    return b;
  }

  function draw() {
    const focused = $("channels").querySelector("[data-id]:focus")?.dataset.id;
    const single = available.length === 1;
    const types = $("sourceTypes");
    if (single) types.replaceChildren(el("span", label(available[0])));
    else if (media()) types.replaceChildren();
    else types.replaceChildren(option(""), option("official"));
    $("driveTools").hidden = single || media();
    $("sourceList").replaceChildren(...(media() ? ["", ...available] : drives()).map(option));
    $("checkOption").hidden = media();
    update();
    if (focused !== undefined) {
      const next = $("channels").querySelector(`[data-id="${focused}"]`);
      (next || $("settingsTitle")).focus({ preventScroll: true });
    }
  }

  function refresh(channel) {
    const kind = getKind();
    available = availableSources(kind, catalog);
    const ids = channel && available.includes(channel) ? [channel] : choices.get(kind) || defaults(kind);
    selected = normalizeSources(kind, ids, available);
    choices.set(kind, selected);
    describe();
    if (dialog.open) {
      draft = normalizeSources(kind, draft, available);
      draw();
    }
  }

  $("options").append(icon("options", 21));
  summary.append(icon("down", 15));
  $("closeSettings").append(icon("close"));
  $("closeSettings").onclick = () => dialog.close();
  $("options").onclick = summary.onclick = (event) => {
    draft = selected;
    $("check").checked = verify;
    $("linkTypes").hidden = true;
    $("linkHelp").setAttribute("aria-expanded", "false");
    draw();
    event.currentTarget.focus({ preventScroll: true });
    dialog.showModal();
    dialog.querySelector(".settingsBody").scrollTop = 0;
  };
  $("onlyDrives").onclick = () => {
    draft = drives();
    update();
  };
  $("check").onchange = update;
  $("linkHelp").append(icon("down", 14));
  $("linkHelp").onclick = () => {
    $("linkTypes").hidden = !$("linkTypes").hidden;
    $("linkHelp").setAttribute("aria-expanded", String(!$("linkTypes").hidden));
    if (!$("linkTypes").hidden) $("linkTypes").scrollIntoView({ block: "nearest" });
  };
  $("resetSettings").onclick = () => {
    draft = defaults(getKind());
    $("check").checked = true;
    update();
  };
  $("applySettings").onclick = () => {
    const submit = shouldSearch();
    choices.set(getKind(), draft);
    selected = draft;
    if (!media()) verify = $("check").checked;
    dialog.close();
    describe();
    $("q").setCustomValidity("");
    if (summary.hidden) $("options").focus({ preventScroll: true });
    if (submit) $("form").requestSubmit();
    else if (!$("q").value.trim()) $("q").focus({ preventScroll: true });
  };
  document.addEventListener("languagechange", () => refresh());
  refresh();
  return {
    refresh,
    setCatalog(data) {
      if (!data) return;
      catalog = data;
      if (!same(available, availableSources(getKind(), catalog))) refresh();
    },
    request: () => ({ channels: selected.length ? selected : available, verify: !media() && verify }),
  };
}
