const fs = require("fs");
const path = require("path");
const assert = require("assert");
let JSDOM;
try {
    JSDOM = require("jsdom").JSDOM;
} catch (e) {
    console.error("[测试] 缺少依赖 jsdom，请先执行：npm install");
    throw e;
}

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const COMMON_SRC = read("src/common.js");
const EXGUARD_SRC = read("src/require/ExGuard/ExGuard.js");
const REFRESH_SRC = read("src/packages/Refresh/Refresh.js");
const REFRESH_VIDEO_SRC = read("src/packages/Refresh/Refresh_Video.js");

/**
 * 「隐藏礼物栏 / 全屏控制条与底部进度条」回归（2026-11-14）：
 *   ① changeToolBarZIndex 不再整串覆盖 .case__f4yex.style，也不再写死 bottom: 0；
 *   ② 开关用 important 内联属性压过带 !important 的工具类；
 *   ③ 状态唯一事实源是内存变量 current_video_status，不从 DOM 反推；
 *   ④ 行节点晚渲染走 ExGuard_pollFor(500ms) 补应用，不再靠 500ms 延迟同步 UI；
 *   ⑤ 点击胶囊不依赖 #refresh-video 菜单节点是否存在。
 */

function sliceSource(src, startMarker, endMarker, label) {
    const start = src.indexOf(startMarker);
    assert.ok(start !== -1, "未能在 common.js 定位 " + (label || startMarker));
    const end = src.indexOf(endMarker, start);
    assert.ok(end !== -1, "未能在 common.js 定位 " + (label || endMarker));
    return src.slice(start, end);
}

const GETVALIDDOM_SRC = sliceSource(
    COMMON_SRC,
    "function getValidDom(queryList) {",
    "function getValidDomList(queryList) {",
    "getValidDom"
);

function makeClock() {
    let seq = 0;
    let now = 0;
    const tasks = new Map();
    const errors = [];
    return {
        setInterval: function (fn, ms) {
            const id = ++seq;
            const delay = Math.max(1, Number(ms) || 1);
            tasks.set(id, { fn: fn, delay: delay, next: now + delay, repeat: true, id: id });
            return id;
        },
        setTimeout: function (fn, ms) {
            const id = ++seq;
            const delay = Math.max(1, Number(ms) || 1);
            tasks.set(id, { fn: fn, delay: delay, next: now + delay, repeat: false, id: id });
            return id;
        },
        clearInterval: function (id) { tasks.delete(id); },
        clearTimeout: function (id) { tasks.delete(id); },
        advance: function (ms) {
            const end = now + ms;
            let guard = 0;
            while (guard++ < 50000) {
                let nextTask = null;
                tasks.forEach(function (task) {
                    if (task.next <= end && (!nextTask || task.next < nextTask.next)) nextTask = task;
                });
                if (!nextTask) break;
                now = nextTask.next;
                if (nextTask.repeat) nextTask.next = now + nextTask.delay;
                else tasks.delete(nextTask.id);
                try {
                    nextTask.fn();
                } catch (e) {
                    errors.push(e);
                }
            }
            now = end;
        },
        pending: function () { return tasks.size; },
        errors: errors,
    };
}

function makeConsole() {
    const warns = [];
    const errors = [];
    return {
        console: {
            log: function () {},
            info: function () {},
            debug: function () {},
            warn: function () { warns.push(Array.prototype.join.call(arguments, " ")); },
            error: function () { errors.push(Array.prototype.join.call(arguments, " ")); },
        },
        warns: warns,
        errors: errors,
    };
}

const BASE_HTML =
    '<div class="menu-da2a9e"><span>占位</span></div>' +
    '<div class="right-17e251"></div>' +
    '<div class="PlayerToolbar-ContentRow"></div>' +
    '<div class="layout-Player-video"></div>' +
    '<div id="js-player-dialog"></div>';

