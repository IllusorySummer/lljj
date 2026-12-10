import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const FRONTEND = resolve(import.meta.dirname, "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8021;
const CDP_PORT = 9343;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-mark-verify");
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
  cpSync(join(REPO, "data", "settings.json"), join(DATA, "settings.json"));
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });

  const daysAgo = (n) =>
    new Date(Date.now() - n * 86400000).toISOString().replace(/\.\d+Z$/, "+00:00");
  const stamp = daysAgo(400);

  const song = (id, name, newAt) => ({
    id,
    seq: 0,
    name,
    singer: "验证歌手",
    language: "国语",
    style: "流行",
    pay: null,
    guard: 0,
    remark: null,
    video: null,
    first: "Y",
    visible: true,
    origin: "manual",
    upstream_id: null,
    upstream_raw: null,
    pinned_at: null,
    new_at: newAt,
    rev: 1,
    created_at: stamp,
    added_at: stamp,
    updated_at: stamp,
    updated_by: null,
  });

  const songs = [
    song("s_verify_fresh", "AAA验证新歌", daysAgo(2)),
    song("s_verify_plain", "BBB验证普通", null),
    song("s_verify_stale", "CCC验证过期", daysAgo(25)),
    { ...song("s_verify_dup1", "稻香", null), singer: "周杰伦" },
    { ...song("s_verify_dup2", "青花瓷", null), singer: "林俊杰/蔡卓妍" },
    { ...song("s_verify_dup3", "Mojito", null), singer: "周杰伦" },
  ];
  songs.forEach((s, i) => (s.seq = i + 1));

  const write = (name, obj) =>
    writeFileSync(join(DATA, name), JSON.stringify(obj, null, 2));

  write("songs.json", {
    schema_version: 1,
    revision: 1,
    updated_at: stamp,
    updated_by: null,
    songs,
  });
  write("users.json", { schema_version: 1, revision: 0, users: [] });
  write("sessions.json", { schema_version: 1, revision: 0, sessions: [] });
  write("_meta.json", {
    schema_version: 1,
    install_id: "verify00000000",
    bootstrapped_at: stamp,
  });
}

async function waitHttp(url, tries = 60) {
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
  send(method, params = {}, timeout = 20000) {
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
    const r = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error("页面出错：" + (d.exception?.description || d.text || "").split("\n")[0]);
    }
    return r.result?.result?.value;
  }
  async goto(path, settle = 2200) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }
  async type(text) {
    await this.send("Input.insertText", { text });
    await sleep(120);
  }
  async setInput(selector, text) {
    await this.ev(`(function(){
      var el = (${selector});
      el.focus();
      var key = Object.keys(el).filter(function(k){ return k.indexOf('__reactProps') === 0; })[0];
      var handler = key ? el[key].onChange : null;
      if (!handler) throw new Error('找不到 React onChange');
      el.value = ${JSON.stringify(text)};
      handler({ target: el, currentTarget: el });
    })()`);
    await sleep(400);
  }
  async clickAt(x, y) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    }
    await sleep(300);
  }
  async waitFor(expr, timeout = 8000) {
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
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { child, browser };
}

const DIALOG = "[data-slot=dialog-content]";

const openEditor = async (b, name) => {
  await b.goto("/admin/songs/");
  const ok = await b.ev(`(function(){
    var rows = [].slice.call(document.querySelectorAll('tbody tr'));
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].innerText.indexOf(${JSON.stringify(name)}) >= 0) {
        var btn = rows[i].querySelector('button[title=编辑]');
        if (btn) { btn.click(); return 'ok'; }
      }
    }
    return 'not-found';
  })()`);
  if (ok !== "ok") throw new Error(`列表里找不到《${name}》`);
  await b.waitFor(`!!document.querySelector('${DIALOG}')`);
  await sleep(300);
};

const panelText = (b) =>
  b.ev(`(function(){
    var d = document.querySelector('${DIALOG}');
    return d ? d.innerText.replace(/\\n/g, ' | ') : null;
  })()`);

const clickNew = (b) =>
  b.ev(`(function(){
    var ls = [].slice.call(document.querySelectorAll('${DIALOG} label'));
    for (var i = 0; i < ls.length; i++) {
      if (ls[i].textContent.indexOf('标记为NEW') >= 0) {
        ls[i].querySelector('input[type=checkbox]').click();
        return 'ok';
      }
    }
    return 'not-found';
  })()`);

