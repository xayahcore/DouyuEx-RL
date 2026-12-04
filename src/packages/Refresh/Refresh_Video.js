let video_num = 0;
let current_video_status = false;
function initPkg_Refresh_Video() {
    // 状态以内存为准：DOM 会被斗鱼重绘/替换，不能把 style.visibility 当成唯一事实来源。
    const saved = Refresh_readSave();
    current_video_status = !!(saved.video && saved.video.status == true);
    let timer = setInterval(() => {
        const controlbar = getValidDom([".right-e7ea5d", ".right-17e251"]);
        if (controlbar) {
            clearInterval(timer);
            initPkg_Refresh_Video_Dom();
            initPkg_Refresh_Video_Func();
            initPkg_Refresh_Video_Set();
        }
        video_num++;
        if (video_num >= 100) {
            clearInterval(timer);
        }
    }, 1500);
}

function initPkg_Refresh_Video_Dom() {
	Refresh_Video_insertIcon();
}
function Refresh_Video_insertIcon() {
	let a = document.createElement("li");
    a.id = "refresh-video";
    a.innerText = "隐藏礼物栏";
	    let b = document.getElementsByClassName("menu-da2a9e")[0];
	    if (b) b.insertBefore(a, b.childNodes[b.childNodes.length -1]);

    if (!document.getElementById("refresh-video3")) {
        a = document.createElement("div");
        a.id = "refresh-video3";
        a.title = "点击隐藏礼物栏";
        a.innerHTML = `<div class="dx-d-flex dx-ai-center dx-gap-6" >
            <div class="dx-fs-12"  >隐藏礼物栏</div>
            <div class="dx-w-26 dx-h-14 dx-bg-rgba2552552550_3 dx-br-8 dx-pos-relative dx-tr-background0_3s" id="ex-refresh-switch" >
                <div class="dx-w-10 dx-h-10 dx-bg-fff dx-br-50 dx-pos-absolute dx-top-2 dx-left-2 dx-tr-left0_3sbackground0_3s" id="ex-refresh-switch-circle" ></div>
            </div>
        </div>`;
        a.style = "position:absolute;left:18px;bottom:58px;padding:0 10px;height:28px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);color:#fff;z-index:9999;cursor:pointer;user-select:none;opacity:0;transform:scale(.9);transition:opacity .15s ease,transform .15s ease,background-color .15s ease,box-shadow .3s ease;pointer-events:none;";
        b = document.getElementById("js-player-dialog");
        if (b) b.insertBefore(a, b.childNodes[0]);
    }
}

