import { looksLikeLink } from "./links.js";
import { compact } from "./query.js";

// Reject links both before submitting the form and before the Worker contacts a directory.
export const maxTitleLength = 120;
export function searchTerm(raw) {
  if (typeof raw !== "string") return;
  const q = raw.normalize("NFKC").trim();
  if (
    q.length > maxTitleLength ||
    !compact(q) ||
    /[\p{Cc}\p{Cs}@=]|:\/\//u.test(q) ||
    looksLikeLink(q) ||
    q.split(/[\s:]/u).some(looksLikeLink)
  )
    return;
  return q.replace(/ +/g, " ");
}
