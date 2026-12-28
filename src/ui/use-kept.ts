import { useSyncExternalStore } from "react";

const values = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Sets a kept value, also while its page is closed. */
export function keep(name: string, value: unknown): void {
  values.set(name, value);
  listeners.forEach((f) => f());
}

/**
 * useState for a page whose work goes on while another page is open. Without it,
 * coming back during an import would show an idle page that can start a second one.
 */
export function useKept<T>(name: string, initial: T): [T, (value: T) => void] {
  if (!values.has(name)) values.set(name, initial);
  return [useSyncExternalStore(subscribe, () => values.get(name) as T), (next) => keep(name, next)];
}

/** Your plan or the benchmarks changed, so the last update no longer shows the current results and must not be saved for an assistant. */
export function outdateUpdate(): void {
  if (!values.get("update")) return;
  keep("update", null);
  keep("changed", true);
}
