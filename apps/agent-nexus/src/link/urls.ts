/**
 * Credentials a URL can carry — `user:token@` and a query string — never leave
 * over MCP. A remote's push URL is what `git remote get-url --push` says, and a
 * token pasted into it is common; the plan still works without it.
 */

const SCHEME_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
const WHOLE_URL = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

/** One string: userinfo removed wherever a URL stands in it; a string that is a URL also loses its query and fragment. */
export function stripUrlSecrets(text: string): string {
  const out = text.replace(SCHEME_USERINFO, "$1");
  if (!WHOLE_URL.test(out)) return out;
  try {
    const u = new URL(out);
    if (!u.search && !u.hash) return out;
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return out.replace(/[?#].*$/, "");
  }
}

/** Every string in a JSON value, through {@link stripUrlSecrets}. */
export function stripUrlSecretsIn<T>(value: T): T {
  if (typeof value === "string") return stripUrlSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => stripUrlSecretsIn(v)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripUrlSecretsIn(v)])) as T;
  return value;
}
