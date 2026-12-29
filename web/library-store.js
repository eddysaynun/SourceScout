import { t as tr } from "./i18n.js";
import { $ } from "./ui.js";
import { request, user, updateMarks } from "./library-entry.js";
import { collection } from "./collection.js";

let cached,
  loading,
  freshUntil = 0,
  refreshOnClose = false;
function clearLibrary() {
  loading = cached = null;
  updateMarks();
}
function refresh() {
  clearLibrary();
  document.dispatchEvent(new Event("librarychange"));
}
document.addEventListener("accountchange", clearLibrary);
window.addEventListener("storage", (e) => {
  if (e.key !== "sourcescout.updated") return;
  // Keep unfinished edits intact. The server checks the two affected versions
  // on a move and the selected version on all other writes.
  if ($("editor").open) refreshOnClose = true;
  else refresh();
});
$("editor").addEventListener("close", () => {
  if (!refreshOnClose || $("editor").open) return;
  refreshOnClose = false;
  refresh();
});
document.addEventListener("visibilitychange", () => {
  if (
    !document.hidden &&
    user &&
    location.hash.startsWith("#library") &&
    !$("editor").open &&
    !loading &&
    Date.now() >= freshUntil
  )
    refresh();
});
function remember(rows) {
  cached = rows;
  freshUntil = Date.now() + 60000;
  loading = null;
  updateMarks(rows.flatMap((c) => c.draft.items.map((i) => i.url)));
  return cached;
}
export function readLibrary() {
  if (!user) return Promise.reject(Error(tr("请先登录。")));
  if (cached && Date.now() < freshUntil) return Promise.resolve(cached);
  if (loading) return loading;
  const task = request("library", null, user.id)
    .then((rows) => {
      if (task !== loading) return readLibrary();
      return remember(rows);
    })
    .finally(() => {
      if (loading === task) loading = null;
    });
  loading = task;
  return task;
}

export async function mutate(action, row, options = {}) {
  if (!user || !cached) throw Error(tr("知识库已更改，请刷新查看。"));
  const id = user.id;
  if (action === "save") options.draft = collection(options.draft);
  const result = await request(
    "library/" + action,
    {
      id: row?.id,
      revision: row?.revision,
      ...options,
    },
    id,
  );
  if (user?.id !== id || !cached) throw Error(tr("知识库已更改，请刷新查看。"));
  const changes = action === "move" ? result : [{ draft: row?.draft, ...result }];
  const rows = cached.filter((c) => !changes.some((v) => v.id === c.id));
  if (action !== "delete") rows.unshift(...changes);
  remember(rows);
  try {
    localStorage.setItem("sourcescout.updated", crypto.randomUUID());
  } catch {}
  return options.destination ? rows.find((r) => r.id === options.destination.id) : rows[0];
}
