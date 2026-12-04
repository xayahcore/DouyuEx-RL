/**
 * 「隐藏礼物栏」三项回归：
 *   ① 开关 UI 必须能在开/关两态间切换（工具类带 !important，普通内联样式压不过）；
 *   ② 状态必须在恢复/点击后立即同步到内存与三处入口 UI，不能等 500ms 或被 DOM 重绘带走；
 *   ③ 全屏时不能把 .case__f4yex 的整个 style 写成 bottom:0，必须只清自己写的 bottom，
 *      否则播放器原生的控件下沉（bottom 过渡）会被永久钉住。
 */
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM } = require("jsdom");
const GETVALIDDOM_SRC = "function getValidDom(queryList) {\n" +
    "    for (const query of queryList) {\n" +
    "        const el = document.querySelector(query);\n" +
    "        if (el) return el;\n" +
    "    }\n" +
    "    return null;\n" +
    "}\n";

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const REFRESH_SRC = read("src/packages/Refresh/Refresh.js");
const REFRESH_VIDEO_SRC = read("src/packages/Refresh/Refresh_Video.js");
const EXGUARD_SRC = read("src/require/ExGuard/ExGuard.js");

const SWITCH_CSS = `
.dx-bg-rgba2552552550_3 { background: rgba(255,255,255,0.3) !important; }
.dx-left-2 { left: 2px !important; }
`;

function makeClock() {
    let seq = 0;
    let now = 0;
    const tasks = new Map();
    return {
        setTimeout(fn, ms) {
            const id = ++seq;
            tasks.set(id, { fn, delay: Math.max(1, Number(ms) || 1), next: now + Math.max(1, Number(ms) || 1), repeat: false });
            return id;
        },
        clearTimeout(id) { tasks.delete(id); },
        setInterval(fn, ms) {
            const id = ++seq;
            const delay = Math.max(1, Number(ms) || 1);
            tasks.set(id, { fn, delay, next: now + delay, repeat: true });
            return id;
        },
        clearInterval(id) { tasks.delete(id); },
        advance(ms) {
            const end = now + ms;
            let guard = 0;
            while (guard++ < 50000) {
                let nextTask = null;
                for (const task of tasks.values()) {
                    if (task.next <= end && (!nextTask || task.next < nextTask.next)) nextTask = task;
                }
                if (!nextTask) break;
                now = nextTask.next;
                if (nextTask.repeat) nextTask.next = now + nextTask.delay;
                else tasks.delete(nextTask);
                nextTask.fn();
            }
            now = end;
        },
    };
}

function makeDom(html) {
    return new JSDOM(html, { url: "https://www.douyu.com/9999", pretendToBeVisual: true });
}


function loadRefreshVideo(opts) {
    const options = opts || {};
    const dom = makeDom(options.html || "<!DOCTYPE html><html><head><style>" + SWITCH_CSS + "</style></head><body></body></html>");
    const win = dom.window;
    const clock = makeClock();
    const hooks = [];
    const warns = [];
    const styles = { set: [], removed: [] };

    class FakeDomHook {
        constructor(selector, subtree, callback) {
            hooks.push({ selector, subtree, callback });
        }
    }

    const factory = new Function(
        "document", "window", "localStorage", "console",
        "setTimeout", "clearTimeout", "setInterval", "clearInterval",
        "StyleHook_set", "StyleHook_remove", "DomHook", "resizeWindow",
        "function refresh_BarrageFrame_getStatus() { return false; }\n" +
        "function refresh_Barrage_getStatus() { return false; }\n" +
        EXGUARD_SRC + "\n" + GETVALIDDOM_SRC + "\n" + REFRESH_SRC + "\n" + REFRESH_VIDEO_SRC +
        "\nreturn { initVideo: initPkg_Refresh_Video, initVideoSet: initPkg_Refresh_Video_Set, " +
        "videoStatus: refresh_Video_getStatus, updateSwitch: updateRefreshSwitchUI, applyUI: refresh_Video_applyUI };"
    );
    const api = factory(
        win.document, win, win.localStorage,
        { log() {}, info() {}, warn: (...a) => warns.push(a.join(" ")), error() {} },
        clock.setTimeout, clock.clearTimeout, clock.setInterval, clock.clearInterval,
        (id, css) => styles.set.push({ id, css }),
        (id) => styles.removed.push(id),
        FakeDomHook,
        function () {}
    );

    return { dom, win, api, clock, hooks, warns, styles };
}

