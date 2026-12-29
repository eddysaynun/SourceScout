// Bundle only Supabase Auth. Sessions live in an HttpOnly Worker cookie.
// Persist the short-lived PKCE verifier across redirects, never the SDK session.
import { AuthClient } from "@supabase/auth-js";
export function createAuthClient(config) {
  const transient = new Map();
  const storage = (key) => (key.endsWith("-code-verifier") ? localStorage : null);
  return new AuthClient({
    url: config.url + "/auth/v1",
    headers: { apikey: config.key },
    flowType: "pkce",
    detectSessionInUrl: false,
    autoRefreshToken: false,
    storageKey: "sourcescout.auth",
    storage: {
      getItem(k) {
        return storage(k) ? storage(k).getItem(k) : (transient.get(k) ?? null);
      },
      setItem(k, v) {
        if (storage(k)) storage(k).setItem(k, v);
        else transient.set(k, v);
      },
      removeItem(k) {
        if (storage(k)) storage(k).removeItem(k);
        else transient.delete(k);
      },
    },
  });
}
