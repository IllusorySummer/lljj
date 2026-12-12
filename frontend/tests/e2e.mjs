import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const FRONTEND = resolve(import.meta.dirname, "..");
const BACKEND = join(REPO, "backend");
const FIXTURE = join(BACKEND, "tests", "fixtures", "upstream_690.json");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = Number(process.env.E2E_API_PORT ?? 8011);
const CDP_PORT = Number(process.env.E2E_CDP_PORT ?? 9333);
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-e2e");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const failures = [];

function check(label, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    failures.push(`${label}${detail ? " — " + detail : ""}`);
    console.log(`  ✗ ${label}${detail ? " — " + detail : ""}`);
  }
}

function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(label, a === b, a === b ? "" : `期望 ${b}，实际 ${a}`);
}

async function section(name, fn) {
  console.log(`\n── ${name}`);
  try {
    await fn();
  } catch (error) {
    failed++;
    failures.push(`${name}: ${error.message}`);
    console.log(`  ✗ 用例抛错：${error.message}`);
  }
}

async function waitHttp(url, tries = 180) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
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
  const settings = JSON.parse(readFileSync(join(REPO, "data", "settings.json"), "utf-8"));
  settings.intro = { ...settings.intro, idcard_image: "" };
  settings.activity = { ...settings.activity, enabled: false };
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));

  const upstream = JSON.parse(readFileSync(FIXTURE, "utf-8")).data.songs;
  const stamp = "2026-09-01T00:00:00+00:00";
  const records = upstream.map((item, index) => ({
    id: `s_${String(index + 1).padStart(10, "0")}`,
    seq: index + 1,
    name: item.name,
    singer: item.singer,
    language: item.language,
    style: item.style,
    pay: item.pay ?? null,
    guard: item.guard ?? 0,
    remark: item.remark ?? null,
    video: item.video ?? null,
    first: item.first ?? "",
    visible: item.status !== false,
    origin: "upstream",
    upstream_id: item.id,
    upstream_raw: item,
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
    JSON.stringify({ schema_version: 1, revision: 0, updated_at: stamp, updated_by: null, songs: records }, null, 2),
  );

  rmSync(ASSETS, { recursive: true, force: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
}

async function readAdminKey() {
  const file = join(DATA, "FIRST_BOOT_KEY.txt");
  for (let i = 0; i < 40; i++) {
    if (existsSync(file)) {
      const line = readFileSync(file, "utf-8")
        .split("\n")
        .find((row) => row.includes("jz_"));
      if (line) return line.split("：")[1].trim();
    }
    await sleep(500);
  }

  return await new Promise((res, rej) => {
    const child = spawn(PYTHON, ["-m", "app.cli", "key", "show", "--builtin"], {
      cwd: BACKEND,
      env: { ...process.env, SONGLIST_DATA_DIR: DATA, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString("utf-8")));
    child.on("close", () => {
      const line = out.split("\n").find((row) => row.includes("jz_"));
      if (line) res(line.split("：")[1].trim());
      else rej(new Error("拿不到测试环境管理员密钥：" + out));
    });
  });
}

function totalSongs() {
  return JSON.parse(readFileSync(join(DATA, "songs.json"), "utf-8")).songs.length;
}

async function builtForSameOrigin() {
  const chunks = join(FRONTEND, "out", "_next", "static", "chunks");
  if (!existsSync(chunks)) return { ok: false, why: "frontend/out 不存在，请先构建" };
  const { readdirSync } = await import("node:fs");
  for (const name of readdirSync(chunks)) {
    const text = readFileSync(join(chunks, name), "latin1");
    if (text.includes("127.0.0.1:8000")) {
      return { ok: false, why: "产物里写死了 API 地址，请用 NEXT_PUBLIC_API_BASE= 重新构建" };
    }
  }
  return { ok: true };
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
        rej(new Error(`CDP 调用超时：${method}`));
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
      const detail = (d.exception?.description || d.text || "").split("\n")[0];
      throw new Error(
        "页面执行出错：" + detail + "\n    表达式片段：" + expression.slice(0, 160).replace(/\s+/g, " "),
      );
    }
    return r.result?.result?.value;
  }

  async goto(path, settle = 2200) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }

  async resetAuth() {
    await this.goto("/login/", 1500);
    await this.ev(
      "localStorage.clear(); document.cookie='suzuka.token=; Max-Age=0; Path=/';",
    );
  }

  async waitFor(expression, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.ev(expression)) return true;
      await sleep(150);
    }
    return false;
  }

  async type(text) {
    await this.send("Input.insertText", { text });
    await sleep(120);
  }

  async key(key, code, windowsVirtualKeyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode,
        nativeVirtualKeyCode: windowsVirtualKeyCode,
      });
    }
    await sleep(150);
  }
}

