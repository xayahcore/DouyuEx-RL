const fs = require("fs");
const path = require("path");
const assert = require("assert");
let JSDOM;
try {
  JSDOM = require("jsdom").JSDOM;
} catch (e) {
  JSDOM = require("D:/harness/_cdp/node_modules/jsdom").JSDOM;
}

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const EXGUARD_SRC = read("src/require/ExGuard/ExGuard.js");
const REPEATED_SRC = read("src/packages/Shield/RemoveRepeatedDanmaku.js");
const REPEATED_CSS = read("src/packages/Shield/RemoveRepeatedDanmaku.css");
const EXPAND_SHIELD_SRC = read("src/packages/ExpandTool/ExpandTool_Shield.js");
const MERGE_SRC = read("src/packages/PopupPlayer/PopupPlayer_MergeDanmaku.js");

function collectConsole() {
  const warns = [];
  const errors = [];
  return {
    console: {
      log: function () {},
      info: function () {},
      warn: function () { warns.push(Array.prototype.join.call(arguments, " ")); },
      error: function () { errors.push(Array.prototype.join.call(arguments, " ")); },
    },
    warns: warns,
    errors: errors,
  };
}

function makeClock() {
  let seq = 0;
  let now = 0;
  const tasks = new Map();
  const errors = [];
  const api = {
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
  return api;
}

function makeComment(env, text, rid, opts) {
  opts = opts || {};
  const raw = env.win.document.createElement("div");
  raw.className = "danmuItem";
  if (opts.fontSize) raw.style.fontSize = opts.fontSize;
  const wrap = env.win.document.createElement("span");
  wrap.className = "textWrap-abc";
  wrap.textContent = text;
  raw.appendChild(wrap);
  if (!opts.detached) env.win.document.body.appendChild(raw);
  const data = { type: "scroll", text: text, extraData: {} };
  if (rid) data.extraData.exMsSrcRid = rid;
  return { data: data, display: { raw: raw } };
}

function loadRepeat(opts) {
  opts = opts || {};
  const dom = new JSDOM(
    "<!DOCTYPE html><html><body>" +
      "<input type='checkbox' id='extool__removeRepeated'>" +
      "<input type='number' id='extool__repeatedSeconds' value='5'>" +
      "<input type='checkbox' id='extool__enlargeDanmaku'>" +
    "</body></html>",
    { url: "https://www.douyu.com/9999" }
  );
  const win = dom.window;
  const log = collectConsole();
  const clock = makeClock();
  const RealDate = Date;
  let now = 1700000000000;
  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) return new RealDate(now).toString();
    if (args.length === 0) return new RealDate(now);
    return new RealDate(...args);
  }
  FakeDate.now = function () { return now; };
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;

  const enabled = opts.enabled !== false;
  win.localStorage.setItem("ExSave_isRemoveRepeatedDanmaku", enabled ? "1" : "0");
  win.localStorage.setItem("ExSave_repeatedDanmakuSeconds", String(opts.seconds || 5));
  win.localStorage.setItem("ExSave_isEnlargeDanmaku", opts.enlarge ? "1" : "0");

  const originalCalls = [];
  if (opts.withHook !== false) {
    const original = opts.hook || function (cm) { originalCalls.push(cm); };
    win.__onDouyuExDanmakuRendered = original;
  }

  const factory = new Function(
    "document", "window", "unsafeWindow", "localStorage", "console",
    "setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date",
    EXGUARD_SRC + "\n" + REPEATED_SRC + "\n" + EXPAND_SHIELD_SRC + "\n" +
    "return {" +
    "  remove: removeRepeatedDanmaku," +
    "  stop: stopRemoveRepeatedDanmaku," +
    "  cleanup: cleanupExpiredRepeatedDanmaku," +
    "  applyWindow: RemoveRepeatedDanmaku_applyWindow," +
    "  getKey: RemoveRepeatedDanmaku_getKey," +
    "  initPanel: initPkg_ExpandTool_Shield," +
    "  map: function () { return repeatedDanmakuMap; }," +
    "  state: function () { return { isRemove: isRemoveRepeatedDanmaku, seconds: repeatedDanmakuSeconds, enlarge: isEnlargeDanmaku, timer: repeatedDanmakuCleanupTimer, poll: repeatedDanmakuHookPoll, touched: repeatedDanmakuTouchedNodes.size }; }" +
    "};"
  );
  const api = factory(
    win.document, win, win, win.localStorage, log.console,
    clock.setInterval, clock.clearInterval, clock.setTimeout, clock.clearTimeout, FakeDate
  );
  api.initPanel();
  return {
    dom: dom,
    win: win,
    log: log,
    clock: clock,
    api: api,
    originalCalls: originalCalls,
    advanceNow: function (ms) { now += ms; },
  };
}

