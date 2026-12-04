/* ==================== 弹幕发送成功与系统屏蔽词检测（原作者单槽算法 + 加固） ==================== */
/*
 * 算法来源：原作者 小淳 的 myLastBarrage 单槽比对法（c01f090 版本）。
 *
 * 原理：_Handle 只记录"最近一条属于自己的原始报文"；当聊天区新增自身弹幕节点时，
 *       防抖后把该节点文本与最近回执文本比对，不一致即判定为发送失败/被系统屏蔽。
 *
 * 相比旧版"pending 队列 + 逐条超时确认"的关键优势：
 *   斗鱼在发送弹幕时会先乐观插入节点，服务端回执到达后还可能重渲染产生第二个同文本节点。
 *   单槽算法下两个节点都会与同一份回执文本比对并同时通过，天然免疫该场景导致的误判。
 *
 * 加固项：
 *   1. 自弹幕识别优先用 uid 精确匹配，昵称归一化匹配次之，最后才用原作者宽松包含兜底；
 *   2. 回执文本经 stt_unescape 反转义（@S→/、@A→@）后再比对；
 *   3. 剥离图片弹幕占位符与斗鱼表情码（[表情名] / [emot:dyXXX]），回执与 DOM 两侧对称处理；
 *   4. 只要尚未收到过任何自身回执，一律不做判定（宁可不报，绝不误报）；
 *   5. 熔断保护：连续跟踪到自身弹幕却始终零回执时整体停用检测，杜绝全量误判；
 *   6. 迟到回执自愈：回执到达后自动撤销已误标的删除线与提示标签。
 *
 * 误判史（都指向同一类根因：回执原文与 DOM 文本不等价）：
 *   - 重渲染双节点：单槽算法天然免疫（见上）；
 *   - 表情弹幕：斗鱼把表情码渲染成 <img>，DOM 文本里整段消失 → 第 3 项加固修复。
 */

let myLastBarrage = ""; // 最近一条属于自己的原始弹幕报文
let barrageSendCheckTimer = 0;
let selfNodeTrackedCount = 0;
let firstSelfNodeAt = 0;
let barrageCheckDisabled = false;
let barrageCheckNoticeShown = false;

// 判定现场快照。这条链路线上无法复现（既可能是消息真被房间静默丢弃，
// 也可能是某条回执通道断线窗口内漏掉了回执），所以判定时把比对双方与
// 各通道活性记进提示标签的悬停 title，并同步打一条控制台日志；
// 弹幕区的可见文案（删除线 + (可能发送失败)）不因此改变。
let lastSelfEchoAt = 0;
let lastSelfEchoChannel = "";
let channelLastSeenAt = {};

// 判定防抖延时(ms)：需留出服务端回执在网络上的往返时间
const BARRAGE_CHECK_DELAY = 400;
// 连发时再给本条一个回执窗口：上一条的回执可能先到，不能据此把本条判死
const BARRAGE_CHECK_GRACE_MS = 1200;
// 最近回执队列：只留 5 条 / 10 秒，足够覆盖连发，也不会无限增长
const BARRAGE_ECHO_KEEP_MS = 10000;
const BARRAGE_ECHO_KEEP_MAX = 5;
// 熔断阈值：跟踪到自身弹幕达到该数量且始终零回执，则停用检测
const BARRAGE_BREAKER_MIN_NODES = 5;
const BARRAGE_BREAKER_MIN_MS = 5000;
// 全屏浮层：斗鱼在网页全屏 / 播放器全屏下把整个聊天列隐藏
// （样式 body.is-fullScreen .main__a3F0Y > :not(.player__jsy1T) { display: none }），
// 列表里的删除线与提示等于不存在，因此在播放器上再补一份可见提示。
const BARRAGE_OVERLAY_CLASS = "ex-danmaku-send-fail";
const BARRAGE_OVERLAY_MS = 6000;
let barrageOverlayTimer = 0;

/**
 * 最近几条自身回执的文本。
 * 旧实现只有一个 myLastBarrage 单槽：连发 A→B 时，若 A 的回执晚于 B 的节点到达，
 * B 会被拿去和 A 的文本比对，产生“可能发送失败”的误标（要等 B 的回执到了才自愈）。
 */
let recentSelfEchoes = [];

