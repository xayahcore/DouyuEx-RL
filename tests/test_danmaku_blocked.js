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

const STT_SRC = fs.readFileSync(path.join(__dirname, "../src/require/STT/STT.js"), "utf8");
const MODULE_SRC = fs.readFileSync(
    path.join(__dirname, "../src/packages/LiveTool/BarrageSendCheck/BarrageSendCheck.js"),
    "utf8"
);

/**
 * 加载"真实源码"（非镜像实现）：STT 解析器 + BarrageSendCheck 模块本体。
 * 每个用例独立作用域，避免模块级 let/const 状态互相污染。
 */
function loadRealModule(opts) {
    opts = opts || {};
    const dom = new JSDOM(
        `<!DOCTYPE html><html><body><div class="Barrage-main"><ul id="js-barrage-list" class="Barrage-list"></ul></div></body></html>`,
        { url: "https://www.douyu.com/9999", runScripts: "dangerously" }
    );
    const win = dom.window;
    const notices = [];
    const timerSetTimeout = opts.clock ? opts.clock.setTimeout : win.setTimeout;
    const timerClearTimeout = opts.clock ? opts.clock.clearTimeout : win.clearTimeout;

    const combined = STT_SRC + "\n" + MODULE_SRC + `
        return {
            checkAndTrackSelfDanmu: checkAndTrackSelfDanmu,
            handleChatmsgPacket: handleChatmsgPacket,
            extractEchoText: extractEchoText,
            normalizeDanmakuText: normalizeDanmakuText,
            normalizeNick: normalizeNick,
            getFieldValue: getFieldValue,
            buildCheckDiagnostic: buildCheckDiagnostic,
            isBarrageCheckDisabled: function () { return barrageCheckDisabled; },
            getMyLastBarrage: function () { return myLastBarrage; },
            getLastSelfEchoChannel: function () { return lastSelfEchoChannel; },
            getChannelLastSeenAt: function () { return channelLastSeenAt; },
            markDanmakuFailed: markDanmakuFailed,
            healDanmakuFailedMark: healDanmakuFailedMark,
            showDanmakuFailOverlay: BarrageSendCheck_showFailOverlay,
            isDanmakuWebFullscreen: BarrageSendCheck_isWebFullscreen,
            isDanmakuFullscreen: BarrageSendCheck_isFullscreenOrWeb,
            getDanmakuOverlayHost: BarrageSendCheck_getFailOverlayHost
        };
    `;

    const factory = new Function(
        "window", "document", "MutationObserver", "setTimeout", "clearTimeout",
        "setInterval", "clearInterval", "fetch", "DOMParser",
        "my_uid", "myName", "showMessage",
        combined
    );

    const api = factory(
        win, win.document, win.MutationObserver, timerSetTimeout, timerClearTimeout,
        win.setInterval, win.clearInterval,
        () => Promise.reject(new Error("no network in test")),
        win.DOMParser,
        opts.uid !== undefined ? opts.uid : "276064895",
        opts.name !== undefined ? opts.name : "测试大神",
        (msg) => notices.push(msg)
    );

    return { win, api, notices, dom };
}

function addSelfDanmaku(win, text, nick) {
    const list = win.document.getElementById("js-barrage-list");
    const li = win.document.createElement("li");
    li.className = "Barrage-listItem";
    li.innerHTML =
        `<span class="Barrage-nickName is-self">${nick || "测试大神"}</span>` +
        `<span class="Barrage-content">${text}</span>`;
    list.appendChild(li);
    return li;
}

function assertNotFlagged(li, label) {
    const content = li.querySelector(".Barrage-content");
    assert.strictEqual(content.style.textDecoration, "", `${label}: 不应有删除线`);
    assert.strictEqual(li.querySelector(".ex-danmaku-blocked-tip"), null, `${label}: 不应有失败提示`);
}

