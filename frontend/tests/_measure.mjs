import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const CDP = 9419;
const WORK = join(tmpdir(), "songlist-measure");
const sleep = ms => new Promise(r => setTimeout(r, ms));
rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
mkdirSync(WORK, { recursive: true });
const edge = spawn(EDGE, ["--headless=new","--disable-gpu","--no-first-run",
  `--remote-debugging-port=${CDP}`,`--user-data-dir=${join(WORK,"p")}`,"--window-size=1440,900","about:blank"], { stdio: "ignore" });
let t = null;
for (let i = 0; i < 60 && !t; i++) {
  try { t = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()).find(x => x.type==="page" && x.webSocketDebuggerUrl); } catch {}
  if (!t) await sleep(300);
}
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({id:i,method,params})); });
const ev = async expr => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://127.0.0.1:8000/?eggs" });
await sleep(3800);
await ev(`(function(){var b=[].slice.call(document.querySelectorAll('button'));for(var i=0;i<b.length;i++){if(b[i].getAttribute('aria-label')==='介绍页'){b[i].click();return;}}})()`);
await sleep(2000);

// 把整个 scene-layer 映射到屏幕，并给出换算公式
console.log(await ev(`JSON.stringify((function(){
  var l = document.querySelector('.scene-layer');
  var r = l.getBoundingClientRect();
  return {
    layer: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    viewport: [window.innerWidth, window.innerHeight]
  };
})())`));

console.log("点位屏幕位置:", await ev(`JSON.stringify([].slice.call(document.querySelectorAll('.egg-point')).map(function(p){
  var r = p.getBoundingClientRect();
  return [Math.round(r.left + r.width/2), Math.round(r.top + r.height/2)];
}))`));
const regions = [{ name: "full", x: 0, y: 0, w: 1440, h: 900 }];
for (const r of regions) {
  const shot = await send("Page.captureScreenshot", {
    format: "png",
    clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 2 }
  });
  const file = join(WORK, r.name + ".png");
  writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  console.log(r.name + ":", file, "屏幕区域", JSON.stringify([r.x, r.y, r.w, r.h]));
}
edge.kill(); await sleep(300); process.exit(0);
