import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const FIXTURE = join(BACKEND, "tests", "fixtures", "upstream_690.json");

const API_PORT = 8041;
const CDP_PORT = 9363;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-sync-verify");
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

const upstream = JSON.parse(readFileSync(FIXTURE, "utf-8")).data.songs;

const REMOVED = upstream[0];
const MERGED = upstream[1];
const CONFLICT = upstream[2];
const EXTRA_UPSTREAM_ID = 999000001;


function baselineOf(item, patch = {}) {
  return { ...item, ...patch };
}

function localSong(item, seq, { baseline = null, ...fields } = {}) {
  const stamp = "2026-09-01T00:00:00+00:00";
  const record = {
    id: `s_${String(seq).padStart(10, "0")}`,
    seq,
    name: item.name,
    singer: item.singer,
    language: item.language,
    style: item.style,
    pay: item.pay ?? null,
    guard: item.guard ?? 0,
    remark: item.remark ?? null,
    video: item.video ?? null,
    first: item.first ?? "",
    visible: true,
    origin: "upstream",
    upstream_id: item.id,
    upstream_raw: baseline ?? item,
    rev: 1,
    created_at: stamp,
    added_at: stamp,
    updated_at: stamp,
    updated_by: null,
  };
  return { ...record, ...fields };
}

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
  cpSync(join(REPO, "data", "settings.json"), join(DATA, "settings.json"));

  const records = [];
  let seq = 0;

  for (const item of upstream) {
    if (item.id === REMOVED.id) continue;
    seq += 1;

    if (item.id === MERGED.id) {
      records.push(
        localSong(item, seq, {
          baseline: baselineOf(item, { style: "旧风格", pay: null }),
          style: "旧风格",
          pay: null,
        }),
      );
      continue;
    }

    if (item.id === CONFLICT.id) {
      records.push(
        localSong(item, seq, {
          baseline: baselineOf(item, { style: "基线风格", remark: null }),
          style: "本地风格",
          remark: "本地备注",
        }),
      );
      continue;
    }

    records.push(localSong(item, seq));
  }

  seq += 1;
  records.push(
    localSong(
      {
        id: EXTRA_UPSTREAM_ID,
        name: "上游多出来的歌",
        singer: "测试歌手",
        language: "国语",
        style: "流行",
        pay: null,
        guard: 0,
        remark: null,
        video: null,
        first: "S",
      },
      seq,
    ),
  );

  writeFileSync(
    join(DATA, "songs.json"),
    JSON.stringify(
      {
        schema_version: 1,
        revision: 1,
        updated_at: "2026-09-01T00:00:00+00:00",
        updated_by: null,
        songs: records,
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(DATA, "users.json"),
    JSON.stringify({ schema_version: 1, revision: 0, users: [] }),
  );
  writeFileSync(
    join(DATA, "sessions.json"),
    JSON.stringify({ schema_version: 1, revision: 0, sessions: [] }),
  );
  writeFileSync(
    join(DATA, "_meta.json"),
    JSON.stringify({
      schema_version: 1,
      install_id: "syncverify000000",
      bootstrapped_at: "2026-09-01T00:00:00+00:00",
    }),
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
  async clickAt(x, y) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
    await sleep(300);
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
    await sleep(300);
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
      "--window-size=1600,1000",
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
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { child, browser };
}

const ROWS = `[].slice.call(document.querySelectorAll('main [class*="max-h-"] > div'))`;

const rowInfo = (b) =>
  b.ev(`JSON.stringify(${ROWS}.map(function(row){
    var badge = row.querySelector('span[class*="bg-tint-"]');
    var box = row.querySelector('input[type=checkbox]');
    var name = row.querySelector('span.font-medium');
    var button = row.querySelector('button');
    return {
      badge: badge ? badge.textContent.trim() : null,
      checked: box ? box.checked : null,
      disabled: box ? box.disabled : null,
      name: name ? name.textContent.trim() : null,
      action: button ? button.textContent.trim() : null
    };
  }))`);

async function main() {
  prepareData();

  const server = spawn(
    PYTHON,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(API_PORT), "--log-level", "info"],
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
    await waitHttp(`${BASE}/api/health`);

    const key = readFileSync(join(DATA, "FIRST_BOOT_KEY.txt"), "utf-8")
      .split("\n")
      .find((r) => r.includes("jz_"))
      .split("：")[1]
      .trim();

    const launched = await launchBrowser();
    browserChild = launched.child;
    const b = launched.browser;

    await b.goto("/login/", 1500);
    await b.ev("document.querySelector('input[type=password]').focus()");
    await b.send("Input.insertText", { text: key });
    await sleep(200);
    await b.ev("document.querySelector('button[type=submit]').click()");
    await sleep(2500);
    await b.waitFor("location.pathname.indexOf('/admin') === 0");

    console.log("\n── 抓取预览");
    await b.goto("/admin/sync/");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.indexOf('抓取预览') >= 0) { bs[i].click(); return; }
      }
    })()`);
    const ready = await b.waitFor(`${ROWS}.length > 0`, 25000);
    check("预览渲染出待同步列表", ready);

    const rows = JSON.parse(await rowInfo(b));
    const byBadge = (label) => rows.filter((r) => r.badge === label);


    console.log("\n── 四类条目");
    eq("上游已删除 1 条", byBadge("上游已删除").length, 1);
    eq("上游新增 1 条", byBadge("上游新增").length, 1);
    eq("上游有变动 1 条", byBadge("上游有变动").length, 1);
    eq("需要解冲突 1 条", byBadge("需要解冲突").length, 1);

    const removedRow = byBadge("上游已删除")[0];
    const newRow = byBadge("上游新增")[0];
    const mergeRow = byBadge("上游有变动")[0];
    const conflictRow = byBadge("需要解冲突")[0];

    check("上游已删除默认不勾选", removedRow.checked === false, JSON.stringify(removedRow));
    check("上游新增默认勾选", newRow.checked === true);
    check("上游有变动默认勾选", mergeRow.checked === true);
    check("需要解冲突默认不勾选", conflictRow.checked === false);
    check("冲突条目带「解冲突」按钮", conflictRow.action === "解冲突", String(conflictRow.action));
    eq("冲突条目列出了差异字段", conflictRow.name, CONFLICT.name);

    console.log("\n── 行内差异");
    const diffs = JSON.parse(await b.ev(`JSON.stringify(${ROWS}.map(function(row){
      var badge = row.querySelector('span[class*="bg-tint-"]');
      var lines = [].slice.call(row.querySelectorAll('li')).map(function(li){
        return li.innerText.replace(/\\s+/g, ' ').trim();
      });
      return { badge: badge ? badge.textContent.trim() : null, lines: lines };
    }))`));

    const mergeDiff = diffs.find((d) => d.badge === "上游有变动");
    const conflictDiff = diffs.find((d) => d.badge === "需要解冲突");

    check("蓝色条目展示了具体差异", mergeDiff && mergeDiff.lines.length > 0, JSON.stringify(mergeDiff));
    if (mergeDiff) {
      const joined = mergeDiff.lines.join(" | ");
      check("蓝色显示「本地值 → 上游值」", joined.includes("→"), joined);
      check("蓝色标出改动的字段名", mergeDiff.lines.some((l) => l.startsWith("曲风")), joined);
      check("蓝色带上了旧值", joined.includes("旧风格"), joined);
      check("蓝色带上了新值", joined.includes(MERGED.style), joined);
    }

    check("黄色条目展示了具体差异", conflictDiff && conflictDiff.lines.length > 0, JSON.stringify(conflictDiff));
    if (conflictDiff) {
      const joined = conflictDiff.lines.join(" | ");
      check("黄色显示基线", joined.includes("基线"), joined);
      check("黄色显示本地", joined.includes("本地"), joined);
      check("黄色显示上游", joined.includes("上游"), joined);
      check("黄色带上了三个值", joined.includes("基线风格") && joined.includes("本地风格") && joined.includes(CONFLICT.style), joined);
    }

    const shot = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "sync-list.png"), Buffer.from(shot.result.data, "base64"));

    console.log("\n── 全选按钮");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.trim() === '只选新增') { bs[i].click(); return; }
      }
    })()`);
    await sleep(400);
    const afterNew = JSON.parse(await rowInfo(b));
    check("「只选新增」只勾上绿色条目", afterNew.filter((r) => r.checked).length === 1, JSON.stringify(afterNew.map((r) => [r.badge, r.checked])));

    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.trim() === '全选所有') { bs[i].click(); return; }
      }
    })()`);
    await sleep(400);
    const afterAll = JSON.parse(await rowInfo(b));
    check("「全选所有」勾上删除/新增/变动三类", afterAll.filter((r) => r.checked).length === 3, JSON.stringify(afterAll.map((r) => [r.badge, r.checked])));

    console.log("\n── 解冲突对话框");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.trim() === '解冲突') { bs[i].click(); return; }
      }
    })()`);
    await b.waitFor(`!!document.querySelector('[data-slot=dialog-content]')`);
    await sleep(400);

    const dialog = `document.querySelector('[data-slot=dialog-content]')`;
    const table = JSON.parse(await b.ev(`JSON.stringify((function(){
      var d = ${dialog};
      var out = [];
      [].slice.call(d.querySelectorAll('tbody tr')).forEach(function(tr){
        var tds = tr.querySelectorAll('td');
        var radios = tr.querySelectorAll('input[type=radio]');
        var text = tr.querySelector('input:not([type=radio])');
        out.push({
          field: tds[0].textContent.trim(),
          baseline: tds[1].textContent.trim(),
          local: tds[2].textContent.trim(),
          upstream: tds[3].textContent.trim(),
          options: [].slice.call(radios).map(function(r){ return r.checked; }),
          custom: text ? text.value : null
        });
      });
      return out;
    })())`));

    check("对话框列出逐字段差异", table.length >= 2, JSON.stringify(table.map((r) => r.field)));
    const styleRow = table.find((r) => r.field === "曲风");
    check("曲风行显示基线/当前/上游三列", Boolean(styleRow), JSON.stringify(table));
    if (styleRow) {
      eq("曲风默认选「用当前」", styleRow.options, [true, false, false]);
    }

    const switchTo = (field, index) =>
      b.ev(`(function(){
        var d = ${dialog};
        var rows = [].slice.call(d.querySelectorAll('tbody tr'));
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].querySelectorAll('td')[0].textContent.trim() === ${JSON.stringify(field)}) {
            rows[i].querySelectorAll('input[type=radio]')[${index}].click();
            return 'ok';
          }
        }
        return 'not-found';
      })()`);

    eq("曲风切到「用上游」", await switchTo("曲风", 1), "ok");
    await sleep(300);
    const afterUpstream = JSON.parse(await b.ev(`JSON.stringify((function(){
      var d = ${dialog};
      var rows = [].slice.call(d.querySelectorAll('tbody tr'));
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].querySelectorAll('td')[0].textContent.trim() === '曲风') {
          var t = rows[i].querySelector('input:not([type=radio])');
          return t ? t.value : null;
        }
      }
      return null;
    })())`));
    eq("选「用上游」会把上游值填进自定义框", afterUpstream, CONFLICT.style);

    eq("备注切到「自定义」", await switchTo("备注", 2), "ok");
    await sleep(300);
    const remarkInput = `(function(){
      var d = ${dialog};
      var rows = [].slice.call(d.querySelectorAll('tbody tr'));
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].querySelectorAll('td')[0].textContent.trim() === '备注') {
          return rows[i].querySelector('input:not([type=radio])');
        }
      }
      return null;
    })()`;
    await b.setInput(remarkInput, "手工折中的备注");
    await sleep(300);

    await b.ev(`(function(){
      var d = ${dialog};
      var bs = [].slice.call(d.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.trim() === '保存解冲突结果') { bs[i].click(); return; }
      }
    })()`);
    await sleep(800);
    check("保存后对话框关闭", !(await b.ev(`!!document.querySelector('[data-slot=dialog-content]')`)));

    const afterResolve = JSON.parse(await rowInfo(b));
    const conflictAfter = afterResolve.find((r) => r.badge === "需要解冲突");
    check("冲突条目变为已勾选且不可手动改", conflictAfter.checked === true && conflictAfter.disabled === true, JSON.stringify(conflictAfter));

    console.log("\n── 应用同步");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.indexOf('确认同步') >= 0) { bs[i].click(); return; }
      }
    })()`);
    await b.waitFor(`!!document.querySelector('[data-sonner-toast]')`, 15000);
    const toastText = await b.ev(`(function(){
      var t = document.querySelector('[data-sonner-toast]');
      return t ? t.innerText.replace(/\\n/g,' ') : null;
    })()`);
    check("出现同步结果提示", typeof toastText === "string" && toastText.length > 0, String(toastText));
    await sleep(1500);

    const readDoc = () => JSON.parse(readFileSync(join(DATA, "songs.json"), "utf-8"));
    let doc = readDoc();
    for (let i = 0; i < 20; i++) {
      if (!doc.songs.some((s) => s.upstream_id === EXTRA_UPSTREAM_ID)) break;
      await sleep(250);
      doc = readDoc();
    }
    const byUpstream = (uid) => doc.songs.find((s) => s.upstream_id === uid);

    console.log("\n── 落库结果");
    check("勾选的上游已删除项被移除", !byUpstream(EXTRA_UPSTREAM_ID), "本地多出来的那首应当消失");
    check("未勾选的不受影响", Boolean(byUpstream(REMOVED.id)), "Mojito 只是上游没了，本地该留着");

    const merged = byUpstream(MERGED.id);
    check("可合并项已按上游更新", merged && merged.style === MERGED.style, merged ? `${merged.style} vs ${MERGED.style}` : "没找到");
    check("合并推进了基点", merged && merged.upstream_raw.style === MERGED.style, merged ? merged.upstream_raw.style : "");

    const conflicted = byUpstream(CONFLICT.id);
    check("冲突-曲风采用上游值", conflicted && conflicted.style === CONFLICT.style, conflicted ? `${conflicted.style} vs ${CONFLICT.style}` : "");
    check("冲突-备注采用自定义值", conflicted && conflicted.remark === "手工折中的备注", conflicted ? String(conflicted.remark) : "");
    check("冲突也推进了基点", conflicted && conflicted.upstream_raw.style === CONFLICT.style);

    check("重新编号连续", doc.songs.every((s, i) => s.seq === i + 1));
    check("生成了删除前的备份", existsSync(join(DATA, "backups")));

    console.log("\n── 再抓一次应该干净");
    await b.goto("/admin/sync/");
    await b.ev(`(function(){
      var bs = [].slice.call(document.querySelectorAll('button'));
      for (var i = 0; i < bs.length; i++) {
        if (bs[i].textContent.indexOf('抓取预览') >= 0) { bs[i].click(); return; }
      }
    })()`);
    await b.waitFor(`document.body.innerText.indexOf('已是最新') >= 0 || document.body.innerText.indexOf('待同步列表') >= 0`, 25000);
    await sleep(600);
    const second = JSON.parse(await rowInfo(b));
    check("同步后没有残留的待办项", second.length === 0, JSON.stringify(second.map((r) => [r.badge, r.name])));
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}

main();
