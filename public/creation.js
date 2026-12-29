import { visit } from "./route.js";
import { api, esc, connected, activeProvider } from "./app.js";
const encode = (bytes) => btoa(String.fromCharCode(...bytes));
const decode = (data) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// A collector deposit is a separate, wallet-sent transfer. Never follow it
// with an automatic launch, and never retry the transfer on a timeout.
export function reviewReserve(dialog, reserve, review) {
  const {owner,operator,due} = reserve;
  const provider = activeProvider;
  const sol = n => (n/1e9).toLocaleString("en-US",{maximumFractionDigits:9})+" SOL";
  dialog.innerHTML = `<div class="reviewBar"><small>COLLECTOR RESERVE</small><span><em></em> MAINNET</span><button type="button" class="dismiss" aria-label="Close">×</button></div>
    <div class="reviewBody">
      <h3>Top up the collector</h3>
      <div class="costs"><div>Current balance <b>${sol(Math.round(reserve.balance*1e9))}</b></div>
        <div>Required balance <b>${sol(reserve.target)}</b></div>
        <div>Transfer <b>${sol(due)} + network fee</b></div></div>
      <div class="reviewWallet"><small>FROM · CREATOR</small><div>${esc(owner)}</div></div>
      <div class="reviewWallet"><small>TO · LOCAL COLLECTOR</small><div>${esc(operator)}</div></div>
      <p class="hint">This separate transfer funds automatic collection, payouts and migration. SOL stays in the service wallet even if you cancel the launch.</p>
      <label class="reserveCheck"><input id="verifyReserve" type="checkbox">I backed up the operator key and verified both addresses.</label>
      <div id="funds" role="status"></div>
      <button type="button" id="confirm" disabled>Fund reserve</button>
      <button type="button" id="reviewBack">Back to review</button>
    </div>`;
  dialog.scrollTop = 0;
  const q = s=>dialog.querySelector(s);
  const submit=q("#confirm"), back=q("#reviewBack"), consent=q("#verifyReserve"), info=q("#funds");
  const current=()=>dialog.open && submit===q("#confirm") && connected===owner &&
    activeProvider===provider && provider?.publicKey?.toString()===owner;
  q(".dismiss").onclick=()=>dialog.close();
  back.onclick=()=>{ if (current()) review(); };
  if (!provider?.signAndSendTransaction || !provider.signMessage || !provider.signTransaction) {
    info.textContent="Reconnect with Phantom to fund the reserve and sign the launch.";
    return;
  }
  consent.onchange=()=>{ submit.disabled=!consent.checked; };
  submit.onclick=async()=>{
    if (!current() || !consent.checked || submit.disabled) return;
    submit.disabled=back.disabled=consent.disabled=true;
    try {
      if (!Number.isSafeInteger(due) || due<=0 || due>50000000 || reserve.target!==50000000 ||
          reserve.target-Math.round(reserve.balance*1e9)!==due || owner===operator)
        throw Error("Unexpected reserve amount. Check again.");
      const plan=await api("funding-plan",{owner,operator,due,backup:true});
      if (!current()) return;
      if (plan.owner!==owner || plan.operator!==operator || plan.due!==due)
        throw Error("Reserve changed. Check again.");
      const {PublicKey,TransactionMessage,VersionedTransaction,SystemProgram}=window.solanaWeb3;
      const payerKey=new PublicKey(owner);
      const tx=new VersionedTransaction(new TransactionMessage({
        payerKey,recentBlockhash:plan.blockhash,
        instructions:[SystemProgram.transfer({fromPubkey:payerKey,toPubkey:new PublicKey(operator),lamports:due})]
      }).compileToV0Message());
      submit.textContent="Confirm in wallet";
      await provider.signAndSendTransaction(tx);
      if (current()) review();
    } catch (e) {
      if (!current()) return;
      info.textContent=e.code===4001 ? "Cancelled. Wait for the transfer window to expire before retrying." :
        "Check the balance and wallet history before retrying. " + e.message;
      back.disabled=false;
      submit.textContent="Check required";
    }
  };
}
async function artwork(src) {
  const img = new Image();
  img.src = src || "/placeholder.svg";
  await img.decode();
  const canvas = document.createElement("canvas");
  const size = Math.min(img.naturalWidth, img.naturalHeight);
  canvas.width = canvas.height = src ? 400 : 384;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = !!src;
  ctx.drawImage(
    img,
    (img.naturalWidth - size) / 2,
    (img.naturalHeight - size) / 2,
    size,
    size,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas.toDataURL("image/png");
}
// Creating from the review always starts with the settings on that review.
export function launchFlow(dialog, draft) {
  return runLaunch(dialog, draft, null);
}
export function checkLaunch(dialog, id) {
  return runLaunch(dialog, null, id);
}
async function runLaunch(dialog, draft, resume) {
  const owner = connected,
    provider = activeProvider;
  const current = () => {
    if (
      !dialog.open ||
      !owner ||
      provider !== activeProvider ||
      connected !== owner ||
      provider.publicKey?.toString() !== owner
    )
      throw Error("Wallet changed. Reconnect the original wallet.");
  };
  const progress = (message, detail = "") => {
    if (!dialog.querySelector(".creating")) {
      dialog.setAttribute("aria-label", "Creating token");
      dialog.innerHTML = '<div class="creating" role="status" aria-live="polite"><div class="coin"></div><strong></strong><span class="hint"></span></div>';
    }
    dialog.querySelector(".creating strong").textContent = message;
    const hint = dialog.querySelector(".creating .hint");
    hint.hidden = !detail;
    hint.textContent = detail;
    dialog.scrollTop = 0;
  };
  const stepLabel = (job) => job.state === "config"
    ? "1/2 · Pool configuration"
    : Number(job.buy) > 0 ? "2/2 · Token and first buy" : "2/2 · Create token";
  let id = resume;
  let batchPlan;
  try {
    current();
    if (!id) {
      if (!draft.batch && !provider.signMessage)
        throw Error("This wallet does not support message signing.");
      progress(draft.noArtwork ? "Preparing token…" : "Preparing public metadata…");
      const input = {
        owner,
        name: draft.name,
        symbol: draft.symbol,
        policy: draft.policy,
        description: draft.description,
        buyFeeBps: draft.buyFeeBps,
        sellFeeBps: draft.sellFeeBps,
        twitter: draft.twitter,
        website: draft.website,
        buy: draft.buy,
        image: draft.noArtwork ? "" : await artwork(draft.picture),
      };
      if (draft.batch) {
        const batch = await api("launch-batch",input);
        current();
        if (batch.owner!==owner || !batch.id || batch.wires?.length!==2)
          throw Error("Unexpected launch details.");
        const txs=batch.wires.map((wire,i) => {
          const tx=window.solanaWeb3.VersionedTransaction.deserialize(decode(wire));
          checkTransaction(tx,batch,i===0 ? batch.config : batch.mint);
          return tx;
        });
        const messages=txs.map(tx=>encode(tx.message.serialize()));
        progress("Approve both transactions", "Pool setup · Token creation" +
          (Number(input.buy)>0 ? " + "+input.buy+" SOL first buy" : ""));
        let signed;
        try {
          signed=await provider.signAllTransactions(txs);
        } catch (e) {
          if (e?.code===4001) throw e;
          throw Error("Wallet batch unavailable. Nothing sent. Select Use separate wallet approvals in Details.");
        }
        current();
        if (signed?.length!==2 || signed.some((tx,i)=>
            encode(tx.message.serialize())!==messages[i] || !tx.signatures[0]?.some(Boolean)))
          throw Error("Wallet did not sign both original transactions. Nothing sent. Try separate approvals in Details.");
        progress("Preparing launch…",draft.noArtwork ? "Checking signatures…" : "Publishing and verifying metadata…");
        batchPlan=batch;
        id=batch.id;
        try {
          await api("batch-authorize/"+id,{signed:signed.map(tx=>encode(tx.serialize()))});
        } catch (e) {
          // Keep the status link on transport errors, where a broadcast may
          // already have happened. A rejected preflight has no saved job.
          if (/Nothing sent\.|No submission\.|IPFS upload failed|Check your Pinata JWT/.test(e.message)) id=null;
          throw e;
        }
      } else {
        const proof = await api("challenge", input);
        current();
        progress(draft.noArtwork ? "Approve the token settings in your wallet…" : "Approve metadata in your wallet…");
        const signed = await provider.signMessage(
          new TextEncoder().encode(proof.message),
          "utf8",
        );
        current();
        progress(draft.noArtwork ? "Preparing the pool…" : "Publishing image and metadata…");
        const created = await api("prepare", {
          id: proof.id,
          input,
          signature: encode(signed.signature ?? signed),
        });
        id = created.id;
      }
    }
    if (resume) progress("Checking saved launch…");
    // A wallet request is issued at most once per stage. Only the server's
    // finalized state transition can unlock the next request.
    let expected = resume ? null : "config";
    let plan=batchPlan;
    for (let i = 0; i < 100; i++) {
      let job;
      try {
        job = await api("progress/" + id);
      } catch (e) {
        // The background indexer may be reconciling this same signature.
        if (e.message !== "Checking launch. Please retry.") throw e;
        await pause(1200);
        continue;
      }
      current();
      if (job.owner !== owner) throw Error("Wrong creator wallet.");
      if (job.id !== id || (plan && (job.mint !== plan.mint || job.config !== plan.config)))
        throw Error("Launch details changed. Check progress before continuing.");
      plan ??= job;
      if (job.state === "complete") {
        dialog.close();
        visit("/run/" + id);
        return;
      }
      if (job.pending) {
        progress(stepLabel(job), "Waiting for Solana confirmation…");
        await pause(1800);
        continue;
      }
      if (job.state !== "config" && job.state !== "launch")
        throw Error("Unknown launch stage. Check progress before continuing.");
      if (batchPlan) throw Error(job.lastError || "Check progress before signing again.");
      if (resume && !expected) {
        dialog.setAttribute("aria-label", "Review launch");
        dialog.innerHTML = `<div class="reviewBody resumeReview"><h3>Resume $${esc(job.symbol)}</h3><p>${esc(job.name)} · Solana Mainnet</p><p class="hint">Mint · ${esc(job.mint)}</p><p>First buy · ${esc(job.buy)} SOL<br>HALVE buy / sell · ${(job.buyFeeBps ?? job.feeBps) / 100}% / ${(job.sellFeeBps ?? job.feeBps) / 100}%<br>DBC pool · ${job.feeBps / 100}%${job.platformBps ? "<br>HALVE · 0.5% of SOL volume from collected pool fees" : ""}<br>Creator share · ${job.policy.initialBps / 100}% → ${job.policy.floorBps / 100}%<br>Burn / LP / rewards · ${job.policy.burnBps / 100} / ${job.policy.lpBps / 100} / ${job.policy.holderBps / 100}%</p>${job.uri ? `<a href="${esc(job.uri)}" target="_blank" rel="noopener">View public metadata ↗</a>` : ""}<p>${esc(job.lastError || "")}</p><div class="actions"><button type="button" class="dismiss">Close</button></div><button type="button" id="confirm">${job.state === "config" ? "Continue both steps" : "Continue in wallet"}</button></div>`;
        // Opening a progress link never triggers a wallet request on its own.
        if (!(await confirmRecovery())) return;
      } else {
        if (job.lastError) throw Error(job.lastError);
        if (job.state !== expected)
          throw Error("Launch status changed. Check progress before signing again.");
      }
      await sign(job);
      expected = job.state === "config" ? "launch" : "complete";
    }
    throw Error("Confirmation pending. Check status before continuing.");
  } catch (e) {
    failure(e);
  }
  function confirmRecovery() {
    return new Promise((resolve) => {
      const cancel = () => resolve(false);
      dialog.addEventListener("close", cancel, { once: true });
      dialog.querySelector(".dismiss").onclick = () => dialog.close();
      const approve = dialog.querySelector("#confirm");
      approve.onclick = () => {
        approve.disabled = true;
        dialog.removeEventListener("close", cancel);
        resolve(true);
      };
    });
  }
  function checkTransaction(tx,job,signer) {
    const keys = tx.message.staticAccountKeys;
    if (
      tx.message.header.numRequiredSignatures !== 2 ||
      keys[0].toBase58() !== owner ||
      keys[1].toBase58() !== signer ||
      !keys.some((k) => k.toBase58() === job.config)
    )
      throw Error("Unexpected launch message.");
    if (!tx.signatures[1]?.some(Boolean) || tx.signatures[0].some(Boolean))
      throw Error("The launch service could not prepare the signature. Check progress before trying again.");
  }
  async function sign(job) {
    current();
    const step = stepLabel(job);
    progress(step, "Checking network and fees…");
    const intent = await api("message/" + id, {});
    if (intent.owner !== owner || intent.state !== job.state) throw Error("Unexpected launch message.");
    const tx = window.solanaWeb3.VersionedTransaction.deserialize(decode(intent.wire));
    checkTransaction(tx,job,job.state==="config" ? job.config : job.mint);
    const before = encode(tx.message.serialize());
    current();
    const lamports = Number(intent.debit);
    if (!Number.isSafeInteger(lamports) || lamports <= 0)
      throw Error("Could not verify the estimated cost. Nothing sent.");
    progress(step, "Confirm in wallet · Est. " + lamports / 1e9 + " SOL");
    const signed = await provider.signTransaction(tx);
    current();
    if (before !== encode(signed.message.serialize())) {
      const original = window.solanaWeb3.VersionedTransaction.deserialize(decode(intent.wire)).message;
      const actual = signed.message;
      const reason = actual.recentBlockhash !== original.recentBlockhash
        ? "blockhash" : actual.compiledInstructions.length !== original.compiledInstructions.length
          ? "instruction count" : "transaction data";
      throw Error("Wallet changed the " + reason + ". Nothing sent. Review wallet settings before resuming.");
    }
    progress(step, "Waiting for Solana confirmation…");
    await api("authorize/" + id, { signed: encode(signed.serialize()) });
  }
  function failure(e) {
    if (!dialog.open) return;
    dialog.setAttribute("aria-label", "Launch paused");
    const lag = /minimum context slot|while Solana nodes sync/i.test(e.message);
    const message = e.code === 4001 ? "Wallet request cancelled." : lag ?
      "Solana is still syncing. Try again in a few seconds." : e.message;
    dialog.innerHTML = `<div class="reviewBody"><h3>Launch paused</h3>
      <p role="alert">${esc(message)}</p>
      ${id ? '<p class="hint">Check this launch before starting another one. Copy the link to return later.</p>' : ""}
      <div class="actions">${id ? '<a class="textlink" href="/resume/' + esc(id) + '">Check progress ↗</a>' : ""}<button type="button">Close</button></div></div>`;
    dialog.querySelector("button").onclick = () => dialog.close();
    const link = dialog.querySelector("a");
    if (link) link.onclick = e => {
      e.preventDefault();
      checkLaunch(dialog, id);
    };
  }
}
