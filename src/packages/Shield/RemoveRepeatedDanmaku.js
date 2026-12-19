let isRemoveRepeatedDanmaku = getLocalIsRemoveRepeatedDanmaku();
let repeatedDanmakuSeconds = getLocalRepeatedDanmakuSeconds();
let isEnlargeDanmaku = getLocalIsEnlargeDanmaku();

/* 去重状态：key -> { expireAt, raw, count, origFontSize }。
   raw 是窗口内首条弹幕节点；只有它仍在 DOM 中时，后续重复才隐藏并可累计放大。 */
let repeatedDanmakuMap = {};
/* 被本功能动过的节点（隐藏的重复弹幕、首条宿主），关闭/清理时按它还原 */
let repeatedDanmakuTouchedNodes = new Set();
/* 记录首条节点被我们改动前的内联字号，关闭功能时恢复 */
let repeatedDanmakuOriginalFontSizeMap = new WeakMap();

let repeatedDanmakuCleanupTimer = null;
let repeatedDanmakuHookPoll = null;
let repeatedDanmakuWrappedHook = null;

// 轮询参数：默认 1 秒 × 60 次（1 分钟）；测试会改这份配置来验证上限
let RemoveRepeatedDanmaku_pollOpts = { intervalMs: 1000, maxTries: 60, tag: "屏蔽重复弹幕" };

try {
  if (isRemoveRepeatedDanmaku) removeRepeatedDanmaku();
} catch (e) {
  ExGuard_warn("屏蔽重复弹幕", "启动时挂载失败，稍后随面板重绘再试", e);
}

// 兼容占位：不再向页面脚本钩子注册任何源码替换。
function initPkg_Shield_RemoveRepeatedDanmaku_ScriptHook() {}

function RemoveRepeatedDanmaku_getWindow() {
  try {
    if (typeof unsafeWindow !== "undefined" && unsafeWindow) return unsafeWindow;
  } catch (e) {}
  return typeof window !== "undefined" ? window : null;
}

function RemoveRepeatedDanmaku_addClass(node, name) {
  if (!node || !name) return;
  try {
    if (node.classList && typeof node.classList.add === "function") {
      node.classList.add(name);
      return;
    }
    if (typeof node.className === "string") {
      const parts = node.className.split(/\s+/);
      if (parts.indexOf(name) === -1) {
        node.className = (node.className ? node.className + " " : "") + name;
      }
    }
  } catch (e) {}
}

function RemoveRepeatedDanmaku_removeClass(node, name) {
  if (!node || !name) return;
  try {
    if (node.classList && typeof node.classList.remove === "function") {
      node.classList.remove(name);
      return;
    }
    if (typeof node.className === "string") {
      const kept = node.className.split(/\s+/).filter(function (part) {
        return part && part !== name;
      });
      node.className = kept.join(" ");
    }
  } catch (e) {}
}

function RemoveRepeatedDanmaku_isAttached(node) {
  if (!node) return false;
  try {
    if (typeof node.isConnected === "boolean") return node.isConnected;
    const doc = node.ownerDocument || document;
    return !!(doc && doc.documentElement && doc.documentElement.contains(node));
  } catch (e) {
    return false;
  }
}

function RemoveRepeatedDanmaku_readFontSize(node) {
  try {
    if (typeof window !== "undefined" && window.getComputedStyle && node) {
      const computed = window.getComputedStyle(node);
      if (computed && computed.fontSize) return computed.fontSize;
    }
  } catch (e) {}
  try {
    if (node && node.style && node.style.fontSize) return node.style.fontSize;
  } catch (e) {}
  return "20px";
}

function RemoveRepeatedDanmaku_forgetNode(node) {
  if (!node) return;
  try {
    RemoveRepeatedDanmaku_removeClass(node, "repeated-danmaku");
    RemoveRepeatedDanmaku_removeClass(node, "ex-repeated-host");
    RemoveRepeatedDanmaku_removeClass(node, "danmaku-combo-animation");
    if (typeof node.removeAttribute === "function") node.removeAttribute("data-repeat-count");
    if (node.style && repeatedDanmakuOriginalFontSizeMap.has(node)) {
      const original = repeatedDanmakuOriginalFontSizeMap.get(node);
      if (original) {
        node.style.fontSize = original;
      } else if (typeof node.style.removeProperty === "function") {
        node.style.removeProperty("font-size");
      } else {
        node.style.fontSize = "";
      }
      repeatedDanmakuOriginalFontSizeMap.delete(node);
    }
    if (repeatedDanmakuTouchedNodes && typeof repeatedDanmakuTouchedNodes.delete === "function") {
      repeatedDanmakuTouchedNodes.delete(node);
    }
  } catch (e) {}
}

