import { t as tr } from "./i18n.js";
import { el, icon } from "./ui.js";
import { button } from "./editor.js";

const side = 192;
const pendingKey = "sourcescout.pending-avatar";

// Email confirmation can open a new tab. Bind the temporary crop to the
// returned subject, not an address typed into a possibly shared browser.
export function deferAvatar(id, image) {
  if (!image) return true;
  if (!id) return false;
  try {
    localStorage.setItem(pendingKey, JSON.stringify({ id, image, until: Date.now() + 86400000 }));
    return true;
  } catch {
    return false;
  }
}
export function pendingAvatar(id, clear = false) {
  try {
    const data = JSON.parse(localStorage.getItem(pendingKey));
    if (!data) return;
    if (data.until < Date.now() || (clear && id === data.id)) localStorage.removeItem(pendingKey);
    if (!clear && id && id === data.id && data.until >= Date.now()) return data.image;
  } catch {}
}
pendingAvatar();

export function avatarPicker(name, user) {
  const wrap = el("div", "", "avatarPicker");
  const photo = el("div", "", "portrait");
  const canvas = el("canvas");
  canvas.width = canvas.height = side;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", tr("拖动或使用方向键调整头像位置"));
  const controls = el("div", "", "cropTools");
  const actions = el("div", "", "inline");
  const file = el("input");
  file.type = "file";
  file.accept = "image/jpeg,image/png,image/webp";
  file.hidden = true;
  file.setAttribute("aria-label", tr("头像图片"));
  const zoom = el("input");
  zoom.type = "range";
  zoom.min = "1";
  zoom.max = "3";
  zoom.value = "1";
  zoom.step = "0.05";
  zoom.setAttribute("aria-label", tr("缩放头像"));
  const notice = el("span", "", "cropNotice");
  notice.setAttribute("role", "status");
  let image,
    dragging,
    dx = 0,
    dy = 0,
    change = 0,
    reset = false,
    busy = false;
  const current = () => (reset ? user?.provider_avatar : user?.avatar);
  const select = button(tr("上传头像"), () => file.click(), "linkButton");
  photo.addEventListener("click", () => {
    if (!image && !busy) select.click();
  });
  const remove = button(
    tr("移除"),
    () => {
      change++;
      image?.close();
      image = null;
      dragging = null;
      reset = true;
      busy = false;
      notice.textContent = "";
      display();
    },
    "linkButton",
  );
  function display() {
    const src = current();
    photo.replaceChildren();
    if (image) photo.append(canvas);
    else {
      photo.append(Array.from(name.value.trim())[0] || icon("camera", 28));
      if (src) {
        const img = new Image();
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => img.remove();
        img.src = src;
        photo.append(img);
      }
    }
    zoom.hidden = !image;
    select.textContent = image || src ? tr("更换头像") : tr("上传头像");
    remove.hidden = !image && (reset || !user?.custom_avatar);
    remove.textContent = user?.provider_avatar ? tr("恢复第三方头像") : tr("移除头像");
    select.disabled = busy;
  }
  function draw() {
    if (!image) return;
    const scale = (side * Number(zoom.value)) / Math.min(image.width, image.height);
    const w = image.width * scale,
      h = image.height * scale;
    const bound = (n, length) => Math.max((side - length) / 2, Math.min(n, (length - side) / 2));
    dx = bound(dx, w);
    dy = bound(dy, h);
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, side, side);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, (side - w) / 2 + dx, (side - h) / 2 + dy, w, h);
  }
  zoom.oninput = draw;
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragging = { x: e.clientX, y: e.clientY, dx, dy };
  };
  canvas.onpointermove = (e) => {
    if (!dragging) return;
    const ratio = side / canvas.clientWidth;
    dx = dragging.dx + (e.clientX - dragging.x) * ratio;
    dy = dragging.dy + (e.clientY - dragging.y) * ratio;
    draw();
  };
  canvas.onlostpointercapture = () => {
    dragging = null;
  };
  canvas.onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    dx += e.key === "ArrowLeft" ? -6 : e.key === "ArrowRight" ? 6 : 0;
    dy += e.key === "ArrowUp" ? -6 : e.key === "ArrowDown" ? 6 : 0;
    draw();
  };
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    file.value = "";
    const version = ++change;
    busy = select.disabled = true;
    notice.textContent = tr("正在读取…");
    try {
      if (selected.size > 8 * 1024 * 1024) throw Error(tr("请选择不超过 8 MB 的图片。"));
      if (!/^image\/(jpeg|png|webp)$/.test(selected.type)) throw Error(tr("请选择 JPG、PNG 或 WebP 图片。"));
      const bitmap = await createImageBitmap(selected);
      if (version !== change || !wrap.isConnected) {
        bitmap.close();
        return;
      }
      image?.close();
      image = bitmap;
      zoom.value = "1";
      dx = dy = 0;
      draw();
      notice.textContent = tr("拖动图片调整位置");
    } catch (e) {
      notice.textContent = e instanceof DOMException ? tr("无法读取图片，请重新选择。") : e.message;
    } finally {
      if (version === change) {
        busy = false;
        display();
      }
    }
  };
  name.addEventListener("input", () => {
    if (!image && !current()) display();
  });
  actions.append(select, remove);
  controls.append(actions, zoom, notice);
  wrap.append(photo, controls, file);
  display();
  return {
    wrap,
    value() {
      if (busy) throw Error(tr("图片正在处理，请稍候。"));
      if (!image) return reset && user ? null : undefined;
      for (const quality of [0.86, 0.72, 0.56]) {
        const value = canvas.toDataURL("image/jpeg", quality);
        if (value.length <= 46000) return value;
      }
      throw Error(tr("头像过大，请换一张图片。"));
    },
  };
}