function fireHook(env, cm) {
  env.win.__onDouyuExDanmakuRendered(cm);
}

/* 1. 页面级渲染钩子：窗口内重复隐藏并计数放大，原钩子保持链式 */
function testDuplicateWithinWindow() {
  const order = [];
  const env = loadRepeat({
    enabled: true,
    enlarge: true,
    seconds: 5,
    hook: function (cm) {
      order.push(cm.display.raw.classList.contains("repeated-danmaku"));
    },
  });
  // 重复 ensure 不得叠出多层包装
  env.api.remove();
  env.api.remove();
  env.api.initPanel();
  const hook = env.win.__onDouyuExDanmakuRendered;
  assert.strictEqual(typeof hook, "function", "页面渲染钩子必须存在");

  const first = makeComment(env, "666", null, { fontSize: "20px" });
  const second = makeComment(env, "666", null, { fontSize: "20px" });
  fireHook(env, first);
  assert.strictEqual(first.display.raw.classList.contains("repeated-danmaku"), false, "首条必须可见");
  assert.strictEqual(env.api.map()["666"].count, 1, "首条计数为 1");
  fireHook(env, second);

  assert.strictEqual(first.display.raw.classList.contains("repeated-danmaku"), false, "首条仍应可见");
  assert.strictEqual(second.display.raw.classList.contains("repeated-danmaku"), true, "窗口内第二条必须带 repeated-danmaku 隐藏");
  assert.strictEqual(first.display.raw.getAttribute("data-repeat-count"), "2", "首条 data-repeat-count 必须变为 2");
  assert.strictEqual(first.display.raw.classList.contains("ex-repeated-host"), true, "首条必须带自有宿主类");
  assert.strictEqual(first.display.raw.classList.contains("danmaku-combo-animation"), true, "首条必须带计数动画类");
  assert.ok(parseFloat(first.display.raw.style.fontSize) > 20,
    "开启放大后首条字号必须增大，实际 " + first.display.raw.style.fontSize);
  assert.strictEqual(env.api.map()["666"].count, 2, "去重表计数必须为 2");
  assert.strictEqual(env.api.map()["666"].raw, first.display.raw, "去重表记录的首条必须是第一个节点");
  assert.deepStrictEqual(order, [false, false], "原钩子必须先于本功能执行（第二条处理前还未被隐藏）");
  assert.strictEqual(env.log.errors.length, 0, "钩子驱动不得抛错");
  env.dom.window.close();
  console.log("✓ 场景 1 通过: 页面级钩子链式驱动，窗口内重复隐藏、计数 2 且首条放大");
}

/* 2. 超过时间窗口重新作为首条并重开窗口 */
function testWindowExpiryReopens() {
  const env = loadRepeat({ enabled: true, enlarge: true, seconds: 1 });
  const one = makeComment(env, "跨窗口", null, { fontSize: "20px" });
  fireHook(env, one);
  assert.strictEqual(env.api.map()["跨窗口"].count, 1, "首条记录建立");

  env.advanceNow(1001);
  const two = makeComment(env, "跨窗口", null, { fontSize: "20px" });
  fireHook(env, two);
  assert.strictEqual(two.display.raw.classList.contains("repeated-danmaku"), false,
    "超过窗口后同文本必须重新作为首条显示");
  assert.strictEqual(env.api.map()["跨窗口"].count, 1, "新首条计数必须重置为 1");
  assert.strictEqual(env.api.map()["跨窗口"].raw, two.display.raw, "去重表必须指向新首条");
  assert.strictEqual(one.display.raw.classList.contains("ex-repeated-host"), false,
    "过期旧首条的宿主标记应清理");

  env.advanceNow(500);
  const three = makeComment(env, "跨窗口", null, { fontSize: "20px" });
  fireHook(env, three);
  assert.strictEqual(three.display.raw.classList.contains("repeated-danmaku"), true,
    "窗口重新打开后，新窗口内的重复必须再次被隐藏");
  assert.strictEqual(two.display.raw.getAttribute("data-repeat-count"), "2",
    "新首条必须累计计数为 2");
  env.dom.window.close();
  console.log("✓ 场景 2 通过: 超时后重新作为首条显示并重开窗口");
}