function createEnv(opts) {
    const options = opts || {};
    const bodyHtml = options.bodyHtml != null ? options.bodyHtml : BASE_HTML;
    const dom = new JSDOM("<!DOCTYPE html><html><body>" + bodyHtml + "</body></html>", {
        url: "https://www.douyu.com/9999",
    });
    const win = dom.window;
    if (options.saved) {
        win.localStorage.setItem("ExSave_Refresh", JSON.stringify(options.saved));
    }
    const log = makeConsole();
    const clock = makeClock();
    const hooks = [];
    const styles = { set: {}, order: [], removed: [] };
    const panels = { hide: 0, show: 0 };
    let resizeCount = 0;

    class FakeDomHook {
        constructor(selector, subtree, cb) {
            hooks.push({ selector: selector, subtree: subtree, cb: cb });
        }
    }

    const factory = new Function(
        "document", "window", "localStorage", "console",
        "setTimeout", "clearTimeout", "setInterval", "clearInterval",
        "StyleHook_set", "StyleHook_remove", "DomHook",
        "ExPanel_onGiftBarHide", "ExPanel_onGiftBarShow", "resizeWindow",
        EXGUARD_SRC + "\n" + GETVALIDDOM_SRC + "\n" +
        "function refresh_BarrageFrame_getStatus(){return false;}\nfunction refresh_Barrage_getStatus(){return false;}\n" +
        REFRESH_SRC + "\n" + REFRESH_VIDEO_SRC +
        "\nreturn {" +
        " initVideo: initPkg_Refresh_Video," +
        " initVideoSet: initPkg_Refresh_Video_Set," +
        " save: saveData_Refresh," +
        " status: refresh_Video_getStatus," +
        " applyUI: refresh_Video_applyUI" +
        " };"
    );
    const api = factory(
        win.document, win, win.localStorage, log.console,
        clock.setTimeout, clock.clearTimeout, clock.setInterval, clock.clearInterval,
        function (id, css) { styles.set[id] = css; styles.order.push(id); },
        function (id) { delete styles.set[id]; styles.removed.push(id); },
        FakeDomHook,
        function () { panels.hide++; },
        function () { panels.show++; },
        function () { resizeCount++; }
    );

    const env = {
        dom: dom,
        win: win,
        api: api,
        clock: clock,
        log: log,
        hooks: hooks,
        styles: styles,
        panels: panels,
        resizes: function () { return resizeCount; },
        triggerHooks: function () {
            hooks.forEach(function (hook) {
                hook.cb([{ target: { className: "toggle__P8TKM" } }]);
            });
        },
        savedVideo: function () {
            const raw = win.localStorage.getItem("ExSave_Refresh");
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed && parsed.video ? parsed.video.status : null;
        },
        close: function () { win.close(); },
    };

    if (options.init !== false) {
        api.initVideo();
        if (options.advance !== false) clock.advance(options.advanceMs || 1500);
    }
    return env;
}

function click(el) {
    el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function assertSwitchOn(doc, label) {
    const swBg = doc.getElementById("ex-refresh-switch");
    const swCircle = doc.getElementById("ex-refresh-switch-circle");
    assert.ok(swBg && swCircle, label + "：开关节点必须存在");
    assert.strictEqual(swBg.style.getPropertyPriority("background"), "important",
        label + "：开启态 background 必须带 important，实际 " + swBg.getAttribute("style"));
    assert.strictEqual(swCircle.style.getPropertyPriority("left"), "important",
        label + "：开启态 left 必须带 important，实际 " + swCircle.getAttribute("style"));
    const bg = String(swBg.style.getPropertyValue("background")).trim();
    const raw = String(swBg.getAttribute("style") || "");
    assert.ok(/#f60\b/i.test(bg) || /rgb\(\s*255\s*,\s*102\s*,\s*0\s*\)/.test(bg) ||
        /#f60\b/i.test(raw) || /rgb\(\s*255\s*,\s*102\s*,\s*0\s*\)/.test(raw),
        label + "：开启态 background 应为 #f60，实际 " + bg + " / " + raw);
    assert.strictEqual(String(swCircle.style.getPropertyValue("left")).trim(), "14px",
        label + "：开启态 left 应为 14px");
}

function assertSwitchOff(doc, label) {
    const swBg = doc.getElementById("ex-refresh-switch");
    const swCircle = doc.getElementById("ex-refresh-switch-circle");
    assert.ok(swBg && swCircle, label + "：开关节点必须存在");
    assert.strictEqual(swBg.style.getPropertyPriority("background"), "important",
        label + "：关闭态 background 必须带 important，实际 " + swBg.getAttribute("style"));
    assert.strictEqual(swCircle.style.getPropertyPriority("left"), "important",
        label + "：关闭态 left 必须带 important，实际 " + swCircle.getAttribute("style"));
    const bg = String(swBg.style.getPropertyValue("background")).trim();
    const raw = String(swBg.getAttribute("style") || "");
    const rgbaRe = /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.3\s*\)/;
    assert.ok(rgbaRe.test(bg) || rgbaRe.test(raw),
        label + "：关闭态 background 应恢复 rgba(255,255,255,0.3)，实际 " + bg + " / " + raw);
    assert.strictEqual(String(swCircle.style.getPropertyValue("left")).trim(), "2px",
        label + "：关闭态 left 应为 2px");
}

