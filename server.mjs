import { serverOrigin, acceptsHost, acceptsPost } from "./origin.mjs";
import { coinRow } from "./coin.mjs";
import { isPage } from "./public/route.js";
import http from "node:http";
import fs from "node:fs";
import { preview } from "./mainnet.mjs";
import { trial, localServer, trialRoot } from "./trial.mjs";
import { ownerMode } from "./operator.mjs";
import { spawn } from "node:child_process";
import path from "node:path";
import { dispatch, status, initializeTrial } from "./service.mjs";
import { usdRate } from "./trades.mjs";
const port = Number(process.env.HALVE_PORT || 4174);
const origin = serverOrigin(process.env.HALVE_ORIGIN, localServer);
const files = {
  ...(trial ? {"/trial-client.js":"trial-client.js"} : {}),
  "/chart-lib.js":
    "node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs",
  "/solana.js": "node_modules/@solana/web3.js/lib/index.iife.min.js",
};
const types = {
  woff2: "font/woff2",
  js: "text/javascript",
  html: "text/html; charset=utf-8",
  svg: "image/svg+xml",
  css: "text/css",
  zip: "application/zip",
};
let running = 0;
http
  .createServer(async (req, res) => {
    if (localServer) {
      res.setHeader("Referrer-Policy","no-referrer");
      res.setHeader("Content-Security-Policy","default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://ipfs.io/ipfs/; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const reply = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const host = req.headers.host,
      path = req.url.split("?")[0];
    if (!acceptsHost(host, port, origin))
      return reply({ error: "Invalid host" }, 403);
    if (req.method === "POST" && path.startsWith("/api/")) {
      if (!acceptsPost(req.headers, port, origin))
        return reply({ error: "Use the launch form." }, 403);
      if (running >= 8)
        return reply(
          { error: "Another check is in progress. Try again shortly." },
          429,
        );
      running++;
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const part of req) {
          body += part;
          if (body.length > 1200000)
            return reply({ error: "Request too large" }, 413);
        }
        const data = JSON.parse(body);
        return reply(
          path === "/api/preview"
            ? await preview(data)
            : await dispatch("POST", path, data, host),
        );
      } catch (e) {
        return reply(
          {
            error:
              e.code === "ERR_ASSERTION"
                ? "Check the halving and distribution settings."
                : e.message.replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 120),
          },
          /disabled|setup incomplete/i.test(e.message) ? 403 : 400,
        );
      } finally {
        running--;
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      return reply({ error: "Signing and submission are disabled." }, 403);
    if (path === "/api/status") return reply(status(new URL(req.url, "http://" + host).searchParams.get("creator")));
    if (path === "/api/usd") return reply(await usdRate());
    if (path.startsWith("/api/")) {
      try {
        return reply(
          await dispatch(
            "GET",
            path,
            new URL(req.url, "http://" + host).searchParams,
            host,
          ),
        );
      } catch {
        return reply({ error: "Pool or quote unavailable." }, 400);
      }
    }
    const name = isPage(path) ? "index.html" : path.slice(1);
    const file = Object.hasOwn(files, path) ? files[path] : "public/" + name;
    if (
      !/^[\w.-]+\.(html|css|js|svg|zip|woff2)$/.test(name) ||
      (name.endsWith(".zip") && name !== "source.zip") ||
      !fs.existsSync(file)
    )
      return reply({ error: "Not found" }, 404);
    res.setHeader("Content-Type", types[name.split(".").pop()]);
    if (name === "index.html")
      return res.end(
        fs
          .readFileSync(file, "utf8")
          .replace(" data-sandbox", trial ? " data-trial" : ownerMode ? ' data-owner-launch' + (status().metadataUpload ? '' : ' data-no-upload') : "")
          .replace("</body>", trial ? '<script type="module" src="/trial-client.js"></script></body>' : "</body>")
          .replace("<!-- coin -->", coinRow)
          .replaceAll("SOLANA DEVNET", "SOLANA MAINNET")
          .replace(
            "TEST TOKENS · NO CASH VALUE",
            trial ? "PRIVATE SESSION" : status().enabled ? "WALLET APPROVAL" : "SIGNING OFF",
          ),
      );
    fs.createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
  })
  .listen(port, "127.0.0.1", () => {
    if (localServer) {
      initializeTrial(port);
      if (trial && process.platform==="win32" && process.argv.includes("--open-trial")) {
        const open=spawn(path.join(process.env.SystemRoot,"explorer.exe"),[path.join(trialRoot,"Open test.html")],
          {windowsHide:true,stdio:"ignore"});
        open.on("error",()=>console.warn("Open the local Open test.html shortcut."));
        open.unref();
      }
    }
    console.log("HALVE " + status().mode + " http://127.0.0.1:" + port);
  });
