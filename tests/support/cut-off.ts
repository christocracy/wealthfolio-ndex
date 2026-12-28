import { saveBatch } from "../../src/persistence/batches";
import type { FakeHost } from "./fake-host";

/**
 * A host that stops answering at the n-th call, or at the first one with that name, as when Wealthfolio locks or
 * is closed. With `lost`, that call still does its work and only the answer never arrives.
 */
export function dyingHost(host: FakeHost, at: number | "import" | "saveMany", lost: boolean): { host: FakeHost; calls: () => number } {
  let calls = 0;
  let dead = false;
  const wrap = <T extends object>(api: T): T => new Proxy(api, {
    get: (target, name) => async (...args: unknown[]) => {
      if (dead) throw new Error("PROFILE_LOCKED");
      const isLast = ++calls === at || name === at;
      dead = isLast;
      if (isLast && !lost) throw new Error("PROFILE_LOCKED");
      const result = await (Reflect.get(target, name) as (...a: unknown[]) => unknown)(...args);
      if (isLast) throw new Error("PROFILE_LOCKED");
      return result;
    },
  });
  const dying = Object.create(host, Object.fromEntries((["accounts", "activities", "storage"] as const).map((k) => [k, { value: wrap(host[k]) }])));
  return { host: dying as FakeHost, calls: () => calls };
}

/** What an import leaves behind that is cut off right after its first save, with the account it was going to use. */
export const leaveUnfinished = (host: FakeHost, accountId?: string) => saveBatch(host, {
  summary: { id: "2099-01-01", createdAt: "2099-01-01T00:00:00.000Z", status: "running", periodStart: null, periodEnd: null, imported: 0, alreadyPresent: 0, replaced: 0, problems: [] },
  documents: [], accounts: accountId ? { "9ZZ1D": accountId } : {}, active: accountId ? ["9ZZ1D"] : [], memos: [], snapshots: [], finished: [],
});