function assertUI(doc, hidden, label) {
    assert.strictEqual(doc.getElementById("refresh-video").innerText,
        hidden ? "✓ 隐藏礼物栏" : "隐藏礼物栏", label + "：菜单项文案不对");
    assert.strictEqual(doc.getElementById("refresh-video3").title,
        hidden ? "点击显示礼物栏" : "点击隐藏礼物栏", label + "：悬浮胶囊 title 不对");
    if (hidden) assertSwitchOn(doc, label);
    else assertSwitchOff(doc, label);
}

/* ================= 1. 开关两态 ================= */
function testSwitchTwoStates() {
    console.log("=== 1. 开关两态：important 覆盖工具类 ===");
    const env = createEnv();
    const doc = env.win.document;
    assert.strictEqual(env.api.status(), false, "默认关闭");
    assert.strictEqual(doc.getElementById("refresh-video").innerText, "隐藏礼物栏", "初始菜单文案");
    assert.strictEqual(doc.getElementById("refresh-video3").title, "点击隐藏礼物栏", "初始胶囊 title");

    const capsule = doc.getElementById("refresh-video3");
    assert.ok(capsule, "悬浮胶囊必须插入 #js-player-dialog");
    click(capsule);
    assert.strictEqual(env.api.status(), true, "点击后开启");
    assertUI(doc, true, "开启");
    assert.strictEqual(doc.querySelector(".PlayerToolbar-ContentRow").style.visibility, "hidden",
        "开启后礼物栏行必须隐藏");

    click(capsule);
    assert.strictEqual(env.api.status(), false, "再点关闭");
    assertUI(doc, false, "关闭");
    assert.strictEqual(doc.querySelector(".PlayerToolbar-ContentRow").style.visibility, "visible",
        "关闭后礼物栏行必须可见");
    env.close();
    console.log("✓ 1 通过: 开启 #f60/14px !important，关闭恢复 rgba/2px !important");
}

/* ================= 2. 状态恢复与点击落盘 ================= */
function testRestoreAndClickPersistence() {
    console.log("=== 2. 存储开启时恢复、点击切换并落盘 ===");
    const env = createEnv({ saved: { video: { status: true } }, advanceMs: 1500 });
    const doc = env.win.document;

    // 1500ms（初始化轮询命中）后必须立即一致，不允许靠额外的 500ms 延迟补偿
    assert.strictEqual(env.api.status(), true, "存储开启恢复后状态必须为 true");
    assertUI(doc, true, "恢复");
    assert.strictEqual(doc.querySelector(".PlayerToolbar-ContentRow").style.visibility, "hidden",
        "恢复后礼物栏行必须隐藏");

    const capsule = doc.getElementById("refresh-video3");
    click(capsule);
    assert.strictEqual(env.api.status(), false, "点击后关闭");
    assert.strictEqual(env.savedVideo(), false, "关闭必须落盘 false");
    assertUI(doc, false, "点击关闭");

    const menuItem = doc.getElementById("refresh-video");
    click(menuItem);
    assert.strictEqual(env.api.status(), true, "再点菜单开启");
    assert.strictEqual(env.savedVideo(), true, "开启必须落盘 true");
    assertUI(doc, true, "菜单开启");
    env.close();
    console.log("✓ 2 通过: 恢复即同步 UI，点击写入 false/true 与存储一致");
}