function fullHtml(extra) {
    return "<!DOCTYPE html><html><head><style>" + SWITCH_CSS + "</style></head><body>" +
        "<div class='right-17e251'></div>" +
        "<div class='video__VfhVg'>" +
        "  <div id='js-player-dialog'><div id='js-player-toolbar'>" +
        "    <div class='PlayerToolbar-ContentRow'></div>" +
        "  </div></div>" +
        "  <div class='case__f4yex' style='top: 1px; background: red;'></div>" +
        "</div>" +
        "<div class='layout-Player-video'></div>" +
        "<div class='room-Player-Box'></div>" +
        "<ul class='menu-da2a9e'><li>最后一项</li></ul>" +
        (extra || "") +
        "</body></html>";
}

function testSwitchUiCanToggle() {
    const page = loadRefreshVideo({});
    const doc = page.win.document;
    const sw = doc.createElement("div");
    sw.id = "ex-refresh-switch";
    sw.className = "dx-bg-rgba2552552550_3";
    const circle = doc.createElement("div");
    circle.id = "ex-refresh-switch-circle";
    circle.className = "dx-left-2";
    sw.appendChild(circle);
    doc.body.appendChild(sw);

    const bg = () => page.win.getComputedStyle(sw).backgroundColor;
    const left = () => page.win.getComputedStyle(circle).left;

    assert.strictEqual(bg(), "rgba(255, 255, 255, 0.3)", "初始必须是关闭态");
    page.api.updateSwitch(true);
    assert.strictEqual(bg(), "rgb(255, 102, 0)", "开启态必须压过工具类的 !important");
    assert.strictEqual(left(), "14px", "开启态滑块必须移到右侧");
    page.api.updateSwitch(false);
    assert.strictEqual(bg(), "rgba(255, 255, 255, 0.3)", "关闭态必须能恢复");
    assert.strictEqual(left(), "2px", "关闭态滑块必须回左侧");

    console.log("✓ 场景 1 通过: 隐藏礼物栏开关两态都能真实切换");
}

function testStateUpdatesImmediatelyAndPersists() {
    const page = loadRefreshVideo({ html: fullHtml() });
    page.win.localStorage.setItem("ExSave_Refresh", JSON.stringify({ video: { status: true } }));

    page.api.initVideo();
    page.clock.advance(1600); // 只推进初始化轮询，不再额外等 500ms 的迟到回调

    const doc = page.win.document;
    const sw = doc.getElementById("ex-refresh-switch");
    assert.ok(sw, "开关 UI 必须被创建");
    assert.strictEqual(page.api.videoStatus(), true, "恢复后状态必须立即为 true");
    assert.strictEqual(doc.getElementById("refresh-video").innerText, "✓ 隐藏礼物栏", "菜单项必须立即显示开启态");
    assert.strictEqual(doc.getElementById("refresh-video3").title, "点击显示礼物栏", "悬浮入口标题必须立即更新");
    assert.strictEqual(page.win.getComputedStyle(sw).backgroundColor, "rgb(255, 102, 0)", "恢复后开关必须立即显示开启态");

    // 点击悬浮开关：状态与 UI 必须同步翻转
    doc.getElementById("refresh-video3").dispatchEvent(new page.win.MouseEvent("click", { bubbles: true }));
    assert.strictEqual(page.api.videoStatus(), false, "点击关闭后状态必须立即为 false");
    assert.strictEqual(doc.getElementById("refresh-video").innerText, "隐藏礼物栏", "菜单项必须立即回到关闭态");
    assert.strictEqual(page.win.getComputedStyle(sw).backgroundColor, "rgba(255, 255, 255, 0.3)", "点击关闭后开关必须立即变灰");

    doc.getElementById("refresh-video3").dispatchEvent(new page.win.MouseEvent("click", { bubbles: true }));
    assert.strictEqual(page.api.videoStatus(), true, "再次点击后状态必须立即为 true");

    const saved = JSON.parse(page.win.localStorage.getItem("ExSave_Refresh"));
    assert.strictEqual(saved.video.status, true, "状态必须及时落盘");

    console.log("✓ 场景 2 通过: 恢复/点击后状态与三处入口立即同步并落盘");
}

