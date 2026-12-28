import type { AccountsAPI, ActivitiesAPI, StorageAPI } from "@wealthfolio/addon-sdk/host-api";

export const ADDON_ID = "ndex-importer";

/** The parts of the Wealthfolio host this add-on writes through. */
export interface ImportHost {
  accounts: Pick<AccountsAPI, "create"> & {
    /** Without archived accounts, unless asked. Wealthfolio's own call has this option, although its documentation does not mention it. */
    getAll(includeArchived?: boolean): ReturnType<AccountsAPI["getAll"]>;
  };
  activities: Pick<ActivitiesAPI, "getAll" | "checkImport" | "import" | "saveMany" | "linkTransfer" | "unlinkTransfer" | "getTransferPair">;
  storage: StorageAPI;
}
