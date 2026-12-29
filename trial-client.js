import { connected, activeProvider, api, privateTrial } from "./app.js";
import { here, visit } from "./route.js";

if (privateTrial) {

const box = document.getElementById("launchStatus");
box.hidden = false;
box.style.cssText="display:grid;gap:10px;overflow-wrap:anywhere;line-height:1.55";
box.innerHTML = `
<strong id="testHeading">MAINNET · ONE PUBLIC TOKEN</strong>
<button id="testProgress" type="button" hidden>Check TEST progress</button>
<span id="testIntro">test / $TEST · No artwork or links. Set the first buy on step 2. Pool setup takes two paid transactions.</span>
<div id="operatorPanel">
<div id="setupTrial">
  <div>Creator · <b id="testOwner"></b></div>
  <div style="margin-top:8px">HALVE collector · <b id="reserve">Checking…</b></div>
  <div style="color:#ffda75;user-select:all" id="serviceAddress"></div>
  <p>Separate 0.05 SOL reserve. The local service spends it on fee collection, distribution and migration. Keep this PC running. The reserve remains in the service wallet even if you cancel creation.</p>
  <label style="display:flex;align-items:center;gap:8px;text-transform:none"><input type="checkbox" id="backedUp" style="appearance:auto;width:18px;height:18px;flex-shrink:0">I backed up the operator key and verified both addresses.</label>
</div>
<div style="display:flex;gap:8px;flex-wrap:wrap"><button id="reviewWallet" type="button">Connect wallet</button><button type="button" id="recheck">Refresh balance</button></div>
<span id="testInfo" aria-live="polite"></span></div>`;
const q = (selector)=>box.querySelector(selector);
const pair=q("#reviewWallet"), backup=q("#backedUp"), info=q("#testInfo");
const sol = n => (n/1e9).toFixed(9).replace(/0+$/,"").replace(/\.$/,"");
let state, busy=false, timer, version=0;
function refresh() {
  const completed=state?.stage==="complete" && state.job;
  q("#testHeading").textContent=completed ? "MAINNET · TEST LIVE" : "MAINNET · ONE PUBLIC TOKEN";
  const simple=completed && state.walletSwaps;
  const localAccess=sessionStorage.getItem("localTest");
  q("#operatorPanel").hidden=!!(simple && (!localAccess || state.paired));
  box.closest(".maker")?.classList.toggle("completedTrial",!!simple);
  box.classList.toggle("liveTrial",!!simple);
  if(completed) {
    q("#testIntro").innerHTML='<a href="/">Launch console ↗</a> <a href="/run/'+encodeURIComponent(state.job)+'">Trade TEST ↗</a>';
    if (simple) q("#testHeading").textContent="TEST · LIVE ON MAINNET";
    q("#setupTrial p").textContent="Collector settings only. Resuming payouts spends the existing service reserve. No new deposit required.";
  }
  const match=connected && state?.owner===connected;
  const ready=match && state.paired;
  const access=localAccess;
  q("#testOwner").textContent=connected || "Not connected";
  q("#reserve").textContent = state ? state.balance+" SOL" : "Unavailable";
  q("#serviceAddress").textContent = state?.operator || "";
  q("#setupTrial").hidden=!!ready;
  pair.hidden=!!ready;
  pair.textContent = !connected ? "Connect wallet" : state?.waiting ? "Awaiting confirmation" :
    state?.due ? "Review reserve · "+sol(state.due)+" SOL" : simple ? "Resume collector" : "Use this creator";
  pair.disabled=busy || (!!connected && (!state || state.waiting || !backup.checked || !access || state.paired || (state.owner && !match)));
  info.textContent = !state ? "Check your network and refresh the balance." :
    state.owner && connected && !match ? "Reconnect the registered creator wallet." :
    state.paired ? !connected ? "Connect your creator wallet." : state.stage==="complete" ? "Token created. Open Explore to trade." :
      state.job ? "Resume TEST above. Your collector reserve is already set up." : "Ready. Review the launch and approve both transactions." :
    !access ? "Open the private Open test.html shortcut to register a wallet." :
    state.waiting ? "Checking finality. If you declined, wait until the transaction expires before retrying." :
    state.due ? "Confirm the reserve separately in your wallet. No automatic transfer." :
    simple ? "Trading works without the collector." : state.job ? "Existing TEST found. Use the same creator to resume without funding again." : "Confirm your creator address to start.";
  const resume=q("#testProgress");
  resume.hidden=!(ready && state.job && state.stage!=="complete");
  if (!resume.hidden) {
    resume.textContent = state.stage === "config" ? "Resume TEST · 1/2 · Configuration ↗" : "Resume TEST · 2/2 · Pool and first buy ↗";
    resume.onclick=async()=>{
      if (state.owner!==connected) return;
      const dialog=document.querySelector("#modal");
      dialog.className="review";
      dialog.showModal();
      await (await import("./creation.js")).checkLaunch(dialog,state.job);
    };
  }
}
async function check() {
  clearTimeout(timer);
  const request = ++version;
  // Returning traders only need the local pool record. Do not fetch the
  // collector balance or show setup steps when the operator RPC is busy.
  if (!sessionStorage.getItem("localTest")) {
    const [health, jobs] = await Promise.all([
      api("status").catch(()=>null), api("launches").catch(()=>null),
    ]);
    if (version!==request) return;
    if (health?.walletSwaps && jobs?.length===1 && jobs[0].state==="complete" && jobs[0].symbol==="TEST") {
      state={job:jobs[0].id,stage:"complete",walletSwaps:true};
      refresh();
      return;
    }
  }
  const result=await api("trial").catch(()=>null);
  if (version!==request) return;
  state=result;
  refresh();
  if (state?.waiting) timer=setTimeout(check,6000);
}
q("#recheck").onclick=check;
const onLaunch = () => ["","launch","explore"].includes(here());
window.addEventListener("halve-wallet",()=>{
  backup.checked=false;
  refresh();
  if (onLaunch() && !box.classList.contains("liveTrial")) check();
});
backup.onchange=refresh;
function reviewFunding({operator,due,owner}) {
  const dialog=document.querySelector("#modal");
  dialog.className="review";
  dialog.setAttribute("aria-label","Review reserve transfer");
  dialog.innerHTML=`<div class="reviewBody" style="overflow-wrap:anywhere">
    <small>MAINNET · SOL TRANSFER</small><h3>Fund the HALVE collector</h3>
    <p>From</p><b id="reserveFrom"></b><p>To · local service wallet</p><b id="reserveTo"></b>
    <p>This transfer is separate from the first buy. Network fees apply. It cannot be reversed by closing HALVE.</p>
    <button class="dismiss" type="button">Cancel</button>
    <button id="confirm" type="button">Confirm in wallet · ${sol(due)} SOL</button>
    </div>`;
  dialog.querySelector("#reserveFrom").textContent=owner;
  dialog.querySelector("#reserveTo").textContent=operator;
  dialog.showModal();
  return new Promise(resolve=>{
    dialog.addEventListener("close",()=>{if (!dialog.open) resolve(false)},{once:true});
    dialog.querySelector(".dismiss").onclick=()=>dialog.close();
    dialog.querySelector("#confirm").onclick=()=>{resolve(true);dialog.close()};
  });
}
async function fund(input,provider) {
  const same=()=>connected===input.owner && activeProvider===provider && provider?.publicKey?.toString()===connected;
  if (!provider?.signAndSendTransaction) throw Error("Use Phantom or fund the displayed collector from your wallet and refresh.");
  if (!await reviewFunding(input) || !same()) return;
  const plan=await api("funding-plan",input);
  if (!same() || input.operator!==plan.operator || input.owner!==plan.owner ||
    plan.due!==input.due || !Number.isSafeInteger(plan.due) || plan.due<=0 || plan.due>50000000)
    throw Error("Service address or amount changed. Refresh.");
  const {PublicKey,TransactionMessage,VersionedTransaction,SystemProgram}=window.solanaWeb3;
  const payerKey=new PublicKey(connected);
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey, recentBlockhash:plan.blockhash,
    instructions:[SystemProgram.transfer({fromPubkey:payerKey,toPubkey:new PublicKey(plan.operator),lamports:plan.due})]
  }).compileToV0Message());
  info.textContent="Confirm the reserve transfer in your wallet.";
  await provider.signAndSendTransaction(tx);
}
pair.onclick=async()=>{
  if (!connected) return document.querySelector("#wallet").click();
  if (busy || pair.disabled) return;
  busy=true;
  const input={owner:connected,ticket:sessionStorage.getItem("localTest"),backup:backup.checked,operator:state.operator,due:state.due};
  refresh();
  try {
    const existing = !input.due && state.stage==="complete" && state.job;
    if(input.due) await fund(input,activeProvider);
    else {
      await api("pair",input);
      sessionStorage.removeItem("localTest");
    }
    busy=false;
    await check();
    if (existing && state?.paired && state.job===existing && state.owner===connected) visit("/run/"+existing);
  } catch(e) {
    busy=false;
    await check();
    info.textContent=e.code===4001 ? "Cancelled. Check the balance before retrying." : e.message;
  }
};
window.addEventListener("halve-route",()=>{
  if (onLaunch()) check();
  else { clearTimeout(timer); ++version; }
});
refresh();
if (onLaunch()) check();

}