/* ================= 3. 切房 / 节点重绘 ================= */
function testRowReplacement() {
    console.log("=== 3. 切房重绘替换 .PlayerToolbar-ContentRow 后以内存为准 ===");
    const env = createEnv({ saved: { video: { status: true } } });
    const doc = env.win.document;
    const oldRow = doc.querySelector(".PlayerToolbar-ContentRow");
    assert.ok(oldRow, "前置：旧行存在");
    assert.strictEqual(oldRow.style.visibility, "hidden", "前置：旧行已隐藏");

    oldRow.remove();
    assert.strictEqual(env.api.status(), true, "旧行移除后状态仍以内存为准（不得误判为 false）");

    const newRow = doc.createElement("div");
    newRow.className = "PlayerToolbar-ContentRow";
    doc.body.appendChild(newRow);
    env.triggerHooks();
    assert.strictEqual(newRow.style.visibility, "hidden", "新行出现后必须补回 hidden");
    assert.strictEqual(env.api.status(), true, "重绘后状态仍为 true");

    env.api.save();
    assert.strictEqual(env.savedVideo(), true, "重绘后保存仍应写入 true");
    env.close();
    console.log("✓ 3 通过: 状态不随 DOM 重绘漂移，新行自动补回隐藏且落盘正确");
}

/* ================= 4. 全屏控制条与底部进度条 ================= */
function testCasebarBottom() {
    console.log("=== 4. 全屏 / 网页全屏下的 .case__f4yex bottom ===");
    const casebarHtml = '<div class="case__f4yex" style="bottom:0;top:12px;background:rgb(1, 2, 3)"></div>';

    // ① 隐藏礼物栏关闭：进入网页全屏 + 聊天栏收起，不得写 bottom:0，必须清空且保留其它内联样式
    const offEnv = createEnv({
        bodyHtml: '<div class="wfs-2a8e83 removed-9d4c42"></div><div class="shrink__Sd0uK"></div>' +
            casebarHtml + BASE_HTML,
    });
    const offDoc = offEnv.win.document;
    const offCasebar = offDoc.querySelector(".case__f4yex");
    const offTopBefore = offCasebar.style.top;
    const offBgBefore = offCasebar.style.background;
    offEnv.triggerHooks();
    assert.notStrictEqual(offCasebar.style.bottom, "0", "关闭隐藏礼物栏时不得把 bottom 写成 0");
    assert.strictEqual(offCasebar.style.bottom, "", "关闭时必须清空本功能写入的 bottom");
    assert.strictEqual(offCasebar.style.top, offTopBefore, "不得破坏原有内联 top");
    assert.strictEqual(offCasebar.style.background, offBgBefore, "不得破坏原有内联 background");
    assert.strictEqual(offCasebar.style.top, "12px", "前置：原有内联 top 应为 12px");
    assert.ok(offCasebar.style.background.length > 0, "前置：原有内联 background 应保留");

    // ② 开启隐藏礼物栏且在网页全屏 + 聊天栏收起：bottom 为 -84px
    click(offDoc.getElementById("refresh-video3"));
    assert.strictEqual(offEnv.api.status(), true, "点击后开启隐藏礼物栏");
    assert.strictEqual(offCasebar.style.bottom, "-84px", "开启且网页全屏时 bottom 应为 -84px");
    assert.strictEqual(offCasebar.style.top, offTopBefore, "写入 bottom 时也不得覆盖 top");
    assert.strictEqual(offCasebar.style.background, offBgBefore, "写入 bottom 时也不得覆盖 background");

    // ③ 退出网页全屏：清空 bottom（不保留 -84px）
    offDoc.querySelector(".wfs-2a8e83").remove();
    offDoc.querySelector(".shrink__Sd0uK").remove();
    offEnv.triggerHooks();
    assert.strictEqual(offCasebar.style.bottom, "", "退出全屏后必须清空 bottom");
    assert.strictEqual(offEnv.api.status(), true, "退出全屏不改变隐藏状态");

    // ④ 原本开启，切换关闭后即便仍在全屏也要清空 bottom
    const onEnv = createEnv({
        saved: { video: { status: true } },
        bodyHtml: '<div class="wfs-2a8e83 removed-9d4c42"></div><div class="shrink__Sd0uK"></div>' + casebarHtml + BASE_HTML,
    });
    const onDoc = onEnv.win.document;
    const onCasebar = onDoc.querySelector(".case__f4yex");
    const onTopBefore = onCasebar.style.top;
    onEnv.triggerHooks();
    assert.strictEqual(onCasebar.style.bottom, "-84px", "恢复开启且全屏时 bottom 应为 -84px");
    click(onDoc.getElementById("refresh-video3"));
    assert.strictEqual(onEnv.api.status(), false, "点击后关闭");
    assert.strictEqual(onCasebar.style.bottom, "", "关闭后即使仍在全屏也必须清空 bottom");
    assert.strictEqual(onCasebar.style.top, onTopBefore, "关闭后其他内联样式仍需保留");

    // ⑤ 原生全屏（document.fullscreenElement）：同样生效，退出后清空
    const nativeEnv = createEnv({
        saved: { video: { status: true } },
        bodyHtml: casebarHtml + BASE_HTML,
    });
    const nativeDoc = nativeEnv.win.document;
    const nativeCasebar = nativeDoc.querySelector(".case__f4yex");
    let fullscreenEl = nativeDoc.querySelector(".layout-Player-video");
    Object.defineProperty(nativeDoc, "fullscreenElement", {
        configurable: true,
        get: function () { return fullscreenEl; },
    });
    nativeEnv.triggerHooks();
    assert.strictEqual(nativeCasebar.style.bottom, "-84px", "原生全屏且开启时 bottom 应为 -84px");
    fullscreenEl = null;
    nativeEnv.triggerHooks();
    assert.strictEqual(nativeCasebar.style.bottom, "", "退出原生全屏后必须清空 bottom");

    offEnv.close();
    onEnv.close();
    nativeEnv.close();
    console.log("✓ 4 通过: 关闭时不写死 bottom:0；开启全屏 -84px，退出/关闭清空并保留其它内联样式");
}

