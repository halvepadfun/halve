import { socials } from "./public/fees.js";
import { pinataJwt } from "./pinata.mjs";
import { createHash } from "node:crypto";
export async function upload(file, name, request = fetch, jwt = pinataJwt(), singleBlock = false) {
  if (!jwt) throw Error("Set up Pinata before uploading metadata.");
  const form = new FormData();
  form.append("network", "public");
  if (singleBlock) form.append("cid_version", "unixfs-v1-2025");
  form.append("file", file, name);
  const result = await request("https://uploads.pinata.cloud/v3/files", {
    method: "POST",
    headers: { Authorization: "Bearer " + jwt },
    redirect: "error",
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (result.status===401 || result.status===403) throw Error("Check your Pinata JWT and Files write permission.");
  if (!result.ok) throw Error("IPFS upload failed (" + result.status + ").");
  const cid = (await result.json()).data?.cid;
  if (!/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})$/.test(cid))
    throw Error("Missing IPFS CID.");
  return "https://ipfs.io/ipfs/" + cid;
}
// Pinata's unixfs-v1-2025 uses raw leaves up to 1 MiB. Both files are
// smaller than a leaf. Prepare their URIs locally before wallet approval.
export function rawUri(bytes) {
  if (!bytes.length || bytes.length > 1048576) throw Error("Invalid IPFS block size.");
  const cid = Buffer.concat([Buffer.of(1, 0x55, 0x12, 32), createHash("sha256").update(bytes).digest()]);
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let encoded = "b", bits = 0, value = 0;
  for (const byte of cid) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) encoded += alphabet[(value << (5 - bits)) & 31];
  return "https://ipfs.io/ipfs/" + encoded;
}

export async function publish(
  { name, symbol, description, image, twitter, website },
  request = fetch,
  jwt = pinataJwt(),
  mode = "upload",
) {
  const links = socials({ twitter, website });
  const bytes = Buffer.from(image?.split(",")[1] || "", "base64");
  if (
    bytes.length > 800000 ||
    bytes.length < 32 ||
    bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
  )
    throw Error("Invalid PNG image.");
  async function file(content, name, type) {
    if (mode === "preview") return rawUri(content);
    const url = await upload(new Blob([content], {type}), name, request, jwt, mode === "verify");
    if (mode === "verify" && url !== rawUri(content))
      throw Error("IPFS returned a different CID. Nothing sent. Use separate approvals.");
    return url;
  }
  const imageUrl = await file(bytes, "token.png", "image/png");
  const metadata = {
    name,
    symbol,
    description,
    image: imageUrl,
    ...(links.website ? { external_url: links.website } : {}),
    ...(Object.keys(links).length ? { extensions: links } : {}),
    properties: {
      files: [{ uri: imageUrl, type: "image/png" }],
      category: "image",
    },
  };
  const uri = await file(Buffer.from(JSON.stringify(metadata)), "metadata.json", "application/json");
  return { uri, imageUrl };
}
