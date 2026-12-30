// ==UserScript==
// @name         nH · Stay 启动检测
// @namespace    https://github.com/abilatte/nhentai-tools
// @version      1.0.0
// @description  临时显示检测脚本和 nhentai Pro 是否在当前页运行。排查结束后可停用。
// @match        https://nhentai.net/*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(function () {
    'use strict';
    if (window.top !== window.self || document.getElementById('nh-stay-check')) return;

    // 不依赖主脚本、GM API、存储或网络。在主脚本完全没执行的页面上也要能看到。
    const bar = document.createElement('div');
    bar.id = 'nh-stay-check';
    bar.style.cssText = 'position:fixed;z-index:2147483647;left:8px;top:max(8px,env(safe-area-inset-top));display:flex;align-items:center;max-width:calc(100vw - 16px);border-radius:12px;background:#20232c;box-shadow:0 3px 14px #0007';
    const check = document.createElement('button');
    const close = document.createElement('button');
    for (const node of [check, close]) {
        node.type = 'button';
        node.style.cssText = 'font:600 13px/1.4 system-ui;color:#fff;background:transparent;border:0;min-width:44px;min-height:44px;padding:6px 10px;cursor:pointer';
        bar.appendChild(node);
    }
    close.textContent = '×';
    close.setAttribute('aria-label', '本页关闭检测');
    const observer = new MutationObserver(mount);
    let stopped = false;
    function mount() {
        if (stopped || !document.body || bar.isConnected) return;
        document.body.appendChild(bar);
        observer.disconnect();
        observer.observe(document.documentElement, { childList: true });
        observer.observe(document.body, { childList: true });
    }
    function inspect() {
        if (stopped) return false;
        mount();
        const alive = !document.dispatchEvent(new Event('nh-pro:ping', { cancelable: true }));
        const ui = !!document.getElementById('nh-library-nav-btn');
        const state = alive ? (ui ? '主脚本已挂载' : '主脚本已响应，未见菜单')
            : (ui ? '有菜单，未应答' : '主脚本未响应');
        check.textContent = '检测已运行 · ' + state;
        check.style.color = alive ? (ui ? '#8af1c1' : '#ffdc8c') : '#ffadad';
        return alive;
    }
    check.addEventListener('click', () => {
        if (inspect()) document.dispatchEvent(new Event('nh-pro:diagnose'));
        else check.textContent += ' · 已复查';
    });
    const visible = () => { if (!document.hidden) inspect(); };
    close.addEventListener('click', () => {
        stopped = true;
        observer.disconnect();
        window.removeEventListener('pageshow', inspect);
        document.removeEventListener('visibilitychange', visible);
        document.removeEventListener('nh-pro:mounted', inspect);
        bar.remove();
    });
    window.addEventListener('pageshow', inspect);
    document.addEventListener('visibilitychange', visible);
    document.addEventListener('nh-pro:mounted', inspect);
    if (!document.body) document.addEventListener('DOMContentLoaded', inspect, { once: true });
    inspect();
    setTimeout(inspect, 3200);
})();
