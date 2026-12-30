// ==UserScript==
// @name         YouTube Classic Sidebar Restorer (Bonus)
// @name:ja      YouTube 旧左サイドバー復元スクリプト（Fox新UI解除）
// @namespace    https://github.com/yt-ad-inline-preview
// @version      2.1.0
// @description  最近ロールアウトされたYouTubeの新左サイドバー（fox-layout：折りたたみ矢印・左のカーブ縦線・インデントによる文字切れ・ホバー拡大等）を、旧バージョン風の左揃えコンパクト表示に戻します（右の関連動画欄には一切干渉しません）。
// @author       Roxy
// @match        https://www.youtube.com/*
// @run-at       document-start
// @grant        none
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    if (window.__YT_CLASSIC_SIDEBAR_ACTIVE__) return;
    window.__YT_CLASSIC_SIDEBAR_ACTIVE__ = true;

    // 必要に応じて各項目を true / false で切り替え可能
    const CONFIG = {
        // 「その他」（音楽・ライブ・ゲーム・YouTube Music等）も旧UIのように最初から展開表示する
        EXPAND_MORE_SECTION: true,
    };

    const STYLE_ID = 'yt-classic-sidebar-style';

    // =========================================================================
    // 左サイドバー（fox-layout 新UIを完全解除し、旧バージョン風の左揃え・横区切り線へ復元）
    // =========================================================================
    const LEFT_SIDEBAR_CSS = `
        /* 1. ガイド全体の幅とベース設定を旧標準(240px / 40px行高)へ復元 */
        ytd-app {
            --app-drawer-width: 240px !important;
        }

        ytd-guide-renderer,
        ytd-guide-renderer[fox-layout] {
            --paper-item-min-height: 40px !important;
            background: var(--yt-spec-base-background) !important;
        }

        ytd-guide-renderer #sections {
            padding: 0 !important;
        }

        ytd-guide-renderer ytd-guide-section-renderer {
            padding: 12px !important;
            margin: 0 !important;
            border: none !important;
            border-bottom: 1px solid var(--yt-spec-10-percent-layer) !important;
            background: transparent !important;
            box-shadow: none !important;
        }

        ytd-guide-renderer ytd-guide-section-renderer:last-of-type {
            border-bottom: none !important;
        }

        ytd-guide-section-renderer > #items {
            display: flex !important;
            flex-direction: column !important;
            gap: 0 !important;
            padding: 0 !important;
            margin: 0 !important;
        }

        /* 2. 新UIの折りたたみセクション（マイページ / 登録チャンネル / その他）の
              左カーブ縦線・インデントを完全に撤去し、旧式の横1px区切り線セクションへ戻す */
        ytd-guide-collapsible-section-entry-renderer {
            display: block !important;
            width: 100% !important;
            margin: 12px 0 0 0 !important;
            padding: 12px 0 0 0 !important;
            border: none !important;
            border-top: 1px solid var(--yt-spec-10-percent-layer) !important;
            border-radius: 0 !important;
            background: transparent !important;
            box-shadow: none !important;
        }

        ytd-guide-collapsible-section-entry-renderer::before,
        ytd-guide-collapsible-section-entry-renderer::after,
        ytd-guide-collapsible-section-entry-renderer #header::before,
        ytd-guide-collapsible-section-entry-renderer #header::after,
        ytd-guide-collapsible-section-entry-renderer #section-items-wrapper::before,
        ytd-guide-collapsible-section-entry-renderer #section-items-wrapper::after,
        ytd-guide-collapsible-section-entry-renderer #section-items::before,
        ytd-guide-collapsible-section-entry-renderer #section-items::after {
            content: none !important;
            display: none !important;
            border: none !important;
            background: none !important;
        }

        /* 左側のインデント・縦線コンテナをフラット化（ホーム・ショートと同じ左揃えへ） */
        ytd-guide-collapsible-section-entry-renderer #section-items-wrapper,
        ytd-guide-collapsible-section-entry-renderer #section-items {
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            border-left: none !important;
            border-radius: 0 !important;
            background: transparent !important;
            width: 100% !important;
            position: static !important;
            transition: none !important;
        }

        ytd-guide-collapsible-section-entry-renderer[is-expanded] #section-items-wrapper {
            display: block !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            opacity: 1 !important;
            visibility: visible !important;
        }

        /* --ytd-guide-section-row-index を使った遅延フェード演出を無効化し即表示 */
        ytd-guide-collapsible-section-entry-renderer[is-expanded] #section-items ytd-guide-entry-renderer {
            opacity: 1 !important;
            visibility: visible !important;
            transition: background-color 0.12s ease !important;
            animation: none !important;
        }

        /* マイページ・登録チャンネル・その他のヘッダーから「^」折りたたみボタンを隠して横幅を確保 */
        ytd-guide-collapsible-section-entry-renderer #header {
            display: flex !important;
            align-items: center !important;
            width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
        }

        ytd-guide-collapsible-section-entry-renderer #header-entry {
            flex: 1 1 auto !important;
            width: 100% !important;
            min-width: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
        }

        ytd-guide-collapsible-section-entry-renderer #header-entry .title {
            font-weight: 500 !important;
            font-size: 1.5rem !important;
        }

        /* 展開固定セクションの ^ ボタンは非表示 */
        ytd-guide-collapsible-section-entry-renderer[data-yt-cs-pinned="1"] #expander-collapser-button {
            display: none !important;
        }

        ytd-guide-collapsible-section-entry-renderer:not([data-yt-cs-pinned="1"]) #expander-collapser-button {
            width: 32px !important;
            height: 32px !important;
            margin: 0 4px 0 0 !important;
            padding: 4px !important;
            flex-shrink: 0 !important;
        }

        /* 3. Fox 新UIの余計な装飾（hover-grow 拡大・brand-rim・光るホバーオーバーレイ）を撤去 */
        ytd-guide-entry-renderer #brand-rim,
        ytd-guide-entry-renderer #interaction-layers,
        ytd-guide-entry-renderer yt-light-touch-feedback-shape {
            display: none !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer,
        ytd-guide-collapsible-section-entry-renderer ytd-guide-entry-renderer,
        ytd-guide-collapsible-entry-renderer ytd-guide-entry-renderer {
            width: 100% !important;
            min-height: 40px !important;
            height: 40px !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            border-radius: 10px !important;
            transform: none !important;
            transition: background-color 0.12s ease !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer:hover {
            background-color: var(--yt-spec-badge-chip-background) !important;
            transform: none !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer[active] {
            background-color: var(--yt-spec-badge-chip-background) !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer #endpoint.yt-simple-endpoint {
            width: 100% !important;
            min-height: 40px !important;
            height: 40px !important;
            padding: 0 12px !important;
            margin: 0 !important;
            border-radius: 10px !important;
            box-sizing: border-box !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer tp-yt-paper-item {
            min-height: 40px !important;
            height: 40px !important;
            padding: 0 !important;
            margin: 0 !important;
            width: 100% !important;
            display: flex !important;
            align-items: center !important;
        }

        /* アイコンと文字の間隔を旧仕様へ（文字の表示幅を最大化して ... 切れを防止） */
        ytd-guide-renderer ytd-guide-entry-renderer .guide-icon,
        ytd-guide-renderer ytd-guide-entry-renderer yt-img-shadow {
            width: 24px !important;
            height: 24px !important;
            margin: 0 24px 0 0 !important;
            flex-shrink: 0 !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer .title {
            font-size: 1.4rem !important;
            line-height: 2rem !important;
            font-weight: 400 !important;
            flex: 1 1 auto !important;
            min-width: 0 !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            white-space: nowrap !important;
        }

        ytd-guide-renderer ytd-guide-entry-renderer[active] .title {
            font-weight: 500 !important;
        }

        /* 折りたたみ時のミニサイドバーも旧コンパクト密度へ */
        ytd-mini-guide-renderer {
            width: 72px !important;
            padding: 0 4px !important;
        }

        ytd-mini-guide-entry-renderer {
            width: 64px !important;
            padding: 16px 0 14px !important;
            border-radius: 10px !important;
        }

        ytd-mini-guide-entry-renderer .title {
            font-size: 1rem !important;
            line-height: 1.4rem !important;
            margin-top: 6px !important;
        }
    `;

    function injectCss() {
        if (document.getElementById(STYLE_ID)) return;
        const root = document.head || document.documentElement;
        if (!root) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = LEFT_SIDEBAR_CSS;
        root.appendChild(style);
    }

    // Fox 新UIが付与する専用属性（fox-layout / brand-style / hover-grow / has-trailing-button 等）を除去
    function stripFoxLayoutAttributes() {
        const guide = document.querySelector('ytd-guide-renderer');
        if (guide) {
            if (guide.hasAttribute('fox-layout')) guide.removeAttribute('fox-layout');
            if (guide.hasAttribute('collapsed-footer')) guide.removeAttribute('collapsed-footer');
        }

        const sections = document.querySelectorAll('ytd-guide-collapsible-section-entry-renderer');
        for (const sec of sections) {
            if (sec.hasAttribute('brand-style')) sec.removeAttribute('brand-style');
            if (sec.hasAttribute('hover-grow')) sec.removeAttribute('hover-grow');

            const isMoreToggle = sec.hasAttribute('has-header-toggle-section');
            const shouldPinExpanded = !isMoreToggle || CONFIG.EXPAND_MORE_SECTION;
            if (shouldPinExpanded) {
                sec.setAttribute('data-yt-cs-pinned', '1');
                if (!sec.hasAttribute('is-expanded')) {
                    sec.setAttribute('is-expanded', '');
                }
            }
        }

        const entries = document.querySelectorAll('ytd-guide-renderer ytd-guide-entry-renderer');
        for (const entry of entries) {
            if (entry.hasAttribute('brand-style')) entry.removeAttribute('brand-style');
            if (entry.hasAttribute('hover-grow')) entry.removeAttribute('hover-grow');
            if (entry.hasAttribute('has-trailing-button')) entry.removeAttribute('has-trailing-button');
            if (entry.hasAttribute('no-hover-background')) entry.removeAttribute('no-hover-background');
        }
    }

    let scheduled = false;
    function scheduleSync() {
        if (scheduled) return;
        scheduled = true;
        const run = () => {
            scheduled = false;
            injectCss();
            stripFoxLayoutAttributes();
        };
        if (typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(run);
        } else {
            setTimeout(run, 16);
        }
    }

    injectCss();

    const observer = new MutationObserver(() => {
        scheduleSync();
    });

    function startObserving() {
        injectCss();
        stripFoxLayoutAttributes();
        const target = document.documentElement || document.body;
        if (target) {
            observer.observe(target, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['fox-layout', 'brand-style', 'hover-grow', 'is-expanded'],
            });
        }
    }

    window.addEventListener('yt-navigate-finish', scheduleSync);
    window.addEventListener('yt-page-data-updated', scheduleSync);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObserving, { once: true });
    } else {
        startObserving();
    }
})();