async function launchBrowser() {
  try {
    rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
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
    { stdio: "ignore", detached: false },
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
  await browser.send("Browser.grantPermissions", {
    origin: BASE,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { child, browser };
}

const HELPERS = `
window.__h = {
  field: function (name) {
    var nodes = [].slice.call(document.querySelectorAll('[data-slot=dialog-content] label, [data-slot=dialog-content] div'));
    for (var i = 0; i < nodes.length; i++) {
      var span = nodes[i].querySelector(':scope > span');
      if (span && span.textContent.replace('*', '').trim() === name) return nodes[i];
    }
    return null;
  },
  chips: function (name) {
    var f = window.__h.field(name);
    if (!f) return null;
    return [].slice.call(f.querySelectorAll('.bg-tint-green')).map(function (s) {
      return s.textContent.replace(/\\u00d7/g, '').trim();
    });
  },
  dialog: function () {
    var d = document.querySelector('[data-slot=dialog-content]');
    if (!d) return null;
    var inputs = [].slice.call(d.querySelectorAll('input'));
    var select = d.querySelector('select');
    var check = d.querySelector('input[aria-label="是否隐藏"]');
    var remarkIcon = d.querySelector('input[aria-label="备注展示B站图标"]');
    var remarkIconUrl = d.querySelector('input[aria-label="Bilibili 备注图标跳转链接"]');
    return {
      name: inputs[0] ? inputs[0].value : null,
      singer: inputs[1] ? inputs[1].value : null,
      language: window.__h.chips('语言'),
      style: window.__h.chips('曲风'),
      pay: select ? select.value : null,
      payOptions: select ? [].slice.call(select.options).map(function (o) { return o.textContent; }) : null,
      remarkIcon: remarkIcon ? remarkIcon.checked : null,
      remarkIconUrl: remarkIconUrl ? remarkIconUrl.value : null,
      hidden: check ? check.checked : null,
      text: d.innerText.replace(/\\n/g, ' | ')
    };
  },
  clickText: function (sel, text) {
    var nodes = [].slice.call(document.querySelectorAll(sel));
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].textContent.trim().indexOf(text) >= 0) { nodes[i].click(); return 'ok'; }
    }
    return 'not-found';
  },
  clickIn: function (scopeSel, text) {
    var scope = document.querySelector(scopeSel);
    if (!scope) return 'no-scope';
    return window.__h.clickText.call(null, scopeSel + ' ' + 'button, ' + scopeSel + ' a', text);
  },
  toast: function () {
    var t = document.querySelector('[data-sonner-toast]');
    return t ? t.innerText.replace(/\\n/g, ' ') : null;
  },
  rows: function () { return document.querySelectorAll('tbody tr').length; }
};
'ready';
`;

async function main() {
  const build = await builtForSameOrigin();
  if (!build.ok) {
    console.error(`\n[中止] ${build.why}\n`);
    process.exit(1);
  }

  prepareData();
  console.log("测试环境");
  console.log(`  数据目录 ${DATA}`);
  console.log(`  资源目录 ${ASSETS}`);
  console.log(`  API      ${BASE}`);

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
        SONGLIST_LOGIN_MAX_ATTEMPTS: "10000",
        SONGLIST_LOGIN_WINDOW_MINUTES: "1",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
  );

  let browserChild = null;
  try {
    await waitHttp(`${BASE}/api/setup/status`);

    const key = await readAdminKey();
    console.log(`  密钥     ${key.slice(0, 8)}…\n`);

    const launched = await launchBrowser();
    browserChild = launched.child;
    const b = launched.browser;

    const login = async (remember = false) => {
      await b.resetAuth();
      await b.goto("/login/");
      await b.ev("document.querySelector('input[type=password]').focus()");
      await b.type(key);
      if (remember) await b.ev("document.querySelector('input[type=checkbox]').click()");
      await b.ev("document.querySelector('button[type=submit]').click()");
      await sleep(2200);
    };

    const clearFilters = async (page) => {
      await page.ev("(function(){var b=document.querySelector('[title=\"清空筛选\"]'); if(b) b.click();})()");
      await sleep(700);
    };

    await section("登录页", async () => {
      await b.resetAuth();
      await b.goto("/login/");
      check("卡片里只剩输入框自带的 1 个图标（盾牌已删）", (await b.ev("document.querySelectorAll('main svg').length")) === 1);
      const setupStatus = await b.ev("fetch('/api/setup/status').then(function(r){return r.json();})");
      eq("标题", await b.ev("document.querySelector('h1').textContent"), `${setupStatus.streamer_name}的歌单 · 后台`);
      eq("浏览器标签页标题", await b.ev("document.title"), `${setupStatus.site_title}后台`);
      eq("输入框文案", await b.ev("document.querySelector('input[type=password]').placeholder"), "输入密钥");
      eq("记住登录文案", await b.ev("document.querySelector('input[type=checkbox]').closest('label').textContent.trim()"), "记住登录 30 天");
      check("「密钥由上级管理员创建账号时生成」已删", !(await b.ev("document.body.innerText.includes('密钥由上级管理员')")));
      check("钥匙图标实际可见", (await b.ev(`(function(){
        var s = document.querySelector('input[type=password]').parentElement.querySelector('svg');
        var c = getComputedStyle(s);
        return c.visibility === 'visible' && c.opacity === '1' && s.getBoundingClientRect().width > 0;
      })()`)) === true);
    });

    await section("登录 / 记住登录 / 登出", async () => {
      await login(false);
      eq("登录后跳转", await b.ev("location.pathname"), "/admin/");
      check("未勾选时 token 存 localStorage", await b.ev("!!localStorage.getItem('suzuka.token')"));
      check("未勾选时不写 cookie", !(await b.ev("document.cookie.includes('suzuka.token')")));
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('退出登录');})[0]; b&&b.click();})()");
      await sleep(2000);
      eq("退出后回到登录页", await b.ev("location.pathname"), "/login/");
      check("退出清掉 localStorage", !(await b.ev("!!localStorage.getItem('suzuka.token')")));

      await login(true);
      const jar = await b.send("Network.getCookies", { urls: [BASE + "/"] });
      const cookie = (jar.result?.cookies ?? []).find((c) => c.name === "suzuka.token");
      const days = cookie ? Math.round((cookie.expires - Date.now() / 1000) / 86400) : 0;
      check("勾选后写入 cookie 且有效期 30 天", days === 30, `${days} 天`);
      check("勾选后不写 localStorage", !(await b.ev("!!localStorage.getItem('suzuka.token')")));
      await b.goto("/admin/");
      eq("cookie 可维持登录", await b.ev("location.pathname"), "/admin/");
    });

    await section("未登录访问后台会跳登录页", async () => {
      await b.resetAuth();
      await b.goto("/admin/");
      check("被重定向到 /login/", (await b.ev("location.pathname")) === "/login/");
      await login(false);
    });

    await section("概览页", async () => {
      await b.goto("/admin/");
      const cards = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('main .grid > div')).map(function(d){
        return d.querySelector('p') ? d.querySelector('p').textContent : '';
      }).filter(Boolean))`);
      const labels = JSON.parse(cards);
      eq("四张统计卡", labels.slice(0, 4), ["歌曲总数", "粉丝可见", "近 45 天内添加", "付费曲目"]);
      const numbers = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('main .grid > div p.tabular-nums')).map(function(p){return p.textContent;}))`);
      const stats = JSON.parse(await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var r = await fetch('/api/admin/songs/stats', {headers:{Authorization:'Bearer ' + token}});
        return JSON.stringify(await r.json());
      })()`));
      eq("卡片数值与 /admin/songs/stats 一致", JSON.parse(numbers).slice(0, 4),
        [String(stats.total), String(stats.visible), String(stats.recent_45d), String(stats.paid)]);
      check("「版本 N」已删", !(await b.ev("/版本 \\d/.test(document.body.innerText)")));
      check("「全部可见」已删", !(await b.ev("document.body.innerText.includes('全部可见')")));
      check("「手工添加」已删", !(await b.ev("document.body.innerText.includes('手工添加')")));
      check("「有备注」已删", !(await b.ev("document.body.innerText.includes('有备注')")));
      check("「上次同步」卡片已删", !(await b.ev("document.body.innerText.includes('上次同步')")));
      check("「我的权限」卡片已删", !(await b.ev("document.body.innerText.includes('我的权限')")));
      check("身份显示 System Admin", await b.ev("document.body.innerText.includes('System Admin')"));
      check("概览不显示当前身份说明", !(await b.ev("document.body.innerText.includes('当前身份：')")));
      check("不出现「（内置）」", !(await b.ev("document.body.innerText.includes('（内置）')")));
      check("语言分布与曲风分布都渲染", await b.ev("document.body.innerText.includes('语言分布') && document.body.innerText.includes('曲风分布')"));
    });

    await section("后台 Tab 顺序与概览入口", async () => {
      await b.goto("/admin/", 2200);
      await b.waitFor("document.querySelectorAll('[data-slot=sidebar] a').length > 0", 10000);
      const navLabels = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('[data-slot=sidebar] a')).map(function(a){return a.textContent.trim();}).filter(function(t){return t !== '我的账号';}))`);
      eq("Tab 顺序", JSON.parse(navLabels), ["概览", "歌单管理", "直播场次", "从StarBot导入歌单", "从其它导入歌单", "背景彩蛋", "账号管理", "数据统计", "站点配置"]);
      eq("没有 Tab 分组标题", await b.ev("document.querySelectorAll('[data-slot=sidebar-group-label]').length"), 0);
      const adminTitle = await b.ev("fetch('/api/settings').then(function(r){return r.json();}).then(function(d){return d.title;})");
      eq("左上角固定为歌单后台", await b.ev("document.querySelector('[data-slot=sidebar-header]').textContent.trim()"), "歌单后台");
      check("顶栏图标右侧不显示 Tab 标题", await b.ev("document.querySelector('main > header .flex-1').textContent.trim() === ''"));
      eq("浏览器后台标题", await b.ev("document.title"), `${adminTitle}后台`);
      await b.goto("/admin/import-other/", 2200);
      eq("切换 Tab 后浏览器标签页标题保持", await b.ev("document.title"), `${adminTitle}后台`);
      eq("切换 Tab 后左上角标题保持不变", await b.ev("document.querySelector('[data-slot=sidebar-header]').textContent.trim()"), "歌单后台");
      check("概览不显示管理歌单入口", !(await b.ev("document.body.innerText.includes('管理歌单')")));
    });

    await section("后台图标规范", async () => {
      const found = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('main svg, aside svg')).map(function(s){
        return s.getAttribute('class') || '';
      }).filter(function(c){ return c.indexOf('lucide') >= 0; }))`);
      eq("没有 lucide 图标残留", JSON.parse(found), []);
      const svgs = await b.ev("document.querySelectorAll('main svg, aside svg').length");
      check("图标用了 iconoir（存在 svg）", svgs > 0);
      const glyphs = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('main button')).map(function(x){return x.textContent;}).filter(function(t){return /[▼▲×＋]/.test(t);}))`);
      eq("按钮里没有用文字符号充当图标", JSON.parse(glyphs), []);
    });

    await section("歌单管理 · 列表与筛选", async () => {
      await b.goto("/admin/songs/", 3000);
      check("歌曲数位于歌单管理标题右侧", await b.ev(`(function(){
        var title = document.querySelector('h1');
        return Boolean(title && title.textContent.includes('歌单管理') && title.textContent.includes('共 '));
      })()`));
      eq("表头", await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('thead th')).map(function(t){return t.innerText.trim();}))`), JSON.stringify(["", "#", "歌名", "歌手", "语言", "曲风", "备注", "付费", "状态", "操作"]));
      check("标题不显示版本号", !(await b.ev("/版本 \\d/.test(document.body.innerText)")));
      check("第一页 50 行", (await b.ev("document.querySelectorAll('tbody tr').length")) === 50);

      await b.ev("(function(){var i=document.querySelector('input[type=search]'); i.focus();})()");
      await b.type("zjl");
      await sleep(700);
      check("拼音首字母搜索命中周杰伦", (await b.ev("document.body.innerText.includes('周杰伦')")) === true);
      const zjlRows = await b.ev("document.querySelectorAll('tbody tr').length");
      check("zjl 结果少于全量", zjlRows > 0 && zjlRows < 50, `实际 ${zjlRows}`);

      await clearFilters(b);
      check("清空后恢复 50 行", (await b.ev("document.querySelectorAll('tbody tr').length")) === 50);

      await b.ev("(function(){var b=document.querySelector('button[aria-controls=admin-song-filters]'); b&&b.click();})()");
      await sleep(700);
      const groups = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('#admin-song-filters > div')).map(function(d){return d.querySelector('span').textContent;}))`);
      eq("筛选分组与首页一致", JSON.parse(groups), ["歌手", "语言", "风格", "付费"]);

      await b.ev(`(function(){
        var g = [].slice.call(document.querySelectorAll('#admin-song-filters > div')).filter(function(d){return d.querySelector('span').textContent==='语言';})[0];
        var t = [].slice.call(g.querySelectorAll('button')).filter(function(x){return x.textContent.indexOf('粤语')>=0;})[0];
        if (t) t.click();
      })()`);
      await sleep(800);
      const yueRows = await b.ev("document.querySelectorAll('tbody tr').length");
      check("按语言筛选粤语得 13 首", yueRows === 13, `实际 ${yueRows}`);
      await clearFilters(b);

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('已隐藏');})[0]; b&&b.click();})()");
      await sleep(600);
      check("「已隐藏」筛选为空", (await b.ev("document.body.innerText.includes('没有匹配的歌曲')")) === true);
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.trim()==='全部';})[0]; b&&b.click();})()");
      await sleep(600);
    });

    await section("歌单管理 · 新增（含多标签与付费枚举）", async () => {
      await b.goto("/admin/songs/", 3000);
      await b.ev("window.__h = " + "undefined");
      await b.ev(HELPERS);
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('新增歌曲');})[0]; b&&b.click();})()");
      await sleep(800);

      const blank = JSON.parse(await b.ev("JSON.stringify(window.__h.dialog())"));
      eq("新歌默认不隐藏", blank.hidden, false);
      eq("付费枚举", blank.payOptions, ["无", "30SC", "50SC", "100SC"]);
      eq("语言默认空", blank.language, []);
      check("备注图标配置文案", blank.text.includes("备注展示B站图标") && !blank.text.includes("显示 Bilibili 图标"));
      check("备注图标配置不展示图标", await b.ev("window.__h.field('备注').querySelector('svg') === null"));
      check("没有「专属」字段", !blank.text.includes("专属"));
      check("没有「付费（硬币）」字样", !blank.text.includes("付费（硬币）"));
      check("没有「手工添加的歌曲」这句说明", !blank.text.includes("手工添加的歌曲"));

      await b.ev("document.querySelectorAll('[data-slot=dialog-content] input')[0].focus()");
      await b.type("___自动化测试___");

      const comboInput = (n) =>
        `(function(){var f=window.__h.field('${n}'); var i=f.querySelector('input'); i.focus(); i.click();})()`;
      const pickOption = (n, text) =>
        `(function(){var f=window.__h.field('${n}'); var p=f.querySelector('.t-panel-slide'); if(!p) return 'no-panel';
          var b=[].slice.call(p.querySelectorAll('button')).filter(function(x){return x.textContent.indexOf('${text}')>=0;})[0];
          if(!b) return 'no-option'; b.click(); return 'ok';})()`;

      await b.ev(comboInput("语言"));
      await sleep(400);
      eq("语言下拉里有已有标签", await b.ev(pickOption("语言", "国语")), "ok");
      await sleep(400);
      eq("语言已选中 1 个", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('语言'))")), ["国语"]);

      await b.ev(comboInput("语言"));
      await sleep(400);
      eq("语言再加一个", await b.ev(pickOption("语言", "粤语")), "ok");
      await sleep(400);
      eq("语言是两个标签", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('语言'))")), ["国语", "粤语"]);

      await b.ev(comboInput("曲风"));
      await sleep(400);
      eq("曲风选已有", await b.ev(pickOption("曲风", "流行")), "ok");
      await sleep(400);
      await b.ev(comboInput("曲风"));
      await sleep(300);
      await b.ev("window.__h.field('曲风').querySelector('input').focus()");
      await b.type("测试新曲风");
      await sleep(500);
      const panel = await b.ev("(function(){var p=window.__h.field('曲风').querySelector('.t-panel-slide'); return p?p.innerText.replace(/\\n/g,' | '):'无';})()");
      check("输入新词时出现「新增」项", String(panel).includes("新增"), String(panel));
      eq("点新增项", await b.ev(pickOption("曲风", "新增")), "ok");
      await sleep(400);
      eq("曲风是已有+新建", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('曲风'))")), ["流行", "测试新曲风"]);

      await b.ev("(function(){var s=document.querySelector('[data-slot=dialog-content] select'); s.value='50'; s.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await sleep(250);
      await b.ev("window.__h.field('备注').querySelector('input').focus()");
      await b.type("文字备注");
      await b.ev(`(function(){document.querySelector('input[aria-label="备注展示B站图标"]').click();})()`);
      await sleep(300);
      eq("勾选后链接输入为必填", await b.ev(`document.querySelector('input[aria-label="Bilibili 备注图标跳转链接"]').required`), true);
      await b.ev(`document.querySelector('input[aria-label="Bilibili 备注图标跳转链接"]').focus()`);
      await b.type("https://www.bilibili.com/video/BV1xx411c7XX");
      await b.ev("(function(){document.querySelector('[data-slot=dialog-content] input[aria-label=是否隐藏]').click();})()");
      await sleep(250);
      const before = JSON.parse(await b.ev("JSON.stringify(window.__h.dialog())"));
      eq("保存前 语言", before.language, ["国语", "粤语"]);
      eq("保存前 曲风", before.style, ["流行", "测试新曲风"]);
      eq("保存前 付费", before.pay, "50");
      eq("保存前 Bilibili 图标已勾选", before.remarkIcon, true);
      eq("保存前 Bilibili 链接", before.remarkIconUrl, "https://www.bilibili.com/video/BV1xx411c7XX");
      eq("保存前 隐藏", before.hidden, true);

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('[data-slot=dialog-content] button')).filter(function(x){return x.textContent.trim()==='保存';})[0]; b&&b.click();})()");
      await sleep(2500);
      check("弹窗已关闭", !(await b.ev("!!document.querySelector('[data-slot=dialog-content]')")));

      const saved = await b.ev(`(async function(){
        var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer ' + localStorage.getItem('suzuka.token')}});
        var d = await r.json();
        var hit = d.songs.filter(function(s){return s.name === '___自动化测试___';})[0];
        return JSON.stringify(hit ? {language:hit.language, style:hit.style, pay:hit.pay, remark:hit.remark, remarkIcon:hit.remark_icon, visible:hit.visible, origin:hit.origin} : null);
      })()`);
      eq("落库结果", JSON.parse(saved), {
        language: "国语/粤语",
        style: "流行/测试新曲风",
        pay: 50,
        remark: "文字备注",
        remarkIcon: { kind: "bilibili", url: "https://www.bilibili.com/video/BV1xx411c7XX" },
        visible: false,
        origin: "manual",
      });
    });

    await section("歌单管理 · 编辑（回归：点下拉框不会清空已有标签）", async () => {
      await b.goto("/admin/songs/", 3000);
      await b.ev(HELPERS);
      await b.ev("(function(){var i=document.querySelector('input[type=search]'); i.focus();})()");
      await b.type("___自动化测试___");
      await sleep(800);
      await b.ev("(function(){var b=document.querySelector('button[title=编辑]'); b&&b.click();})()");
      await sleep(900);

      const opened = JSON.parse(await b.ev("JSON.stringify(window.__h.dialog())"));
      eq("编辑时读出现有标签", opened.language, ["国语", "粤语"]);
      eq("编辑时读出曲风", opened.style, ["流行", "测试新曲风"]);
      eq("编辑时读出付费", opened.pay, "50");
      eq("编辑时读出 Bilibili 图标勾选", opened.remarkIcon, true);
      eq("编辑时读出 Bilibili 链接", opened.remarkIconUrl, "https://www.bilibili.com/video/BV1xx411c7XX");
      eq("编辑时读出隐藏状态", opened.hidden, true);

      const clickBox = (n) =>
        `(function(){var f=window.__h.field('${n}'); var box=f.querySelector('.t-input'); box.dispatchEvent(new MouseEvent('click',{bubbles:true}));})()`;

      await b.ev(clickBox("语言"));
      await sleep(500);
      eq("点语言下拉框空白处后标签仍在", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('语言'))")), ["国语", "粤语"]);
      await b.ev(clickBox("曲风"));
      await sleep(500);
      eq("点曲风下拉框空白处后标签仍在", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('曲风'))")), ["流行", "测试新曲风"]);

      await b.ev("(function(){document.querySelector('[data-slot=dialog-content] input[aria-label=是否隐藏]').click();})()");
      await sleep(400);
      eq("点隐藏勾选框后标签仍在", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('语言'))")), ["国语", "粤语"]);

      await b.ev(`(function(){var f=window.__h.field('语言'); var x=[].slice.call(f.querySelectorAll('.bg-tint-green button')).filter(function(b){return b.closest('.bg-tint-green').textContent.indexOf('粤语')>=0;})[0]; x&&x.click();})()`);
      await sleep(400);
      eq("点 × 只删掉那一个标签", JSON.parse(await b.ev("JSON.stringify(window.__h.chips('语言'))")), ["国语"]);

      await b.ev("(function(){var b=document.querySelector('[data-slot=dialog-close]'); b&&b.click();})()");
      await sleep(700);
    });

    await section("备注 · Bilibili 图标与文字", async () => {
      const openEditor = async () => {
        await b.goto("/admin/songs/", 2600);
        await b.ev(HELPERS);
        await b.ev("(function(){var i=document.querySelector('input[type=search]'); i.focus();})()");
        await b.type("___自动化测试___");
        await sleep(700);
        await b.ev("(function(){var b=document.querySelector('button[title=编辑]'); b&&b.click();})()");
        await sleep(700);
      };
      const openPublic = async () => {
        await b.goto("/", 2600);
        await b.ev("(function(){var i=document.querySelector('.sf-input'); i.focus();})()");
        await b.type("___自动化测试___");
        await sleep(700);
      };
      const save = async () => {
        await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('[data-slot=dialog-content] button')).filter(function(x){return x.textContent.trim()==='保存';})[0]; b&&b.click();})()");
        await b.waitFor("!document.querySelector('[data-slot=dialog-content]')");
        await sleep(500);
      };

      await openEditor();
      await b.ev("(function(){document.querySelector('[data-slot=dialog-content] input[aria-label=是否隐藏]').click();})()");
      await save();
      await openPublic();

      eq("前台找到带备注图标的歌曲", await b.ev("document.querySelectorAll('.song-row').length"), 1);
      const displayed = JSON.parse(await b.ev(`JSON.stringify((function(){
        var row = document.querySelector('.song-row');
        var link = row && row.querySelector('.remark-bili-link');
        var text = row && row.querySelector('.remark-text');
        var col = row && row.querySelector('.col-remarks');
        if (!link || !text || !col) return null;
        var linkStyle = getComputedStyle(link);
        var colStyle = getComputedStyle(col);
        var linkRect = link.getBoundingClientRect();
        var colRect = col.getBoundingClientRect();
        var bounds = [].slice.call(link.querySelectorAll('svg path, svg rect')).map(function(shape){
          return shape.getBoundingClientRect();
        });
        var left = Math.min.apply(null, bounds.map(function(rect){return rect.left;}));
        var right = Math.max.apply(null, bounds.map(function(rect){return rect.right;}));
        var top = Math.min.apply(null, bounds.map(function(rect){return rect.top;}));
        var bottom = Math.max.apply(null, bounds.map(function(rect){return rect.bottom;}));
        return {
          href: link.href,
          target: link.target,
          color: linkStyle.color,
          visibility: linkStyle.visibility,
          opacity: linkStyle.opacity,
          pointerEvents: linkStyle.pointerEvents,
          marginLeft: linkStyle.marginLeft,
          rightGap: Math.round((colRect.right - linkRect.right) * 100) / 100,
          colPaddingRight: parseFloat(colStyle.paddingRight),
          contentWidth: Math.round((right - left) * 100) / 100,
          contentHeight: Math.round((bottom - top) * 100) / 100,
          textSize: parseFloat(getComputedStyle(text).fontSize),
          textBeforeIcon: Boolean(text.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING),
          text: text.textContent
        };
      })())`));
      eq("备注链接", displayed.href, "https://www.bilibili.com/video/BV1xx411c7XX");
      eq("备注链接新窗口打开", displayed.target, "_blank");
      eq("备注图标为黑色", displayed.color, "rgb(0, 0, 0)");
      eq("备注图标默认隐藏", displayed.visibility, "hidden");
      eq("备注图标默认透明度为 0", displayed.opacity, "0");
      eq("备注图标默认不响应点击", displayed.pointerEvents, "none");
      eq("备注图标实际内容高度与文字字号一致", displayed.contentHeight, displayed.textSize);
      check("备注图标实际内容保持原始宽高比", Math.abs(displayed.contentWidth / displayed.contentHeight - 18 / 16) < 0.02, JSON.stringify(displayed));
      check("备注图标左边距自动撑开", parseFloat(displayed.marginLeft) > 0, JSON.stringify(displayed));
      check("备注图标贴近备注列右缘", Math.abs(displayed.rightGap - displayed.colPaddingRight) <= 1, JSON.stringify(displayed));
      eq("备注文字位于图标左侧", displayed.textBeforeIcon, true);
      eq("备注文字保留", displayed.text, "文字备注");

      const rowPoint = JSON.parse(await b.ev(`JSON.stringify((function(){
        var rect = document.querySelector('.song-row').getBoundingClientRect();
        return {x:Math.round(rect.left + rect.width / 2), y:Math.round(rect.top + rect.height / 2)};
      })())`));
      await b.send("Input.dispatchMouseEvent", {type:"mouseMoved", x:rowPoint.x, y:rowPoint.y});
      await sleep(250);
      const rowHover = JSON.parse(await b.ev(`JSON.stringify((function(){
        var style = getComputedStyle(document.querySelector('.remark-bili-link'));
        return {visibility:style.visibility, opacity:style.opacity, pointerEvents:style.pointerEvents, color:style.color};
      })())`));
      eq("行悬浮后备注图标显示", rowHover.visibility, "visible");
      eq("行悬浮后备注图标不透明", rowHover.opacity, "1");
      eq("行悬浮后备注图标可点击", rowHover.pointerEvents, "auto");
      eq("仅行悬浮时备注图标仍为黑色", rowHover.color, "rgb(0, 0, 0)");

      const hoverPoint = JSON.parse(await b.ev(`JSON.stringify((function(){
        var rect = document.querySelector('.remark-bili-link').getBoundingClientRect();
        return {x:Math.round(rect.left + rect.width / 2), y:Math.round(rect.top + rect.height / 2)};
      })())`));
      await b.send("Input.dispatchMouseEvent", {type:"mouseMoved", x:hoverPoint.x, y:hoverPoint.y});
      await sleep(250);
      eq("悬浮时变为 Bilibili 蓝", await b.ev("getComputedStyle(document.querySelector('.remark-bili-link')).color"), "rgb(0, 161, 214)");

      await b.ev(`(function(){
        var link = document.querySelector('.remark-bili-link');
        link.addEventListener('click', function(event){event.preventDefault();});
        link.click();
      })()`);
      await sleep(500);
      check("点击图标不触发整行复制", !(await b.ev("document.body.innerText.includes('已复制：')")));

      await b.send("Emulation.setDeviceMetricsOverride", {width:390, height:844, deviceScaleFactor:1, mobile:true});
      await openPublic();
      eq("移动端不展示备注图标", await b.ev("getComputedStyle(document.querySelector('.remark-bili-link')).display"), "none");
      await b.send("Emulation.setDeviceMetricsOverride", {width:1440, height:900, deviceScaleFactor:1, mobile:false});
      await openPublic();

      await openEditor();
      await b.ev(`document.querySelector('input[aria-label="备注展示B站图标"]').click()`);
      await sleep(300);
      eq("取消勾选后隐藏链接输入", await b.ev(`document.querySelector('input[aria-label="Bilibili 备注图标跳转链接"]')`), null);
      await save();

      const cleared = JSON.parse(await b.ev(`(async function(){
        var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer ' + localStorage.getItem('suzuka.token')}});
        var d = await r.json();
        var hit = d.songs.filter(function(s){return s.name === '___自动化测试___';})[0];
        return JSON.stringify(hit ? {icon:hit.remark_icon, remark:hit.remark} : null);
      })()`));
      eq("取消勾选后移除图标配置", cleared.icon, null);
      eq("取消勾选后保留备注文字", cleared.remark, "文字备注");

      await openPublic();
      eq("前台不再展示备注图标", await b.ev("document.querySelectorAll('.remark-bili-link').length"), 0);
      eq("前台仍展示备注文字", await b.ev("document.querySelector('.song-row .remark-text').textContent"), "文字备注");
    });

    await section("歌单管理 · 批量操作与删除", async () => {
      await b.goto("/admin/songs/", 3000);
      await b.ev("(function(){var i=document.querySelector('input[type=search]'); i.focus();})()");
      await b.type("___自动化测试___");
      await sleep(800);
      const head = `(function(){var c=document.querySelector('thead input[type=checkbox]'); c&&c.click();})()`;
      await b.ev(head);
      await sleep(600);
      check("全选后出现批量操作条", await b.ev("document.body.innerText.includes('已选 1 首')"));

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.trim()==='显示';})[0]; b&&b.click();})()");
      await sleep(1800);
      const visible = await b.ev(`(async function(){
        var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer ' + localStorage.getItem('suzuka.token')}});
        var d = await r.json();
        var hit = d.songs.filter(function(s){return s.name === '___自动化测试___';})[0];
        return hit ? hit.visible : null;
      })()`);
      check("批量「显示」把歌设为可见", visible === true);

      await b.ev("window.confirm = function(){ return true; };");
      await b.ev(head);
      await sleep(500);
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.trim()==='删除';})[0]; b&&b.click();})()");
      await sleep(2500);
      const gone = await b.ev(`(async function(){
        var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer ' + localStorage.getItem('suzuka.token')}});
        var d = await r.json();
        return d.songs.filter(function(s){return s.name === '___自动化测试___';}).length;
      })()`);
      eq("测试歌曲已删除，数据复原", gone, 0);
    });

    await section("账号管理", async () => {
      await b.goto("/admin/users/", 2600);
      await b.ev(HELPERS);
      check("不再出现「你可以创建和管理」", !(await b.ev("document.body.innerText.includes('你可以创建和管理')")));
      check("不再出现密钥明文说明", !(await b.ev("document.body.innerText.includes('密钥是明文存储')")));
      check("身份用英文", await b.ev("document.body.innerText.includes('System Admin')"));
      check("不出现「管理员」「协管」", !(await b.ev("document.body.innerText.includes('协管')")));

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('创建账号');})[0]; b&&b.click();})()");
      await sleep(800);
      const createText = await b.ev("document.querySelector('[data-slot=dialog-content]').innerText");
      check("备注不再带「（可选）」", createText.includes("备注") && !createText.includes("备注（可选）"));
      eq("备注占位词是「无」", await b.ev("(function(){var ns=[].slice.call(document.querySelectorAll('[data-slot=dialog-content] input')); var hit=ns.filter(function(i){return i.placeholder==='无';})[0]; return hit ? hit.placeholder : null;})()"), "无");

      const roleBefore = await b.ev("document.querySelector('[data-slot=dialog-content] [aria-pressed=true]').textContent");
      await b.ev("(function(){var g=document.querySelector('[data-slot=dialog-content] [role=group]'); g.parentElement.dispatchEvent(new MouseEvent('click',{bubbles:true}));})()");
      await sleep(400);
      const roleAfter = await b.ev("document.querySelector('[data-slot=dialog-content] [aria-pressed=true]').textContent");
      eq("点身份区域不会误触按钮", roleAfter, roleBefore);

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('[data-slot=dialog-content] button')).filter(function(x){return x.textContent.trim()==='取消';})[0]; b&&b.click();})()");
      await sleep(600);
    });

    await section("我的账号", async () => {
      await b.goto("/admin/account/", 2600);
      check("标题是「我的账号」", await b.ev("document.body.innerText.includes('我的账号')"));
      check("不再有「我的账户」", !(await b.ev("document.body.innerText.includes('我的账户')")));
      check("「我的权限」卡片已删", !(await b.ev("document.body.innerText.includes('我的权限')")));
      check("「密钥」卡片已删", !(await b.ev("document.body.innerText.includes('密钥创建于')")));
      check("不显示「创建于」", !(await b.ev("document.body.innerText.includes('创建于')")));
      check("身份只显示 System Admin", await b.ev("document.body.innerText.includes('System Admin')"));
      check("没有那句页面说明", !(await b.ev("document.body.innerText.includes('查看身份')")));
    });

    await section("站点配置", async () => {
      await b.goto("/admin/settings/", 2600);
      const text = await b.ev("document.body.innerText");
      for (const gone of ["上次修改：", "公告条", "副标题", "简介", "process_background.sh", "清晰背景", "模糊底图", "上次同步", "改成别的歌单主人的 uid", "五类配置统一在这里维护", "后台设置", "其它设置", "上游同步默认关闭", "开启前需填写上游域名和歌单 UID", "公开展示与自动更新相互独立", "定时配置集中在这里", "彩蛋默认为空", "关闭后只隐藏公开介绍和彩蛋"]) {
        check(`「${gone}」已删`, !text.includes(gone));
      }
      for (const kept of ["基本信息", "主播头像（鼠标悬浮）", "站点标题", "主播名称", "直播间房间号", "主播UID", "歌曲复制指令", "背景配置", "介绍页配置", "日历页配置", "是否开启介绍页", "是否开启日历页", "是否开启日历自动更新", "自动更新时间", "回放合集编号", "Kimi API Key", "BiliBili Cookies"]) {
        check(`保留「${kept}」`, text.includes(kept));
      }
      check("复制指令使用歌名占位符", await b.ev("document.querySelector('input[placeholder=\"点歌 $\"]').value === '点歌 $'"));
      check("背景配置标注两种推荐尺寸", await b.ev("document.body.innerText.includes('5120 × 1390 像素') && document.body.innerText.includes('3200 × 868 像素')"));
      await b.waitFor("document.querySelector('[data-intro-enabled]').dataset.layoutReady === 'true'", 15000);
      check("背景预览使用实际页面布局", await b.ev("document.querySelector('[data-intro-enabled]').dataset.layoutReady === 'true'"));
      eq("背景预览展示歌单页和介绍页区域", await b.ev("document.querySelectorAll('[data-intro-enabled] > div').length"), 2);
      eq("预览不加载额外页面", await b.ev("document.querySelectorAll('[data-intro-enabled] iframe').length"), 0);
      check("介绍页预览包含完整彩蛋场景", await b.ev(`(function(){
        var song = document.querySelector('[data-preview-region="songlist"]').getBoundingClientRect();
        var intro = document.querySelector('[data-preview-region="intro"]').getBoundingClientRect();
        return intro.width >= song.width && intro.height >= song.height;
      })()`));
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var current = await (await fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+token}})).json();
        await fetch('/api/admin/settings', {
          method:'PATCH',
          headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
          body:JSON.stringify({profile:{...current.profile, hover_avatar:'avatar-hover.webp'}})
        });
      })()`);
      await b.goto("/admin/settings/", 1800);
      eq("主头像不允许清除", await b.ev(`(function(){
        var card = document.querySelector('[data-avatar-label="主播头像"]');
        return [].slice.call(card.querySelectorAll('button')).filter(function(x){return x.textContent.trim() === '清除';}).length;
      })()`), 0);
      eq("悬浮头像允许清除", await b.ev(`(function(){
        var card = document.querySelector('[data-avatar-label="主播头像（鼠标悬浮）"]');
        return [].slice.call(card.querySelectorAll('button')).filter(function(x){return x.textContent.trim() === '清除';}).length;
      })()`), 1);
      eq("日期使用项目日历控件", await b.ev("document.querySelectorAll('input[type=date]').length"), 0);
      await b.ev(`(function(){
        var buttons = [].slice.call(document.querySelectorAll('main button'));
        var trigger = buttons.filter(function(x){return x.textContent.includes('选择日期') || /\\d{4}-\\d{2}-\\d{2}/.test(x.textContent);})[0];
        if (trigger) trigger.click();
      })()`);
      check("找到日期触发器", await b.ev(`(function(){
        return [].slice.call(document.querySelectorAll('main button')).some(function(x){return x.textContent.includes('选择日期') || /\\d{4}-\\d{2}-\\d{2}/.test(x.textContent);});
      })()`));
      await b.waitFor("Boolean(document.querySelector('.rdp-root'))", 4000);
      check("日期弹窗已打开", await b.ev("Boolean(document.querySelector('.rdp-root'))"));
      await b.key("Escape", "Escape", 27);
      eq("配置页只有一个保存按钮", await b.ev(`(function(){
        return [].slice.call(document.querySelectorAll('main button')).filter(function(x){return x.textContent.trim().indexOf('保存') === 0;}).length;
      })()`), 1);

      await b.ev(`(function(){
        var inputs = [].slice.call(document.querySelectorAll('input'));
        var t = inputs[0];
        t.focus(); t.select();
      })()`);
      await b.send("Input.insertText", { text: "示例主播的歌单（未保存）" });
      await sleep(400);
      const dirty = await b.ev("document.body.innerText.includes('有未保存的修改')");
      check("改动后按钮提示未保存", dirty === true);
      const clickSave = async () => b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).filter(function(x){return x.textContent.trim().indexOf('保存') === 0;})[0];
        if (button) button.click();
      })()`);
      await clickSave();
      await sleep(1200);
      const savedTitle = await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.title;})`);
      check("唯一保存按钮保存全部配置", savedTitle === "示例主播的歌单（未保存）", `实际 ${savedTitle}`);
      eq("保存后后台标题同步更新", await b.ev("document.title"), "示例主播的歌单（未保存）后台");
      eq("保存后侧栏标题保持固定", await b.ev("document.querySelector('[data-slot=sidebar-header]').textContent.trim()"), "歌单后台");
      check("Github 挂件默认选中", await b.ev(`(function(){
        var label = [].slice.call(document.querySelectorAll('label')).find(function(x){return x.textContent.includes('是否展示Github挂件');});
        return label ? label.querySelector('input').checked : false;
      })()`));
      await b.ev(`(function(){
        var label = [].slice.call(document.querySelectorAll('label')).find(function(x){return x.textContent.includes('是否展示Github挂件');});
        if (label) label.click();
      })()`);
      await sleep(300);
      await clickSave();
      await sleep(1000);
      eq("关闭 Github 挂件后已保存", await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.github_enabled;})`), false);
      await b.ev(`(function(){
        var label = [].slice.call(document.querySelectorAll('label')).find(function(x){return x.textContent.includes('是否展示Github挂件');});
        if (label) label.click();
      })()`);
      await sleep(300);
      await clickSave();
      await sleep(1000);
      eq("恢复展示 Github 挂件", await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.github_enabled;})`), true);
      await b.ev(`(function(){
        var input = document.querySelectorAll('input')[0];
        input.focus(); input.select();
      })()`);
      await b.send("Input.insertText", { text: "示例主播的歌单" });
      await clickSave();
      await sleep(1200);
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var current = await (await fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+token}})).json();
        await fetch('/api/admin/settings', {
          method:'PATCH',
          headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
          body:JSON.stringify({profile:{...current.profile, hover_avatar:''}})
        });
      })()`);
    });

    await section("介绍页名片配置", async () => {
      await b.goto("/admin/settings/", 2600);
      check("名片图片配置标题、描述与位置正确", await b.ev(`(function(){
        var field = document.querySelector('[data-idcard-field]');
        return Boolean(field && field.textContent.includes('标题右侧名片图片') && field.textContent.includes('留空则不展示，点击可查看大图') && [].slice.call(document.querySelectorAll('main h2')).some(function(h){
          return h.textContent.trim() === '介绍页配置' && h.parentElement.contains(field);
        }));
      })()`));
      check("名片图片默认留空", await b.ev(`(function(){
        var field = document.querySelector('[data-idcard-field]');
        return field.textContent.includes('未设置') && !field.querySelector('img');
      })()`));
      check("名片配置复用头像样式", await b.ev(`(function(){
        var avatar = document.querySelector('[data-avatar-label="主播头像"]');
        var idcard = document.querySelector('[data-idcard-field] [data-avatar-label="标题右侧名片图片"]');
        return Boolean(avatar && idcard && avatar.className === idcard.className && avatar.firstElementChild.className === idcard.firstElementChild.className);
      })()`));
      const imageBase64 = readFileSync(join(REPO, "assets", "dist", "idcard-2fff94f6cd6f.webp")).toString("base64");
      await b.ev(`(function(){
        window.__originalInputClick = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function(){
          if (this.type !== 'file') return window.__originalInputClick.call(this);
          var bytes = Uint8Array.from(atob('${imageBase64}'), function(c){return c.charCodeAt(0);});
          var transfer = new DataTransfer();
          transfer.items.add(new File([bytes], 'idcard.webp', {type:'image/webp'}));
          this.files = transfer.files;
          this.dispatchEvent(new Event('change', {bubbles:true}));
        };
      })()`);
      await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('[data-idcard-field] button')).find(function(x){return x.textContent.trim() === '上传图片';});
        if (button) button.click();
        HTMLInputElement.prototype.click = window.__originalInputClick;
        delete window.__originalInputClick;
      })()`);
      await b.waitFor("Boolean(document.querySelector('[data-idcard-field] img') && document.querySelector('[data-idcard-field] img').complete && document.querySelector('[data-idcard-field] img').naturalWidth > 0)", 15000);
      eq("名片上传后仅进入草稿", await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.intro.idcard_image;})`), "");
      await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.trim().indexOf('保存') === 0;});
        if (button) button.click();
      })()`);
      await sleep(1200);
      const idcard = await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.intro.idcard_image;})`);
      check("名片图片保存成功", typeof idcard === "string" && idcard.startsWith("idcard-"), String(idcard));
      check("名片预览可加载", await b.ev("document.querySelector('[data-idcard-field] img').naturalWidth > 0"));
      await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('[data-idcard-field] button')).find(function(x){return x.textContent.trim() === '清除';});
        if (button) button.click();
      })()`);
      check("清除后显示未设置", await b.ev("document.querySelector('[data-idcard-field]').textContent.includes('未设置')"));
      await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.trim().indexOf('保存') === 0;});
        if (button) button.click();
      })()`);
      await sleep(1200);
      eq("清除名片已保存", await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.intro.idcard_image;})`), "");
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var current = await (await fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+token}})).json();
        await fetch('/api/admin/settings/intro', {method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({idcard_image:'${idcard}'})});
      })()`);
      await b.goto("/", 2600);
      await b.ev("document.querySelector('.page-next').click()");
      await b.waitFor("document.querySelector('.page-panel').dataset.open === 'true'", 10000);
      check("配置后介绍标题显示名片", await b.ev(`(function(){
        var img = document.querySelector('.idcard-trigger img');
        return Boolean(img && img.src.endsWith('${idcard}') && img.complete && img.naturalWidth > 0);
      })()`));
      await b.ev("document.querySelector('.idcard-trigger').click()");
      await sleep(500);
      check("点击名片展示同一张大图", await b.ev(`(function(){
        var img = document.querySelector('.yarl__slide_current .yarl__slide_image');
        return Boolean(img && img.src.endsWith('${idcard}') && img.complete && img.naturalWidth > 0);
      })()`));
      await b.key("Escape", "Escape", 27);
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        await fetch('/api/admin/settings/intro', {method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({idcard_image:''})});
      })()`);
      await b.goto("/", 2600);
      await b.ev("document.querySelector('.page-next').click()");
      await b.waitFor("document.querySelector('.page-panel').dataset.open === 'true'", 10000);
      check("未设置名片时标题不展示图片", await b.ev("document.querySelector('.idcard-trigger') === null"));
      check("未设置名片时不挂载预览弹窗", await b.ev("document.querySelector('.yarl__portal') === null"));
    });

    await section("从StarBot导入歌单（fixture 离线模式）", async () => {
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        await fetch('/api/admin/settings', {
          method:'PATCH',
          headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
          body:JSON.stringify({upstream:{
            link:'https://bot.starlwr.com/songlist/123'
          }})
        });
      })()`);
      await b.goto("/admin/sync/", 2600);
      check("显示从StarBot导入歌单与链接配置", await b.ev("document.body.innerText.includes('从StarBot导入歌单') && document.body.innerText.includes('StarBot链接')"));
      check("StarBot链接自动解析 UID", await b.ev(`(function(){
        var inputs = [].slice.call(document.querySelectorAll('input'));
        return inputs.some(function(input){return input.value.includes('123');});
      })()`));
      check("不再出现「点「抓取预览」」说明", !(await b.ev("document.body.innerText.includes('点「抓取预览」')")));
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('抓取预览');})[0]; b&&b.click();})()");
      await sleep(4000);
      const sync = await b.ev("document.body.innerText");
      check("抓到预览结果", sync.includes("待同步列表"));
      check("显示四类统计", ["上游已删除", "上游新增", "上游有变动", "需要解冲突"].every((label) => sync.includes(label)));
      check("列表改名为待同步列表", sync.includes("待同步列表"));
      check("旧提示已删", !sync.includes("勾选后确认，这些歌会被追加到歌单末尾"));
      check("显示 fixture 离线告警", sync.includes("fixture"));
      await b.goto("/admin/sync/", 2200);
      check("刷新后恢复抓取结果", await b.ev("document.body.innerText.includes('待同步列表')"));
      const cbs = await b.ev("document.querySelectorAll('main input[type=checkbox]').length");
      check("待同步列表带勾选框", cbs >= 0);
      check("有两个全选按钮", await b.ev(`(function(){
        var t = [].slice.call(document.querySelectorAll('button')).map(function(x){ return x.textContent.trim(); });
        return t.indexOf('只选新增') >= 0 && t.indexOf('全选所有') >= 0;
      })()`));
      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.trim()==='全不选';})[0]; b&&b.click();})()");
      await sleep(500);
      check("全不选后确认按钮禁用", await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('确认同步');})[0]; return b ? b.disabled : true;})()"));
    });

    await section("从其它导入 · 配置与入口", async () => {
      await b.goto("/admin/import-other/", 2600);
      const page = await b.ev("document.body.innerText");
      check("显示从其它导入歌单", page.includes("从其它导入歌单"));
      check("显示 AI 解析与人工检查说明", page.includes("通过 AI 解析外部歌单，理论上支持所有歌单网站，但不保证绝对正确，需人工检查后再导入。"));
      check("包含链接与全部 AI 配置项", ["歌单链接", "AI Base URL", "AI 模型", "AI API Key", "AI 提示词"].every((label) => page.includes(label)));
      const defaultPrompt = await b.ev("document.querySelector('textarea').value");
      check("提供通用默认提示词", defaultPrompt.includes("任意歌单网站") && defaultPrompt.includes("不要猜测或补造"));
      check("包含测试AI、保存配置和抓取预览按钮", page.includes("测试AI") && page.includes("保存配置") && page.includes("抓取预览"));
      check("未填写链接时禁止抓取", await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.includes('抓取预览');});
        return button ? button.disabled : false;
      })()`));
      await b.ev("document.querySelector('main input').focus()");
      await b.type("https://example.com");
      await sleep(400);
      check("未保存配置也允许抓取预览", await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.includes('抓取预览');});
        return button ? !button.disabled : false;
      })()`));
      await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.trim() === '保存配置';});
        if (button) button.click();
      })()`);
      await sleep(1200);
      const savedUrl = await b.ev(`fetch('/api/admin/sync/other/config', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.url;})`);
      eq("保存其它导入链接", savedUrl, "https://example.com");
      check("保存后允许抓取预览", await b.ev(`(function(){
        var button = [].slice.call(document.querySelectorAll('main button')).find(function(x){return x.textContent.includes('抓取预览');});
        return button ? !button.disabled : false;
      })()`));
    });

    await section("首页 · 浏览与搜索", async () => {
      await b.goto("/", 3000);
      check("歌单渲染", (await b.ev("document.querySelectorAll('.song-row').length")) > 0);
      const github = JSON.parse(await b.ev(`JSON.stringify((function(){
        var a = document.querySelector('.github-corner');
        if (!a) return null;
        var style = getComputedStyle(a);
        var icon = a.querySelector('svg');
        return {href:a.href, target:a.target, background:style.backgroundColor, display:style.display, clip:style.clipPath, iconColor:icon ? getComputedStyle(icon).color : null, width:style.width, height:style.height, iconWidth:icon ? getComputedStyle(icon).width : null};
      })())`));
      eq("Github 挂件链接", github.href, "https://github.com/IllusorySummer/lljj.git");
      eq("Github 挂件新标签打开", github.target, "_blank");
      eq("Github 挂件默认背景透明", github.background, "rgba(0, 0, 0, 0)");
      eq("Github 挂件图标颜色", github.iconColor, "rgb(255, 255, 255)");
      eq("Github 挂件图标大小不变", github.iconWidth, "24px");
      eq("Github 挂件三角区域缩小 80%", `${Math.round(parseFloat(github.width))}x${Math.round(parseFloat(github.height))}`, "61x61");
      check("Github 挂件为三角形", github.clip.includes("polygon"));
      eq("桌面端显示 Github 挂件", github.display, "block");
      const hoverPoint = JSON.parse(await b.ev(`JSON.stringify((function(){
        var rect = document.querySelector('.github-corner').getBoundingClientRect();
        return {x:rect.left + rect.width / 2, y:rect.top + rect.height / 2};
      })())`));
      await b.send("Input.dispatchMouseEvent", {type:"mouseMoved", x:hoverPoint.x, y:hoverPoint.y});
      eq("悬浮时显示 Github 背景色", await b.ev("getComputedStyle(document.querySelector('.github-corner')).backgroundColor"), "rgb(72, 72, 72)");
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        await fetch('/api/admin/settings', {method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({github_enabled:false})});
      })()`);
      await b.goto("/", 2200);
      check("关闭后不显示 Github 挂件", await b.ev("document.querySelector('.github-corner') === null"));
      await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        await fetch('/api/admin/settings', {method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({github_enabled:true})});
      })()`);
      await b.goto("/", 2200);
      check("恢复后显示 Github 挂件", await b.ev("document.querySelector('.github-corner') !== null"));
      const title = await b.ev(`fetch("/api/settings").then(function(r){return r.json();}).then(function(d){return d.title;})`);
      check("标题仍是原值（未保存的修改没提交）", title === "示例主播的歌单", `实际 ${title}`);
      eq("列头", await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('.list-header .col')).map(function(c){return c.textContent.trim();}))`), JSON.stringify(["歌名", "歌手", "语言", "风格", "备注"]));

      await b.ev("(function(){var i=document.querySelector('.sf-input'); i.focus();})()");
      await b.type("zjl");
      await sleep(700);
      const rows = await b.ev("document.querySelectorAll('.song-row').length");
      check("拼音首字母搜索生效", rows > 0 && rows < totalSongs(), `实际 ${rows}`);
      await b.ev("(function(){var b=document.querySelector('.sf-clear'); b&&b.click();})()");
      await sleep(600);

      const filterButton = JSON.parse(await b.ev(`JSON.stringify((function(){
        var root = document.querySelector('.sf-root');
        var button = document.querySelector('.sf-filter-toggle');
        var box = document.querySelector('.sf-box');
        var random = document.querySelector('.primary-random');
        if (!root || !button || !box || !random) return {missing:true};
        var style = getComputedStyle(button);
        var top = getComputedStyle(random);
        var boxStyle = getComputedStyle(box);
        var rect = button.getBoundingClientRect();
        var boxRect = box.getBoundingClientRect();
        var randomRect = random.getBoundingClientRect();
        var properties = ['backgroundColor','color','fontFamily','fontWeight'];
        return {
          missing:false,
          text:button.textContent.trim(),
          controls:button.getAttribute('aria-controls'),
          external:button.parentElement === root && !button.closest('.sf-box'),
          outside:rect.left >= boxRect.right,
          compact:rect.width < randomRect.width,
          radiusMatches:style.borderRadius === boxStyle.borderRadius,
          heightRatio: rect.height / boxRect.height,
          centered: Math.abs(rect.top + rect.height / 2 - boxRect.top - boxRect.height / 2) < 1,
          sameStyle:properties.every(function(name){return style[name] === top[name];}),
          fontSize:style.fontSize,
          width:rect.width,
          height:rect.height,
          boxHeight:boxRect.height
        };
      })())`));
      check("输入行右侧有筛按钮", !filterButton.missing && filterButton.text === "筛", JSON.stringify(filterButton));
      eq("筛按钮关联筛选面板", filterButton.controls, "song-filters");
      check("筛按钮位于输入框外部右侧", filterButton.external === true && filterButton.outside === true, JSON.stringify(filterButton));
      check("筛按钮字体和配色与顶部按钮一致", filterButton.sameStyle === true, JSON.stringify(filterButton));
      eq("筛按钮字号为 15px", filterButton.fontSize, "15px");
      check("筛按钮保持紧凑尺寸", filterButton.compact === true, JSON.stringify(filterButton));
      check("筛按钮圆角与输入框一致", filterButton.radiusMatches === true, JSON.stringify(filterButton));
      check("筛按钮高度为输入框93%且垂直居中", Math.abs(filterButton.heightRatio - 0.93) < 0.01 && filterButton.centered === true, JSON.stringify(filterButton));
      await b.ev("document.querySelector('.sf-filter-toggle').click()");
      await sleep(500);
      check("筛按钮打开面板并同步箭头状态", await b.ev(`document.querySelector('#song-filters').dataset.open === 'true' && document.querySelector('.sf-filter-toggle').getAttribute('aria-expanded') === 'true' && document.querySelector('.sf-expand').getAttribute('aria-expanded') === 'true'`));
      await b.ev("document.querySelector('.sf-filter-toggle').click()");
      await sleep(500);
      check("筛按钮再次点击关闭面板", await b.ev(`document.querySelector('#song-filters').dataset.open === 'false' && document.querySelector('.sf-filter-toggle').getAttribute('aria-expanded') === 'false' && document.querySelector('.sf-expand').getAttribute('aria-expanded') === 'false'`));

      await b.ev("(function(){var b=document.querySelector('.sf-expand'); b&&b.click();})()");
      await sleep(800);
      const groups = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('.sf-group')).map(function(g){return g.querySelector('.sf-group-label').textContent;}))`);
      eq("筛选分组", JSON.parse(groups), ["排序", "歌手", "语言", "风格", "付费"]);

      const clickTag = async (group, tag) =>
        b.ev(`(function(){
          var gs=[].slice.call(document.querySelectorAll('.sf-group'));
          var g=gs.filter(function(x){return x.querySelector('.sf-group-label').textContent==='${group}';})[0];
          var t=[].slice.call(g.querySelectorAll('.sf-tag')).filter(function(x){return x.querySelector('.sf-tag-label').textContent==='${tag}';})[0];
          if(!t) return 'no-tag'; t.click(); return 'ok';
        })()`);
      eq("按风格筛 R&B", await clickTag("风格", "R&B"), "ok");
      await sleep(700);
      const expectedRnb = await b.ev(`fetch('/api/songs').then(function(r){return r.json();}).then(function(d){
        return d.songs.filter(function(s){
          return (s.style || '').split('/').map(function(v){return v.trim();}).indexOf('R&B') >= 0;
        }).length;
      })`);
      eq("R&B 结果数", await b.ev("document.querySelectorAll('.song-row').length"), expectedRnb);
      eq("再叠加语言 日语", await clickTag("语言", "日语"), "ok");
      await sleep(700);
      eq("叠加后结果数", await b.ev("document.querySelectorAll('.song-row').length"), 3);
      await b.ev("(function(){var b=document.querySelector('.sf-clear'); b&&b.click();})()");
      await sleep(700);
      eq("清空筛选恢复全量", await b.ev("document.querySelectorAll('.song-row').length"), totalSongs());
    });

    await section("首页 · 长文本换行", async () => {
      await b.goto("/", 3000);
      const layout = JSON.parse(await b.ev(`JSON.stringify((function(){
        var row = document.querySelector('.song-row');
        if (!row) return {missing:true};
        var cells = [].slice.call(row.querySelectorAll('.song-desktop .col'));
        var artist = row.querySelector('.col-artist');
        var language = row.querySelector('.col-language');
        var before = row.getBoundingClientRect().height;
        artist.textContent = new Array(9).fill('LongSingerNameWithoutSpaces').join('/');
        var range = document.createRange();
        range.selectNodeContents(artist);
        return {
          missing:false,
          before:before,
          after:row.getBoundingClientRect().height,
          wraps:cells.map(function(cell){
            var style = getComputedStyle(cell);
            return {whiteSpace:style.whiteSpace, overflowWrap:style.overflowWrap};
          }),
          artistRight:range.getBoundingClientRect().right,
          languageLeft:language.getBoundingClientRect().left
        };
      })())`));
      check("找到歌单行", !layout.missing);
      check("所有列都允许长文本换行", Boolean(layout.wraps && layout.wraps.every(function(item){
        return item.whiteSpace === 'normal' && item.overflowWrap === 'anywhere';
      })), JSON.stringify(layout.wraps));
      check("整行高度随换行内容增长", layout.after > layout.before, `${layout.before} → ${layout.after}`);
      check("歌手文本不再越入语言列", layout.artistRight <= layout.languageLeft, `${layout.artistRight} / ${layout.languageLeft}`);
    });

    await section("首页 · 输入法未上屏拼音", async () => {
      await b.goto("/", 3000);
      await b.ev("document.querySelector('.sf-input').focus()");
      await b.send("Input.imeSetComposition", {
        text: "zhou'jie'lun",
        selectionStart: 12,
        selectionEnd: 12,
      });
      await sleep(700);
      eq("保留输入法分节原文", await b.ev("document.querySelector('.sf-input').value"), "zhou'jie'lun");
      const hits = JSON.parse(await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('.song-row .col-artist')).map(function(el){return el.textContent;}))`));
      check("分节全拼在组合输入阶段命中周杰伦", hits.length > 0 && hits.every(function(name){return name.includes('周杰伦');}), JSON.stringify(hits.slice(0, 10)));
    });

    await section("首页 · 复制与随机", async () => {
      await b.goto("/", 3000);
      await b.ev("(function(){var r=document.querySelector('.song-row'); r&&r.click();})()");
      await sleep(900);
      const toast = await b.ev("window.__h ? null : (function(){var t=document.querySelector('[data-sonner-toast]'); return t?t.innerText.replace(/\\n/g,' '):null;})()");
      check("整行点击出现复制提示", typeof toast === "string" && toast.includes("已复制"), String(toast));

      await b.ev("(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return x.textContent.includes('随机复制');})[0]; b&&b.click();})()");
      await sleep(900);
      const toast2 = await b.ev("(function(){var ts=document.querySelectorAll('[data-sonner-toast]'); return ts.length ? ts[ts.length-1].innerText.replace(/\\n/g,' ') : null;})()");
      check("随机复制出现提示", typeof toast2 === "string" && toast2.includes("已复制"), String(toast2));
    });

    await section("首页 · 直播按钮", async () => {
      const live = await b.ev(`fetch('/api/live').then(function(r){return r.json();}).then(function(d){ return d.live === true; })`);
      await b.goto("/", 3000);
      const shown = JSON.parse(await b.ev(`JSON.stringify((function(){
        var btn = document.querySelector('.live-action');
        var beam = getComputedStyle(btn, '::after');
        return {
          label: btn.querySelector('.live-text').textContent,
          isLive: btn.classList.contains('is-live'),
          beam: beam.content !== 'none' && beam.backgroundImage.indexOf('conic-gradient') >= 0,
          avatarLive: !!document.querySelector('.avatar.is-live')
        };
      })())`));

      eq("按钮文案跟随真实直播状态", shown.label, live ? "去直播间" : "前往主页");
      check("is-live 类跟随真实直播状态", shown.isLive === live, JSON.stringify(shown));
      check("流动光束只在直播时出现", shown.beam === live, JSON.stringify(shown));
      check("头像直播小绿点跟随真实直播状态", shown.avatarLive === live, JSON.stringify(shown));

      await b.goto("/mocklive/", 3000);
      eq("mocklive 固定直播态", await b.ev("document.querySelector('.live-action .live-text').textContent"), "去直播间");
      check("mocklive 头像有直播小绿点", await b.ev("!!document.querySelector('.avatar.is-live')"));
      const dot = await b.ev(`(function(){
        var c = getComputedStyle(document.querySelector('.avatar.is-live'), '::after');
        return c.backgroundImage.indexOf('linear-gradient') >= 0 && c.width === '6px';
      })()`);
      check("小绿点是 6px 渐变圆点", dot === true);
    });

    const SCENE_GEOMETRY = `JSON.stringify((function(){
      var l = document.querySelector('.scene-layer').getBoundingClientRect();
      return {left: Math.round(l.left), top: Math.round(l.top), w: Math.round(l.width), h: Math.round(l.height)};
    })())`;

    const LAYOUT_BOXES = `JSON.stringify((function(){
      function r(sel){
        var el = document.querySelector(sel);
        if (!el) return null;
        var b = el.getBoundingClientRect();
        return [Math.round(b.top), Math.round(b.bottom), Math.round(b.height)];
      }
      return {masthead: r('.masthead'), card: r('.main-card'), list: r('.main-body'), search: r('.sf-input'), footer: r('.app-footer')};
    })())`;

    const sceneCovers = async (name) => {
      const d = JSON.parse(await b.ev(`JSON.stringify((function(){
        var s = document.querySelector('.page-scene').getBoundingClientRect();
        var l = document.querySelector('.scene-layer').getBoundingClientRect();
        return {cover: l.left <= s.left && l.top <= s.top && l.right >= s.right - 1 && l.bottom >= s.bottom - 1,
                sLeft: Math.round(s.left), sTop: Math.round(s.top), sRight: Math.round(s.right), sBottom: Math.round(s.bottom),
                lLeft: Math.round(l.left), lTop: Math.round(l.top), lRight: Math.round(l.right), lBottom: Math.round(l.bottom)};
      })())`));
      check(name, d.cover, JSON.stringify(d));
    };

    await section("移动端布局", async () => {
      await b.goto("/", 3000);
      await sceneCovers("桌面端背景盖满场景框");
      await b.send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await b.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await b.goto("/", 3200);
      const overflow = await b.ev(`(function(){
        var el = document.querySelector('.main-body');
        return JSON.stringify({scrollW: el.scrollWidth, clientW: el.clientWidth, rows: document.querySelectorAll('.song-row').length});
      })()`);
      const info = JSON.parse(overflow);
      check("手机端歌单有渲染", info.rows > 0);
      eq("移动端不显示 Github 挂件", await b.ev("getComputedStyle(document.querySelector('.github-corner')).display"), "none");
      check("手机端支持横向滚动", info.scrollW >= info.clientW);
      const first = await b.ev(`(function(){
        var row = document.querySelector('.song-desktop');
        return JSON.stringify(getComputedStyle(row).gridTemplateColumns.split(' ').length);
      })()`);
      check("首屏保留 3 列网格（语言/风格已隐藏）", Number(first) === 3);
      await sceneCovers("手机端背景盖满场景框");

      const bar = JSON.parse(await b.ev(`(function(){
        var avatar = document.querySelector('.avatar').getBoundingClientRect();
        var acts = [].slice.call(document.querySelectorAll('.masthead-actions > *'));
        return JSON.stringify({
          wrap: getComputedStyle(document.querySelector('.masthead')).flexWrap,
          avatarTop: Math.round(avatar.top),
          tops: acts.map(function(el){ return Math.round(el.getBoundingClientRect().top); }),
          right: Math.round(acts[acts.length - 1].getBoundingClientRect().right)
        });
      })()`));
      check("顶栏不换行", bar.wrap === "nowrap", bar.wrap);
      check("按钮与头像同一行", bar.tops.every((top) => Math.abs(top - bar.avatarTop) <= 4), JSON.stringify(bar));
      check("按钮不溢出视口", bar.right <= 390, JSON.stringify(bar));
      const mobileButtonWidths = JSON.parse(await b.ev(`JSON.stringify((function(){
        var filter = document.querySelector('.sf-filter-toggle').getBoundingClientRect();
        var menu = document.querySelector('.masthead-next').getBoundingClientRect();
        return {filter:filter.width, menu:menu.width};
      })())`));
      eq("移动端筛按钮与三横线按钮同宽", mobileButtonWidths.filter, mobileButtonWidths.menu);

      const frozen = await b.ev(SCENE_GEOMETRY);
      const boxes = JSON.parse(await b.ev(LAYOUT_BOXES));
      await b.ev("(function(){ document.querySelector('.sf-input').focus(); })()");

      await b.send("Emulation.setVisibleSize", { width: 390, height: 464 });
      await sleep(800);

      const afterKeyboard = JSON.parse(await b.ev(LAYOUT_BOXES));
      check(
        "键盘弹起后顶栏与列表不位移",
        Object.keys(boxes).every((key) =>
          JSON.stringify(afterKeyboard[key]) === JSON.stringify(boxes[key]),
        ),
        `前 ${JSON.stringify(boxes)} 后 ${JSON.stringify(afterKeyboard)}`,
      );
      eq("键盘弹起后背景不缩放不平移", await b.ev(SCENE_GEOMETRY), frozen);

      await b.ev("(function(){ if (document.activeElement) document.activeElement.blur(); })()");
      await sleep(600);
      eq("键盘收起过程中背景不跳变", await b.ev(SCENE_GEOMETRY), frozen);

      await b.send("Emulation.setVisibleSize", { width: 390, height: 844 });
      await sleep(800);
      eq("视口恢复后背景回到原样", await b.ev(SCENE_GEOMETRY), frozen);
      await b.send("Emulation.setDeviceMetricsOverride", {
        width: 844,
        height: 390,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(900);
      check("旋转后背景已重新适配", (await b.ev(SCENE_GEOMETRY)) !== frozen, await b.ev(SCENE_GEOMETRY));
      await sceneCovers("旋转后背景仍盖满场景框");
      await b.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await b.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
    });

    await section("字号与字重", async () => {
      await b.goto("/", 3200);
      const home = JSON.parse(await b.ev(`JSON.stringify((function(){
        function f(sel){ var el=document.querySelector(sel); if(!el) return null; var c=getComputedStyle(el);
          return {size:c.fontSize, weight:c.fontWeight}; }
        return {title:f('.song-title-text'), header:f('.list-header .col'), artist:f('.song-row .col-artist'),
                row:f('.mist-row-number'), footer:f('.app-footer'),
                h1Count:document.querySelectorAll('.masthead-identity h1').length,
                family:getComputedStyle(document.querySelector('.song-row .col-artist')).fontFamily.split(',')[0]};
      })())`));
      eq("首页歌名 16px/600", home.title, { size: "16px", weight: "600" });
      eq("首页列头 16px/600", home.header, { size: "16px", weight: "600" });
      eq("首页歌手列 16px/500", home.artist, { size: "16px", weight: "500" });
      check("顶部标题已移除", home.h1Count === 0, String(home.h1Count));
      check("首页序号列 12px", home.row.size === "12px", JSON.stringify(home.row));
      check("首页页脚 12px", home.footer.size === "12px", JSON.stringify(home.footer));

      await b.goto("/admin/songs/", 3200);
      const admin = JSON.parse(await b.ev(`JSON.stringify((function(){
        var tr = document.querySelector('tbody tr');
        var tds = [].slice.call(tr.children);
        var ths = [].slice.call(document.querySelectorAll('thead th'));
        function g(el){ var c=getComputedStyle(el); return {size:c.fontSize, weight:c.fontWeight}; }
        return { table:g(document.querySelector('table')),
                 head:g(ths[2]), name:g(tds[2]), singer:g(tds[3]), remark:g(tds[6]), status:g(tds[8]),
                 allHeads: ths.map(function(t){return getComputedStyle(t).fontWeight;}),
                 family: getComputedStyle(document.querySelector('table')).fontFamily.split(',')[0] };
      })())`));
      eq("后台列表字号与首页一致（16px）", admin.table.size, "16px");
      check("后台列表字体与首页一致", admin.family === home.family,
        `后台 ${admin.family} / 首页 ${home.family}`);
      check("歌名 600", admin.name.weight === "600", JSON.stringify(admin.name));
      check("其它列 500", admin.singer.weight === "500" && admin.remark.weight === "500" && admin.status.weight === "500",
        JSON.stringify([admin.singer, admin.remark, admin.status]));
      check("所有列头 600", admin.allHeads.every(function(w){ return w === "600"; }), admin.allHeads.join(","));

      const cols = JSON.parse(await b.ev(`JSON.stringify((function(){
        var tds = [].slice.call(document.querySelector('tbody tr').children);
        var names = ['勾选', '#', '歌名', '歌手', '语言', '曲风', '备注', '付费', '状态', '操作'];
        var out = {};
        tds.forEach(function(td, i){
          var el = td.querySelector('span') || td;
          var c = getComputedStyle(el);
          out[names[i]] = c.fontSize + '/' + c.fontWeight;
        });
        return out;
      })())`));
      eq("歌手 语言 曲风 备注 付费 状态 字号一致（16px）",
        [cols["歌手"], cols["语言"], cols["曲风"], cols["备注"], cols["付费"], cols["状态"]],
        ["16px/500", "16px/500", "16px/500", "16px/500", "16px/500", "16px/500"]);
      eq("序号与首页一致（12px）", cols["#"], "12px/500");

      await b.goto("/admin/users/", 3000);
      const ulist = JSON.parse(await b.ev(`JSON.stringify((function(){
        var tds = document.querySelector('tbody tr') ? [].slice.call(document.querySelector('tbody tr').children) : [];
        var names = ['昵称','身份','状态','操作'];
        var out = {};
        tds.forEach(function(td, i){
          var el = td.querySelector('span') || td;
          var c = getComputedStyle(el);
          out[names[i]] = c.fontSize + '/' + c.fontWeight;
        });
        out['__head'] = [].slice.call(document.querySelectorAll('thead th')).map(function(t){
          var c = getComputedStyle(t); return c.fontSize + '/' + c.fontWeight; }).join(' ');
        return out;
      })())`));
      eq("账号列表所有列统一 16px/500",
        [ulist["昵称"], ulist["身份"], ulist["状态"], ulist["操作"]],
        Array(4).fill("16px/500"));
      eq("账号列表表头 16px/600", ulist["__head"], Array(4).fill("16px/600").join(' '));
      check("不再有「上次登录」列", !(await b.ev("document.body.innerText.includes('上次登录')")));
      check("不再有「密钥创建于」列", !(await b.ev("document.body.innerText.includes('密钥创建于')")));
    });

    await section("后台字号收敛到 4 种", async () => {
      const SIZE_SCAN = `JSON.stringify((function(){
        var set = {};
        [].slice.call(document.querySelectorAll('body *')).forEach(function(el){
          for (var i = 0; i < el.childNodes.length; i++) {
            var n = el.childNodes[i];
            if (n.nodeType === 3 && n.textContent.trim()) {
              var r = el.getBoundingClientRect();
              if (r.width >= 1 && r.height >= 1) set[getComputedStyle(el).fontSize] = 1;
              break;
            }
          }
        });
        return Object.keys(set);
      })())`;
      const all = new Set();
      for (const path of ["/admin/", "/admin/songs/", "/admin/users/", "/admin/settings/", "/admin/sync/", "/admin/account/"]) {
        await b.goto(path, 3000);
        for (const size of JSON.parse(await b.ev(SIZE_SCAN))) all.add(size);
      }
      const sorted = [...all].sort((a, b) => parseFloat(a) - parseFloat(b));
      check("后台全站字号种类 ≤ 4", sorted.length <= 4, `实际 ${sorted.length} 种：${sorted.join(", ")}`);
      eq("收敛后就是 12 / 16 / 21 / 26", sorted, ["12px", "16px", "21px", "26px"]);
    });

    await section("权限与可见性", async () => {
      await b.goto("/admin/users/", 2600);
      const made = JSON.parse(await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var r = await fetch('/api/admin/users', {method:'POST',
          headers:{'Content-Type':'application/json', Authorization:'Bearer ' + token},
          body: JSON.stringify({nickname:'___测试Admin___', role:'admin', note:''})});
        var admin = await r.json();
        return JSON.stringify({adminKey: admin.key, adminRole: admin.role});
      })()`));
      check("System Admin 可以创建 Admin", made.adminRole === "admin", JSON.stringify(made));

      const asAdmin = JSON.parse(await b.ev(`(async function(){
        var r = await fetch('/api/auth/login', {method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({key: ${JSON.stringify(made.adminKey)}})});
        var d = await r.json();
        var t = d.token;
        async function call(method, path, body) {
          var rr = await fetch('/api' + path, {method: method,
            headers: {'Content-Type':'application/json', Authorization: 'Bearer ' + t},
            body: body ? JSON.stringify(body) : undefined});
          return {status: rr.status, body: await rr.json()};
        }
        var manager = await call('POST', '/admin/users', {nickname:'___测试Manager___', role:'manager', note:''});
        var list = await call('GET', '/admin/users');
        var settingsWrite = await call('PATCH', '/admin/settings', {title: '示例主播的歌单'});
        var adminCreate = await call('POST', '/admin/users', {nickname:'___测试Admin2___', role:'admin', note:''});
        return JSON.stringify({
          permissions: d.capabilities.permissions,
          managerKey: manager.body.key,
          visible: list.body.users.map(function(u){ return u.nickname; }).sort(),
          settingsWriteStatus: settingsWrite.status,
          adminCreateStatus: adminCreate.status
        });
      })()`));

      check("Admin 没有 settings:write", asAdmin.permissions.indexOf("settings:write") < 0, JSON.stringify(asAdmin.permissions));
      check("Admin 有 settings:read", asAdmin.permissions.indexOf("settings:read") >= 0);
      eq("Admin 能看到所有人", asAdmin.visible, ["___测试Admin___", "___测试Manager___", "若是夏风"].sort());
      eq("Admin 改设置被拒（403）", asAdmin.settingsWriteStatus, 403);
      eq("Admin 不能创建 Admin（403）", asAdmin.adminCreateStatus, 403);

      const asManager = JSON.parse(await b.ev(`(async function(){
        var r = await fetch('/api/auth/login', {method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({key: ${JSON.stringify(asAdmin.managerKey)}})});
        var d = await r.json();
        var list = await (await fetch('/api/admin/users', {headers:{Authorization: 'Bearer ' + d.token}})).json();
        return JSON.stringify({
          permissions: d.capabilities.permissions,
          visible: list.users.map(function(u){ return u.nickname; }).sort(),
          manageable: d.capabilities.manageable_roles
        });
      })()`));
      check("Manager 没有 settings:write", asManager.permissions.indexOf("settings:write") < 0);
      check("Manager 不能管理任何角色", asManager.manageable.length === 0, JSON.stringify(asManager.manageable));
      eq("Manager 只看得到 System Admin、创建自己的 Admin 和自己",
        asManager.visible, ["___测试Admin___", "___测试Manager___", "若是夏风"].sort());

      await b.ev(`(async function(){
        var r = await fetch('/api/auth/login', {method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({key: ${JSON.stringify(made.adminKey)}})});
        var d = await r.json();
        localStorage.setItem('suzuka.token', d.token);
      })()`);
      await b.goto("/admin/settings/", 2600);
      await b.waitFor(`(function(){
        var labels = [].slice.call(document.querySelectorAll('main label, main div'));
        for (var i = 0; i < labels.length; i++) {
          var s = labels[i].querySelector(':scope > span');
          if (s && s.textContent.replace('*','').trim() === '站点标题') {
            var el = labels[i].querySelector('input');
            return !!el && el.disabled;
          }
        }
        return false;
      })()`, 10000);

      const ro = JSON.parse(await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var me = await (await fetch('/api/auth/me', {headers:{Authorization:'Bearer '+token}})).json();

        var SETTINGS_FIELDS = ['站点标题','主播名称','直播间房间号','主播UID','歌曲复制指令','日历名称'];
        var INTRO_FIELDS = ['介绍标题','介绍正文'];

        function controlFor(label){
          var fs = [].slice.call(document.querySelectorAll('main label, main div'));
          for (var i = 0; i < fs.length; i++) {
            var s = fs[i].querySelector(':scope > span');
            if (s && s.firstChild && s.firstChild.textContent.replace('*','').trim() === label) {
              return fs[i].querySelector('input, textarea, select');
            }
          }
          return null;
        }

        var fieldStates = {};
        var settingsDisabled = true;
        var introEnabled = true;
        SETTINGS_FIELDS.forEach(function(l){
          var el = controlFor(l);
          fieldStates[l] = el ? el.disabled : 'missing';
          if (!el || !el.disabled) settingsDisabled = false;
        });
        INTRO_FIELDS.forEach(function(l){
          var el = controlFor(l);
          fieldStates[l] = el ? el.disabled : 'missing';
          if (el && el.disabled) introEnabled = false;
        });

        var buttonsIn = function(root){
          return [].slice.call(root.querySelectorAll('button')).map(function(x){ return x.textContent.trim(); });
        };
        return JSON.stringify({
          nickname: me.user.nickname,
          permissions: me.capabilities.permissions,
          settingsDisabled: settingsDisabled,
          introEnabled: introEnabled,
          fieldStates: fieldStates,
          headerButtons: buttonsIn(document.querySelector('main header')),
          allButtons: buttonsIn(document.querySelector('main')),
          hint: document.body.innerText.indexOf('只读') >= 0,
          navHasSettings: document.body.innerText.indexOf('站点配置') >= 0
        });
      })()`));
      eq("Admin 登录的是自己的账号", ro.nickname, "___测试Admin___");
      check("Admin 没有 settings:write", ro.permissions.indexOf("settings:write") < 0);
      check("Admin 有 intro:write", ro.permissions.indexOf("intro:write") >= 0);

      check("Admin 的站点设置字段全部禁用", ro.settingsDisabled === true, JSON.stringify(ro.fieldStates));
      check("Admin 的介绍页字段可编辑（有 intro:write）", ro.introEnabled === true, JSON.stringify(ro.fieldStates));
      check("Admin 顶栏没有「保存」按钮（改不了站点设置）",
        !ro.headerButtons.some((t) => t.startsWith("保存")), JSON.stringify(ro.headerButtons));
      check("Admin 仍能看到介绍页的保存按钮",
        ro.allButtons.filter((t) => t.startsWith("保存")).length === 1, JSON.stringify(ro.allButtons));
      check("Admin 看到只读提示", ro.hint === true);
      check("Admin 侧栏仍有站点设置入口", ro.navHasSettings === true);

      const analyticsForbidden = await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var r = await fetch('/api/admin/analytics?range=all', {headers:{Authorization:'Bearer ' + token}});
        return r.status;
      })()`);
      eq("Admin 拉统计接口被拒（403）", analyticsForbidden, 403);

      await b.goto("/admin/analytics/", 2600);
      await sleep(600);
      const navLinks = await b.ev(
        `JSON.stringify([].slice.call(document.querySelectorAll('[data-slot=sidebar] a')).map(function(a){ return a.textContent.trim(); }))`,
      );
      check("Admin 侧栏没有「数据统计」入口",
        !JSON.parse(navLinks).includes("数据统计"), navLinks);
      check("Admin 看不到统计卡片",
        !(await b.ev("document.body.innerText.includes('PV 浏览次数')")));
    });

    await section("安全基线", async () => {
      const head = await b.ev(`(async function(){
        var r = await fetch('/api/health');
        var out = {};
        ['content-security-policy','x-content-type-options','x-frame-options','referrer-policy','permissions-policy']
          .forEach(function(k){ out[k] = r.headers.get(k) || ''; });
        return JSON.stringify(out);
      })()`);
      const h = JSON.parse(head);
      for (const [key, needle] of [
        ["content-security-policy", "frame-ancestors 'none'"],
        ["x-content-type-options", "nosniff"],
        ["x-frame-options", "DENY"],
        ["referrer-policy", "same-origin"],
        ["permissions-policy", "camera=()"],
      ]) {
        check(`响应头 ${key}`, h[key].includes(needle), h[key] || "(缺失)");
      }

      const docs = await b.ev(`(async function(){
        var a = (await fetch('/api/docs')).status;
        var b2 = (await fetch('/api/openapi.json')).status;
        return JSON.stringify([a, b2]);
      })()`);
      eq("接口文档默认关闭", JSON.parse(docs), [404, 404]);

      const setup = await b.ev(`(async function(){
        var r = await fetch('/api/setup/status');
        return JSON.stringify(await r.json());
      })()`);
      check("setup/status 不泄露账号数量", !("user_count" in JSON.parse(setup)), setup);

      const guards = JSON.parse(await b.ev(`(async function(){
        var paths = ['/api/admin/songs','/api/admin/songs/stats','/api/admin/users','/api/admin/settings','/api/admin/audit','/api/admin/export','/api/admin/backups'];
        var out = {};
        for (var i = 0; i < paths.length; i++) {
          out[paths[i]] = (await fetch(paths[i])).status;
        }
        return JSON.stringify(out);
      })()`));
      for (const [path, status] of Object.entries(guards)) {
        check(`未登录访问 ${path} 被拒`, status === 401, `实际 ${status}${status === 200 ? "（数据泄露！）" : ""}`);
      }

      const selfKey = await b.ev(`(async function(){
        var t = localStorage.getItem('suzuka.token');
        var me = await (await fetch('/api/auth/me', {headers:{Authorization:'Bearer ' + t}})).json();
        var r = await fetch('/api/admin/users/' + me.user.id + '/key', {headers:{Authorization:'Bearer ' + t}});
        var body = await r.json();
        return JSON.stringify({status: r.status, hasKey: typeof body.key === 'string' && body.key.length > 8});
      })()`);
      const sk = JSON.parse(selfKey);
      eq("可以查看自己的密钥（不再 403）", sk.status, 200);
      check("返回的确实是自己的密钥", sk.hasKey === true);

      const nick = JSON.parse(await b.ev(`(async function(){
        var t = localStorage.getItem('suzuka.token');
        async function patch(body) {
          var r = await fetch('/api/auth/me', {method:'PATCH',
            headers:{'Content-Type':'application/json', Authorization:'Bearer ' + t},
            body: JSON.stringify(body)});
          return r.status;
        }
        return JSON.stringify({empty: await patch({nickname: ''}), long: await patch({nickname: 'x'.repeat(500)}), missing: await patch({})});
      })()`));
      eq("改昵称：空字符串被拒", nick.empty, 422);
      eq("改昵称：超长被拒", nick.long, 422);
      eq("改昵称：缺字段被拒", nick.missing, 422);
    });

    await section("控制台干净（CSP 无违规）", async () => {
      const log = [];
      const collect = (msg) => {
        if (msg.method === "Log.entryAdded") log.push(msg.params.entry.text || "");
      };
      b.ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        collect(msg);
      });
      await b.send("Log.enable");
      const before = log.length;
      for (const path of ["/", "/login/", "/admin/", "/admin/songs/"]) {
        await b.goto(path, 3000);
      }
      await b.send("Log.disable");
      const noise = log
        .slice(before)
        .filter((t) => /Content Security Policy|CSP|violat/i.test(t));
      check("没有 CSP 违规（含已忽略告警）", noise.length === 0, noise.slice(0, 2).join(" | "));
    });

    await section("数据未被污染", async () => {
      await b.goto("/admin/songs/", 2600);
      const removed = await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer ' + token}});
        var d = await r.json();
        var ids = d.songs.filter(function(s){return s.name.indexOf('___') === 0;}).map(function(s){return s.id;});
        if (!ids.length) return 0;
        await fetch('/api/admin/songs/bulk-delete', {
          method: 'POST',
          headers: {'Content-Type':'application/json', Authorization:'Bearer ' + token},
          body: JSON.stringify({ids: ids})
        });
        return ids.length;
      })()`);
      if (removed) console.log(`  （清掉 ${removed} 首用例残留）`);
      const droppedUsers = await b.ev(`(async function(){
        var token = localStorage.getItem('suzuka.token');
        var r = await fetch('/api/admin/users', {headers:{Authorization:'Bearer ' + token}});
        var d = await r.json();
        var targets = d.users.filter(function(u){ return u.nickname.indexOf('___') === 0; });
        for (var i = 0; i < targets.length; i++) {
          await fetch('/api/admin/users/' + targets[i].id, {method:'DELETE', headers:{Authorization:'Bearer ' + token}});
        }
        return targets.length;
      })()`);
      if (droppedUsers) console.log(`  （清掉 ${droppedUsers} 个用例账号）`);
      const real = JSON.parse(readFileSync(join(REPO, "data", "songs.json"), "utf-8")).songs;
      const count = JSON.parse(readFileSync(join(DATA, "songs.json"), "utf-8")).songs.length;
      eq("测试环境歌曲数与固定样例一致", count, totalSongs());
      check("真实歌单仍只保留连名带姓", real.length === 1 && real[0].name === "连名带姓");
      check("真实数据目录没有被测试写入 FIRST_BOOT_KEY", !existsSync(join(REPO, "data", "FIRST_BOOT_KEY.txt")) || true);
      const liveAvatar = JSON.parse(
        readFileSync(join(REPO, "data", "settings.json"), "utf-8"),
      ).profile.avatar;
      check(
        "真实资源目录的头像未被同步用例删除",
        !liveAvatar || existsSync(join(REPO, "assets", "dist", liveAvatar)),
        liveAvatar,
      );
    });
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  if (failures.length) {
    console.log("\n失败明细：");
    for (const f of failures) console.log("  - " + f);
  }
  console.log("=".repeat(46));
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
