/** The tools of a statement for a person: the addresses of the Reports page take them, and no capability does. */
import type { TenantStorage } from "@ktrader/db"

import type { StatementTools } from "./load"
import { statementTools } from "./tools"

export const statementToolsOfPerson = (
  storage: TenantStorage
): Promise<StatementTools> => statementTools(storage, "person")