/* 3. 不同来源房间的同文本不互相去重；文本读取优先 data.text 并可回退 raw */
function testSourceRoomSeparatesAndTextFallback() {
  const env = loadRepeat({ enabled: true, seconds: 5 });
  const a1 = makeComment(env, "同文本", "111");
  const b1 = makeComment(env, "同文本", "222");
  fireHook(env, a1);
  fireHook(env, b1);
  assert.strictEqual(a1.display.raw.classList.contains("repeated-danmaku"), false, "来源 111 首条可见");
  assert.strictEqual(b1.display.raw.classList.contains("repeated-danmaku"), false, "不同来源房间不得被去重隐藏");
  assert.strictEqual(env.api.map()["r111|同文本"].count, 1, "来源 111 独立计数");
  assert.strictEqual(env.api.map()["r222|同文本"].count, 1, "来源 222 独立计数");

  const a2 = makeComment(env, "同文本", "111");
  fireHook(env, a2);
  assert.strictEqual(a2.display.raw.classList.contains("repeated-danmaku"), true,
    "同来源房间的重复仍必须隐藏");

  // data.text 为空时回退 display.raw 的 textContent
  const fallbackRaw = env.win.document.createElement("div");
  fallbackRaw.textContent = "来自raw";
  env.win.document.body.appendChild(fallbackRaw);
  const fallbackCm = { data: { text: "  ", extraData: {} }, display: { raw: fallbackRaw } };
  assert.strictEqual(env.api.getKey(fallbackCm), "来自raw", "data.text 为空时必须回退 raw.textContent");
  assert.strictEqual(env.api.getKey({ data: { text: "  im  ", extraData: { exMsSrcRid: "7" } } }), "r7|im",
    "来源前缀与 trim 口径必须保持");
  env.dom.window.close();
  console.log("✓ 场景 3 通过: 不同来源房间独立去重，文本回退与来源键口径正确");
}

/* 4. 首条 raw 从 DOM 移除后，后续重复必须成为新首条 */
function testFirstRawDetachedPromotesNext() {
  const env = loadRepeat({ enabled: true, seconds: 5 });
  const first = makeComment(env, "断链", null);
  const hidden = makeComment(env, "断链", null);
  fireHook(env, first);
  fireHook(env, hidden);
  assert.strictEqual(hidden.display.raw.classList.contains("repeated-danmaku"), true, "前置：第二条被隐藏");

  first.display.raw.remove();
  const promoted = makeComment(env, "断链", null);
  fireHook(env, promoted);
  assert.strictEqual(promoted.display.raw.classList.contains("repeated-danmaku"), false,
    "首条离开 DOM 后，下一条必须可见并成为新首条");
  assert.strictEqual(env.api.map()["断链"].raw, promoted.display.raw, "去重表必须改指向新首条");
  assert.strictEqual(env.api.map()["断链"].count, 1, "新首条计数重置为 1");

  const nextDup = makeComment(env, "断链", null);
  fireHook(env, nextDup);
  assert.strictEqual(nextDup.display.raw.classList.contains("repeated-danmaku"), true,
    "新首条建立后，其后的重复重新按重复隐藏");
  assert.strictEqual(promoted.display.raw.getAttribute("data-repeat-count"), "2",
    "新首条必须累计到 2");
  env.dom.window.close();
  console.log("✓ 场景 4 通过: 首条脱离 DOM 后后续弹幕成为新首条，不再永久吞弹幕");
}

