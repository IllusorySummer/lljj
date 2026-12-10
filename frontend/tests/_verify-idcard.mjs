import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = Number(process.env.IDCARD_API_PORT ?? 8072);
const CDP_PORT = Number(process.env.IDCARD_CDP_PORT ?? 9394);
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-idcard-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const failures = [];
const check = (label, ok, detail = "") => {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    failures.push(label + (detail ? " — " + detail : ""));
    console.log(`  ✗ ${label}${detail ? " — " + detail : ""}`);
  }
};

async function waitHttp(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error(`服务未就绪：${url}`);
}

async function shutdown(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await sleep(400);
  if (child.exitCode === null && process.platform === "win32") {
    spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
  }
}

function prepareData() {
  rmSync(DATA, { recursive: true, force: true });
  mkdirSync(DATA, { recursive: true });
  for (const file of ["songs.json", "settings.json"]) {
    cpSync(join(REPO, "data", file), join(DATA, file));
  }
  const settings = JSON.parse(readFileSync(join(DATA, "settings.json"), "utf-8"));
  settings.intro = { ...settings.intro, idcard_image: "idcard-2fff94f6cd6f.webp" };
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));
  rmSync(ASSETS, { recursive: true, force: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
}

class Browser {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg);
        this.pending.delete(msg.id);
      }
    };
  }
  send(method, params = {}, timeout = 20000) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP 超时：${method}`));
      }, timeout);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        res(msg);
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error("页面执行出错：" + ((d.exception?.description || d.text || "").split("\n")[0]));
    }
    return r.result?.result?.value;
  }
  async goto(path, settle = 2600) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }
  async clickAt(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(60);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await sleep(60);
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  async tapAt(x, y) {
    await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await sleep(80);
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  async key(key, code, windowsVirtualKeyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", {
        type, key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode,
      });
    }
    await sleep(150);
  }
}

async function launchBrowser() {
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const child = spawn(
    EDGE,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch {}
    if (!target) await sleep(300);
  }
  if (!target) throw new Error("无法连接浏览器调试端口");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const browser = new Browser(ws);
  await browser.send("Page.enable");
  await browser.send("Runtime.enable");
  await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return { child, browser };
}

const MEASURE = `JSON.stringify((function(){
  var btn = document.querySelector('.idcard-trigger');
  if (!btn) return { missing: true };
  var img = btn.querySelector('img');
  var r = img.getBoundingClientRect();
  var br = btn.getBoundingClientRect();
  var h2 = document.querySelector('.page-panel-title');
  var textNode = null;
  for (var i = 0; i < h2.childNodes.length; i++) {
    var n = h2.childNodes[i];
    if (n.nodeType === 3 && n.textContent.trim()) { textNode = n; break; }
  }
  var range = document.createRange();
  range.selectNodeContents(textNode);
  var tr = range.getBoundingClientRect();
  var cs = getComputedStyle(h2);
  var ctx = document.createElement('canvas').getContext('2d');
  ctx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
  var tm = ctx.measureText(textNode.textContent.trim());
  var probe = document.createElement('span');
  probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
  h2.appendChild(probe);
  var baseline = probe.getBoundingClientRect().bottom;
  probe.remove();
  var targetBottom = baseline + tm.actualBoundingBoxDescent;
  var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  var hit = document.elementFromPoint(cx, cy);
  var stack = document.elementsFromPoint(cx, cy).map(function (el) {
    return el.tagName + '.' + String(el.className).split(' ')[0];
  }).slice(0, 6);
  var panel = document.querySelector('.page-panel');
  return {
    fontSize: parseFloat(cs.fontSize),
    fontFamily: cs.fontFamily.split(',')[0],
    img: { top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), h: +r.height.toFixed(2), w: +r.width.toFixed(2), left: +r.left.toFixed(2) },
    btn: { top: +br.top.toFixed(2), bottom: +br.bottom.toFixed(2), h: +br.height.toFixed(2) },
    textRange: { top: +tr.top.toFixed(2), bottom: +tr.bottom.toFixed(2), h: +tr.height.toFixed(2) },
    ink: { asc: +tm.actualBoundingBoxAscent.toFixed(2), desc: +tm.actualBoundingBoxDescent.toFixed(2) },
    fontBox: { asc: +tm.fontBoundingBoxAscent.toFixed(2), desc: +tm.fontBoundingBoxDescent.toFixed(2) },
    baseline: +baseline.toFixed(2),
    alignDelta: +(r.bottom - targetBottom).toFixed(2),
    needEm: +(tm.actualBoundingBoxDescent / parseFloat(cs.fontSize)).toFixed(4),
    verticalAlign: getComputedStyle(btn).verticalAlign,
    btnPe: getComputedStyle(btn).pointerEvents,
    btnVis: getComputedStyle(btn).visibility,
    panelPe: getComputedStyle(panel).pointerEvents,
    panelOpen: panel.dataset.open,
    point: { x: +cx.toFixed(1), y: +cy.toFixed(1) },
    stack: stack,
    hitAt: hit ? (hit.tagName + '.' + String(hit.className).split(' ')[0]) : 'null',
    ratio: +(r.width / r.height).toFixed(3)
  };
})())`;

const DIALOG_STATE = `JSON.stringify((function(){
  var d = document.querySelector('.yarl__portal');
  if (!d) return { open: false };
  var img = d.querySelector('.yarl__slide_current .yarl__slide_image');
  var r = d.getBoundingClientRect();
  var cs = getComputedStyle(d);
  var ov = d.querySelector('.yarl__container');
  return {
    open: true,
    opacity: cs.opacity,
    rect: { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) },
    viewport: { w: window.innerWidth, h: window.innerHeight },
    imgOk: !!(img && img.complete && img.naturalWidth > 0),
    imgSrc: img ? img.src.split('/').pop() : null,
    overlayBg: ov ? getComputedStyle(ov).backgroundColor : null
  };
})())`;

async function toIntro(b, touch = false) {
  await b.goto("/");
  const ok = await (async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (await b.ev("!!document.querySelector('.page-next')")) return true;
      await sleep(150);
    }
    return false;
  })();
  if (!ok) throw new Error("首页未渲染 page-next");
  if (touch) {
    const menu = JSON.parse(await b.ev(`JSON.stringify((function(){
      var el = document.querySelector('.masthead-next');
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1), w: r.width };
    })())`));
    if (!menu || !menu.w) throw new Error("移动端没找到菜单按钮 .masthead-next");
    await b.tapAt(menu.x, menu.y);
    await sleep(600);
    const item = JSON.parse(await b.ev(`JSON.stringify((function(){
      var items = [].slice.call(document.querySelectorAll('.masthead-menu-item'));
      var el = items.filter(function(x){ return x.textContent.trim() === '介绍'; })[0];
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1), w: r.width };
    })())`));
    if (!item || !item.w) throw new Error("菜单里没找到「介绍」项");
    await b.tapAt(item.x, item.y);
    await sleep(1400);
    return;
  }
  const pt = JSON.parse(await b.ev(`JSON.stringify((function(){
    var el = document.querySelector('.page-next');
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })())`));
  await b.clickAt(pt.x, pt.y);
  await sleep(1400);
}

async function main() {
  prepareData();
  const server = spawn(
    PYTHON,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(API_PORT), "--log-level", "warning"],
    {
      cwd: BACKEND,
      stdio: "ignore",
      env: {
        ...process.env,
        SONGLIST_DATA_DIR: DATA,
        SONGLIST_ASSETS_DIR: ASSETS,
        SONGLIST_UPSTREAM_MODE: "fixture",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
  );

  let browserChild = null;
  try {
    await waitHttp(`${BASE}/api/setup/status`);
    const { child, browser: b } = await launchBrowser();
    browserChild = child;

    console.log("\n── 桌面端：进入介绍页");
    await b.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await toIntro(b);
    check("介绍面板已打开", await b.ev("document.querySelector('.page-panel').dataset.open === 'true'"));
    check("缩略图存在", await b.ev("!!document.querySelector('.idcard-trigger img')"));

    const d0 = JSON.parse(await b.ev(MEASURE));
    console.log("  测量：" + JSON.stringify(d0));
    const expectH = d0.fontSize * 0.9;
    check("缩略图高度 = 字号 90%", Math.abs(d0.img.h - expectH) <= 1.5, `期望 ${expectH.toFixed(1)} 实际 ${d0.img.h}`);
    check("宽度等比（1063/638≈1.666）", Math.abs(d0.ratio - 1063 / 638) < 0.03, `实际 ${d0.ratio}`);
    const glyphBottom = d0.baseline + d0.ink.desc;
    const delta = d0.alignDelta;
    check("缩略图底边与文字底边对齐（±2px）", Math.abs(delta) <= 2, `偏差 ${delta}px（img.bottom ${d0.img.bottom} / 字形底 ${glyphBottom}，需下移 ${d0.needEm}em）`);

    console.log("\n── 桌面端：真实鼠标点击打开/关闭预览");
    const btnCenter = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('.idcard-trigger img').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })())`));
    await b.clickAt(btnCenter.x, btnCenter.y);
    await sleep(700);
    const st1 = JSON.parse(await b.ev(DIALOG_STATE));
    check("点击后预览打开", st1.open === true);
    check("弹窗铺满视口", st1.open && st1.rect.w === st1.viewport.w && st1.rect.h === st1.viewport.h, JSON.stringify(st1.rect));
    check("大图已加载", st1.imgOk === true, String(st1.imgSrc));
    check("弹窗不透明度过渡完成", st1.opacity === "1", st1.opacity);
    check("遮罩是深色", st1.overlayBg === "rgba(0, 0, 0, 0.75)" || st1.overlayBg === "oklab(0 0 0 / 0.75)", String(st1.overlayBg));

    await b.clickAt(30, 30);
    await sleep(700);
    check("点遮罩空白处关闭", (JSON.parse(await b.ev(DIALOG_STATE))).open === false);

    await b.clickAt(btnCenter.x, btnCenter.y);
    await sleep(700);
    check("重新打开", (JSON.parse(await b.ev(DIALOG_STATE))).open === true);
    const closeCenter = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('[aria-label="关闭预览"]').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })())`));
    await b.clickAt(closeCenter.x, closeCenter.y);
    await sleep(700);
    check("关闭按钮关闭预览", (JSON.parse(await b.ev(DIALOG_STATE))).open === false);

    await b.clickAt(btnCenter.x, btnCenter.y);
    await sleep(700);
    await b.key("Escape", "Escape", 27);
    await sleep(600);
    check("Esc 关闭", (JSON.parse(await b.ev(DIALOG_STATE))).open === false);

    console.log("\n── 静态资源缓存策略");
    const cacheHdrs = JSON.parse(await b.ev(`(async function(){
      var html = (await fetch('/')).headers.get('cache-control');
      var link = document.querySelector('link[rel=stylesheet]');
      var chunk = link ? (await fetch(link.getAttribute('href'))).headers.get('cache-control') : 'no-css-link';
      return JSON.stringify({ html: html, chunk: chunk });
    })()`));
    check("HTML 页面每次校验（no-cache）", cacheHdrs.html === "no-cache", String(cacheHdrs.html));
    check("哈希资源长缓存（immutable）", cacheHdrs.chunk === "public, max-age=31536000, immutable", String(cacheHdrs.chunk));

    console.log("\n── 移动端（390×844，触摸仿真）");
    await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await b.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await toIntro(b, true);
    await sleep(400);
    const panelOpen = await b.ev("document.querySelector('.page-panel').dataset.open === 'true'");
    check("介绍面板已打开（移动）", panelOpen);
    if (!panelOpen) {
      const dbg = JSON.parse(await b.ev(`JSON.stringify((function(){
        var el = document.querySelector('.page-next');
        var r = el.getBoundingClientRect();
        var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        var hit = document.elementFromPoint(cx, cy);
        return {
          screen: document.querySelector('.app-root') ? document.querySelector('.app-root').dataset.screen : 'no-root',
          nextRect: { cx: cx, cy: cy, w: r.width, h: r.height },
          nextPe: getComputedStyle(el).pointerEvents,
          nextVis: getComputedStyle(el).visibility,
          hit: hit ? hit.tagName + '.' + String(hit.className).split(' ')[0] : 'null',
          maxTouchPoints: navigator.maxTouchPoints,
          coarse: window.matchMedia('(pointer: coarse)').matches
        };
      })())`));
      console.log("  移动端诊断：" + JSON.stringify(dbg));
      await b.ev("(function(){var el=document.querySelector('.page-next'); el&&el.click();})()");
      await sleep(1200);
      console.log("  JS click 后 screen=" + (await b.ev("document.querySelector('.app-root').dataset.screen")));
    }
    const m0 = JSON.parse(await b.ev(MEASURE));
    console.log("  测量：" + JSON.stringify(m0));
    const stk = JSON.parse(await b.ev(`JSON.stringify((function(){
      function info(sel){ var el=document.querySelector(sel); if(!el) return null; var c=getComputedStyle(el);
        return { pos: c.position, z: c.zIndex, transform: c.transform.slice(0,40), translate: c.translate, opacity: c.opacity, pe: c.pointerEvents }; }
      return {
        panel: info('.page-panel'),
        track: info('.page-track'),
        screen: info('.page-screen'),
        shell: info('.app-shell'),
        cards: info('.app-cards'),
        root: info('.app-root'),
        panelParent: document.querySelector('.page-panel').parentElement.className
      };
    })())`));
    console.log("  层叠链：" + JSON.stringify(stk));
    check("移动端缩略图命中目标是按钮自身", /BUTTON|img/i.test(m0.hitAt), `实际命中 ${m0.hitAt}`);
    const mExpectH = m0.fontSize * 0.9;
    check("移动端高度 = 字号 90%", Math.abs(m0.img.h - mExpectH) <= 1.5, `期望 ${mExpectH.toFixed(1)} 实际 ${m0.img.h}`);
    check("移动端底边对齐（±2px）", Math.abs(m0.alignDelta) <= 2, `偏差 ${m0.alignDelta}px`);

    const tapPt = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('.idcard-trigger img').getBoundingClientRect();
      return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1) };
    })())`));
    await b.tapAt(tapPt.x, tapPt.y);
    await sleep(900);
    const mt = JSON.parse(await b.ev(DIALOG_STATE));
    check("移动端触摸点击打开预览", mt.open === true, mt.open ? "" : "触摸未触发");
    if (mt.open) {
      check("移动端大图已加载", mt.imgOk === true);
      const mClose = JSON.parse(await b.ev(`JSON.stringify((function(){
        var r = document.querySelector('[aria-label="关闭预览"]').getBoundingClientRect();
        return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1) };
      })())`));
      await b.tapAt(mClose.x, mClose.y);
      await sleep(800);
      check("移动端触摸关闭按钮关闭", (JSON.parse(await b.ev(DIALOG_STATE))).open === false);
    }

    const menuBtn = JSON.parse(await b.ev(`JSON.stringify((function(){
      var el = document.querySelector('.masthead-next');
      var r = el.getBoundingClientRect();
      return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1) };
    })())`));
    await b.tapAt(menuBtn.x, menuBtn.y);
    await sleep(600);
    const backItem = JSON.parse(await b.ev(`JSON.stringify((function(){
      var items = [].slice.call(document.querySelectorAll('.masthead-menu-item'));
      var el = items.filter(function(x){ return x.textContent.trim() === '歌单'; })[0];
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return { x: +(r.left + r.width / 2).toFixed(1), y: +(r.top + r.height / 2).toFixed(1) };
    })())`));
    check("介绍页顶栏菜单可打开（歌单项存在）", !!backItem);
    if (backItem) {
      await b.tapAt(backItem.x, backItem.y);
      await sleep(1400);
      check("从介绍页可点菜单返回歌单", await b.ev("document.querySelector('.app-root').dataset.screen === '0'"));
    }
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  if (failures.length) {
    console.log("失败明细：");
    for (const f of failures) console.log("  - " + f);
  }
  console.log("=".repeat(46));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
