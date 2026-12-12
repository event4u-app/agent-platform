import { Fragment, type ReactNode } from "react";
import { t, type TKey } from "./index.js";

/** `t()` with React nodes as `{name}` values, so word order stays the translation's. */
export function tx(key: TKey, nodes: Record<string, ReactNode>): ReactNode {
  const marker = "\u0000";
  const parts = t(key, Object.fromEntries(Object.keys(nodes).map((k) => [k, `${marker}${k}${marker}`]))).split(marker);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <Fragment key={i}>{nodes[p]}</Fragment> : p ? <Fragment key={i}>{p}</Fragment> : null))}</>;
}