function rememberSelfEcho(text) {
  if (!text) return;
  let now = Date.now();
  recentSelfEchoes.push({ text: text, at: now });
  while (recentSelfEchoes.length > BARRAGE_ECHO_KEEP_MAX ||
         (recentSelfEchoes.length && now - recentSelfEchoes[0].at > BARRAGE_ECHO_KEEP_MS)) {
    recentSelfEchoes.shift();
  }
}

function hasSelfEcho(text) {
  if (!text) return false;
  let now = Date.now();
  for (let i = 0; i < recentSelfEchoes.length; i++) {
    let echo = recentSelfEchoes[i];
    if (echo.text === text && now - echo.at <= BARRAGE_ECHO_KEEP_MS) return true;
  }
  return false;
}

// 锚定字段边界取值，避免 nn@= 误命中 bnn@=（粉丝牌名称）
function getFieldValue(raw, key) {
  if (!raw) return "";
  let m = String(raw).match(new RegExp("(?:^|/)" + key + "@=([^/]*)"));
  return m ? m[1] : "";
}

// 昵称归一化：去除尾部装饰性冒号与多余空白
function normalizeNick(s) {
  return String(s || "").replace(/[：:]+$/g, "").replace(/\s+/g, " ").trim();
}

// 弹幕文本归一化：剥离"会被渲染成图片的占位符"并压缩空白。
// 斗鱼会把 [表情名] / [emot:dyXXX] 整段替换成 <img>（实机：<picture><img class="Emot-image">），
// 该段在 DOM 文本里彻底消失，而回执报文里仍是原文；若只比对原文，
// 任何"文字+表情"的弹幕都会被误判成发送失败，且迟到回执自愈用同一套比对、同样救不回来。
// 因此回执侧与 DOM 侧必须走同一个归一化，对称剥离这些占位符。
function normalizeDanmakuText(s) {
  return String(s || "")
    .replace(/\[DouyuEx图片[^\]]+\]/g, "")
    .replace(/\[(?:emot:dy)?[^\]\s]{1,32}\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 判断报文是否属于自己发送
function isSelfChatmsg(text) {
  if (!text) return false;

  let uid = getFieldValue(text, "uid");
  if (my_uid && uid && String(uid) === String(my_uid)) return true;

  let nn = getFieldValue(text, "nn");
  if (myName && nn && normalizeNick(nn) === normalizeNick(myName)) return true;

  // 原作者兜底：原始报文宽松包含（要求昵称足够长，降低被他人弹幕内容误命中的概率）
  if (myName && myName.length >= 3 && text.indexOf(myName) !== -1) return true;

  return false;
}

// 从原始报文中提取回执文本（反转义 + 归一化）
function extractEchoText(rawPacket) {
  if (!rawPacket) return "";

  let txt = "";
  if (typeof stt_deserialize === "function") {
    let data = stt_deserialize(rawPacket);
    if (data && !Array.isArray(data) && typeof data.txt === "string") {
      txt = data.txt;
    }
  }
  if (!txt) {
    txt = getFieldValue(rawPacket, "txt");
    if (typeof stt_unescape === "function") txt = stt_unescape(txt);
  }

  return normalizeDanmakuText(txt);
}

// 迟到回执自愈：撤销此前误标的删除线与提示标签
function healDanmakuFailedMark(echoText) {
  if (!echoText) return;
  let tips = document.querySelectorAll(".ex-danmaku-blocked-tip");
  for (let i = 0; i < tips.length; i++) {
    let tip = tips[i];
    let contentEl = tip.previousSibling;
    if (!contentEl || contentEl.nodeType !== 1) continue;
    if (normalizeDanmakuText(contentEl.innerText || contentEl.textContent) !== echoText) continue;

    contentEl.style.textDecoration = "";
    contentEl.style.textDecorationLine = "";
    contentEl.style.textDecorationColor = "";
    if (tip.parentNode) tip.parentNode.removeChild(tip);
  }

  // 全屏浮层同样撤掉：它和对上的回执文本一一对应（data-ex-text）
  let overlays = document.querySelectorAll("." + BARRAGE_OVERLAY_CLASS);
  for (let i = 0; i < overlays.length; i++) {
    if (overlays[i].getAttribute("data-ex-text") !== echoText) continue;
    if (overlays[i].parentNode) overlays[i].parentNode.removeChild(overlays[i]);
    clearTimeout(barrageOverlayTimer);
    barrageOverlayTimer = 0;
  }
}

// 记录自身弹幕回执
function recordSelfEcho(text) {
  myLastBarrage = text;
  let echoText = extractEchoText(text);
  rememberSelfEcho(echoText);
  healDanmakuFailedMark(echoText);
}

/**
 * 判定一条自弹幕是否失败。
 * retry = 0 是 400ms 的首次判定；此时若队列里没有本条的回执，先不进结论，
 * 再等一个回执窗口（BARRAGE_CHECK_GRACE_MS）后复核一次 —— 连发的迟到回执就在这个窗口里到。
 */
function judgeSelfDanmu(node, contentEl, localText, retry) {
  if (barrageCheckDisabled) return;
  if (!myLastBarrage) return;          // 尚未收到任何自身回执 → 无法判定，宁可不报
  if (hasSelfEcho(localText)) return;  // 队列里已有本条回执 = 发送成功
  let echoText = extractEchoText(myLastBarrage);
  if (!echoText) return;
  if (echoText === localText) return;
  if (retry < 1 && selfNodeTrackedCount >= 2) {
    // 只有“这条之前已经跟踪过别的自弹幕”时才需要宽限：
    // 单发场景下最近一条回执只可能是本条自己的，没有推迟的必要。
    setTimeout(function () {
      judgeSelfDanmu(node, contentEl, localText, retry + 1);
    }, BARRAGE_CHECK_GRACE_MS);
    return;
  }
  markDanmakuFailed(node, contentEl, localText, buildCheckDiagnostic(localText, echoText));
}

// 判定现场快照：比对双方 + 各回执通道的最近活动时间。
// 展示位置：提示标签的悬停 title（用户看）+ 控制台 console.log（开发者看）。
// 弹幕区的可见文案不新增任何字——仍是 删除线 + (可能发送失败)。
function buildCheckDiagnostic(localText, echoText) {
  let now = Date.now();
  let ago = function (t) { return t ? Math.round((now - t) / 1000) + "s前" : "无"; };
  let chans = Object.keys(channelLastSeenAt).map(function (k) {
    return k + " " + ago(channelLastSeenAt[k]);
  }).join("，") || "无";

  return "回执文本=" + (echoText || "(空)") +
    "；本条文本=" + (localText || "(空)") +
    "；上次自身回执=" + ago(lastSelfEchoAt) + (lastSelfEchoChannel ? "（" + lastSelfEchoChannel + "）" : "") +
    "；通道活性：" + chans;
}

// ---------- 全屏下的可见提示（issue #21） ----------
/*
 * 全屏判定看三处，任一成立就认为「列表里的标记用户看不到」：
 *   1. Fullscreen API（播放器全屏，页面的 :fullscreen 样式也归这条）；
 *   2. body 上的 is-fullScreen / is-fullScreenPageNew（斗鱼网页全屏，新旧两套布局各用一个）；
 *   3. 弹幕列表被 display:none 隐藏（含整列祖先被隐藏）—— 不依赖上述信号，兜住布局再次改版。
 */
function barrageCheck_isFullScreen() {
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement ||
        document.mozFullScreenElement || document.msFullscreenElement) return true;
    let body = document.body;
    if (!body || !body.classList) return false;
    return body.classList.contains("is-fullScreen") || body.classList.contains("is-fullScreenPageNew");
  } catch (e) {
    return false;
  }
}

