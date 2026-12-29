import {readFileSync,writeFileSync,renameSync,unlinkSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {localConfig} from "../pinata.mjs";

// Never echo input, credentials or provider response bodies.
export async function configurePinata(raw, config, request=fetch) {
  const jwt = raw.trim().replace(/^Bearer\s+/i,"");
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt) || jwt.length>32768)
    throw Error("Paste only the JWT from Pinata, not the API key or secret.");
  const original=readFileSync(config,"utf8");
  const entry=/^[ \t]*PINATA_JWT[ \t]*=[^\r\n]*/gm;
  if (original.match(entry)?.length!==1)
    throw Error("Expected one PINATA_JWT entry in the local server configuration.");
  const result=await request("https://api.pinata.cloud/data/testAuthentication",{
    method:"GET",headers:{accept:"application/json",authorization:"Bearer "+jwt},
    redirect:"error",signal:AbortSignal.timeout(12000),
  }).catch(()=>null);
  if (!result) throw Error("Pinata unavailable. Check your connection and try again.");
  if (!result.ok) {
    if ([401,403].includes(result.status)) throw Error("Pinata rejected the JWT. Check the key and its permissions.");
    throw Error("Pinata authentication failed. Try again later.");
  }
  const response=await result.json().catch(()=>null);
  if (!response?.message || response.error) throw Error("Unexpected authentication response from Pinata.");
  const next=original.replace(entry,"PINATA_JWT="+jwt);
  const temp=config+"."+randomUUID()+".tmp";
  try {
    writeFileSync(temp,next,{flag:"wx",mode:0o600});
    if (readFileSync(config,"utf8")!==original) throw Error("Settings changed. Please retry.");
    renameSync(temp,config);
  } catch(e) {
    if (e.code!=="EEXIST") {try {unlinkSync(temp);} catch {}}
    throw Error("Could not save Pinata. Check your local settings and retry.");
  }
}

if (import.meta.main) {
  try {
    await configurePinata(readFileSync(0,"utf8"),localConfig());
    console.log("Pinata connected. Reload HALVE. No files have been uploaded.");
  } catch(e) {
    console.error(e.code ? "Could not read local HALVE settings." : e.message);
    process.exitCode=1;
  }
}
