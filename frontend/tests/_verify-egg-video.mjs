import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const API_PORT = 8091;
const CDP_PORT = 9493;
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-eggvideo-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");

const COVER = "egg-111111111111.webp";
const AVATAR = "egg-222222222222.webp";
const LONG_TITLE =
  "想要上演一出疯狂的独角戏 | 「大女優さん / いよわ」【四时小路】这个标题故意写得很长用来验证省略号真的会截断";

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
  x: 0.66,
  y: 0.48,
  kind: "note",
  text: "找到我啦",
  image: "",
  url: "",
  cover: "",
  avatar: "",
  title: "",
  date: "",
  duration: 0,
  size: 23,
};
const VIDEO_EGG = {
  id: "egg-video",
  x: 0.84,
  y: 0.7,
  kind: "bilibili",
  text: "",
  image: "",
  url: "https://www.bilibili.com/video/BV1irbN6DEYs",
  cover: COVER,
  avatar: AVATAR,
  title: LONG_TITLE,
  date: "2026-09-07",
  duration: 213,
  size: 64,
};

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
  cpSync(join(ASSETS, "scene-b-3200.webp"), join(ASSETS, COVER));
  cpSync(join(ASSETS, "avatar.webp"), join(ASSETS, AVATAR));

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
    JSON.stringify({ schema_version: 1, install_id: "eggvideoverify0", bootstrapped_at: stamp }),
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

    await b.goto("/", 3400);
    await b.waitFor(`document.querySelectorAll('.song-row').length > 0`);
    eq("切到介绍页", await b.ev(SCREEN_TO_INTRO), "ok");
    await sleep(1500);

    console.log("\n── 圆环中间没有遮罩");
    const ring = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('.egg-ring');
      var c = getComputedStyle(r);
      return { bg: c.backgroundColor, shadow: c.boxShadow, dashed: c.borderTopStyle };
    })())`));
    eq("圆环内部透明", ring.bg, "rgba(0, 0, 0, 0)");
    check("保留内侧描边", ring.shadow.includes("inset"), ring.shadow);
    eq("还是白色虚线", ring.dashed, "dashed");

    const sizing = JSON.parse(await b.ev(`JSON.stringify({
      rings: [].slice.call(document.querySelectorAll('.egg-ring')).map(function(r){
        return Math.round(parseFloat(getComputedStyle(r).width));
      }),
      hits: [].slice.call(document.querySelectorAll('.egg-point')).map(function(p){
        return Math.round(parseFloat(getComputedStyle(p).width));
      })
    })`));
    eq("每颗彩蛋按自己的尺寸渲染", sizing.rings, [23, 64]);
    eq("命中区域不小于 44px", sizing.hits, [44, 64]);

    console.log("\n── B站卡片外观");
    eq("点开视频彩蛋", await b.ringClick(1), "ok");
    const card = JSON.parse(await b.ev(`JSON.stringify((function(){
      var v = document.querySelector('.egg-video');
      if (!v) return { found: false };
      var c = getComputedStyle(v);
      return {
        found: true,
        bg: c.backgroundColor,
        bgImage: c.backgroundImage,
        colour: c.color,
        blur: c.backdropFilter || c.webkitBackdropFilter,
        radius: c.borderTopLeftRadius,
        href: v.getAttribute('href')
      };
    })())`));
    check("卡片渲染出来了", card.found, JSON.stringify(card));
    eq("底色是介绍页同款深墨绿", card.bg, "rgba(6, 18, 12, 0.57)");
    eq("没有渐变", card.bgImage, "none");
    eq("文字是白色", card.colour, "rgb(255, 255, 255)");
    check("保留轻模糊", String(card.blur).includes("blur(10px)"), String(card.blur));
    eq("保留圆角", card.radius, "16px");
    check("卡片还是 B站外链", String(card.href).includes("bilibili.com"), String(card.href));

    const placement = JSON.parse(await b.ev(`JSON.stringify((function(){
      var ring = document.querySelectorAll('.egg-ring')[1];
      ring.style.animation = 'none';
      ring.style.rotate = '0deg';
      var rc = ring.getBoundingClientRect();
      var bubble = document.querySelector('.egg-bubble').getBoundingClientRect();
      return {
        ring: Math.round(rc.width),
        clearX: Math.round(Math.max(rc.left - bubble.right, bubble.left - rc.right)),
        clearY: Math.round(Math.max(rc.top - bubble.bottom, bubble.top - rc.bottom)),
        overlap: !(bubble.right <= rc.left || bubble.left >= rc.right ||
          bubble.bottom <= rc.top || bubble.top >= rc.bottom)
      };
    })())`));
    check("气泡不压在圆圈上", !placement.overlap, JSON.stringify(placement));

    console.log("\n── 上半部分：封面 + 右下角时长");
    const cover = JSON.parse(await b.ev(`JSON.stringify((function(){
      var box = document.querySelector('.egg-video-cover');
      var img = box && box.querySelector('img');
      var d = document.querySelector('.egg-video-duration');
      var result = {
        coverImage: !!img && (img.getAttribute('src') || '').includes('/static/'),
        duration: d ? d.textContent : null,
        bg: d ? getComputedStyle(d).backgroundColor : null,
        colour: d ? getComputedStyle(d).color : null
      };
      if (d) {
        var r = d.getBoundingClientRect();
        var c = box.getBoundingClientRect();
        result.rightGap = Math.round(c.right - r.right);
        result.bottomGap = Math.round(c.bottom - r.bottom);
      }
      return result;
    })())`));
    check("封面用的是本地图", cover.coverImage, JSON.stringify(cover));
    eq("时长显示为 3:33", cover.duration, "3:33");
    check(
      "时长贴在封面右下角",
      cover.rightGap >= 0 && cover.rightGap <= 12 && cover.bottomGap >= 0 && cover.bottomGap <= 12,
      `right=${cover.rightGap} bottom=${cover.bottomGap}`,
    );
    eq("时长徽章是深底白字", [cover.bg, cover.colour], ["rgba(0, 0, 0, 0.72)", "rgb(255, 255, 255)"]);

    console.log("\n── 下半部分：头像 + 两行文字");
    const body = JSON.parse(await b.ev(`JSON.stringify((function(){
      var av = document.querySelector('.egg-video-avatar');
      var img = av && av.querySelector('img');
      var t = document.querySelector('.egg-video-title');
      var d = document.querySelector('.egg-video-date');
      if (!av || !t || !d) return { found: false };
      var ar = av.getBoundingClientRect();
      var tr = t.getBoundingClientRect();
      var ts = getComputedStyle(t);
      var ds = getComputedStyle(d);
      return {
        found: true,
        avatarRound: getComputedStyle(av).borderTopLeftRadius,
        avatarImage: !!img && (img.getAttribute('src') || '').includes('/static/'),
        avatarLeftOfText: ar.right <= tr.left + 1,
        titleWhiteSpace: ts.whiteSpace,
        titleOverflow: ts.textOverflow,
        titleClipped: t.scrollWidth > t.clientWidth,
        titleSize: parseFloat(ts.fontSize),
        dateSize: parseFloat(ds.fontSize),
        date: d.textContent,
        oldArrow: !!document.querySelector('.egg-video-go'),
        oldMeta: !!document.querySelector('.egg-video-meta')
      };
    })())`));
    check("卡片下半部分渲染完整", body.found, JSON.stringify(body));
    eq("头像是圆的", body.avatarRound, "999px");
    check("头像用的是本地图", body.avatarImage, JSON.stringify(body));
    check("头像在文字左边", body.avatarLeftOfText);
    eq("标题单行省略", [body.titleWhiteSpace, body.titleOverflow], ["nowrap", "ellipsis"]);
    check("超长标题真的被截断", body.titleClipped);
    check("日期字号小于标题", body.dateSize < body.titleSize, `${body.dateSize} < ${body.titleSize}`);
    eq("日期显示正确", body.date, "2026-09-07");
    check("旧的箭头与 meta 已移除", !body.oldArrow && !body.oldMeta);

    console.log("\n── 图文气泡同款配色");
    await b.ringClick(1);
    eq("点开图文彩蛋", await b.ringClick(0), "ok");
    const note = JSON.parse(await b.ev(`JSON.stringify((function(){
      var n = document.querySelector('.egg-note');
      if (!n) return { found: false };
      var t = document.querySelector('.egg-note-text');
      return {
        found: true,
        bg: getComputedStyle(n).backgroundColor,
        bgImage: getComputedStyle(n).backgroundImage,
        colour: t ? getComputedStyle(t).color : null
      };
    })())`));
    eq("图文气泡底色一致", note.bg, "rgba(6, 18, 12, 0.57)");
    eq("图文气泡也没有渐变", note.bgImage, "none");
    eq("图文文字是白色", note.colour, "rgb(255, 255, 255)");

    await b.ringClick(0);
    await b.ringClick(1);
    await sleep(400);
    const box = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('.egg-video').getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    })())`));
    const shot = await b.send("Page.captureScreenshot", {
      format: "png",
      clip: { ...box, scale: 3 },
    });
    writeFileSync(join(WORK, "egg-video-card.png"), Buffer.from(shot.result.data, "base64"));

    const wide = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, "egg-video-page.png"), Buffer.from(wide.result.data, "base64"));
    console.log(`\n   卡片特写：${join(WORK, "egg-video-card.png")}`);
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n${"=".repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}


main();
