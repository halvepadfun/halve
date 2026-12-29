import assert from "node:assert/strict";

// Read-only checks against a new deployment, before enabling any signing.
const target = new URL(process.argv[2] || "http://127.0.0.1:4174");
if (target.protocol !== "https:" &&
    !(target.protocol === "http:" && ["localhost", "127.0.0.1"].includes(target.hostname)))
  throw Error("Use HTTPS or a local loopback address.");
async function get(path, expected = 200) {
  const response = await fetch(new URL(path, target.origin), {
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, path + " returned " + response.status);
  return response;
}
const status = await (await get("/api/status")).json();
assert.equal(status.network, "mainnet-beta");
assert.equal(status.mode, "preview");
for (const flag of ["enabled", "signing", "walletSwaps", "publicLaunches"])
  assert.equal(status[flag], false, flag);
const html = await (await get("/")).text();
assert.match(html, /\/pages\.js/);
assert.doesNotMatch(html, /data-(?:sandbox|trial|owner-launch|hosted)\b/);
for (const page of ["/docs/3", "/simulator"])
  assert.equal(await (await get(page)).text(), html, page);
for (const file of ["pages.js","route.js","app.js","terminal.js","style.css","solana.js","chart-lib.js","coin.svg"]) {
  const r = await get("/" + file);
  assert.ok((await r.arrayBuffer()).byteLength > 0, file);
}
await (await get("/api/launches")).json();
for (const path of ["/.env.mainnet","/server.mjs","/.mainnet/index.sqlite"])
  await get(path, 404);
console.log("HALVE closed launch verified at", target.origin);