function assertFlagged(li, label) {
    const content = li.querySelector(".Barrage-content");
    assert.ok(content.style.textDecoration.includes("line-through"), `${label}: 必须有删除线`);
    const tip = li.querySelector(".ex-danmaku-blocked-tip");
    assert.ok(tip !== null, `${label}: 必须有失败提示`);
    assert.strictEqual(tip.textContent, "(可能发送失败)");
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 虚拟时钟：只接管模块内部 setTimeout/clearTimeout，便于验证 4 秒到期与定时器清理。
function makeClock() {
    let seq = 0;
    let now = 0;
    const tasks = new Map();
    const errors = [];
    const clock = {
        setTimeout: function (fn, ms) {
            const id = ++seq;
            const delay = Math.max(1, Number(ms) || 1);
            tasks.set(id, { fn: fn, next: now + delay, id: id });
            return id;
        },
        clearTimeout: function (id) { tasks.delete(id); },
        advance: function (ms) {
            const end = now + ms;
            let guard = 0;
            while (guard++ < 10000) {
                let nextTask = null;
                tasks.forEach(function (task) {
                    if (task.next <= end && (!nextTask || task.next < nextTask.next)) nextTask = task;
                });
                if (!nextTask) break;
                now = nextTask.next;
                tasks.delete(nextTask.id);
                try {
                    nextTask.fn();
                } catch (e) {
                    errors.push(e);
                }
            }
            now = end;
        },
        pending: function () { return tasks.size; },
        errors: errors
    };
    return clock;
}

function installFullscreenRoot(win, className) {
    const root = win.document.createElement("div");
    root.className = className || "ex-test-fullscreen-root";
    win.document.body.appendChild(root);
    Object.defineProperty(win.document, "fullscreenElement", {
        configurable: true,
        get: function () { return root; }
    });
    return root;
}

function seedPreviousEcho(api, text) {
    api.handleChatmsgPacket(
        "type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=" +
        (text || "上一条正常弹幕") + "/cid@=seed/"
    );
}

function getOverlayKeys(root) {
    return Array.prototype.map.call(root.querySelectorAll(".ex-dm-fail-overlay"), function (el) {
        return el.getAttribute("data-ex-dm-key");
    });
}

async function runTests() {
    console.log("=== 正在运行弹幕屏蔽词检测单元测试（真实源码 + 真实报文） ===");

    // ---------- 字段解析：不得被 bnn@=（粉丝牌）误命中 ----------
    {
        const { api } = loadRealModule({});
        const pkt = "type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=有实力/cid@=abc/bnn@=小僵尸/bl@=26/";
        assert.strictEqual(api.getFieldValue(pkt, "nn"), "测试大神", "nn@= 不得被 bnn@= 误命中");
        assert.strictEqual(api.getFieldValue(pkt, "txt"), "有实力");
        console.log("✓ Case 0 通过: 字段解析锚定边界，bnn@= 不会污染 nn@=");
    }

    // ---------- Case 1: 正常弹幕收到回执 → 不划线 ----------
    {
        const { win, api } = loadRealModule({});
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=666主播好球/cid@=abc/");
        const li = addSelfDanmaku(win, "666主播好球");
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertNotFlagged(li, "正常弹幕");
        console.log("✓ Case 1 通过: 正常弹幕成功接收回执，无删除线");
    }

    // ---------- Case 2: 违规弹幕零回执 → 划线 + 提示 ----------
    {
        const { win, api } = loadRealModule({});
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=上一条正常弹幕/cid@=a1/");
        const li = addSelfDanmaku(win, "这是一条被系统屏蔽的违规测试词");
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertFlagged(li, "被屏蔽弹幕");
        console.log("✓ Case 2 通过: 违规弹幕零回执，正确标注删除线与(可能发送失败)");
    }

    // ---------- Case 3: 重渲染产生同文本双节点 → 两个都不得划线 ----------
    {
        const { win, api } = loadRealModule({});
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=重渲染测试/cid@=a2/");
        const liFirst = addSelfDanmaku(win, "重渲染测试");
        api.checkAndTrackSelfDanmu(liFirst);
        await wait(60);
        const liSecond = addSelfDanmaku(win, "重渲染测试");
        api.checkAndTrackSelfDanmu(liSecond);
        await wait(700);
        assertNotFlagged(liFirst, "重渲染第1个节点");
        assertNotFlagged(liSecond, "重渲染第2个节点");
        console.log("✓ Case 3 通过: 重渲染同文本双节点均不误判（旧版队列算法在此必然误报）");
    }

    // ---------- Case 4: @S/@A 转义文本必须反转义后比对 ----------
    {
        const { win, api } = loadRealModule({});
        assert.strictEqual(api.extractEchoText("type@=chatmsg/rid@=1/txt@=1@S2 走起/cid@=x/"), "1/2 走起", "@S 必须反转义为 /");
        assert.strictEqual(api.extractEchoText("type@=chatmsg/rid@=1/txt@=@A主播 你好/cid@=x/"), "@主播 你好", "@A 必须反转义为 @");

        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=1@S2 走起/cid@=a3/");
        const liSlash = addSelfDanmaku(win, "1/2 走起");
        api.checkAndTrackSelfDanmu(liSlash);
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=@A主播 你好/cid@=a4/");
        const liAt = addSelfDanmaku(win, "@主播 你好");
        api.checkAndTrackSelfDanmu(liAt);
        await wait(700);
        assertNotFlagged(liSlash, "含 / 的弹幕");
        assertNotFlagged(liAt, "含 @ 的弹幕");
        console.log("✓ Case 4 通过: @S/@A 转义文本反转义正确，不产生误判");
    }

    // ---------- Case 5: 昵称带装饰性冒号，且 uid 缺失时仍能识别为自己 ----------
    {
        const { win, api } = loadRealModule({ uid: "", name: "" });
        // 先出现自身弹幕节点，模块从 DOM 归一化补全 myName（剥离装饰性冒号）
        const li = addSelfDanmaku(win, "装饰昵称测试", "测试大神：");
        api.checkAndTrackSelfDanmu(li);
        await wait(50);
        // 随后回执到达，昵称比对必须成功
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=装饰昵称测试/cid@=a5/");
        assert.strictEqual(api.getMyLastBarrage() !== "", true, "昵称归一化后应能识别为自己并记录回执");
        await wait(700);
        assertNotFlagged(li, "昵称带全角冒号");
        console.log("✓ Case 5 通过: 昵称带装饰性冒号仍可正确识别为自己");
    }

    // ---------- Case 6: 迟到回执自愈 ----------
    {
        const { win, api } = loadRealModule({});
        // 先建立一条正常回执，证明检测链路可用（否则模块按"零回执不判定"原则拒绝标注）
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=先来一条正常弹幕/cid@=a6a/");

        const li = addSelfDanmaku(win, "网络大卡顿弹幕");
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertFlagged(li, "迟到回执前");

        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=网络大卡顿弹幕/cid@=a6/");
        await wait(60);
        assertNotFlagged(li, "迟到回执到达后");
        console.log("✓ Case 6 通过: 迟到回执到达后自动撤销删除线与提示（自愈）");
    }

    // ---------- Case 7: 零回执熔断保护，杜绝全量误判 ----------
    {
        const { win, api, notices } = loadRealModule({ uid: "", name: "" });
        const nodes = [];
        // 第一条：超过 5s 观察窗，期间始终零回执
        const first = addSelfDanmaku(win, "熔断测试弹幕0", "");
        nodes.push(first);
        api.checkAndTrackSelfDanmu(first);
        await wait(5300);

        for (let i = 1; i < 6; i++) {
            const li = addSelfDanmaku(win, "熔断测试弹幕" + i, "");
            nodes.push(li);
            api.checkAndTrackSelfDanmu(li);
        }
        assert.strictEqual(api.isBarrageCheckDisabled(), true, "持续零回执必须触发熔断停用");

        await wait(700);
        nodes.forEach((li, i) => assertNotFlagged(li, "熔断后第" + (i + 1) + "条"));
        assert.ok(
            notices.some((n) => n.indexOf("已自动停用检测") !== -1),
            "熔断时必须提示用户检测已停用"
        );
        console.log("✓ Case 7 通过: 零回执熔断保护生效，杜绝全量误判");
    }

    // ---------- Case 8: 文本 + 斗鱼表情码 → 不误判 ----------
    // 实机取证：回执报文 txt 为原文「无敌[南波儿9]」，而渲染后 .Barrage-content 里
    // 表情码被整段替换成 <picture><img class="Emot-image">，DOM 文本只剩「无敌」。
    {
        const { win, api } = loadRealModule({});
        assert.strictEqual(api.normalizeDanmakuText("无敌[南波儿9]"), "无敌", "表情码必须被剥离");
        assert.strictEqual(api.normalizeDanmakuText("[emot:dy666]"), "", "emot:dy 形式同样剥离");

        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=无敌[南波儿9]/cid@=a8/");
        const li = addSelfDanmaku(
            win,
            '无敌<picture><source type="image/webp" srcset="x.webp"><img class="Emot-image" src="x.png"></picture>'
        );
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertNotFlagged(li, "含斗鱼表情的弹幕");
        console.log("✓ Case 8 通过: 文字+斗鱼表情的弹幕不再误判（表情码两侧对称剥离）");
    }

    // ---------- Case 9: 纯表情弹幕（DOM 文本为空）→ 不误判 ----------
    {
        const { win, api } = loadRealModule({});
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=先来一条正常弹幕/cid@=a9a/");
        const li = addSelfDanmaku(win, '<picture><img class="Emot-image" src="x.png"></picture>');
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertNotFlagged(li, "纯表情弹幕");
        console.log("✓ Case 9 通过: 纯表情弹幕（DOM 文本为空）不误判");
    }

    // ---------- Case 10: 加固不得削弱检测——含表情的弹幕真被屏蔽（零回执）时仍要标记 ----------
    {
        const { win, api } = loadRealModule({});
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=上一条正常弹幕/cid@=a10a/");
        const li = addSelfDanmaku(
            win,
            '违规词<picture><img class="Emot-image" src="x.png"></picture>'
        );
        api.checkAndTrackSelfDanmu(li);
        await wait(700);
        assertFlagged(li, "含表情的违规弹幕");
        console.log("✓ Case 10 通过: 含表情的违规弹幕零回执仍被标记（加固未削弱检测能力）");
    }

    // ---------- Case 11: 判定依据只进控制台，弹幕区文案保持原样 ----------
    {
        const { win, api } = loadRealModule({});
        // 免登录通道先来一条别人的弹幕（证明通道活着），再来自己的回执
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=1/nn@=路人甲/txt@=别人的弹幕/cid@=b1/", "免登录");
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=上一条正常弹幕/cid@=b2/", "免登录");
        assert.strictEqual(api.getLastSelfEchoChannel(), "免登录", "自身回执必须记下来源通道");
        assert.ok(api.getChannelLastSeenAt()["免登录"] > 0, "通道活性时间戳必须被记录");

        const logged = [];
        const origLog = console.log;
        console.log = function () { logged.push(Array.prototype.join.call(arguments, " ")); };
        let li;
        try {
            li = addSelfDanmaku(win, "这条没收到回执");
            api.checkAndTrackSelfDanmu(li);
            await wait(700);
        } finally {
            console.log = origLog;
        }
        assertFlagged(li, "带诊断的失败弹幕");

        // 弹幕区可见文案保持原样，判定依据挂在悬停提示里
        const tip = li.querySelector(".ex-danmaku-blocked-tip");
        assert.strictEqual(tip.textContent, "(可能发送失败)");
        assert.ok(
            tip.title.indexOf("该条弹幕发送失败/可能被系统屏蔽，不会被其他人看到（可能会误判）") === 0,
            "悬停提示必须保留原免责说明作为开头"
        );
        assert.ok(tip.title.indexOf("本条文本=这条没收到回执") !== -1, "悬停提示必须含本条文本");
        assert.ok(tip.title.indexOf("回执文本=上一条正常弹幕") !== -1, "悬停提示必须含被比对上的回执文本");
        assert.ok(tip.title.indexOf("免登录") !== -1, "悬停提示必须含回执来源通道");

        // 同一份判定依据也同步打一条控制台日志
        const line = logged.filter(function (s) { return s.indexOf("[DouyuEx][弹幕发送检测]") !== -1; })[0] || "";
        assert.ok(line.indexOf("本条文本=这条没收到回执") !== -1, "控制台必须含本条文本");
        assert.ok(line.indexOf("免登录") !== -1, "控制台必须含回执来源通道");
        console.log("✓ Case 11 通过: 判定依据悬停可见 + 同步进控制台，弹幕区可见文案不变");
    }

    // ---------- Case 12: 连发两条、上一条回执先到，不得把新一条标成失败 ----------
    {
        const { win, api } = loadRealModule({});
        // 先把链路跑通：A 有正常回执
        const a = addSelfDanmaku(win, "连发A");
        api.checkAndTrackSelfDanmu(a);
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=连发A/cid@=c12a/");
        await wait(500);
        assertNotFlagged(a, "连发A");

        // B、C 紧接着发出；B 的回执晚于 C 的节点到达
        const b = addSelfDanmaku(win, "连发B");
        api.checkAndTrackSelfDanmu(b);
        const c = addSelfDanmaku(win, "连发C");
        api.checkAndTrackSelfDanmu(c);
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=连发B/cid@=c12b/");

        // 首次判定点（400ms 后）不得按 B 的回执把 C 判死
        await wait(520);
        assertNotFlagged(c, "C 的回执还在路上时");

        // C 的回执在宽限窗口内到达 → 之后也不得标
        api.handleChatmsgPacket("type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=连发C/cid@=c12c/");
        await wait(1500);
        assertNotFlagged(b, "连发B");
        assertNotFlagged(c, "连发C（迟到回执在宽限内到达）");
        console.log("✓ Case 12 通过: 连发时上一条回执先到，不再把新一条误标为发送失败");
    }

    // ---------- Case 13: 全屏判定失败 → 浮层挂到全屏根，而非 body ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const fullscreenRoot = installFullscreenRoot(win, "ex-test-fullscreen-root");
        const fullText = "这是一条超过二十个字符的全屏失败测试弹幕内容";

        seedPreviousEcho(api);
        const li = addSelfDanmaku(win, fullText);
        api.checkAndTrackSelfDanmu(li);
        clock.advance(450);

        // 原聊天区行为保持不变
        assertFlagged(li, "全屏下被屏蔽弹幕");
        assert.strictEqual(li.querySelector(".Barrage-content").textContent, fullText, "聊天区节点文本格式不得改变");

        const overlay = fullscreenRoot.querySelector(".ex-dm-fail-overlay");
        assert.ok(overlay !== null, "全屏下必须弹出浮层");
        assert.strictEqual(overlay.parentNode, fullscreenRoot, "浮层必须挂在全屏根内");
        assert.strictEqual(win.document.querySelector("body > .ex-dm-fail-overlay"), null, "浮层不得直接挂在 body");
        assert.strictEqual(
            overlay.textContent,
            "弹幕可能发送失败：" + fullText.slice(0, 20) + "…",
            "浮层文案必须含失败提示与规范化文本前 20 字"
        );
        assert.strictEqual(overlay.getAttribute("data-ex-dm-key"), fullText, "浮层必须带规范化文本 data 键");
        assert.ok(overlay.title.indexOf("可能会误判") !== -1, "悬停 title 必须说明可能误判");
        assert.ok(overlay.title.indexOf("判定依据：") !== -1, "悬停 title 必须带原因摘要");
        assert.strictEqual(overlay.style.pointerEvents, "none", "浮层不得阻塞点击");
        assert.ok(parseInt(overlay.style.zIndex, 10) >= 9999, "浮层 z-index 必须足够高");
        assert.ok((overlay.style.backgroundColor || overlay.style.background).indexOf("rgba(") !== -1, "浮层需深色半透明底");
        assert.ok(overlay.style.color !== "", "浮层需浅色文字");
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        console.log("✓ Case 13 通过: 全屏下浮层挂到全屏根内（非 body），文案/title/样式齐全");
    }

    // ---------- Case 14: 网页全屏（body.is-fullScreen / .toggle__P8TKM）同样弹出浮层 ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const player = win.document.createElement("div");
        player.className = "layout-Player-video";
        win.document.body.appendChild(player);
        win.document.body.classList.add("is-fullScreen");
        assert.strictEqual(api.isDanmakuWebFullscreen(), true, "body.is-fullScreen 必须被识别为网页全屏");
        assert.strictEqual(api.isDanmakuFullscreen(), true);

        seedPreviousEcho(api);
        const li = addSelfDanmaku(win, "网页全屏下被屏蔽的弹幕");
        api.checkAndTrackSelfDanmu(li);
        clock.advance(450);

        const overlay = player.querySelector(".ex-dm-fail-overlay");
        assert.ok(overlay !== null, "网页全屏下必须弹出浮层");
        assert.strictEqual(overlay.parentNode, player, "网页全屏浮层必须挂在当前播放器容器内");
        assert.strictEqual(win.document.querySelector("body > .ex-dm-fail-overlay"), null, "不得直接挂在 body");
        assert.ok(overlay.textContent.indexOf("弹幕可能发送失败：") === 0, "网页全屏浮层必须含失败文案");
        assert.strictEqual(overlay.getAttribute("data-ex-dm-key"), "网页全屏下被屏蔽的弹幕");

        // 第二种现役网页全屏信号：.toggle__P8TKM（Refresh_Video.js）
        const clock2 = makeClock();
        const env2 = loadRealModule({ clock: clock2 });
        const player2 = env2.win.document.createElement("div");
        player2.id = "js-player-video-case";
        env2.win.document.body.appendChild(player2);
        const toggle = env2.win.document.createElement("div");
        toggle.className = "toggle__P8TKM";
        env2.win.document.body.appendChild(toggle);
        assert.strictEqual(env2.api.isDanmakuWebFullscreen(), true, ".toggle__P8TKM 必须被识别为网页全屏");

        seedPreviousEcho(env2.api);
        const li2 = addSelfDanmaku(env2.win, "toggle信号下的失败弹幕");
        env2.api.checkAndTrackSelfDanmu(li2);
        clock2.advance(450);
        const overlay2 = player2.querySelector(".ex-dm-fail-overlay");
        assert.ok(overlay2 !== null, "第二种网页全屏信号同样需要浮层");
        assert.strictEqual(overlay2.parentNode, player2, "浮层应优先挂到播放器容器");
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        assert.deepStrictEqual(clock2.errors, [], "第二个虚拟时钟回调不得抛错");
        console.log("✓ Case 14 通过: 两种网页全屏信号均弹出浮层，且优先挂到播放器容器");
    }

    // ---------- Case 15: 非全屏只走原聊天区提示，不新增浮层 ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const player = win.document.createElement("div");
        player.className = "layout-Player-video";
        win.document.body.appendChild(player);
        assert.strictEqual(api.isDanmakuFullscreen(), false, "普通布局不得识别为全屏");

        seedPreviousEcho(api);
        const li = addSelfDanmaku(win, "非全屏普通失败弹幕");
        api.checkAndTrackSelfDanmu(li);
        clock.advance(450);

        assertFlagged(li, "非全屏失败弹幕");
        assert.strictEqual(
            li.querySelector(".Barrage-content").textContent,
            "非全屏普通失败弹幕",
            "原有聊天节点文本格式保持不变"
        );
        assert.strictEqual(win.document.querySelector(".ex-dm-fail-overlay"), null, "非全屏不得新增浮层");
        assert.strictEqual(player.querySelector(".ex-dm-fail-overlay"), null, "非全屏播放器容器内也不得有浮层");
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        console.log("✓ Case 15 通过: 非全屏仅保留删除线 + (可能发送失败)，不新增浮层");
    }

    // ---------- Case 16: 迟到回执自愈移除对应浮层，保留其它文本浮层 ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const fullscreenRoot = installFullscreenRoot(win);
        seedPreviousEcho(api);

        const liA = addSelfDanmaku(win, "迟到回执自愈弹幕A");
        api.checkAndTrackSelfDanmu(liA);
        clock.advance(450);
        const liB = addSelfDanmaku(win, "另一条仍失败的弹幕B");
        api.checkAndTrackSelfDanmu(liB);
        // 第二条会等待 1200ms 宽限窗口后再判定
        clock.advance(1700);

        assert.deepStrictEqual(
            getOverlayKeys(fullscreenRoot),
            ["迟到回执自愈弹幕A", "另一条仍失败的弹幕B"],
            "两条不同文本应各自弹出浮层"
        );

        // 迟到回执到达 → recordSelfEcho → healDanmakuFailedMark
        api.handleChatmsgPacket(
            "type@=chatmsg/rid@=9999/uid@=276064895/nn@=测试大神/txt@=迟到回执自愈弹幕A/cid@=d16a/"
        );
        assert.notStrictEqual(api.getMyLastBarrage().indexOf("迟到回执自愈弹幕A"), -1, "迟到回执必须被记录");
        assert.deepStrictEqual(
            getOverlayKeys(fullscreenRoot),
            ["另一条仍失败的弹幕B"],
            "对应文本浮层必须被移除，其它文本浮层必须保留"
        );
        assertNotFlagged(liA, "迟到回执到达后的 A");
        assertFlagged(liB, "仍失败的 B");

        clock.advance(5000);
        assert.strictEqual(fullscreenRoot.querySelectorAll(".ex-dm-fail-overlay").length, 0, "到期后浮层应清空");
        assert.strictEqual(clock.pending(), 0, "浮层清除后不得残留定时器");
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        console.log("✓ Case 16 通过: 迟到回执自愈移除对应浮层并保留其它文本浮层");
    }

    // ---------- Case 17: 同文本 3 秒内不重复弹出，同文本多浮层自愈全部移除 ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const fullscreenRoot = installFullscreenRoot(win);
        const realNow = Date.now;
        let fakeNow = realNow();
        Date.now = function () { return fakeNow; };
        try {
            const first = api.showDanmakuFailOverlay("重复同文本弹幕", "诊断A");
            assert.ok(first !== null, "首次应弹出浮层");
            assert.strictEqual(clock.pending(), 2, "浮层应有淡出/移除两个定时器");

            fakeNow += 1000;
            const dup = api.showDanmakuFailOverlay("重复同文本弹幕", "诊断B");
            assert.strictEqual(dup, null, "同文本 3 秒内不得重复弹出");
            assert.deepStrictEqual(getOverlayKeys(fullscreenRoot), ["重复同文本弹幕"], "同文本 3 秒内只保留一个浮层");

            const other = api.showDanmakuFailOverlay("另一条不同文本弹幕", "诊断C");
            assert.ok(other !== null, "不同文本必须能正常弹出（不被前一条误限流）");
            assert.deepStrictEqual(
                getOverlayKeys(fullscreenRoot),
                ["重复同文本弹幕", "另一条不同文本弹幕"]
            );

            // 超过 3 秒（首条仍在 4 秒生命期内）→ 同文本再次弹出，形成同文本多浮层
            fakeNow += 2500;
            const secondSame = api.showDanmakuFailOverlay("重复同文本弹幕", "诊断D");
            assert.ok(secondSame !== null, "超过 3 秒后同文本可再次弹出");
            assert.deepStrictEqual(
                getOverlayKeys(fullscreenRoot),
                ["重复同文本弹幕", "另一条不同文本弹幕", "重复同文本弹幕"]
            );
            assert.strictEqual(clock.pending(), 6, "三个浮层共 6 个定时器");

            api.healDanmakuFailedMark("重复同文本弹幕");
            assert.deepStrictEqual(
                getOverlayKeys(fullscreenRoot),
                ["另一条不同文本弹幕"],
                "同文本多个浮层必须全部移除，其它文本保留"
            );
            assert.strictEqual(clock.pending(), 2, "被移除浮层的定时器必须同步清理");

            api.healDanmakuFailedMark("另一条不同文本弹幕");
            assert.strictEqual(fullscreenRoot.querySelectorAll(".ex-dm-fail-overlay").length, 0);
            assert.strictEqual(clock.pending(), 0, "全部清理后不得残留定时器");
        } finally {
            Date.now = realNow;
        }
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        console.log("✓ Case 17 通过: 同文本 3 秒内不重复叠加，同文本多浮层自愈全部移除并清理定时器");
    }

    // ---------- Case 18: 4 秒后自动淡出并移除，自然到期/提前自愈均清理定时器 ----------
    {
        const clock = makeClock();
        const { win, api } = loadRealModule({ clock });
        const fullscreenRoot = installFullscreenRoot(win);

        const overlay = api.showDanmakuFailOverlay("四秒自动到期测试", "自动到期诊断");
        assert.ok(overlay !== null, "浮层必须创建");
        assert.strictEqual(overlay.style.opacity, "1", "初始必须可见");
        assert.strictEqual(clock.pending(), 2, "应挂上淡出与移除两个定时器");

        clock.advance(3699);
        assert.strictEqual(overlay.style.opacity, "1", "未到淡出时间不得提前透明");
        clock.advance(1);
        assert.strictEqual(overlay.style.opacity, "0", "4 秒前 300ms 开始淡出");
        assert.ok(fullscreenRoot.querySelector(".ex-dm-fail-overlay") !== null, "淡出阶段节点仍在");
        clock.advance(300);
        assert.strictEqual(fullscreenRoot.querySelector(".ex-dm-fail-overlay"), null, "4 秒后必须移除浮层");
        assert.strictEqual(clock.pending(), 0, "自然到期后定时器必须清空");

        const early = api.showDanmakuFailOverlay("提前自愈清理测试", "");
        assert.ok(early !== null, "第二个浮层必须创建");
        assert.strictEqual(clock.pending(), 2, "第二个浮层应有 2 个定时器");
        api.healDanmakuFailedMark("提前自愈清理测试");
        assert.strictEqual(fullscreenRoot.querySelector(".ex-dm-fail-overlay"), null, "提前自愈必须立即移除节点");
        assert.strictEqual(clock.pending(), 0, "提前自愈必须清理两个定时器");
        assert.deepStrictEqual(clock.errors, [], "虚拟时钟回调不得抛错");
        console.log("✓ Case 18 通过: 浮层 4 秒后淡出移除，自然到期与提前自愈均清理定时器");
    }

    console.log("=== 全部 19 项核心测试 100% 通过 ===");
}

runTests().catch((err) => {
    console.error("Test failed:", err);
    process.exit(1);
});
