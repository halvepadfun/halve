import { DatabaseSync } from "node:sqlite";
import { extractSwaps } from "./trades.mjs";
import { fetchPools, decodePrice, curveOrigin } from "./market.mjs";
import { rpc } from "./mainnet.mjs";
import { traderRanking } from "./public/activity.js";
export function openIndex(path, decode = decodePrice) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS prices(id TEXT,time INTEGER,data TEXT, PRIMARY KEY(id,time));
 CREATE TABLE IF NOT EXISTS swaps(id TEXT,signature TEXT,slot INTEGER,seq INTEGER,data TEXT,PRIMARY KEY(id,signature));
 CREATE INDEX IF NOT EXISTS swap_history ON swaps(id,slot DESC,seq DESC) WHERE data!='[]';
 CREATE INDEX IF NOT EXISTS swap_times ON swaps(id,json_extract(data,'$[0].time')) WHERE data!='[]';
 CREATE TABLE IF NOT EXISTS cursors(address TEXT PRIMARY KEY,data TEXT);`);
  const write = db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?)");
  const select = db.prepare("SELECT data FROM jobs WHERE id=?");
  const page = db.prepare(
    "SELECT data FROM prices WHERE id=? ORDER BY time DESC LIMIT ?",
  );
  const insert = db.prepare("INSERT OR IGNORE INTO swaps VALUES(?,?,?,?,?)");
  const read = db.prepare("SELECT data FROM cursors WHERE address=?");
  const store = db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)");
  const rows = db.prepare(
    `SELECT s.data, (SELECT json_extract(p.data,'$.supply') FROM prices p
      WHERE p.id=s.id AND p.time<=json_extract(s.data,'$[0].time')
      ORDER BY p.time DESC LIMIT 1) AS supply
      FROM swaps s WHERE s.id=? AND s.data!='[]' ORDER BY s.slot DESC,s.seq DESC LIMIT 2001`,
  );
  const history = db.prepare("SELECT data FROM swaps WHERE id=? AND data!='[]' ORDER BY slot,seq");
  function* finalizedSwaps(id) {
    for (const row of history.iterate(id)) yield* JSON.parse(row.data);
  }
  const rankings = new Map();
  // All swap events in a receipt share the same block time. Include receipts
  // outside the latest 2,000 shown in the tape.
  const dayTotal = db.prepare(`SELECT total(json_extract(event.value,'$.sol')) AS volume
    FROM swaps AS s, json_each(s.data) AS event
    WHERE s.id=? AND s.data!='[]' AND json_extract(s.data,'$[0].time')>=?`);
  const cursor = (address) => JSON.parse(read.get(address)?.data || "{}");
  async function scanAddress(job, address, source) {
    const c = cursor(address);
    const items = await source
      .getSignaturesForAddress(address, {
        limit: 50,
        commitment: "finalized",
        ...(c.before ? { before: c.before } : {}),
        ...(c.last ? { until: c.last } : {}),
      })
      .send({abortSignal:AbortSignal.timeout(7000)});
    if (!items.length) {
      if (c.head) c.last = c.head;
      delete c.head;
      delete c.before;
      store.run(address, JSON.stringify(c));
      return;
    }
    c.head ??= items[0].signature;
    // Commit the cursor in RPC order, even when receipts arrive out of order.
    for (let i = 0; i < items.length; i += 4) {
      const batch = items.slice(i, i + 4);
      const receipts = await Promise.allSettled(
        batch.map(async (entry) => {
          if (entry.err) return null;
          const head = heads.get(job.id);
          // Entries marked finalized on the fast feed are safe to reuse.
          if (head?.final?.has(entry.signature) && head.rows.has(entry.signature))
            return {cached:head.rows.get(entry.signature)};
          return source
            .getTransaction(entry.signature, {
              encoding: "json",
              commitment: "finalized",
              maxSupportedTransactionVersion: 1,
            })
            .send({abortSignal:AbortSignal.timeout(7000)});
        }),
      );
      for (const [j, entry] of batch.entries()) {
        if (!entry.err) {
          const tx = receipts[j].value;
          if (!tx?.cached && (!tx?.meta || tx.blockTime == null)) throw Error("Pending receipt");
          insert.run(
            job.id,
            entry.signature,
            Number(entry.slot),
            -(c.index || 0),
            JSON.stringify(tx.cached ?? extractSwaps(tx, job.plan, entry.signature)),
          );
        }
        c.before = entry.signature;
        c.index = (c.index || 0) + 1;
        store.run(address, JSON.stringify(c));
      }
    }
    if (items.length < 50) {
      c.last = c.head;
      delete c.head;
      delete c.before;
      store.run(address, JSON.stringify(c));
    }
  }
  // Keep the live head independent of the finalized backfill. A temporarily
  // unavailable older receipt must not hide newer trades or advance the cursor.
  const busy = new Set(), warming = new Set(), failed = new Set(), heads = new Map();
  const known = db.prepare("SELECT 1 FROM swaps WHERE id=? AND signature=?");
  // Before migration the DAMM pool does not exist. Once it appears, scan
  // both venues from their own durable cursors, including the migration slot.
  function venues(job) {
    const point = JSON.parse(page.get(job.id, 1)?.data || "{}");
    return point.stage === "DBC" && !failed.has(job.id)
      ? [job.plan.pool] : [job.plan.pool, job.plan.damm];
  }
  async function live(job, source = rpc) {
    if (warming.has(job.id) || job.state !== "complete") return;
    warming.add(job.id);
    try {
      const was = heads.get(job.id);
      const addresses = [job.plan.pool];
      if (JSON.parse(page.get(job.id, 1)?.data || "{}").stage === "DAMM v2")
        addresses.push(job.plan.damm);
      const lists = await Promise.all(addresses.map(a =>
        source.getSignaturesForAddress(a, { limit: 32, commitment: "confirmed" })
          .send({ abortSignal: AbortSignal.timeout(6000) })));
      const entries = new Map(lists.flat().filter(s => !s.err && !known.get(job.id,s.signature))
        .map(s => [s.signature,s]));
      const seen = new Map();
      for (const sig of entries.keys()) if (was?.rows.has(sig) && (was.final.has(sig) || entries.get(sig).confirmationStatus!=="finalized")) seen.set(sig,was.rows.get(sig));
      const next = [...entries.keys()].filter(sig => !seen.has(sig)).slice(0,8);
      await Promise.allSettled(next.map(async sig => {
        const receipt = await source.getTransaction(sig, {
          encoding: "json", commitment: entries.get(sig).confirmationStatus==="finalized" ? "finalized" : "confirmed", maxSupportedTransactionVersion: 1,
        }).send({ abortSignal: AbortSignal.timeout(6000) });
        if (receipt?.blockTime != null && receipt.meta)
          seen.set(sig, extractSwaps(receipt, job.plan, sig));
      }));
      const final = new Set([...entries].filter(([s,v])=>v.confirmationStatus==="finalized" && seen.has(s)).map(([s])=>s));
      const missing = seen.size !== entries.size;
      // Finalized receipt lookup can lag behind status. Keep the confirmed
      // version on screen during that gap, never persist it as finalized.
      for (const sig of entries.keys())
        if (!seen.has(sig) && was?.rows.has(sig)) seen.set(sig,was.rows.get(sig));
      heads.set(job.id, {
        at: Date.now(), rows: new Map([...entries.keys()].reverse().filter(sig=>seen.has(sig)).map(sig=>[sig,seen.get(sig)])),
        final, missing,
      });
    } catch {
      // The durable finalized feed remains available during RPC outages.
    } finally { warming.delete(job.id); }
  }
  return {
    live,
    db,
    save: (j) => write.run(j.id, JSON.stringify(j)),
    remove: (id) => ["jobs", "prices", "swaps"].forEach((t) => db.prepare("DELETE FROM " + t + " WHERE id=?").run(id)),
    get: (id) => JSON.parse(select.get(id)?.data || "null"),
    all: () =>
      db
        .prepare("SELECT data FROM jobs")
        .all()
        .map((row) => JSON.parse(row.data)),
    history: (id, limit = 2880) =>
      page
        .all(id, limit)
        .reverse()
        .map((row) => JSON.parse(row.data)),
    traders(job, days, now = Date.now()) {
      if (![1,7,30,365].includes(days)) throw Error("Invalid ranking period.");
      const key = job.id + ":" + days;
      for (const [k,v] of rankings) if (v.until <= now) rankings.delete(k);
      if (!rankings.has(key)) {
        const partial = failed.has(job.id) || venues(job).some(a => !read.get(a) || !!cursor(a).before);
        const result = traderRanking(finalizedSwaps(job.id), now - days * 86400000, {partial});
        rankings.set(key,{until:now+20000, data:{...result,partial}});
      }
      return rankings.get(key).data;
    },
    trades(job) {
      const head = heads.get(job.id);
      const fresh = head && Date.now() - head.at < 45000;
      const recent = fresh ? [...head.rows].flatMap(([sig,events]) =>
        known.get(job.id,sig) ? [] : events.map(e => ({...e, provisional:true}))) : [];
      const cutoff = Date.now() - 86400000;
      const tape = rows.all(job.id);
      const truncated = tape.length > 2000;
      if (truncated) tape.pop();
      const swaps = tape.reverse().flatMap(row=>JSON.parse(row.data).map(e=>
        row.supply > 0 ? {...e,supply:row.supply} : e)).concat(recent).sort((a,b)=>a.slot-b.slot);
      const first=swaps[0];
      // The first creator buy has an exact opening price even when no
      // pre-launch sample exists. Never apply it to a truncated history.
      if (first?.stage==="DBC" && first.signature && job.events?.some(e=>e.id==="launch" && e.signature===first.signature)) {
        const origin=JSON.parse(page.get(job.id,1)?.data || "{}").origin;
        if (origin) swaps[0]={...first,openPrice:origin.price,supply:origin.supply};
      }
      return {
        volume24h: dayTotal.get(job.id,cutoff).volume +
          recent.reduce((v,r)=>v+(r.time >= cutoff ? r.sol : 0),0),
        swaps, truncated,
        partial: !!(failed.has(job.id) || (fresh && head.missing) ||
          venues(job).some(a=>!read.get(a) || cursor(a).before)),
      };
    },
    async poll(job, source = rpc, fetch = fetchPools) {
      if (busy.has(job.id) || job.state !== "complete") return;
      busy.add(job.id);
      try {
        const last = JSON.parse(page.get(job.id, 1)?.data || "{}");
        const accounts = await fetch([job.plan], !!job.plan.config && !last.origin);
        const point = {
          time: Date.now(),
          ...decode(job.plan, accounts),
          origin: last.origin ?? curveOrigin(job.plan, accounts),
        };
        if (!last.time || (!last.origin && point.origin) || point.time-last.time >= 30000 || last.price !== point.price ||
            last.supply !== point.supply || last.stage !== point.stage || last.reserve !== point.reserve)
          db.prepare("INSERT OR IGNORE INTO prices VALUES(?,?,?)").run(
          job.id,
          point.time,
          JSON.stringify(point),
        );
        db.prepare("DELETE FROM prices WHERE id=? AND time<?").run(
          job.id,
          point.time - 7 * 86400000,
        );
        failed.delete(job.id);
      } catch {
        failed.add(job.id);
      }
      try {
        const scans = await Promise.allSettled(venues(job).map(a=>scanAddress(job,a,source)));
        if (scans.some(s=>s.status==="rejected")) failed.add(job.id);
      } finally {
        busy.delete(job.id);
      }
    },
  };
}
