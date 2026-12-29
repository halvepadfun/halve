import {checkRpc} from "./rpc-probe.mjs";

const url=process.env.HALVE_MAINNET_RPC || "https://api.mainnet-beta.solana.com";
if (!await checkRpc(url)) process.exitCode=1;