function testCasebarBottomRestoresNativeBehavior() {
    const page = loadRefreshVideo({ html: fullHtml() });
    page.win.localStorage.setItem("ExSave_Refresh", JSON.stringify({ video: { status: true } }));
    page.api.initVideo();
    page.clock.advance(1600);

    const doc = page.win.document;
    const casebar = doc.querySelector(".case__f4yex");
    const hook = page.hooks.find((h) => h.selector === ".right-17e251");
    assert.ok(hook, "必须挂上控制条 DomHook");

    Object.defineProperty(doc, "fullscreenElement", { configurable: true, value: {} });
    hook.callback([]);
    assert.strictEqual(casebar.style.bottom, "-84px", "全屏且隐藏礼物栏时控件容器应下沉 -84px");
    assert.strictEqual(casebar.style.top, "1px", "不得覆盖页面原有的内联 top");
    assert.strictEqual(casebar.style.background, "red", "不得覆盖页面原有的内联 background");

    Object.defineProperty(doc, "fullscreenElement", { configurable: true, value: null });
    hook.callback([]);
    assert.strictEqual(casebar.style.bottom, "", "退出全屏后必须清掉本功能的 bottom，交还原生过渡");
    assert.strictEqual(casebar.style.top, "1px", "还原 bottom 时不得顺手清掉别的内联样式");

    // 未开启隐藏礼物栏时，也不允许把 bottom 钉成 0
    const page2 = loadRefreshVideo({ html: fullHtml() });
    page2.api.initVideo();
    page2.clock.advance(1600);
    const casebar2 = page2.win.document.querySelector(".case__f4yex");
    const hook2 = page2.hooks.find((h) => h.selector === ".right-17e251");
    Object.defineProperty(page2.win.document, "fullscreenElement", { configurable: true, value: null });
    hook2.callback([]);
    assert.strictEqual(casebar2.style.bottom, "", "关闭态不得写死 bottom:0（否则全屏控件永远不会下沉）");

    console.log("✓ 场景 3 通过: 全屏控件下沉只改 bottom，退出/关闭后归还原生样式");
}

function testLateGiftRowAppliesSavedState() {
    const html = fullHtml().replace("<div class='PlayerToolbar-ContentRow'></div>", "");
    const page = loadRefreshVideo({ html });
    page.win.localStorage.setItem("ExSave_Refresh", JSON.stringify({ video: { status: true } }));

    page.api.initVideo();
    page.clock.advance(1600);
    assert.strictEqual(page.api.videoStatus(), false, "礼物栏行尚未出现时不能假装已隐藏");

    const toolbar = page.win.document.getElementById("js-player-toolbar");
    const row = page.win.document.createElement("div");
    row.className = "PlayerToolbar-ContentRow";
    toolbar.appendChild(row);
    page.clock.advance(500);

    assert.strictEqual(page.api.videoStatus(), true, "礼物栏行晚出现后必须补应用并更新状态");
    assert.strictEqual(row.style.visibility, "hidden", "礼物栏行晚出现后必须真的被隐藏");

    console.log("✓ 场景 2b 通过: 礼物栏行晚渲染时状态能补上，不会长期停在未应用");
}

testSwitchUiCanToggle();
testStateUpdatesImmediatelyAndPersists();
testCasebarBottomRestoresNativeBehavior();
testLateGiftRowAppliesSavedState();
console.log("=== 隐藏礼物栏三项回归全部通过 ===");