function barrageCheck_listMarkHidden() {
  if (barrageCheck_isFullScreen()) return true;
  try {
    let node = document.getElementById("js-barrage-list") || document.querySelector(".Barrage-list");
    if (!node || !window.getComputedStyle) return false;
    // 逐级向上看 display：computed style 不继承，只查自己会漏掉"整列被隐藏"这种情形。
    // 只认 display:none —— 页面若改用位移/零宽隐藏，仍要靠上面的全屏信号兜。
    while (node && node.nodeType === 1) {
      if (window.getComputedStyle(node).display === "none") return true;
      if (node === document.body) break;
      node = node.parentElement;
    }
    return false;
  } catch (e) {
    return false;
  }
}

function barrageCheck_removeOverlay() {
  clearTimeout(barrageOverlayTimer);
  barrageOverlayTimer = 0;
  let olds = document.querySelectorAll("." + BARRAGE_OVERLAY_CLASS);
  for (let i = 0; i < olds.length; i++) {
    if (olds[i].parentNode) olds[i].parentNode.removeChild(olds[i]);
  }
}

// 真全屏时只有全屏元素内部的节点会渲染，所以优先挂全屏元素；
// 网页全屏没走 Fullscreen API，退回播放器根节点（再退 case 容器 / body）。
function barrageCheck_overlayHost() {
  return document.fullscreenElement ||
    document.querySelector("#__h5player") ||
    document.querySelector("#js-player-video-case") ||
    document.body;
}

