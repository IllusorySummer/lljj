import { spawn } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8072;
const CDP_PORT = 9394;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-eggeditor-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");
const UPLOAD_SRC = join(REPO, "assets", "dist", "avatar-hover.webp");
const UPLOAD_FILE = join(WORK, "推上来的图.webp");
const BIG_FILE = join(WORK, "太大的图.webp");
const VIEW = { width: 1500, height: 1000 };
const DEBUT = "2026-01-01";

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

const BAND_FORMULA = `(function(vw, vh){
  var BG_W = 1.873171, BG_H = 0.533854, LAYER_W = 1.966797, KEEP = 0.966797;
  var PAN = 0.244317, SHIFT = 0.083039, NARROW = 899, TALL = 117 / 125;
  var bgW = Math.max(vw, BG_W * vh);
  var layerW = LAYER_W * bgW;
  var layerH = BG_H * bgW;
  var pan = vw <= NARROW ? 0 : 0.5 * vw - PAN * bgW;
  var shift = vw / vh <= TALL ? -SHIFT * bgW : 0;
  var left = (vw - bgW) / 2 - KEEP * bgW + pan + shift;
  var top = (vh - Math.max(BG_H * vw, vh)) / 2;
  var clamp = function(v){ return Math.min(1, Math.max(0, v)); };
  return { x0: clamp(-left / layerW), x1: clamp((vw - left) / layerW), y0: clamp(-top / layerH), y1: clamp((vh - top) / layerH) };
})`;

const daysOf = (from) => {
  const [y, m, d] = from.split("-").map(Number);
  const now = new Date();
  const start = Date.UTC(y, m - 1, d);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((today - start) / 86400000) + 1;
};

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
  copyFileSync(UPLOAD_SRC, UPLOAD_FILE);
  writeFileSync(BIG_FILE, Buffer.alloc(2_300_000, 7));

  const settings = JSON.parse(readFileSync(join(REPO, "data", "settings.json"), "utf-8"));
  settings.eggs = [
    {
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
    },
  ];
  settings.debut_date = DEBUT;
  settings.background_image = "scene-b-5120.webp";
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
    JSON.stringify({ schema_version: 1, install_id: "eggeditor000000", bootstrapped_at: stamp }),
  );
}

function readAdminKey() {
  const text = readFileSync(join(DATA, "FIRST_BOOT_KEY.txt"), "utf-8");
  const line = text.split("\n").find((row) => row.includes("jz_"));
  return line.split("：")[1].trim();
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
    this.dialogs = [];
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
  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(60);
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    await sleep(300);
  }
  async doubleClick(x, y) {
    for (const clickCount of [1, 2]) {
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount });
      await sleep(40);
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount });
      await sleep(40);
    }
    await sleep(300);
  }
  async drag(x1, y1, x2, y2, steps = 6) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1, buttons: 0 });
    await sleep(80);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", buttons: 1, clickCount: 1 });
    await sleep(80);
    for (let i = 1; i <= steps; i++) {
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: x1 + ((x2 - x1) * i) / steps,
        y: y1 + ((y2 - y1) * i) / steps,
        button: "left",
        buttons: 1,
      });
      await sleep(40);
    }
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", buttons: 0, clickCount: 1 });
    await sleep(320);
  }
  async wheel(x, y, deltaY) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
    await sleep(320);
  }
  async key(keyName, code, vk) {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", {
        type,
        key: keyName,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      });
    }
    await sleep(320);
  }
  async moveTo(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(260);
  }
  async shot(name, clip, scale = 1) {
    const result = await this.send(
      "Page.captureScreenshot",
      clip ? { format: "png", clip: { ...clip, scale } } : { format: "png" },
    );
    const file = join(WORK, name + ".png");
    writeFileSync(file, Buffer.from(result.result.data, "base64"));
    console.log("   [截图] " + file);
  }
}

