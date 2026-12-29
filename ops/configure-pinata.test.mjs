import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,unlinkSync,rmdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {configurePinata} from "./configure-pinata.mjs";
import {pinataJwt,localConfig} from "../pinata.mjs";

test("owner mode picks up a verified JWT without touching RPC or exposing the token",async t=>{
  const tmp=mkdtempSync(join(tmpdir(),"halve-pinata-"));
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=tmp;
  process.argv.push("--owner-launch");
  const config=localConfig();
  mkdirSync(join(tmp,"HALVE","Mainnet"),{recursive:true});
  const original="HALVE_MAINNET_RPC=unchanged\r\nPINATA_JWT=\r\nHALVE_MAINNET=disabled\r\n";
  writeFileSync(config,original);
  t.after(()=>{
    process.argv.pop();
    if(previous===undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
    unlinkSync(config);
    for (const dir of [join(tmp,"HALVE","Mainnet"),join(tmp,"HALVE"),tmp]) rmdirSync(dir);
  });
  assert(!pinataJwt());
  const jwt="test.header.signature";
  const mock=async (url,options)=>{
    assert.equal(url,"https://api.pinata.cloud/data/testAuthentication");
    assert.equal(options.method,"GET");
    assert.equal(options.headers.authorization,"Bearer "+jwt);
    assert.equal(options.redirect,"error");
    return Response.json({message:"OK"});
  };
  await configurePinata("Bearer "+jwt+"\r\n",config,mock);
  assert.equal(pinataJwt(),jwt);
  assert.equal(readFileSync(config,"utf8"),original.replace("PINATA_JWT=","PINATA_JWT="+jwt));
  for (const status of [401,403,429,500]) {
    await assert.rejects(configurePinata("new.header.signature",config,async()=>new Response(jwt,{status})),
      err=>!err.message.includes("signature"));
  }
  await assert.rejects(configurePinata(jwt+"\nHALVE_MAINNET=enabled",config,mock),/JWT/);
  await assert.rejects(configurePinata(jwt,config,async()=>{throw Error(jwt);}),/unavailable/);
  await assert.rejects(configurePinata(jwt,config,async()=>{
    writeFileSync(config,original);
    return Response.json({message:"OK"});
  }),/save/);
  assert.equal(readFileSync(config,"utf8"),original);
  assert(!pinataJwt());
});