function RemoveRepeatedDanmaku_clearMarkedNodes() {
  if (!repeatedDanmakuTouchedNodes) return;
  repeatedDanmakuTouchedNodes.forEach(function (node) {
    RemoveRepeatedDanmaku_forgetNode(node);
  });
  if (typeof repeatedDanmakuTouchedNodes.clear === "function") repeatedDanmakuTouchedNodes.clear();
}

/* 去重键：优先 cm.data.text，空时退回 cm.display.raw 的文本；来源房间加 r<rid>| 前缀，
   不同房间的相同内容必须各自计数。新路径只接收 cm 对象；兼容旧调用时允许传弹幕节点。 */
function RemoveRepeatedDanmaku_getKey(source) {
  if (!source) return "";
  let data = null;
  let raw = null;
  try {
    if (source.data && typeof source.data === "object") {
      data = source.data;
      raw = source.display && source.display.raw;
    } else {
      const attached = source["comment"];
      if (attached) {
        data = attached.data || null;
        raw = (attached.display && attached.display.raw) || source;
      } else {
        raw = source;
      }
    }
  } catch (e) {
    return "";
  }
  let text = data && typeof data.text === "string" ? data.text.trim() : "";
  if (!text) {
    try {
      if (raw && typeof raw.textContent === "string") text = raw.textContent.trim();
      else if (source && typeof source.textContent === "string") text = source.textContent.trim();
    } catch (e) {}
  }
  if (!text) return "";
  const src = data && data.extraData && data.extraData.exMsSrcRid;
  return src ? "r" + src + "|" + text : text;
}

function RemoveRepeatedDanmaku_process(cm) {
  if (!cm) return;
  const raw = cm.display && cm.display.raw;
  if (!raw) return;
  const key = RemoveRepeatedDanmaku_getKey(cm);
  if (!key) return;

  const now = Date.now();
  let record = repeatedDanmakuMap[key];
  if (record && (!record.raw || !RemoveRepeatedDanmaku_isAttached(record.raw))) {
    // 首条已离开 DOM：不能继续把它当首条，否则后续弹幕会全部被隐藏
    if (record.raw && record.raw !== raw) RemoveRepeatedDanmaku_forgetNode(record.raw);
    delete repeatedDanmakuMap[key];
    record = null;
  }

  if (record && now <= record.expireAt) {
    // 窗口内重复：当前节点隐藏，首条节点累加计数（仍连接才计数/放大）
    if (raw !== record.raw) {
      RemoveRepeatedDanmaku_addClass(raw, "repeated-danmaku");
      repeatedDanmakuTouchedNodes.add(raw);
    }
    const firstRaw = record.raw;
    record.count = (Number(record.count) || 1) + 1;
    RemoveRepeatedDanmaku_addClass(firstRaw, "ex-repeated-host");
    repeatedDanmakuTouchedNodes.add(firstRaw);
    if (typeof firstRaw.setAttribute === "function") {
      firstRaw.setAttribute("data-repeat-count", String(record.count));
    }
    if (isEnlargeDanmaku) {
      if (!repeatedDanmakuOriginalFontSizeMap.has(firstRaw)) {
        repeatedDanmakuOriginalFontSizeMap.set(firstRaw, firstRaw.style ? firstRaw.style.fontSize || "" : "");
      }
      const baseFontSize = parseFloat(record.origFontSize) || 20;
      const newFontSize = Math.min(baseFontSize + (record.count - 1) * 2, 40);
      if (firstRaw.style) firstRaw.style.fontSize = newFontSize + "px";
      RemoveRepeatedDanmaku_removeClass(firstRaw, "danmaku-combo-animation");
      try { void firstRaw.offsetWidth; } catch (e) {}
      RemoveRepeatedDanmaku_addClass(firstRaw, "danmaku-combo-animation");
    }
    return;
  }

  if (record) {
    if (record.raw && record.raw !== raw) RemoveRepeatedDanmaku_forgetNode(record.raw);
    delete repeatedDanmakuMap[key];
  }

  // 新首条：确保可见并重开窗口
  RemoveRepeatedDanmaku_removeClass(raw, "repeated-danmaku");
  RemoveRepeatedDanmaku_removeClass(raw, "danmaku-combo-animation");
  RemoveRepeatedDanmaku_addClass(raw, "ex-repeated-host");
  repeatedDanmakuTouchedNodes.add(raw);
  if (raw.style && !repeatedDanmakuOriginalFontSizeMap.has(raw)) {
    repeatedDanmakuOriginalFontSizeMap.set(raw, raw.style.fontSize || "");
  }
  repeatedDanmakuMap[key] = {
    expireAt: now + repeatedDanmakuSeconds * 1000,
    raw: raw,
    count: 1,
    origFontSize: RemoveRepeatedDanmaku_readFontSize(raw)
  };
}