function initPkg_Refresh_Video_Func() {
    // ⚠ 旧选择器 .right-e7ea5d 在 2026-11 的真机 DOM 里已经不存在（getElementsByClassName 命中 0），
    // 留着它只会在每份文档初始化时白打一条「DomHook：目标 .right-e7ea5d 不存在」的噪音。
    // 现行控制条是 .right-17e251（getValidDom 的高低位就是这么排的），只盯它即可。
    new DomHook(".right-17e251", true, () => {
        changeToolBarZIndex();
    });
    new DomHook(".video__VfhVg", true, (m) => {
        for (const record of m) {
            if(record.target.className.includes("toggle__P8TKM")){
                changeToolBarZIndex();
            }
        }
    });


    function changeToolBarZIndex() {
        let video_fullPage = false;
        let video_fullScreen = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
        let chatPanel_isHidden = false;
        if (document.querySelector(".wfs-2a8e83.removed-9d4c42")) {
            video_fullPage = true;
        } else if (document.querySelector(".toggle__P8TKM")) {
            video_fullPage = true;
        }
        if(document.querySelector(".shrink__Sd0uK")){
            chatPanel_isHidden = true;
        }
        const dom_player_toolbar = document.getElementById("js-player-toolbar");
        // 这个函数挂在三个 DomHook 上：全屏切换 / 切房 / 切小窗时节点会短暂消失，
        // 裸取 .style 就会在回调里抛（DomHook 只记一条 warn，用户侧毫无提示）。
        // 注意：工具条缺失只跳过工具条这两步，下面的 casebar 调整照旧执行。
        if (dom_player_toolbar) {
            dom_player_toolbar.style = video_fullPage? "z-index:20" : "z-index:30";
        } else if (typeof ExGuard_warn === "function") {
            ExGuard_warn("简洁模式", "播放器工具条不存在，本次跳过 z-index 调整");
        }
        // 页面切房 / 重绘会换掉礼物栏行：状态为开时以内存状态为准补回隐藏，
        // 否则会出现「开关显示开着、礼物栏却又出现」的状态脱节。
        if (current_video_status) {
            const dom_gift_row = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
            if (dom_gift_row && dom_gift_row.style.visibility !== "hidden") {
                dom_gift_row.style.visibility = "hidden";
            }
        }
        const dom_casebar = document.getElementsByClassName("case__f4yex")[0];
        if (dom_casebar) {
            const needHideCasebar = (video_fullScreen || (video_fullPage && chatPanel_isHidden)) && refresh_Video_getStatus();
            if (needHideCasebar) {
                dom_casebar.style.bottom = "-84px";
            } else {
                // 只清掉本功能写的 bottom，不能把整个 style 改成 bottom:0：
                // 原生播放器靠自己的 bottom 过渡做「无操作时控件下沉」，写死 0 会把它永久钉住。
                dom_casebar.style.removeProperty("bottom");
            }
        }
        const isBeta = !!document.getElementsByClassName("live-next-body")[0];
        if (isBeta && dom_player_toolbar && dom_player_toolbar.parentElement) {
            dom_player_toolbar.parentElement.style = "z-index:20";
        }
    }

    let dom = getValidDom([".layout-Player-video", ".stream__T55I3"]);
    let dom_video = document.getElementsByClassName("room-Player-Box")[0];
    let refresh_video3 = document.getElementById("refresh-video3");
    let timer_timeout = 0;
    let isHoveringRefresh3 = false;

    function hideRefreshVideo3() {
        if (!refresh_video3) return;
        if (isHoveringRefresh3) return;
        refresh_video3.style.transition = "opacity .15s ease,transform .15s ease,background-color .15s ease,box-shadow .3s ease";
        refresh_video3.style.opacity = "0";
        refresh_video3.style.transform = "scale(.9)";
        refresh_video3.style.pointerEvents = "none";
        clearTimeout(timer_timeout);
    }

    function setRefreshVideo3Show() {
        if (!refresh_video3) return;
        refresh_video3.style.transition = "opacity .15s ease,transform .15s ease,background-color .15s ease,box-shadow .3s ease";
        refresh_video3.style.opacity = "1";
        refresh_video3.style.transform = "scale(1)";
        refresh_video3.style.pointerEvents = "auto";
        clearTimeout(timer_timeout);
        timer_timeout = setTimeout(() => {
            hideRefreshVideo3();
        }, 2000);
    }

    if (dom && refresh_video3) {
        dom.addEventListener("mouseenter", () => { setRefreshVideo3Show(); });
        dom.addEventListener("mouseleave", () => { hideRefreshVideo3(); });
    }
    if (dom_video && refresh_video3) {
        dom_video.addEventListener("mousemove", () => { setRefreshVideo3Show(); });
    }
    if (refresh_video3) {
        refresh_video3.addEventListener("mouseenter", () => {
            isHoveringRefresh3 = true;
            refresh_video3.style.transition = "opacity .15s ease,transform .15s ease,background-color .15s ease,box-shadow .3s ease";
            refresh_video3.style.opacity = "1";
            refresh_video3.style.transform = "scale(1.08)";
            refresh_video3.style.pointerEvents = "auto";
            refresh_video3.style.backgroundColor = "rgba(0,0,0,.7)";
            clearTimeout(timer_timeout);
        });
        refresh_video3.addEventListener("mouseleave", () => {
            isHoveringRefresh3 = false;
            refresh_video3.style.transform = "scale(1)";
            refresh_video3.style.backgroundColor = "rgba(0,0,0,.55)";
            setRefreshVideo3Show();
        });
    }

    function toggleRefreshVideo() {
        let dom_toolbar = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
        let dom_video = getValidDom([".layout-Player-video", ".stream__T55I3"]);
        let dom_refresh3 = document.getElementById("refresh-video3");
        if (!dom_toolbar || !dom_video) return;

        const willHide = !current_video_status;
        current_video_status = willHide;
        if (!willHide) {
            dom_toolbar.style.visibility = "visible";
            if (typeof ExPanel_onGiftBarShow === "function") {
                ExPanel_onGiftBarShow();
            }
            dom_video.style = "";
            if (dom_refresh3) {
                dom_refresh3.style.opacity = "0";
                dom_refresh3.style.transform = "scale(.9)";
                dom_refresh3.style.pointerEvents = "none";
            }
            refresh_Video_removeStyle();
        } else {
            dom_toolbar.style.visibility = "hidden";
            if (typeof ExPanel_onGiftBarHide === "function") {
                ExPanel_onGiftBarHide();
            }
            dom_video.style = "bottom:0;z-index:25";
            
            if (dom_refresh3) {
                dom_refresh3.style.transition = "opacity .3s ease,transform .3s cubic-bezier(0.175, 0.885, 0.32, 1.275),background-color .3s ease,box-shadow .3s ease";
                dom_refresh3.style.opacity = "1";
                dom_refresh3.style.transform = "scale(1.1)";
                dom_refresh3.style.pointerEvents = "auto";
                dom_refresh3.style.backgroundColor = "rgba(0,0,0,.8)";
                dom_refresh3.style.boxShadow = "0 0 15px rgba(255, 102, 0, 0.6)";
                
                clearTimeout(timer_timeout);
                timer_timeout = setTimeout(() => {
                    dom_refresh3.style.transition = "opacity .15s ease,transform .15s ease,background-color .15s ease,box-shadow .15s ease";
                    dom_refresh3.style.transform = "scale(1)";
                    dom_refresh3.style.backgroundColor = "rgba(0,0,0,.55)";
                    dom_refresh3.style.boxShadow = "none";
                    timer_timeout = setTimeout(() => {
                        hideRefreshVideo3();
                    }, 1500);
                }, 800);
            }
            refresh_Video_setStyle();
        }
        refresh_Video_applyUI(willHide);
        changeToolBarZIndex();
        saveData_Refresh();
        resizeWindow();
    }

	let refreshVideoBtn = document.getElementById("refresh-video");
	if (refreshVideoBtn) {
		refreshVideoBtn.addEventListener("click", (e) => {
			toggleRefreshVideo();
		});
	}

    if (refresh_video3) {
        refresh_video3.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleRefreshVideo();
        });
    }
}

