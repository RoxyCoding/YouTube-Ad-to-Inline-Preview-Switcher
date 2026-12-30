// ==UserScript==
// @name         YouTube Page Ad Hider (Bonus)
// @name:ja      YouTube ページ内広告非表示スクリプト（ホーム・検索・サイドバー等）
// @namespace    https://github.com/youtube-plus
// @version      1.0.0
// @description  YouTubeのホーム画面・検索結果・関連動画サイドバー等に表示される動画以外の広告を非表示にします（動画プレイヤー内の広告処理には干渉しません）。
// @author       Custom
// @match        https://www.youtube.com/*
// @run-at       document-start
// @grant        none
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    if (window.__YT_PAGE_AD_HIDER_ACTIVE__) return;
    window.__YT_PAGE_AD_HIDER_ACTIVE__ = true;

    const STYLE_ID = 'yt-page-ad-hider-style';
    let disabledForPremium = false;

    function isYouTubePremiumUser() {
        try {
            const logoData = window.ytInitialData?.topbar?.desktopTopbarRenderer?.logo?.topbarLogoRenderer;
            const iconType = logoData?.iconImage?.iconType || '';
            if (iconType === 'YOUTUBE_PREMIUM_LOGO' || iconType === 'YOUTUBE_RED_LOGO') {
                return true;
            }
            const tooltip = logoData?.tooltipText?.runs?.map((r) => r.text).join('') || '';
            if (/premium/i.test(tooltip)) {
                return true;
            }
        } catch (_) {}

        if (
            document.querySelector(
                'ytd-topbar-logo-renderer ytd-logo[is-red-logo], ytd-logo[is-red-logo], ytd-topbar-logo-renderer a#logo[title*="Premium"], ytd-logo #logo-icon svg[id^="yt-ringo2-red-svg"]'
            )
        ) {
            return true;
        }
        return false;
    }

    function disableForPremiumIfNeeded() {
        if (disabledForPremium) return true;
        if (!isYouTubePremiumUser()) return false;

        disabledForPremium = true;
        document.documentElement?.classList.add('yt-pah-premium-disabled');
        const styleEl = document.getElementById(STYLE_ID);
        if (styleEl && styleEl.parentNode) {
            styleEl.parentNode.removeChild(styleEl);
        }
        document.querySelectorAll('.yt-pah-hidden').forEach((el) => {
            el.classList.remove('yt-pah-hidden');
        });
        try {
            observer.disconnect();
        } catch (_) {}
        return true;
    }

    const HIDE_CSS = `
        #masthead-ad,
        ytd-banner-promo-renderer,
        ytd-banner-promo-renderer-background,
        ytd-primetime-promo-renderer,
        ytd-statement-banner-renderer,
        ytd-video-masthead-ad-v3-renderer,
        ytd-brand-video-shelf-renderer,
        ytd-brand-video-singleton-renderer,
        yt-mealbar-promo-renderer,
        ytd-ad-slot-renderer,
        ytd-in-feed-ad-layout-renderer,
        ytd-display-ad-renderer,
        ytd-promoted-video-renderer,
        ytd-compact-promoted-video-renderer,
        ytd-compact-promoted-item-renderer,
        ytd-promoted-sparkles-web-renderer,
        ytd-promoted-sparkles-text-search-renderer,
        ytd-search-pyv-renderer,
        ytd-companion-slot-renderer,
        ytd-action-companion-ad-renderer,
        ytd-image-companion-ad-renderer,
        ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
        #player-ads,
        ytd-rich-item-renderer:has(ytd-ad-slot-renderer),
        ytd-rich-item-renderer:has(ytd-in-feed-ad-layout-renderer),
        ytd-rich-item-renderer:has(ytd-display-ad-renderer),
        ytd-rich-item-renderer:has(ytd-promoted-sparkles-web-renderer),
        ytd-rich-item-renderer:has(ad-badge-view-model),
        ytd-rich-section-renderer:has(ytd-ad-slot-renderer),
        ytd-rich-section-renderer:has(ytd-statement-banner-renderer),
        ytd-rich-section-renderer:has(ytd-brand-video-shelf-renderer),
        ytd-rich-section-renderer:has(ytd-banner-promo-renderer),
        ytd-item-section-renderer:has(> #contents > ytd-ad-slot-renderer:only-child),
        ytd-reel-video-renderer:has(ytd-ad-slot-renderer),
        .yt-pah-hidden {
            display: none !important;
        }
    `;

    const AD_MARKERS_SELECTOR = [
        'ytd-ad-slot-renderer',
        'ytd-in-feed-ad-layout-renderer',
        'ytd-display-ad-renderer',
        'ytd-promoted-video-renderer',
        'ytd-compact-promoted-video-renderer',
        'ytd-compact-promoted-item-renderer',
        'ytd-promoted-sparkles-web-renderer',
        'ytd-promoted-sparkles-text-search-renderer',
        'ytd-search-pyv-renderer',
        'ytd-companion-slot-renderer',
        'ytd-action-companion-ad-renderer',
        'ytd-image-companion-ad-renderer',
        'ytd-banner-promo-renderer',
        'ytd-statement-banner-renderer',
        'ytd-brand-video-shelf-renderer',
        'yt-mealbar-promo-renderer',
        'ad-badge-view-model',
        '.badge-style-type-ad',
        '#masthead-ad',
        '#player-ads',
    ].join(',');

    function injectCss() {
        if (disabledForPremium) return;
        if (document.getElementById(STYLE_ID)) return;
        const root = document.head || document.documentElement;
        if (!root) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = HIDE_CSS;
        root.appendChild(style);
    }

    function hideAdContainers(root = document) {
        if (!root || !root.querySelectorAll) return;
        const nodes = root.querySelectorAll(AD_MARKERS_SELECTOR);
        for (const node of nodes) {
            // 動画プレイヤー (#movie_player) 内の要素はメインスクリプトに任せるため一切触らない
            if (node.closest('#movie_player')) continue;

            const richItem = node.closest('ytd-rich-item-renderer');
            if (richItem) {
                richItem.classList.add('yt-pah-hidden');
                continue;
            }

            const reelItem = node.closest('ytd-reel-video-renderer');
            if (reelItem) {
                reelItem.classList.add('yt-pah-hidden');
                continue;
            }

            const promoSection = node.closest('ytd-rich-section-renderer');
            if (
                promoSection &&
                (node.tagName === 'YTD-STATEMENT-BANNER-RENDERER' ||
                    node.tagName === 'YTD-BRAND-VIDEO-SHELF-RENDERER' ||
                    node.tagName === 'YTD-BANNER-PROMO-RENDERER')
            ) {
                promoSection.classList.add('yt-pah-hidden');
                continue;
            }

            node.classList.add('yt-pah-hidden');
        }
    }

    let scheduled = false;
    function scheduleSweep() {
        if (disabledForPremium || scheduled) return;
        scheduled = true;
        const run = () => {
            scheduled = false;
            if (disableForPremiumIfNeeded()) return;
            injectCss();
            hideAdContainers(document);
        };
        if (typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(run);
        } else {
            setTimeout(run, 16);
        }
    }

    const observer = new MutationObserver((mutations) => {
        if (disabledForPremium) return;
        for (const m of mutations) {
            if (m.addedNodes && m.addedNodes.length > 0) {
                scheduleSweep();
                return;
            }
        }
    });

    function startObserving() {
        if (disableForPremiumIfNeeded()) return;
        injectCss();
        hideAdContainers(document);
        const target = document.documentElement || document.body;
        if (target) {
            observer.observe(target, { childList: true, subtree: true });
        }
    }

    if (!disableForPremiumIfNeeded()) {
        injectCss();
    }

    window.addEventListener('yt-navigate-finish', scheduleSweep);
    window.addEventListener('yt-page-data-updated', scheduleSweep);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObserving, { once: true });
    } else {
        startObserving();
    }
})();
