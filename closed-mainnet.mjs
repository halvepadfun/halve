// Stateless deployment for Vercel. No operator credentials, jobs, or signing routes.
import { preview } from "./mainnet.mjs";
import { usdRate } from "./usd.mjs";

export default async function handle(request, response) {
  function send(status, value) {
    response.setHeader("Content-Type","application/json; charset=utf-8");
    response.setHeader("Cache-Control","no-store");
    response.statusCode=status;
    response.end(JSON.stringify(value));
  }
  const route = new URL(request.url, "https://localhost").pathname;
  if (request.method === "GET") {
    if (route === "/api/status") return send(200, {
      network:"mainnet-beta",mode:"prelaunch",enabled:false,signing:false,
      missing:["Mainnet launch service"]
    });
    if (route === "/api/launches") return send(200, []);
    if (route === "/api/usd") return send(200, await usdRate());
    return send(404,{error:"No active listing."});
  }
  if (request.method !== "POST" || route !== "/api/preview")
    return send(403,{error:"Mainnet launch service is closed."});
  if (request.headers["content-type"]?.split(";")[0] !== "application/json")
    return send(415,{error:"Use the HALVE launch form."});
  if (Number(request.headers["content-length"]) > 8192)
    return send(413,{error:"Request is too large."});
  try {
    const input = request.body;
    if (!input || typeof input !== "object" || JSON.stringify(input).length > 8192 ||
        !Array.isArray(input.policy?.exclude) || input.policy.exclude.length !== 0)
      return send(400,{error:"Check the token and fee settings."});
    return send(200, await preview(input));
  } catch {
    return send(400,{error:"Check the token, fees and first buy amount."});
  }
}

