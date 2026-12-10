import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8061;
const CDP_PORT = 9383;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-analytics-verify");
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

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
  cpSync(join(REPO, "data", "settings.json"), join(DATA, "settings.json"));

  const stamp = "2026-09-01T00:00:00+00:00";
  const songs = [1, 2, 3].map((n) => ({
    id: `s_${String(n).padStart(10, "0")}`,
    seq: n,
    name: `测试歌曲${n}`,
    singer: `歌手${n}`,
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
    JSON.stringify({ schema_version: 1, install_id: "analyticsverify", bootstrapped_at: stamp }),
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
  async goto(path, settle = 2500) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }
  async waitFor(expr, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.ev(expr)) return true;
      await sleep(150);
    }
    return false;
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
  await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await browser.send("Browser.grantPermissions", {
    origin: BASE,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false,
  });
  return { child, browser };
}

function readEvents() {
  const dir = join(DATA, "analytics");
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  const events = [];
  for (const file of files) {
    for (const line of readFileSync(join(dir, file), "utf-8").split("\n")) {
      if (line.trim()) events.push(JSON.parse(line));
    }
  }
  return events;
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
        SONGLIST_LOGIN_MAX_ATTEMPTS: "10000",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
  );

  let browserChild = null;
  try {
    await waitHttp(`${BASE}/api/health`);
    const key = readFileSync(join(DATA, "FIRST_BOOT_KEY.txt"), "utf-8")
      .split("\n").find((r) => r.includes("jz_")).split("：")[1].trim();

    const launched = await launchBrowser();
    browserChild = launched.child;
    const b = launched.browser;

    console.log("\n── 公网页埋点");
    await b.goto("/", 3200);
    await b.waitFor(`document.querySelectorAll('.song-row').length > 0`);
    await sleep(600);

    let events = readEvents();
    eq("打开歌单页记录一次 PV",
      events.filter((e) => e.kind === "view" && e.page === "songlist").length, 1);
    check("事件里带了 IP", Boolean(events[0]?.ip), JSON.stringify(events[0]));

    await b.goto("/", 3200);
    await sleep(600);
    events = readEvents();
    eq("再次打开再记一次 PV（同一 IP）",
      events.filter((e) => e.kind === "view" && e.page === "songlist").length, 2);

    console.log("\n── 介绍页埋点");
    check("初始不记介绍页", events.filter((e) => e.page === "intro").length === 0);
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '介绍页') { bs[i].click(); return; }
      }
    })()`);
    await sleep(900);
    events = readEvents();
    eq("按下箭头记一次介绍页 PV",
      events.filter((e) => e.kind === "view" && e.page === "intro").length, 1);

    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '返回歌单') { bs[i].click(); return; }
      }
    })()`);
    await sleep(700);
    events = readEvents();
    eq("返回歌单页要再记一次歌单页 PV",
      events.filter((e) => e.kind === "view" && e.page === "songlist").length, 3);
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].getAttribute('aria-label') === '介绍页') { bs[i].click(); return; }
      }
    })()`);
    await sleep(900);
    events = readEvents();
    eq("来回切换再记一次介绍页 PV",
      events.filter((e) => e.kind === "view" && e.page === "intro").length, 2);

    console.log("\n── 复制埋点");
    await b.goto("/", 3200);
    await b.waitFor(`document.querySelectorAll('.song-row').length > 0`);
    await sleep(500);
    await b.ev("(function(){ var r = document.querySelector('.song-row'); r && r.click(); })()");
    await sleep(900);

    console.log("   [剪贴板] " + await b.ev(`navigator.clipboard.readText().then(
      function(t){ return '读回: ' + t; },
      function(e){ return '读取失败: ' + e.name; }
    )`));
    console.log("   [提示] " + await b.ev(`(function(){
      var t = document.querySelector('[data-sonner-toast]');
      return t ? t.innerText.replace(/\\n/g,' ') : '(无提示)';
    })()`));

    events = readEvents();
    const manual = events.filter((e) => e.kind === "copy" && e.source === "manual");
    eq("点行复制记一次手动复制", manual.length, 1);
    eq("记录里带了歌曲 id 和名称",
      [manual[0]?.song_id?.startsWith("s_"), manual[0]?.song_name?.startsWith("测试歌曲")],
      [true, true]);

    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.includes('随机复制')) { bs[i].click(); return; }
      }
    })()`);
    await sleep(900);
    events = readEvents();
    eq("随机复制单独记 source=random",
      events.filter((e) => e.kind === "copy" && e.source === "random").length, 1);

    console.log("\n── 统计页权限");
    await b.goto("/login/", 1600);
    await b.ev("document.querySelector('input[type=password]').focus()");
    await b.send("Input.insertText", { text: key });
    await sleep(200);
    await b.ev("document.querySelector('button[type=submit]').click()");
    await sleep(2500);
    await b.waitFor("location.pathname.indexOf('/admin') === 0");

    const nav = await b.ev("document.body.innerText");
    check("System Admin 侧栏出现「数据统计」", nav.includes("数据统计"));

    await b.goto("/admin/analytics/", 3000);
    await b.waitFor(`document.body.innerText.includes('PV 浏览次数')`);
    await sleep(400);

    const cards = JSON.parse(await b.ev(`JSON.stringify((function(){
      var out = {};
      [].slice.call(document.querySelectorAll('main .grid > div')).forEach(function(card){
        var h = card.querySelector('h2');
        if (!h) return;
        var nums = [].slice.call(card.querySelectorAll('p.tabular-nums')).map(function(p){ return Number(p.textContent.trim()); });
        out[h.textContent.trim()] = nums;
      });
      return out;
    })())`));
    console.log("   [卡片] " + JSON.stringify(cards));

    eq("歌单页卡片 PV/UV", cards["歌单页"], [4, 1]);
    eq("介绍页卡片 PV/UV", cards["介绍页"], [2, 1]);

    const rows = JSON.parse(await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('tbody tr')).map(function(tr){
      var tds = tr.querySelectorAll('td');
      return {
        name: tds[1].textContent.trim(),
        manual: tds[3].textContent.trim(),
        random: tds[4].textContent.trim(),
        total: tds[5].textContent.trim()
      };
    }))`));
    console.log("   [排行] " + JSON.stringify(rows));
    check("Top 排行出现了复制的歌", rows.length >= 1, JSON.stringify(rows));
    check("手动与随机分列展示",
      rows.some((r) => Number(r.manual) >= 1) && rows.some((r) => Number(r.random) >= 1),
      JSON.stringify(rows));

    console.log("\n── 时间范围切换");
    for (const label of ["今天", "七天内", "三十天内", "累计"]) {
      const ok = await b.ev(`(function(){
        var bs = [].slice.call(document.querySelectorAll('button'));
        for (var i = 0; i < bs.length; i++) {
          if (bs[i].textContent.trim() === ${JSON.stringify(label)}) { bs[i].click(); return 'ok'; }
        }
        return 'not-found';
      })()`);
      await sleep(900);
      const summary = await b.ev(`(function(){
        var t = document.querySelector('main').innerText;
        var m = t.match(/共 (\\d+) 次复制/);
        var pv = [].slice.call(document.querySelectorAll('p.tabular-nums')).map(function(p){ return Number(p.textContent.trim()); });
        return JSON.stringify({ copy: m ? Number(m[1]) : null, pv: pv });
      })()`);
      const parsed = JSON.parse(summary);
      check(`切到「${label}」数据跟着变`, ok === "ok" && parsed.copy !== null && parsed.pv.length === 4, summary);
      console.log(`   [${label}] ${summary}`);
    }

    const activeRange = await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].className.indexOf('bg-brand-strong') >= 0) return bs[i].textContent.trim();
      }
      return null;
    })()`);
    eq("当前选中的范围有高亮", activeRange, "累计");

    const shot = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "analytics.png"), Buffer.from(shot.result.data, "base64"));
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}

main();
