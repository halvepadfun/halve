import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL(".",import.meta.url));
process.chdir(root);
const out=path.resolve(process.argv[2]||"../../work/halve-mainnet");
if(fs.existsSync(out) && fs.readdirSync(out).some(f=>!["api","public",".vercel",".gitignore","vercel.json","package.json"].includes(f)))throw Error("Use a dedicated staging directory.");
for(const dir of ["public","api"])fs.mkdirSync(path.join(out,dir),{recursive:true});
const files = new Set(["api/[action].js"]);
const save=(name,data)=>{
  files.add(name);
  fs.writeFileSync(path.join(out,name),data);
};
const copy=(from,to)=>{
  files.add(to);
  fs.copyFileSync(from,path.join(out,to));
};
for(const file of fs.readdirSync("public")) {
  if(!/^[a-z0-9-]+\.(js|css|svg|woff2)$/i.test(file)||file==="hvs.js") continue;
  copy("public/"+file,"public/"+file);
}
for (const name of fs.readdirSync("licenses")) copy("licenses/"+name,"public/"+name.replace(".txt","-LICENSE.txt"));
copy("node_modules/@solana/web3.js/lib/index.iife.min.js","public/solana.js");
copy("node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs","public/chart-lib.js");
const html=fs.readFileSync("public/index.html","utf8")
  .replace(" data-sandbox"," data-hosted")
  .replaceAll("SOLANA DEVNET","SOLANA MAINNET")
  .replace("TEST TOKENS · NO CASH VALUE","LAUNCH CLOSED");
if(!html.includes("data-hosted")||html.includes("data-sandbox"))throw Error("Invalid network markup");
save("public/index.html",html);
save("package.json",JSON.stringify({name:"halve-mainnet-closed",private:true,type:"commonjs",engines:{node:"24.x"}}));
const headers={
  "X-Robots-Tag":"noindex, nofollow",
  "X-Content-Type-Options":"nosniff",
  "X-Frame-Options":"DENY",
  "Referrer-Policy":"strict-origin-when-cross-origin",
  "Cache-Control":"no-cache",
  "Content-Security-Policy":"default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
};
save("vercel.json",JSON.stringify({outputDirectory:"public",installCommand:"",rewrites:[{source:"/:page(launch|explore|simulator|how|docs|source|run|resume)/:id?",destination:"/index.html"}],headers:[{source:"/(.*)",headers:Object.entries(headers).map(([key,value])=>({key,value}))}]},null,2));
for (const dir of ["public", "api"]) {
  for (const name of fs.readdirSync(path.join(out, dir))) {
    if (!files.has(dir + "/" + name)) throw Error("Unexpected file in deployment: " + name);
  }
}
execFileSync(process.env.ESBUILD_BINARY_PATH||"esbuild",[
 "closed-mainnet.mjs","--platform=node","--bundle","--target=node24","--format=cjs","--minify","--legal-comments=inline",
 "--footer:js=module.exports=module.exports.default;",
 "--outfile="+path.join(out,"api","[action].js")
],{stdio:"inherit"});

