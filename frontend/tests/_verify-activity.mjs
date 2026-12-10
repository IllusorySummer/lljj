import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const BACKEND = join(REPO, "backend");
const PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const API_PORT = Number(process.env.ACTIVITY_API_PORT ?? 8074);
const CDP_PORT = Number(process.env.ACTIVITY_CDP_PORT ?? 9396);
const BASE = `http://127.0.0.1:${API_PORT}`;
const WORK = join(tmpdir(), "songlist-activity-verify");
const DATA = join(WORK, "data");
const ASSETS = join(WORK, "assets");
const PROFILE = join(WORK, "edge-profile");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PREVIEW_IMAGE = ".yarl__slide_current .yarl__slide_image";
const PREVIEW_ZOOM = "parseFloat(getComputedStyle(document.querySelector('.yarl__slide_current .yarl__slide_wrapper')).transform.split('(')[1]) || 1";
const PREVIEW_TRANSFORM = "getComputedStyle(document.querySelector('.yarl__slide_current .yarl__slide_wrapper')).transform";
let passed = 0;
let failed = 0;
const failures = [];

function check(label, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function eq(label, actual, expected) {
  check(label, JSON.stringify(actual) === JSON.stringify(expected), `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
}

async function waitHttp(url, tries = 90) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await sleep(300);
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
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const item = this.pending.get(message.id);
        clearTimeout(item.timer);
        item.resolve(message);
        this.pending.delete(message.id);
      }
    };
  }

  send(method, params = {}, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, timeout);
      this.pending.set(id, { resolve, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async ev(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.result?.exceptionDetails) {
      throw new Error(result.result.exceptionDetails.exception?.description || "页面执行失败");
    }
    return result.result?.result?.value;
  }

  async goto(path, settle = 500) {
    await this.send("Page.navigate", { url: BASE + path });
    await sleep(settle);
  }

  async waitFor(expression, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.ev(expression)) return;
      await sleep(100);
    }
    throw new Error(`等待超时：${expression}`);
  }

  async moveTo(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  }

  async click(x, y) {
    await this.moveTo(x, y);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  async clickSelector(selector) {
    const point = JSON.parse(await this.ev(`JSON.stringify((function(){
      var el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2};
    })())`));
    if (!point) throw new Error(`找不到元素 ${selector}`);
    await this.click(point.x, point.y);
  }

  async key(key, code, windowsVirtualKeyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode });
    }
    await sleep(150);
  }

  async shot(name) {
    const result = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(WORK, `${name}.png`), Buffer.from(result.result.data, "base64"));
  }
}

async function launchBrowser() {
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const child = spawn(
    EDGE,
    ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, "--window-size=1440,900", "about:blank"],
    { stdio: "ignore" },
  );
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
    } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error("无法连接浏览器");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => { ws.onopen = resolve; });
  const browser = new Browser(ws);
  await browser.send("Page.enable");
  await browser.send("Runtime.enable");
  await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  return { child, browser };
}

function prepareData() {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  mkdirSync(DATA, { recursive: true });
  cpSync(join(REPO, "data", "settings.json"), join(DATA, "settings.json"));
  const settings = JSON.parse(readFileSync(join(DATA, "settings.json"), "utf-8"));
  settings.activity = { ...settings.activity, show_delay_seconds: 3, restore_filter_on_open: true };
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));
  cpSync(join(REPO, "data", "songs.json"), join(DATA, "songs.json"));
  cpSync(join(REPO, "assets", "dist"), ASSETS, { recursive: true });
  cpSync(join(REPO, "assets", "dist", "scene-b-3200.webp"), join(ASSETS, "activity-wide.webp"));
  settings.activity.content.images[8] = {
    filename: "activity-wide.webp",
    thumb_filename: "activity-wide.webp",
    width: 3200,
    height: 868,
  };
  writeFileSync(join(DATA, "settings.json"), JSON.stringify(settings, null, 2));
}

function adminKey() {
  const text = readFileSync(join(DATA, "FIRST_BOOT_KEY.txt"), "utf-8");
  return text.split("\n").find((line) => line.includes("jz_")).split("：")[1].trim();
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
    const settings = await (await fetch(`${BASE}/api/settings`)).json();
    await b.goto("/");
    await b.waitFor(`document.querySelector('.sf-filter-toggle')?.dataset.mode === 'filter'`);
    const before = JSON.parse(await b.ev(`JSON.stringify((function(){
      var button = document.querySelector('.sf-filter-toggle');
      var box = document.querySelector('.sf-box').getBoundingClientRect();
      var rect = button.getBoundingClientRect();
      return {buttonWidth:rect.width,buttonHeight:rect.height,boxHeight:box.height,centerOffset:Math.abs(rect.top+rect.height/2-box.top-box.height/2),inputWidth:document.querySelector('.sf-input').getBoundingClientRect().width,text:button.textContent.trim(),background:getComputedStyle(button).backgroundColor};
    })())`));
    eq("初始显示筛按钮", before.text, "筛");
    await b.ev(`(function(){
      window.__activityFrames = [];
      var button = document.querySelector('.sf-filter-toggle');
      function collect() {
        if (button.dataset.mode === 'activity') {
          window.__activityFrames.push({width:button.getBoundingClientRect().width,background:getComputedStyle(button).backgroundColor});
          if (window.__activityFrames.length >= 8) return;
        }
        requestAnimationFrame(collect);
      }
      requestAnimationFrame(collect);
    })()`);
    await b.waitFor(`document.querySelector('.sf-filter-toggle')?.dataset.mode === 'activity'`, 6000);
    await sleep(650);
    const after = JSON.parse(await b.ev(`JSON.stringify((function(){
      var button = document.querySelector('.sf-filter-toggle');
      var style = getComputedStyle(button);
      return {
        buttonWidth:button.getBoundingClientRect().width,
        buttonHeight:button.getBoundingClientRect().height,
        inputWidth:document.querySelector('.sf-input').getBoundingClientRect().width,
        text:button.textContent.trim(),
        background:style.backgroundColor,
        color:style.color,
        border:style.borderTopWidth,
        radius:style.borderRadius,
        shadow:style.boxShadow,
        weight:style.fontWeight,
        family:style.fontFamily,
        translateY:new DOMMatrix(style.transform).m42,
        transition:style.transitionProperty,
        duration:style.transitionDuration,
        frames:window.__activityFrames
      };
    })())`));
    eq("3 秒后显示配置的按钮文案", after.text, settings.activity.button_text);
    eq("活动按钮高度与筛按钮一致", after.buttonHeight, before.buttonHeight);
    check("按钮高度为输入框93%且垂直居中", Math.abs(before.buttonHeight / before.boxHeight - 0.93) < 0.01 && before.centerOffset < 1, JSON.stringify(before));
    eq("活动按钮固定向上偏移2px", after.translateY, -2);
    check("按钮尺寸渐变到活动状态", after.buttonWidth > before.buttonWidth, `${before.buttonWidth} → ${after.buttonWidth}`);
    check("输入框同步缩小", after.inputWidth < before.inputWidth, `${before.inputWidth} → ${after.inputWidth}`);
    check("背景颜色切换到参考样式", after.background !== before.background, `${before.background} → ${after.background}`);
    eq("参考按钮 2px 描边", after.border, "2px");
    check("参考按钮不规则圆角", after.radius.includes("255px"), after.radius);
    check("参考按钮硬阴影", after.shadow.includes("3px"), after.shadow);
    eq("参考按钮粗体", after.weight, "700");
    eq("活动按钮与站内字体一致", after.family, await b.ev("getComputedStyle(document.querySelector('.sf-input')).fontFamily"));
    check("活动按钮未引入独立字体", !after.family.includes("Karla"), after.family);
    check("尺寸与颜色参与平滑过渡", after.transition.includes("flex-basis") && after.transition.includes("background-color") && after.duration.includes("0.45"), `${after.transition} / ${after.duration}`);
    check("确实记录到中间动画帧", after.frames.some((frame) => frame.width > before.buttonWidth && frame.width < after.buttonWidth), JSON.stringify(after.frames));
    await b.shot("activity-button");

    const activityPoint = JSON.parse(await b.ev(`JSON.stringify((function(){
      var r = document.querySelector('.sf-filter-toggle.is-activity').getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2};
    })())`));
    await b.moveTo(activityPoint.x, activityPoint.y);
    await sleep(400);
    const hover = JSON.parse(await b.ev(`JSON.stringify((function(){
      var button = document.querySelector('.sf-filter-toggle');
      return {paw:getComputedStyle(button,'::after').opacity,shadow:getComputedStyle(button).boxShadow};
    })())`));
    eq("悬浮出现爪印", hover.paw, "1");
    check("悬浮阴影与参考一致", hover.shadow.includes("6px"), hover.shadow);

    await b.clickSelector(".sf-filter-toggle.is-activity");
    await b.waitFor(`document.querySelector('.activity-dialog') !== null`);
    await sleep(700);
    eq("打开对话框后退回筛按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "filter");
    const dialog = JSON.parse(await b.ev(`JSON.stringify((function(){
      var scroll = document.querySelector('[data-activity-scroll]');
      var footer = document.querySelector('.activity-dialog-footer');
      return {
        title:document.querySelector('.activity-dialog-title').textContent,
        body:document.querySelector('.activity-dialog-body').textContent,
        images:[].slice.call(document.querySelectorAll('.activity-image-grid img')).map(function(img){return {src:img.getAttribute('src'),loaded:img.complete&&img.naturalWidth>0};}),
        scrollHeight:scroll.scrollHeight,
        clientHeight:scroll.clientHeight,
        footerTop:footer.getBoundingClientRect().top,
        footerOutside:!scroll.contains(footer),
        href:document.querySelector('.activity-dialog-link').href,
        target:document.querySelector('.activity-dialog-link').target
      };
    })())`));
    eq("对话框标题与动态一致", dialog.title, settings.activity.content.title);
    check("标题位于滚动区域内", await b.ev("document.querySelector('[data-activity-scroll]').contains(document.querySelector('.activity-dialog-header'))"));
    check("标题与正文保留适当间距", await b.ev("document.querySelector('.activity-dialog-header').getBoundingClientRect().bottom <= document.querySelector('.activity-dialog-body').getBoundingClientRect().top"));
    const biliStyle = JSON.parse(await b.ev(`JSON.stringify((function(){
      var title = getComputedStyle(document.querySelector('.activity-dialog-title'));
      var body = getComputedStyle(document.querySelector('.activity-dialog-body'));
      var scroll = getComputedStyle(document.querySelector('[data-activity-scroll]'));
      var gridElement = document.querySelector('.activity-image-grid');
      var grid = getComputedStyle(gridElement);
      var cell = getComputedStyle(document.querySelector('.activity-image-cell'));
      return {
        title:{fontSize:title.fontSize,lineHeight:title.lineHeight,fontWeight:title.fontWeight,color:title.color},
        body:{fontSize:body.fontSize,lineHeight:body.lineHeight,color:body.color,paddingLeft:scroll.paddingLeft,paddingRight:scroll.paddingRight},
        grid:{width:gridElement.getBoundingClientRect().width,height:gridElement.getBoundingClientRect().height,gap:grid.gap,cellWidth:cell.width,cellHeight:cell.height,radius:cell.borderRadius,fit:getComputedStyle(document.querySelector('.activity-image-grid img')).objectFit},
        badges:document.querySelectorAll('.activity-image-badge').length
      };
    })())`));
    eq("标题使用B站原始样式", biliStyle.title, {fontSize:"24px",lineHeight:"36px",fontWeight:"700",color:"rgb(24, 25, 28)"});
    eq("正文使用B站原始样式", biliStyle.body, {fontSize:"17px",lineHeight:"29px",color:"rgb(47, 50, 56)",paddingLeft:"56px",paddingRight:"56px"});
    eq("九宫格使用B站原始尺寸", biliStyle.grid, {width:404,height:404,gap:"4px",cellWidth:"132px",cellHeight:"132px",radius:"6px",fit:"fill"});
    eq("长图角标与B站一致", biliStyle.badges, 2);
    check("正文完整保留", dialog.body === settings.activity.content.body, `${dialog.body.length} / ${settings.activity.content.body.length}`);
    eq("九宫格九张图片", dialog.images.length, 9);
    check("图片全部使用本地资源", dialog.images.every((image) => image.src.startsWith("/static/activity-")));
    check("首屏图片已加载", dialog.images.slice(0, 3).every((image) => image.loaded));
    check("长内容支持上下滚动", dialog.scrollHeight > dialog.clientHeight, `${dialog.scrollHeight} / ${dialog.clientHeight}`);
    check("底部按钮不在滚动区域内", dialog.footerOutside);
    eq("前往查看指向实际动态", dialog.href, settings.activity.link);
    eq("前往查看新标签打开", dialog.target, "_blank");
    await b.shot("activity-dialog");
    await b.ev(`(function(){
      var scroll = document.querySelector('[data-activity-scroll]');
      scroll.scrollTop = scroll.scrollHeight;
    })()`);
    await sleep(250);
    await b.waitFor(`[].slice.call(document.querySelectorAll('.activity-image-grid img')).every(function(img){return img.complete && img.naturalWidth > 0;})`);
    check("滚动后九张图片均已加载", await b.ev(`[].slice.call(document.querySelectorAll('.activity-image-grid img')).every(function(img){return img.complete && img.naturalWidth > 0;})`));
    await b.shot("activity-grid");
    const scrolled = JSON.parse(await b.ev(`JSON.stringify({top:document.querySelector('[data-activity-scroll]').scrollTop,footerTop:document.querySelector('.activity-dialog-footer').getBoundingClientRect().top})`));
    check("正文可滚动到底部", scrolled.top > 0, String(scrolled.top));
    eq("滚动时底部按钮固定", scrolled.footerTop, dialog.footerTop);
    await b.ev("document.querySelector('.activity-image-cell').click()");
    await b.waitFor(`document.querySelector('.yarl__portal') !== null`);
    await b.waitFor(`(function(){var img=document.querySelector('${PREVIEW_IMAGE}');return img&&img.complete&&img.naturalWidth>0;})()`);
    const overlayStyle = JSON.parse(await b.ev(`JSON.stringify((function(){
      var portal = document.querySelector('.yarl__portal');
      var activity = document.querySelector('.activity-dialog');
      return {background:getComputedStyle(portal.querySelector('.yarl__container')).backgroundColor,zIndex:Number(getComputedStyle(portal).zIndex),dialogZ:Number(getComputedStyle(activity).zIndex)};
    })())`));
    check("预览遮罩为75%黑色", overlayStyle.background === "rgba(0, 0, 0, 0.75)", overlayStyle.background);
    check("预览遮罩覆盖活动对话框", overlayStyle.zIndex > overlayStyle.dialogZ, JSON.stringify(overlayStyle));
    check("点击九宫格可查看原图", await b.ev(`(function(){
      var img = document.querySelector('${PREVIEW_IMAGE}');
      return img && img.src.endsWith('${settings.activity.content.images[0].filename}') && Boolean(document.querySelector('.activity-dialog'));
    })()`));
    await b.shot("activity-full-image");
    const initialFit = JSON.parse(await b.ev(`JSON.stringify((function(){
      var img = document.querySelector('${PREVIEW_IMAGE}');
      var rect = img.getBoundingClientRect();
      var width = window.innerWidth;
      var height = window.innerHeight;
      return {long:img.naturalHeight>img.naturalWidth*2,zoom:${PREVIEW_ZOOM},width:rect.width,height:rect.height,expectedWidth:Math.min(width,img.naturalWidth*height/img.naturalHeight),expectedHeight:Math.min(height,img.naturalHeight*width/img.naturalWidth),fit:getComputedStyle(img).objectFit,viewportHeight:height};
    })())`));
    eq("官方预览默认不放大", initialFit.zoom, 1);
    check("长图完整铺满视口高度", initialFit.long ? Math.abs(initialFit.height - initialFit.viewportHeight) < 1 : true, JSON.stringify(initialFit));
    check("图片按原始比例完整最大展示", Math.abs(initialFit.width - initialFit.expectedWidth) < 1 && Math.abs(initialFit.height - initialFit.expectedHeight) < 1 && initialFit.fit === "contain", JSON.stringify(initialFit));
    await b.clickSelector('[aria-label="放大图片"]');
    await sleep(650);
    check("预览支持放大", await b.ev(PREVIEW_ZOOM) > 1);
    await b.clickSelector('[aria-label="缩小图片"]');
    await sleep(650);
    eq("预览支持缩小还原", await b.ev(PREVIEW_ZOOM), 1);
    for (let i = 0; i < 8; i++) {
      if (await b.ev(PREVIEW_ZOOM) >= 2 || await b.ev("document.querySelector('[aria-label=放大图片]').disabled")) break;
      await b.clickSelector('[aria-label="放大图片"]');
      await sleep(650);
    }
    const panBefore = await b.ev(PREVIEW_TRANSFORM);
    await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 720, y: 450, button: "left", buttons: 1, clickCount: 1 });
    await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 790, y: 540, button: "left", buttons: 1 });
    await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 790, y: 540, button: "left", buttons: 0, clickCount: 1 });
    await sleep(400);
    const panState = JSON.parse(await b.ev(`JSON.stringify((function(){var wrapper=document.querySelector('.yarl__slide_current .yarl__slide_wrapper');return {open:Boolean(wrapper),transform:wrapper?getComputedStyle(wrapper).transform:null,dialog:Boolean(document.querySelector('.activity-dialog'))};})())`));
    check("放大后可以拖动平移", panState.open && panState.transform !== panBefore, `${panBefore} → ${JSON.stringify(panState)}`);
    await b.clickSelector('[aria-label="关闭预览"]');
    await b.waitFor(`document.querySelector('.yarl__portal') === null`);
    check("关闭原图后仍保留动态对话框", await b.ev("document.querySelector('.activity-dialog') !== null"));
    await b.ev("document.querySelectorAll('.activity-image-cell')[8].click()");
    await b.waitFor(`document.querySelector('.yarl__portal') !== null`);
    await b.waitFor(`(function(){var img=document.querySelector('${PREVIEW_IMAGE}');return img&&img.complete&&img.naturalWidth>0;})()`);
    await sleep(700);
    const wide = JSON.parse(await b.ev(`JSON.stringify((function(){
      var img = document.querySelector('${PREVIEW_IMAGE}');
      var rect = img.getBoundingClientRect();
      return {width:rect.width,height:rect.height,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,zoom:${PREVIEW_ZOOM},naturalRatio:img.naturalWidth/img.naturalHeight,ratio:rect.width/rect.height};
    })())`));
    eq("超横图默认保持原始比例", Math.abs(wide.ratio - wide.naturalRatio) < 0.001, true);
    check("超横图完整铺满视口宽度", Math.abs(wide.width - wide.viewportWidth) < 1 && wide.height < wide.viewportHeight, JSON.stringify(wide));
    await b.clickSelector('[aria-label="关闭预览"]');
    await b.waitFor(`document.querySelector('.yarl__portal') === null`);
    await b.key("Escape", "Escape", 27);
    await b.waitFor(`document.querySelector('.activity-dialog') === null`);
    eq("关闭对话框后保持筛按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "filter");

    const login = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: adminKey(), remember: false }),
    });
    const auth = await login.json();
    await b.ev(`localStorage.setItem('suzuka.token', ${JSON.stringify(auth.token)})`);
    await b.goto("/admin/settings/", 1800);
    check("配置页有独立活动配置组", await b.ev("document.querySelector('[data-activity-config]') !== null"));
    check("活动开关和按钮文案已回填", await b.ev(`(function(){
      var group = document.querySelector('[data-activity-config]');
      var toggle = group.querySelector('input[type=checkbox]');
      var inputs = group.querySelectorAll('input:not([type=checkbox])');
      return toggle.checked && [].slice.call(inputs).some(function(input){return input.value === ${JSON.stringify(settings.activity.button_text)};});
    })()`));
    check("恢复筛选按钮文案正确且独立一行", await b.ev(`(function(){
      var row = document.querySelector('[data-restore-filter-row]');
      return row && row.children.length === 1 && row.textContent.includes('打开对话框后恢复为筛选按钮');
    })()`));
    check("显示时间提示精简", await b.ev("document.querySelector('[data-activity-config]').textContent.includes('0 表示直接显示活动按钮') && !document.querySelector('[data-activity-config]').textContent.includes('不出现筛按钮')"));
    check("去掉重新读取提示", await b.ev("!document.body.innerText.includes('更换链接后，保存配置时也会重新读取动态。')"));
    check("配置区不再显示旧动态预览", await b.ev("document.querySelector('[data-activity-preview]') === null"));
    check("预览按钮位于保存按钮左侧", await b.ev(`(function(){
      var preview = document.querySelector('[data-activity-preview-button]');
      var save = [].slice.call(document.querySelectorAll('main button')).find(function(el){return el.textContent.trim().startsWith('保存');});
      return preview && save && (preview.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    })()`));
    await b.ev(`(function(){
      var group = document.querySelector('[data-activity-config]');
      var input = group.querySelectorAll('input:not([type=checkbox])')[0];
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '草稿活动');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await b.clickSelector("[data-activity-preview-button]");
    await b.waitFor(`document.querySelector('.activity-dialog') !== null`);
    eq("预览对话框展示九张本地图片", await b.ev("document.querySelectorAll('.activity-image-cell').length"), 9);
    check("草稿预览不会触发保存", await b.ev(`fetch('/api/admin/settings', {headers:{Authorization:'Bearer '+localStorage.getItem('suzuka.token')}}).then(function(r){return r.json();}).then(function(d){return d.activity.button_text === ${JSON.stringify(settings.activity.button_text)};})`));
    await b.key("Escape", "Escape", 27);
    await b.waitFor(`document.querySelector('.activity-dialog') === null`);
    await b.ev(`(function(){
      var group = document.querySelector('[data-activity-config]');
      var input = group.querySelectorAll('input:not([type=checkbox])')[0];
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(settings.activity.button_text)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    eq("显示时间可在配置页设置", await b.ev("document.querySelector('[data-activity-config] input[type=number]').value"), "3");
    check("恢复筛按钮开关可配置", await b.ev("document.querySelectorAll('[data-activity-config] input[type=checkbox]')[1].checked === true"));
    await b.ev(`(function(){
      var label = [].slice.call(document.querySelectorAll('label')).find(function(el){return el.textContent.includes('是否展示活动按钮');});
      if (label) label.click();
    })()`);
    await sleep(200);
    await b.ev(`(function(){
      var button = [].slice.call(document.querySelectorAll('main button')).find(function(el){return el.textContent.trim().startsWith('保存');});
      if (button) button.click();
    })()`);
    await sleep(1200);
    const disabled = await (await fetch(`${BASE}/api/settings`)).json();
    eq("关闭活动配置后公开配置停用", disabled.activity.enabled, false);
    await b.goto("/", 3500);
    eq("停用后只显示筛按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "filter");

    await b.ev(`(async function(){
      var token = localStorage.getItem('suzuka.token');
      await fetch('/api/admin/settings/activity', {method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({enabled:true})});
    })()`);
    await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await b.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await b.goto("/");
    await b.waitFor(`document.querySelector('.sf-filter-toggle')?.dataset.mode === 'activity'`, 6000);
    await sleep(600);
    const mobileLayout = JSON.parse(await b.ev(`JSON.stringify((function(){
      var root = document.querySelector('.sf-root').getBoundingClientRect();
      var button = document.querySelector('.sf-filter-toggle').getBoundingClientRect();
      var input = document.querySelector('.sf-input').getBoundingClientRect();
      return {rootLeft:root.left,rootRight:root.right,buttonLeft:button.left,buttonRight:button.right,buttonWidth:button.width,inputWidth:input.width,viewport:window.innerWidth,flexWrap:getComputedStyle(document.querySelector('.sf-box')).flexWrap};
    })())`));
    check("手机端活动按钮不挤坏搜索区", mobileLayout.buttonLeft >= mobileLayout.rootLeft - 1 && mobileLayout.buttonRight <= mobileLayout.rootRight + 1 && mobileLayout.buttonRight <= mobileLayout.viewport && mobileLayout.inputWidth > 0, JSON.stringify(mobileLayout));
    check("手机端活动按钮按文字宽度展示", mobileLayout.buttonWidth <= 80, JSON.stringify(mobileLayout));
    eq("手机端搜索区始终单行排列", mobileLayout.flexWrap, "nowrap");
    const mobileStyle = JSON.parse(await b.ev(`JSON.stringify((function(){
      var button = document.querySelector('.sf-filter-toggle');
      var input = document.querySelector('.sf-input');
      return {buttonFont:getComputedStyle(button).fontSize,placeholderFont:getComputedStyle(input,'::placeholder').fontSize,buttonHeight:button.getBoundingClientRect().height,inputHeight:input.getBoundingClientRect().height,flexBasis:getComputedStyle(button).flexBasis};
    })())`));
    eq("手机端活动按钮与placeholder字号一致", mobileStyle.buttonFont, mobileStyle.placeholderFont);
    eq("手机端活动按钮与输入框同高", mobileStyle.buttonHeight, mobileStyle.inputHeight);
    eq("手机端活动按钮宽度按内容自适应", mobileStyle.flexBasis, "auto");
    await b.ev("document.querySelector('.sf-filter-toggle.is-activity').click()");
    await b.waitFor(`document.querySelector('.activity-dialog') !== null`);
    await sleep(700);
    eq("手机端新对话框从正文顶部开始", await b.ev("document.querySelector('[data-activity-scroll]').scrollTop"), 0);
    eq("手机端九宫格保持三列", await b.ev("getComputedStyle(document.querySelector('.activity-image-grid')).gridTemplateColumns.split(' ').length"), 3);
    check("手机端对话框可滚动且底部按钮可见", await b.ev(`(function(){
      var scroll = document.querySelector('[data-activity-scroll]');
      var footer = document.querySelector('.activity-dialog-footer').getBoundingClientRect();
      return scroll.scrollHeight > scroll.clientHeight && footer.bottom <= window.innerHeight + 1;
    })()`));
    eq("手机端打开后同样退回筛按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "filter");
    await b.ev("document.querySelector('.activity-image-cell').click()");
    await b.waitFor(`document.querySelector('.yarl__portal') !== null`);
    await b.waitFor(`document.querySelector('${PREVIEW_IMAGE}')?.naturalWidth > 0`);
    await sleep(500);
    const pinchBefore = await b.ev(PREVIEW_ZOOM);
    await b.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 160, y: 400, id: 1 }, { x: 240, y: 400, id: 2 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 120, y: 400, id: 1 }, { x: 280, y: 400, id: 2 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(400);
    const pinchAfter = await b.ev(PREVIEW_ZOOM);
    check("双指捏合可以放大图片", pinchAfter > pinchBefore, `${pinchBefore} → ${pinchAfter}`);
    await b.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 120, y: 400, id: 1 }, { x: 280, y: 400, id: 2 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 140, y: 400, id: 1 }, { x: 260, y: 400, id: 2 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(400);
    const pinchOut = await b.ev(PREVIEW_ZOOM);
    check("双指捏合可以缩小图片", pinchOut < pinchAfter, `${pinchAfter} → ${pinchOut}`);
    eq("官方预览启用触摸手势捕获", await b.ev("getComputedStyle(document.querySelector('.yarl__container')).touchAction"), "none");
    const touchPanBefore = await b.ev(PREVIEW_TRANSFORM);
    await b.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: 400, id: 1 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 195, y: 480, id: 1 }] });
    await b.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(400);
    check("单指可以平移已放大图片", await b.ev(PREVIEW_TRANSFORM) !== touchPanBefore, `${touchPanBefore} → ${await b.ev(PREVIEW_TRANSFORM)}`);
    await b.clickSelector('[aria-label="关闭预览"]');
    await b.waitFor(`document.querySelector('.yarl__portal') === null`);
    await b.shot("activity-mobile");
    await b.key("Escape", "Escape", 27);

    await b.ev(`(async function(){
      var token = localStorage.getItem('suzuka.token');
      await fetch('/api/admin/settings/activity', {method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({show_delay_seconds:0,restore_filter_on_open:false})});
    })()`);
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__activityModeHistory = [];
      window.__activityInstantFrames = [];
      function recordActivityMode() {
        var button = document.querySelector('.sf-filter-toggle');
        if (!button) return;
        var history = window.__activityModeHistory;
        if (history[history.length - 1] !== button.dataset.mode) history.push(button.dataset.mode);
      }
      new MutationObserver(recordActivityMode).observe(document, {childList:true,subtree:true,attributes:true,attributeFilter:['data-mode']});
      requestAnimationFrame(function recordFrame() {
        recordActivityMode();
        var button = document.querySelector('.sf-filter-toggle');
        if (button && button.dataset.mode === 'activity' && window.__activityInstantFrames.length < 16) {
          var style = getComputedStyle(button);
          var label = button.querySelector('.sf-mode-label');
          window.__activityInstantFrames.push({
            background:style.backgroundColor,
            width:button.getBoundingClientRect().width,
            radius:style.borderRadius,
            labelOpacity:label ? getComputedStyle(label).opacity : null
          });
        }
        requestAnimationFrame(recordFrame);
      });
    ` });
    await b.send("Network.enable");
    await b.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: -1, uploadThroughput: -1 });
    const directStart = Date.now();
    await b.goto("/");
    await b.waitFor(`document.querySelector('.sf-filter-toggle')?.dataset.mode === 'activity'`);
    eq("配置为 0 时直接显示活动按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "activity");
    eq("0 秒按钮文案使用当前配置", await b.ev("document.querySelector('.sf-filter-toggle').textContent.trim()"), settings.activity.button_text);
    eq("0 秒时从首次渲染起不出现筛按钮", await b.ev("window.__activityModeHistory"), ["activity"]);
    await sleep(650);
    const instantFrames = JSON.parse(await b.ev("JSON.stringify(window.__activityInstantFrames)"));
    const finalFrame = instantFrames[instantFrames.length - 1];
    check("0 秒首帧即为完整活动样式", instantFrames.length > 0 && instantFrames.every((frame) =>
      frame.background === finalFrame.background &&
      Math.abs(frame.width - finalFrame.width) < 1 &&
      frame.radius === finalFrame.radius &&
      frame.labelOpacity === "1"
    ), JSON.stringify(instantFrames));
    check("直接显示不需要等待三秒", Date.now() - directStart < 3000, `${Date.now() - directStart}ms`);
    await b.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const instantPoint = JSON.parse(await b.ev(`JSON.stringify((function(){
      var rect = document.querySelector('.sf-filter-toggle.is-activity').getBoundingClientRect();
      return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
    })())`));
    await b.moveTo(instantPoint.x, instantPoint.y);
    await sleep(350);
    eq("首帧后保留悬浮动效", await b.ev("getComputedStyle(document.querySelector('.sf-filter-toggle'), '::after').opacity"), "1");
    await b.ev("document.querySelector('.sf-filter-toggle.is-activity').click()");
    await b.waitFor(`document.querySelector('.activity-dialog') !== null`);
    eq("配置为否时打开不恢复筛按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "activity");
    await b.key("Escape", "Escape", 27);
    await b.waitFor(`document.querySelector('.activity-dialog') === null`);
    eq("关闭后仍保持活动按钮", await b.ev("document.querySelector('.sf-filter-toggle').dataset.mode"), "activity");
  } finally {
    await shutdown(browserChild);
    await shutdown(server);
  }

  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  if (failures.length) {
    console.log("失败明细：");
    for (const failure of failures) console.log(`  - ${failure}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
