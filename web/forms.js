import { t as tr } from "./i18n.js";
import { $, el, icon } from "./ui.js";

export function button(label, fn, cls = "btn", glyph) {
  const b = el("button", label, cls);
  b.type = "button";
  if (glyph) b.prepend(icon(glyph, 17));
  b.onclick = fn;
  return b;
}
export function iconButton(text, glyph, fn) {
  const b = button("", fn, "icon", glyph);
  b.title = text;
  b.setAttribute("aria-label", text);
  return b;
}

const dialog = $("editor");
dialog.addEventListener("close", () => {
  if (!dialog.open) dialog.replaceChildren();
});
export function modal(title, submitText, submitAction) {
  const form = el("form", "", "sheet");
  const top = el("div", "", "sheetHead");
  const heading = el("h2", title);
  heading.id = "modalTitle";
  const body = el("div", "", "fields");
  const foot = el("div", "", "sheetFoot");
  const error = el("div", "", "alert");
  error.setAttribute("role", "alert");
  const cancel = () => dialog.close();
  const ok = button(submitText, null, "btn primary");
  ok.type = "submit";
  top.append(heading, iconButton(tr("关闭"), "close", cancel));
  foot.append(button(tr("取消"), cancel, "btn plain"), ok);
  form.append(top, body, error, foot);
  form.autocomplete = "off";
  dialog.replaceChildren(form);
  dialog.className = "";
  dialog.oncancel = (e) => {
    if (form.inert) e.preventDefault();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    error.textContent = "";
    form.inert = true;
    ok.setAttribute("aria-busy", "true");
    try {
      if ((await submitAction()) === false) return;
      if (form.isConnected) dialog.close();
    } catch (e) {
      error.textContent = tr(e.message);
    } finally {
      form.inert = false;
      ok.removeAttribute("aria-busy");
    }
  };
  return {
    body,
    foot,
    ok,
    heading,
    error,
    show() {
      if (!dialog.open) dialog.showModal();
      else (form.querySelector("[autofocus]") || form.querySelector("input,textarea,button"))?.focus();
    },
  };
}
export function field(label, value = "", max, placeholder = "", type = "text") {
  const wrap = el("label", label, "field");
  const input = el(type === "textarea" ? "textarea" : type === "select" ? "select" : "input");
  if (input.tagName === "INPUT") input.type = type;
  if (max) input.maxLength = max;
  input.placeholder = placeholder;
  input.setAttribute("aria-label", label);
  input.value = value;
  wrap.append(input);
  return { input, wrap };
}
