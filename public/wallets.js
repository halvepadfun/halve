import icons from "./wallet-icons.js";
// Standard registration supports extensions that don't inject window.solana.
const registered = new Set();
export const registry = {
  register(...wallets) {
    wallets.forEach((w) => registered.add(w));
    return () => wallets.forEach((w) => registered.delete(w));
  },
};
if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("wallet-standard:register-wallet", (e) =>
    e.detail(registry),
  );
  window.dispatchEvent(
    new CustomEvent("wallet-standard:app-ready", { detail: registry }),
  );
}
export function standardProvider(wallet, chain, web3) {
  const f = wallet.features,
    events = new Map();
  let account, unsubscribe;
  const select = (accounts) =>
    accounts?.find(
      (a) =>
        a.chains.includes(chain) &&
        a.features.includes("solana:signTransaction"),
    );
  const notify = (accounts) => {
    account = select(accounts);
    events.get(account ? "accountChanged" : "disconnect")?.(account?.address);
  };
  return {
    name: wallet.name,
    icon: wallet.icon,
    get publicKey() {
      return account?.address;
    },
    on: (name, fn) => events.set(name, fn),
    removeListener(name) {
      events.delete(name);
      if (!events.size) unsubscribe?.();
    },
    async connect(options) {
      const result = options?.silent
        ? await f["standard:connect"].connect({silent:true})
        : await f["standard:connect"].connect();
      account = select(result.accounts);
      if (!account) throw Error("Select a compatible Solana account.");
      unsubscribe?.();
      unsubscribe = f["standard:events"]?.on("change", (e) => {
        if (e.accounts) notify(e.accounts);
      });
      return { publicKey: account.address };
    },
    resumeTrusted() {
      return this.connect({silent:true});
    },
    async disconnect() {
      unsubscribe?.();
      account = undefined;
      await f["standard:disconnect"]?.disconnect();
    },
    async signMessage(message) {
      if (!f["solana:signMessage"])
        throw Error("This wallet cannot authorize metadata.");
      const [r] = await f["solana:signMessage"].signMessage({
        account,
        message,
      });
      return r.signature;
    },
    signAndSendTransaction: f["solana:signAndSendTransaction"] ? async (tx) => {
      const [result] = await f["solana:signAndSendTransaction"].signAndSendTransaction({
        account, chain, transaction:tx.serialize(),
      });
      return result;
    } : undefined,
    signAllTransactions: wallet.name==="Phantom" ? async (txs) => {
      const results=await f["solana:signTransaction"].signTransaction(
        ...txs.map(tx=>({account,chain,transaction:tx.serialize()}))
      );
      return results.map(r=>web3.VersionedTransaction.deserialize(r.signedTransaction));
    } : undefined,
    async signTransaction(tx) {
      const [r] = await f["solana:signTransaction"].signTransaction({
        account,
        chain,
        transaction: tx.serialize(),
      });
      return web3.VersionedTransaction.deserialize(r.signedTransaction);
    },
  };
}
export function choices(sandbox) {
  const chain = sandbox ? "solana:devnet" : "solana:mainnet";
  const result = new Map();
  for (const w of registered) {
    const sign = w.features?.["solana:signTransaction"];
    if (
      !w.features?.["standard:connect"] ||
      !sign ||
      !w.chains?.includes(chain) ||
      !sign.supportedTransactionVersions?.includes(0)
    )
      continue;
    result.set(w.name, standardProvider(w, chain, window.solanaWeb3));
  }
  for (const [name, w] of [
    [
      "Phantom",
      window.phantom?.solana ??
        (window.solana?.isPhantom ? window.solana : null),
    ],
    ["Solflare", window.solflare],
    ["Backpack", window.backpack?.solana ?? window.backpack],
    ["OKX Wallet", window.okxwallet?.solana],
    ["Coinbase Wallet", window.coinbaseSolana],
  ]) {
    if (
      w?.connect &&
      w.signTransaction &&
      (!result.has(name) || (name==="Phantom" && w.isPhantom && typeof w.signAllTransactions==="function")) &&
      ![...result.values()].includes(w)
    )
      result.set(name, w);
  }
  return [...result];
}
// Store just the wallet choice. The address must come from the extension
// again, on the selected network, before the app considers it connected.
const walletNames = new WeakMap();
export const walletName = provider => walletNames.get(provider) || provider?.name;
export async function reconnectWallet(sandbox, name, current) {
  for (const delay of [0,120,350,800,1500]) {
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    if (!current()) return;
    const provider = choices(sandbox).find(([label])=>label===name)?.[1];
    if (!provider) continue;
    if (provider.resumeTrusted) await provider.resumeTrusted();
    else if (name==="Phantom" && provider.isPhantom)
      await provider.connect({onlyIfTrusted:true});
    else if (!provider.isConnected) continue;
    if (!current() || !provider.publicKey) {
      // A late silent response must not replace a manually selected wallet.
      if (provider.resumeTrusted) provider.removeListener("disconnect");
      return;
    }
    walletNames.set(provider,name);
    return provider;
  }
}
export async function chooseWallet(sandbox) {
  const wallets = choices(sandbox);
  const known = [
    ["Phantom", "https://phantom.com/download"],
    ["Solflare", "https://www.solflare.com/download/"],
    ["Backpack", "https://backpack.app/download"],
    ["OKX Wallet", "https://web3.okx.com/download"],
    ["Coinbase Wallet", "https://www.coinbase.com/wallet"],
  ];
  const key = (name) =>
    name
      .toLowerCase()
      .replace(/\s*wallet$/, "")
      .trim();
  const missing = known.filter(
    ([name]) => !wallets.some(([other]) => key(other) === key(name)),
  );
  const dialog = document.createElement("dialog");
  dialog.className = "walletPicker";
  dialog.setAttribute("aria-labelledby", "walletTitle");
  dialog.innerHTML = `
    <div class="pickerTop"><h2 id="walletTitle"><i style="--ico:url(/wallet.svg)"></i>Connect wallet</h2>
      <button type="button" class="pickerClose" aria-label="Close">×</button></div>
    <div class="pickerBody">
      <div class="pickerNetwork"><em></em> SOLANA ${sandbox ? "DEVNET" : "MAINNET"}</div>
      <p>Choose your Solana wallet. You’ll review each transaction before signing.</p>
      <div class="walletHeading">Available in this browser <b>${wallets.length}</b></div>
      <div class="walletGrid installed"></div>
      <div class="noExtension">No compatible extension detected. Install a wallet and refresh this page.</div>
      <button type="button" class="moreWallets" aria-controls="installGrid"><span>Show uninstalled wallets</span><span class="toggleTrack"></span></button>
      <div class="walletGrid" id="installGrid"></div>
      <a class="pickerHelp" href="/docs"><span>New to HALVE?</span> Read the guide ↗</a>
    </div>`;
  const find = (s) => dialog.querySelector(s);
  function card(name, tag, source) {
    const row = document.createElement(tag);
    row.className = "walletTile";
    const mark = document.createElement("span");
    mark.className = "walletLogo";
    mark.setAttribute("aria-hidden", "true");
    const local = Object.hasOwn(icons, key(name)) && icons[key(name)];
    if (local || /^data:image\/(png|svg\+xml|webp|jpeg);/i.test(source)) {
      const img = new Image();
      img.src = local || source;
      img.alt = "";
      img.onerror = () => (mark.textContent = name.slice(0, 1));
      mark.append(img);
    } else if (key(name) === "okx") {
      mark.classList.add("okxMark");
    } else mark.textContent = name.slice(0, 1);
    const label = document.createElement("span");
    label.textContent = name;
    row.append(mark, label);
    return row;
  }
  const selected = await new Promise((resolve) => {
    const close = () => resolve(null);
    dialog.oncancel = close;
    dialog.onclick = (e) => {
      if (e.target === dialog) close();
    };
    find(".pickerClose").onclick = close;
    find(".pickerHelp").onclick = close;
    find(".noExtension").hidden = !!wallets.length;
    find(".installed").hidden = !wallets.length;
    for (const [name, provider] of wallets) {
      const row = card(name, "button", provider.icon);
      row.type = "button";
      row.onclick = () => { walletNames.set(provider,name); resolve(provider); };
      find(".installed").append(row);
    }
    const grid = find("#installGrid"),
      toggle = find(".moreWallets");
    for (const [name, url] of missing) {
      const row = card(name, "a");
      row.href = url;
      row.target = "_blank";
      row.rel = "noopener noreferrer";
      row.setAttribute("aria-label", "Get " + name);
      grid.append(row);
    }
    toggle.hidden = !missing.length;
    const show = (on) => {
      grid.hidden = !on;
      toggle.setAttribute("aria-expanded", String(on));
    };
    show(!wallets.length);
    toggle.onclick = () => show(grid.hidden);
    document.body.append(dialog);
    dialog.showModal();
  });
  dialog.close();
  dialog.remove();
  return selected;
}