function RemoveRepeatedDanmaku_onRendered(cm) {
  try {
    if (!isRemoveRepeatedDanmaku) return;
    RemoveRepeatedDanmaku_process(cm);
  } catch (e) {
    ExGuard_warn("屏蔽重复弹幕", "处理弹幕失败（已跳过这一条，不影响原生渲染）", e);
  }
}

function RemoveRepeatedDanmaku_installHookWrapper() {
  const W = RemoveRepeatedDanmaku_getWindow();
  if (!W) return false;
  let current;
  try {
    current = W.__onDouyuExDanmakuRendered;
  } catch (e) {
    return false;
  }
  if (typeof current !== "function") return false;
  if (current.__exRepeatedDanmakuHook === true) {
    repeatedDanmakuWrappedHook = current;
    return true;
  }
  const previous = current;
  const wrapper = function (cm) {
    let result;
    try {
      result = previous.apply(this, arguments);
    } catch (e) {
      ExGuard_warn("屏蔽重复弹幕", "原页面渲染钩子抛错（已吞掉，不影响原生弹幕）", e);
    }
    try {
      RemoveRepeatedDanmaku_onRendered(cm);
    } catch (e) {
      ExGuard_warn("屏蔽重复弹幕", "渲染订阅回调异常（已吞掉）", e);
    }
    return result;
  };
  wrapper.__exRepeatedDanmakuHook = true;
  try {
    W.__onDouyuExDanmakuRendered = wrapper;
  } catch (e) {
    ExGuard_warn("屏蔽重复弹幕", "挂载页面渲染钩子订阅失败", e);
    return false;
  }
  repeatedDanmakuWrappedHook = wrapper;
  return true;
}

function RemoveRepeatedDanmaku_cancelHookPoll() {
  if (repeatedDanmakuHookPoll && typeof repeatedDanmakuHookPoll.cancel === "function") {
    repeatedDanmakuHookPoll.cancel();
  }
  repeatedDanmakuHookPoll = null;
}

function RemoveRepeatedDanmaku_ensureHookSubscription() {
  if (!isRemoveRepeatedDanmaku) return false;
  if (RemoveRepeatedDanmaku_installHookWrapper()) {
    RemoveRepeatedDanmaku_cancelHookPoll();
    return true;
  }
  if (repeatedDanmakuHookPoll && repeatedDanmakuHookPoll.done) repeatedDanmakuHookPoll = null;
  if (!repeatedDanmakuHookPoll) {
    const pollOpts = Object.assign({ tag: "屏蔽重复弹幕" }, RemoveRepeatedDanmaku_pollOpts);
    repeatedDanmakuHookPoll = ExGuard_pollFor(
      function () {
        const W = RemoveRepeatedDanmaku_getWindow();
        return W && typeof W.__onDouyuExDanmakuRendered === "function" ? W.__onDouyuExDanmakuRendered : null;
      },
      function () {
        repeatedDanmakuHookPoll = null;
        if (!isRemoveRepeatedDanmaku) return;
        RemoveRepeatedDanmaku_installHookWrapper();
      },
      pollOpts
    );
  }
  return false;
}