/* ================= 5. 行节点晚渲染 ================= */
function testLateRenderPolling() {
    console.log("=== 5. 初始化时行节点缺失，出现后 500ms 轮询补应用并同步 UI ===");
    const noRowHtml =
        '<div class="menu-da2a9e"><span>占位</span></div>' +
        '<div class="right-17e251"></div>' +
        '<div class="layout-Player-video"></div>' +
        '<div id="js-player-dialog"></div>';
    const env = createEnv({ bodyHtml: noRowHtml, init: false });
    const doc = env.win.document;
    env.win.localStorage.setItem("ExSave_Refresh", JSON.stringify({ video: { status: true } }));

    env.api.initVideo();
    env.clock.advance(1500);
    assert.strictEqual(doc.querySelector(".PlayerToolbar-ContentRow"), null, "前置：行节点仍缺失");
    assert.ok(env.log.warns.some(function (w) { return w.indexOf("隐藏礼物栏") !== -1; }),
        "缺行节点恢复必须留痕: " + JSON.stringify(env.log.warns));
    assert.ok(env.styles.set["Ex_Style_VideoRefresh"], "隐藏礼物栏的推广样式必须已注入");

    const row = doc.createElement("div");
    row.className = "PlayerToolbar-ContentRow";
    doc.body.appendChild(row);

    // 轮询间隔 500ms：差 1ms 尚不应用，满 500ms 才补应用
    env.clock.advance(499);
    assert.notStrictEqual(row.style.visibility, "hidden", "未到 500ms 轮询点不应提前应用");
    env.clock.advance(1);
    assert.strictEqual(row.style.visibility, "hidden", "节点出现后轮询必须补回 hidden");
    assert.strictEqual(env.api.status(), true, "补应用后状态必须为 true");
    assertUI(doc, true, "晚渲染补应用");
    env.close();
    console.log("✓ 5 通过: 行节点晚出现时 500ms 轮询补应用，UI 与状态同步且不再依赖 500ms 延时");
}

testSwitchTwoStates();
testRestoreAndClickPersistence();
testRowReplacement();
testCasebarBottom();
testLateRenderPolling();
console.log("=== 隐藏礼物栏 / 全屏控制条回归 5 组场景全部通过 ===");