/* 5. 通过 ExpandTool 开关关闭清理标记/停表，重新开启恢复工作 */
function testToggleOffCleansAndOnResumes() {
  const env = loadRepeat({ enabled: true, enlarge: true, seconds: 5 });
  const first = makeComment(env, "开关", null, { fontSize: "20px" });
  const second = makeComment(env, "开关", null, { fontSize: "20px" });
  fireHook(env, first);
  fireHook(env, second);
  assert.strictEqual(second.display.raw.classList.contains("repeated-danmaku"), true, "前置：重复弹幕被隐藏");
  assert.strictEqual(first.display.raw.getAttribute("data-repeat-count"), "2", "前置：首条计数已写入");

  const repEl = env.win.document.getElementById("extool__removeRepeated");
  assert.strictEqual(repEl.checked, true, "开关初始应跟随本地设置");
  repEl.checked = false;
  repEl.dispatchEvent(new env.win.Event("change"));
  assert.strictEqual(env.api.state().isRemove, false, "关闭后状态必须为关");
  assert.strictEqual(env.win.localStorage.getItem("ExSave_isRemoveRepeatedDanmaku"), "0", "关闭必须写回存储");
  assert.strictEqual(second.display.raw.classList.contains("repeated-danmaku"), false, "关闭后不得残留隐藏节点");
  assert.strictEqual(first.display.raw.hasAttribute("data-repeat-count"), false, "关闭后必须移除 data-repeat-count");
  assert.strictEqual(first.display.raw.classList.contains("ex-repeated-host"), false, "关闭后必须移除自有宿主类");
  assert.strictEqual(first.display.raw.classList.contains("danmaku-combo-animation"), false, "关闭后必须移除动画类");
  assert.strictEqual(first.display.raw.style.fontSize, "20px", "关闭后应恢复首条原字号");
  assert.strictEqual(Object.keys(env.api.map()).length, 0, "关闭后状态必须清空");
  assert.strictEqual(env.api.state().touched, 0, "关闭后已标记节点集合必须清空");
  assert.strictEqual(env.clock.pending(), 0, "关闭后定时器与钩子轮询必须停止");

  const whileOff = makeComment(env, "开关", null);
  fireHook(env, whileOff);
  assert.strictEqual(whileOff.display.raw.classList.contains("repeated-danmaku"), false, "关闭期间不得隐藏弹幕");
  assert.strictEqual(Object.keys(env.api.map()).length, 0, "关闭期间不得积累状态");

  repEl.checked = true;
  repEl.dispatchEvent(new env.win.Event("change"));
  assert.strictEqual(env.api.state().isRemove, true, "重新开启后状态必须为开");
  assert.ok(env.clock.pending() > 0, "重新开启后清理定时器必须恢复");
  const resumedFirst = makeComment(env, "开关", null, { fontSize: "20px" });
  const resumedDup = makeComment(env, "开关", null, { fontSize: "20px" });
  fireHook(env, resumedFirst);
  fireHook(env, resumedDup);
  assert.strictEqual(resumedFirst.display.raw.classList.contains("repeated-danmaku"), false, "重开后首条必须可见");
  assert.strictEqual(resumedDup.display.raw.classList.contains("repeated-danmaku"), true, "重开后重复弹幕必须重新被隐藏");
  assert.strictEqual(resumedFirst.display.raw.getAttribute("data-repeat-count"), "2", "重开后计数功能恢复");
  env.dom.window.close();
  console.log("✓ 场景 5 通过: 开关关闭清理标记并停表，重新开启恢复去重/计数");
}

/* 6. 静态守卫：源码与 CSS 不再依赖旧锚点与哈希类名 */
function testStaticGuards() {
  const forbidden = ["/firstqueue", "e.display=new e.renderer(e);", ".danmu-fbb2a3", "dom.comment"];
  forbidden.forEach(function (token) {
    assert.strictEqual(REPEATED_SRC.indexOf(token), -1,
      "RemoveRepeatedDanmaku.js 不得再包含 " + token);
    assert.strictEqual(REPEATED_CSS.indexOf(token), -1,
      "RemoveRepeatedDanmaku.css 不得再包含 " + token);
  });
  assert.strictEqual(REPEATED_SRC.indexOf("scriptHook("), -1, "不得再注册任何页面脚本钩子");
  assert.ok(REPEATED_SRC.indexOf("__onDouyuExDanmakuRendered") !== -1, "必须订阅页面渲染钩子");
  assert.ok(REPEATED_SRC.indexOf("ExGuard_pollFor") !== -1, "钩子未就位必须有上限轮询重试");
  assert.ok(REPEATED_CSS.indexOf(".repeated-danmaku") !== -1, "CSS 必须保留隐藏规则");
  assert.ok(REPEATED_CSS.indexOf("[data-repeat-count]::before") !== -1, "CSS 必须保留通用计数样式");
  assert.ok(REPEATED_CSS.indexOf(".ex-repeated-host") !== -1, "CSS 必须用自有类控制字号过渡");
  assert.strictEqual(EXPAND_SHIELD_SRC.indexOf("Ex_Style_RemoveRepeatedDanmaku"), -1,
    "关闭时不得再清理不存在的 StyleHook id");
  // 渲染包装器必须把每条原生弹幕转发到页面级订阅入口；否则本功能永远收不到事件
  assert.ok(MERGE_SRC.indexOf("W.__onDouyuExDanmakuRendered(cm)") !== -1,
    "多屏合并的 render 包装器必须调用页面级 __onDouyuExDanmakuRendered");
  console.log("✓ 场景 6 通过: 静态守卫（无旧锚点/哈希类名/dom.comment/无效 StyleHook 清理）");
}

