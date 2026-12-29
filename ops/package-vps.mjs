import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = resolve(process.argv[2] ?? join(root, "..", "HALVE-VPS.tar.gz"));
const temp = mkdtempSync(join(tmpdir(), "halve-release-"));
const stage = join(temp, "HALVE");
// Include only runtime entry points and their support files. Never copy a working tree.
const files = [
  "package.json", "package-lock.json", "policy.json", "MAINNET.md",
  ...("server service coin own-coin collectors collector worker operator trial pool net keys ledger " +
      "launch-mainnet mainnet market trades routes split origin pinata metadata platform " +
      "creator-payments portfolio side-fees indexer usd curve rpc-context setup-mainnet")
    .split(" ").map(name => name + ".mjs"),
  ...readdirSync(join(root, "licenses")).filter(name => /^[\w-]+\.txt$/.test(name)).map(name => "licenses/" + name),
  ...readdirSync(join(root, "public"))
    .filter(name => /^[\w-]+\.(?:html|css|js|svg|woff2)$|^source\.zip$/.test(name))
    .map(name => "public/" + name),
  ...["README.md","Caddyfile","halve.service","mainnet.env.example","rpc-check.mjs",
    "rpc-probe.mjs","check-closed.mjs"].map(name => "ops/" + name)
];
try {
  for (const name of files) {
    const src = join(root, name), dest = join(stage, name);
    if (!lstatSync(src).isFile()) throw Error("Unexpected file type: " + name);
    mkdirSync(dirname(dest), {recursive:true});
    if (/\.(?:woff2|zip)$/.test(name)) {
      copyFileSync(src, dest);
      continue;
    }
    let data = readFileSync(src, "utf8").replace(/\r\n/g, "\n");
    if (/-----BEGIN [^\n]*PRIVATE KEY-----|[?&]api-key=[A-Za-z0-9_-]{12,}|eyJ[\w-]{15,}\.[\w-]{16,}\.[\w-]{16,}/i.test(data))
      throw Error("Review credentials in " + name);
    if (name === "package.json") {
      const pkg = JSON.parse(data);
      pkg.scripts = Object.fromEntries(["start","mainnet","setup:mainnet","rpc:check"].map(k=>[k,pkg.scripts[k]]));
      pkg.scripts["check:closed"] = "node ops/check-closed.mjs";
      data = JSON.stringify(pkg, null, 2) + "\n";
    }
    if (name === "public/index.html") data = data.replace(" data-sandbox", " data-vps data-sandbox");
    writeFileSync(dest, data);
  }
  // Windows tar records writable files as 0666 and directories as 0777.
  // Set POSIX modes explicitly, including for extraction by root on the VPS.
  const pack = `
import sys, tarfile
def release_entry(entry):
    if not (entry.isfile() or entry.isdir()):
        raise ValueError(entry.name)
    entry.mode = 0o755 if entry.isdir() else 0o644
    entry.uid = entry.gid = 0
    entry.uname = entry.gname = "root"
    return entry
with tarfile.open(sys.argv[1], "w:gz", format=tarfile.USTAR_FORMAT) as release:
    release.add(sys.argv[2], arcname="HALVE", filter=release_entry)
`;
  execFileSync(process.platform === "win32" ? "python" : "python3", ["-I", "-c", pack, out, stage]);
  const digest = createHash("sha256").update(readFileSync(out)).digest("hex");
  console.log(out, files.length, "files", digest);
} finally {
  rmSync(temp, {recursive:true,force:true});
}
