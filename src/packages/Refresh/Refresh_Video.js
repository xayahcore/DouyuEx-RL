let video_num = 0;
// 「隐藏礼物栏」的唯一事实源：不从 DOM 的 style.visibility 反推（切房 / 节点重绘会替换整行），
// 初始值来自本地存储（严格 true 判定）；SPA 内切换与恢复都只改这个变量。
let current_video_status = (function () {
    try {
        if (typeof Refresh_readSave !== "function") return false;
        const saved = Refresh_readSave();
        const video = saved && saved.video;
        return !!(video && video.status === true);
    } catch (e) {
        return false;
    }
})();
// 存储里为开启、但 .PlayerToolbar-ContentRow 还没渲染时的等待标记：
// 用户已手动切换（toggle）或已应用后清掉，避免晚到的轮询把用户的选择覆盖回去。
let refresh_Video_pendingRestore = false;

function initPkg_Refresh_Video() {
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
        const isHidden = refresh_Video_getStatus();
        if (isHidden) {
            // 切房 / 面板重绘会把 .PlayerToolbar-ContentRow 换掉，旧节点上的 hidden 随之丢失：
            // 状态以内存为准，看到新节点就补回隐藏。
            const dom_toolbar = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
            if (dom_toolbar) dom_toolbar.style.visibility = "hidden";
        }
        const dom_player_toolbar = document.getElementById("js-player-toolbar");
        // 这个函数挂在三个 DomHook 上：全屏切换 / 切房 / 切小窗时节点会短暂消失，
        // 裸取 .style 就会在回调里抛（DomHook 只记一条 warn，用户侧毫无提示）。
        // 注意：工具条缺失只跳过工具条这两步，下面的 casebar 调整照旧执行。
        if (dom_player_toolbar) {
            dom_player_toolbar.style.setProperty("z-index", video_fullPage ? "20" : "30");
        } else if (typeof ExGuard_warn === "function") {
            ExGuard_warn("简洁模式", "播放器工具条不存在，本次跳过 z-index 调整");
        }
        const dom_casebar = document.getElementsByClassName("case__f4yex")[0];
        if(dom_casebar){
            // 只碰本功能需要的 bottom，绝不整串覆盖 style（页面原有的 top / background 等内联样式要保留）；
            // 不需要隐藏时清空本功能写入的 bottom，不写死 0（否则会压死页面原生的 bottom 过渡）。
            if ((video_fullScreen || (video_fullPage && chatPanel_isHidden)) && isHidden) {
                dom_casebar.style.bottom = "-84px";
            } else {
                dom_casebar.style.removeProperty("bottom");
            }
        }
        const isBeta = !!document.getElementsByClassName("live-next-body")[0];
        if (isBeta && dom_player_toolbar && dom_player_toolbar.parentElement) {
            dom_player_toolbar.parentElement.style.setProperty("z-index", "20");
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
        // 状态先翻转（内存唯一事实源），不依赖 #refresh-video 菜单节点是否存在；
        // 节点/菜单被重绘掉时点击胶囊仍然要能切换并落盘。
        const willHide = !current_video_status;
        current_video_status = willHide;
        refresh_Video_pendingRestore = false;

        const dom_toolbar = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
        if (dom_toolbar) {
            dom_toolbar.style.visibility = willHide ? "hidden" : "visible";
        }

        const dom_video = getValidDom([".layout-Player-video", ".stream__T55I3"]);
        if (dom_video) {
            if (willHide) {
                dom_video.style.setProperty("bottom", "0");
                dom_video.style.setProperty("z-index", "25");
            } else {
                dom_video.style.removeProperty("bottom");
                dom_video.style.removeProperty("z-index");
            }
        }

        if (willHide) {
            if (typeof ExPanel_onGiftBarHide === "function") {
                ExPanel_onGiftBarHide();
            }
            refresh_Video_setStyle();
        } else {
            if (typeof ExPanel_onGiftBarShow === "function") {
                ExPanel_onGiftBarShow();
            }
            refresh_Video_removeStyle();
        }

        refresh_Video_applyUI(willHide);

        const dom_refresh3 = document.getElementById("refresh-video3");
        if (willHide && dom_refresh3) {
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
    // 这两个图形带着 !important 的工具类（dx-bg-rgba2552552550_3 / dx-left-2），
    // 普通内联样式覆盖不动，必须用 important 内联属性才能压过类。
    if (swBg) {
        swBg.style.setProperty("background", isSimpleMode ? "#f60" : "rgba(255,255,255,0.3)", "important");
    }
    if (swCircle) {
        swCircle.style.setProperty("left", isSimpleMode ? "14px" : "2px", "important");
    }
}

function refresh_Video_getStatus() {
    return current_video_status;
}

/**
 * 立即同步界面（菜单项文案 / 悬浮胶囊标题与静止态 / 开关图形）。
 * 初始化恢复与点击切换共用，不再靠 500ms 延迟补偿。
 */
function refresh_Video_applyUI(isHidden) {
    const hidden = !!isHidden;
    const dom_refresh = document.getElementById("refresh-video");
    if (dom_refresh) {
        dom_refresh.innerText = hidden ? "✓ 隐藏礼物栏" : "隐藏礼物栏";
    }
    const dom_refresh3 = document.getElementById("refresh-video3");
    if (dom_refresh3) {
        dom_refresh3.title = hidden ? "点击显示礼物栏" : "点击隐藏礼物栏";
        dom_refresh3.style.opacity = "0";
        dom_refresh3.style.transform = "scale(.9)";
        dom_refresh3.style.pointerEvents = "none";
        dom_refresh3.style.backgroundColor = "rgba(0,0,0,.55)";
        dom_refresh3.style.boxShadow = "none";
    }
    updateRefreshSwitchUI(hidden);
}
// FullPageFollowGuide
function initPkg_Refresh_Video_Set() {
    const saved = Refresh_readSave();
    const cfg = saved.video;
    if (!cfg || cfg.status !== true) return;

    // 存储里开着就真的恢复：样式与状态一路恢复，只是**节点缺失时跳过对应那几步并留痕**，
    // 绝不裸解引用（旧实现四处全裸 → 刷新即抛，Refresh 包初始化就在这里中断，
    // 排在后面的「前缀」按钮也跟着不出现）。
    const applyNonRowDom = function () {
        const dom_video = getValidDom([".layout-Player-video", ".stream__T55I3"]);
        if (dom_video) {
            dom_video.style.setProperty("bottom", "0");
            dom_video.style.setProperty("z-index", "25");
        }
        const dom_player_toolbar = document.getElementById("js-player-toolbar");
        if (!dom_player_toolbar) return;
        // 跨包只读键：ExSave_FullScreen 由 ExpandTool_FullScreen 写入（见 Refresh_readFullScreen 注释）
        dom_player_toolbar.style.setProperty("z-index", Refresh_readFullScreen() ? "20" : "30");
        const isBeta = !!document.getElementsByClassName("live-next-body")[0];
        if (isBeta && dom_player_toolbar.parentElement) {
            dom_player_toolbar.parentElement.style.setProperty("z-index", "20");
        }
    };
    const applyRestoreDom = function (dom_toolbar) {
        if (dom_toolbar) dom_toolbar.style.visibility = "hidden";
        applyNonRowDom();
        refresh_Video_applyUI(true);
        resizeWindow();
    };

    const dom_toolbar = document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
    if (dom_toolbar) {
        current_video_status = true;
        refresh_Video_pendingRestore = false;
        applyRestoreDom(dom_toolbar);
    } else {
        if (typeof ExGuard_warn === "function") {
            ExGuard_warn("简洁模式", "「隐藏礼物栏」恢复时缺少节点：.PlayerToolbar-ContentRow，等待渲染后补应用");
        }
        applyNonRowDom();
        // 行节点晚渲染：状态先按内存/存储同步界面，节点出现后再补隐藏与 UI。
        if (current_video_status) refresh_Video_applyUI(true);
        refresh_Video_pendingRestore = true;
        if (typeof ExGuard_pollFor === "function") {
            ExGuard_pollFor(
                function () {
                    return document.getElementsByClassName("PlayerToolbar-ContentRow")[0];
                },
                function (row) {
                    if (refresh_Video_pendingRestore) {
                        refresh_Video_pendingRestore = false;
                        current_video_status = true;
                    }
                    if (current_video_status) applyRestoreDom(row);
                },
                { intervalMs: 500, maxTries: 20, tag: "隐藏礼物栏", quiet: true }
            );
        }
    }
    refresh_Video_setStyle();
    if (!dom_toolbar) resizeWindow();
}

function refresh_Video_setStyle() {
    StyleHook_set("Ex_Style_VideoRefresh", `
    .PELact,.pushTower-wrapper-gf1HG,.PkView-9f6a2c,.MorePk,.RandomPKBar,.LiveRoomLoopVideo,.LiveRoomDianzan,.maiMaitView-68e80c,.PkView{display:none !important;}
    `)
}

function refresh_Video_removeStyle() {
    StyleHook_remove("Ex_Style_VideoRefresh");
}