/* 7. 钩子暂缺时有上限轮询重试，出现后自动订阅 */
function testHookPollingWhenMissing() {
  const env = loadRepeat({ enabled: true, seconds: 5, withHook: false });
  assert.strictEqual(env.win.__onDouyuExDanmakuRendered, undefined, "前置：页面钩子尚未出现");
  assert.ok(env.clock.pending() >= 2, "钩子缺失时必须挂有上限轮询（另有清理定时器）");
  env.clock.advance(1000);
  assert.ok(env.log.warns.every(function (w) { return w.indexOf("已放弃") === -1; }),
    "尚未达到上限时不得宣告放弃");

  const originalCalls = [];
  env.win.__onDouyuExDanmakuRendered = function (cm) { originalCalls.push(cm); };
  env.clock.advance(1000);
  assert.strictEqual(typeof env.win.__onDouyuExDanmakuRendered, "function", "页面钩子仍存在");
  assert.strictEqual(env.clock.pending(), 1, "钩子命中后必须停掉轮询，只保留清理定时器");

  const first = makeComment(env, "轮询", null);
  const second = makeComment(env, "轮询", null);
  fireHook(env, first);
  fireHook(env, second);
  assert.strictEqual(originalCalls.length, 2, "轮询接上后必须保持原钩子链式调用");
  assert.strictEqual(second.display.raw.classList.contains("repeated-danmaku"), true,
    "轮询接上钩子后重复弹幕必须被隐藏");
  assert.strictEqual(env.clock.errors.length, 0, "轮询回调不得漏出异常");
  env.dom.window.close();
  console.log("✓ 场景 7 通过: 钩子缺失时有上限轮询，出现后自动链式订阅");
}

/* 8. 回调异常与重入幂等：吞掉异常并留痕，不破坏原钩子 */
function testErrorsSwallowedAndChainIdempotent() {
  let calls = 0;
  const env = loadRepeat({
    enabled: true,
    seconds: 5,
    hook: function () { calls++; throw new Error("original boom"); },
  });
  const first = makeComment(env, "异常", null);
  const second = makeComment(env, "异常", null);
  assert.doesNotThrow(function () { fireHook(env, first); }, "原钩子抛错不得漏出");
  assert.doesNotThrow(function () { fireHook(env, second); }, "原钩子抛错时仍不得漏出");
  assert.strictEqual(calls, 2, "原钩子每次都必须被调用一次（重复初始化不得套娃）");
  assert.strictEqual(second.display.raw.classList.contains("repeated-danmaku"), true,
    "原钩子抛错不得妨碍本功能处理");
  assert.ok(env.log.warns.some(function (w) { return w.indexOf("屏蔽重复弹幕") !== -1; }),
    "异常必须通过 ExGuard_warn 留痕，实际 " + JSON.stringify(env.log.warns));
  assert.strictEqual(env.log.errors.length, 0, "console.error 不得被触发");

  const poisoned = { display: { get raw() { throw new Error("raw boom"); } } };
  assert.doesNotThrow(function () { fireHook(env, poisoned); }, "处理过程异常必须被吞掉");
  env.dom.window.close();
  console.log("✓ 场景 8 通过: 原钩子/处理异常均吞掉并留痕，链式调用幂等");
}

/* 9. 秒数修改后按新窗口重新应用 */
function testSecondsChangeReappliesWindow() {
  const env = loadRepeat({ enabled: true, seconds: 5 });
  const secEl = env.win.document.getElementById("extool__repeatedSeconds");
  const first = makeComment(env, "秒数", null);
  fireHook(env, first);
  const oldExpire = env.api.map()["秒数"].expireAt;
  assert.strictEqual(oldExpire - 1700000000000, 5000, "初始窗口 5 秒");

  secEl.value = "10";
  secEl.dispatchEvent(new env.win.Event("input"));
  assert.strictEqual(env.api.state().seconds, 10, "秒数变量必须更新");
  assert.strictEqual(env.win.localStorage.getItem("ExSave_repeatedDanmakuSeconds"), "10", "秒数必须写回存储");
  assert.strictEqual(env.api.map()["秒数"].expireAt - 1700000000000, 10000,
    "功能开启时修改秒数必须按新窗口重新应用");
  env.dom.window.close();
  console.log("✓ 场景 9 通过: 秒数设置修改后按新窗口重新应用并持久化");
}

(async function main() {
  console.log("=== 屏蔽/放大重复弹幕回归测试 ===");
  testDuplicateWithinWindow();
  testWindowExpiryReopens();
  testSourceRoomSeparatesAndTextFallback();
  testFirstRawDetachedPromotesNext();
  testToggleOffCleansAndOnResumes();
  testStaticGuards();
  testHookPollingWhenMissing();
  testErrorsSwallowedAndChainIdempotent();
  testSecondsChangeReappliesWindow();
  console.log("=== 屏蔽/放大重复弹幕 9 组场景全部通过 ===");
})().catch(function (e) {
  console.error("测试失败:", e && e.stack ? e.stack : e);
  process.exit(1);
});