function removeRepeatedDanmaku() {
  if (!isRemoveRepeatedDanmaku) return;
  startRepeatedDanmakuCleanupTimer();
  RemoveRepeatedDanmaku_ensureHookSubscription();
}

/* 秒数设置变化：功能开启时按新窗口重新计时期限，并确保订阅/定时器仍在 */
function RemoveRepeatedDanmaku_applyWindow() {
  let seconds = parseInt(repeatedDanmakuSeconds, 10);
  if (isNaN(seconds) || seconds < 1) seconds = 5;
  if (seconds > 300) seconds = 300;
  repeatedDanmakuSeconds = seconds;
  if (!isRemoveRepeatedDanmaku) return;
  const now = Date.now();
  const keys = Object.keys(repeatedDanmakuMap);
  for (let i = 0; i < keys.length; i++) {
    const record = repeatedDanmakuMap[keys[i]];
    if (record) record.expireAt = now + seconds * 1000;
  }
  startRepeatedDanmakuCleanupTimer();
  RemoveRepeatedDanmaku_ensureHookSubscription();
}

function stopRemoveRepeatedDanmaku() {
  isRemoveRepeatedDanmaku = false;
  RemoveRepeatedDanmaku_cancelHookPoll();
  stopRepeatedDanmakuCleanupTimer();
  RemoveRepeatedDanmaku_clearMarkedNodes();
}

// 定期清理过期的弹幕记录
function cleanupExpiredRepeatedDanmaku() {
  const now = Date.now();
  const keys = Object.keys(repeatedDanmakuMap);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const record = repeatedDanmakuMap[key];
    if (!record || record.expireAt <= now) {
      delete repeatedDanmakuMap[key];
    }
  }
  if (repeatedDanmakuTouchedNodes && typeof repeatedDanmakuTouchedNodes.forEach === "function") {
    repeatedDanmakuTouchedNodes.forEach(function (node) {
      if (!RemoveRepeatedDanmaku_isAttached(node)) repeatedDanmakuTouchedNodes.delete(node);
    });
  }
}

// 启动清理定时器
function startRepeatedDanmakuCleanupTimer() {
  if (repeatedDanmakuCleanupTimer) return;
  repeatedDanmakuCleanupTimer = setInterval(cleanupExpiredRepeatedDanmaku, 20000);
}

// 停止清理定时器
function stopRepeatedDanmakuCleanupTimer() {
  if (repeatedDanmakuCleanupTimer) {
    clearInterval(repeatedDanmakuCleanupTimer);
    repeatedDanmakuCleanupTimer = null;
  }
  // 清空状态释放内存
  repeatedDanmakuMap = {};
}

function saveRemoveRepeatedDanmaku() {
  setLocalIsRemoveRepeatedDanmaku(isRemoveRepeatedDanmaku);
}

function getLocalIsRemoveRepeatedDanmaku() {
  return localStorage.getItem("ExSave_isRemoveRepeatedDanmaku") === "1";
}

function setLocalIsRemoveRepeatedDanmaku(value) {
  localStorage.setItem("ExSave_isRemoveRepeatedDanmaku", value ? "1" : "0");
}

function getLocalRepeatedDanmakuSeconds() {
  const saved = localStorage.getItem("ExSave_repeatedDanmakuSeconds");
  if (saved) {
    const value = parseInt(saved);
    // 面板允许 1-300 秒；这里也按同一区间读回，避免设置 60 秒以上被悄悄回到 5
    if (!isNaN(value) && value >= 1 && value <= 300) {
      return value;
    }
  }
  return 5; // 默认5秒
}

function setLocalRepeatedDanmakuSeconds(value) {
  localStorage.setItem("ExSave_repeatedDanmakuSeconds", value.toString());
}

function getLocalIsEnlargeDanmaku() {
  const saved = localStorage.getItem("ExSave_isEnlargeDanmaku");
  if (saved === null) {
    return false; // 默认不开启放大功能
  }
  return saved === "1";
}

function setLocalIsEnlargeDanmaku(value) {
  localStorage.setItem("ExSave_isEnlargeDanmaku", value ? "1" : "0");
}
