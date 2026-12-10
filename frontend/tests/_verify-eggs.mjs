import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8071;
const CDP_PORT = 9393;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-eggs-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const check = (label, ok, detail = "") => {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail ? " — " + detail : ""}`);
  }
};
const eq = (label, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, a === e ? "" : `期望 ${e}，实际 ${a}`);
};

const NOTE_EGG = {
  id: "egg-note",
  x: 0.68,
  y: 0.5,
  kind: "note",
  text: "找到我啦\n这是第二个彩蛋",
  image: "",
  url: "",
  cover: "",
  title: "",
  date: "",
};
const VIDEO_EGG = {
  id: "egg-video",
  x: 0.82,
  y: 0.72,
  kind: "bilibili",
  text: "",
  image: "",
  url: "https://www.bilibili.com/video/BV1xx411c7mD",
  cover: "",
  title: "【翻唱】测试视频标题",
  date: "2026-10-01",
};

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });

  const settings = JSON.parse(readFileSync(join(REPO, "data", "settings.json"), "utf-8"));
  settings.eggs = [NOTE_EGG, VIDEO_EGG];
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));

  const stamp = "2026-09-01T00:00:00+00:00";
  const songs = [1, 2].map((n) => ({
    id: `s_${String(n).padStart(10, "0")}`,
    seq: n,
    name: `测试歌曲${n}`,
    singer: "歌手",
    language: "国语",
    style: "流行",
    pay: null,
    guard: 0,
    remark: null,
    video: null,
    first: "C",
    visible: true,
    origin: "manual",
    upstream_id: null,
    upstream_raw: null,
    pinned_at: null,
    new_at: null,
    rev: 1,
    created_at: stamp,
    added_at: stamp,
    updated_at: stamp,
    updated_by: null,
  }));
  writeFileSync(
    join(DATA, "songs.json"),
    JSON.stringify({ schema_version: 1, revision: 1, updated_at: stamp, updated_by: null, songs }, null, 2),
  );
  writeFileSync(join(DATA, "users.json"), JSON.stringify({ schema_version: 1, revision: 0, users: [] }));
  writeFileSync(join(DATA, "sessions.json"), JSON.stringify({ schema_version: 1, revision: 0, sessions: [] }));
  writeFileSync(
    join(DATA, "_meta.json"),
    JSON.stringify({ schema_version: 1, install_id: "eggverify000000", bootstrapped_at: stamp }),
  );
}

async function waitHttp(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).ok) return true;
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

class Browser {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        this.pending.get(m.id)(m);
        this.pending.delete(m.id);
      }
    };
  }
  send(method, params = {}, timeout = 30000) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      const timer = setTimeout(() => rej(new Error(`CDP 超时：${method}`)), timeout);
      this.pending.set(id, (m) => {
        clearTimeout(timer);
        res(m);
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error("页面出错：" + (d.exception?.description || d.text || "").split("\n")[0]);
    }
    return r.result?.result?.value;
  }
  async goto(path, settle = 2600) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }
  async waitFor(expr, timeout = 12000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.ev(expr)) return true;
      await sleep(150);
    }
    return false;
  }
  async moveTo(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(260);
  }
  async ringClick(index) {
    const result = await this.ev(`(function(){
      var rings = document.querySelectorAll('.egg-ring');
      if (!rings[${index}]) return 'missing';
      rings[${index}].click();
      return 'ok';
    })()`);
    await sleep(420);
    return result;
  }
}

async function launchBrowser() {
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const child = spawn(
    EDGE,
    ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${CDP_PORT}`,
     `--user-data-dir=${PROFILE}`, "--window-size=1500,1000", "about:blank"],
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
  await browser.send("Network.enable");
  await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const failures = [];
  const originalOnMessage = ws.onmessage;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Network.responseReceived" && msg.params.response.status >= 400) {
      failures.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      failures.push("EXC " + (msg.params.exceptionDetails.exception?.description || "").split("\n")[0]);
    }
    originalOnMessage(event);
  };
  browser.failures = failures;
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false,
  });
  return { child, browser };
}

const SCREEN_TO_INTRO = `(function(){
  var bs = [].slice.call(document.querySelectorAll('button'));
  for (var i = 0; i < bs.length; i++) {
    if (bs[i].getAttribute('aria-label') === '介绍页') { bs[i].click(); return 'ok'; }
  }
  return 'not-found';
})()`;