async function launchBrowser() {
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const child = spawn(
    EDGE,
    ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${CDP_PORT}`,
     `--user-data-dir=${PROFILE}`, `--window-size=${VIEW.width},${VIEW.height}`, "about:blank"],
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
  await browser.send("DOM.enable");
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
    if (msg.method === "Page.javascriptDialogOpening") {
      browser.dialogs.push(msg.params.message);
      browser.send("Page.handleJavaScriptDialog", { accept: false });
    }
    originalOnMessage(event);
  };
  browser.failures = failures;
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false,
  });
  return { child, browser };
}

const CANVAS_RECT = `JSON.stringify((function(){
  var c = document.querySelector('[data-egg-canvas]');
  var r = c.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
})())`;

const MARKER_COUNT = `document.querySelectorAll('[data-egg-id]').length`;

const SET_TEXTAREA = (value) => `(function(){
  var el = document.querySelector('textarea');
  if (!el) return 'missing';
  var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return 'ok';
})()`;

const CLICK_TEXT = (text) => `(function(){
  var bs = [].slice.call(document.querySelectorAll('button'));
  var hit = bs.filter(function(x){ return x.textContent.trim().indexOf(${JSON.stringify(text)}) >= 0; })[0];
  if (!hit) return 'missing';
  hit.click();
  return 'ok';
})()`;

const CLICK_LIST_ADD = `(function(){
  var bs = [].slice.call(document.querySelectorAll('button'));
  var hit = bs.filter(function(x){ return x.textContent.trim() === '新增'; })[0];
  if (!hit) return 'missing';
  hit.click();
  return 'ok';
})()`;

const SET_SIZE = (value) => `(function(){
  var el = document.querySelectorAll('input[type=number]')[2];
  if (!el) return 'missing';
  var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return 'ok';
})()`;

const LAST_MARKER_SIDE = `(function(){
  var markers = document.querySelectorAll('[data-egg-id]');
  return markers[markers.length - 1].style.width;
})()`;

async function login(b, key) {
  return JSON.parse(
    await b.ev(`(async function(){
      var r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: ${JSON.stringify(key)} })
      });
      var d = await r.json();
      if (d.token) localStorage.setItem('suzuka.token', d.token);
      return JSON.stringify({ status: r.status, perms: (d.capabilities || {}).permissions || [] });
    })()`),
  );
}

async function api(b, path, options = {}) {
  return JSON.parse(
    await b.ev(`(async function(){
      var token = localStorage.getItem('suzuka.token');
      var r = await fetch('/api${path}', {
        method: ${JSON.stringify(options.method ?? "GET")},
        headers: Object.assign({ Authorization: 'Bearer ' + token },
          ${options.body === undefined ? "{}" : `{'Content-Type': 'application/json'}`}),
        ${options.body === undefined ? "" : `body: ${JSON.stringify(JSON.stringify(options.body))},`}
      });
      return JSON.stringify({ status: r.status, data: await r.json().catch(function(){ return null; }) });
    })()`),
  );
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

    await b.goto("/login/", 2200);
    const root = await login(b, readAdminKey());
    eq("系统管理员登录成功", root.status, 200);
    check("拿到 egg:write 权限", root.perms.includes("egg:write"), JSON.stringify(root.perms));

    console.log("\n── 独立的彩蛋页");
    await b.goto("/admin/eggs/", 3400);
    await b.waitFor(`document.querySelector('[data-egg-canvas]') !== null`);
    const page = JSON.parse(
      await b.ev(`JSON.stringify({
        nav: [].slice.call(document.querySelectorAll('a[href^="/admin"]')).map(function(a){ return a.textContent.trim(); }),
        title: (document.querySelector('main h1') || {}).textContent || '',
        canvas: (function(){ var c = document.querySelector('[data-egg-canvas]'); return c ? [Math.round(c.offsetWidth), Math.round(c.offsetHeight)] : null; })(),
        counter: document.body.innerText.indexOf('/ 40') >= 0,
        coordHint: document.body.innerText.indexOf('坐标是相对整张长背景图') >= 0,
        dragHint: document.body.innerText.indexOf('拖动平移') >= 0,
        text: document.body.innerText
      })`),
    );
    check("侧栏里有背景彩蛋入口", page.nav.includes("背景彩蛋"), JSON.stringify(page.nav));
    eq("页面标题是背景彩蛋", page.title, "背景彩蛋");
    check("画布是独立页面里的大画布", page.canvas && page.canvas[1] >= 460, JSON.stringify(page.canvas));
    check("标题后没有数量", !page.counter);
    check("没有坐标说明那行", !page.coordHint);
    check("没有操作提示那行", !page.dragHint);
    check(
      "列表与参数编辑都在页面上",
      page.text.includes("彩蛋列表") && page.text.includes("点击画布空白处添加彩蛋"),
      page.text.slice(0, 120),
    );
    eq("彩蛋编辑器使用配置的介绍页背景", await b.ev("document.querySelector('[data-egg-world] > img').getAttribute('src')"), "/static/scene-b-5120.webp");
    eq("清除背景配置", (await api(b, "/admin/settings", { method: "PATCH", body: { background_image: "" } })).status, 200);
    await b.goto("/admin/eggs/", 2400);
    await b.waitFor(`document.querySelector('[data-egg-world] > img') !== null`);
    eq("未配置时使用相同的默认背景", await b.ev("document.querySelector('[data-egg-world] > img').getAttribute('src')"), "/static/scene-b-3200.webp");
    eq("恢复测试背景配置", (await api(b, "/admin/settings", { method: "PATCH", body: { background_image: "scene-b-5120.webp" } })).status, 200);
    await b.goto("/admin/eggs/", 2400);
    await b.waitFor(`document.querySelector('[data-egg-world] > img') !== null`);

    const layout = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var label = [].slice.call(document.querySelectorAll('span')).filter(function(s){ return s.textContent.trim() === '彩蛋列表'; })[0];
        var listBox = label.closest('div.rounded-xl').getBoundingClientRect();
        var inspector = document.querySelector('[data-egg-inspector]').getBoundingClientRect();
        var canvas = document.querySelector('[data-egg-canvas]').getBoundingClientRect();
        return {
          listLeft: Math.round(listBox.left),
          listWidth: Math.round(listBox.width),
          inspectorLeft: Math.round(inspector.left),
          inspectorWidth: Math.round(inspector.width),
          canvasBottom: Math.round(canvas.bottom),
          listTop: Math.round(listBox.top)
        };
      })())`),
    );
    check("画布在上、编辑区在下", layout.listTop >= layout.canvasBottom, JSON.stringify(layout));
    check("列表在参数编辑左边", layout.listLeft < layout.inspectorLeft, JSON.stringify(layout));
    check(
      "彩蛋列表与参数编辑一样宽",
      Math.abs(layout.listWidth - layout.inspectorWidth) <= 1,
      JSON.stringify(layout),
    );

    console.log("\n── 可见范围框");
    const bands = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var world = document.querySelector('[data-egg-world]').getBoundingClientRect();
        var expectedWindow = ${BAND_FORMULA}(${VIEW.width}, ${VIEW.height});
        var win = document.querySelector('[data-egg-band=window]').getBoundingClientRect();
        return {
          expectedWindow: expectedWindow,
          windowLeft: (win.left - world.left) / world.width,
          windowWidth: win.width / world.width,
          bands: document.querySelectorAll('[data-egg-band]').length
        };
      })())`),
    );
    check(
      "当前窗口可见框与公式一致",
      Math.abs(bands.windowLeft - bands.expectedWindow.x0) < 0.004 &&
        Math.abs(bands.windowWidth - (bands.expectedWindow.x1 - bands.expectedWindow.x0)) < 0.004,
      JSON.stringify(bands),
    );
    eq("画布上只剩一个可见范围框", bands.bands, 1);

    console.log("\n── 画布单击不再加彩蛋");
    const canvas = JSON.parse(await b.ev(CANVAS_RECT));
    const spotX = canvas.left + canvas.width * 0.6;
    const spotY = canvas.top + canvas.height * 0.5;
    eq("初始只有一个彩蛋", await b.ev(MARKER_COUNT), 1);
    await b.click(spotX, spotY);
    eq("单击空白处不会新增", await b.ev(MARKER_COUNT), 1);

    console.log("\n── 从列表新增彩蛋");
    eq("点列表里的「新增」", await b.ev(CLICK_LIST_ADD), "ok");
    eq("新增后多了一个彩蛋", await b.ev(MARKER_COUNT), 2);
    const placed = JSON.parse(await b.ev(`JSON.stringify((function(){
      var markers = document.querySelectorAll('[data-egg-id]');
      var el = markers[markers.length - 1];
      var rect = el.getBoundingClientRect();
      var box = document.querySelector('[data-egg-canvas]').getBoundingClientRect();
      return {
        x: Number(document.querySelectorAll('input[type=number]')[0].value),
        y: Number(document.querySelectorAll('input[type=number]')[1].value),
        size: Number(document.querySelectorAll('input[type=number]')[2].value),
        kind: [].slice.call(document.querySelectorAll('button[aria-pressed]'))
          .map(function(x){ return x.textContent.trim(); })
          .filter(function(t){ return t === '图文' || t === 'B站卡片'; })[0] ?? null,
        markerSide: el.style.width,
        inside: rect.left >= box.left - 1 && rect.right <= box.right + 1 &&
          rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
      };
    })())`));
    check("新彩蛋落在当前视野里", placed.inside, JSON.stringify(placed));
    eq("新彩蛋默认是图文", placed.kind, "图文");
    eq("新彩蛋默认 23px", placed.size, 23);
    eq("画布标记跟着尺寸走", placed.markerSide, "23px");

    console.log("\n── 圆圈大小可配置");
    eq("把大小改成 64", await b.ev(SET_SIZE("64")), "ok");
    await sleep(300);
    eq("画布标记变成 64px", await b.ev(LAST_MARKER_SIDE), "64px");

    console.log("\n── 保存与归一化");
    eq("写入多行文字", await b.ev(SET_TEXTAREA("  第一行  \n\n   第二行  ")), "ok");
    await sleep(200);
    eq("点保存", await b.ev(CLICK_TEXT("保存")), "ok");
    await sleep(1200);
    const afterSave = await api(b, "/admin/settings");
    eq("保存成功", afterSave.status, 200);
    eq("服务端有两个彩蛋", afterSave.data.eggs.length, 2);
    eq("文字被归一化", afterSave.data.eggs[1].text, "第一行\n第二行");
    eq("尺寸也存下来了", afterSave.data.eggs[1].size, 64);
    check("保存按钮回到未改动状态", await b.ev(`document.body.innerText.indexOf('有未保存的修改') < 0`));

    console.log("\n── 切换彩蛋时把图片平滑挪到 80% 可视框内");
    const clickRow = (text) => `(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      var hit = bs.filter(function(x){
        return x.textContent.trim().indexOf(${JSON.stringify(text)}) >= 0;
      })[0];
      if (!hit) return 'missing';
      hit.click();
      return 'ok';
    })()`;
    const spotOf = (index) => `JSON.stringify((function(){
      var c = document.querySelector('[data-egg-canvas]').getBoundingClientRect();
      var w = document.querySelector('[data-egg-world]').getBoundingClientRect();
      var m = document.querySelectorAll('[data-egg-id]')[${index}].getBoundingClientRect();
      return {
        fx: Number(((m.left + m.width / 2 - c.left) / c.width).toFixed(4)),
        fy: Number(((m.top + m.height / 2 - c.top) / c.height).toFixed(4)),
        worldLeft: Math.round(w.left),
        canvasWidth: Math.round(c.width)
      };
    })())`;

    eq("选中第一颗", await b.ev(clickRow("找到我啦")), "ok");
    await sleep(500);
    const inside = JSON.parse(await b.ev(spotOf(0)));
    check("本来就在框里，图片不动", Math.abs(inside.fx - 0.68) < 0.02, JSON.stringify(inside));

    await b.ev(`(function(){
      var el = document.querySelectorAll('input[type=number]')[0];
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '2');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(400);
    const parked = JSON.parse(await b.ev(spotOf(0)));
    check("把它挪到最左边（2%）", Math.abs(parked.fx - 0.02) < 0.02, JSON.stringify(parked));

    eq("选中另一颗", await b.ev(clickRow("第一行")), "ok");
    await sleep(500);
    await b.ev("document.querySelectorAll('[data-egg-id]')[0].getBoundingClientRect()");
    eq("再选回最左边那颗", await b.ev(clickRow("找到我啦")), "ok");
    await sleep(600);
    const revealed = JSON.parse(await b.ev(spotOf(0)));
    check(
      "被拉到可视框边缘（10%）而不是居中",
      Math.abs(revealed.fx - 0.1) < 0.02,
      JSON.stringify(revealed),
    );
    check(
      "只挪了刚好够的那一点（≈8% 画布宽，居中要 40%）",
      Math.abs(revealed.worldLeft - parked.worldLeft - (revealed.canvasWidth * 0.08)) <= 4,
      `位移 ${revealed.worldLeft - parked.worldLeft}，期望 ${Math.round(revealed.canvasWidth * 0.08)}`,
    );

    await b.ev(`(function(){
      var el = document.querySelectorAll('input[type=number]')[0];
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '68');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(300);

    console.log("\n── 拖动、拖出边界、缩放、删除");
    const markerAt = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var m = document.querySelectorAll('[data-egg-id]')[1].getBoundingClientRect();
        return { x: m.left + m.width / 2, y: m.top + m.height / 2 };
      })())`),
    );
    await b.drag(markerAt.x, markerAt.y, markerAt.x - 120, markerAt.y + 40);
    const dragged = JSON.parse(await b.ev(`JSON.stringify({
      count: ${MARKER_COUNT},
      x: Number(document.querySelectorAll('input[type=number]')[0].value)
    })`));
    eq("拖动没有新增彩蛋", dragged.count, 2);
    check("拖动改变了坐标", dragged.x < 60, JSON.stringify(dragged));

    await b.drag(canvas.left + canvas.width / 2, canvas.top + canvas.height / 2, canvas.left - 900, canvas.top + 700, 10);
    const panned = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var c = document.querySelector('[data-egg-canvas]').getBoundingClientRect();
        var w = document.querySelector('[data-egg-world]').getBoundingClientRect();
        return {
          visibleWidth: Math.round(Math.min(w.right, c.right) - Math.max(w.left, c.left)),
          visibleHeight: Math.round(Math.min(w.bottom, c.bottom) - Math.max(w.top, c.top))
        };
      })())`),
    );
    check(
      "拖多远都还留在画布里（不会卡住也不会丢）",
      panned.visibleWidth >= 90 && panned.visibleHeight >= 90,
      JSON.stringify(panned),
    );
    eq("回到适应宽度", await b.ev(`(function(){ document.querySelector('button[aria-label=适应宽度]').click(); return 'ok'; })()`), "ok");
    await sleep(400);
    const centered = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var c = document.querySelector('[data-egg-canvas]').getBoundingClientRect();
        var w = document.querySelector('[data-egg-world]').getBoundingClientRect();
        return { dx: Math.round(w.left - c.left), dy: Math.round((w.top + w.bottom) / 2 - (c.top + c.bottom) / 2) };
      })())`),
    );
    check("适应宽度后水平铺满、垂直居中", Math.abs(centered.dx) <= 1 && Math.abs(centered.dy) <= 2, JSON.stringify(centered));

    const zoomBefore = await b.ev(`document.querySelector('button[aria-label=放大]').previousElementSibling.textContent`);
    await b.wheel(spotX, spotY, -240);
    const zoomAfter = await b.ev(`document.querySelector('button[aria-label=放大]').previousElementSibling.textContent`);
    check("滚轮能放大", parseInt(zoomAfter) > parseInt(zoomBefore), `${zoomBefore} → ${zoomAfter}`);
    await b.ev(`document.querySelector('button[aria-label=适应宽度]').click()`);
    await sleep(300);

    const markerNow = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var m = document.querySelectorAll('[data-egg-id]')[1].getBoundingClientRect();
        return { x: m.left + m.width / 2, y: m.top + m.height / 2 };
      })())`),
    );
    await b.click(markerNow.x, markerNow.y);
    await b.key("Delete", "Delete", 46);
    eq("Delete 删掉了选中的彩蛋", await b.ev(MARKER_COUNT), 1);

    console.log("\n── 上传限制");
    eq("再从列表加一个彩蛋", await b.ev(CLICK_LIST_ADD), "ok");
    eq("再加一个彩蛋", await b.ev(MARKER_COUNT), 2);
    const fileNode = await b.send("DOM.querySelector", {
      nodeId: (await b.send("DOM.getDocument")).result.root.nodeId,
      selector: "input[type=file]",
    });
    await b.send("DOM.setFileInputFiles", { files: [UPLOAD_FILE], nodeId: fileNode.result.nodeId });
    await sleep(1600);
    const uploaded = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var imgs = [].slice.call(document.querySelectorAll('img'));
        var hit = imgs.filter(function(i){ return (i.getAttribute('src') || '').indexOf('/static/egg-') >= 0; })[0];
        return { src: hit ? hit.getAttribute('src') : null };
      })())`),
    );
    check("上传后出现预览", Boolean(uploaded.src), JSON.stringify(uploaded));

    const node2 = await b.send("DOM.querySelector", {
      nodeId: (await b.send("DOM.getDocument")).result.root.nodeId,
      selector: "input[type=file]",
    });
    await b.send("DOM.setFileInputFiles", { files: [BIG_FILE], nodeId: node2.result.nodeId });
    await sleep(1200);
    const big = JSON.parse(
      await b.ev(`JSON.stringify({
        warned: document.body.innerText.indexOf('2MB') >= 0,
        src: (function(){
          var imgs = [].slice.call(document.querySelectorAll('img'));
          var hit = imgs.filter(function(i){ return (i.getAttribute('src') || '').indexOf('/static/egg-') >= 0; })[0];
          return hit ? hit.getAttribute('src') : null;
        })()
      })`),
    );
    check("超过 2MB 被拦下并提示", big.warned, JSON.stringify(big));
    eq("预览没有被换掉", big.src, uploaded.src);

    await b.shot("editor");
    await b.shot("editor-canvas", { x: canvas.left, y: canvas.top, width: canvas.width, height: canvas.height }, 1.4);

    console.log("\n── 未保存就离开");
    eq("改一下文字", await b.ev(SET_TEXTAREA("还没存呢")), "ok");
    await sleep(300);
    check("出现未保存标记", await b.ev(`document.body.innerText.indexOf('有未保存的修改') >= 0`));
    b.dialogs.length = 0;
    await b.ev(`(function(){
      var a = [].slice.call(document.querySelectorAll('a[href^="/admin"]')).filter(function(x){ return x.textContent.trim() === '歌单管理'; })[0];
      if (a) a.click();
    })()`);
    await sleep(900);
    eq("离开时弹了确认框", b.dialogs.length, 1);
    check("提示文案说得明白", (b.dialogs[0] || "").indexOf("未保存") >= 0, JSON.stringify(b.dialogs));
    check("取消后还留在彩蛋页", (await b.ev("location.pathname")).includes("/admin/eggs"), await b.ev("location.pathname"));
    eq("清掉未保存的改动", await b.ev(SET_TEXTAREA("第一行\n第二行")), "ok");
    await sleep(300);

    console.log("\n── 带图片保存");
    eq("点保存", await b.ev(CLICK_TEXT("保存")), "ok");
    await sleep(1400);
    check("保存后未保存标记消失", await b.ev(`document.body.innerText.indexOf('有未保存的修改') < 0`));
    const savedAll = await api(b, "/admin/settings");
    eq("两个彩蛋都存下来了", savedAll.data.eggs.length, 2);
    check(
      "上传的图片名存进了彩蛋",
      (savedAll.data.eggs[1].image || "").startsWith("egg-"),
      JSON.stringify(savedAll.data.eggs[1]),
    );

    console.log("\n── 只有 System Admin 看得见");
    const created = await api(b, "/admin/users", { method: "POST", body: { nickname: "___彩蛋Admin___", role: "admin", note: "" } });
    eq("创建 admin 账号", created.status, 201);
    const admin = await login(b, created.data.key);
    eq("admin 登录成功", admin.status, 200);
    check("admin 没有 egg:write", !admin.perms.includes("egg:write"), JSON.stringify(admin.perms));
    await b.goto("/admin/eggs/", 3200);
    await sleep(500);
    const asAdmin = JSON.parse(
      await b.ev(`JSON.stringify({
        nav: [].slice.call(document.querySelectorAll('a[href^="/admin"]')).map(function(a){ return a.textContent.trim(); }),
        body: document.body.innerText,
        canvas: !!document.querySelector('[data-egg-canvas]')
      })`),
    );
    check("admin 侧栏没有彩蛋入口", !asAdmin.nav.includes("背景彩蛋"), JSON.stringify(asAdmin.nav));
    check("admin 打开也编辑不了", !asAdmin.canvas && asAdmin.body.indexOf("只有 System Admin") >= 0, asAdmin.body.slice(0, 80));

    console.log("\n── 公网:两页一致放大 + 彩蛋可点 + footer");
    await b.goto("/login/", 1200);
    eq("切回系统管理员", (await login(b, readAdminKey())).status, 200);
    await b.goto("/", 3400);
    await b.waitFor(`document.querySelectorAll('.song-row').length > 0`);
    const listScale = await b.ev(`(function(){
      var img = document.querySelector('.scene-b');
      return Number(new DOMMatrix(getComputedStyle(img).transform).a.toFixed(5));
    })()`);

    const songPick = await b.ev(`JSON.stringify((function(){
      var el = document.querySelector('.song-title-text');
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return { x: Math.round(r.left + 8), y: Math.round(r.top + Math.round(r.height / 2)) };
    })())`);
    const songSpot = songPick ? JSON.parse(songPick) : null;
    if (songSpot) {
      await b.doubleClick(songSpot.x, songSpot.y);
      const picked = await b.ev("String(window.getSelection())");
      check("歌名仍然可以选中", picked.length > 0, JSON.stringify(picked));
      await b.ev("window.getSelection().removeAllRanges()");
    }
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '介绍页') { bs[i].click(); return; }
      }
    })()`);
    await sleep(2200);
    const intro = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var img = document.querySelector('.scene-b');
        var m = new DOMMatrix(getComputedStyle(img).transform);
        var host = document.querySelector('.egg-host');
        var footer = document.querySelector('.intro-footer');
        return {
          scale: Number(m.a.toFixed(5)),
          expected: Number((1 + 24 / Math.min(img.offsetWidth, img.offsetHeight)).toFixed(5)),
          hostScale: Number(new DOMMatrix(getComputedStyle(host).transform).a.toFixed(5)),
          footerText: footer ? footer.textContent.trim() : null,
          footerOpen: footer ? footer.dataset.open : null,
          footerVisibility: footer ? getComputedStyle(footer).visibility : null,
          footerOpacity: footer ? getComputedStyle(footer).opacity : null
        };
      })())`),
    );
    check("首页与介绍页放大一致", Math.abs(listScale - intro.scale) < 0.0005, `首页 ${listScale} vs 介绍页 ${intro.scale}`);
    check("放大值等于 24px 外扩", Math.abs(intro.scale - intro.expected) < 0.0005, JSON.stringify(intro));
    check("彩蛋层跟着同一个缩放", Math.abs(intro.hostScale - intro.scale) < 0.0005, JSON.stringify(intro));
    eq("介绍页 footer 文案", intro.footerText, `示例主播已出道 ${daysOf(DEBUT)} 天`);
    eq("footer 只在介绍页展开", intro.footerOpen, "true");
    eq("footer 默认隐形（悬浮才显）", intro.footerOpacity, "0");
    await b.moveTo(VIEW.width / 2, VIEW.height - 6);
    await sleep(600);
    eq("鼠标悬停后 footer 显形", await b.ev(`getComputedStyle(document.querySelector('.intro-footer')).opacity`), "1");

    console.log("\n── 该选的能选，不该选的选不中");
    eq("背景图不可选中", await b.ev(`getComputedStyle(document.querySelector('.scene-b')).userSelect`), "none");
    eq("彩蛋层不可选中", await b.ev(`getComputedStyle(document.querySelector('.egg-host')).userSelect`), "none");
    const picked = async () =>
      JSON.parse(
        await b.ev(`JSON.stringify({
          text: String(window.getSelection()),
          inScene: (function(){
            var n = window.getSelection().anchorNode;
            var el = n && (n.nodeType === 1 ? n : n.parentElement);
            return !!(el && el.closest && el.closest('.page-scene'));
          })()
        })`),
      );
    await b.doubleClick(1250, 720);
    const afterDouble = await picked();
    eq("双击背景不会选中文字", afterDouble.text, "");
    check("双击背景不会选中场景元素", afterDouble.inScene === false, JSON.stringify(afterDouble));

    const ringAt = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var rings = [].slice.call(document.querySelectorAll('.egg-ring'));
        var hit = rings.filter(function(ring){
          var r = ring.getBoundingClientRect();
          return r.left > 0 && r.top > 0 && r.right < window.innerWidth && r.bottom < window.innerHeight;
        })[0];
        if (!hit) return null;
        var r = hit.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })())`),
    );
    check("至少有一颗彩蛋在可视范围内", ringAt !== null, JSON.stringify(ringAt));
    await b.moveTo(ringAt.x, ringAt.y);
    await sleep(500);
    await b.click(ringAt.x, ringAt.y);
    const bubble = JSON.parse(
      await b.ev(`JSON.stringify({
        bubbles: document.querySelectorAll('.egg-bubble').length,
        text: (document.querySelector('.egg-note-text') || {}).textContent || null
      })`),
    );
    eq("真鼠标点一下就出气泡", bubble.bubbles, 1);
    check("气泡里是配好的文字", (bubble.text || "").includes("找到我啦"), JSON.stringify(bubble));
    await b.shot("public-intro");

    console.log("\n── 探索模式");
    const panelState = `JSON.stringify({
      open: document.querySelector('.page-panel').dataset.open,
      opacity: getComputedStyle(document.querySelector('.page-panel')).opacity,
      explore: document.querySelector('.page-scene').dataset.explore || null,
      cursor: getComputedStyle(document.querySelector('.page-scene')).cursor
    })`;
    await sleep(800);
    const collapsed = JSON.parse(await b.ev(panelState));
    eq("点开彩蛋后文字蒙层收起", collapsed.open, "false");
    eq("蒙层已经完全看不见", collapsed.opacity, "0");
    eq("进入探索模式", collapsed.explore, "true");
    eq("鼠标手势变成抓取", collapsed.cursor, "grab");

    await b.doubleClick(1250, 720);
    const explorePick = await picked();
    eq("探索模式下双击背景也不会选中", explorePick.text, "");
    check("探索模式下选区不在场景里", explorePick.inScene === false, JSON.stringify(explorePick));

    const layerAt = `JSON.stringify((function(){
      var l = document.querySelector('.scene-layer').getBoundingClientRect();
      var s = document.querySelector('.page-scene').getBoundingClientRect();
      return {
        left: Math.round(l.left),
        top: Math.round(l.top),
        right: Math.round(l.right),
        vw: window.innerWidth
      };
    })())`;
    const beforeDrag = JSON.parse(await b.ev(layerAt));
    await b.drag(300, 800, 560, 890);
    const afterDrag = JSON.parse(await b.ev(layerAt));
    check("向右拖拽，背景跟着走", afterDrag.left - beforeDrag.left > 200, `${beforeDrag.left} → ${afterDrag.left}`);
    eq("拖拽不会让背景上下移动", afterDrag.top, beforeDrag.top);

    for (let i = 0; i < 3; i++) await b.drag(1400, 800, 100, 800, 5);
    const farLeft = JSON.parse(await b.ev(layerAt));
    check(
      "一直往左拖也不会露出边界",
      farLeft.left <= 0 && farLeft.right >= farLeft.vw - 1,
      JSON.stringify(farLeft),
    );
    for (let i = 0; i < 3; i++) await b.drag(100, 800, 1400, 800, 5);
    const farRight = JSON.parse(await b.ev(layerAt));
    check(
      "一直往右拖也不会露出边界",
      farRight.left <= 0 && farRight.right >= farRight.vw - 1,
      JSON.stringify(farRight),
    );

    const arrowAt = JSON.parse(
      await b.ev(`JSON.stringify((function(){
        var r = document.querySelector('button.page-next').getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })())`),
    );
    await b.shot("explore");
    await b.click(arrowAt.x, arrowAt.y);
    await sleep(500);
    const during = JSON.parse(await b.ev(panelState));
    eq("返回途中不再弹出文字蒙层", during.open, "false");
    await sleep(1200);
    const back = JSON.parse(await b.ev(layerAt));
    eq("回到歌单页后蒙层仍然收着", JSON.parse(await b.ev(panelState)).open, "false");
    const baseLeft = await b.ev(`(function(){
      var vw = window.innerWidth, vh = window.innerHeight;
      var bgW = Math.max(vw, 1.873171 * vh);
      var shift = vw / vh <= 117 / 125 ? -0.083039 * bgW : 0;
      return Math.round((vw - bgW) / 2 - 0.966797 * bgW + shift);
    })()`);
    check(
      "背景跟着一起滑回歌单页的位置",
      Math.abs(back.left - baseLeft) <= 2,
      `实际 ${back.left}，期望 ${baseLeft}`,
    );

    await b.click(arrowAt.x, arrowAt.y);
    await sleep(1600);
    const reentered = JSON.parse(await b.ev(panelState));
    eq("重新进介绍页时文字蒙层回来", reentered.open, "true");
    eq("离开探索模式", reentered.explore, null);

    console.log("\n── 背景仍然盖满");
    const cover = async (label, y) => {
      await b.moveTo(VIEW.width / 2, y);
      await sleep(1400);
      const box = JSON.parse(
        await b.ev(`JSON.stringify((function(){
          var s = document.querySelector('.page-scene').getBoundingClientRect();
          var i = document.querySelector('.scene-b').getBoundingClientRect();
          return {
            ok: i.left <= s.left + 0.5 && i.top <= s.top + 0.5 && i.right >= s.right - 0.5 && i.bottom >= s.bottom - 0.5,
            img: [Math.round(i.top), Math.round(i.bottom)],
            scene: [Math.round(s.top), Math.round(s.bottom)]
          };
        })())`),
      );
      check(label, box.ok, JSON.stringify(box));
    };
    await cover("鼠标在上边缘时背景仍盖满", 3);
    await cover("鼠标在下边缘时背景仍盖满", VIEW.height - 4);

    console.log("\n── 手机上不出现彩蛋、也进不了探索模式");
    await b.send("Emulation.setDeviceMetricsOverride", {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await b.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const onMobile = `JSON.stringify({
      active: document.querySelector('.egg-host') ? document.querySelector('.egg-host').dataset.active : null,
      visibility: document.querySelector('.egg-host') ? getComputedStyle(document.querySelector('.egg-host')).visibility : null,
      rings: document.querySelectorAll('.egg-ring').length,
      explore: document.querySelector('.page-scene').dataset.explore || null,
      panelOpen: document.querySelector('.page-panel') ? document.querySelector('.page-panel').dataset.open : null
    })`;
    await b.goto("/?eggs", 3600);
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '介绍页') { bs[i].click(); return; }
      }
    })()`);
    await sleep(2200);
    const phoneIntro = JSON.parse(await b.ev(onMobile));
    eq("手机介绍页彩蛋层不激活", phoneIntro.active, "false");
    eq("手机介绍页彩蛋层不可见（带 ?eggs 也不显形）", phoneIntro.visibility, "hidden");
    eq("手机没有进探索模式", phoneIntro.explore, null);
    eq("手机介绍页文字蒙层照常显示", phoneIntro.panelOpen, "true");

    await b.goto("/", 3200);
    const phoneList = JSON.parse(await b.ev(onMobile));
    eq("手机歌单页也没有彩蛋", phoneList.active, "false");
    eq("手机歌单页没进探索模式", phoneList.explore, null);

    await b.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await b.send("Emulation.setDeviceMetricsOverride", {
      width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false,
    });

    console.log(`\n通过 ${passed}，失败 ${failed}`);
    console.log("   [失败请求] " + JSON.stringify(b.failures.slice(0, 6)));
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  process.exit(failed ? 1 : 0);
}

main();