function updateRefreshSwitchUI(isSimpleMode) {
    let swBg = document.getElementById("ex-refresh-switch");
    let swCircle = document.getElementById("ex-refresh-switch-circle");
    if (swBg && swCircle) {
        // 开关基态由 .dx-bg-rgba2552552550_3 / .dx-left-2 这两个带 !important 的工具类提供，
        // 普通内联样式压不过它们；必须用同优先级的 important 覆盖，否则 UI 永远停留在关闭态。
        swBg.style.setProperty("background", isSimpleMode ? "#f60" : "rgba(255,255,255,0.3)", "important");
        swCircle.style.setProperty("left", isSimpleMode ? "14px" : "2px", "important");
    }
}

/** 统一同步「隐藏礼物栏」三处入口的外观；状态一变就立即调用，不再延迟。 */
function refresh_Video_applyUI(isHidden) {
    const dom_refresh = document.getElementById("refresh-video");
    const dom_refresh3 = document.getElementById("refresh-video3");
    if (dom_refresh) dom_refresh.innerText = isHidden ? "✓ 隐藏礼物栏" : "隐藏礼物栏";
    if (dom_refresh3) dom_refresh3.title = isHidden ? "点击显示礼物栏" : "点击隐藏礼物栏";
    updateRefreshSwitchUI(isHidden);
}

