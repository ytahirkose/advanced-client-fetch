import { hashKey } from "../../core/hash";

/** `true` when both requests have the same value for every header named in the response's `Vary`. */
export function sameVariant(names: readonly string[], a: Headers, b: Headers): boolean {
  return names.every((name) => a.get(name) === b.get(name));
}

/** Hash of the request's values of the `Vary` headers (values are never stored in clear). */
export function variantOf(names: readonly string[], headers: Headers): string {
  return hashKey(JSON.stringify(names.map((name) => [name, headers.get(name)])), "sha256");
}