/**
 * 播放器浮层：红色标识 + 删除线文本 + 「可能发送失败」。
 * 可见文案与列表里的标记保持一致，判定依据挂在 title 上（含 回执文本=什么），
 * 用来区分「被直播间屏蔽词拦截」与「真的没发出去」两种情形。
 */
function barrageCheck_showOverlay(localText, diagnostic) {
  if (!barrageCheck_listMarkHidden()) return;
  let host = barrageCheck_overlayHost();
  if (!host) return;

  barrageCheck_removeOverlay();

  let box = document.createElement("div");
  box.className = BARRAGE_OVERLAY_CLASS;
  box.setAttribute("data-ex-text", localText || "");
  box.style.cssText = "position:fixed;left:50%;bottom:96px;transform:translateX(-50%);" +
    "display:flex;align-items:center;gap:6px;max-width:70vw;padding:6px 12px;border-radius:6px;" +
    "background:rgba(0,0,0,.72);font-size:13px;line-height:1.4;cursor:pointer;" +
    "pointer-events:auto;z-index:2147483000;";

  let mark = document.createElement("span");
  mark.textContent = "!";
  mark.style.cssText = "flex:0 0 auto;width:16px;height:16px;border-radius:50%;" +
    "background:#ff4d4f;color:#fff;font-size:12px;font-weight:700;line-height:16px;text-align:center;";

  let content = document.createElement("span");
  content.textContent = localText || "本条弹幕";
  content.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" +
    "color:#f5f5f5;text-decoration:line-through;text-decoration-color:#ff4d4f;";

  let label = document.createElement("span");
  label.textContent = "可能发送失败";
  label.style.cssText = "flex:0 0 auto;color:#ff9f9f;";

  box.title = "该条弹幕发送失败/可能被系统屏蔽，不会被其他人看到（可能会误判）。" +
    (diagnostic ? "判定依据：" + diagnostic : "");

  box.appendChild(mark);
  box.appendChild(content);
  box.appendChild(label);
  box.addEventListener("click", barrageCheck_removeOverlay);
  host.appendChild(box);

  barrageOverlayTimer = setTimeout(barrageCheck_removeOverlay, BARRAGE_OVERLAY_MS);
}

function markDanmakuFailed(node, contentEl, localText, diagnostic) {
  if (!contentEl || !contentEl.parentNode) return;

  contentEl.style.textDecoration = "line-through gray 1px";
  contentEl.style.textDecorationLine = "line-through";
  contentEl.style.textDecorationColor = "gray";

  // 列表标记在聊天列里，全屏时整列不可见 —— 播放器上补一份
  barrageCheck_showOverlay(localText, diagnostic);

  if (node.querySelector(".ex-danmaku-blocked-tip")) return;

  let tip = document.createElement("span");
  tip.className = "ex-danmaku-blocked-tip";
  tip.textContent = "(可能发送失败)";
  tip.style.marginLeft = "4px";
  tip.style.color = "gray";
  tip.style.fontSize = "9px";
  tip.style.cursor = "pointer";
  tip.title = "该条弹幕发送失败/可能被系统屏蔽，不会被其他人看到（可能会误判）。" +
    (diagnostic ? "判定依据：" + diagnostic + "（若本条其实已发出，可截图此提示反馈）" : "");

  contentEl.parentNode.insertBefore(tip, contentEl.nextSibling);

  if (diagnostic) {
    try { console.log("[DouyuEx][弹幕发送检测] 判定发送失败：" + diagnostic); } catch (e) {}
  }
}

