const fmt = (v,d=9) => v==null ? "—" : Number(v).toLocaleString("en-US",{maximumFractionDigits:d});
const sol = v => v==null ? "—" : fmt(Number(v)/1e9)+" SOL";
const short = k => k.slice(0,5)+"…"+k.slice(-5);

// Existing local operators may be serving the previous API until restarted.
// Only use read endpoints in this mode. Never estimate an unverified claim.
async function previous(api,owner) {
  const tokens=await api("launches");
  const positions=[],payouts=[];
  let balance=null;
  for (const t of tokens) {
    const [run,b]=await Promise.all([api("runs/"+t.id),api("balance/"+t.id,{owner})]);
    balance=b.sol;
    if (BigInt(b.tokens)>0n) positions.push({...t,units:b.tokens,price:run.market.at(-1)?.price});
    if (run.events.find(e=>e.mint&&e.pool)?.creator!==owner) continue;
    const paid=new Map();
    for(const {settlement:s} of run.events)
      if(s && run.events.some(e=>e.id===s.id+":pay" && e.signature)) paid.set(s.id,BigInt(s.payout));
    payouts.push({...t,paid:String([...paid.values()].reduce((a,b)=>a+b,0n)),state:"restart server for manual claims",
      last:run.events.findLast(e=>e.id?.endsWith?.(":pay"))?.signature});
  }
  return {sol:balance,positions,payouts};
}
export function openPortfolio({owner,provider,api,esc,icon,icons,hosted,sandbox,disconnect}) {
  if (document.querySelector("dialog.portfolio")) return;
  const dialog=document.createElement("dialog");
  dialog.className="portfolio";
  dialog.setAttribute("aria-label","Wallet portfolio");
  const network=sandbox?"Devnet":"Mainnet";
  dialog.innerHTML=`
    <div class="pfHead"><h2>${icon("wallet")}Portfolio</h2><span>${network}</span><button type="button" aria-label="Close portfolio" data-close>×</button></div>
    <div class="pfBody">
      <div class="pfAccount"><div><small>Available SOL</small><strong id="pfBalance">—</strong></div>
      <div><button type="button" data-copy-wallet title="Copy wallet address">${esc(short(owner))} ${icon("copy")}</button>
      <button type="button" data-refresh aria-label="Refresh portfolio">${icon("refresh-cw")}</button></div></div>
      <div class="pfTitle">Open positions <span id="pfCount"></span></div>
      <div id="pfPositions"><div class="pfEmpty">Reading balances…</div></div>
      <div class="pfTitle">Creator rewards <span>SOL</span></div>
      <div id="pfRewards"><div class="pfEmpty">Checking collections…</div></div>
      <div id="pfNotice" role="status"></div>
      <div class="pfFoot"><span>HALVE · ${network}</span><button type="button" data-disconnect>Disconnect wallet</button></div>
    </div>`;
  document.body.append(dialog);
  const el=q=>dialog.querySelector(q);
  const setNotice=s=>{el("#pfNotice").textContent=s};
  const empty=text=>'<div class="pfEmpty">'+esc(text)+'</div>';
  const token=t=>`<a class="pfAsset" href="/run/${esc(t.id)}"><img alt="" src="${esc(t.thumbnail||"/placeholder.svg")}"><span><b>$${esc(t.symbol)}</b><small>${esc(short(t.mint))} ↗</small></span></a>`;
  const close=()=>{if (dialog.open) dialog.close()};
  let active=true,loading=false,claiming=false,timeout,capabilities;
  const current=()=>active && dialog.open && provider.publicKey?.toString()===owner;
  function paint({sol:balance,positions,payouts}) {
    el("#pfBalance").textContent=sol(balance);
    el("#pfCount").textContent=positions?.length??"";
    el("#pfPositions").innerHTML=positions==null ? empty("Balances unavailable. Refresh to retry.") :
      positions.map(t=>`<div class="pfRow">${token(t)}
        <div><small>Balance</small><b>${fmt(+t.units/1e6,6)}</b></div>
        <div><small>Spot value</small><b class="pfBlue">${t.price ? fmt(+t.units/1e6*t.price,6)+" SOL":"—"}</b></div>
        <a class="pfTrade" href="/run/${esc(t.id)}">Trade ↗</a></div>`).join("") || empty("No open HALVE positions.");
    el("#pfRewards").innerHTML=payouts.map(t=>{
      const manual=t.payoutMode==="manual";
      const hasCredit=BigInt(t.held ?? 0)>0n;
      const state=capabilities?.mode==="owner-launch" && t.canSwitch==null && t.state!=="offline" ?
        "Restart HALVE to change payout mode" : t.state==="idle" ? (t.pending>0&&!t.claimable?"Below collection threshold":"Watching pool") :
        t.state==="offline" ? "Collector offline" : t.state==="indexing" ? "Verifying pool trades" : t.state;
      return `<div class="pfRow pfReward">${token(t)}
       <div><small>Paid to wallet</small>${t.last?`<a href="https://explorer.solana.com/tx/${encodeURIComponent(t.last)}" target="_blank" rel="noopener" title="Latest payout">${sol(t.paid)} ↗</a>`:`<b>${sol(t.paid)}</b>`}</div>
       <div><small>${hasCredit?"Accrued SOL":"Pending · est."}</small><b class="pfGold">${hasCredit?sol(t.held):t.finalAtCollection && t.pending == null && t.claimable ? "At settlement" : sol(t.pending)}</b></div>
       <button type="button" class="pfClaim" data-claim="${esc(t.id)}" ${t.claimable?"":"disabled"}>Claim SOL</button>
       <div class="pfInfo pfSettings">
         <div class="pfOptions" role="group" aria-label="Creator payouts for ${esc(t.symbol)}">
           ${["auto","manual"].map(mode=>`<button type="button" data-mode="${mode}" data-id="${esc(t.id)}" aria-pressed="${mode===(t.payoutMode??"auto")}" ${!t.canSwitch||mode===(t.payoutMode??"auto")?"disabled":""}>${mode==="auto"?"Auto-claim":"Manual"}</button>`).join("")}
         </div><span>${esc(state)}</span>
       </div>
       ${manual?'<small class="pfHeld">The router holds your share until you claim or switch to Auto-claim. Other distributions continue.</small>':""}
       </div>`;
    }).join("") || empty("No HALVE tokens created by this wallet.");
    for (const img of dialog.querySelectorAll(".pfAsset img")) {
      const fallback=()=>{img.onerror=null;img.src="/placeholder.svg"};
      img.onerror=fallback;
      if (img.complete && !img.naturalWidth) fallback();
    }
    for (const a of dialog.querySelectorAll('a[href^="/run/"]')) a.onclick=close;
    for (const b of dialog.querySelectorAll("[data-claim]:enabled")) b.onclick=()=>claim(b.dataset.claim,b);
    for (const b of dialog.querySelectorAll("[data-mode]:enabled")) b.onclick=()=>claim(b.dataset.id,b,b.dataset.mode);
  }
  async function load() {
    if (!current() || loading || claiming) return;
    clearTimeout(timeout);
    loading=true;
    el("[data-refresh]").disabled=true;
    try {
      if (hosted) {
        el("#pfPositions").innerHTML=empty("Live positions require the HALVE operator.");
        el("#pfRewards").innerHTML=empty("Collections are offline on this preview.");
        return;
      }
      capabilities??=await api("status");
      const data=capabilities.portfolio ? await api("portfolio?owner="+encodeURIComponent(owner)) : await previous(api,owner);
      if (current()) {
        paint(data);
        if(data.associatedOnly) el("#pfPositions").insertAdjacentHTML("beforeend",'<small class="pfInfo">Showing primary token accounts only. Refresh for all accounts.</small>');
      }
    } catch {
      if (current()) {
        el("#pfBalance").textContent="—";
        el("#pfCount").textContent="";
        el("#pfPositions").innerHTML=empty("Balances unavailable. Refresh to retry.");
        el("#pfRewards").innerHTML=empty("Rewards unavailable.");
      }
    } finally {
      loading=false;
      el("[data-refresh]").disabled=false;
      if (current()&&!hosted) timeout=setTimeout(load,15000);
    }
  }
  async function claim(id,button,action="collect") {
    if (claiming || loading || !current()) return;
    claiming=true;
    clearTimeout(timeout);
    button.disabled=true;
    el("[data-disconnect]").disabled=true;
    try {
      const proof=await api("claim-challenge/"+id,{owner,action});
      if(!current())return;
      if (!provider.signMessage) throw Error("Wallet does not support message signing.");
      setNotice(action==="collect"?"Sign the claim request in your wallet.":"Sign the payout preference in your wallet.");
      const signed=await provider.signMessage(new TextEncoder().encode(proof.message),"utf8");
      if (!current())return;
      const signature=btoa(String.fromCharCode(...(signed.signature??signed)));
      await api("claim/"+id,{owner,signature,nonce:proof.nonce,action});
      setNotice(action==="collect"?"Collection requested. Check the latest payout when it settles.":
        action==="manual"?"Manual mode applies from the next collection.":"Auto-claim enabled. Accrued SOL will go to your wallet.");
    } catch(e) {
      setNotice(e.code===4001?"Cancelled in wallet.":e.message);
    } finally {
      el("[data-disconnect]").disabled=false;
      claiming=false;
      if(current()) void load();
    }
  }
  el("[data-close]").onclick=close;
  el("[data-refresh]").onclick=()=>{setNotice("");void load()};
  el("[data-copy-wallet]").onclick=async()=>{
    try {await navigator.clipboard.writeText(owner);setNotice("Wallet address copied.");}
    catch {setNotice(owner);}
  };
  el("[data-disconnect]").onclick=async()=>{
    try {await disconnect();close();} catch {setNotice("Could not disconnect. Try again.");}
  };
  window.addEventListener("halve-wallet",close);
  window.addEventListener("halve-route",close);
  dialog.onclose=()=>{
    active=false;
    clearTimeout(timeout);
    window.removeEventListener("halve-wallet",close);
    window.removeEventListener("halve-route",close);
    dialog.remove();
  };
  icons();
  dialog.showModal();
  void load();
}