function refresh_Video_getStatus() {
    // DOM 会被斗鱼重绘 / 替换，状态以内存中的事实为准，避免保存时读到旧值。
    return current_video_status === true;
}
// FullPageFollowGuide
function initPkg_Refresh_Video_Set() {
    const saved = Refresh_readSave();
    const cfg = saved.video;
    if (!cfg || cfg.status != true) {
        current_video_status = false;
        refresh_Video_applyUI(false);
        return;
    }

    // 存储里开着就真的恢复：样式与状态一路恢复，只是**节点缺失时跳过对应那几步并留痕**，
    // 绝不裸解引用（旧实现四处全裸 → 刷新即抛，Refresh 包初始化就在这里中断，
    // 排在后面的「前缀」按钮也跟着不出现）。
    const applySaved = function () {
        const dom_toolbar = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
        const dom_video = getValidDom([".layout-Player-video", ".stream__T55I3"]);
        const dom_refresh3 = document.getElementById("refresh-video3");
        const dom_player_toolbar = document.getElementById("js-player-toolbar");

        const missing = [];
        if (!dom_toolbar) missing.push(".PlayerToolbar-ContentRow");
        if (!dom_video) missing.push(".layout-Player-video");
        if (missing.length && typeof ExGuard_warn === "function") {
            ExGuard_warn("简洁模式", "「隐藏礼物栏」恢复时缺少节点：" + missing.join(" / ") + "，这几步跳过（样式与状态照常恢复）");
        }

        if (dom_toolbar) {
            dom_toolbar.style.visibility = "hidden";
            current_video_status = true;
        } else {
            current_video_status = false;
        }
        if (dom_video) dom_video.style = "bottom:0;z-index:25";
        if (dom_player_toolbar) {
            // 跨包只读键：ExSave_FullScreen 由 ExpandTool_FullScreen 写入（见 Refresh_readFullScreen 注释）
            dom_player_toolbar.style = Refresh_readFullScreen() ? "z-index:20" : "z-index:30";
            const isBeta = !!document.getElementsByClassName("live-next-body")[0];
            if (isBeta && dom_player_toolbar.parentElement) {
                dom_player_toolbar.parentElement.style = "z-index:20";
            }
        }
        if (dom_refresh3) {
            dom_refresh3.style.opacity = "0";
            dom_refresh3.style.transform = "scale(.9)";
            dom_refresh3.style.pointerEvents = "none";
        }
        refresh_Video_applyUI(current_video_status);
        refresh_Video_setStyle();
        resizeWindow();
    };

    applySaved();

    // 礼物栏行可能晚于初始化就出现（页面分段渲染 / 切房重绘）：有上限地等它一次，
    // 出现后补应用，避免「存储里开着、实际却没隐藏」的状态长期不更新。
    if (!current_video_status && typeof ExGuard_pollFor === "function") {
        ExGuard_pollFor(
            function () { return document.getElementsByClassName("PlayerToolbar-ContentRow")[0]; },
            function () { applySaved(); },
            { intervalMs: 500, maxTries: 20, tag: "隐藏礼物栏", quiet: true }
        );
    }
}

function refresh_Video_setStyle() {
    StyleHook_set("Ex_Style_VideoRefresh", `
    .PELact,.pushTower-wrapper-gf1HG,.PkView-9f6a2c,.MorePk,.RandomPKBar,.LiveRoomLoopVideo,.LiveRoomDianzan,.maiMaitView-68e80c,.PkView{display:none !important;}
    `)
}

function refresh_Video_removeStyle() {
    StyleHook_remove("Ex_Style_VideoRefresh");
}
