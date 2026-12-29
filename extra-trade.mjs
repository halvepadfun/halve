import { buy } from "./pool.mjs";
import { payer } from "./net.mjs";
import { get, send } from "./ledger.mjs";
import assert from "node:assert/strict";
assert(get("5:result"), "Finish cycle first");
await send("trade6", () => buy("DAMM", 750000n, payer));
