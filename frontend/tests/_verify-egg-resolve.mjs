import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8081;
const CDP_PORT = 9501;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-eggresolve-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");

const VIDEO_URL = "https://www.bilibili.com/video/BV1irbN6DEYs";
const TITLE_HEAD = "想要上演一出疯狂的独角戏";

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

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });

  const settings = JSON.parse(readFileSync(join(REPO, "data", "settings.json"), "utf-8"));
  settings.eggs = [];
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));

  const stamp = "2026-09-01T00:00:00+00:00";
  writeFileSync(
    join(DATA, "songs.json"),
    JSON.stringify({ schema_version: 1, revision: 1, updated_at: stamp, updated_by: null, songs: [] }, null, 2),
  );
  writeFileSync(join(DATA, "users.json"), JSON.stringify({ schema_version: 1, revision: 0, users: [] }));
  writeFileSync(join(DATA, "sessions.json"), JSON.stringify({ schema_version: 1, revision: 0, sessions: [] }));
  writeFileSync(
    join(DATA, "_meta.json"),
    JSON.stringify({ schema_version: 1, install_id: "eggresolveverif0", bootstrapped_at: stamp }),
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
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        this.pending.get(m.id)(m);
        this.pending.delete(m.id);
      }
    };
  }
  send(method, params = {}, timeout = 40000) {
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
  async waitFor(expr, timeout = 20000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.ev(expr)) return true;
      await sleep(200);
    }
    return false;
  }
  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(60);
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    await sleep(300);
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
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false,
  });
  return { child, browser };
}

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

const SET_URL = (value) => `(function(){
  var el = [].slice.call(document.querySelectorAll('input')).filter(function(i){
    return (i.getAttribute('placeholder') || '').indexOf('bilibili.com') >= 0;
  })[0];
  if (!el) return 'missing';
  var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return 'ok';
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

async function api(b, path) {
  return JSON.parse(
    await b.ev(`(async function(){
      var token = localStorage.getItem('suzuka.token');
      var r = await fetch('/api${path}', { headers: { Authorization: 'Bearer ' + token } });
      return JSON.stringify({ status: r.status, data: await r.json() });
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
    const auth = await login(b, readAdminKey());
    eq("系统管理员登录成功", auth.status, 200);
    check("带上了 egg:write 权限", auth.perms.includes("egg:write"), JSON.stringify(auth.perms));

    await b.goto("/admin/eggs/", 3000);
    check("编辑器加载完成", await b.waitFor(`!!document.querySelector('[data-egg-canvas]')`));

    console.log("\n── 从列表加一个彩蛋并切到 B站卡片");
    eq("点列表里的「新增」", await b.ev(CLICK_LIST_ADD), "ok");
    check("画布上出现彩蛋", await b.ev(`document.querySelectorAll('[data-egg-id]').length > 0`));
    eq("切到 B站卡片", await b.ev(CLICK_TEXT("B站卡片")), "ok");
    await sleep(400);

    const idle = JSON.parse(await b.ev(`JSON.stringify({
      prompt: document.body.innerText.indexOf('粘贴 B 站视频链接后点') >= 0,
      manualTitle: [].slice.call(document.querySelectorAll('input')).filter(function(i){
        return (i.getAttribute('placeholder') || '') === '视频标题';
      }).length
    })`));
    check("未获取时给出引导文案", idle.prompt, JSON.stringify(idle));
    eq("标题/日期不再手填", idle.manualTitle, 0);

    console.log("\n── 粘贴链接并获取");
    eq("写入链接", await b.ev(SET_URL(VIDEO_URL)), "ok");
    await sleep(200);
    eq("点获取", await b.ev(CLICK_TEXT("获取")), "ok");
    check("拿到视频标题", await b.waitFor(`document.body.innerText.indexOf(${JSON.stringify(TITLE_HEAD)}) >= 0`, 30000));

    const preview = JSON.parse(await b.ev(`JSON.stringify((function(){
      var imgs = [].slice.call(document.querySelectorAll('img'));
      var cover = imgs.filter(function(i){ return (i.getAttribute('src') || '').indexOf('/static/egg-') >= 0; })[0];
      return {
        cover: cover ? cover.getAttribute('src') : null,
        duration: (document.body.innerText.match(/\\b\\d+:\\d{2}\\b/) || [null])[0],
        date: document.body.innerText.indexOf('2026-09-07') >= 0,
        avatars: imgs.filter(function(i){ return (i.getAttribute('src') || '').indexOf('/static/egg-') >= 0; }).length,
        toast: document.body.innerText.indexOf('已获取视频信息') >= 0
      };
    })())`));
    check("封面已落到本地静态目录", String(preview.cover).includes("/static/egg-"), JSON.stringify(preview));
    eq("时长显示 3:33", preview.duration, "3:33");
    check("日期已回填", preview.date, JSON.stringify(preview));
    eq("封面和头像都是本地图", preview.avatars, 2);

    console.log("\n── 保存与脏检查");
    eq("点保存", await b.ev(CLICK_TEXT("保存")), "ok");
    await sleep(1500);
    check("保存后没有未保存残留", await b.ev(`document.body.innerText.indexOf('有未保存的修改') < 0`));

    const saved = await api(b, "/admin/settings");
    const egg = (saved.data.eggs || [])[0] || {};
    check("服务端存下了标题", String(egg.title).startsWith(TITLE_HEAD), JSON.stringify(egg.title));
    eq("服务端存下了时长", egg.duration, 213);
    eq("服务端存下了日期", egg.date, "2026-09-07");
    check("服务端存下了封面", String(egg.cover).startsWith("egg-"), String(egg.cover));
    check("服务端存下了头像", String(egg.avatar).startsWith("egg-"), String(egg.avatar));
    eq("链接被规范化", egg.url, VIDEO_URL);

    console.log("\n── 再获取一次走缓存");
    await sleep(300);
    eq("再点获取", await b.ev(CLICK_TEXT("获取")), "ok");
    check("提示来自缓存", await b.waitFor(`document.body.innerText.indexOf('来自 1 天内的本地缓存') >= 0`, 15000));
    const again = await api(b, "/admin/settings");
    eq("封面没有换文件", again.data.eggs[0].cover, egg.cover);

    const shot = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "resolve.png"), Buffer.from(shot.result.data, "base64"));
    console.log(`\n   截图：${join(WORK, "resolve.png")}`);
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}


main();
