// Read-only smoke test. Both the endpoint and provider errors may contain
// secrets. Only report known error categories, never print the response body.
import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const mint = "So11111111111111111111111111111111111111112";

class ProbeError extends Error {
  constructor(message, transient=false) {
    super(message);
    this.transient=transient;
  }
}

function providerError(status, body) {
  const code = body?.error?.code;
  const detail = typeof body === "string" ? body : String(body?.error?.message ?? "");
  if (status===429 || code===429) {
    if (/monthly (capacity|quota|limit)|monthly.*exceeded|exceeded.*monthly/i.test(detail))
      return new ProbeError("429 - Monthly capacity limit exceeded. Check your team's usage and invoices in Dashboard > Settings > Billing. Re-entering the same key will not help.");
    return new ProbeError("429 - RPC request rate limited. Try again later.",true);
  }
  if (status===401 || code===401) return new ProbeError("401 - Invalid API key. Copy the full HTTPS endpoint again.");
  if (status===402 || code===402) return new ProbeError("402 - Provider account restricted. Check billing.");
  if (status===403 || code===403) return new ProbeError("403 - Access denied. Check Solana Mainnet and app restrictions.");
  if (status===404) return new ProbeError("404 - Check the HTTPS endpoint address.");
  if (code===-32601) return new ProbeError("Required RPC method not available on this endpoint.");
  if (status===408 || status>=500) return new ProbeError("RPC service temporarily unavailable (HTTP "+status+").",true);
  return new ProbeError("RPC request rejected (HTTP "+status+(Number.isInteger(code)?", RPC "+code:"")+").");
}

export async function checkRpc(url,{request=fetch,log=console.log,sleep=wait}={}) {
  let id=0;
  const deadline=AbortSignal.timeout(85000);
  async function read(method,params) {
    const started=performance.now();
    const expected=++id;
    let r, body;
    try {
      r=await request(url,{
        method:"POST", headers:{"content-type":"application/json"},
        body:JSON.stringify({jsonrpc:"2.0",id:expected,method,params}),
        signal:AbortSignal.any([deadline,AbortSignal.timeout(8000)]),redirect:"error",
      });
      const raw=await r.text();
      try { body=JSON.parse(raw); } catch { body=raw; }
    } catch (e) {
      if (e?.cause?.code==="ENOTFOUND") throw new ProbeError("RPC domain not found. Check DNS.");
      if (e?.name==="TimeoutError") throw new ProbeError("RPC timed out.",true);
      throw new ProbeError("Connection failed. Check network and HTTPS access.",true);
    }
    if (!r.ok || body?.error) throw providerError(r.status,body);
    if (body?.id!==expected || body?.result==null)
      throw new ProbeError("Missing or invalid RPC reply.",true);
    return {value:body.result,ms:Math.round(performance.now()-started)};
  }

  const methods=[
    ["getGenesisHash",[],1],
    ["getLatestBlockhash",[{commitment:"confirmed"}],3],
    ["getMultipleAccounts",[[mint],{encoding:"base64",commitment:"confirmed"}],3],
    ["getSignaturesForAddress",[mint,{limit:1,commitment:"finalized"}],1],
  ];
  let receipt;
  for (const [method,params,count] of methods) {
    const times=[];
    for (let i=0;i<count;i++) {
      for (let attempt=0;;attempt++) {
        try {
          const {value,ms}=await read(method,params);
          if (method==="getGenesisHash" && value!==genesis)
            throw new ProbeError("Wrong network. Select Solana Mainnet.");
          if (method==="getLatestBlockhash" && !value.value?.blockhash)
            throw new ProbeError("No current blockhash.",true);
          if (method==="getMultipleAccounts" && !value.value?.[0])
            throw new ProbeError("Account state unavailable.",true);
          if (method==="getSignaturesForAddress") {
            receipt=value[0];
            if (!receipt?.signature || !Number.isSafeInteger(receipt.slot))
              throw new ProbeError("No finalized signatures.",true);
            methods.push(["getTransaction",[receipt.signature,{encoding:"json",commitment:"finalized",maxSupportedTransactionVersion:1}],1]);
            methods.push(["getBlock",[receipt.slot,{commitment:"finalized",transactionDetails:"signatures",rewards:false,maxSupportedTransactionVersion:1}],1]);
          }
          if (method==="getBlock" && !value.signatures?.includes(receipt.signature))
            throw new ProbeError("Finalized block order unavailable.",true);
          if (method==="getTransaction" && !value.meta)
            throw new ProbeError("Transaction metadata unavailable.",true);
          times.push(ms);
          break;
        } catch (e) {
          if (e instanceof ProbeError && e.transient && attempt<2 && !deadline.aborted) {
            await sleep(900*(attempt+1));
            continue;
          }
          log(method+" - "+(e instanceof ProbeError ? e.message : "RPC check failed."));
          return false;
        }
      }
    }
    times.sort((a,b)=>a-b);
    log(method==="getGenesisHash" ? "Solana Mainnet verified" :
      method+" "+times.length+"/"+count+" "+times[Math.floor(times.length/2)]+" ms");
  }
  return true;
}