function checkAndTrackSelfDanmu(node) {
  if (barrageCheckDisabled) return;
  if (!node || node.nodeType !== 1) return;

  let hasSelf = node.classList.contains("is-self") || node.querySelector(".is-self");
  if (!hasSelf) return;

  let contentEl = node.classList.contains("Barrage-content") ? node : node.querySelector(".Barrage-content");
  if (!contentEl) return;

  let localText = normalizeDanmakuText(contentEl.innerText || contentEl.textContent);
  if (!localText) return;

  // 从 DOM 兜底补全自身昵称（去除装饰性冒号）
  let nickEl = node.querySelector(".Barrage-nickName.is-self") || node.querySelector(".Barrage-nickName") || node.querySelector(".is-self");
  let domNick = nickEl ? normalizeNick(nickEl.innerText || nickEl.textContent) : "";
  if (domNick && !myName) myName = domNick;

  selfNodeTrackedCount++;
  if (!firstSelfNodeAt) firstSelfNodeAt = Date.now();

  // 熔断保护：持续跟踪到自身弹幕却始终收不到回执，说明检测链路不可用
  if (!myLastBarrage && selfNodeTrackedCount >= BARRAGE_BREAKER_MIN_NODES && (Date.now() - firstSelfNodeAt) > BARRAGE_BREAKER_MIN_MS) {
    barrageCheckDisabled = true;
    if (!barrageCheckNoticeShown) {
      barrageCheckNoticeShown = true;
      if (typeof showMessage === "function") {
        showMessage("【弹幕发送检测】长时间未收到自身弹幕回执，已自动停用检测以避免误判", "error");
      }
    }
    return;
  }

  clearTimeout(barrageSendCheckTimer);
  barrageSendCheckTimer = setTimeout(function () {
    judgeSelfDanmu(node, contentEl, localText, 0);
  }, BARRAGE_CHECK_DELAY);
}

// 主长连接旁路广播通道（rank_engine 在页面主上下文注入）
function handleChatmsgPacket(msg, channel) {
  if (!msg || typeof msg !== "string") return;
  if (msg.indexOf("type@=chatmsg") === -1) return;

  // 通道活性：收到任意 chatmsg 即说明该通道可用（用于判断漏回执是否发生在断线窗口）
  let ch = channel || "主长连接";
  channelLastSeenAt[ch] = Date.now();

  if (!isSelfChatmsg(msg)) return;

  lastSelfEchoAt = Date.now();
  lastSelfEchoChannel = ch;
  recordSelfEcho(msg);
}

function initPkg_LiveTool_BarrageSendCheck() {
  // 双通道接收：主长连接广播 + 免登录代理连接（LiveTool.js 的 Ex_WebSocket_UnLogin）
  window.__onDouyuExChatmsg = handleChatmsgPacket;
  try {
    if (typeof unsafeWindow !== "undefined" && unsafeWindow) {
      unsafeWindow.__onDouyuExChatmsg = handleChatmsgPacket;
    }
  } catch (e) {}

  // 尽力补全自身昵称：同源请求，规避原 getUserName 使用 no-cors 导致响应不可读的缺陷
  try {
    fetch("https://www.douyu.com/member/cp", { method: "GET", credentials: "include", cache: "no-store" })
      .then(function (res) { return res.text(); })
      .then(function (html) {
        let doc = new DOMParser().parseFromString(html, "text/html");
        let el = doc.getElementsByClassName("uname_con")[0];
        if (el && el.title && !myName) myName = normalizeNick(el.title);
      })
      .catch(function () {});
  } catch (e) {}

  let waitTimer = setInterval(function () {
    let list = document.getElementById("js-barrage-list") || document.querySelector(".Barrage-list");
    if (!list) return;
    clearInterval(waitTimer);

    let observer = new MutationObserver(function (mutations) {
      for (let m = 0; m < mutations.length; m++) {
        let record = mutations[m];
        if (!record.addedNodes || record.addedNodes.length === 0) continue;
        for (let i = 0; i < record.addedNodes.length; i++) {
          checkAndTrackSelfDanmu(record.addedNodes[i]);
        }
      }
    });
    observer.observe(list, { childList: true, subtree: false });
  }, 1000);
}

function initPkg_LiveTool_BarrageSendCheck_Handle(text) {
  handleChatmsgPacket(text, "免登录");
}
