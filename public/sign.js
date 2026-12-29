// The wallet signs the reviewed single-signer message. Only the local API broadcasts it.
export async function signSwap(provider, lib, trade, mint, owner) {
  if (
    !provider?.signTransaction ||
    provider.publicKey?.toString() !== owner ||
    trade.owner !== owner ||
    trade.mint !== mint
  )
    throw Error("Wallet or token changed.");
  if (Date.now() > trade.expires)
    throw Error("Quote expired. Refresh the quote.");
  const tx = lib.VersionedTransaction.deserialize(
    Uint8Array.from(atob(trade.wire), (c) => c.charCodeAt(0)),
  );
  if (
    tx.message.header.numRequiredSignatures !== 1 ||
    tx.message.staticAccountKeys[0].toBase58() !== owner ||
    !tx.message.staticAccountKeys.some((a) => a.toBase58() === mint)
  )
    throw Error("Unexpected mint or fee payer.");
  const before = btoa(String.fromCharCode(...tx.message.serialize()));
  const signed = await provider.signTransaction(tx);
  if (
    provider.publicKey?.toString() !== owner ||
    before !== btoa(String.fromCharCode(...signed.message.serialize()))
  )
    throw Error("Wallet or message changed.");
  return {
    ticket: trade.ticket,
    signed: btoa(String.fromCharCode(...signed.serialize())),
  };
}

// Keep the public signature before the network request so the receipt
// can be checked after a lost response. Never persist signed wire bytes.
export function swapSignature(signed) {
  const bytes = Uint8Array.from(atob(signed),c=>c.charCodeAt(0));
  if (bytes[0]!==1 || bytes.length<66) throw Error("Unexpected signed swap.");
  const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let result="",zeroes=0,n=0n;
  for (const byte of bytes.slice(1,65)) {
    if (!byte && !n) zeroes++;
    n=n*256n+BigInt(byte);
  }
  if (!n) throw Error("Missing wallet signature.");
  for (;n;n/=58n) result=alphabet[Number(n%58n)]+result;
  return "1".repeat(zeroes)+result;
}