const saveDialog = async (b) => {
  await b.ev(`(function(){
    var bs = [].slice.call(document.querySelectorAll('${DIALOG} button'));
    for (var i = 0; i < bs.length; i++) {
      if (bs[i].textContent.trim() === '保存') { bs[i].click(); return; }
    }
  })()`);
  await b.waitFor(`!document.querySelector('${DIALOG}')`);
  await sleep(1200);
};

const newAtOf = (b, name) =>
  b.ev(`(async function(){
    var token = localStorage.getItem('suzuka.token');
    var r = await fetch('/api/admin/songs', {headers:{Authorization:'Bearer '+token}});
    var d = await r.json();
    var hit = d.songs.filter(function(s){ return s.name === ${JSON.stringify(name)}; })[0];
    return hit ? hit.new_at : 'missing';
  })()`);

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
        SONGLIST_LOGIN_MAX_ATTEMPTS: "10000",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    },
  );

  let browserChild = null;
  try {
    await waitHttp(`${BASE}/api/setup/status`);
    const key = readFileSync(join(DATA, "FIRST_BOOT_KEY.txt"), "utf-8")
      .split("\n")
      .find((row) => row.includes("jz_"))
      .split("：")[1]
      .trim();

    const launched = await launchBrowser();
    browserChild = launched.child;
    const b = launched.browser;

    await b.goto("/login/", 1500);
    await b.ev("document.querySelector('input[type=password]').focus()");
    await b.type(key);
    await b.ev("document.querySelector('button[type=submit]').click()");
    await sleep(2200);
    await b.waitFor("location.pathname.indexOf('/admin') === 0");

    console.log("\n── 倒计时显示");
    await openEditor(b, "AAA验证新歌");
    const freshText = await panelText(b);
    check("NEW 歌曲显示剩余天数", /剩余\s*18\s*天自动取消/.test(freshText), freshText);

    await openEditor(b, "BBB验证普通");
    const plainText = await panelText(b);
    check("非 NEW 歌曲不显示倒计时", !/剩余/.test(plainText), plainText);

    await openEditor(b, "CCC验证过期");
    const staleText = await panelText(b);
    check("过期的 NEW 不显示倒计时", !/剩余/.test(staleText), staleText);
    check(
      "过期歌曲的复选框是未勾选",
      (await b.ev(`(function(){
        var ls = [].slice.call(document.querySelectorAll('${DIALOG} label'));
        for (var i = 0; i < ls.length; i++) {
          if (ls[i].textContent.indexOf('标记为NEW') >= 0) return ls[i].querySelector('input').checked;
        }
        return null;
      })()`)) === false,
    );

    console.log("\n── 单次对话框内 取消→勾上（不该刷新）");
    await openEditor(b, "AAA验证新歌");
    const stampBefore = await newAtOf(b, "AAA验证新歌");
    await clickNew(b);
    await sleep(200);
    await clickNew(b);
    await sleep(200);
    const afterToggleText = await panelText(b);
    await saveDialog(b);
    const stampAfterOneDialog = await newAtOf(b, "AAA验证新歌");
    check("单次对话框内来回勾选，后端时间戳不变", stampAfterOneDialog === stampBefore,
      `${stampBefore} -> ${stampAfterOneDialog}`);
    check("单次对话框内来回勾选，数字不变成 20",
      !/剩余\s*20\s*天/.test(afterToggleText), afterToggleText);

    await openEditor(b, "AAA验证新歌");
    const reopenedText = await panelText(b);
    check("重新打开仍显示原剩余天数", /剩余\s*18\s*天自动取消/.test(reopenedText), reopenedText);
    await b.ev(`document.querySelector('[data-slot=dialog-close]').click()`);
    await sleep(500);

    console.log("\n── 取消保存后再重开（应该刷新）");
    await openEditor(b, "AAA验证新歌");
    await clickNew(b);
    await saveDialog(b);
    check("取消后 new_at 被清空", (await newAtOf(b, "AAA验证新歌")) === null);

    await openEditor(b, "AAA验证新歌");
    const clearedText = await panelText(b);
    check("取消后重开无倒计时", !/剩余/.test(clearedText), clearedText);
    await clickNew(b);
    await saveDialog(b);
    const refreshed = await newAtOf(b, "AAA验证新歌");
    check("重新标记后 new_at 刷新", refreshed !== null && refreshed !== stampBefore,
      `${stampBefore} -> ${refreshed}`);

    await openEditor(b, "AAA验证新歌");
    const remadeText = await panelText(b);
    check("重新标记后显示剩余 20 天", /剩余\s*20\s*天自动取消/.test(remadeText), remadeText);

    console.log("\n── 字号不引入第五档");
    const sizes = await b.ev(`JSON.stringify((function(){
      var set = {};
      [].slice.call(document.querySelectorAll('${DIALOG} *')).forEach(function(el){
        for (var i = 0; i < el.childNodes.length; i++) {
          if (el.childNodes[i].nodeType === 3 && el.childNodes[i].textContent.trim()) {
            set[getComputedStyle(el).fontSize] = 1;
            break;
          }
        }
      });
      return Object.keys(set);
    })())`);
    const dialogSizes = JSON.parse(sizes).sort((a, b) => parseFloat(a) - parseFloat(b));
    check("对话框内字号都在 12/16/21/26 之内",
      dialogSizes.every((s) => ["12px", "16px", "21px", "26px"].includes(s)),
      dialogSizes.join(", "));

    console.log("\n── 新增时相似歌名提示");

    const openAdd = async () => {
      await b.goto("/admin/songs/");
      await b.ev(`(function(){
        var bs = [].slice.call(document.querySelectorAll('button'));
        for (var i = 0; i < bs.length; i++) {
          if (bs[i].textContent.trim() === '新增歌曲') { bs[i].click(); return 'ok'; }
        }
        return 'not-found';
      })()`);
      await b.waitFor(`!!document.querySelector('${DIALOG}')`);
      await sleep(300);
    };

    const warning = () =>
      b.ev(`(function(){
        var d = document.querySelector('${DIALOG}');
        if (!d) return null;
        var ps = [].slice.call(d.querySelectorAll('p'));
        for (var i = 0; i < ps.length; i++) {
          if (ps[i].textContent.indexOf('相似歌曲') >= 0) return ps[i].textContent.replace(/\\s+/g, ' ').trim();
        }
        return null;
      })()`);

    const inputFor = (label) => `(function(){
      var fs = [].slice.call(document.querySelectorAll('${DIALOG} label, ${DIALOG} div'));
      for (var i = 0; i < fs.length; i++) {
        var s = fs[i].querySelector(':scope > span');
        if (s && s.textContent.replace('*','').trim() === ${JSON.stringify(label)}) return fs[i].querySelector('input');
      }
      return null;
    })()`;

    const typeName = async (text) => {
      await b.ev(`(${inputFor("歌名")}).focus()`);
      await b.ev(`(${inputFor("歌名")}).select()`);
      await b.send("Input.insertText", { text });
      await sleep(400);
    };

    const geometry = () =>
      b.ev(`JSON.stringify((function(){
        var d = document.querySelector('${DIALOG}');
        var box = d.getBoundingClientRect();
        var inputs = [].slice.call(d.querySelectorAll('input[type=text], input:not([type])'));
        var name = inputs[0];
        var rows = [].slice.call(d.querySelectorAll('input, select, [data-open=true]')).map(function(el){
          var r = el.getBoundingClientRect();
          return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
        });
        var footer = d.querySelector('button[type=submit]');
        var fr = footer.getBoundingClientRect();
        return {
          dialog: [Math.round(box.width), Math.round(box.height)],
          name: name ? [Math.round(name.getBoundingClientRect().left), Math.round(name.getBoundingClientRect().width)] : null,
          rows: rows,
          submit: [Math.round(fr.left), Math.round(fr.top)]
        };
      })())`);

    await openAdd();
    check("新增对话框：未输入时不提示", (await warning()) === null);

    const before = JSON.parse(await geometry());
    check("对话框宽度为原来的 150%", before.dialog[0] === 768, `${before.dialog[0]}px`);
    check("歌名占满整行", before.name && before.name[1] > before.dialog[0] * 0.85, JSON.stringify(before.name));

    const labelFor = (label) => `(function(){
      var fs = [].slice.call(document.querySelectorAll('${DIALOG} label, ${DIALOG} div'));
      for (var i = 0; i < fs.length; i++) {
        var s = fs[i].querySelector(':scope > span');
        if (s && s.textContent.replace('*','').trim() === ${JSON.stringify(label)}) return fs[i].querySelector('input, select');
      }
      return null;
    })()`;

    const tops = JSON.parse(await b.ev(`JSON.stringify((function(){
      var pick = function(label){
        var fs = [].slice.call(document.querySelectorAll('${DIALOG} label, ${DIALOG} div'));
        for (var i = 0; i < fs.length; i++) {
          var s = fs[i].querySelector(':scope > span');
          if (s && s.textContent.replace('*','').trim() === label) return fs[i].querySelector('input, select');
        }
        return null;
      };
      var out = {};
      ['歌名','歌手','语言','曲风','付费','备注'].forEach(function(l){
        var el = pick(l);
        if (!el) return;
        var r = el.getBoundingClientRect();
        out[l] = [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)];
      });
      return out;
    })())`));

    const vOverlap = (a, b) => Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    const sameRow = (a, b) => vOverlap(a, b) > 0 && a[0] !== b[0];

    check("歌手与语言同一行", sameRow(tops["歌手"], tops["语言"]), JSON.stringify([tops["歌手"], tops["语言"]]));
    check("曲风与付费同一行", sameRow(tops["曲风"], tops["付费"]), JSON.stringify([tops["曲风"], tops["付费"]]));
    check("歌名在歌手之上", tops["歌名"][1] < tops["歌手"][1], `歌名=${tops["歌名"][1]} 歌手=${tops["歌手"][1]}`);
    check("备注在曲风之下", tops["备注"][1] > tops["曲风"][1], `备注=${tops["备注"][1]} 曲风=${tops["曲风"][1]}`);

    const area = () => b.ev(`(function(){
      var panel = document.querySelector('${DIALOG} .min-h-20');
      if (!panel) return 'missing';
      var r = panel.getBoundingClientRect();
      var box = document.querySelector('${DIALOG}').getBoundingClientRect();
      var pinnedLabel = null;
      var ls = [].slice.call(document.querySelectorAll('${DIALOG} label'));
      for (var i = 0; i < ls.length; i++) {
        if (ls[i].textContent.indexOf('标记为置顶') >= 0) pinnedLabel = ls[i];
      }
      return JSON.stringify({
        height: Math.round(r.height),
        top: Math.round(r.top),
        bottomGap: Math.round(box.bottom - r.bottom),
        belowPin: pinnedLabel ? Math.round(r.top - pinnedLabel.getBoundingClientRect().bottom) : null
      });
    })()`);

    const areaBefore = JSON.parse(await area());
    check("提示区最少 4 行高度", areaBefore.height >= 80, `${areaBefore.height}px`);
    check("提示区在「标记为置顶」下方", areaBefore.belowPin !== null && areaBefore.belowPin >= 0,
      JSON.stringify(areaBefore));

    await typeName("稻香");
    eq("完全相同 → 提示", await warning(), "请注意，当前歌单已有相似歌曲：稻香 - 周杰伦");

    const shot = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(pathJoin(WORK, "dialog.png"), Buffer.from(shot.result.data, "base64"));

    const after = JSON.parse(await geometry());
    const areaAfter = JSON.parse(await area());
    check("提示出现后对话框尺寸不变", JSON.stringify(after.dialog) === JSON.stringify(before.dialog),
      `${JSON.stringify(before.dialog)} → ${JSON.stringify(after.dialog)}`);
    check("提示出现后歌名输入框不位移、不变宽", JSON.stringify(after.name) === JSON.stringify(before.name),
      `${JSON.stringify(before.name)} → ${JSON.stringify(after.name)}`);
    check("提示出现后所有字段行不位移", JSON.stringify(after.rows) === JSON.stringify(before.rows));
    check("提示出现后保存按钮不位移", JSON.stringify(after.submit) === JSON.stringify(before.submit),
      `${JSON.stringify(before.submit)} → ${JSON.stringify(after.submit)}`);
    check("提示出现后提示区高度不变", areaAfter.height === areaBefore.height,
      `${areaBefore.height} → ${areaAfter.height}`);

    await typeName("稻香啊");
    check("多一个字符 → 不提示", (await warning()) === null);

    await typeName("稻");
    check("少一个字符 → 不提示", (await warning()) === null);

    await typeName("晴天");
    check("完全不同 → 不提示", (await warning()) === null);

    await typeName("mojito");
    eq("大小写不同 → 提示（保留了原文）", await warning(), "请注意，当前歌单已有相似歌曲：Mojito - 周杰伦");

    await typeName("青花瓷");
    eq("合唱歌手用 / 连接展示", await warning(), "请注意，当前歌单已有相似歌曲：青花瓷 - 林俊杰/蔡卓妍");

    await b.ev(`document.querySelector('[data-slot=dialog-close]').click()`);
    await sleep(500);

    console.log("\n── 编辑时不做相似判断");
    await openEditor(b, "AAA验证新歌");
    await typeName("稻香");
    check("编辑已有歌曲时不提示相似", (await warning()) === null);
    await b.ev(`document.querySelector('[data-slot=dialog-close]').click()`);
    await sleep(500);

    console.log("\n── 歌手输入框");
    await openAdd();
    const singerInput = `(function(){
      var fs = [].slice.call(document.querySelectorAll('${DIALOG} label, ${DIALOG} div'));
      for (var i = 0; i < fs.length; i++) {
        var s = fs[i].querySelector(':scope > span');
        if (s && s.textContent.trim() === '歌手') return fs[i].querySelector('input');
      }
      return null;
    })()`;

    const box = JSON.parse(await b.ev(`(function(){
      var r = (${singerInput}).getBoundingClientRect();
      return JSON.stringify({x: r.left + r.width / 2, y: r.top + r.height / 2});
    })()`));
    await b.clickAt(box.x, box.y);
    await sleep(500);
    const allCount = await b.ev(`document.querySelectorAll('${DIALOG} div[data-open=true] button').length`);
    check("聚焦即展示全部歌手", allCount === 4, `实际 ${allCount}`);

    await b.setInput(singerInput, "周");
    const zhouOptions = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('${DIALOG} div[data-open=true] button')).map(function(x){return x.textContent;}))`);
    check("输入后按包含过滤", JSON.parse(zhouOptions).length === 1 && JSON.parse(zhouOptions)[0] === "周杰伦", zhouOptions);

    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('${DIALOG} div[data-open=true] button'));
      for (var i = 0; i < bs.length; i++) { if (bs[i].textContent === '周杰伦') { bs[i].click(); return; } }
    })()`);
    await sleep(400);
    eq("点选后写入输入框", await b.ev(`(${singerInput}).value`), "周杰伦");
    check("点选后收起候选列表", (await b.ev(`document.querySelectorAll('${DIALOG} div[data-open=true] button').length`)) === 0);

    await b.clickAt(box.x, box.y);
    await sleep(400);
    const opened = await b.ev(`JSON.stringify([].slice.call(document.querySelectorAll('${DIALOG} div[data-open=true] button')).map(function(x){return x.textContent;}))`);
    check("再次点击重新展开候选", JSON.parse(opened).length === 4, opened);
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('${DIALOG} div[data-open=true] button'));
      for (var i = 0; i < bs.length; i++) { if (bs[i].textContent === '蔡卓妍') { bs[i].click(); return; } }
    })()`);
    await sleep(300);
    eq("可以换成另一位歌手", await b.ev(`(${singerInput}).value`), "蔡卓妍");

    await b.ev("document.querySelector('[data-slot=dialog-close]').click()");
    await sleep(500);

    console.log("\n── 字段分组与文案");
    await openEditor(b, "AAA验证新歌");
    const finalText = await panelText(b);
    check("「排序标记」分组已去掉", !finalText.includes("排序标记"), finalText);
    check("文案为「标记为NEW」", finalText.includes("标记为NEW"), finalText);
    check("文案为「标记为置顶」", finalText.includes("标记为置顶"), finalText);
    check("已删「20 天后自动取消，与置顶同时开启时优先」",
      !finalText.includes("与置顶同时开启时优先"), finalText);
    check("已删「不过期，需手动取消」", !finalText.includes("不过期，需手动取消"), finalText);
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}

main();