const pointCenter = (index) => `(function(){
  var points = document.querySelectorAll('.egg-point');
  var p = points[${index}];
  if (!p) return null;
  var r = p.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) });
})()`;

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
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
  );

  let browserChild = null;
  try {
    await waitHttp(`${BASE}/api/health`);
    const launched = await launchBrowser();
    browserChild = launched.child;
    const b = launched.browser;

    console.log("\n── 歌单页不生效");
    await b.goto("/", 3400);
    await b.waitFor(`document.querySelectorAll('.song-row').length > 0`);
    console.log("   [失败请求] " + JSON.stringify(b.failures.slice(0, 6)));
    console.log("   [接口] " + await b.ev(`fetch('/api/settings').then(function(r){return r.json();}).then(function(d){
      return JSON.stringify({ keys: Object.keys(d), eggs: (d.eggs || []).length });
    })`));
    console.log("   [DOM]  " + await b.ev(`JSON.stringify({
      scene: !!document.querySelector('.scene-layer'),
      eggHost: !!document.querySelector('.egg-host'),
      appRoot: !!document.querySelector('.app-root'),
      bodyText: document.body.innerText.slice(0, 160),
      html: document.body.innerHTML.slice(0, 220)
    })`));
    const onList = JSON.parse(await b.ev(`JSON.stringify({
      host: !!document.querySelector('.egg-host'),
      active: document.querySelector('.egg-host')?.dataset.active ?? null,
      visible: (function(){
        var h = document.querySelector('.egg-host');
        return h ? getComputedStyle(h).visibility : 'none';
      })()
    })`));
    check("歌单页彩蛋层存在但不显示", onList.host && onList.visible === "hidden", JSON.stringify(onList));

    console.log("\n── 介绍页显示点位");
    eq("切到介绍页", await b.ev(SCREEN_TO_INTRO), "ok");
    await sleep(1400);
    const shown = JSON.parse(await b.ev(`JSON.stringify({
      count: document.querySelectorAll('.egg-point').length,
      visibility: getComputedStyle(document.querySelector('.egg-host')).visibility,
      insideLayer: !!document.querySelector('.scene-layer > .egg-host')
    })`));
    eq("两个点位都渲染了", shown.count, 2);
    eq("介绍页上彩蛋层可见", shown.visibility, "visible");
    check("点位挂在 scene-layer 里（跟着背景平移）", shown.insideLayer);

    console.log("\n── 悬浮才显示");
    const ringOpacity = `(function(){
      var r = document.querySelector('.egg-ring');
      return r ? Number(getComputedStyle(r).opacity) : null;
    })()`;
    await b.moveTo(20, 20);
    await sleep(300);
    eq("没悬浮时圆环不可见", await b.ev(ringOpacity), 0);

    const first = JSON.parse(await b.ev(pointCenter(0)));
    await b.moveTo(first.x, first.y);
    await sleep(400);
    eq("悬浮到点位上圆环显示", await b.ev(ringOpacity), 1);

    const ringStyle = JSON.parse(await b.ev(`JSON.stringify((function(){
      var c = getComputedStyle(document.querySelector('.egg-ring'));
      return {
        dashed: c.borderTopStyle,
        round: c.borderTopLeftRadius,
        colour: c.borderTopColor,
        anim: c.animationName,
        animDur: c.animationDuration
      };
    })())`));
    eq("圆环是虚线", ringStyle.dashed, "dashed");
    eq("圆环是圆形", ringStyle.round, "999px");
    check("圆环是白色描边", ringStyle.colour.includes("255, 255, 255"), ringStyle.colour);
    eq("圆环在缓慢旋转", ringStyle.anim, "egg-spin");
    eq("旋转周期 9 秒（顺时针）", ringStyle.animDur, "9s");

    console.log("\n── 点击出气泡（图文）");
    const reachable = JSON.parse(await b.ev(`JSON.stringify((function(){
      var hit = document.elementsFromPoint(${first.x}, ${first.y});
      var point = document.querySelector('.egg-point');
      var ring = point.querySelector('.egg-ring');
      var r = point.getBoundingClientRect();
      return {
        topIsEgg: hit[0] === point || hit[0] === ring,
        topTag: hit[0] ? hit[0].className : null,
        ballSize: [Math.round(r.width), Math.round(r.height)],
        selfPointerEvents: getComputedStyle(point).pointerEvents,
        ringPointerEvents: getComputedStyle(ring).pointerEvents,
        hostPointerEvents: getComputedStyle(document.querySelector('.egg-host')).pointerEvents
      };
    })())`));
    check("鼠标位置命中的就是彩蛋（悬浮时是圈，圈也是按钮）",
      reachable.topIsEgg, JSON.stringify(reachable));
    check("悬浮后圆圈可以接收点击",
      reachable.ringPointerEvents === "auto", JSON.stringify(reachable));
    check("热区是 CSS 里那个 44px 的圆（含外扩缩放）",
      reachable.ballSize[0] === reachable.ballSize[1] &&
        reachable.ballSize[0] >= 44 && reachable.ballSize[0] <= 47,
      JSON.stringify(reachable.ballSize));
    eq("点位自身可接收指针", reachable.selfPointerEvents, "auto");
    eq("彩蛋层容器不拦截指针", reachable.hostPointerEvents, "none");

    await b.ringClick(0);
    await sleep(500);
    const note = JSON.parse(await b.ev(`JSON.stringify((function(){
      var n = document.querySelector('.egg-note');
      if (!n) return { found: false };
      var t = document.querySelector('.egg-note-text');
      return {
        found: true,
        text: t ? t.innerText.replace(/\\n/g, ' | ') : null,
        bubbleSide: document.querySelector('.egg-bubble')?.dataset.side ?? null
      };
    })())`));
    check("点了图文彩蛋弹出气泡", note.found, JSON.stringify(note));
    check("气泡显示配置的文字", (note.text || "").includes("找到我啦"), String(note.text));
    check("多行文字都渲染了", (note.text || "").includes("第二个彩蛋"), String(note.text));

    console.log("\n── 点击出气泡（bilibili）");
    await b.ringClick(1);
    const video = JSON.parse(await b.ev(`JSON.stringify((function(){
      var v = document.querySelector('.egg-video');
      if (!v) return { found: false };
      return {
        found: true,
        href: v.getAttribute('href'),
        title: document.querySelector('.egg-video-title')?.textContent ?? null,
        date: document.querySelector('.egg-video-date')?.textContent ?? null,
        coverBox: !!document.querySelector('.egg-video-cover')
      };
    })())`));
    check("点了视频彩蛋弹出卡片", video.found, JSON.stringify(video));
    check("卡片带标题", (video.title || "").includes("翻唱"), String(video.title));
    eq("卡片带日期", video.date, "2026-10-01");
    check("卡片是外链", (video.href || "").includes("bilibili.com"), String(video.href));
    check("卡片有封面位", video.coverBox);

    const openedOne = await b.ev("document.querySelectorAll('.egg-bubble').length");
    eq("同时只开一个气泡", openedOne, 1);

    console.log("\n── 跟着背景浮动");
    const before = JSON.parse(await b.ev(pointCenter(0)));
    await b.moveTo(200, 900);
    await sleep(700);
    const after = JSON.parse(await b.ev(pointCenter(0)));
    check("鼠标移动时点位跟着浮动",
      before.x !== after.x || before.y !== after.y,
      `前 ${JSON.stringify(before)} 后 ${JSON.stringify(after)}`);

    const bubbleMoved = await b.ev(`(function(){
      var bubble = document.querySelector('.egg-bubble');
      var host = document.querySelector('.egg-host');
      if (!bubble || !host) return null;
      return host.style.transform;
    })()`);
    check("气泡和点位在同一层，一起浮动", typeof bubbleMoved === "string" && bubbleMoved.includes("translate3d"), String(bubbleMoved));

    console.log("\n── 切回歌单页隐藏");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '返回歌单') { bs[i].click(); return; }
      }
    })()`);
    await sleep(1300);
    const back = JSON.parse(await b.ev(`JSON.stringify({
      visibility: getComputedStyle(document.querySelector('.egg-host')).visibility,
      bubbles: document.querySelectorAll('.egg-bubble').length
    })`));
    eq("回到歌单页彩蛋隐藏", back.visibility, "hidden");
    eq("气泡也关掉了", back.bubbles, 0);

    const shot = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "eggs.png"), Buffer.from(shot.result.data, "base64"));

    await b.ev(SCREEN_TO_INTRO);
    await sleep(1200);
    await b.ringClick(0);
    const shot2 = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "eggs-open.png"), Buffer.from(shot2.result.data, "base64"));
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}


main();
