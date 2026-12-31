// ==UserScript==
// @name         YouTube Plus
// @name:ja      YouTube Plus（広告中プレビュー切替・ページ内広告非表示・カスタムロゴ・旧左サイドバー復元）
// @namespace    https://github.com/youtube-plus
// @version      2.1.11
// @description  YouTubeの動画・ライブ広告中インラインプレビュー切替、ページ内広告非表示、カスタムロゴ、旧左サイドバー復元を1つにまとめた統合スクリプトです（サイドバー復元以外はYouTube Premium加入時に自動無効）。
// @author       RoxyCoding
// @match        https://www.youtube.com/*
// @run-at       document-start
// @inject-into  page
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        unsafeWindow
// @connect      youtube.com
// @connect      www.youtube.com
// @connect      googlevideo.com
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const document = pageWin.document || window.document;

    if (pageWin.__YT_AD_INLINE_PREVIEW_ACTIVE__) return;
    pageWin.__YT_AD_INLINE_PREVIEW_ACTIVE__ = true;

    const SCRIPT_VERSION = '2.1.11';
    const INLINE_PREVIEW_PLAYER_PARAMS = 'YAHIAQE=';
    const VR_CLIENT_VERSION = '1.65.10';
    const VR_USER_AGENT =
        `com.google.android.apps.youtube.vr.oculus/${VR_CLIENT_VERSION} ` +
        '(Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
    const ANDROID_CLIENT_VERSION = '20.10.38';
    const ANDROID_USER_AGENT =
        `com.google.android.youtube/${ANDROID_CLIENT_VERSION} (Linux; U; Android 14) gzip`;

    const CONFIG = {
        POLL_INTERVAL_MS: 180,
        AD_END_DEBOUNCE_MS: 100,
        HANDOVER_MAX_WAIT_MS: 1500,
        TIER1_TIMEOUT_MS: 2400,
        DIRECT_STREAM_TIMEOUT_MS: 5000,
        CONTROLS_HIDE_MS: 2500,
        MSE_BUFFER_AHEAD_SEC: 26,
        HIDE_PAGE_ADS: true,
        CLASSIC_LEFT_SIDEBAR: true,
        CLASSIC_SIDEBAR_EXPAND_MORE: true,
        DEBUG: true,
    };

    function log(...args) {
        if (CONFIG.DEBUG) {
            console.log('[YouTube Plus]', ...args);
        }
    }

    const gmXhr =
        typeof GM_xmlhttpRequest === 'function'
            ? GM_xmlhttpRequest
            : typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function'
              ? GM.xmlHttpRequest.bind(GM)
              : null;

    // =========================================================================
    // 状態管理
    // =========================================================================

    const state = {
        trackedVideoId: null,
        lastContentTime: 0,
        lastContentDuration: 0,
        lastContentPlaybackRate: null,
        isLiveStream: false,
        wasAtLiveEdge: false,
        isSwitching: false,
        activeSwitchVideoId: null,
        manuallyDismissedAdBreak: false,
        adSkipFirstSeenAt: 0,
        adEnteredAt: 0,
        adTypeDuration: 0,
        lastAdTypeLabel: '',
        lastAutoSkipAttemptAt: 0,
        lastAdUnstickAt: 0,
        bgAdLastTime: -1,
        bgAdLastProgressAt: 0,
        bgAdLastDuration: 0,
        bgAdDurationGrew: false,
        adEndTimer: null,
        controlsHideTimer: null,
        userPausedPreview: false,
        previewSanitizeUntilMs: 0,

        savedMain: {
            wasMuted: false,
            volume: 100,
            playbackRate: 1,
            startTime: 0,
            wasLive: false,
            wasAtLiveEdge: false,
            liveOffsetSec: 0,
        },

        // 'mse_dash' | 'live_dash' | 'inline_preview' | 'direct_stream' | 'embed' | 'ended' | 'restricted' | 'none'
        previewMode: 'none',
        inlineApiPlayer: null,
        borrowedVpOrigin: null,
        previewVideoEl: null,
        previewAudioEl: null,
        activeMseCleanup: null,
        standbyApiPlayer: null,
        officialHandoverSession: 0,
        previewStallTime: -1,
        previewStallSince: 0,
        previewLastTime: 0,
        previewLoudnessFactor: 1,
        iframeEl: null,
        iframeHasReportedTime: false,
        iframeCurrentTime: 0,
        playableInEmbed: true,
        diagLog: [],

        accumulatedPlaySec: 0,
        lastClockTickMs: 0,
        activeSessionToken: 0,
        handoverToken: 0,
        isHandingOver: false,
        lastFrameVideoId: null,
        lastFrameCaptureMs: 0,
        lastAdEndMs: 0,
        lastLiveSnapMs: 0,
        prewarms: new Map(),
        mainAudioTrack: { videoId: null, id: null, readAt: 0 },
        disabledForPremium: false,
    };

    let captureCanvas = null;
    let mainTickTimer = null;

    function isYouTubePremiumUser() {
        try {
            const logoData = pageWin.ytInitialData?.topbar?.desktopTopbarRenderer?.logo?.topbarLogoRenderer;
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

    function revertYouTubePlusLogoChanges() {
        try {
            if (typeof closeYouTubePlusMenu === 'function') closeYouTubePlusMenu();
        } catch (_) {}
        if (typeof ytPlusBoostPreviewTimer !== 'undefined' && ytPlusBoostPreviewTimer) {
            clearTimeout(ytPlusBoostPreviewTimer);
            ytPlusBoostPreviewTimer = null;
            ytPlusBoostPreviewActive = false;
        }
        const root = document.documentElement;
        if (root) {
            root.classList.remove('yt-plus-ad-boost');
            root.removeAttribute('data-yt-plus-theme');
            root.removeAttribute('data-yt-plus-motion');
        }
        const svgs = document.querySelectorAll('ytd-logo #logo-icon svg[data-yt-plus-applied="1"]');
        for (const svg of svgs) {
            svg.removeAttribute('data-yt-plus-applied');
            svg.querySelectorAll('defs[data-yt-plus-defs="1"], g.yt-plus-wordmark, g.yt-plus-sparkles, [data-yt-plus-gloss="1"]').forEach((n) => n.remove());
            svg.querySelectorAll('.yt-plus-yt-wordmark').forEach((n) => n.classList.remove('yt-plus-yt-wordmark'));
        }
        const ccs = document.querySelectorAll('#country-code[data-yt-plus-cc="1"]');
        for (const cc of ccs) {
            const orig = cc.querySelector('.yt-plus-cc-orig')?.textContent || '';
            cc.removeAttribute('data-yt-plus-cc');
            cc.classList.remove('yt-plus-cc-enhanced');
            cc.textContent = orig;
        }
    }

    function checkAndHandlePremium() {
        if (state.disabledForPremium) return true;
        if (!isYouTubePremiumUser()) return false;

        state.disabledForPremium = true;
        log('YouTube Premium detected; disabling YouTube Plus features.');

        if (state.isSwitching) {
            try {
                exitAdPreviewMode(false);
            } catch (_) {}
        }
        state.prewarms.clear();

        if (mainTickTimer) {
            clearInterval(mainTickTimer);
            mainTickTimer = null;
        }
        try {
            playerClassObserver?.disconnect?.();
        } catch (_) {}

        revertYouTubePlusLogoChanges();
        disablePageAdHider();

        const styleEl = document.getElementById('yt-ad-inline-preview-styles');
        if (styleEl && styleEl.parentNode) {
            styleEl.parentNode.removeChild(styleEl);
        }
        return true;
    }

    let ui = null;
    const hookedMainMediaSet = new WeakSet();
    let bgAdPausedTicks = 0;

    function addDiag(msg) {
        state.diagLog.push(msg);
        log('Diag:', msg);
    }

    // =========================================================================
    // プレビュー起動時限定 ネットワーク広告枠サニタイズ (MAIN_WORLD 動作時用)
    // =========================================================================

    function isPreviewSanitizeActive() {
        return state.isSwitching && Date.now() < state.previewSanitizeUntilMs;
    }

    function isPlayerApiUrl(url) {
        return typeof url === 'string' && url.includes('/youtubei/v1/player');
    }

    function stripAdFieldsFromPlayerJsonObject(obj) {
        if (!obj || typeof obj !== 'object') return false;
        let stripped = false;
        for (const key of ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams']) {
            if (key in obj) {
                delete obj[key];
                stripped = true;
            }
        }
        return stripped;
    }

    function sanitizePlayerJsonText(rawText) {
        if (!rawText || typeof rawText !== 'string') return rawText;
        if (
            !rawText.includes('"adPlacements"') &&
            !rawText.includes('"adSlots"') &&
            !rawText.includes('"playerAds"')
        ) {
            return rawText;
        }
        try {
            const parsed = JSON.parse(rawText);
            if (stripAdFieldsFromPlayerJsonObject(parsed)) {
                return JSON.stringify(parsed);
            }
        } catch (_) {}
        return rawText;
    }

    function installScopedPreviewNetworkHooks() {
        if (typeof pageWin.fetch === 'function' && !pageWin.fetch.__ytAdIpHooked) {
            const origFetch = pageWin.fetch;
            const wrappedFetch = async function (input) {
                const url = typeof input === 'string' ? input : input?.url || '';
                const shouldSanitize = isPreviewSanitizeActive() && isPlayerApiUrl(url);
                const resp = await origFetch.apply(this, arguments);
                if (!shouldSanitize || !resp) return resp;
                try {
                    const text = await resp.clone().text();
                    const cleanText = sanitizePlayerJsonText(text);
                    if (cleanText === text) return resp;
                    return new Response(cleanText, {
                        status: resp.status,
                        statusText: resp.statusText,
                        headers: resp.headers,
                    });
                } catch (_) {
                    return resp;
                }
            };
            wrappedFetch.__ytAdIpHooked = true;
            pageWin.fetch = wrappedFetch;
        }

        const XHR = pageWin.XMLHttpRequest;
        if (XHR && XHR.prototype && !XHR.prototype.open.__ytAdIpHooked) {
            const origOpen = XHR.prototype.open;
            const origSend = XHR.prototype.send;

            XHR.prototype.open = function (method, url) {
                this.__ytAdIpUrl = typeof url === 'string' ? url : String(url || '');
                return origOpen.apply(this, arguments);
            };
            XHR.prototype.open.__ytAdIpHooked = true;

            XHR.prototype.send = function () {
                if (isPreviewSanitizeActive() && isPlayerApiUrl(this.__ytAdIpUrl)) {
                    const xhr = this;
                    let cachedCleanText = null;
                    const getCleanText = () => {
                        if (cachedCleanText !== null) return cachedCleanText;
                        const raw = Object.getOwnPropertyDescriptor(XHR.prototype, 'responseText')?.get?.call(xhr);
                        cachedCleanText = sanitizePlayerJsonText(raw);
                        return cachedCleanText;
                    };
                    try {
                        Object.defineProperty(xhr, 'responseText', {
                            configurable: true,
                            get() {
                                if (xhr.readyState !== 4) {
                                    return Object.getOwnPropertyDescriptor(XHR.prototype, 'responseText')?.get?.call(xhr);
                                }
                                return getCleanText();
                            },
                        });
                        Object.defineProperty(xhr, 'response', {
                            configurable: true,
                            get() {
                                const origResp = Object.getOwnPropertyDescriptor(XHR.prototype, 'response')?.get?.call(xhr);
                                if (xhr.readyState !== 4) return origResp;
                                if (xhr.responseType === '' || xhr.responseType === 'text') {
                                    return getCleanText();
                                }
                                return origResp;
                            },
                        });
                    } catch (_) {}
                }
                return origSend.apply(this, arguments);
            };
        }
    }

    installScopedPreviewNetworkHooks();

    // =========================================================================
    // GM_xmlhttpRequest / Fetch クロス環境トランスポート
    //   - Tampermonkey/Violentmonkey: GM_xmlhttpRequest で User-Agent を VR/Android に一致させ 403 を完全回避
    //   - Chrome拡張機能版: rules.json (declarativeNetRequest) が User-Agent を自動付与するため fetch で 403 回避
    // =========================================================================

    function httpPostJson(url, bodyObj, headers, anonymous = true) {
        const bodyStr = JSON.stringify(bodyObj);
        if (gmXhr) {
            return new Promise((resolve, reject) => {
                gmXhr({
                    method: 'POST',
                    url,
                    data: bodyStr,
                    anonymous,
                    headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
                    timeout: 6000,
                    onload(res) {
                        if (res.status >= 200 && res.status < 300) {
                            try {
                                resolve(JSON.parse(res.responseText));
                            } catch (e) {
                                reject(e);
                            }
                        } else {
                            reject(new Error(`HTTP ${res.status}`));
                        }
                    },
                    onerror: () => reject(new Error('GM_xhr network error')),
                    ontimeout: () => reject(new Error('GM_xhr timeout')),
                });
            });
        }

        const safeHeaders = { 'Content-Type': 'application/json' };
        if (headers['X-YouTube-Client-Name']) {
            safeHeaders['X-YouTube-Client-Name'] = headers['X-YouTube-Client-Name'];
        }
        if (headers['X-YouTube-Client-Version']) {
            safeHeaders['X-YouTube-Client-Version'] = headers['X-YouTube-Client-Version'];
        }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = setTimeout(() => {
            try {
                ctrl?.abort();
            } catch (_) {}
        }, 6000);
        return pageWin
            .fetch(url, {
                method: 'POST',
                credentials: anonymous ? 'omit' : 'same-origin',
                headers: safeHeaders,
                body: bodyStr,
                signal: ctrl?.signal,
            })
            .then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
            })
            .catch((err) => {
                if (err && err.name === 'AbortError') {
                    const tErr = new Error('Fetch POST timeout');
                    tErr.isTimeout = true;
                    throw tErr;
                }
                throw err;
            })
            .finally(() => {
                clearTimeout(timer);
            });
    }

    function httpGetByteRange(baseUrl, startByte, endByte, userAgent, retries = 2) {
        const attemptFetch = () => {
            const sep = baseUrl.includes('?') ? '&' : '?';
            const rangedUrl =
                startByte !== null && endByte !== null
                    ? `${baseUrl}${sep}range=${startByte}-${endByte}`
                    : baseUrl;

            if (gmXhr) {
                return new Promise((resolve, reject) => {
                    let settled = false;
                    let reqHandle = null;
                    const hardTimer = setTimeout(() => {
                        if (settled) return;
                        settled = true;
                        try {
                            reqHandle?.abort?.();
                        } catch (_) {}
                        const tErr = new Error('Media GM_xhr hard timeout');
                        tErr.isTimeout = true;
                        reject(tErr);
                    }, 5500);

                    reqHandle = gmXhr({
                        method: 'GET',
                        url: rangedUrl,
                        responseType: 'arraybuffer',
                        anonymous: true,
                        headers: {
                            'User-Agent': userAgent,
                        },
                        timeout: 5200,
                        onload(res) {
                            if (settled) return;
                            settled = true;
                            clearTimeout(hardTimer);
                            if (res.status >= 200 && res.status < 300 && res.response) {
                                resolve(res.response);
                            } else {
                                const httpErr = new Error(`Media HTTP ${res.status}`);
                                httpErr.status = res.status;
                                reject(httpErr);
                            }
                        },
                        onerror() {
                            if (settled) return;
                            settled = true;
                            clearTimeout(hardTimer);
                            reject(new Error('Media GM_xhr error'));
                        },
                        ontimeout() {
                            if (settled) return;
                            settled = true;
                            clearTimeout(hardTimer);
                            const tErr = new Error('Media GM_xhr timeout');
                            tErr.isTimeout = true;
                            reject(tErr);
                        },
                    });
                });
            }

            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            const hardTimer = setTimeout(() => {
                try {
                    ctrl?.abort();
                } catch (_) {}
            }, 5500);

            return pageWin
                .fetch(rangedUrl, {
                    method: 'GET',
                    credentials: 'omit',
                    signal: ctrl?.signal,
                })
                .then((r) => {
                    if (!r.ok) {
                        const httpErr = new Error(`Media fetch HTTP ${r.status}`);
                        httpErr.status = r.status;
                        throw httpErr;
                    }
                    return r.arrayBuffer();
                })
                .catch((err) => {
                    if (err && err.name === 'AbortError') {
                        const tErr = new Error('Media fetch timeout');
                        tErr.isTimeout = true;
                        throw tErr;
                    }
                    throw err;
                })
                .finally(() => {
                    clearTimeout(hardTimer);
                });
        };

        return attemptFetch().catch(async (err) => {
            // 403 とタイムアウトは同じ URL で再試行せず、呼び出し側のクライアント切り替えに任せる
            if (err && (err.status === 403 || err.isTimeout)) {
                throw err;
            }
            if (retries > 0) {
                await sleep(200);
                return httpGetByteRange(baseUrl, startByte, endByte, userAgent, retries - 1);
            }
            throw err;
        });
    }

    function httpGetText(url, userAgent) {
        if (gmXhr) {
            return new Promise((resolve, reject) => {
                let settled = false;
                let reqHandle = null;
                const hardTimer = setTimeout(() => {
                    if (settled) return;
                    settled = true;
                    try {
                        reqHandle?.abort?.();
                    } catch (_) {}
                    reject(new Error('Text GM_xhr timeout'));
                }, 7000);

                reqHandle = gmXhr({
                    method: 'GET',
                    url,
                    anonymous: true,
                    headers: { 'User-Agent': userAgent },
                    timeout: 6500,
                    onload(res) {
                        if (settled) return;
                        settled = true;
                        clearTimeout(hardTimer);
                        if (res.status >= 200 && res.status < 300) {
                            resolve(res.responseText);
                        } else {
                            const err = new Error(`Text HTTP ${res.status}`);
                            err.status = res.status;
                            reject(err);
                        }
                    },
                    onerror() {
                        if (settled) return;
                        settled = true;
                        clearTimeout(hardTimer);
                        reject(new Error('Text GM_xhr error'));
                    },
                    ontimeout() {
                        if (settled) return;
                        settled = true;
                        clearTimeout(hardTimer);
                        reject(new Error('Text GM_xhr timeout'));
                    },
                });
            });
        }

        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const hardTimer = setTimeout(() => {
            try {
                ctrl?.abort();
            } catch (_) {}
        }, 6500);

        return pageWin
            .fetch(url, { method: 'GET', credentials: 'omit', signal: ctrl?.signal })
            .then((r) => {
                if (!r.ok) {
                    const err = new Error(`Text fetch HTTP ${r.status}`);
                    err.status = r.status;
                    throw err;
                }
                return r.text();
            })
            .catch((err) => {
                if (err && err.name === 'AbortError') {
                    const tErr = new Error('Text fetch timeout');
                    tErr.isTimeout = true;
                    throw tErr;
                }
                throw err;
            })
            .finally(() => {
                clearTimeout(hardTimer);
            });
    }

    // =========================================================================
    // ISO BMFF fMP4 `sidx` パーサー & MediaSource (MSE) ストリーミングエンジン
    //   - 外部埋め込み禁止動画(MV等, Error 152-4)も Tampermonkey 隔離環境も 100% 再生可能
    //   - 2時間動画の途中広告(例: 45分地点)でも該当秒のチャンクだけを即座にシーク再生
    // =========================================================================

    function parseMp4Sidx(buffer, indexStart, indexEnd) {
        const byteLen = buffer.byteLength;
        if (byteLen < indexStart + 32) return null;

        const dv = new DataView(buffer);
        let boxPos = indexStart;

        // indexStart 付近から 'sidx' (0x73696478) ボックスを検索
        if (dv.getUint32(boxPos + 4) !== 0x73696478) {
            let found = -1;
            for (let p = 0; p + 8 <= byteLen; ) {
                const sz = dv.getUint32(p);
                const type = dv.getUint32(p + 4);
                if (type === 0x73696478) {
                    found = p;
                    break;
                }
                if (sz < 8) break;
                p += sz;
            }
            if (found === -1) return null;
            boxPos = found;
        }

        const boxSize = dv.getUint32(boxPos);
        const sidxEndByte = Math.min(indexEnd, boxPos + boxSize - 1);
        const version = dv.getUint8(boxPos + 8);
        const timescale = dv.getUint32(boxPos + 16);
        if (!timescale) return null;

        let earliestTime = 0;
        let firstOffset = 0;
        let cursor = boxPos + 20;

        if (version === 0) {
            earliestTime = dv.getUint32(cursor);
            firstOffset = dv.getUint32(cursor + 4);
            cursor += 8;
        } else {
            earliestTime = dv.getUint32(cursor) * 4294967296 + dv.getUint32(cursor + 4);
            firstOffset = dv.getUint32(cursor + 8) * 4294967296 + dv.getUint32(cursor + 12);
            cursor += 16;
        }

        const refCount = dv.getUint16(cursor + 2);
        cursor += 4;

        let mediaByteOffset = sidxEndByte + 1 + firstOffset;
        let timeSec = earliestTime / timescale;
        const segments = [];

        for (let i = 0; i < refCount && cursor + 12 <= byteLen; i++) {
            const word0 = dv.getUint32(cursor);
            const segSize = word0 & 0x7fffffff;
            const subDur = dv.getUint32(cursor + 4);
            const durSec = subDur / timescale;

            segments.push({
                index: i,
                startSec: timeSec,
                endSec: timeSec + durSec,
                startByte: mediaByteOffset,
                endByte: mediaByteOffset + segSize - 1,
            });

            mediaByteOffset += segSize;
            timeSec += durSec;
            cursor += 12;
        }

        return segments.length > 0 ? { segments, totalDurationSec: timeSec } : null;
    }

    function appendToSourceBuffer(sb, chunkBuffer) {
        return new Promise((resolve, reject) => {
            const onEnd = () => {
                cleanup();
                resolve();
            };
            const onErr = (e) => {
                cleanup();
                reject(e || new Error('SourceBuffer error'));
            };
            const cleanup = () => {
                sb.removeEventListener('updateend', onEnd);
                sb.removeEventListener('error', onErr);
            };
            sb.addEventListener('updateend', onEnd, { once: true });
            sb.addEventListener('error', onErr, { once: true });
            sb.appendBuffer(chunkBuffer);
        });
    }

    function removeFromSourceBuffer(sb, startSec, endSec) {
        return new Promise((resolve) => {
            if (endSec <= startSec || sb.updating) {
                resolve();
                return;
            }
            const onEnd = () => {
                sb.removeEventListener('updateend', onEnd);
                sb.removeEventListener('error', onEnd);
                resolve();
            };
            sb.addEventListener('updateend', onEnd, { once: true });
            sb.addEventListener('error', onEnd, { once: true });
            try {
                sb.remove(startSec, endSec);
            } catch (_) {
                sb.removeEventListener('updateend', onEnd);
                sb.removeEventListener('error', onEnd);
                resolve();
            }
        });
    }

    function findSegmentIndexAtTime(segments, targetSec) {
        for (let i = 0; i < segments.length; i++) {
            if (targetSec < segments[i].endSec) return i;
        }
        return Math.max(0, segments.length - 1);
    }

    // H.264 Bフレーム等のセグメント境界マイクロギャップ(<0.6s)を跨いで連続バッファ終端を計算する
    function getContiguousBufferedEnd(buffered, currentSec) {
        if (!buffered || buffered.length === 0) return null;
        let activeEnd = null;
        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            const end = buffered.end(i);
            if (activeEnd === null) {
                if (currentSec >= start - 0.8 && currentSec <= end + 0.6) {
                    activeEnd = end;
                }
            } else if (start <= activeEnd + 0.6) {
                activeEnd = Math.max(activeEnd, end);
            } else {
                break;
            }
        }
        return activeEnd;
    }

    // セグメント境界のPTSマイクロギャップで<video>がスタックした際に次レンジ先頭へスキップさせるターゲット秒を返す
    function findNextMicroGapJumpTarget(buffered, currentSec) {
        if (!buffered || buffered.length === 0) return null;
        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            const end = buffered.end(i);
            // 現在レンジの末尾より0.35秒以上手前にいる場合は、まだこのレンジ内を再生可能なのでギャップ待ちではない
            if (currentSec >= start && currentSec < end - 0.35) {
                return null;
            }
            // 現在レンジ末尾付近(end - 0.35s以降)で停止しており、次のレンジが直後にある場合
            if (currentSec >= start && currentSec <= end + 0.05 && i + 1 < buffered.length) {
                const nextStart = buffered.start(i + 1);
                if (nextStart - currentSec < 1.5) {
                    return nextStart + 0.02;
                }
            }
            // 現在位置がレンジとレンジの隙間にある場合
            if (start > currentSec && start - currentSec < 1.5) {
                return start + 0.02;
            }
        }
        return null;
    }

    const PREWARM_TTL_MS = 5 * 60 * 1000;
    const PREWARM_MAX_ENTRIES = 3;

    function getFreshPrewarm(videoId) {
        const entry = state.prewarms.get(videoId);
        if (!entry) return null;
        if (Date.now() - entry.createdAt < PREWARM_TTL_MS) return entry;
        state.prewarms.delete(videoId);
        return null;
    }

    function prewarmVideoStream(videoId, forcePreRollHint = false) {
        if (state.disabledForPremium || checkAndHandlePremium()) return null;
        if (!videoId) return null;
        const MS = pageWin.MediaSource || window.MediaSource;
        if (typeof MS !== 'function') return null;
        const now = Date.now();
        const existing = getFreshPrewarm(videoId);
        if (existing) return existing;

        const mp = getMoviePlayer();
        const mv = getMainVideo(mp);
        const likelyPreRoll =
            forcePreRollHint ||
            (parseUrlStartTime() === 0 && (!mv || mv.currentTime < 0.5 || isVideoAdShowing(mp)));

        const entry = {
            videoId,
            createdAt: now,
            bundlePromise: null,
            headersPromise: null,
            seg0Promise: null,
            liveMpdPromise: null,
        };

        // 1段階目: /youtubei/v1/player を即座に開始
        entry.bundlePromise = fetchVrOrAndroidStreams(videoId, null)
            .catch(() => null)
            .then((bundle) => {
                // 失敗した先読みを使い回さず、次の機会に取り直せるようにする
                if (!bundle && state.prewarms.get(videoId) === entry) state.prewarms.delete(videoId);
                return bundle;
            });

        // 2段階目: ライブMPD または VOD init+sidx ヘッダを並列先読み
        entry.liveMpdPromise = entry.bundlePromise.then(async (bundle) => {
            if (!bundle || !bundle.isLive || !bundle.dashManifestUrl) return null;
            try {
                const xml = await httpGetText(bundle.dashManifestUrl, bundle.userAgent);
                return { xml, fetchedAt: Date.now() };
            } catch (_) {
                return null;
            }
        });

        entry.headersPromise = entry.bundlePromise.then(async (bundle) => {
            if (!bundle || bundle.isLive || !bundle.dashVideo || !bundle.dashAudio) return null;
            try {
                const vf = bundle.dashVideo;
                const af = bundle.dashAudio;
                const [vHeaderBuf, aHeaderBuf] = await Promise.all([
                    httpGetByteRange(vf.url, 0, Number(vf.indexRange.end), bundle.userAgent),
                    httpGetByteRange(af.url, 0, Number(af.indexRange.end), bundle.userAgent),
                ]);
                const vSidx = parseMp4Sidx(vHeaderBuf, Number(vf.indexRange.start), Number(vf.indexRange.end));
                const aSidx = parseMp4Sidx(aHeaderBuf, Number(af.indexRange.start), Number(af.indexRange.end));
                if (!vSidx || !aSidx) return null;
                return { vHeaderBuf, aHeaderBuf, vSidx, aSidx, bundle };
            } catch (_) {
                return null;
            }
        });

        // 3段階目: プリロール時は先頭1セグメントを RAM へ先読み（MediaSource 起動をブロックしない独立 Promise）
        entry.seg0Promise = entry.headersPromise.then(async (hdr) => {
            if (!hdr || !likelyPreRoll) return null;
            const vs0 = hdr.vSidx.segments?.[0];
            const as0 = hdr.aSidx.segments?.[0];
            if (!vs0 || !as0) return null;
            const vf = hdr.bundle.dashVideo;
            const af = hdr.bundle.dashAudio;
            const [vSeg0Buf, aSeg0Buf] = await Promise.all([
                httpGetByteRange(vf.url, vs0.startByte, vs0.endByte, hdr.bundle.userAgent).catch(() => null),
                httpGetByteRange(af.url, as0.startByte, as0.endByte, hdr.bundle.userAgent).catch(() => null),
            ]);
            return { vSeg0Buf, aSeg0Buf };
        });

        state.prewarms.set(videoId, entry);
        while (state.prewarms.size > PREWARM_MAX_ENTRIES) {
            state.prewarms.delete(state.prewarms.keys().next().value);
        }
        return entry;
    }

    async function tryStartMseFmp4Engine(videoId, startSeconds, sessionToken) {
        const MS = pageWin.MediaSource || window.MediaSource;
        if (typeof MS !== 'function') {
            addDiag('MSE-unavailable');
            return false;
        }

        const prewarmEntry = getFreshPrewarm(videoId);

        const prewarmBundle = prewarmEntry ? await prewarmEntry.bundlePromise.catch(() => null) : null;
        if (sessionToken !== state.activeSessionToken) return false;

        const streamBundle = prewarmBundle || (await fetchVrOrAndroidStreams(videoId, sessionToken));
        if (sessionToken !== state.activeSessionToken || !streamBundle) {
            return false;
        }

        if (streamBundle.isLive) {
            state.isLiveStream = true;
            state.savedMain.wasLive = true;
            // ライブ配信を開いた直後のプリロール広告では DOM の .ytp-live が未描画のためライブ先端扱いに補正する
            if (state.savedMain.startTime < 2 && state.savedMain.liveOffsetSec === 0) {
                state.wasAtLiveEdge = true;
                state.savedMain.wasAtLiveEdge = true;
            }
        }
        // YouTube 本編と同じ音量補正（基準より大きい音源だけを下げる）。揃えないと切り替え時に音量が変わる
        const loudnessDb = Number(streamBundle.dashAudio?.loudnessDb ?? streamBundle.loudnessDb);
        state.previewLoudnessFactor = loudnessDb > 0 ? Math.pow(10, -loudnessDb / 20) : 1;

        if (streamBundle.playableInEmbed === false) {
            state.playableInEmbed = false;
        }

        // 0. YouTube ライブ配信用 DASH MPD (video/mp4 + audio/mp4 sq/N セグメント) MSE 再生
        if (streamBundle.isLive && streamBundle.dashManifestUrl) {
            const liveOk = await mountLiveDashMseSession(
                videoId,
                streamBundle.dashManifestUrl,
                streamBundle.userAgent,
                state.savedMain.liveOffsetSec || 0,
                sessionToken,
                prewarmEntry,
                streamBundle.profileIndex
            );
            if (liveOk) return 'live_dash';
        }

        // 1. VOD用 fMP4 DASH (480p/720p H.264 + AAC) が使える場合は sidx 高速シーク + 403自動URL更新 MSE で再生
        if (streamBundle.dashVideo && streamBundle.dashAudio) {
            const selectedTrackId = state.mainAudioTrack.videoId === videoId ? state.mainAudioTrack.id : null;
            const selectedAudio =
                selectedTrackId && streamBundle.dashAudio.audioTrack?.id !== selectedTrackId
                    ? streamBundle.adaptiveFormats
                          .filter((f) => f.mimeType?.startsWith('audio/mp4') && f.audioTrack?.id === selectedTrackId)
                          .sort(compareAudioFormats)[0]
                    : null;
            const mseOk = await mountMseDashSession(
                videoId,
                streamBundle.dashVideo,
                selectedAudio || streamBundle.dashAudio,
                streamBundle.userAgent,
                startSeconds,
                sessionToken,
                selectedAudio ? null : prewarmEntry,
                streamBundle.profileIndex
            );
            if (mseOk) return mseOk === 'gated' ? 'gated' : 'mse_dash';
        }

        // 2. プログレッシブ MP4 (itag 18) フォールバック
        if (streamBundle.progressiveVideo) {
            const progOk = await mountProgressiveStream(
                streamBundle.progressiveVideo,
                streamBundle.userAgent,
                startSeconds,
                sessionToken
            );
            if (progOk) return 'direct_stream';
        }

        // 3. Safari等のネイティブHLS対応ブラウザ向けライブフォールバック
        if (streamBundle.hlsManifestUrl) {
            const probe = document.createElement('video');
            if (probe.canPlayType('application/vnd.apple.mpegurl')) {
                const hlsOk = await mountProgressiveStream(
                    { url: streamBundle.hlsManifestUrl, contentLength: 0 },
                    streamBundle.userAgent,
                    0,
                    sessionToken
                );
                if (hlsOk) return 'live_dash';
            }
        }

        return false;
    }

    // 吹き替え付き動画では全言語の音声が混在するため、既定の言語を最優先し、その中で高音質なものを選ぶ
    function compareAudioFormats(a, b) {
        const score = (f) => (f.audioTrack?.audioIsDefault ? 2 : 0) + (f.isDrc ? 0 : 1);
        return score(b) - score(a) || (b.bitrate || 0) - (a.bitrate || 0);
    }

    // 本編プレイヤーで選択中の音声トラック ID（例: ja.3）。プロパティ名は難読化されているため形で探す
    function readMainAudioTrackId(moviePlayer) {
        try {
            const track = moviePlayer?.getAudioTrack?.();
            const info = Object.values(track || {}).find(
                (v) => v && typeof v === 'object' && typeof v.id === 'string' && 'isDefault' in v
            );
            return info?.id || null;
        } catch (_) {
            return null;
        }
    }

    const STREAM_PROFILE_COUNT = 4;

    async function fetchVrOrAndroidStreams(videoId, sessionToken, rotationIndex = 0) {
        // 既定の音声言語が hl で変わるため、ytcfg の準備前はブラウザの言語を使う
        const hl = pageWin.ytcfg?.get?.('HL') || pageWin.navigator?.language || 'ja';
        const gl = pageWin.ytcfg?.get?.('GL') || 'JP';
        const apiKey = getInnertubeApiKey();
        const endpoint = apiKey
            ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
            : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

        const vrProf = {
            name: 'ANDROID_VR',
            idHeader: '28',
            versionHeader: VR_CLIENT_VERSION,
            userAgent: VR_USER_AGENT,
            client: {
                clientName: 'ANDROID_VR',
                clientVersion: VR_CLIENT_VERSION,
                deviceMake: 'Oculus',
                deviceModel: 'Quest 3',
                androidSdkVersion: 32,
                osName: 'Android',
                osVersion: '12L',
                userAgent: VR_USER_AGENT,
                hl,
                gl,
            },
        };
        const androidProf = {
            name: 'ANDROID',
            idHeader: '3',
            versionHeader: ANDROID_CLIENT_VERSION,
            userAgent: ANDROID_USER_AGENT,
            client: {
                clientName: 'ANDROID',
                clientVersion: ANDROID_CLIENT_VERSION,
                androidSdkVersion: 34,
                osName: 'Android',
                osVersion: '14',
                userAgent: ANDROID_USER_AGENT,
                hl,
                gl,
            },
        };

        // ANDROID_VR は LOGIN_REQUIRED で失敗しやすく初動が遅れるため ANDROID を先頭にする。
        // rotationIndex で開始位置を指定でき、成功したプロファイルの番号は profileIndex で返す
        const attempts = [
            { prof: androidProf, anon: true, index: 0 },
            { prof: vrProf, anon: true, index: 1 },
            { prof: androidProf, anon: false, index: 2 },
            { prof: vrProf, anon: false, index: 3 },
        ];
        const offset = ((rotationIndex % attempts.length) + attempts.length) % attempts.length;
        const orderedAttempts = attempts.slice(offset).concat(attempts.slice(0, offset));

        const MS = pageWin.MediaSource || window.MediaSource;

        for (const { prof, anon, index: profileIndex } of orderedAttempts) {
            if (sessionToken !== null && sessionToken !== state.activeSessionToken) return null;
            try {
                const data = await httpPostJson(
                    endpoint,
                    {
                        videoId,
                        contentCheckOk: true,
                        racyCheckOk: true,
                        context: { client: prof.client },
                    },
                    {
                        'User-Agent': prof.userAgent,
                        'X-YouTube-Client-Name': prof.idHeader,
                        'X-YouTube-Client-Version': prof.versionHeader,
                        Origin: 'https://www.youtube.com',
                    },
                    anon
                );

                // 先読み中の別動画の情報で現在の再生状態を汚さないよう、state には書かず戻り値で渡す
                const playableInEmbed = data?.playabilityStatus?.playableInEmbed;
                const isLive = Boolean(data?.videoDetails?.isLive);

                const sd = data?.streamingData;
                if (!sd) {
                    const st = data?.playabilityStatus?.status || 'no-sd';
                    addDiag(`${prof.name}(${anon ? 'anon' : 'auth'}):${st}`);
                    continue;
                }

                if (isLive && (sd.dashManifestUrl || sd.hlsManifestUrl)) {
                    return {
                        profileIndex,
                        playableInEmbed,
                        loudnessDb: data?.playerConfig?.audioConfig?.loudnessDb,
                        userAgent: prof.userAgent,
                        isLive: true,
                        dashManifestUrl: sd.dashManifestUrl || null,
                        hlsManifestUrl: sd.hlsManifestUrl || null,
                        adaptiveFormats: [],
                        dashVideo: null,
                        dashAudio: null,
                        progressiveVideo: null,
                    };
                }

                const adaptive = (sd.adaptiveFormats || []).filter(
                    (f) => Boolean(f.url) && f.initRange && f.indexRange
                );
                // H.264 (avc1) 30fps以下・480p/720p を優先（AV1や60fps大容量チャンクによるGM_xhr転送詰まりを防ぐ）
                const mp4Videos = adaptive
                    .filter(
                        (f) =>
                            f.mimeType?.startsWith('video/mp4') &&
                            (!MS?.isTypeSupported || MS.isTypeSupported(f.mimeType))
                    )
                    .sort((a, b) => {
                        const scoreFmt = (fmt) => {
                            const h = fmt.height || 0;
                            const isAvc1 = fmt.mimeType?.includes('avc1') ? 50000 : 0;
                            const fpsBonus = (fmt.fps || 30) <= 30 ? 10000 : 0;
                            const resScore =
                                h === 480 ? 8000 : h === 720 ? 7500 : h === 360 ? 6000 : h <= 1080 ? 4000 : 500;
                            return isAvc1 + fpsBonus + resScore;
                        };
                        return scoreFmt(b) - scoreFmt(a);
                    });

                const mp4Audios = adaptive
                    .filter(
                        (f) =>
                            f.mimeType?.startsWith('audio/mp4') &&
                            (!MS?.isTypeSupported || MS.isTypeSupported(f.mimeType))
                    )
                    .sort(compareAudioFormats);

                const prog = (sd.formats || [])
                    .filter((f) => Boolean(f.url) && f.mimeType?.startsWith('video/mp4'))
                    .sort((a, b) => (b.height || 0) - (a.height || 0));

                if ((mp4Videos.length > 0 && mp4Audios.length > 0) || prog.length > 0) {
                    return {
                        profileIndex,
                        playableInEmbed,
                        loudnessDb: data?.playerConfig?.audioConfig?.loudnessDb,
                        userAgent: prof.userAgent,
                        isLive,
                        dashManifestUrl: sd.dashManifestUrl || null,
                        hlsManifestUrl: sd.hlsManifestUrl || null,
                        adaptiveFormats: adaptive,
                        dashVideo: mp4Videos[0] || null,
                        dashAudio: mp4Audios[0] || null,
                        progressiveVideo: prog[0] || null,
                    };
                }
                addDiag(`${prof.name}:no-mp4`);
            } catch (err) {
                addDiag(`${prof.name}-err:${err?.message || 'fail'}`);
            }
        }
        return null;
    }

    // =========================================================================
    // YouTube ライブ配信用 DASH MPD パーサー & Live MSE ストリーミングエンジン
    // =========================================================================

    function decodeXmlEntities(str) {
        return String(str || '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'");
    }

    function readXmlAttr(tagStr, attrName) {
        const re = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']*)["']`, 'i');
        const m = tagStr.match(re);
        return m ? decodeXmlEntities(m[1]) : '';
    }

    function resolveMpdUrl(baseUrl, relPath) {
        if (!relPath) return '';
        if (/^https?:\/\//i.test(relPath)) return relPath;
        if (!baseUrl) return relPath;
        const cleaned = relPath.replace(/^\/+/, '');
        if (baseUrl.includes('?')) {
            const sqMatch = cleaned.match(/^sq\/(\d+)/);
            if (sqMatch) {
                return `${baseUrl}&sq=${sqMatch[1]}`;
            }
        }
        if (baseUrl.endsWith('/')) return baseUrl + cleaned;
        return `${baseUrl}/${cleaned}`;
    }

    function parseLiveDashMpd(xmlText) {
        if (!xmlText || typeof xmlText !== 'string') return null;
        const MS = pageWin.MediaSource || window.MediaSource;
        const videoTracks = [];
        const audioTracks = [];

        const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
        let adaptMatch;
        while ((adaptMatch = adaptRe.exec(xmlText)) !== null) {
            const adaptAttrs = adaptMatch[1];
            const adaptBody = adaptMatch[2];
            const adaptMime = readXmlAttr(adaptAttrs, 'mimeType');
            const adaptSegListMatch = adaptBody.match(/<SegmentList\b([^>]*)>([\s\S]*?)<\/SegmentList>/i);
            const adaptSegTmplMatch = adaptBody.match(/<SegmentTemplate\b([^>]*)>([\s\S]*?)<\/SegmentTemplate>/i);

            const repRe = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
            let repMatch;
            while ((repMatch = repRe.exec(adaptBody)) !== null) {
                const repAttrs = repMatch[1];
                const repBody = repMatch[2];
                const mimeBase = readXmlAttr(repAttrs, 'mimeType') || adaptMime;
                const codecs = readXmlAttr(repAttrs, 'codecs');
                if (!mimeBase || (!mimeBase.startsWith('video/mp4') && !mimeBase.startsWith('audio/mp4'))) {
                    continue;
                }
                const fullMime = codecs ? `${mimeBase}; codecs="${codecs}"` : mimeBase;
                if (MS?.isTypeSupported && !MS.isTypeSupported(fullMime)) continue;

                const id = readXmlAttr(repAttrs, 'id');
                const height = parseInt(readXmlAttr(repAttrs, 'height') || '0', 10) || 0;
                const fps = parseFloat(readXmlAttr(repAttrs, 'frameRate') || '30') || 30;
                const bandwidth = parseInt(readXmlAttr(repAttrs, 'bandwidth') || '0', 10) || 0;
                const baseUrlMatch = repBody.match(/<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i);
                const baseUrl = baseUrlMatch ? decodeXmlEntities(baseUrlMatch[1].trim()) : '';

                const segListMatch =
                    repBody.match(/<SegmentList\b([^>]*)>([\s\S]*?)<\/SegmentList>/i) || adaptSegListMatch;
                const segTmplMatch =
                    repBody.match(/<SegmentTemplate\b([^>]*)>([\s\S]*?)<\/SegmentTemplate>/i) || adaptSegTmplMatch;

                let initUrl = '';
                let segments = [];
                let avgSegDurSec = 2;

                if (segListMatch) {
                    const slAttrs = segListMatch[1];
                    const slBody = segListMatch[2];
                    const slDur = parseFloat(readXmlAttr(slAttrs, 'duration') || '0');
                    const slTimescale = parseFloat(readXmlAttr(slAttrs, 'timescale') || '1000') || 1000;
                    if (slDur > 0) avgSegDurSec = slDur / slTimescale;

                    const initMatch = slBody.match(/<Initialization\b([^>]*)\/?>/i);
                    if (initMatch) {
                        const srcAttr = readXmlAttr(initMatch[1], 'sourceURL');
                        if (srcAttr) initUrl = resolveMpdUrl(baseUrl, srcAttr);
                    }

                    const segUrlRe = /<SegmentURL\b([^>]*)\/?>/gi;
                    let sm;
                    while ((sm = segUrlRe.exec(slBody)) !== null) {
                        const mediaAttr = readXmlAttr(sm[1], 'media');
                        if (!mediaAttr) continue;
                        const seqMatch = mediaAttr.match(/(?:^|\/)sq\/(\d+)/);
                        const durMatch = mediaAttr.match(/(?:^|\/)dur\/([0-9.]+)/);
                        if (durMatch) avgSegDurSec = parseFloat(durMatch[1]) || avgSegDurSec;
                        segments.push({
                            seq: seqMatch ? parseInt(seqMatch[1], 10) : segments.length + 1,
                            url: resolveMpdUrl(baseUrl, mediaAttr),
                        });
                    }
                } else if (segTmplMatch) {
                    const stAttrs = segTmplMatch[1];
                    const stBody = segTmplMatch[2];
                    const initTmpl = readXmlAttr(stAttrs, 'initialization');
                    const mediaTmpl = readXmlAttr(stAttrs, 'media');
                    const startNum = parseInt(readXmlAttr(stAttrs, 'startNumber') || '0', 10) || 0;
                    const timescale = parseFloat(readXmlAttr(stAttrs, 'timescale') || '1000') || 1000;

                    if (initTmpl) {
                        initUrl = resolveMpdUrl(baseUrl, initTmpl.replace(/\$RepresentationID\$/g, id));
                    }

                    const sRe = /<S\b([^>]*)\/?>/gi;
                    let seq = startNum;
                    let sm;
                    while ((sm = sRe.exec(stBody)) !== null) {
                        const d = parseFloat(readXmlAttr(sm[1], 'd') || '0');
                        const r = parseInt(readXmlAttr(sm[1], 'r') || '0', 10) || 0;
                        if (d > 0) avgSegDurSec = d / timescale;
                        const count = Math.max(1, r + 1);
                        for (let k = 0; k < count; k++) {
                            if (mediaTmpl) {
                                const rel = mediaTmpl
                                    .replace(/\$RepresentationID\$/g, id)
                                    .replace(/\$Number\$/g, String(seq));
                                segments.push({ seq, url: resolveMpdUrl(baseUrl, rel) });
                            }
                            seq += 1;
                        }
                    }
                }

                if (segments.length === 0) continue;

                const track = {
                    id,
                    mimeType: fullMime,
                    codecs,
                    height,
                    fps,
                    bandwidth,
                    baseUrl,
                    initUrl,
                    segments,
                    avgSegDurSec: Math.max(0.5, Math.min(12, avgSegDurSec || 2)),
                };

                if (mimeBase.startsWith('video/')) videoTracks.push(track);
                else audioTracks.push(track);
            }
        }

        if (videoTracks.length === 0 || audioTracks.length === 0) return null;

        videoTracks.sort((a, b) => {
            const score = (t) => {
                const isAvc1 = t.codecs.includes('avc1') ? 50000 : 0;
                const fpsBonus = t.fps <= 30 ? 10000 : 0;
                const res = t.height === 480 ? 8000 : t.height === 720 ? 7500 : t.height === 360 ? 6000 : t.height <= 1080 ? 4000 : 500;
                return isAvc1 + fpsBonus + res;
            };
            return score(b) - score(a);
        });
        audioTracks.sort((a, b) => b.bandwidth - a.bandwidth);

        return {
            videoTrack: videoTracks[0],
            audioTrack: audioTracks[0],
            allVideos: videoTracks,
            allAudios: audioTracks,
        };
    }

    async function mountLiveDashMseSession(
        videoId,
        initialMpdUrl,
        initialUa,
        liveOffsetSec,
        sessionToken,
        prewarmData = null,
        initialProfileIndex = 0
    ) {
        clearStageChildren();

        const MS = pageWin.MediaSource || window.MediaSource;
        const URLApi = pageWin.URL || window.URL;
        const mediaSource = new MS();
        const objectUrl = URLApi.createObjectURL(mediaSource);
        let closed = false;

        const vid = el('video', {
            id: 'yt-ad-ip-mse-video',
            playsinline: 'true',
            autoplay: 'true',
            src: objectUrl,
        });
        ui.stage.appendChild(vid);
        state.previewVideoEl = vid;

        state.activeMseCleanup = () => {
            closed = true;
            // 広告終了直後に同期 endOfStream()/revokeObjectURL() を呼ぶと Chromium メディアスレッドが詰まるため非同期解放
            setTimeout(() => {
                try {
                    URLApi.revokeObjectURL(objectUrl);
                } catch (_) {}
            }, 1500);
        };

        try {
            await new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error('live sourceopen timeout')), 2500);
                if (mediaSource.readyState === 'open') {
                    clearTimeout(t);
                    resolve();
                    return;
                }
                mediaSource.addEventListener(
                    'sourceopen',
                    () => {
                        clearTimeout(t);
                        resolve();
                    },
                    { once: true }
                );
            });

            if (closed || sessionToken !== state.activeSessionToken) return false;

            let currentMpdUrl = initialMpdUrl;
            let currentUa = initialUa;

            const prewarmLive = prewarmData?.liveMpdPromise ? await prewarmData.liveMpdPromise.catch(() => null) : null;
            const xml0 =
                prewarmLive?.xml && Date.now() - (prewarmLive.fetchedAt || 0) < 8000
                    ? prewarmLive.xml
                    : await httpGetText(currentMpdUrl, currentUa);
            if (closed || sessionToken !== state.activeSessionToken) return false;

            let parsed = parseLiveDashMpd(xml0);
            if (!parsed) {
                addDiag('live-mpd-parse-fail');
                return false;
            }

            let vTrack = parsed.videoTrack;
            let aTrack = parsed.audioTrack;

            const videoSb = mediaSource.addSourceBuffer(vTrack.mimeType);
            const audioSb = mediaSource.addSourceBuffer(aTrack.mimeType);

            // Init セグメント (sq/0 等) が存在する場合は先に投入
            const initTasks = [];
            if (vTrack.initUrl) {
                initTasks.push(
                    httpGetByteRange(vTrack.initUrl, null, null, currentUa).then((buf) =>
                        appendToSourceBuffer(videoSb, buf)
                    )
                );
            }
            if (aTrack.initUrl) {
                initTasks.push(
                    httpGetByteRange(aTrack.initUrl, null, null, currentUa).then((buf) =>
                        appendToSourceBuffer(audioSb, buf)
                    )
                );
            }
            if (initTasks.length > 0) {
                await Promise.all(initTasks);
            }

            if (closed || sessionToken !== state.activeSessionToken) return false;

            // ライブ先端から 2 セグメント手前（1秒チャンク配信なら 3 セグメント）から開始し、復帰時の遅延差を最小化
            const vSegs = vTrack.segments;
            const aSegs = aTrack.segments;
            const targetBack = vTrack.avgSegDurSec <= 1.2 ? 3 : 2;
            const defaultBack = Math.min(targetBack, Math.max(2, vSegs.length - 1));
            const backSegs =
                liveOffsetSec > 18
                    ? Math.min(vSegs.length - 2, Math.max(defaultBack, Math.round(liveOffsetSec / vTrack.avgSegDurSec)))
                    : defaultBack;
            const startIdxV = Math.max(0, vSegs.length - Math.max(2, backSegs));
            const targetSeq = vSegs[startIdxV].seq;
            const matchedAIdx = aSegs.findIndex((s) => s.seq >= targetSeq);
            const startIdxA = Math.max(
                0,
                matchedAIdx !== -1 ? matchedAIdx : aSegs.length - Math.max(2, defaultBack)
            );

            // 利用可能な最新先端セグメントまでを一括取得して即座に再生開始
            const initCount = Math.min(3, Math.max(2, vSegs.length - startIdxV));
            const vInitSegs = vSegs.slice(startIdxV, Math.min(vSegs.length, startIdxV + initCount));
            const aInitSegs = aSegs.slice(startIdxA, Math.min(aSegs.length, startIdxA + initCount));

            let lastVSeq = vInitSegs[vInitSegs.length - 1].seq;
            let lastASeq = aInitSegs[aInitSegs.length - 1].seq;

            const vBufs = await Promise.all(
                vInitSegs.map((s) => httpGetByteRange(s.url, null, null, currentUa))
            );
            const aBufs = await Promise.all(
                aInitSegs.map((s) => httpGetByteRange(s.url, null, null, currentUa))
            );

            if (closed || sessionToken !== state.activeSessionToken) return false;

            for (const b of vBufs) {
                if (b && b.byteLength >= 128) await appendToSourceBuffer(videoSb, b);
            }
            for (const b of aBufs) {
                if (b && b.byteLength >= 128) await appendToSourceBuffer(audioSb, b);
            }

            // ライブ配信は配信開始からの経過秒(例: 10800s)がタイムスタンプになるため buffered.start(0) へ即シーク
            let liveStartPos = 0;
            if (videoSb.buffered.length > 0 && audioSb.buffered.length > 0) {
                liveStartPos = Math.max(videoSb.buffered.start(0), audioSb.buffered.start(0)) + 0.05;
            } else if (videoSb.buffered.length > 0) {
                liveStartPos = videoSb.buffered.start(0) + 0.05;
            }
            vid.currentTime = liveStartPos;
            applySavedAudioAndSpeedToPreview();
            hidePosterWhenVideoPaints(vid, sessionToken);
            vid.play().catch(() => {});

            // ライブセグメント URL の自動解決・MPD 更新・403 リフレッシュ
            const vSegMap = new Map(vSegs.map((s) => [s.seq, s.url]));
            const aSegMap = new Map(aSegs.map((s) => [s.seq, s.url]));
            let lastMpdRefreshMs = Date.now();
            let liveProfileIndex = initialProfileIndex;
            let activeRefresh = null;
            let vMissCount = 0;
            let aMissCount = 0;

            const refreshLiveManifest = async (forceNewPlayerToken = false) => {
                if (activeRefresh) return activeRefresh;
                activeRefresh = (async () => {
                    if (forceNewPlayerToken) {
                        liveProfileIndex = (liveProfileIndex + 1) % STREAM_PROFILE_COUNT;
                        log(`Refreshing live DASH manifest with client #${liveProfileIndex}`);
                        const fresh = await fetchVrOrAndroidStreams(videoId, sessionToken, liveProfileIndex);
                        if (fresh?.dashManifestUrl) {
                            currentMpdUrl = fresh.dashManifestUrl;
                            if (fresh.userAgent) currentUa = fresh.userAgent;
                            liveProfileIndex = fresh.profileIndex;
                        }
                        vSegMap.clear();
                        aSegMap.clear();
                    }
                    const xml = await httpGetText(currentMpdUrl, currentUa);
                    const nextParsed = parseLiveDashMpd(xml);
                    if (!nextParsed) return false;
                    const matchedV = nextParsed.allVideos.find((t) => t.id === vTrack.id) || nextParsed.videoTrack;
                    const matchedA = nextParsed.allAudios.find((t) => t.id === aTrack.id) || nextParsed.audioTrack;
                    vTrack = matchedV;
                    aTrack = matchedA;
                    for (const s of vTrack.segments) vSegMap.set(s.seq, s.url);
                    for (const s of aTrack.segments) aSegMap.set(s.seq, s.url);
                    lastMpdRefreshMs = Date.now();
                    return true;
                })().finally(() => {
                    activeRefresh = null;
                });
                return activeRefresh;
            };

            const buildNextSeqUrl = (track, segMap, seq) => {
                if (segMap.has(seq)) return segMap.get(seq);
                if (track.baseUrl) return resolveMpdUrl(track.baseUrl, `sq/${seq}`);
                return null;
            };

            const fetchLiveSegment = async (isVideo, seq) => {
                const track = isVideo ? vTrack : aTrack;
                const map = isVideo ? vSegMap : aSegMap;
                // 既知の MPD に無い先端セグメントへ到達したら、推測 URL を叩く前に MPD を最新化（1.5秒間隔）
                if (!map.has(seq) && Date.now() - lastMpdRefreshMs > 1500) {
                    await refreshLiveManifest(false).catch(() => {});
                }
                let url = buildNextSeqUrl(isVideo ? vTrack : aTrack, map, seq);
                if (!url) return null;

                try {
                    const buf = await httpGetByteRange(url, null, null, currentUa, 0);
                    // YouTube Live の未生成セグメントは 0バイト / 極小ヘッダのみの HTTP 200 を返す場合があるため弾く
                    if (!buf || buf.byteLength < 128) return null;
                    return buf;
                } catch (err) {
                    if (err && (err.status === 403 || err.isTimeout) && !closed && sessionToken === state.activeSessionToken) {
                        const ok = await refreshLiveManifest(true);
                        if (ok && !closed) {
                            const freshUrl = buildNextSeqUrl(isVideo ? vTrack : aTrack, map, seq);
                            if (freshUrl) {
                                const buf = await httpGetByteRange(freshUrl, null, null, currentUa, 0);
                                return buf && buf.byteLength >= 128 ? buf : null;
                            }
                        }
                    }
                    if (err && (err.status === 404 || err.status === 204 || err.status === 410)) {
                        // まだサーバー側で生成途中のライブ先端セグメント、または期限切れセグメント
                        return null;
                    }
                    throw err;
                }
            };

            const findNextLiveBufferedStart = (buffered, cur) => {
                if (!buffered || buffered.length === 0) return null;
                for (let i = 0; i < buffered.length; i++) {
                    const s = buffered.start(i);
                    const e = buffered.end(i);
                    if (s > cur + 0.02 && e > s + 0.1) return s;
                }
                return null;
            };

            const tryJumpLiveGap = (allowLargeGap = false) => {
                if (closed || state.userPausedPreview || vid.ended) return false;
                const cur = vid.currentTime;
                let vJump = findNextMicroGapJumpTarget(videoSb.buffered, cur);
                let aJump = findNextMicroGapJumpTarget(audioSb.buffered, cur);
                if (allowLargeGap && vJump === null && aJump === null) {
                    vJump = findNextLiveBufferedStart(videoSb.buffered, cur);
                    aJump = findNextLiveBufferedStart(audioSb.buffered, cur);
                }
                const jumpTo =
                    vJump !== null && aJump !== null
                        ? Math.max(vJump, aJump)
                        : vJump !== null
                          ? vJump
                          : aJump;
                if (jumpTo !== null && jumpTo > cur) {
                    vid.currentTime = jumpTo + 0.04;
                    vid.play().catch(() => {});
                    return true;
                }
                return false;
            };

            vid.addEventListener('waiting', () => tryJumpLiveGap(false));
            vid.addEventListener('stalled', () => tryJumpLiveGap(false));

            let lastProg = liveStartPos;
            let stallTicks = 0;

            (async function livePumpLoop() {
                while (!closed && sessionToken === state.activeSessionToken && mediaSource.readyState === 'open') {
                    try {
                        let cur = vid.currentTime;

                        // バッファ先頭より手前に取り残された場合（古いバッファ破棄直後や初期化ズレ）は即座に先頭へ補正
                        if (videoSb.buffered.length > 0 && cur < videoSb.buffered.start(0) - 0.5) {
                            const safeStart = Math.max(
                                videoSb.buffered.start(0),
                                audioSb.buffered.length > 0 ? audioSb.buffered.start(0) : 0
                            ) + 0.05;
                            vid.currentTime = safeStart;
                            cur = safeStart;
                            lastProg = safeStart;
                            stallTicks = 0;
                        }

                        if (!state.userPausedPreview && vid.paused && !vid.ended && vid.readyState >= 2) {
                            vid.play().catch(() => {});
                        }

                        if (!state.userPausedPreview && !vid.paused) {
                            if (Math.abs(cur - lastProg) < 0.015) {
                                stallTicks += 1;
                                if (stallTicks >= 2 && tryJumpLiveGap(stallTicks >= 3)) {
                                    stallTicks = 0;
                                    lastProg = vid.currentTime;
                                }
                            } else {
                                lastProg = cur;
                                stallTicks = 0;
                            }
                        }

                        // 定期的に MPD を更新
                        if (Date.now() - lastMpdRefreshMs > 4500) {
                            await refreshLiveManifest(false).catch(() => {});
                        }

                        // 古いライブバッファを 25 秒前で解放
                        if (cur > 35) {
                            if (!videoSb.updating && videoSb.buffered.length > 0 && videoSb.buffered.start(0) < cur - 28) {
                                await removeFromSourceBuffer(videoSb, 0, cur - 22);
                            }
                            if (!audioSb.updating && audioSb.buffered.length > 0 && audioSb.buffered.start(0) < cur - 28) {
                                await removeFromSourceBuffer(audioSb, 0, cur - 22);
                            }
                        }

                        const vEnd = getContiguousBufferedEnd(videoSb.buffered, cur);
                        const aEnd = getContiguousBufferedEnd(audioSb.buffered, cur);
                        const needV = (vEnd === null || vEnd - cur < 10) && !videoSb.updating;
                        const needA = (aEnd === null || aEnd - cur < 10) && !audioSb.updating;

                        const tasks = [];
                        if (needV) {
                            const nextSeq = lastVSeq + 1;
                            tasks.push(
                                fetchLiveSegment(true, nextSeq).then(async (buf) => {
                                    if (buf && !closed && sessionToken === state.activeSessionToken && !videoSb.updating) {
                                        await appendToSourceBuffer(videoSb, buf);
                                        lastVSeq = nextSeq;
                                        vMissCount = 0;
                                    } else if (!buf) {
                                        vMissCount += 1;
                                        // 欠損セグメントで永遠に足踏みしないよう、MPD上の最新範囲が先に進んでいれば追従
                                        const latestV = vTrack.segments[vTrack.segments.length - 1];
                                        if (vMissCount >= 3 && latestV && latestV.seq > nextSeq) {
                                            lastVSeq = Math.max(nextSeq, latestV.seq - 2);
                                            vMissCount = 0;
                                        }
                                    }
                                })
                            );
                        }
                        if (needA) {
                            const nextSeq = lastASeq + 1;
                            tasks.push(
                                fetchLiveSegment(false, nextSeq).then(async (buf) => {
                                    if (buf && !closed && sessionToken === state.activeSessionToken && !audioSb.updating) {
                                        await appendToSourceBuffer(audioSb, buf);
                                        lastASeq = nextSeq;
                                        aMissCount = 0;
                                    } else if (!buf) {
                                        aMissCount += 1;
                                        const latestA = aTrack.segments[aTrack.segments.length - 1];
                                        if (aMissCount >= 3 && latestA && latestA.seq > nextSeq) {
                                            lastASeq = Math.max(nextSeq, latestA.seq - 2);
                                            aMissCount = 0;
                                        }
                                    }
                                })
                            );
                        }

                        if (tasks.length > 0) {
                            await Promise.all(tasks);
                        }
                    } catch (err) {
                        if (err && err.name === 'QuotaExceededError') {
                            const curT = vid.currentTime || 0;
                            await removeFromSourceBuffer(videoSb, 0, Math.max(0, curT - 8));
                            await removeFromSourceBuffer(audioSb, 0, Math.max(0, curT - 8));
                        }
                        log('Live MSE pump warning:', err);
                    }
                    await sleep(450);
                }
            })();

            return true;
        } catch (err) {
            addDiag(`live-mse-err:${err?.message || 'fail'}`);
            clearStageChildren();
            return false;
        }
    }

    function showGateNotice() {
        if (!ui) return;
        ui.endedMainText.textContent = tr('続きを読み込んでいます。広告が先に終わった場合は、そのまま続きから再生します', 'Loading the rest of the video. If the ad ends first, playback resumes from here');
        ui.diagText.textContent = `v${SCRIPT_VERSION} ${state.diagLog.slice(-4).join(' / ')}`;
        ui.endedMsg.classList.add('visible', 'gate-notice');
    }

    function hideGateNotice() {
        ui?.endedMsg.classList.remove('visible', 'gate-notice');
    }

    async function mountMseDashSession(
        videoId,
        videoFmt,
        audioFmt,
        userAgent,
        startSeconds,
        sessionToken,
        prewarmData = null,
        initialProfileIndex = 0
    ) {
        clearStageChildren();

        const MS = pageWin.MediaSource || window.MediaSource;
        const URLApi = pageWin.URL || window.URL;
        const mediaSource = new MS();
        const objectUrl = URLApi.createObjectURL(mediaSource);
        let closed = false;
        let watchdogTimer = null;
        // 全プロファイルが 403 を返した最初の位置（秒）。null なら制限なし。
        // 映像と音声では拒否される位置が異なるため別々に持つ
        const videoGate = { startSec: null, retryAt: 0 };
        const audioGate = { startSec: null, retryAt: 0 };
        const isAnyGated = () => videoGate.startSec !== null || audioGate.startSec !== null;

        const vid = el('video', {
            id: 'yt-ad-ip-mse-video',
            playsinline: 'true',
            autoplay: 'true',
            src: objectUrl,
        });
        ui.stage.appendChild(vid);
        state.previewVideoEl = vid;

        state.activeMseCleanup = () => {
            closed = true;
            if (watchdogTimer) {
                clearInterval(watchdogTimer);
                watchdogTimer = null;
            }
            setTimeout(() => {
                try {
                    URLApi.revokeObjectURL(objectUrl);
                } catch (_) {}
            }, 1500);
        };

        try {
            // MediaSource の sourceopen と事前プリウォームヘッダを並列待機して起動ロスを排除
            const sourceOpenPromise = new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error('sourceopen timeout')), 2500);
                if (mediaSource.readyState === 'open') {
                    clearTimeout(t);
                    resolve();
                    return;
                }
                mediaSource.addEventListener(
                    'sourceopen',
                    () => {
                        clearTimeout(t);
                        resolve();
                    },
                    { once: true }
                );
            });

            const [, prewarmHdr] = await Promise.all([
                sourceOpenPromise,
                prewarmData?.headersPromise ? prewarmData.headersPromise.catch(() => null) : Promise.resolve(null),
            ]);

            if (closed || sessionToken !== state.activeSessionToken) return false;

            const vInitEnd = Number(videoFmt.initRange.end);
            const vIndexStart = Number(videoFmt.indexRange.start);
            const vIndexEnd = Number(videoFmt.indexRange.end);

            const aInitEnd = Number(audioFmt.initRange.end);
            const aIndexStart = Number(audioFmt.indexRange.start);
            const aIndexEnd = Number(audioFmt.indexRange.end);

            // 映像・音声の init + sidx ヘッダ (事前プリウォーム済みなら 0ms 再利用)
            const hasPrewarmHeaders = Boolean(
                prewarmHdr?.vHeaderBuf && prewarmHdr?.aHeaderBuf && prewarmHdr?.vSidx && prewarmHdr?.aSidx
            );
            const [vHeaderBuf, aHeaderBuf] = hasPrewarmHeaders
                ? [prewarmHdr.vHeaderBuf, prewarmHdr.aHeaderBuf]
                : await Promise.all([
                      httpGetByteRange(videoFmt.url, 0, vIndexEnd, userAgent),
                      httpGetByteRange(audioFmt.url, 0, aIndexEnd, userAgent),
                  ]);

            if (closed || sessionToken !== state.activeSessionToken) return false;

            const vSidx = hasPrewarmHeaders ? prewarmHdr.vSidx : parseMp4Sidx(vHeaderBuf, vIndexStart, vIndexEnd);
            const aSidx = hasPrewarmHeaders ? prewarmHdr.aSidx : parseMp4Sidx(aHeaderBuf, aIndexStart, aIndexEnd);
            if (!vSidx || !aSidx) {
                addDiag('sidx-parse-fail');
                return false;
            }

            if (Number.isFinite(vSidx.totalDurationSec) && vSidx.totalDurationSec > 0) {
                try {
                    mediaSource.duration = vSidx.totalDurationSec;
                } catch (_) {}
            }

            const videoSb = mediaSource.addSourceBuffer(videoFmt.mimeType);
            const audioSb = mediaSource.addSourceBuffer(audioFmt.mimeType);

            await Promise.all([
                appendToSourceBuffer(videoSb, vHeaderBuf.slice(0, vInitEnd + 1)),
                appendToSourceBuffer(audioSb, aHeaderBuf.slice(0, aInitEnd + 1)),
            ]);

            if (closed || sessionToken !== state.activeSessionToken) return false;

            const clampedStart = Math.max(
                0,
                Math.min(startSeconds, Math.max(0, vSidx.totalDurationSec - 0.5))
            );

            // 初回再生用のチャンク（開始位置から映像4セグメント＝約20秒・音声3セグメント＝約30秒）を並列取得
            let vNextIdx = findSegmentIndexAtTime(vSidx.segments, clampedStart);
            let aNextIdx = findSegmentIndexAtTime(aSidx.segments, clampedStart);
            let seekEpoch = 0;

            let currentVideoUrl = videoFmt.url;
            let currentAudioUrl = audioFmt.url;
            let currentUa = userAgent;
            let profileIndex = initialProfileIndex;
            let activeRefreshPromise = null;
            let lastSoftRefreshAt = 0;

            // 別プロファイルへ切り替えて同じ itag の URL を取り直す
            const rotateStreamUrls = () => {
                if (activeRefreshPromise) return activeRefreshPromise;
                activeRefreshPromise = (async () => {
                    const requested = (profileIndex + 1) % STREAM_PROFILE_COUNT;
                    log(`Rotating stream client: #${profileIndex} -> #${requested}`);
                    profileIndex = requested;
                    const fresh = await fetchVrOrAndroidStreams(videoId, sessionToken, requested);
                    if (!fresh || !fresh.adaptiveFormats) return false;
                    profileIndex = fresh.profileIndex;
                    // バイト位置は sidx に依存するため、映像・音声とも同じファイルが揃う場合だけ差し替える
                    const sameFile = (f, orig) =>
                        f.itag === orig.itag &&
                        f.contentLength === orig.contentLength &&
                        (f.audioTrack?.id || '') === (orig.audioTrack?.id || '');
                    const newVid = fresh.adaptiveFormats.find((f) => sameFile(f, videoFmt));
                    const newAud = fresh.adaptiveFormats.find((f) => sameFile(f, audioFmt));
                    if (!newVid || !newAud) return false;
                    currentVideoUrl = newVid.url;
                    currentAudioUrl = newAud.url;
                    currentUa = fresh.userAgent;
                    return true;
                })().finally(() => {
                    activeRefreshPromise = null;
                });
                return activeRefreshPromise;
            };

            // 停滞時の保険。位置制限が原因のときは切り替えても直らないので実行しない
            const softRotateOnStall = () => {
                const now = Date.now();
                if (isAnyGated() || activeRefreshPromise || now - lastSoftRefreshAt < 10000) return;
                lastSoftRefreshAt = now;
                rotateStreamUrls().catch(() => {});
            };

            let playbackStarted = false;
            // 映像が途切れる前に、本体と同じ公式プレイヤーへ引き継ぐ準備を始める
            const startHandover = () => {
                if (!playbackStarted || closed || state.previewVideoEl !== vid) return;
                runOfficialPlayerHandover(videoId, vid, vid.currentTime, sessionToken);
            };

            // 1分の制限がかかる動画かを再生開始直後に調べ、準備の時間を最大限確保する
            const probeGate = async () => {
                const PROBE_SEC = 75;
                if (vSidx.totalDurationSec < PROBE_SEC || vid.currentTime > PROBE_SEC) return;
                const { startByte } = vSidx.segments[findSegmentIndexAtTime(vSidx.segments, PROBE_SEC)];
                try {
                    await httpGetByteRange(currentVideoUrl, startByte, startByte + 1023, currentUa, 0);
                } catch (err) {
                    addDiag(`probe:${err?.status || err?.message}`);
                    startHandover();
                }
            };
            const isGatedAt = (gate, sec) =>
                gate.startSec !== null && sec >= gate.startSec && Date.now() < gate.retryAt;

            const fetchBatch = async (isVideo, segments, fromIdx, count) => {
                if (fromIdx >= segments.length) return { buf: null, nextIdx: fromIdx };
                const toIdx = Math.min(segments.length - 1, fromIdx + count - 1);
                const startByte = segments[fromIdx].startByte;
                const endByte = segments[toIdx].endByte;
                const startSec = segments[fromIdx].startSec;
                const getUrl = () => (isVideo ? currentVideoUrl : currentAudioUrl);
                const gate = isVideo ? videoGate : audioGate;

                // 再生開始前に拒否された場合は、一巡を待たずすぐ公式プレイヤーへ切り替える
                const maxAttempts = playbackStarted ? STREAM_PROFILE_COUNT : 1;
                let lastErr = null;
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                    if (closed || sessionToken !== state.activeSessionToken) {
                        return { buf: null, nextIdx: fromIdx };
                    }
                    const usedUrl = getUrl();
                    try {
                        const buf = await httpGetByteRange(usedUrl, startByte, endByte, currentUa);
                        if (gate.startSec !== null && startSec >= gate.startSec) gate.startSec = null;
                        return { buf, nextIdx: toIdx + 1 };
                    } catch (err) {
                        lastErr = err;
                        if (!err || (err.status !== 403 && !err.isTimeout)) throw err;
                        // もう一方のトラックが先に URL を差し替えていれば、それで再試行する
                        if (attempt + 1 < maxAttempts && getUrl() === usedUrl) await rotateStreamUrls();
                    }
                }
                if (lastErr?.status === 403) {
                    // YouTube は動画により約60秒以降の取得を拒否する。URL を取り直しても直らないため、
                    // 連続再取得をやめて間隔を空けて再確認する
                    if (gate.startSec === null || startSec < gate.startSec) {
                        gate.startSec = startSec;
                        log(`${isVideo ? 'Video' : 'Audio'} refused from ${formatTime(startSec)}`);
                    }
                    gate.retryAt = Date.now() + 15000;
                    startHandover();
                }
                throw lastErr || new Error('MSE batch failed');
            };

            // 最速起動: 先頭1セグメントのみ即投入してすぐ再生開始（プリウォーム済みならネットワーク待ち 0ms!）
            // 残りのバッファは直後の pumpLoop がバックグラウンドで自動先読みする
            const prewarmSeg0 =
                vNextIdx === 0 && aNextIdx === 0 && prewarmData?.seg0Promise
                    ? await prewarmData.seg0Promise.catch(() => null)
                    : null;
            const usePrewarmV0 = vNextIdx === 0 && Boolean(prewarmSeg0?.vSeg0Buf);
            const usePrewarmA0 = aNextIdx === 0 && Boolean(prewarmSeg0?.aSeg0Buf);

            const [vBatch0, aBatch0] = await Promise.all([
                usePrewarmV0
                    ? Promise.resolve({ buf: prewarmSeg0.vSeg0Buf, nextIdx: 1 })
                    : fetchBatch(true, vSidx.segments, vNextIdx, 1),
                usePrewarmA0
                    ? Promise.resolve({ buf: prewarmSeg0.aSeg0Buf, nextIdx: 1 })
                    : fetchBatch(false, aSidx.segments, aNextIdx, 1),
            ]);

            if (closed || sessionToken !== state.activeSessionToken) return false;

            if (vBatch0.buf) {
                await appendToSourceBuffer(videoSb, vBatch0.buf);
                vNextIdx = vBatch0.nextIdx;
            }
            if (aBatch0.buf) {
                await appendToSourceBuffer(audioSb, aBatch0.buf);
                aNextIdx = aBatch0.nextIdx;
            }

            // H.264 Bフレーム等の初期PTSオフセットによる t=0 ストールを防止
            let targetStart = clampedStart;
            if (videoSb.buffered.length > 0) {
                const vStart = videoSb.buffered.start(0);
                if (targetStart < vStart && vStart - targetStart < 1.5) {
                    targetStart = vStart + 0.01;
                }
            }
            if (audioSb.buffered.length > 0) {
                const aStart = audioSb.buffered.start(0);
                if (targetStart < aStart && aStart - targetStart < 1.5) {
                    targetStart = Math.max(targetStart, aStart + 0.01);
                }
            }

            playbackStarted = true;
            let internalGapSeek = true;
            vid.currentTime = targetStart;
            setTimeout(() => {
                internalGapSeek = false;
            }, 80);

            applySavedAudioAndSpeedToPreview();
            hidePosterWhenVideoPaints(vid, sessionToken);
            vid.play().catch(() => {});

            // ユーザーが明示的にシークバーを動かした時のみ、未バッファ位置へインデックスを再設定（通常再生中の逆戻りループ防止）
            vid.addEventListener('seeking', () => {
                if (internalGapSeek) return;
                const t = vid.currentTime;
                let jumped = false;
                if (getContiguousBufferedEnd(videoSb.buffered, t) === null) {
                    vNextIdx = findSegmentIndexAtTime(vSidx.segments, t);
                    jumped = true;
                }
                if (getContiguousBufferedEnd(audioSb.buffered, t) === null) {
                    aNextIdx = findSegmentIndexAtTime(aSidx.segments, t);
                    jumped = true;
                }
                if (jumped) seekEpoch += 1;
            });

            const findNextBufferedRangeAhead = (buffered, cur) => {
                if (!buffered || buffered.length === 0) return null;
                for (let i = 0; i < buffered.length; i++) {
                    const s = buffered.start(i);
                    const e = buffered.end(i);
                    if (s > cur + 0.02 && s - cur < 12 && e > s + 0.1) return s + 0.02;
                }
                return null;
            };

            const tryJumpMicroGap = (allowWideGap = false) => {
                if (closed || state.userPausedPreview || vid.ended) return false;
                const cur = vid.currentTime;
                let vJump = findNextMicroGapJumpTarget(videoSb.buffered, cur);
                let aJump = findNextMicroGapJumpTarget(audioSb.buffered, cur);
                if (allowWideGap && vJump === null && aJump === null) {
                    vJump = findNextBufferedRangeAhead(videoSb.buffered, cur);
                    aJump = findNextBufferedRangeAhead(audioSb.buffered, cur);
                }
                const jumpTo =
                    vJump !== null && aJump !== null
                        ? Math.max(vJump, aJump)
                        : vJump !== null
                          ? vJump
                          : aJump;
                if (jumpTo !== null && jumpTo > cur) {
                    log(`Jumping MSE micro-gap: ${cur.toFixed(3)}s -> ${jumpTo.toFixed(3)}s`);
                    internalGapSeek = true;
                    vid.currentTime = jumpTo;
                    setTimeout(() => {
                        internalGapSeek = false;
                    }, 80);
                    vid.play().catch(() => {});
                    return true;
                }
                return false;
            };

            vid.addEventListener('waiting', () => {
                tryJumpMicroGap();
            });
            vid.addEventListener('stalled', () => {
                tryJumpMicroGap();
            });

            // 映像・音声並列バッファポンプ ＋ 古いバッファ破棄 ＋ 独立ウォッチドッグ
            //   ※ pumpLoop がネットワーク待ち中でも、独立ウォッチドッグ(250ms)が
            //      35秒先回りURL更新・マイクロギャップ救出・一時停止復帰を止めずに実行し続ける
            let lastProgressTime = targetStart;
            let stalledTicks = 0;
            let videoDryTicks = 0;
            let wdLastTime = targetStart;
            let wdStalledTicks = 0;

            // 取得済みの範囲を再生し切ったら、最後のフレームを残したまま案内を出す（続きが取れれば自動で消える）
            let gateNoticeShown = false;
            const updateGateNotice = () => {
                const cur = vid.currentTime;
                const isDry = (gate, sb) => {
                    if (gate.startSec === null) return false;
                    const end = getContiguousBufferedEnd(sb.buffered, cur);
                    return end === null || end - cur < 0.3;
                };
                const exhausted = !vid.ended && (isDry(videoGate, videoSb) || isDry(audioGate, audioSb));
                if (exhausted === gateNoticeShown) return;
                gateNoticeShown = exhausted;
                if (exhausted) showGateNotice();
                else hideGateNotice();
            };

            watchdogTimer = setInterval(() => {
                if (closed || sessionToken !== state.activeSessionToken) {
                    if (watchdogTimer) {
                        clearInterval(watchdogTimer);
                        watchdogTimer = null;
                    }
                    return;
                }
                updateGateNotice();
                if (!state.userPausedPreview && vid.paused && !vid.ended && vid.readyState >= 2) {
                    vid.play().catch(() => {});
                }
                if (!state.userPausedPreview && !vid.paused && !vid.ended) {
                    const cur = vid.currentTime;
                    if (Math.abs(cur - wdLastTime) < 0.015) {
                        wdStalledTicks += 1;
                        if (wdStalledTicks >= 2 && tryJumpMicroGap(wdStalledTicks >= 4)) {
                            wdStalledTicks = 0;
                            wdLastTime = vid.currentTime;
                        } else if (wdStalledTicks === 8 || wdStalledTicks === 16) {
                            softRotateOnStall();
                        }
                    } else {
                        wdLastTime = cur;
                        wdStalledTicks = 0;
                    }
                }
            }, 250);
            // すぐ終わる短い広告では余計な通信をしない
            setTimeout(() => {
                if (!closed && sessionToken === state.activeSessionToken) probeGate();
            }, 3000);

            (async function pumpLoop() {
                while (!closed && sessionToken === state.activeSessionToken && mediaSource.readyState === 'open') {
                    const loopEpoch = seekEpoch;
                    try {
                        const cur = vid.currentTime;

                        // YouTube側のスクリプトやDOM移動で意図せずpauseされた場合は即座に再開
                        if (!state.userPausedPreview && vid.paused && !vid.ended && vid.readyState >= 2) {
                            vid.play().catch(() => {});
                        }

                        // 再生中にマイクロギャップや URL 失効で currentTime が停滞した場合は自動リカバリ
                        if (!state.userPausedPreview && !vid.paused && !vid.ended) {
                            if (Math.abs(cur - lastProgressTime) < 0.015) {
                                stalledTicks += 1;
                                if (stalledTicks >= 2 && tryJumpMicroGap(stalledTicks >= 4)) {
                                    stalledTicks = 0;
                                    lastProgressTime = vid.currentTime;
                                } else if (stalledTicks === 6) {
                                    // バッファ枯渇で 1.3 秒以上停止した場合はプロアクティブに URL を別プロファイルへローテーション更新
                                    softRotateOnStall();
                                }
                            } else {
                                lastProgressTime = cur;
                                stalledTicks = 0;
                            }
                        }

                        // メモリ上限(QuotaExceededError)防止のため、現在位置より25秒以上前の古いバッファを破棄
                        if (cur > 30) {
                            if (!videoSb.updating && videoSb.buffered.length > 0 && videoSb.buffered.start(0) < cur - 28) {
                                await removeFromSourceBuffer(videoSb, 0, cur - 22);
                            }
                            if (!audioSb.updating && audioSb.buffered.length > 0 && audioSb.buffered.start(0) < cur - 28) {
                                await removeFromSourceBuffer(audioSb, 0, cur - 22);
                            }
                        }

                        const vBufEnd = getContiguousBufferedEnd(videoSb.buffered, cur);
                        const aBufEnd = getContiguousBufferedEnd(audioSb.buffered, cur);

                        // 音声だけ再生継続して映像バッファが枯渇する「映像のみ固まる」現象を検知し即座に URL を別プロファイルへ切替
                        if (vNextIdx < vSidx.segments.length && (vBufEnd === null || vBufEnd - cur < 3.0)) {
                            videoDryTicks += 1;
                            if (videoDryTicks === 3) {
                                softRotateOnStall();
                            }
                        } else {
                            videoDryTicks = 0;
                        }

                        // もし現在位置に映像/音声バッファが抜けていれば（ギャップ・シークズレ等）該当セグメントを再取得
                        if (vBufEnd === null && !videoSb.updating) {
                            const curVIdx = findSegmentIndexAtTime(vSidx.segments, cur);
                            if (curVIdx < vNextIdx) vNextIdx = curVIdx;
                        }
                        if (aBufEnd === null && !audioSb.updating) {
                            const curAIdx = findSegmentIndexAtTime(aSidx.segments, cur);
                            if (curAIdx < aNextIdx) aNextIdx = curAIdx;
                        }

                        const vPlannedEnd =
                            vNextIdx > 0 && vNextIdx <= vSidx.segments.length
                                ? vSidx.segments[vNextIdx - 1].endSec
                                : cur;
                        const aPlannedEnd =
                            aNextIdx > 0 && aNextIdx <= aSidx.segments.length
                                ? aSidx.segments[aNextIdx - 1].endSec
                                : cur;

                        const vEffectiveEnd = vBufEnd !== null ? Math.max(vBufEnd, vPlannedEnd) : cur;
                        const aEffectiveEnd = aBufEnd !== null ? Math.max(aBufEnd, aPlannedEnd) : cur;

                        const needVideo =
                            vNextIdx < vSidx.segments.length &&
                            vEffectiveEnd - cur < CONFIG.MSE_BUFFER_AHEAD_SEC &&
                            !isGatedAt(videoGate, vSidx.segments[vNextIdx].startSec) &&
                            !videoSb.updating;
                        const needAudio =
                            aNextIdx < aSidx.segments.length &&
                            aEffectiveEnd - cur < CONFIG.MSE_BUFFER_AHEAD_SEC &&
                            !isGatedAt(audioGate, aSidx.segments[aNextIdx].startSec) &&
                            !audioSb.updating;

                        const tasks = [];
                        if (needVideo) {
                            const targetIdx = vNextIdx;
                            // 定常再生中は 2 セグメント（約10秒）ずつ軽量に取得し、1分前後の帯域制限でも詰まらせない
                            tasks.push(
                                fetchBatch(true, vSidx.segments, targetIdx, 2).then(async (batch) => {
                                    if (closed || sessionToken !== state.activeSessionToken || loopEpoch !== seekEpoch) {
                                        return;
                                    }
                                    if (batch.buf && !videoSb.updating) {
                                        await appendToSourceBuffer(videoSb, batch.buf);
                                        vNextIdx = batch.nextIdx;
                                    }
                                })
                            );
                        }
                        if (needAudio) {
                            const targetIdx = aNextIdx;
                            tasks.push(
                                fetchBatch(false, aSidx.segments, targetIdx, 2).then(async (batch) => {
                                    if (closed || sessionToken !== state.activeSessionToken || loopEpoch !== seekEpoch) {
                                        return;
                                    }
                                    if (batch.buf && !audioSb.updating) {
                                        await appendToSourceBuffer(audioSb, batch.buf);
                                        aNextIdx = batch.nextIdx;
                                    }
                                })
                            );
                        }

                        if (tasks.length > 0) {
                            const results = await Promise.allSettled(tasks);
                            for (const r of results) {
                                if (r.status === 'rejected') {
                                    if (r.reason && r.reason.name === 'QuotaExceededError') {
                                        const curT = vid.currentTime || 0;
                                        await removeFromSourceBuffer(videoSb, 0, Math.max(0, curT - 10));
                                        await removeFromSourceBuffer(audioSb, 0, Math.max(0, curT - 10));
                                    }
                                    log('MSE batch warning:', r.reason);
                                    // 403 以外の失敗でも、残りが少なければ引き継ぐ
                                    const left = (getContiguousBufferedEnd(vid.buffered, vid.currentTime) ?? 0) - vid.currentTime;
                                    if (r.reason?.name !== 'QuotaExceededError' && left < 15) startHandover();
                                }
                            }
                        }

                        // 動画の本当に末尾付近に到達した時のみ endOfStream を呼ぶ（早期呼び出しによるマイクロギャップ停止を防止）
                        if (
                            vNextIdx >= vSidx.segments.length &&
                            aNextIdx >= aSidx.segments.length &&
                            cur >= vSidx.totalDurationSec - 6 &&
                            !videoSb.updating &&
                            !audioSb.updating &&
                            mediaSource.readyState === 'open'
                        ) {
                            try {
                                mediaSource.endOfStream();
                            } catch (_) {}
                            break;
                        }
                    } catch (pumpErr) {
                        if (pumpErr && pumpErr.name === 'QuotaExceededError') {
                            const curT = vid.currentTime || 0;
                            await removeFromSourceBuffer(videoSb, 0, Math.max(0, curT - 10));
                            await removeFromSourceBuffer(audioSb, 0, Math.max(0, curT - 10));
                        }
                        log('MSE pump warning:', pumpErr);
                    }
                    await sleep(220);
                }
            })();

            return true;
        } catch (err) {
            addDiag(`mse-err:${err?.message || 'fail'}`);
            clearStageChildren();
            return isAnyGated() ? 'gated' : false;
        }
    }

    async function mountProgressiveStream(progFmt, userAgent, startSeconds, sessionToken) {
        try {
            clearStageChildren();
            let mediaSrc = progFmt.url;
            let blobCleanup = null;

            // Tampermonkey環境ではGM_xhrでBlob取得することでUser-Agent不一致の403を回避
            if (gmXhr) {
                const contentLen = Number(progFmt.contentLength || 0);
                if (contentLen > 60 * 1024 * 1024) {
                    addDiag('prog-too-large');
                    return false;
                }
                const buf = await httpGetByteRange(progFmt.url, null, null, userAgent);
                if (sessionToken !== state.activeSessionToken) return false;
                const URLApi = pageWin.URL || window.URL;
                const blob = new Blob([buf], { type: 'video/mp4' });
                mediaSrc = URLApi.createObjectURL(blob);
                blobCleanup = () => {
                    try {
                        URLApi.revokeObjectURL(mediaSrc);
                    } catch (_) {}
                };
            }

            const vid = el('video', {
                id: 'yt-ad-ip-direct-video',
                playsinline: 'true',
                autoplay: 'true',
                src: mediaSrc,
            });
            ui.stage.appendChild(vid);
            state.previewVideoEl = vid;
            state.activeMseCleanup = blobCleanup;

            const ready = await new Promise((resolve) => {
                const t = setTimeout(() => resolve(false), CONFIG.DIRECT_STREAM_TIMEOUT_MS);
                const ok = () => {
                    clearTimeout(t);
                    resolve(true);
                };
                const fail = () => {
                    clearTimeout(t);
                    resolve(false);
                };
                if (vid.readyState >= 2) {
                    clearTimeout(t);
                    resolve(true);
                    return;
                }
                vid.addEventListener('loadeddata', ok, { once: true });
                vid.addEventListener('canplay', ok, { once: true });
                vid.addEventListener('error', fail, { once: true });
            });

            if (!ready || sessionToken !== state.activeSessionToken) {
                clearStageChildren();
                return false;
            }

            if (startSeconds > 0.2) vid.currentTime = startSeconds;
            applySavedAudioAndSpeedToPreview();
            hidePosterWhenVideoPaints(vid, sessionToken);
            vid.play().catch(() => {});
            return true;
        } catch (err) {
            addDiag(`prog-err:${err?.message || 'fail'}`);
            clearStageChildren();
            return false;
        }
    }

    // =========================================================================
    // Polymer / DOM ユーティリティ
    // =========================================================================

    function insp(node) {
        if (!node) return null;
        return node.polymerController || node.inst || node;
    }

    function isDomNode(obj) {
        return Boolean(obj && typeof obj === 'object' && typeof obj.nodeType === 'number');
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function deepQuery(root, selector) {
        if (!root) return null;
        try {
            const direct = root.querySelector?.(selector);
            if (direct) return direct;
            if (root.shadowRoot) {
                const inShadow = root.shadowRoot.querySelector?.(selector);
                if (inShadow) return inShadow;
            }
            const children = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const child of children) {
                if (child.shadowRoot) {
                    const found = child.shadowRoot.querySelector?.(selector);
                    if (found) return found;
                }
            }
        } catch (_) {}
        return null;
    }

    function deepQueryAllMedia(root) {
        const medias = [];
        const visit = (node) => {
            if (!node) return;
            try {
                if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
                    medias.push(node);
                }
                if (node.querySelectorAll) {
                    node.querySelectorAll('video, audio').forEach((m) => medias.push(m));
                    node.querySelectorAll('*').forEach((c) => {
                        if (c.shadowRoot) visit(c.shadowRoot);
                    });
                }
                if (node.shadowRoot) visit(node.shadowRoot);
            } catch (_) {}
        };
        visit(root);
        return [...new Set(medias)];
    }

    function silenceAndDestroyPlayerTree(rootNode, apiPlayer, isBorrowedSingleton = false) {
        try {
            apiPlayer?.mute?.();
        } catch (_) {}
        try {
            apiPlayer?.pauseVideo?.();
        } catch (_) {}
        try {
            apiPlayer?.stopVideo?.();
        } catch (_) {}
        if (!isBorrowedSingleton) {
            try {
                apiPlayer?.clearVideo?.();
            } catch (_) {}
            try {
                apiPlayer?.destroy?.();
            } catch (_) {}
        }

        if (rootNode) {
            const medias = deepQueryAllMedia(rootNode);
            for (const m of medias) {
                try {
                    m.muted = true;
                    m.volume = 0;
                    m.pause();
                    if (!isBorrowedSingleton) {
                        m.removeAttribute('src');
                        m.srcObject = null;
                    }
                } catch (_) {}
            }
        }
    }

    function el(tag, attrs = {}, children = []) {
        const node = document.createElement(tag);
        let deferredSrc = null;
        for (const [k, v] of Object.entries(attrs)) {
            if (k === 'src') {
                deferredSrc = v;
                continue;
            }
            if (k === 'style' && typeof v === 'object') {
                Object.assign(node.style, v);
            } else if (k === 'className') {
                node.className = v;
            } else if (k === 'textContent') {
                node.textContent = v;
            } else if (k.startsWith('on') && typeof v === 'function') {
                node.addEventListener(k.slice(2).toLowerCase(), v);
            } else if (v !== undefined && v !== null) {
                node.setAttribute(k, String(v));
            }
        }
        if (deferredSrc !== null && deferredSrc !== undefined) {
            node.setAttribute('src', String(deferredSrc));
        }
        for (const child of children) {
            if (child) node.appendChild(child);
        }
        return node;
    }

    // YouTube の表示言語が日本語なら日本語、それ以外はすべて英語で表示する
    function isJapaneseUi() {
        const lang =
            pageWin.ytcfg?.get?.('HL') || document.documentElement?.lang || pageWin.navigator?.language || '';
        return /^ja\b/i.test(lang);
    }

    function tr(ja, en) {
        return isJapaneseUi() ? ja : en;
    }

    function formatTime(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '0:00';
        const total = Math.floor(sec);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    }

    function isWatchPage() {
        const p = pageWin.location.pathname;
        return p === '/watch' || /^\/live\/[A-Za-z0-9_-]{11}/.test(p);
    }

    function getUrlVideoId() {
        const p = pageWin.location.pathname;
        if (p === '/watch') {
            return new URLSearchParams(pageWin.location.search).get('v');
        }
        const liveMatch = p.match(/^\/live\/([A-Za-z0-9_-]{11})/);
        return liveMatch ? liveMatch[1] : null;
    }

    // ホーム等へ移動してもミニプレイヤーで再生が続くため、その動画も対象にする
    function isMiniplayerActive() {
        return Boolean(getMoviePlayer()?.classList.contains('ytp-player-minimized'));
    }

    function getCurrentVideoId() {
        const urlId = getUrlVideoId();
        if (urlId) return urlId;
        return isMiniplayerActive() ? getMoviePlayer().getVideoData?.()?.video_id || null : null;
    }

    function parseUrlStartTime() {
        const params = new URLSearchParams(pageWin.location.search);
        const raw = params.get('t') || params.get('start');
        if (!raw) return 0;
        if (/^\d+$/.test(raw)) return parseInt(raw, 10);
        let total = 0;
        const h = raw.match(/(\d+)h/i);
        const m = raw.match(/(\d+)m/i);
        const s = raw.match(/(\d+)s/i);
        if (h) total += parseInt(h[1], 10) * 3600;
        if (m) total += parseInt(m[1], 10) * 60;
        if (s) total += parseInt(s[1], 10);
        return total > 0 ? total : (parseInt(raw, 10) || 0);
    }

    function getInnertubeApiKey() {
        const fromCfg = pageWin.ytcfg?.get?.('INNERTUBE_API_KEY');
        if (fromCfg) return fromCfg;
        const scripts = document.querySelectorAll('script');
        for (const s of scripts) {
            const m = s.textContent?.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
            if (m) return m[1];
        }
        return null;
    }

    // =========================================================================
    // スタイル定義
    // =========================================================================

    function injectStyles() {
        if (!document.head && !document.documentElement) return;
        if (document.getElementById('yt-ad-inline-preview-styles')) return;
        const style = document.createElement('style');
        style.id = 'yt-ad-inline-preview-styles';
        style.textContent = `
            /* opacity: 0 にすると Chromium が背面動画デコードや YouTube DAI 広告の進行を抑制する場合があるため 0.01 を維持 */
            #movie_player.yt-ad-ip-masked > .html5-video-container,
            #movie_player.yt-ad-ip-masked > .ytp-ad-player-overlay,
            #movie_player.yt-ad-ip-masked > .ytp-ad-player-overlay-layout,
            #movie_player.yt-ad-ip-masked > .ytp-ad-action-interstitial {
                opacity: 0.01 !important;
            }

            #yt-ad-inline-preview-overlay {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                background: #000;
                z-index: 950;
                display: none;
                overflow: hidden;
                user-select: none;
                font-family: "YouTube Noto", Roboto, Arial, Helvetica, sans-serif;
                color: #fff;
                --yt-delhi-pill-height: 40px;
                --yt-delhi-bottom-controls-height: 56px;
                --yt-delhi-icon-size: 24px;
            }

            #yt-ad-inline-preview-overlay.big-mode {
                --yt-delhi-pill-height: 48px;
                --yt-delhi-bottom-controls-height: 72px;
                --yt-delhi-icon-size: 28px;
            }

            #yt-ad-inline-preview-overlay.active {
                display: block;
            }

            #yt-ad-inline-preview-overlay.idle-cursor {
                cursor: none;
            }

            #yt-ad-ip-stage,
            #yt-ad-ip-tier1-host {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                background: #000;
            }

            /* 切替直前の静止画フレームを保持し、プレビューの最初の1フレーム描画完了まで暗転を防ぐ */
            #yt-ad-ip-poster {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: contain;
                background: #000 center/contain no-repeat;
                z-index: 6;
                pointer-events: none;
                opacity: 1;
                transition: opacity 0.12s ease;
            }

            #yt-ad-ip-poster.hidden {
                opacity: 0;
            }

            #yt-ad-ip-stage .html5-video-player,
            #yt-ad-ip-stage .html5-video-container,
            #yt-ad-ip-stage ytd-video-preview,
            #yt-ad-ip-stage #video-preview-container,
            #yt-ad-ip-stage #media-container,
            #yt-ad-ip-stage #media-container-link,
            #yt-ad-ip-stage #player-container,
            #yt-ad-ip-stage ytd-player,
            #yt-ad-ip-stage #container,
            #yt-ad-ip-stage iframe {
                position: absolute !important;
                inset: 0 !important;
                display: block !important;
                width: 100% !important;
                height: 100% !important;
                max-width: none !important;
                max-height: none !important;
                border: 0 !important;
                border-radius: 0 !important;
            }

            #yt-ad-inline-preview-overlay:not(.iframe-mode) #yt-ad-ip-stage > * {
                pointer-events: none !important;
            }

            #yt-ad-ip-stage > .yt-ad-ip-standby {
                opacity: 0 !important;
                pointer-events: none !important;
            }

            #yt-ad-ip-stage video {
                position: absolute !important;
                inset: 0 !important;
                width: 100% !important;
                height: 100% !important;
                left: 0 !important;
                top: 0 !important;
                object-fit: contain !important;
                background: #000 !important;
            }

            #yt-ad-ip-stage #thumbnail-container,
            #yt-ad-ip-stage yt-inline-player-controls,
            #yt-ad-ip-stage #player-controls,
            #yt-ad-ip-stage .ytp-chrome-bottom,
            #yt-ad-ip-stage .ytp-chrome-top,
            #yt-ad-ip-stage .ytp-gradient-bottom,
            #yt-ad-ip-stage .ytp-gradient-top,
            #yt-ad-ip-stage .ytp-inline-preview-ui,
            #yt-ad-ip-stage .ytp-ce-element,
            #yt-ad-ip-stage .ytp-paid-content-overlay,
            #yt-ad-ip-stage .ytp-watermark {
                display: none !important;
            }

            .yt-ad-ip-gradient-top {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                height: 98px;
                background: linear-gradient(rgba(0, 0, 0, 0.58), transparent);
                z-index: 16;
                pointer-events: none;
                transition: opacity 0.2s cubic-bezier(0.4, 0, 1, 1);
            }

            .yt-ad-ip-gradient-bottom {
                position: absolute;
                bottom: 0;
                left: 0;
                right: 0;
                height: 120px;
                background: linear-gradient(transparent, rgba(0, 0, 0, 0.62));
                z-index: 16;
                pointer-events: none;
                transition: opacity 0.2s cubic-bezier(0.4, 0, 1, 1);
            }

            #yt-ad-inline-preview-overlay.controls-hidden .yt-ad-ip-gradient-top,
            #yt-ad-inline-preview-overlay.controls-hidden .yt-ad-ip-gradient-bottom,
            #yt-ad-inline-preview-overlay.iframe-mode .yt-ad-ip-gradient-bottom,
            #yt-ad-inline-preview-overlay.no-controls .yt-ad-ip-gradient-bottom {
                opacity: 0;
            }

            #yt-ad-ip-topbar {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 10px;
                z-index: 30;
                opacity: 1 !important;
                visibility: visible !important;
                pointer-events: none;
            }

            .yt-ad-ip-top-left {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
                flex: 1 1 auto;
                opacity: 1 !important;
                visibility: visible !important;
            }

            @keyframes yt-ad-ip-shimmer {
                0% { background-position: 150% 0; }
                100% { background-position: -50% 0; }
            }

            .yt-ad-ip-badge {
                display: inline-flex;
                align-items: center;
                padding: 5px 10px;
                border-radius: 0;
                background: rgba(0, 0, 0, 0.72);
                color: #fff;
                font-size: 15px;
                font-weight: 500;
                line-height: 1.25;
                white-space: nowrap;
                pointer-events: none;
                flex-shrink: 0;
            }

            .yt-ad-ip-badge-text {
                background: linear-gradient(
                    90deg,
                    rgba(255, 255, 255, 0.45) 0%,
                    rgba(255, 255, 255, 0.45) 38%,
                    #ffffff 50%,
                    rgba(255, 255, 255, 0.45) 62%,
                    rgba(255, 255, 255, 0.45) 100%
                );
                background-size: 200% 100%;
                background-repeat: repeat;
                -webkit-background-clip: text;
                background-clip: text;
                color: transparent;
                animation: yt-ad-ip-shimmer 2.2s linear infinite;
            }

            .yt-ad-ip-top-actions {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                padding: 10px 12px 0 0;
                pointer-events: auto;
                flex-shrink: 0;
                transition: opacity 0.2s cubic-bezier(0.4, 0, 1, 1);
            }

            #yt-ad-inline-preview-overlay.controls-hidden:not(.has-urgent-action) .yt-ad-ip-top-actions {
                opacity: 0;
                pointer-events: none;
            }

            .yt-ad-ip-mini-btn {
                display: none;
            }

            #yt-ad-inline-preview-overlay.mini-mode .yt-ad-ip-mini-btn {
                display: inline-flex;
                width: 32px;
                height: 32px;
                background: rgba(15, 15, 15, 0.56);
            }

            #yt-ad-inline-preview-overlay.mini-mode .yt-ad-ip-top-actions {
                padding: 6px 6px 0 0;
                gap: 4px;
            }

            #yt-ad-inline-preview-overlay.mini-mode .yt-ad-ip-badge {
                font-size: 12px;
                padding: 4px 8px;
            }

            #yt-ad-inline-preview-overlay.mini-mode .yt-ad-ip-top-left {
                overflow: hidden;
            }

            #yt-ad-inline-preview-overlay.mini-mode .yt-ad-ip-ctrl-right {
                display: none;
            }

            .yt-ad-ip-pill-btn {
                appearance: none;
                border: none;
                background: rgba(15, 15, 15, 0.56);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                color: #fff;
                font-family: inherit;
                font-size: 12px;
                font-weight: 500;
                height: 32px;
                padding: 0 12px;
                border-radius: 999px;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                transition: background 0.12s ease;
            }

            .yt-ad-ip-pill-btn:hover {
                background: rgba(45, 45, 45, 0.82);
            }

            .yt-ad-ip-pill-btn.skip-ready {
                background: rgba(255, 255, 255, 0.94);
                color: #0f0f0f;
                font-weight: 600;
            }

            .yt-ad-ip-pill-btn.skip-ready:hover {
                background: #e6e6e6;
            }

            /* センター再生/一時停止ベゼル */
            #yt-ad-ip-bezel {
                position: absolute;
                left: 50%;
                top: 50%;
                width: 56px;
                height: 56px;
                margin-left: -28px;
                margin-top: -28px;
                border-radius: 50%;
                background: rgba(15, 15, 15, 0.62);
                display: flex;
                align-items: center;
                justify-content: center;
                z-index: 18;
                pointer-events: none;
                opacity: 0;
                transform: scale(0.85);
            }

            #yt-ad-ip-bezel.animate {
                animation: yt-ad-ip-bezel-fade 0.45s cubic-bezier(0, 0, 0.2, 1) forwards;
            }

            @keyframes yt-ad-ip-bezel-fade {
                0% { opacity: 0.92; transform: scale(0.85); }
                40% { opacity: 0.85; transform: scale(1.05); }
                100% { opacity: 0; transform: scale(1.45); }
            }

            /* YouTube 2026 Delhi Modern 下部コントロールバー (.ytp-chrome-bottom) */
            #yt-ad-ip-controls {
                position: absolute;
                left: 12px;
                right: 12px;
                bottom: 0;
                z-index: 22;
                display: flex;
                flex-direction: column;
                transition: opacity 0.2s cubic-bezier(0.4, 0, 1, 1);
            }

            #yt-ad-inline-preview-overlay.controls-hidden #yt-ad-ip-controls,
            #yt-ad-inline-preview-overlay.iframe-mode #yt-ad-ip-controls,
            #yt-ad-inline-preview-overlay.no-controls #yt-ad-ip-controls {
                opacity: 0;
                pointer-events: none;
            }

            /* プログレスバー (.ytp-progress-bar-container) */
            .yt-ad-ip-progress-wrap {
                position: relative;
                width: 100%;
                height: 16px;
                display: flex;
                align-items: center;
                cursor: pointer;
                touch-action: none;
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-progress-wrap {
                cursor: default;
            }

            .yt-ad-ip-progress-track {
                position: relative;
                width: 100%;
                height: 4px;
                background: rgba(255, 255, 255, 0.22);
                border-radius: 2px;
                transition: height 0.1s cubic-bezier(0.4, 0, 1, 1);
            }

            .yt-ad-ip-progress-wrap:hover .yt-ad-ip-progress-track,
            .yt-ad-ip-progress-wrap.dragging .yt-ad-ip-progress-track {
                height: 5px;
            }

            .yt-ad-ip-progress-load,
            .yt-ad-ip-progress-hover,
            .yt-ad-ip-progress-play {
                position: absolute;
                left: 0;
                top: 0;
                bottom: 0;
                width: 100%;
                border-radius: 2px;
                transform-origin: 0 0;
                transform: scaleX(0);
                pointer-events: none;
            }

            .yt-ad-ip-progress-load {
                background: rgba(255, 255, 255, 0.4);
            }

            .yt-ad-ip-progress-hover {
                background: rgba(255, 255, 255, 0.5);
                opacity: 0;
            }

            .yt-ad-ip-progress-wrap:hover .yt-ad-ip-progress-hover {
                opacity: 1;
            }

            .yt-ad-ip-progress-play {
                background: linear-gradient(90deg, #ff0033 0%, #ff0033 78%, #ff2791 100%);
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-progress-play {
                background: linear-gradient(90deg, #ff0033 0%, #ff0033 78%, #ff2791 100%);
                transform: scaleX(1) !important;
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-progress-load {
                transform: scaleX(1) !important;
            }

            .yt-ad-ip-scrubber {
                position: absolute;
                top: 50%;
                left: 0%;
                width: 12px;
                height: 12px;
                margin-left: -6px;
                margin-top: -6px;
                border-radius: 50%;
                background: #ff0033;
                transform: scale(0);
                transition: transform 0.1s cubic-bezier(0.4, 0, 1, 1);
                pointer-events: none;
            }

            .yt-ad-ip-progress-wrap:hover .yt-ad-ip-scrubber,
            .yt-ad-ip-progress-wrap.dragging .yt-ad-ip-scrubber,
            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-scrubber {
                transform: scale(1);
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-scrubber {
                left: 100% !important;
            }

            .yt-ad-ip-seek-tooltip {
                position: absolute;
                bottom: 22px;
                left: 0;
                transform: translateX(-50%);
                padding: 4px 8px;
                border-radius: 999px;
                background: rgba(15, 15, 15, 0.85);
                color: #fff;
                font-size: 12px;
                font-weight: 500;
                font-variant-numeric: tabular-nums;
                pointer-events: none;
                opacity: 0;
                white-space: nowrap;
                transition: opacity 0.1s ease;
            }

            .yt-ad-ip-progress-wrap:hover .yt-ad-ip-seek-tooltip.visible,
            .yt-ad-ip-progress-wrap.dragging .yt-ad-ip-seek-tooltip.visible {
                opacity: 1;
            }

            #yt-ad-ip-seek {
                display: none;
            }

            /* コントロールボタン行 (.ytp-chrome-controls — Delhi Modern ガラスピル群) */
            .yt-ad-ip-ctrl-row {
                height: var(--yt-delhi-bottom-controls-height);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding-bottom: 4px;
                box-sizing: border-box;
            }

            .yt-ad-ip-ctrl-left,
            .yt-ad-ip-ctrl-right {
                display: flex;
                align-items: center;
                gap: 8px;
                position: relative;
            }

            .yt-ad-ip-delhi-pill {
                display: inline-flex;
                align-items: center;
                height: var(--yt-delhi-pill-height);
                border-radius: 999px;
                background: rgba(15, 15, 15, 0.45);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                box-sizing: border-box;
            }

            .yt-ad-ip-delhi-group {
                padding: 0 6px;
                gap: 2px;
            }

            .yt-ad-ip-icon-btn {
                position: relative;
                appearance: none;
                border: none;
                background: transparent;
                color: #fff;
                width: var(--yt-delhi-pill-height);
                height: var(--yt-delhi-pill-height);
                padding: 0;
                border-radius: 50%;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                transition: background 0.12s ease;
            }

            .yt-ad-ip-delhi-group .yt-ad-ip-icon-btn,
            .yt-ad-ip-volume-pill .yt-ad-ip-icon-btn {
                width: calc(var(--yt-delhi-pill-height) - 4px);
                height: calc(var(--yt-delhi-pill-height) - 4px);
            }

            .yt-ad-ip-icon-btn:hover {
                background: rgba(255, 255, 255, 0.14);
            }

            .yt-ad-ip-icon-btn svg {
                width: 22px;
                height: 22px;
                fill: #fff;
                display: block;
                transition: transform 0.18s ease;
            }

            #yt-ad-inline-preview-overlay.big-mode .yt-ad-ip-icon-btn svg {
                width: 26px;
                height: 26px;
            }

            .yt-ad-ip-icon-btn.subtitles-dim svg {
                opacity: 0.35;
            }

            .yt-ad-ip-icon-btn.play-circle {
                background: rgba(15, 15, 15, 0.45);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
            }

            .yt-ad-ip-icon-btn.play-circle:hover {
                background: rgba(45, 45, 45, 0.72);
            }

            /* 本家 .ytp-autonav-toggle-button 準拠の自動再生トグル */
            .yt-ad-ip-autonav-btn {
                width: 40px !important;
                border-radius: 999px !important;
            }

            .yt-ad-ip-autonav-track {
                width: 30px;
                height: 16px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.28);
                position: relative;
                display: inline-flex;
                align-items: center;
                transition: background 0.15s ease;
            }

            .yt-ad-ip-autonav-knob {
                width: 16px;
                height: 16px;
                border-radius: 50%;
                background: #fff;
                position: absolute;
                left: 0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                transition: transform 0.15s ease;
            }

            .yt-ad-ip-autonav-knob::before {
                content: "";
                width: 2px;
                height: 7px;
                background: #1a1a1a;
                box-shadow: 3.5px 0 0 #1a1a1a;
                margin-left: -3.5px;
                border-radius: 1px;
            }

            .yt-ad-ip-autonav-btn.on .yt-ad-ip-autonav-track {
                background: rgba(255, 255, 255, 0.52);
            }

            .yt-ad-ip-autonav-btn.on .yt-ad-ip-autonav-knob {
                transform: translateX(14px);
            }

            .yt-ad-ip-autonav-btn.on .yt-ad-ip-autonav-knob::before {
                width: 0;
                height: 0;
                background: transparent;
                box-shadow: none;
                margin-left: 2px;
                border-top: 4px solid transparent;
                border-bottom: 4px solid transparent;
                border-left: 6px solid #1a1a1a;
            }

            .yt-ad-ip-icon-btn.settings-open svg {
                transform: rotate(30deg);
            }

            .yt-ad-ip-speed-tag {
                position: absolute;
                top: 4px;
                right: 2px;
                background: #ff0033;
                color: #fff;
                font-size: 9px;
                font-weight: 700;
                line-height: 1;
                padding: 2px 3px;
                border-radius: 3px;
                pointer-events: none;
                display: none;
            }

            .yt-ad-ip-speed-tag.visible {
                display: block;
            }

            /* YouTube ツールチップ (ホバー時にボタン上部へ表示) */
            .yt-ad-ip-icon-btn[data-tooltip]::after {
                content: attr(data-tooltip);
                position: absolute;
                bottom: calc(100% + 10px);
                left: 50%;
                transform: translateX(-50%);
                padding: 5px 10px;
                border-radius: 6px;
                background: rgba(15, 15, 15, 0.86);
                color: #fff;
                font-size: 12px;
                font-weight: 500;
                line-height: 1.2;
                white-space: nowrap;
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.12s ease;
                z-index: 30;
            }

            .yt-ad-ip-icon-btn[data-tooltip]:hover::after {
                opacity: 1;
            }

            .yt-ad-ip-ctrl-right .yt-ad-ip-icon-btn[data-tooltip]:last-child::after {
                left: auto;
                right: 0;
                transform: none;
            }

            /* 水平ボリュームピル (.ytp-delhi-horizontal-volume-controls) */
            .yt-ad-ip-volume-pill {
                padding: 0 2px;
                gap: 0;
                transition: padding 0.18s ease;
            }

            .yt-ad-ip-vol-panel {
                width: 0;
                height: 100%;
                overflow: hidden;
                display: flex;
                align-items: center;
                opacity: 0;
                transition: width 0.18s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.15s ease, margin 0.18s ease;
            }

            .yt-ad-ip-volume-pill:hover .yt-ad-ip-vol-panel,
            .yt-ad-ip-volume-pill.dragging .yt-ad-ip-vol-panel {
                width: 58px;
                margin-right: 10px;
                margin-left: 2px;
                opacity: 1;
            }

            .yt-ad-ip-vol-slider {
                position: relative;
                width: 58px;
                height: 20px;
                display: flex;
                align-items: center;
                cursor: pointer;
                touch-action: none;
            }

            .yt-ad-ip-vol-track {
                position: relative;
                width: 100%;
                height: 3px;
                border-radius: 2px;
                background: rgba(255, 255, 255, 0.28);
            }

            .yt-ad-ip-vol-fill {
                position: absolute;
                left: 0;
                top: 0;
                bottom: 0;
                width: 100%;
                background: #fff;
                border-radius: 2px;
            }

            .yt-ad-ip-vol-handle {
                position: absolute;
                top: 50%;
                left: 100%;
                width: 12px;
                height: 12px;
                margin-left: -6px;
                margin-top: -6px;
                border-radius: 50%;
                background: #fff;
                pointer-events: none;
            }

            #yt-ad-ip-volume {
                display: none;
            }

            /* 時間 / ライブバッジピル (.ytp-time-display) */
            .yt-ad-ip-time-pill {
                padding: 0 16px;
                font-size: 13px;
                font-weight: 500;
                font-variant-numeric: tabular-nums;
                color: #fff;
                white-space: nowrap;
            }

            .yt-ad-ip-time-sep,
            .yt-ad-ip-time-dur {
                color: #ddd;
            }

            .yt-ad-ip-live-badge {
                appearance: none;
                border: none;
                background: transparent;
                color: #fff;
                font-family: inherit;
                font-size: 13px;
                font-weight: 500;
                padding: 0;
                margin: 0;
                display: none;
                align-items: center;
                gap: 6px;
                cursor: pointer;
            }

            .yt-ad-ip-live-badge-dot {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                background: #ff0033;
                display: inline-block;
            }

            .yt-ad-ip-live-badge.behind .yt-ad-ip-live-badge-dot {
                background: #999;
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-vod-time {
                display: none;
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-live-badge {
                display: inline-flex;
            }

            /* YouTube 設定ポップアップメニュー (.ytp-settings-menu) */
            #yt-ad-ip-settings-menu {
                position: absolute;
                right: 0;
                bottom: calc(var(--yt-delhi-bottom-controls-height) + 12px);
                min-width: 224px;
                padding: 8px 0;
                border-radius: 12px;
                background: rgba(28, 28, 28, 0.92);
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                box-shadow: 0 4px 20px rgba(0, 0, 0, 0.55);
                z-index: 35;
                display: none;
                flex-direction: column;
                font-size: 13px;
                color: #fff;
            }

            #yt-ad-ip-settings-menu.open {
                display: flex;
            }

            .yt-ad-ip-menu-header {
                padding: 6px 16px 8px;
                font-size: 12px;
                font-weight: 600;
                color: #aaa;
                border-bottom: 1px solid rgba(255, 255, 255, 0.12);
                margin-bottom: 4px;
            }

            .yt-ad-ip-menu-item {
                appearance: none;
                border: none;
                background: transparent;
                color: #fff;
                font-family: inherit;
                font-size: 13px;
                width: 100%;
                height: 36px;
                padding: 0 16px;
                display: flex;
                align-items: center;
                justify-content: space-between;
                cursor: pointer;
                text-align: left;
            }

            .yt-ad-ip-menu-item:hover {
                background: rgba(255, 255, 255, 0.1);
            }

            .yt-ad-ip-menu-check {
                width: 18px;
                display: inline-block;
                color: #fff;
                font-weight: 700;
            }

            .yt-ad-ip-menu-divider {
                height: 1px;
                background: rgba(255, 255, 255, 0.12);
                margin: 4px 0;
            }

            .yt-ad-ip-toggle-pill {
                width: 34px;
                height: 18px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.3);
                position: relative;
                transition: background 0.15s ease;
                flex-shrink: 0;
            }

            .yt-ad-ip-toggle-pill::after {
                content: "";
                position: absolute;
                top: 2px;
                left: 2px;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: #fff;
                transition: transform 0.15s ease;
            }

            .yt-ad-ip-toggle-pill.on {
                background: #ff0033;
            }

            .yt-ad-ip-toggle-pill.on::after {
                transform: translateX(16px);
            }

            #yt-ad-ip-ended-msg {
                position: absolute;
                inset: 0;
                display: none;
                flex-direction: column;
                gap: 8px;
                align-items: center;
                justify-content: center;
                text-align: center;
                padding: 24px;
                background: #0f0f0f;
                color: #ddd;
                font-size: 15px;
                z-index: 15;
            }

            #yt-ad-ip-ended-msg.gate-notice {
                background: rgba(0, 0, 0, 0.55);
            }

            #yt-ad-ip-ended-msg.visible {
                display: flex;
            }

            #yt-ad-inline-preview-overlay.live-mode .yt-ad-ip-dot {
                background: #ff0033;
                box-shadow: 0 0 8px #ff0033;
            }

            #yt-ad-ip-diag {
                font-size: 11px;
                color: #777;
                max-width: 85%;
                word-break: break-all;
            }

            /* YouTube / Plus キネティック・ロゴ（テーマ切替 / 3種モーション / 国コード連動 / 広告ブースト連動） */
            :root {
                --yt-plus-c0: #ff0033;
                --yt-plus-c1: #e11d48;
                --yt-plus-c2: #9333ea;
                --yt-plus-c3: #0284c7;
                --yt-plus-c4: #ff2a85;
                --yt-plus-sparkle-1: #ff0033;
                --yt-plus-sparkle-2: #0284c7;
                --yt-plus-sparkle-3: #9333ea;
                --yt-plus-bloom: #ff0055;
                --yt-plus-hover-shadow: drop-shadow(0 0 6px rgba(255, 0, 51, 0.45));
                --yt-plus-boost-shadow-a: drop-shadow(0 0 6px rgba(255, 0, 51, 0.55));
                --yt-plus-boost-shadow-b: drop-shadow(0 0 13px rgba(255, 0, 85, 0.92));
                --yt-plus-cc-grad: linear-gradient(135deg, #ff0033, #ff2a85, #0284c7);
                --yt-plus-menu-bg: rgba(255, 255, 255, 0.94);
                --yt-plus-menu-fg: #141414;
                --yt-plus-menu-muted: #606060;
                --yt-plus-menu-border: rgba(0, 0, 0, 0.12);
                --yt-plus-menu-chip-bg: rgba(0, 0, 0, 0.05);
            }

            html[dark],
            [dark] {
                --yt-plus-c0: #ff0033;
                --yt-plus-c1: #ff2a85;
                --yt-plus-c2: #ffffff;
                --yt-plus-c3: #7dd3fc;
                --yt-plus-c4: #c084fc;
                --yt-plus-sparkle-1: #ffffff;
                --yt-plus-sparkle-2: #7dd3fc;
                --yt-plus-sparkle-3: #ff2a85;
                --yt-plus-bloom: #ff0055;
                --yt-plus-hover-shadow: drop-shadow(0 0 9px rgba(255, 0, 85, 0.78));
                --yt-plus-boost-shadow-a: drop-shadow(0 0 8px rgba(255, 0, 85, 0.72));
                --yt-plus-boost-shadow-b: drop-shadow(0 0 16px rgba(255, 42, 133, 1));
                --yt-plus-cc-grad: linear-gradient(135deg, #ff0033, #ff2a85, #7dd3fc);
                --yt-plus-menu-bg: rgba(18, 18, 22, 0.94);
                --yt-plus-menu-fg: #f4f4f6;
                --yt-plus-menu-muted: #a1a1aa;
                --yt-plus-menu-border: rgba(255, 255, 255, 0.14);
                --yt-plus-menu-chip-bg: rgba(255, 255, 255, 0.07);
            }

            /* テーマプリセット: ゴールド・ラグジュアリー */
            html[data-yt-plus-theme="gold"] {
                --yt-plus-c0: #b45309;
                --yt-plus-c1: #d97706;
                --yt-plus-c2: #f59e0b;
                --yt-plus-c3: #fde68a;
                --yt-plus-c4: #b45309;
                --yt-plus-sparkle-1: #d97706;
                --yt-plus-sparkle-2: #f59e0b;
                --yt-plus-sparkle-3: #92400e;
                --yt-plus-bloom: #f59e0b;
                --yt-plus-hover-shadow: drop-shadow(0 0 8px rgba(245, 158, 11, 0.65));
                --yt-plus-boost-shadow-a: drop-shadow(0 0 8px rgba(245, 158, 11, 0.7));
                --yt-plus-boost-shadow-b: drop-shadow(0 0 15px rgba(253, 224, 71, 0.95));
                --yt-plus-cc-grad: linear-gradient(135deg, #d97706, #fbbf24, #fef08a);
            }

            html[dark][data-yt-plus-theme="gold"] {
                --yt-plus-c0: #d97706;
                --yt-plus-c1: #fbbf24;
                --yt-plus-c2: #fffbeb;
                --yt-plus-c3: #fde047;
                --yt-plus-c4: #f59e0b;
                --yt-plus-sparkle-1: #fffbeb;
                --yt-plus-sparkle-2: #fde047;
                --yt-plus-sparkle-3: #f59e0b;
            }

            /* テーマプリセット: クリムゾン・ノワール */
            html[data-yt-plus-theme="crimson"] {
                --yt-plus-c0: #991b1b;
                --yt-plus-c1: #ff0033;
                --yt-plus-c2: #ff4d6d;
                --yt-plus-c3: #1f1f23;
                --yt-plus-c4: #dc2626;
                --yt-plus-sparkle-1: #ff0033;
                --yt-plus-sparkle-2: #ff4d6d;
                --yt-plus-sparkle-3: #991b1b;
                --yt-plus-bloom: #ff0033;
                --yt-plus-hover-shadow: drop-shadow(0 0 9px rgba(255, 0, 51, 0.75));
                --yt-plus-boost-shadow-a: drop-shadow(0 0 8px rgba(255, 0, 51, 0.75));
                --yt-plus-boost-shadow-b: drop-shadow(0 0 16px rgba(255, 46, 84, 1));
                --yt-plus-cc-grad: linear-gradient(135deg, #ff0033, #ff4d6d, #ffffff);
            }

            html[dark][data-yt-plus-theme="crimson"] {
                --yt-plus-c0: #ff0033;
                --yt-plus-c1: #ff3b5c;
                --yt-plus-c2: #ffffff;
                --yt-plus-c3: #ff0033;
                --yt-plus-c4: #991b1b;
                --yt-plus-sparkle-1: #ffffff;
                --yt-plus-sparkle-2: #ff4d6d;
                --yt-plus-sparkle-3: #ff0033;
            }

            /* テーマプリセット: サイバーシアン */
            html[data-yt-plus-theme="cyber"] {
                --yt-plus-c0: #0284c7;
                --yt-plus-c1: #06b6d4;
                --yt-plus-c2: #6366f1;
                --yt-plus-c3: #0ea5e9;
                --yt-plus-c4: #2563eb;
                --yt-plus-sparkle-1: #06b6d4;
                --yt-plus-sparkle-2: #6366f1;
                --yt-plus-sparkle-3: #0284c7;
                --yt-plus-bloom: #06b6d4;
                --yt-plus-hover-shadow: drop-shadow(0 0 9px rgba(6, 182, 212, 0.72));
                --yt-plus-boost-shadow-a: drop-shadow(0 0 8px rgba(6, 182, 212, 0.75));
                --yt-plus-boost-shadow-b: drop-shadow(0 0 16px rgba(56, 189, 248, 1));
                --yt-plus-cc-grad: linear-gradient(135deg, #06b6d4, #38bdf8, #818cf8);
            }

            html[dark][data-yt-plus-theme="cyber"] {
                --yt-plus-c0: #06b6d4;
                --yt-plus-c1: #38bdf8;
                --yt-plus-c2: #ffffff;
                --yt-plus-c3: #818cf8;
                --yt-plus-c4: #22d3ee;
                --yt-plus-sparkle-1: #ffffff;
                --yt-plus-sparkle-2: #22d3ee;
                --yt-plus-sparkle-3: #818cf8;
            }

            .yt-plus-holo-0 { stop-color: var(--yt-plus-c0); }
            .yt-plus-holo-1 { stop-color: var(--yt-plus-c1); }
            .yt-plus-holo-2 { stop-color: var(--yt-plus-c2); }
            .yt-plus-holo-3 { stop-color: var(--yt-plus-c3); }
            .yt-plus-holo-4 { stop-color: var(--yt-plus-c4); }
            .yt-plus-sparkle-1 { fill: var(--yt-plus-sparkle-1); }
            .yt-plus-sparkle-2 { fill: var(--yt-plus-sparkle-2); }
            .yt-plus-sparkle-3 { fill: var(--yt-plus-sparkle-3); }

            ytd-logo #logo-icon svg[data-yt-plus-applied="1"] {
                overflow: visible !important;
            }

            /* === モーション1: グライド＆スタッガー（10秒間隔 / 20秒周期） === */
            @keyframes yt-plus-yt-glide {
                0%, 47% { opacity: 1; transform: translateY(0); }
                50% { opacity: 0; transform: translateY(-4.5px); }
                96.9% { opacity: 0; transform: translateY(4.5px); }
                100% { opacity: 1; transform: translateY(0); }
            }

            @keyframes yt-plus-letter-glide {
                0%, 48.5% { opacity: 0; transform: translateY(5.8px); }
                51.5% { opacity: 1; transform: translateY(-0.9px); }
                53%, 95% { opacity: 1; transform: translateY(0); }
                98%, 100% { opacity: 0; transform: translateY(-4.8px); }
            }

            /* === モーション2: 3D フリップ === */
            @keyframes yt-plus-yt-flip3d {
                0%, 47% { opacity: 1; transform: perspective(140px) rotateX(0deg); }
                50% { opacity: 0; transform: perspective(140px) rotateX(88deg); }
                96.9% { opacity: 0; transform: perspective(140px) rotateX(-88deg); }
                100% { opacity: 1; transform: perspective(140px) rotateX(0deg); }
            }

            @keyframes yt-plus-letter-flip3d {
                0%, 48.5% { opacity: 0; transform: perspective(140px) rotateX(-88deg); }
                51.5% { opacity: 1; transform: perspective(140px) rotateX(10deg); }
                53%, 95% { opacity: 1; transform: perspective(140px) rotateX(0deg); }
                98%, 100% { opacity: 0; transform: perspective(140px) rotateX(88deg); }
            }

            /* === モーション3: サイバーグリッチ === */
            @keyframes yt-plus-yt-glitch {
                0%, 46.5% { opacity: 1; transform: translate(0, 0); filter: none; }
                47.4% { opacity: 0.85; transform: translate(-2.6px, 0.6px) skewX(-10deg); filter: drop-shadow(-2px 0 #00f0ff) drop-shadow(2px 0 #ff0055); }
                48.3% { opacity: 0.25; transform: translate(3px, -0.8px) skewX(12deg); filter: drop-shadow(2px 0 #00f0ff) drop-shadow(-2px 0 #ff0055); }
                49.2% { opacity: 0.9; transform: translate(-1.8px, 0.4px) skewX(-6deg); filter: drop-shadow(-2px 0 #00f0ff) drop-shadow(2px 0 #ff0055); }
                50%, 96.5% { opacity: 0; transform: translate(0, 0); filter: none; }
                97.4% { opacity: 0.7; transform: translate(2.4px, -0.5px) skewX(10deg); filter: drop-shadow(-2px 0 #00f0ff) drop-shadow(2px 0 #ff0055); }
                98.4% { opacity: 0.35; transform: translate(-2px, 0.5px) skewX(-8deg); filter: drop-shadow(2px 0 #00f0ff) drop-shadow(-2px 0 #ff0055); }
                99.5%, 100% { opacity: 1; transform: translate(0, 0); filter: none; }
            }

            @keyframes yt-plus-letter-glitch {
                0%, 48% { opacity: 0; transform: translate(0, 0); filter: none; }
                48.9% { opacity: 0.9; transform: translate(2.8px, -0.6px) skewX(12deg); filter: drop-shadow(-2px 0 #00f0ff) drop-shadow(2px 0 #ff0055); }
                49.8% { opacity: 0.35; transform: translate(-2.4px, 0.7px) skewX(-10deg); filter: drop-shadow(2px 0 #00f0ff) drop-shadow(-2px 0 #ff0055); }
                50.8% { opacity: 1; transform: translate(1px, -0.2px) skewX(3deg); filter: drop-shadow(-1px 0 #00f0ff) drop-shadow(1px 0 #ff0055); }
                51.8%, 95% { opacity: 1; transform: translate(0, 0); filter: none; }
                95.9% { opacity: 0.85; transform: translate(-2.6px, 0.6px) skewX(-11deg); filter: drop-shadow(-2px 0 #00f0ff) drop-shadow(2px 0 #ff0055); }
                96.9% { opacity: 0.25; transform: translate(2.6px, -0.6px) skewX(10deg); filter: drop-shadow(2px 0 #00f0ff) drop-shadow(-2px 0 #ff0055); }
                98%, 100% { opacity: 0; transform: translate(0, 0); filter: none; }
            }

            /* === 共通アニメーション（エネルギーバー・スパークル・国コード・ブースト） === */
            @keyframes yt-plus-bar-anim {
                0%, 49% { opacity: 0; transform: scaleX(0); }
                52.5%, 95% { opacity: 1; transform: scaleX(1); }
                98%, 100% { opacity: 0; transform: scaleX(0); }
            }

            @keyframes yt-plus-sparkle-pop {
                0%, 53% { opacity: 0; transform: scale(0.1) rotate(-45deg); }
                56.5% { opacity: 1; transform: scale(1.2) rotate(0deg); }
                62% { opacity: 0.95; transform: scale(0.95) rotate(22deg); }
                66%, 74% { opacity: 0; transform: scale(0.1) rotate(60deg); }
                77.5% { opacity: 1; transform: scale(1.2) rotate(0deg); }
                83% { opacity: 0.95; transform: scale(0.95) rotate(22deg); }
                88%, 100% { opacity: 0; transform: scale(0.1) rotate(60deg); }
            }

            @keyframes yt-plus-sparkle-boost {
                0%, 100% { opacity: 0.35; transform: scale(0.75) rotate(-12deg); }
                50% { opacity: 1; transform: scale(1.22) rotate(22deg); }
            }

            @keyframes yt-plus-cc-orig-anim {
                0%, 47% { opacity: 1; transform: translateY(0); }
                50%, 96.5% { opacity: 0; transform: translateY(-3px); }
                99.5%, 100% { opacity: 1; transform: translateY(0); }
            }

            @keyframes yt-plus-cc-plus-anim {
                0%, 48.5% { opacity: 0; transform: translateY(3px); }
                51.5%, 95% { opacity: 1; transform: translateY(0); }
                98%, 100% { opacity: 0; transform: translateY(-3px); }
            }

            .yt-plus-yt-wordmark,
            .yt-plus-letter,
            .yt-plus-energy-bar,
            .yt-plus-sparkle-inner {
                transform-box: fill-box;
                transform-origin: center;
            }

            /* デフォルト（glide） */
            .yt-plus-yt-wordmark {
                animation: yt-plus-yt-glide 20s cubic-bezier(0.22, 1, 0.36, 1) infinite;
            }

            .yt-plus-letter {
                opacity: 0;
                animation: yt-plus-letter-glide 20s cubic-bezier(0.22, 1, 0.36, 1) infinite;
            }

            /* 3D フリップ */
            html[data-yt-plus-motion="flip3d"] .yt-plus-yt-wordmark {
                animation-name: yt-plus-yt-flip3d;
            }

            html[data-yt-plus-motion="flip3d"] .yt-plus-letter {
                animation-name: yt-plus-letter-flip3d;
            }

            /* サイバーグリッチ */
            html[data-yt-plus-motion="glitch"] .yt-plus-yt-wordmark {
                animation-name: yt-plus-yt-glitch;
                animation-timing-function: steps(1, end);
            }

            html[data-yt-plus-motion="glitch"] .yt-plus-letter {
                animation-name: yt-plus-letter-glitch;
                animation-timing-function: steps(1, end);
            }

            /* 1文字ずつのスタッガー遅延 */
            .yt-plus-letter-0 { animation-delay: 0s; }
            .yt-plus-letter-1 { animation-delay: 0.12s; }
            .yt-plus-letter-2 { animation-delay: 0.24s; }
            .yt-plus-letter-3 { animation-delay: 0.36s; }

            .yt-plus-energy-bar {
                opacity: 0;
                animation: yt-plus-bar-anim 20s cubic-bezier(0.16, 1, 0.3, 1) infinite;
            }

            .yt-plus-sparkle-inner {
                opacity: 0;
                animation: yt-plus-sparkle-pop 20s cubic-bezier(0.16, 1, 0.3, 1) infinite;
            }

            .yt-plus-sparkle-idx-0 { animation-delay: 0s; }
            .yt-plus-sparkle-idx-1 { animation-delay: 0.26s; }
            .yt-plus-sparkle-idx-2 { animation-delay: 0.45s; }

            /* 国コード（JP ↔ + 連動バッジ） */
            #country-code.yt-plus-cc-enhanced {
                position: relative !important;
                display: inline-flex !important;
                align-items: center;
                justify-content: center;
                min-width: 14px;
            }

            #country-code.yt-plus-cc-enhanced .yt-plus-cc-orig {
                display: inline-block;
                animation: yt-plus-cc-orig-anim 20s ease-in-out infinite;
            }

            #country-code.yt-plus-cc-enhanced .yt-plus-cc-badge {
                position: absolute;
                inset: 0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-weight: 900;
                font-size: 11px;
                line-height: 1;
                background: var(--yt-plus-cc-grad);
                -webkit-background-clip: text;
                background-clip: text;
                color: transparent;
                opacity: 0;
                pointer-events: none;
                animation: yt-plus-cc-plus-anim 20s ease-in-out infinite;
            }

            /* === 広告切り替え稼働中（BOOST モード） === */
            html.yt-plus-ad-boost .yt-plus-yt-wordmark {
                animation: none !important;
                opacity: 0 !important;
                transform: none !important;
            }

            html.yt-plus-ad-boost .yt-plus-letter {
                animation: none !important;
                opacity: 1 !important;
                transform: none !important;
            }

            html.yt-plus-ad-boost .yt-plus-energy-bar {
                animation: none !important;
                opacity: 1 !important;
                transform: scaleX(1) !important;
            }

            html.yt-plus-ad-boost .yt-plus-sparkle-inner {
                animation: yt-plus-sparkle-boost 1.4s ease-in-out infinite !important;
            }

            html.yt-plus-ad-boost #country-code.yt-plus-cc-enhanced .yt-plus-cc-orig {
                animation: none !important;
                opacity: 0 !important;
            }

            html.yt-plus-ad-boost #country-code.yt-plus-cc-enhanced .yt-plus-cc-badge {
                animation: none !important;
                opacity: 1 !important;
                transform: none !important;
            }

            @media (prefers-reduced-motion: reduce) {
                .yt-plus-yt-wordmark,
                #country-code.yt-plus-cc-enhanced .yt-plus-cc-orig {
                    animation: none !important;
                    opacity: 0 !important;
                }
                .yt-plus-letter,
                .yt-plus-energy-bar,
                .yt-plus-sparkle-inner,
                #country-code.yt-plus-cc-enhanced .yt-plus-cc-badge {
                    animation: none !important;
                    opacity: 1 !important;
                    transform: none !important;
                }
            }

            /* === ロゴ右クリック設定ポップオーバー === */
            #yt-plus-logo-menu {
                position: fixed;
                z-index: 2147483640;
                min-width: 236px;
                padding: 12px;
                border-radius: 14px;
                background: var(--yt-plus-menu-bg);
                color: var(--yt-plus-menu-fg);
                border: 1px solid var(--yt-plus-menu-border);
                box-shadow: 0 14px 36px rgba(0, 0, 0, 0.36);
                backdrop-filter: blur(18px) saturate(160%);
                -webkit-backdrop-filter: blur(18px) saturate(160%);
                font-family: "YouTube Noto", Roboto, Arial, sans-serif;
                font-size: 12px;
                user-select: none;
            }

            #yt-plus-logo-menu .yt-plus-menu-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                margin-bottom: 10px;
                font-weight: 700;
                font-size: 12.5px;
                letter-spacing: 0.02em;
            }

            #yt-plus-logo-menu .yt-plus-menu-hint {
                font-size: 10px;
                font-weight: 400;
                color: var(--yt-plus-menu-muted);
            }

            #yt-plus-logo-menu .yt-plus-menu-label {
                font-size: 10.5px;
                font-weight: 600;
                color: var(--yt-plus-menu-muted);
                margin: 8px 0 5px;
                text-transform: uppercase;
                letter-spacing: 0.06em;
            }

            #yt-plus-logo-menu .yt-plus-menu-grid {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 6px;
            }

            #yt-plus-logo-menu .yt-plus-menu-row {
                display: flex;
                gap: 6px;
            }

            #yt-plus-logo-menu .yt-plus-menu-btn {
                flex: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 5px;
                padding: 6px 8px;
                border-radius: 8px;
                border: 1px solid transparent;
                background: var(--yt-plus-menu-chip-bg);
                color: var(--yt-plus-menu-fg);
                font-size: 11.5px;
                font-weight: 500;
                cursor: pointer;
                transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease;
            }

            #yt-plus-logo-menu .yt-plus-menu-btn:hover {
                transform: translateY(-1px);
                border-color: var(--yt-plus-menu-border);
            }

            #yt-plus-logo-menu .yt-plus-menu-btn.active {
                border-color: var(--yt-plus-bloom);
                box-shadow: 0 0 0 1px var(--yt-plus-bloom) inset;
                font-weight: 700;
            }

            #yt-plus-logo-menu .yt-plus-menu-dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                flex-shrink: 0;
            }

            #yt-plus-logo-menu .yt-plus-menu-boost {
                margin-top: 10px;
                width: 100%;
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid var(--yt-plus-bloom);
                background: transparent;
                color: var(--yt-plus-menu-fg);
                font-size: 11.5px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.16s ease, transform 0.14s ease;
            }

            #yt-plus-logo-menu .yt-plus-menu-boost:hover {
                background: rgba(255, 0, 85, 0.14);
                transform: translateY(-1px);
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    // =========================================================================
    // YouTube / Plus キネティック・ロゴ & 設定スタジオ
    //   - 4色テーマ / 3種モーション(glide/flip3d/glitch) / 国コード連動 / 広告ブースト連動
    //   - Trusted Types CSP 準拠のため createElement / createElementNS のみで構築
    // =========================================================================

    const YT_PLUS_SVG_NS = 'http://www.w3.org/2000/svg';
    const YT_PLUS_STORAGE_KEY = 'yt_plus_logo_prefs_v1';
    const YT_PLUS_THEMES = [
        { id: 'holo', label: ['ホログラム', 'Hologram'], swatch: 'linear-gradient(135deg,#ff0033,#ff2a85,#7dd3fc)' },
        { id: 'gold', label: ['ゴールド', 'Gold'], swatch: 'linear-gradient(135deg,#d97706,#fbbf24,#fffbeb)' },
        { id: 'crimson', label: ['クリムゾン', 'Crimson'], swatch: 'linear-gradient(135deg,#991b1b,#ff0033,#ff9eb0)' },
        { id: 'cyber', label: ['サイバー', 'Cyber'], swatch: 'linear-gradient(135deg,#0284c7,#22d3ee,#818cf8)' },
    ];
    const YT_PLUS_MOTIONS = [
        { id: 'glide', label: ['グライド', 'Glide'] },
        { id: 'flip3d', label: ['3Dフリップ', '3D flip'] },
        { id: 'glitch', label: ['グリッチ', 'Glitch'] },
    ];
    const YT_PLUS_GLYPHS = [
        {
            // P
            d: 'M32.00 18.90V2.10H36.15C39.05 2.10 40.25 3.65 40.25 6.95V7.45C40.25 10.75 39.00 12.25 36.10 12.25H34.60V18.90H32.00ZM34.60 10.30H35.85C37.10 10.30 37.60 9.45 37.60 7.50V6.90C37.60 4.95 37.10 4.05 35.85 4.05H34.60V10.30Z',
            fillRule: 'evenodd',
        },
        {
            // l
            d: 'M41.90 18.90V1.44H44.50V18.90H41.90Z',
        },
        {
            // u（YouTube 本家ロゴの u グリフと同一ジオメトリ）
            d: 'M48.79 19.09C50.25 19.09 51.16 18.48 51.91 17.38H52.02L52.13 18.90H54.12V6.54H51.48V16.47C51.20 16.96 50.55 17.32 49.94 17.32C49.17 17.32 48.93 16.71 48.93 15.69V6.54H46.30V15.81C46.30 17.82 46.88 19.09 48.79 19.09Z',
        },
        {
            // s
            d: 'M59.60 19.11C62.15 19.11 63.45 17.75 63.45 15.45C63.45 13.45 62.45 12.40 60.55 11.60L59.45 11.15C58.55 10.78 58.25 10.35 58.25 9.48C58.25 8.50 58.68 7.98 59.58 7.98C60.50 7.98 60.85 8.55 60.92 10.12L63.22 9.95C63.18 7.45 62.02 6.30 59.62 6.30C57.05 6.30 55.85 7.65 55.85 9.85C55.85 11.75 56.75 12.75 58.55 13.52L59.65 14.00C60.65 14.42 61.00 14.88 61.00 15.82C61.00 16.85 60.52 17.42 59.58 17.42C58.52 17.42 58.12 16.75 58.08 15.05L55.78 15.22C55.82 17.85 57.05 19.11 59.60 19.11Z',
        },
    ];
    const YT_PLUS_SPARKLES = [
        { x: 68.4, y: 4.5, r: 4.5, cls: 'yt-plus-sparkle-1' },
        { x: 74.4, y: 9.8, r: 2.4, cls: 'yt-plus-sparkle-2' },
        { x: 63.3, y: 1.4, r: 1.9, cls: 'yt-plus-sparkle-3' },
    ];
    let ytPlusLogoSeq = 0;
    let ytPlusPrefsLoaded = false;
    let ytPlusPrefs = { theme: 'holo', motion: 'glide' };
    let ytPlusBoostPreviewTimer = null;
    let ytPlusBoostPreviewActive = false;
    let ytPlusMenuEl = null;

    function loadYouTubePlusPrefs() {
        if (ytPlusPrefsLoaded) return;
        ytPlusPrefsLoaded = true;
        try {
            const raw = pageWin.localStorage?.getItem(YT_PLUS_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (YT_PLUS_THEMES.some((t) => t.id === parsed.theme)) {
                    ytPlusPrefs.theme = parsed.theme;
                }
                if (YT_PLUS_MOTIONS.some((m) => m.id === parsed.motion)) {
                    ytPlusPrefs.motion = parsed.motion;
                }
            }
        } catch (_) {}
        applyYouTubePlusPrefsToDom();
    }

    function saveYouTubePlusPrefs() {
        try {
            pageWin.localStorage?.setItem(YT_PLUS_STORAGE_KEY, JSON.stringify(ytPlusPrefs));
        } catch (_) {}
        applyYouTubePlusPrefsToDom();
    }

    function applyYouTubePlusPrefsToDom() {
        const root = document.documentElement;
        if (!root) return;
        root.setAttribute('data-yt-plus-theme', ytPlusPrefs.theme);
        root.setAttribute('data-yt-plus-motion', ytPlusPrefs.motion);
    }

    function syncYouTubePlusBoostState() {
        const root = document.documentElement;
        if (!root) return;
        const shouldBoost = Boolean(state.isSwitching || ytPlusBoostPreviewActive);
        if (root.classList.contains('yt-plus-ad-boost') !== shouldBoost) {
            root.classList.toggle('yt-plus-ad-boost', shouldBoost);
        }
    }

    function triggerBoostPreview(durationMs = 3200) {
        ytPlusBoostPreviewActive = true;
        syncYouTubePlusBoostState();
        if (ytPlusBoostPreviewTimer) clearTimeout(ytPlusBoostPreviewTimer);
        ytPlusBoostPreviewTimer = setTimeout(() => {
            ytPlusBoostPreviewTimer = null;
            ytPlusBoostPreviewActive = false;
            syncYouTubePlusBoostState();
        }, durationMs);
    }

    function closeYouTubePlusMenu() {
        if (ytPlusMenuEl && ytPlusMenuEl.parentNode) {
            ytPlusMenuEl.parentNode.removeChild(ytPlusMenuEl);
        }
        ytPlusMenuEl = null;
    }

    function openYouTubePlusMenu(anchorRect) {
        closeYouTubePlusMenu();
        const menu = document.createElement('div');
        menu.id = 'yt-plus-logo-menu';

        const head = document.createElement('div');
        head.className = 'yt-plus-menu-head';
        const title = document.createElement('span');
        title.textContent = tr('YouTube Plus ロゴ設定', 'YouTube Plus logo settings');
        const hint = document.createElement('span');
        hint.className = 'yt-plus-menu-hint';
        hint.textContent = tr('Shift+右クリックで通常', 'Shift+right-click for default menu');
        head.appendChild(title);
        head.appendChild(hint);
        menu.appendChild(head);

        const themeLabel = document.createElement('div');
        themeLabel.className = 'yt-plus-menu-label';
        themeLabel.textContent = tr('カラーテーマ', 'Color theme');
        menu.appendChild(themeLabel);

        const themeGrid = document.createElement('div');
        themeGrid.className = 'yt-plus-menu-grid';
        for (const t of YT_PLUS_THEMES) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `yt-plus-menu-btn${ytPlusPrefs.theme === t.id ? ' active' : ''}`;
            const dot = document.createElement('span');
            dot.className = 'yt-plus-menu-dot';
            dot.style.background = t.swatch;
            const txt = document.createElement('span');
            txt.textContent = tr(...t.label);
            btn.appendChild(dot);
            btn.appendChild(txt);
            btn.addEventListener('click', () => {
                ytPlusPrefs.theme = t.id;
                saveYouTubePlusPrefs();
                openYouTubePlusMenu(anchorRect);
            });
            themeGrid.appendChild(btn);
        }
        menu.appendChild(themeGrid);

        const motionLabel = document.createElement('div');
        motionLabel.className = 'yt-plus-menu-label';
        motionLabel.textContent = tr('切り替えモーション', 'Transition');
        menu.appendChild(motionLabel);

        const motionRow = document.createElement('div');
        motionRow.className = 'yt-plus-menu-row';
        for (const m of YT_PLUS_MOTIONS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `yt-plus-menu-btn${ytPlusPrefs.motion === m.id ? ' active' : ''}`;
            btn.textContent = tr(...m.label);
            btn.addEventListener('click', () => {
                ytPlusPrefs.motion = m.id;
                saveYouTubePlusPrefs();
                openYouTubePlusMenu(anchorRect);
            });
            motionRow.appendChild(btn);
        }
        menu.appendChild(motionRow);

        const boostBtn = document.createElement('button');
        boostBtn.type = 'button';
        boostBtn.className = 'yt-plus-menu-boost';
        boostBtn.textContent = tr('⚡ 広告ブースト演出をプレビュー（3秒）', '⚡ Preview ad boost effect (3s)');
        boostBtn.addEventListener('click', () => {
            triggerBoostPreview(3200);
            closeYouTubePlusMenu();
        });
        menu.appendChild(boostBtn);

        const left = Math.max(8, Math.min(anchorRect.left, (pageWin.innerWidth || 1000) - 252));
        const top = Math.max(8, anchorRect.bottom + 8);
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;

        (document.body || document.documentElement).appendChild(menu);
        ytPlusMenuEl = menu;
    }

    document.addEventListener(
        'pointerdown',
        (e) => {
            if (ytPlusMenuEl && !ytPlusMenuEl.contains(e.target)) {
                closeYouTubePlusMenu();
            }
        },
        true
    );

    document.addEventListener(
        'keydown',
        (e) => {
            if (e.key === 'Escape' && ytPlusMenuEl) {
                closeYouTubePlusMenu();
            }
        },
        true
    );

    function createPlusSvgEl(tag, attrs) {
        const el = document.createElementNS(YT_PLUS_SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) {
            el.setAttribute(k, v);
        }
        return el;
    }

    function buildSparklePath(r) {
        const c = (r * 0.24).toFixed(2);
        const k = (r * 0.08).toFixed(2);
        const R = r.toFixed(2);
        return `M0 -${R} C${k} -${c} ${c} -${k} ${R} 0 C${c} ${k} ${k} ${c} 0 ${R} C-${k} ${c} -${c} ${k} -${R} 0 C-${c} -${k} -${k} -${c} 0 -${R} Z`;
    }

    function enhanceCountryCode(renderer) {
        if (!renderer) return;
        const cc = renderer.querySelector('#country-code');
        if (!cc || cc.getAttribute('data-yt-plus-cc') === '1') return;
        const origText = (cc.textContent || '').trim();
        if (!origText) return;

        cc.setAttribute('data-yt-plus-cc', '1');
        cc.classList.add('yt-plus-cc-enhanced');
        cc.textContent = '';

        const origSpan = document.createElement('span');
        origSpan.className = 'yt-plus-cc-orig';
        origSpan.textContent = origText;

        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'yt-plus-cc-badge';
        badgeSpan.textContent = '+';

        cc.appendChild(origSpan);
        cc.appendChild(badgeSpan);
    }

    function applyYouTubePlusLogo() {
        if (state.disabledForPremium || checkAndHandlePremium()) return;
        loadYouTubePlusPrefs();
        syncYouTubePlusBoostState();

        const svgs = document.querySelectorAll('ytd-logo #logo-icon svg');
        if (!svgs.length) return;

        const reduceMotion =
            typeof pageWin.matchMedia === 'function' &&
            pageWin.matchMedia('(prefers-reduced-motion: reduce)').matches;

        for (const svg of svgs) {
            // YouTube Premium ロゴには一切干渉しない
            if (svg.closest('ytd-logo[is-red-logo]') || /^yt-ringo2-red-svg/i.test(svg.id || '')) {
                checkAndHandlePremium();
                return;
            }
            const renderer = svg.closest('ytd-topbar-logo-renderer');
            if (renderer) {
                enhanceCountryCode(renderer);
                if (renderer.getAttribute('data-yt-plus-ctx') !== '1') {
                    renderer.setAttribute('data-yt-plus-ctx', '1');
                    renderer.addEventListener('contextmenu', (e) => {
                        if (state.disabledForPremium || e.shiftKey) return;
                        e.preventDefault();
                        e.stopPropagation();
                        openYouTubePlusMenu(renderer.getBoundingClientRect());
                    });
                }
            }

            if (svg.getAttribute('data-yt-plus-applied') === '1') continue;

            const directGroups = svg.querySelectorAll(':scope > g');
            const playIconGroup = directGroups[0];
            const ytWordmark =
                svg.querySelector('g[id^="youtube-paths"]') || directGroups[1];
            const vb = (svg.getAttribute('viewBox') || '').trim();
            const isStandardWordmark =
                !!ytWordmark &&
                (vb === '0 0 93 20' ||
                    vb === '0 0 90 20' ||
                    !!svg.querySelector('g[id^="youtube-paths"]'));
            if (!isStandardWordmark) continue;

            const seq = ++ytPlusLogoSeq;
            const holoGradId = `yt-plus-holo-${seq}`;
            const glintGradId = `yt-plus-glint-${seq}`;
            const playGlossId = `yt-plus-play-gloss-${seq}`;

            const defs = createPlusSvgEl('defs', { 'data-yt-plus-defs': '1' });

            // 1. 連続流動グラデーション（CSS変数により全4テーマへ即応）
            const holoGrad = createPlusSvgEl('linearGradient', {
                id: holoGradId,
                gradientUnits: 'userSpaceOnUse',
                spreadMethod: 'repeat',
                x1: '28',
                y1: '0',
                x2: '74',
                y2: '20',
            });
            for (const [offset, cls] of [
                ['0%', 'yt-plus-holo-0'],
                ['20%', 'yt-plus-holo-1'],
                ['42%', 'yt-plus-holo-2'],
                ['62%', 'yt-plus-holo-3'],
                ['82%', 'yt-plus-holo-4'],
                ['100%', 'yt-plus-holo-0'],
            ]) {
                holoGrad.appendChild(createPlusSvgEl('stop', { offset, class: cls }));
            }
            if (!reduceMotion) {
                holoGrad.appendChild(
                    createPlusSvgEl('animateTransform', {
                        attributeName: 'gradientTransform',
                        type: 'translate',
                        from: '0 0',
                        to: '46 0',
                        dur: '2.2s',
                        repeatCount: 'indefinite',
                    })
                );
            }
            defs.appendChild(holoGrad);

            // 2. 対角ホワイト・ダイヤモンドグリント（シマー）
            const glintGrad = createPlusSvgEl('linearGradient', {
                id: glintGradId,
                gradientUnits: 'userSpaceOnUse',
                x1: '36',
                y1: '0',
                x2: '56',
                y2: '20',
            });
            for (const [offset, opacity] of [
                ['0%', '0'],
                ['36%', '0'],
                ['50%', '0.98'],
                ['64%', '0'],
                ['100%', '0'],
            ]) {
                glintGrad.appendChild(
                    createPlusSvgEl('stop', {
                        offset,
                        'stop-color': '#FFFFFF',
                        'stop-opacity': opacity,
                    })
                );
            }
            if (!reduceMotion) {
                glintGrad.appendChild(
                    createPlusSvgEl('animateTransform', {
                        attributeName: 'gradientTransform',
                        type: 'translate',
                        values: '-48 0; -48 0; 52 0; 52 0',
                        keyTimes: '0; 0.12; 0.55; 1',
                        keySplines: '0 0 1 1; 0.25 0.8 0.25 1; 0 0 1 1',
                        calcMode: 'spline',
                        dur: '2.6s',
                        repeatCount: 'indefinite',
                    })
                );
            }
            defs.appendChild(glintGrad);

            // 3. 再生アイコンのレーザーグロス
            if (playIconGroup && !reduceMotion) {
                const playGloss = createPlusSvgEl('linearGradient', {
                    id: playGlossId,
                    gradientUnits: 'userSpaceOnUse',
                    x1: '0',
                    y1: '0',
                    x2: '24',
                    y2: '20',
                });
                for (const [offset, opacity] of [
                    ['0%', '0'],
                    ['38%', '0'],
                    ['50%', '0.78'],
                    ['62%', '0'],
                    ['100%', '0'],
                ]) {
                    playGloss.appendChild(
                        createPlusSvgEl('stop', {
                            offset,
                            'stop-color': '#FFFFFF',
                            'stop-opacity': opacity,
                        })
                    );
                }
                playGloss.appendChild(
                    createPlusSvgEl('animateTransform', {
                        attributeName: 'gradientTransform',
                        type: 'translate',
                        values: '-34 0; -34 0; 38 0; 38 0',
                        keyTimes: '0; 0.47; 0.52; 1',
                        keySplines: '0 0 1 1; 0.3 0.8 0.2 1; 0 0 1 1',
                        calcMode: 'spline',
                        dur: '20s',
                        repeatCount: 'indefinite',
                    })
                );
                defs.appendChild(playGloss);

                const playPaths = playIconGroup.querySelectorAll('path');
                if (playPaths.length >= 2) {
                    const glossOverlay = playPaths[0].cloneNode(false);
                    glossOverlay.setAttribute('fill', `url(#${playGlossId})`);
                    glossOverlay.setAttribute('data-yt-plus-gloss', '1');
                    playIconGroup.insertBefore(glossOverlay, playPaths[1]);
                }
            }

            // 5. YouTube 本家ワードマークへ CSS アニメーションクラスを付与
            ytWordmark.classList.add('yt-plus-yt-wordmark');

            // 5. Plus ワードマーク（1文字ずつスタッガー + 3種モーション切替対応）
            const plusContainer = createPlusSvgEl('g', {
                class: 'yt-plus-wordmark',
            });

            YT_PLUS_GLYPHS.forEach((glyph, i) => {
                const letterGroup = createPlusSvgEl('g', {
                    class: `yt-plus-letter yt-plus-letter-${i}`,
                });
                const baseAttrs = { d: glyph.d, fill: `url(#${holoGradId})` };
                if (glyph.fillRule) baseAttrs['fill-rule'] = glyph.fillRule;
                letterGroup.appendChild(createPlusSvgEl('path', baseAttrs));

                if (!reduceMotion) {
                    const glintAttrs = { d: glyph.d, fill: `url(#${glintGradId})` };
                    if (glyph.fillRule) glintAttrs['fill-rule'] = glyph.fillRule;
                    letterGroup.appendChild(createPlusSvgEl('path', glintAttrs));
                }
                plusContainer.appendChild(letterGroup);
            });

            // 7. ルミナス・エネルギーアンダーライン
            plusContainer.appendChild(
                createPlusSvgEl('rect', {
                    class: 'yt-plus-energy-bar',
                    x: '31.5',
                    y: '20.8',
                    width: '33',
                    height: '1.4',
                    rx: '0.7',
                    fill: `url(#${holoGradId})`,
                })
            );

            // 7. 3連スパークル・コンステレーション
            const sparkleGroup = createPlusSvgEl('g', {
                class: 'yt-plus-sparkles',
            });
            YT_PLUS_SPARKLES.forEach((sp, idx) => {
                const anchor = createPlusSvgEl('g', {
                    transform: `translate(${sp.x}, ${sp.y})`,
                });
                const inner = createPlusSvgEl('g', {
                    class: `yt-plus-sparkle-inner yt-plus-sparkle-idx-${idx}`,
                });
                inner.appendChild(
                    createPlusSvgEl('path', {
                        d: buildSparklePath(sp.r),
                        class: sp.cls,
                    })
                );
                anchor.appendChild(inner);
                sparkleGroup.appendChild(anchor);
            });

            svg.setAttribute('data-yt-plus-applied', '1');
            svg.appendChild(defs);
            svg.appendChild(plusContainer);
            svg.appendChild(sparkleGroup);
        }
    }

    function resetPlayClock(baseSec) {
        state.accumulatedPlaySec = baseSec;
        state.lastClockTickMs = Date.now();
    }

    function advancePlayClock() {
        const now = Date.now();
        if (
            state.lastClockTickMs > 0 &&
            !state.userPausedPreview &&
            state.previewMode !== 'ended' &&
            state.previewMode !== 'restricted'
        ) {
            const deltaSec = Math.max(0, (now - state.lastClockTickMs) / 1000);
            state.accumulatedPlaySec += deltaSec * (state.savedMain.playbackRate || 1);
        }
        state.lastClockTickMs = now;
    }

    // =========================================================================
    // YouTube 2026 Delhi Modern (ytp-delhi-modern) SVG アイコン & オーバーレイUI構築
    //   - Trusted Types CSP 準拠のため createElementNS のみで SVG を生成
    // =========================================================================

    const YT_SVG_PATHS = {
        PAUSE: 'M 12.75 4.5 L 9.75 4.5 C 9.15 4.5 8.58 4.73 8.15 5.15 C 7.73 5.58 7.5 6.15 7.5 6.75 L 7.5 29.25 C 7.5 29.84 7.73 30.41 8.15 30.84 C 8.58 31.26 9.15 31.5 9.75 31.5 L 12.75 31.5 C 13.34 31.5 13.91 31.26 14.34 30.84 C 14.76 30.41 15 29.84 15 29.25 L 15 6.75 C 15 6.15 14.76 5.58 14.34 5.15 C 13.91 4.73 13.34 4.5 12.75 4.5 Z M 26.25 4.5 L 23.25 4.5 C 22.65 4.5 22.08 4.73 21.65 5.15 C 21.23 5.58 21 6.15 21 6.75 V 29.25 C 21 29.84 21.23 30.41 21.65 30.84 C 22.08 31.26 22.65 31.5 23.25 31.5 L 26.25 31.5 C 26.84 31.5 27.41 31.26 27.84 30.84 C 28.26 30.41 28.5 29.84 28.5 29.25 V 6.75 C 28.5 6.15 28.26 5.58 27.84 5.15 C 27.41 4.73 26.84 4.5 26.25 4.5 Z',
        PLAY: 'M 10.5 6.8 C 10.5 5.2 12.25 4.22 13.62 5.05 L 30.12 16.25 C 31.38 17.05 31.38 18.95 30.12 19.75 L 13.62 30.95 C 12.25 31.78 10.5 30.8 10.5 29.2 Z',
        VOL_SPEAKER:
            'M 11.60 2.08 L 11.48 2.14 L 3.91 6.68 C 3.02 7.21 2.28 7.97 1.77 8.87 C 1.26 9.77 1.00 10.79 1 11.83 V 12.16 L 1.01 12.56 C 1.07 13.52 1.37 14.46 1.87 15.29 C 2.38 16.12 3.08 16.81 3.91 17.31 L 11.48 21.85 C 11.63 21.94 11.80 21.99 11.98 21.99 C 12.16 22.00 12.33 21.95 12.49 21.87 C 12.64 21.78 12.77 21.65 12.86 21.50 C 12.95 21.35 13 21.17 13 21 V 3 C 12.99 2.83 12.95 2.67 12.87 2.52 C 12.80 2.37 12.68 2.25 12.54 2.16 C 12.41 2.07 12.25 2.01 12.08 2.00 C 11.92 1.98 11.75 2.01 11.60 2.08 Z',
        VOL_SMALL:
            'M 15.53 7.05 C 15.35 7.22 15.25 7.45 15.24 7.70 C 15.23 7.95 15.31 8.19 15.46 8.38 L 15.53 8.46 L 15.70 8.64 C 16.09 9.06 16.39 9.55 16.61 10.08 L 16.70 10.31 C 16.90 10.85 17 11.42 17 12 L 16.99 12.24 C 16.96 12.73 16.87 13.22 16.70 13.68 L 16.61 13.91 C 16.36 14.51 15.99 15.07 15.53 15.53 C 15.35 15.72 15.25 15.97 15.26 16.23 C 15.26 16.49 15.37 16.74 15.55 16.92 C 15.73 17.11 15.98 17.21 16.24 17.22 C 16.50 17.22 16.76 17.12 16.95 16.95 C 17.6 16.29 18.11 15.52 18.46 14.67 L 18.59 14.35 C 18.82 13.71 18.95 13.03 18.99 12.34 L 19 12 C 18.99 11.19 18.86 10.39 18.59 9.64 L 18.46 9.32 C 18.15 8.57 17.72 7.89 17.18 7.3 L 16.95 7.05 L 16.87 6.98 C 16.68 6.82 16.43 6.74 16.19 6.75 C 15.94 6.77 15.71 6.87 15.53 7.05',
        VOL_BIG:
            'M18.36 4.22C18.18 4.39 18.08 4.62 18.07 4.87C18.05 5.12 18.13 5.36 18.29 5.56L18.36 5.63L18.66 5.95C19.36 6.72 19.91 7.60 20.31 8.55L20.47 8.96C20.82 9.94 21 10.96 21 11.99L20.98 12.44C20.94 13.32 20.77 14.19 20.47 15.03L20.31 15.44C19.86 16.53 19.19 17.52 18.36 18.36C18.17 18.55 18.07 18.80 18.07 19.07C18.07 19.33 18.17 19.59 18.36 19.77C18.55 19.96 18.80 20.07 19.07 20.07C19.33 20.07 19.59 19.96 19.77 19.77C20.79 18.75 21.61 17.54 22.16 16.20L22.35 15.70C22.72 14.68 22.93 13.62 22.98 12.54L23 12C22.99 10.73 22.78 9.48 22.35 8.29L22.16 7.79C21.67 6.62 20.99 5.54 20.15 4.61L19.77 4.22L19.70 4.15C19.51 3.99 19.26 3.91 19.02 3.93C18.77 3.94 18.53 4.04 18.36 4.22 Z',
        VOL_MUTED:
            'M11.60 2.08L11.48 2.14L3.91 6.68C3.02 7.21 2.28 7.97 1.77 8.87C1.26 9.77 1.00 10.79 1 11.83V12.16L1.01 12.56C1.07 13.52 1.37 14.46 1.87 15.29C2.38 16.12 3.08 16.81 3.91 17.31L11.48 21.85C11.63 21.94 11.80 21.99 11.98 21.99C12.16 22.00 12.33 21.95 12.49 21.87C12.64 21.78 12.77 21.65 12.86 21.50C12.95 21.35 13 21.17 13 21V3C12.99 2.83 12.95 2.67 12.87 2.52C12.80 2.37 12.68 2.25 12.54 2.16C12.41 2.07 12.25 2.01 12.08 2.00C11.92 1.98 11.75 2.01 11.60 2.08ZM4.94 8.4V8.40L11 4.76V19.23L4.94 15.6C4.38 15.26 3.92 14.80 3.58 14.25C3.24 13.70 3.05 13.07 3.00 12.43L3 12.17V11.83C2.99 11.14 3.17 10.46 3.51 9.86C3.85 9.25 4.34 8.75 4.94 8.4ZM21.29 8.29L19 10.58L16.70 8.29L16.63 8.22C16.43 8.07 16.19 7.99 15.95 8.00C15.70 8.01 15.47 8.12 15.29 8.29C15.12 8.47 15.01 8.70 15.00 8.95C14.99 9.19 15.07 9.43 15.22 9.63L15.29 9.70L17.58 12L15.29 14.29C15.19 14.38 15.12 14.49 15.06 14.61C15.01 14.73 14.98 14.87 14.98 15.00C14.98 15.13 15.01 15.26 15.06 15.39C15.11 15.51 15.18 15.62 15.28 15.71C15.37 15.81 15.48 15.88 15.60 15.93C15.73 15.98 15.86 16.01 15.99 16.01C16.12 16.01 16.26 15.98 16.38 15.93C16.50 15.87 16.61 15.80 16.70 15.70L19 13.41L21.29 15.70L21.36 15.77C21.56 15.93 21.80 16.01 22.05 15.99C22.29 15.98 22.53 15.88 22.70 15.70C22.88 15.53 22.98 15.29 22.99 15.05C23.00 14.80 22.93 14.56 22.77 14.36L22.70 14.29L20.41 12L22.70 9.70C22.80 9.61 22.87 9.50 22.93 9.38C22.98 9.26 23.01 9.12 23.01 8.99C23.01 8.86 22.98 8.73 22.93 8.60C22.88 8.48 22.81 8.37 22.71 8.28C22.62 8.18 22.51 8.11 22.39 8.06C22.26 8.01 22.13 7.98 22.00 7.98C21.87 7.98 21.73 8.01 21.61 8.06C21.49 8.12 21.38 8.19 21.29 8.29Z',
        SETTINGS:
            'M12.84 1H11.15C10.72 .99 10.30 1.14 9.95 1.40C9.60 1.66 9.35 2.02 9.23 2.44L9.19 2.61C9.11 3.00 8.96 3.38 8.73 3.71C8.51 4.04 8.22 4.33 7.89 4.55L7.75 4.64C7.37 4.85 6.96 4.98 6.53 5.02C6.11 5.06 5.68 5.01 5.27 4.87C4.86 4.73 4.42 4.73 4.00 4.86C3.59 5.00 3.23 5.26 2.99 5.62L2.89 5.77L2.05 7.23C1.82 7.63 1.73 8.10 1.81 8.55C1.88 9.01 2.12 9.43 2.47 9.73L2.58 9.84C3.15 10.39 3.50 11.15 3.50 12L3.49 12.16C3.47 12.56 3.37 12.95 3.19 13.31C3.01 13.67 2.77 13.99 2.47 14.26C2.12 14.56 1.88 14.98 1.81 15.43C1.73 15.89 1.82 16.36 2.05 16.76L2.89 18.22L2.99 18.37C3.24 18.73 3.59 18.99 4.01 19.13C4.42 19.26 4.86 19.26 5.27 19.12L5.42 19.07C5.81 18.96 6.21 18.93 6.61 18.98C7.01 19.03 7.40 19.15 7.75 19.36L7.89 19.44C8.22 19.66 8.51 19.95 8.73 20.28C8.96 20.61 9.11 20.99 9.19 21.38C9.28 21.84 9.52 22.24 9.88 22.54C10.24 22.83 10.69 23.00 11.15 23H12.84C13.30 23.00 13.75 22.83 14.11 22.54C14.47 22.24 14.71 21.84 14.80 21.38C14.89 20.96 15.06 20.56 15.31 20.21C15.55 19.86 15.88 19.57 16.25 19.36L16.39 19.28C16.75 19.10 17.14 18.99 17.54 18.96C17.94 18.94 18.34 18.99 18.72 19.12L18.89 19.17C19.31 19.27 19.75 19.24 20.15 19.07C20.55 18.90 20.88 18.60 21.10 18.23L21.95 16.76C22.18 16.36 22.26 15.89 22.19 15.43C22.11 14.98 21.88 14.56 21.53 14.26C21.23 13.99 20.98 13.67 20.80 13.31C20.63 12.95 20.52 12.56 20.50 12.16L20.50 12C20.50 11.57 20.59 11.14 20.77 10.75C20.94 10.36 21.20 10.01 21.53 9.73C21.88 9.43 22.11 9.01 22.19 8.55C22.26 8.10 22.18 7.63 21.95 7.23L21.10 5.76C20.88 5.39 20.55 5.09 20.15 4.92C19.76 4.75 19.31 4.72 18.89 4.82L18.72 4.87C18.34 5.00 17.94 5.05 17.54 5.03C17.14 5.00 16.75 4.89 16.4 4.71L16.25 4.63C15.88 4.42 15.56 4.13 15.31 3.78C15.06 3.43 14.89 3.03 14.80 2.61C14.71 2.15 14.47 1.74 14.11 1.45C13.75 1.16 13.30 .99 12.84 1ZM11.15 3H12.84C12.98 3.70 13.26 4.36 13.68 4.94C14.09 5.52 14.63 6.01 15.25 6.37C15.87 6.72 16.55 6.94 17.26 7.01C17.97 7.08 18.69 6.99 19.37 6.76L20.21 8.23C19.67 8.69 19.24 9.27 18.94 9.92C18.65 10.57 18.50 11.28 18.5 12C18.50 12.71 18.65 13.42 18.95 14.07C19.24 14.72 19.67 15.29 20.21 15.76L19.37 17.23C18.69 16.99 17.97 16.91 17.26 16.98C16.55 17.05 15.86 17.27 15.25 17.63C14.63 17.98 14.09 18.47 13.68 19.05C13.26 19.63 12.98 20.29 12.84 21H11.15C11.01 20.29 10.73 19.63 10.31 19.05C9.90 18.47 9.36 17.98 8.75 17.62C8.13 17.27 7.44 17.05 6.73 16.98C6.02 16.91 5.30 16.99 4.62 17.23L3.78 15.76C4.32 15.29 4.75 14.71 5.05 14.06C5.34 13.41 5.49 12.71 5.5 12C5.50 11.28 5.34 10.57 5.05 9.92C4.75 9.27 4.32 8.69 3.78 8.23L4.62 6.76C5.30 7.00 6.02 7.08 6.73 7.01C7.44 6.94 8.13 6.72 8.75 6.37C9.36 6.01 9.90 5.52 10.31 4.94C10.73 4.36 11.01 3.70 11.15 3ZM12.00 8C10.94 8 9.92 8.42 9.17 9.17C8.42 9.92 8.00 10.93 8.00 12C8.00 13.06 8.42 14.07 9.17 14.82C9.92 15.57 10.94 16 12.00 16C13.06 16 14.08 15.57 14.83 14.82C15.58 14.07 16.00 13.06 16.00 12C16.00 10.93 15.58 9.92 14.83 9.17C14.08 8.42 13.06 8 12.00 8ZM12.00 10H12L12.20 10.01C12.69 10.06 13.15 10.29 13.48 10.65C13.81 11.02 14.00 11.50 14 12L13.99 12.20C13.95 12.58 13.80 12.95 13.55 13.25C13.31 13.55 12.98 13.78 12.62 13.90C12.25 14.02 11.85 14.03 11.48 13.93C11.11 13.83 10.77 13.62 10.51 13.34C10.25 13.05 10.08 12.69 10.02 12.31C9.96 11.93 10.01 11.54 10.17 11.18C10.32 10.83 10.58 10.53 10.91 10.32C11.23 10.11 11.61 10.00 12 10',
        SUBTITLES:
            'M21.20 3.01L21 3H3L2.79 3.01C2.30 3.06 1.84 3.29 1.51 3.65C1.18 4.02 .99 4.50 1 5V19L1.01 19.20C1.05 19.66 1.26 20.08 1.58 20.41C1.91 20.73 2.33 20.94 2.79 20.99L3 21H21L21.20 20.98C21.66 20.94 22.08 20.73 22.41 20.41C22.73 20.08 22.94 19.66 22.99 19.20L23 19V5C23.00 4.50 22.81 4.02 22.48 3.65C22.15 3.29 21.69 3.06 21.20 3.01ZM3 19V5H21V19H3ZM8 11H6C5.73 11 5.48 11.10 5.29 11.29C5.10 11.48 5 11.73 5 12C5 12.26 5.10 12.51 5.29 12.70C5.48 12.89 5.73 13 6 13H8C8.26 13 8.51 12.89 8.70 12.70C8.89 12.51 9 12.26 9 12C9 11.73 8.89 11.48 8.70 11.29C8.51 11.10 8.26 11 8 11ZM18 11H12C11.73 11 11.48 11.10 11.29 11.29C11.10 11.48 11 11.73 11 12C11 12.26 11.10 12.51 11.29 12.70C11.48 12.89 11.73 13 12 13H18C18.26 13 18.51 12.89 18.70 12.70C18.89 12.51 19 12.26 19 12C19 11.73 18.89 11.48 18.70 11.29C18.51 11.10 18.26 11 18 11ZM18 15H16C15.73 15 15.48 15.10 15.29 15.29C15.10 15.48 15 15.73 15 16C15 16.26 15.10 16.51 15.29 16.70C15.48 16.89 15.73 17 16 17H18C18.26 17 18.51 16.89 18.70 16.70C18.89 16.51 19 16.26 19 16C19 15.73 18.89 15.48 18.70 15.29C18.51 15.10 18.26 15 18 15ZM12 15H6C5.73 15 5.48 15.10 5.29 15.29C5.10 15.48 5 15.73 5 16C5 16.26 5.10 16.51 5.29 16.70C5.48 16.89 5.73 17 6 17H12C12.26 17 12.51 16.89 12.70 16.70C12.89 16.51 13 16.26 13 16C13 15.73 12.89 15.48 12.70 15.29C12.51 15.10 12.26 15 12 15Z',
        THEATER:
            'M21.20 3.01L21 3H3L2.79 3.01C2.30 3.06 1.84 3.29 1.51 3.65C1.18 4.02 .99 4.50 1 5V19L1.01 19.20C1.05 19.66 1.26 20.08 1.58 20.41C1.91 20.73 2.33 20.94 2.79 20.99L3 21H21L21.20 20.98C21.66 20.94 22.08 20.73 22.41 20.41C22.73 20.08 22.94 19.66 22.99 19.20L23 19V5C23.00 4.50 22.81 4.02 22.48 3.65C22.15 3.29 21.69 3.06 21.20 3.01ZM3 15V5H21V15H3ZM7.87 6.72L7.79 6.79L4.58 10L7.79 13.20C7.88 13.30 7.99 13.37 8.11 13.43C8.23 13.48 8.37 13.51 8.50 13.51C8.63 13.51 8.76 13.48 8.89 13.43C9.01 13.38 9.12 13.31 9.21 13.21C9.31 13.12 9.38 13.01 9.43 12.89C9.48 12.76 9.51 12.63 9.51 12.50C9.51 12.37 9.48 12.23 9.43 12.11C9.37 11.99 9.30 11.88 9.20 11.79L7.41 10L9.20 8.20L9.27 8.13C9.42 7.93 9.50 7.69 9.48 7.45C9.47 7.20 9.36 6.97 9.19 6.80C9.02 6.63 8.79 6.52 8.54 6.51C8.30 6.49 8.06 6.57 7.87 6.72ZM14.79 6.79C14.60 6.98 14.50 7.23 14.50 7.5C14.50 7.76 14.60 8.01 14.79 8.20L16.58 10L14.79 11.79L14.72 11.86C14.57 12.06 14.49 12.30 14.50 12.54C14.51 12.79 14.62 13.02 14.79 13.20C14.97 13.37 15.20 13.48 15.45 13.49C15.69 13.50 15.93 13.42 16.13 13.27L16.20 13.20L19.41 10L16.20 6.79C16.01 6.60 15.76 6.50 15.5 6.50C15.23 6.50 14.98 6.60 14.79 6.79ZM3 19V17H21V19H3Z',
        FULLSCREEN:
            'M10 3H3V10C3 10.26 3.10 10.51 3.29 10.70C3.48 10.89 3.73 11 4 11C4.26 11 4.51 10.89 4.70 10.70C4.89 10.51 5 10.26 5 10V6.41L9.29 10.70L9.36 10.77C9.56 10.92 9.80 11.00 10.04 10.99C10.29 10.98 10.52 10.87 10.70 10.70C10.87 10.52 10.98 10.29 10.99 10.04C11.00 9.80 10.92 9.56 10.77 9.36L10.70 9.29L6.41 5H10C10.26 5 10.51 4.89 10.70 4.70C10.89 4.51 11 4.26 11 4C11 3.73 10.89 3.48 10.70 3.29C10.51 3.10 10.26 3 10 3ZM20 13C19.73 13 19.48 13.10 19.29 13.29C19.10 13.48 19 13.73 19 14V17.58L14.70 13.29L14.63 13.22C14.43 13.07 14.19 12.99 13.95 13.00C13.70 13.01 13.47 13.12 13.29 13.29C13.12 13.47 13.01 13.70 13.00 13.95C12.99 14.19 13.07 14.43 13.22 14.63L13.29 14.70L17.58 19H14C13.73 19 13.48 19.10 13.29 19.29C13.10 19.48 13 19.73 13 20C13 20.26 13.10 20.51 13.29 20.70C13.48 20.89 13.73 21 14 21H21V14C21 13.73 20.89 13.48 20.70 13.29C20.51 13.10 20.26 13 20 13Z',
        MINI_EXPAND: 'M14 3h7v7h-2V6.4l-9.3 9.3-1.4-1.4L17.6 5H14V3ZM5 5h5v2H5v12h12v-5h2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
        MINI_CLOSE: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4Z',
        EXIT_FULLSCREEN:
            'M4 11H11V4C11 3.45 10.55 3 10 3C9.45 3 9 3.45 9 4V7.59L4.71 3.29C4.32 2.9 3.68 2.9 3.29 3.29C2.9 3.68 2.9 4.32 3.29 4.71L7.59 9H4C3.45 9 3 9.45 3 10C3 10.55 3.45 11 4 11ZM20 13H13V20C13 20.55 13.45 21 14 21C14.55 21 15 20.55 15 20V16.41L19.29 20.71C19.68 21.1 20.32 21.1 20.71 20.71C21.1 20.32 21.1 19.68 20.71 19.29L16.41 15H20C20.55 15 21 14.55 21 14C21 13.45 20.55 13 20 13Z',
    };

    function createSvgNode(tag, attrs = {}) {
        const node = document.createElementNS
            ? document.createElementNS('http://www.w3.org/2000/svg', tag)
            : document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            node.setAttribute(k, String(v));
        }
        return node;
    }

    function createIconSvg(viewBox, pathDefs) {
        const svg = createSvgNode('svg', { viewBox, width: '24', height: '24', 'aria-hidden': 'true' });
        for (const def of pathDefs) {
            const p = createSvgNode('path', typeof def === 'string' ? { d: def, fill: '#fff' } : Object.assign({ fill: '#fff' }, def));
            svg.appendChild(p);
        }
        return svg;
    }

    function updatePlayPauseIconUI(isPaused) {
        if (!ui?.playPausePath) return;
        ui.playPausePath.setAttribute('d', isPaused ? YT_SVG_PATHS.PLAY : YT_SVG_PATHS.PAUSE);
        ui.playPauseBtn.setAttribute('data-tooltip', isPaused ? tr('再生（k）', 'Play (k)') : tr('一時停止（k）', 'Pause (k)'));
        ui.playPauseBtn.setAttribute('aria-label', isPaused ? tr('再生（k）', 'Play (k)') : tr('一時停止（k）', 'Pause (k)'));
        if (ui.liveBadgeBtn) {
            if (isPaused) ui.liveBadgeBtn.classList.add('behind');
            else ui.liveBadgeBtn.classList.remove('behind');
        }
    }

    function flashCenterBezel(isPaused) {
        if (!ui?.bezel || !ui?.bezelPath) return;
        ui.bezelPath.setAttribute('d', isPaused ? YT_SVG_PATHS.PAUSE : YT_SVG_PATHS.PLAY);
        ui.bezel.classList.remove('animate');
        // reflow 強制で連続クリック時もアニメーションを再発火
        void ui.bezel.offsetWidth;
        ui.bezel.classList.add('animate');
    }

    function updateVolumeIconAndBarUI(wasMuted, volume) {
        if (!ui) return;
        const effectiveVol = wasMuted ? 0 : Math.max(0, Math.min(100, volume));
        ui.volumeSlider.value = String(effectiveVol);
        if (ui.volFill) ui.volFill.style.width = `${effectiveVol}%`;
        if (ui.volHandle) ui.volHandle.style.left = `${effectiveVol}%`;
        if (ui.volMutedSvg && ui.volActiveSvg) {
            const isSilent = effectiveVol === 0;
            ui.volMutedSvg.style.display = isSilent ? 'block' : 'none';
            ui.volActiveSvg.style.display = isSilent ? 'none' : 'block';
            if (ui.volBigRipple) {
                ui.volBigRipple.style.display = effectiveVol >= 50 ? '' : 'none';
            }
        }
        ui.muteBtn.setAttribute('data-tooltip', effectiveVol === 0 ? tr('ミュート解除（m）', 'Unmute (m)') : tr('ミュート（消音）（m）', 'Mute (m)'));
        ui.muteBtn.setAttribute('aria-label', effectiveVol === 0 ? tr('ミュート解除（m）', 'Unmute (m)') : tr('ミュート（消音）（m）', 'Mute (m)'));
    }

    function updateFullscreenIconUI() {
        if (!ui?.fullscreenPath) return;
        const isFs = Boolean(document.fullscreenElement);
        ui.fullscreenPath.setAttribute('d', isFs ? YT_SVG_PATHS.EXIT_FULLSCREEN : YT_SVG_PATHS.FULLSCREEN);
        ui.fullscreenBtn.setAttribute('data-tooltip', isFs ? tr('全画面の終了（f）', 'Exit full screen (f)') : tr('全画面（f）', 'Full screen (f)'));
        ui.fullscreenBtn.setAttribute('aria-label', isFs ? tr('全画面の終了（f）', 'Exit full screen (f)') : tr('全画面（f）', 'Full screen (f)'));
    }

    function updateSpeedMenuUI(rate) {
        if (!ui) return;
        if (ui.speedTag) {
            if (rate && Math.abs(rate - 1) > 0.01) {
                ui.speedTag.textContent = `${rate}x`;
                ui.speedTag.classList.add('visible');
            } else {
                ui.speedTag.textContent = '';
                ui.speedTag.classList.remove('visible');
            }
        }
        if (ui.speedMenuItems) {
            for (const item of ui.speedMenuItems) {
                item.checkEl.textContent = Math.abs(item.rate - rate) < 0.01 ? '✓' : '';
            }
        }
    }

    function setSettingsMenuOpen(open) {
        if (!ui?.settingsMenu) return;
        if (open) {
            ui.settingsMenu.classList.add('open');
            ui.settingsBtn.classList.add('settings-open');
            ui.overlay.classList.remove('controls-hidden', 'idle-cursor');
        } else {
            ui.settingsMenu.classList.remove('open');
            ui.settingsBtn.classList.remove('settings-open');
        }
    }

    function captureMainVideoFrame(mainVideo, videoId) {
        if (!mainVideo || !videoId || mainVideo.readyState < 2 || mainVideo.paused) return;
        const now = Date.now();
        // 広告終了直後の MSE 切替中（2秒以内）は GPU readback を絶対に走らせない
        if (state.lastAdEndMs > 0 && now - state.lastAdEndMs < 2000) return;
        if (state.lastFrameVideoId === videoId && now - state.lastFrameCaptureMs < 1500) return;

        const vw = mainVideo.videoWidth || 0;
        const vh = mainVideo.videoHeight || 0;
        if (vw < 16 || vh < 16) return;

        state.lastFrameCaptureMs = now;
        const runCapture = () => {
            if (state.isSwitching || mainVideo.paused || mainVideo.readyState < 2) return;
            try {
                if (!captureCanvas) {
                    captureCanvas = document.createElement('canvas');
                }
                const maxW = 320;
                const scale = vw > maxW ? maxW / vw : 1;
                const cw = Math.max(16, Math.round(vw * scale));
                const ch = Math.max(16, Math.round(vh * scale));
                if (captureCanvas.width !== cw) captureCanvas.width = cw;
                if (captureCanvas.height !== ch) captureCanvas.height = ch;
                const ctx = captureCanvas.getContext?.('2d');
                if (!ctx) return;
                ctx.drawImage(mainVideo, 0, 0, cw, ch);
                state.lastFrameVideoId = videoId;
            } catch (_) {}
        };

        if (typeof pageWin.requestIdleCallback === 'function') {
            pageWin.requestIdleCallback(runCapture, { timeout: 500 });
        } else {
            setTimeout(runCapture, 50);
        }
    }

    let posterFallbackTimer = null;

    function showPosterFrameForEntry(videoId) {
        if (!ui?.posterCanvas) return;
        if (posterFallbackTimer) {
            clearTimeout(posterFallbackTimer);
            posterFallbackTimer = null;
        }
        const poster = ui.posterCanvas;
        try {
            if (state.lastFrameVideoId === videoId && captureCanvas && captureCanvas.width > 0 && captureCanvas.height > 0) {
                // 途中広告（直前フレーム保持あり）は即座に静止画を当てて完全シームレス化
                poster.style.backgroundImage = 'none';
                poster.width = captureCanvas.width;
                poster.height = captureCanvas.height;
                const ctx = poster.getContext?.('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, poster.width, poster.height);
                    ctx.drawImage(captureCanvas, 0, 0);
                    poster.classList.remove('hidden');
                    return;
                }
            }
        } catch (_) {}

        // プリロール広告（直前フレームなし）は一瞬だけサムネがチラつくのを防ぐため、
        // まずポスターを隠したまま即再生を試み、250ms 以上かかる場合のみサムネイルを表示する
        poster.classList.add('hidden');
        try {
            const ctx = poster.getContext?.('2d');
            if (ctx && poster.width > 0 && poster.height > 0) {
                ctx.clearRect(0, 0, poster.width, poster.height);
            }
        } catch (_) {}
        if (videoId) {
            const token = state.activeSessionToken;
            posterFallbackTimer = setTimeout(() => {
                posterFallbackTimer = null;
                if (state.isSwitching && state.activeSessionToken === token && ui?.posterCanvas) {
                    poster.style.backgroundImage = `url("https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg")`;
                    poster.classList.remove('hidden');
                }
            }, 250);
        }
    }

    function hidePosterFrame() {
        if (posterFallbackTimer) {
            clearTimeout(posterFallbackTimer);
            posterFallbackTimer = null;
        }
        if (ui?.posterCanvas) {
            ui.posterCanvas.classList.add('hidden');
        }
    }

    function hidePosterWhenVideoPaints(vid, sessionToken) {
        if (!vid || !ui?.posterCanvas) return;
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(fallbackTimer);
            vid.removeEventListener('playing', onReady);
            vid.removeEventListener('loadeddata', onReady);
            vid.removeEventListener('timeupdate', onReady);
            if (sessionToken === state.activeSessionToken) {
                hidePosterFrame();
            }
        };
        const onReady = () => {
            if (vid.readyState >= 2) finish();
        };
        const fallbackTimer = setTimeout(finish, 1200);
        if (typeof vid.requestVideoFrameCallback === 'function') {
            try {
                vid.requestVideoFrameCallback(() => finish());
            } catch (_) {}
        }
        vid.addEventListener('playing', onReady);
        vid.addEventListener('loadeddata', onReady);
        vid.addEventListener('timeupdate', onReady);
    }

    function ensureOverlayUI(moviePlayer) {
        if (!ui) {
            const gradTop = el('div', { className: 'yt-ad-ip-gradient-top' });
            const gradBottom = el('div', { className: 'yt-ad-ip-gradient-bottom' });

            const statusText = el('span', {
                className: 'yt-ad-ip-badge-text',
                textContent: getAdStatusTexts().playing,
            });
            const badge = el('div', { id: 'yt-ad-ip-ad-banner', className: 'yt-ad-ip-badge' }, [statusText]);
            const topLeft = el('div', { className: 'yt-ad-ip-top-left' }, [badge]);

            const skipBtn = el('button', {
                className: 'yt-ad-ip-pill-btn skip-ready',
                type: 'button',
                style: { display: 'none' },
                textContent: tr('スキップ ⏭', 'Skip ⏭'),
                onClick: (e) => {
                    e.stopPropagation();
                    const mp = getMoviePlayer();
                    const nativeBtn = findNativeSkipButton(mp);
                    if (nativeBtn) skipAdAutomatically(mp, getMainVideo(mp), nativeBtn, false);
                },
            });

            // ミニプレイヤー本来のボタンはオーバーレイの下に隠れるため、同じ操作のボタンを用意する
            const miniButton = (label, iconPath, nativeSelector) =>
                el(
                    'button',
                    {
                        className: 'yt-ad-ip-icon-btn yt-ad-ip-mini-btn',
                        type: 'button',
                        'aria-label': label,
                        title: label,
                        onClick: (e) => {
                            e.stopPropagation();
                            getMoviePlayer()?.querySelector(nativeSelector)?.click();
                        },
                    },
                    [createIconSvg('0 0 24 24', [iconPath])]
                );
            const miniExpandBtn = miniButton(
                tr('元のサイズに戻す（i）', 'Expand (i)'),
                YT_SVG_PATHS.MINI_EXPAND,
                '.ytp-miniplayer-expand-watch-page-button'
            );
            const miniCloseBtn = miniButton(
                tr('閉じる', 'Close'),
                YT_SVG_PATHS.MINI_CLOSE,
                '.ytp-miniplayer-close-button'
            );

            const topActions = el('div', { className: 'yt-ad-ip-top-actions' }, [skipBtn, miniExpandBtn, miniCloseBtn]);
            const topbar = el('div', { id: 'yt-ad-ip-topbar' }, [topLeft, topActions]);

            const bezelPath = createSvgNode('path', { d: YT_SVG_PATHS.PLAY, fill: '#fff' });
            const bezelSvg = createSvgNode('svg', { viewBox: '0 0 36 36', width: '28', height: '28' });
            bezelSvg.appendChild(bezelPath);
            const bezel = el('div', { id: 'yt-ad-ip-bezel' }, [bezelSvg]);

            const stage = el('div', {
                id: 'yt-ad-ip-stage',
                onClick: (e) => {
                    e.stopPropagation();
                    if (ui?.settingsMenu?.classList.contains('open')) {
                        setSettingsMenuOpen(false);
                        return;
                    }
                    if (isDirectVideoPreviewMode()) {
                        togglePreviewPlayPause();
                    }
                },
                onDblclick: (e) => {
                    e.stopPropagation();
                    toggleFullscreen(getMoviePlayer());
                },
            });

            const endedMainText = el('div', {
                textContent: tr('動画本編は終了しました（後広告の終了を待機中...）', 'The video has ended (waiting for the ad to finish...)'),
            });
            const diagText = el('div', { id: 'yt-ad-ip-diag', textContent: '' });
            const endedMsg = el('div', { id: 'yt-ad-ip-ended-msg' }, [endedMainText, diagText]);

            // YouTube 本家同等のインタラクティブプログレスバー
            const seekInput = el('input', {
                id: 'yt-ad-ip-seek',
                type: 'range',
                min: '0',
                max: '1000',
                value: '0',
                onInput: (e) => {
                    e.stopPropagation();
                    const dur = getPreviewDuration();
                    if (dur > 0) {
                        seekPreviewTo((Number(seekInput.value) / 1000) * dur);
                    }
                },
            });

            const progressLoad = el('div', { className: 'yt-ad-ip-progress-load' });
            const progressHover = el('div', { className: 'yt-ad-ip-progress-hover' });
            const progressPlay = el('div', { className: 'yt-ad-ip-progress-play' });
            const scrubber = el('div', { className: 'yt-ad-ip-scrubber' });
            const progressTrack = el('div', { className: 'yt-ad-ip-progress-track' }, [
                progressLoad,
                progressHover,
                progressPlay,
                scrubber,
            ]);
            const seekTooltip = el('div', { className: 'yt-ad-ip-seek-tooltip', textContent: '0:00' });
            const progressWrap = el('div', { className: 'yt-ad-ip-progress-wrap' }, [
                seekTooltip,
                progressTrack,
                seekInput,
            ]);

            let scrubbing = false;
            const calcRatioFromPointer = (clientX, rect) => {
                if (!rect || rect.width <= 0) return 0;
                return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
            };
            const applyProgressHover = (e) => {
                if (state.previewMode === 'live_dash' || state.isLiveStream) {
                    seekTooltip.classList.remove('visible');
                    return;
                }
                const rect = progressTrack.getBoundingClientRect?.();
                if (!rect || !rect.width) return;
                const ratio = calcRatioFromPointer(e.clientX, rect);
                progressHover.style.transform = `scaleX(${ratio})`;
                const dur = getPreviewDuration();
                if (dur > 0) {
                    seekTooltip.textContent = formatTime(ratio * dur);
                    const px = Math.max(24, Math.min(rect.width - 24, ratio * rect.width));
                    seekTooltip.style.left = `${px}px`;
                    seekTooltip.classList.add('visible');
                }
            };
            const applyProgressSeek = (e) => {
                if (state.previewMode === 'live_dash' || state.isLiveStream) return;
                const rect = progressTrack.getBoundingClientRect?.();
                const dur = getPreviewDuration();
                if (!rect || !rect.width || dur <= 0) return;
                const ratio = calcRatioFromPointer(e.clientX, rect);
                progressPlay.style.transform = `scaleX(${ratio})`;
                scrubber.style.left = `${ratio * 100}%`;
                seekInput.value = String(Math.round(ratio * 1000));
                seekPreviewTo(ratio * dur);
            };
            progressWrap.addEventListener('pointerdown', (e) => {
                e.stopPropagation();
                if (state.previewMode === 'live_dash' || state.isLiveStream) return;
                scrubbing = true;
                progressWrap.classList.add('dragging');
                try {
                    progressWrap.setPointerCapture?.(e.pointerId);
                } catch (_) {}
                applyProgressHover(e);
                applyProgressSeek(e);
            });
            progressWrap.addEventListener('pointermove', (e) => {
                applyProgressHover(e);
                if (scrubbing) applyProgressSeek(e);
            });
            const endScrub = () => {
                if (!scrubbing) return;
                scrubbing = false;
                progressWrap.classList.remove('dragging');
            };
            progressWrap.addEventListener('pointerup', endScrub);
            progressWrap.addEventListener('pointercancel', endScrub);

            // 左側: 再生/一時停止 (YouTube 2026 Delhi 円形ピル)
            const playPausePath = createSvgNode('path', { d: YT_SVG_PATHS.PAUSE, fill: '#fff' });
            const playPauseSvg = createSvgNode('svg', { viewBox: '0 0 36 36', width: '24', height: '24' });
            playPauseSvg.appendChild(playPausePath);
            const playPauseBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-play-btn',
                    className: 'yt-ad-ip-icon-btn play-circle',
                    type: 'button',
                    'data-tooltip': tr('一時停止（k）', 'Pause (k)'),
                    'aria-label': tr('一時停止（k）', 'Pause (k)'),
                    onClick: (e) => {
                        e.stopPropagation();
                        togglePreviewPlayPause();
                    },
                },
                [playPauseSvg]
            );

            // 左側: 水平ボリュームピル (YouTube Delhi 24x24 SVG + スライド展開バー)
            const volSpeakerPath = createSvgNode('path', { d: YT_SVG_PATHS.VOL_SPEAKER, fill: '#fff' });
            const volSmallRipple = createSvgNode('path', { d: YT_SVG_PATHS.VOL_SMALL, fill: '#fff' });
            const volBigRipple = createSvgNode('path', { d: YT_SVG_PATHS.VOL_BIG, fill: '#fff' });
            const volActiveSvg = createSvgNode('svg', { viewBox: '0 0 24 24', width: '24', height: '24' });
            volActiveSvg.appendChild(volSpeakerPath);
            volActiveSvg.appendChild(volSmallRipple);
            volActiveSvg.appendChild(volBigRipple);

            const volMutedSvg = createIconSvg('0 0 24 24', [YT_SVG_PATHS.VOL_MUTED]);
            volMutedSvg.style.display = 'none';

            const muteBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-mute-btn',
                    className: 'yt-ad-ip-icon-btn',
                    type: 'button',
                    'data-tooltip': tr('ミュート（消音）（m）', 'Mute (m)'),
                    'aria-label': tr('ミュート（消音）（m）', 'Mute (m)'),
                    onClick: (e) => {
                        e.stopPropagation();
                        togglePreviewMute();
                    },
                },
                [volActiveSvg, volMutedSvg]
            );

            const volumeSlider = el('input', {
                id: 'yt-ad-ip-volume',
                type: 'range',
                min: '0',
                max: '100',
                value: '100',
                onInput: (e) => {
                    e.stopPropagation();
                    setPreviewVolume(Number(volumeSlider.value));
                },
            });

            const volFill = el('div', { className: 'yt-ad-ip-vol-fill' });
            const volHandle = el('div', { className: 'yt-ad-ip-vol-handle' });
            const volTrack = el('div', { className: 'yt-ad-ip-vol-track' }, [volFill, volHandle]);
            const volSliderWrap = el('div', { className: 'yt-ad-ip-vol-slider' }, [volTrack, volumeSlider]);
            const volPanel = el('div', { className: 'yt-ad-ip-vol-panel' }, [volSliderWrap]);
            const volumePill = el('div', { className: 'yt-ad-ip-delhi-pill yt-ad-ip-volume-pill' }, [
                muteBtn,
                volPanel,
            ]);

            let draggingVol = false;
            const applyVolPointer = (e) => {
                const rect = volTrack.getBoundingClientRect?.();
                if (!rect || !rect.width) return;
                const ratio = calcRatioFromPointer(e.clientX, rect);
                setPreviewVolume(Math.round(ratio * 100));
            };
            volSliderWrap.addEventListener('pointerdown', (e) => {
                e.stopPropagation();
                draggingVol = true;
                volumePill.classList.add('dragging');
                try {
                    volSliderWrap.setPointerCapture?.(e.pointerId);
                } catch (_) {}
                applyVolPointer(e);
            });
            volSliderWrap.addEventListener('pointermove', (e) => {
                if (draggingVol) applyVolPointer(e);
            });
            const endVolDrag = () => {
                if (!draggingVol) return;
                draggingVol = false;
                volumePill.classList.remove('dragging');
            };
            volSliderWrap.addEventListener('pointerup', endVolDrag);
            volSliderWrap.addEventListener('pointercancel', endVolDrag);

            // 左側: 時間 / ライブバッジピル (.ytp-time-display)
            const timeCurrentEl = el('span', { className: 'yt-ad-ip-time-cur', textContent: '0:00' });
            const timeSepEl = el('span', { className: 'yt-ad-ip-time-sep', textContent: ' / ' });
            const timeDurationEl = el('span', { className: 'yt-ad-ip-time-dur', textContent: '0:00' });
            const vodTimeWrap = el('span', { className: 'yt-ad-ip-vod-time' }, [
                timeCurrentEl,
                timeSepEl,
                timeDurationEl,
            ]);
            const liveBadgeDot = el('span', { className: 'yt-ad-ip-live-badge-dot' });
            const liveBadgeText = el('span', { textContent: tr('ライブ', 'Live') });
            const liveBadgeBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-live-badge',
                    className: 'yt-ad-ip-live-badge',
                    type: 'button',
                    onClick: (e) => {
                        e.stopPropagation();
                        const vid = state.previewVideoEl;
                        if (vid) {
                            if (vid.buffered && vid.buffered.length > 0) {
                                const liveEnd = vid.buffered.end(vid.buffered.length - 1);
                                if (liveEnd > vid.currentTime + 1) {
                                    vid.currentTime = Math.max(vid.currentTime, liveEnd - 0.5);
                                }
                            }
                            if (vid.paused) togglePreviewPlayPause();
                        }
                    },
                },
                [liveBadgeDot, liveBadgeText]
            );
            const timePill = el('div', { className: 'yt-ad-ip-delhi-pill yt-ad-ip-time-pill' }, [
                vodTimeWrap,
                liveBadgeBtn,
            ]);

            // 右側 1本統合ピル: [自動再生] [字幕] [設定] [シアター] [全画面] (本家 2026 Delhi UI と同一配置)
            const autonavKnob = el('span', { className: 'yt-ad-ip-autonav-knob' });
            const autonavTrack = el('span', { className: 'yt-ad-ip-autonav-track' }, [autonavKnob]);
            const autonavBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-autonav-btn',
                    className: 'yt-ad-ip-icon-btn yt-ad-ip-autonav-btn',
                    type: 'button',
                    'data-tooltip': tr('自動再生', 'Autoplay'),
                    'aria-label': tr('自動再生', 'Autoplay'),
                    onClick: (e) => {
                        e.stopPropagation();
                        const nativeToggle = getMoviePlayer()?.querySelector('.ytp-autonav-toggle');
                        if (nativeToggle) {
                            try {
                                nativeToggle.click();
                            } catch (_) {}
                        }
                        autonavBtn.classList.toggle('on');
                    },
                },
                [autonavTrack]
            );

            const subtitlesSvg = createIconSvg('0 0 24 24', [YT_SVG_PATHS.SUBTITLES]);
            const subtitlesBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-subtitles-btn',
                    className: 'yt-ad-ip-icon-btn subtitles-dim',
                    type: 'button',
                    'data-tooltip': tr('字幕（c）', 'Subtitles (c)'),
                    'aria-label': tr('字幕（c）', 'Subtitles (c)'),
                    onClick: (e) => {
                        e.stopPropagation();
                        const nativeSub = getMoviePlayer()?.querySelector('.ytp-subtitles-button');
                        if (nativeSub) {
                            try {
                                nativeSub.click();
                            } catch (_) {}
                        }
                    },
                },
                [subtitlesSvg]
            );

            const settingsSvg = createIconSvg('0 0 24 24', [YT_SVG_PATHS.SETTINGS]);
            const speedTag = el('span', { className: 'yt-ad-ip-speed-tag', textContent: '' });
            const settingsBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-settings-btn',
                    className: 'yt-ad-ip-icon-btn',
                    type: 'button',
                    'data-tooltip': tr('設定', 'Settings'),
                    'aria-label': tr('設定', 'Settings'),
                    onClick: (e) => {
                        e.stopPropagation();
                        const isOpen = ui.settingsMenu.classList.contains('open');
                        setSettingsMenuOpen(!isOpen);
                    },
                },
                [settingsSvg, speedTag]
            );

            // 設定ポップアップメニュー
            const speedRates = [
                { rate: 0.5, label: '0.5' },
                { rate: 0.75, label: '0.75' },
                { rate: 1, label: tr('標準', 'Normal') },
                { rate: 1.25, label: '1.25' },
                { rate: 1.5, label: '1.5' },
                { rate: 1.75, label: '1.75' },
                { rate: 2, label: '2' },
            ];
            const speedMenuItems = [];
            const menuChildren = [el('div', { className: 'yt-ad-ip-menu-header', textContent: tr('再生速度', 'Playback speed') })];
            for (const entry of speedRates) {
                const checkEl = el('span', { className: 'yt-ad-ip-menu-check', textContent: '' });
                const leftSpan = el('span', {}, [checkEl, el('span', { textContent: entry.label })]);
                const itemBtn = el(
                    'button',
                    {
                        className: 'yt-ad-ip-menu-item',
                        type: 'button',
                        'data-rate': String(entry.rate),
                        onClick: (e) => {
                            e.stopPropagation();
                            setPreviewPlaybackRate(entry.rate);
                            setSettingsMenuOpen(false);
                        },
                    },
                    [leftSpan]
                );
                speedMenuItems.push({ rate: entry.rate, btn: itemBtn, checkEl });
                menuChildren.push(itemBtn);
            }
            const settingsMenu = el(
                'div',
                {
                    id: 'yt-ad-ip-settings-menu',
                    onClick: (e) => e.stopPropagation(),
                },
                menuChildren
            );

            // 右側: シアターモード + 全画面 ピル (.ytp-right-controls-right)
            const theaterSvg = createIconSvg('0 0 24 24', [YT_SVG_PATHS.THEATER]);
            const theaterBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-theater-btn',
                    className: 'yt-ad-ip-icon-btn',
                    type: 'button',
                    'data-tooltip': tr('シアター モード（t）', 'Theater mode (t)'),
                    'aria-label': tr('シアター モード（t）', 'Theater mode (t)'),
                    onClick: (e) => {
                        e.stopPropagation();
                        toggleTheaterMode(getMoviePlayer());
                    },
                },
                [theaterSvg]
            );

            const fullscreenPath = createSvgNode('path', { d: YT_SVG_PATHS.FULLSCREEN, fill: '#fff' });
            const fullscreenSvg = createSvgNode('svg', { viewBox: '0 0 24 24', width: '24', height: '24' });
            fullscreenSvg.appendChild(fullscreenPath);
            const fullscreenBtn = el(
                'button',
                {
                    id: 'yt-ad-ip-fullscreen-btn',
                    className: 'yt-ad-ip-icon-btn',
                    type: 'button',
                    'data-tooltip': tr('全画面（f）', 'Full screen (f)'),
                    'aria-label': tr('全画面（f）', 'Full screen (f)'),
                    onClick: (e) => {
                        e.stopPropagation();
                        toggleFullscreen(getMoviePlayer());
                    },
                },
                [fullscreenSvg]
            );

            const rightUnifiedPill = el('div', { className: 'yt-ad-ip-delhi-pill yt-ad-ip-delhi-group' }, [
                autonavBtn,
                subtitlesBtn,
                settingsBtn,
                theaterBtn,
                fullscreenBtn,
            ]);

            const ctrlLeft = el('div', { className: 'yt-ad-ip-ctrl-left' }, [
                playPauseBtn,
                volumePill,
                timePill,
            ]);
            const ctrlRight = el('div', { className: 'yt-ad-ip-ctrl-right' }, [
                settingsMenu,
                rightUnifiedPill,
            ]);
            const ctrlRow = el('div', { className: 'yt-ad-ip-ctrl-row' }, [ctrlLeft, ctrlRight]);
            const controls = el(
                'div',
                {
                    id: 'yt-ad-ip-controls',
                    onClick: (e) => e.stopPropagation(),
                },
                [progressWrap, ctrlRow]
            );

            const posterCanvas = el('canvas', {
                id: 'yt-ad-ip-poster',
                className: 'hidden',
            });

            const overlay = el('div', { id: 'yt-ad-inline-preview-overlay' }, [
                stage,
                posterCanvas,
                endedMsg,
                gradTop,
                gradBottom,
                bezel,
                topbar,
                controls,
            ]);

            const stopEvents = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu'];
            for (const evtName of stopEvents) {
                overlay.addEventListener(evtName, (e) => e.stopPropagation());
            }

            overlay.addEventListener('mousemove', () => revealControlsTemporarily());
            overlay.addEventListener('mouseenter', () => revealControlsTemporarily());

            ui = {
                overlay,
                stage,
                posterCanvas,
                endedMsg,
                endedMainText,
                diagText,
                statusText,
                skipBtn,
                bezel,
                bezelPath,
                seekInput,
                progressLoad,
                progressPlay,
                scrubber,
                playPauseBtn,
                playPausePath,
                muteBtn,
                volActiveSvg,
                volMutedSvg,
                volBigRipple,
                volumeSlider,
                volFill,
                volHandle,
                timeCurrentEl,
                timeDurationEl,
                liveBadgeBtn,
                autonavBtn,
                subtitlesBtn,
                settingsBtn,
                settingsMenu,
                speedTag,
                speedMenuItems,
                theaterBtn,
                fullscreenBtn,
                fullscreenPath,
            };
        }

        mountOverlayContainer(moviePlayer);
        return ui;
    }

    function mountOverlayContainer(moviePlayer) {
        if (!ui || !moviePlayer) return;
        const targetParent =
            document.fullscreenElement === moviePlayer
                ? moviePlayer
                : (moviePlayer.parentElement || moviePlayer);

        if (targetParent !== moviePlayer) {
            const computed = pageWin.getComputedStyle(targetParent);
            if (computed && computed.position === 'static') {
                targetParent.style.position = 'relative';
            }
        }

        if (ui.overlay.parentElement !== targetParent) {
            targetParent.appendChild(ui.overlay);
            // DOM移動で<video>が自動pauseされるブラウザ仕様への対策
            if (state.isSwitching && !state.userPausedPreview && state.previewVideoEl?.paused) {
                state.previewVideoEl.play().catch(() => {});
            }
        }

        // YouTube 2026 Delhi Big Mode 判定（全画面または幅1150px以上）
        ui.overlay.classList.toggle('mini-mode', isMiniplayerActive());
        const isBig = Boolean(document.fullscreenElement) || (moviePlayer.clientWidth || 0) >= 1150;
        if (isBig) ui.overlay.classList.add('big-mode');
        else ui.overlay.classList.remove('big-mode');
        updateFullscreenIconUI();
    }

    function revealControlsTemporarily() {
        if (!ui) return;
        ui.overlay.classList.remove('controls-hidden', 'idle-cursor');
        if (state.controlsHideTimer) clearTimeout(state.controlsHideTimer);
        state.controlsHideTimer = setTimeout(() => {
            if (
                state.isSwitching &&
                !state.userPausedPreview &&
                !ui.settingsMenu?.classList.contains('open')
            ) {
                ui.overlay.classList.add('controls-hidden', 'idle-cursor');
            }
        }, CONFIG.CONTROLS_HIDE_MS);
    }

    // =========================================================================
    // インラインプレビュー再生パイプライン
    // =========================================================================

    async function startPreviewPlayback(videoId, startSeconds, sessionToken) {
        hideGateNotice();
        ui.diagText.textContent = '';
        ui.overlay.classList.remove('iframe-mode', 'no-controls', 'live-mode');

        resetPlayClock(startSeconds);
        state.iframeHasReportedTime = false;
        state.iframeCurrentTime = startSeconds;
        state.previewLastTime = startSeconds;
        state.previewLoudnessFactor = 1;
        state.playableInEmbed = true;
        state.diagLog = [];

        // 1. 最優先: MSE DASH エンジン (VOD fMP4 + Live DASH MPD の両対応)
        const mseResult = await tryStartMseFmp4Engine(videoId, startSeconds, sessionToken);
        if (sessionToken !== state.activeSessionToken) return;
        if (mseResult === 'gated' || (!mseResult && !state.isLiveStream)) {
            // 直接取得できない位置・動画なので、公式プレイヤーで再生する。
            // 準備できるまでは restricted とし、その間に広告が終われば本体が元の位置から再開する
            state.previewMode = 'restricted';
            ui.overlay.classList.add('no-controls');
            runOfficialPlayerHandover(videoId, null, startSeconds, sessionToken);
            return;
        }
        if (mseResult) {
            state.previewMode = typeof mseResult === 'string' ? mseResult : 'mse_dash';
            if (state.previewMode === 'live_dash' || state.isLiveStream) {
                ui.overlay.classList.add('live-mode');
            }
            log(`Active Engine: ${state.previewMode}`);
            applySavedAudioAndSpeedToPreview();
            return;
        }

        // 2. YouTubeネイティブ KEVLAR_INLINE_PREVIEW (MAIN_WORLD環境用)
        state.previewSanitizeUntilMs = Date.now() + 6000;
        try {
            const nativeOk = await tryStartNativeInlinePreview(videoId, startSeconds, sessionToken);
            if (sessionToken !== state.activeSessionToken) return;
            if (nativeOk) {
                state.previewMode = 'inline_preview';
                log('Active Engine: Native KEVLAR_INLINE_PREVIEW');
                applySavedAudioAndSpeedToPreview();
                return;
            }
        } finally {
            state.previewSanitizeUntilMs = 0;
        }

        // 3. Embed IFrame フォールバック
        if (!state.playableInEmbed) {
            state.previewMode = 'restricted';
            hidePosterFrame();
            if (state.isLiveStream) ui.overlay.classList.add('live-mode');
            ui.overlay.classList.add('no-controls');
            ui.endedMainText.textContent = tr('広告の終了を待っています（スキップ可能になり次第、自動でスキップします）', 'Waiting for the ad to finish (it will be skipped automatically when possible)');
            ui.diagText.textContent = state.diagLog.length > 0 ? `[${tr('診断', 'Diagnostics')}: ${state.diagLog.join(' / ')}]` : '';
            ui.endedMsg.classList.add('visible');
            return;
        }

        startEmbedFallback(videoId, startSeconds, sessionToken);
        if (sessionToken === state.activeSessionToken) {
            state.previewMode = 'embed';
            if (state.isLiveStream) ui.overlay.classList.add('live-mode');
            ui.overlay.classList.add('iframe-mode');
        }
    }

    function getKevlarInlinePreviewContextConfig() {
        const configs =
            pageWin.ytcfg?.get?.('WEB_PLAYER_CONTEXT_CONFIGS') ||
            pageWin.yt?.config_?.WEB_PLAYER_CONTEXT_CONFIGS;
        if (!configs) return null;
        if (configs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW) {
            return Object.assign({}, configs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW);
        }
        if (configs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH) {
            return Object.assign({}, configs.WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH, {
                contextId: 'WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW',
                isInlinePreview: true,
            });
        }
        return null;
    }

    async function tryStartNativeInlinePreview(videoId, startSeconds, sessionToken) {
        const floorStart = Math.max(0, Math.floor(startSeconds));

        // 2A: <ytd-player context="WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW">
        try {
            if (pageWin.customElements?.get?.('ytd-player') || document.querySelector('ytd-player')) {
                clearStageChildren();
                const ytdEl = document.createElement('ytd-player');
                ytdEl.id = 'yt-ad-ip-ytd-player';
                ytdEl.setAttribute('context', 'WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW');
                ui.stage.appendChild(ytdEl);

                await sleep(30);
                if (sessionToken !== state.activeSessionToken) {
                    clearStageChildren();
                    return false;
                }

                const ctrl = insp(ytdEl);
                if (ctrl && ctrl !== ytdEl) {
                    try {
                        ctrl.context = 'WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_INLINE_PREVIEW';
                    } catch (_) {}

                    let initializedWithVideo = false;
                    if (!ctrl.getPlayer?.() && !ctrl.player_ && typeof ctrl.initPlayer === 'function') {
                        try {
                            await ctrl.initPlayer({
                                args: {
                                    video_id: videoId,
                                    autoplay: '1',
                                    mute: '0',
                                    controls: '0',
                                    inline: '1',
                                    params: INLINE_PREVIEW_PLAYER_PARAMS,
                                    start: String(floorStart),
                                },
                            });
                            initializedWithVideo = true;
                        } catch (_) {
                            try {
                                await ctrl.initPlayer();
                            } catch (__) {}
                        }
                    }

                    let apiPlayer = ctrl.getPlayer?.() || ctrl.player_;
                    if (!apiPlayer && typeof ctrl.getPlayerPromise === 'function') {
                        apiPlayer = await Promise.race([ctrl.getPlayerPromise(), sleep(750)]);
                    }
                    if (!apiPlayer) {
                        const innerEl = deepQuery(ytdEl, '.html5-video-player');
                        if (innerEl && (typeof innerEl.loadVideoById === 'function' || typeof innerEl.loadVideoByPlayerVars === 'function')) {
                            apiPlayer = innerEl;
                        }
                    }

                    if (apiPlayer && sessionToken === state.activeSessionToken) {
                        state.inlineApiPlayer = apiPlayer;
                        const pState = typeof apiPlayer.getPlayerState === 'function' ? apiPlayer.getPlayerState() : -1;
                        if (!initializedWithVideo || pState === -1 || pState === 5) {
                            loadVideoIntoApiPlayer(apiPlayer, videoId, startSeconds);
                        }
                        const ok = await waitForPreviewVideoReady(ytdEl, CONFIG.TIER1_TIMEOUT_MS, sessionToken, startSeconds);
                        if (ok) return true;
                    }
                } else {
                    addDiag('no-polymerCtrl');
                }
                clearStageChildren();
            }
        } catch (err) {
            addDiag(`e1a:${err?.message || 'err'}`);
            clearStageChildren();
        }

        if (sessionToken !== state.activeSessionToken) return false;

        // 2B: yt.player.Application.create
        try {
            const createFn =
                pageWin.yt?.player?.Application?.createAlternate ||
                pageWin.yt?.player?.Application?.create;
            const baseInlineCfg = getKevlarInlinePreviewContextConfig();

            if (typeof createFn === 'function' && baseInlineCfg) {
                clearStageChildren();
                const hostDiv = el('div', { id: 'yt-ad-ip-tier1-host' });
                ui.stage.appendChild(hostDiv);

                const customRootId = 'yt-ad-ip-inline-player';
                const inlineCfg = Object.assign({}, baseInlineCfg, {
                    rootElementId: customRootId,
                });

                const playerConfig = {
                    args: {
                        video_id: videoId,
                        autoplay: '1',
                        mute: '0',
                        controls: '0',
                        inline: '1',
                        params: INLINE_PREVIEW_PLAYER_PARAMS,
                        enablejsapi: '1',
                        start: String(floorStart),
                    },
                    attrs: { id: customRootId },
                };

                const created = createFn(hostDiv, playerConfig, inlineCfg);
                const apiPlayer =
                    deepQuery(hostDiv, `#${customRootId}`) ||
                    deepQuery(hostDiv, '.html5-video-player') ||
                    document.getElementById(customRootId) ||
                    created;

                if (apiPlayer) {
                    state.inlineApiPlayer = apiPlayer;
                    loadVideoIntoApiPlayer(apiPlayer, videoId, startSeconds);
                    const ok = await waitForPreviewVideoReady(hostDiv, CONFIG.TIER1_TIMEOUT_MS, sessionToken, startSeconds);
                    if (ok) return true;
                }
                clearStageChildren();
            }
        } catch (err) {
            addDiag(`e1b:${err?.message || 'err'}`);
            clearStageChildren();
        }

        return false;
    }

    // ページ自身のプレイヤー生成関数で、もう1つの公式プレイヤーを非表示で用意する。
    // 広告中は配信開始が数十秒待たされることがあり、作り直すと待ち時間も最初からになるため、長めに待つ
    async function prepareOfficialPlayer(videoId, getTarget, sessionToken, shouldHold) {
        const app = pageWin.yt?.player?.Application;
        const create = app?.create || app?.createAlternate;
        const baseCfg = getKevlarInlinePreviewContextConfig();
        if (typeof create !== 'function' || !baseCfg || !ui?.stage) {
            addDiag('official:unavailable');
            return null;
        }

        const isLive = state.isLiveStream;
        const rootId = `yt-ad-ip-official-${Date.now()}`;
        const host = el('div', { className: 'yt-ad-ip-standby' });
        ui.stage.appendChild(host);
        let api = null;
        const dispose = () => {
            silenceAndDestroyPlayerTree(host, api, false);
            host.remove();
            if (state.standbyApiPlayer === api) state.standbyApiPlayer = null;
        };

        try {
            state.previewSanitizeUntilMs = Date.now() + 6000;
            create(host, { args: {}, attrs: { id: rootId } }, Object.assign({}, baseCfg, { rootElementId: rootId }));
            api = document.getElementById(rootId) || host.querySelector('.html5-video-player');
            if (typeof api?.loadVideoById !== 'function') throw new Error('no player api');
            state.standbyApiPlayer = api;
            api.mute?.();
            api.loadVideoById(isLive ? { videoId } : { videoId, startSeconds: getTarget() });
            api.setSize?.(ui.stage.clientWidth || 854, ui.stage.clientHeight || 480);

            const deadline = Date.now() + 90000;
            let seeks = 0;
            while (Date.now() < deadline) {
                await sleep(50);
                if (sessionToken !== state.activeSessionToken) throw new Error('cancelled');
                if (host.querySelector('.ytp-error')) throw new Error('player error');
                const vid = host.querySelector('video');
                if (!vid) continue;
                if (!vid.muted) vid.muted = true;
                if (vid.readyState < 3 || vid.seeking || isVideoAdShowing(api)) continue;
                const hold = shouldHold();
                // 待っている間に元の映像が進んでいたら、今の位置に合わせ直す
                if (!isLive && seeks < 5) {
                    const diff = vid.currentTime - getTarget();
                    if (diff < (hold ? -2.5 : -1) || diff > 3) {
                        seeks += 1;
                        api.seekTo?.(getTarget(), true);
                        await sleep(150);
                        continue;
                    }
                }
                if (hold) {
                    api.pauseVideo?.();
                    vid.pause();
                }
                return { host, api, vid, dispose };
            }
            throw new Error('player timeout');
        } catch (err) {
            if (err?.message !== 'cancelled') addDiag(`official:${err?.message || 'fail'}`);
            dispose();
            return null;
        }
    }

    // 再生中の映像 (fromVid) から公式プレイヤーへ、途切れないように引き継ぐ。失敗したら広告が終わるまで再試行する
    async function runOfficialPlayerHandover(videoId, fromVid, startSec, sessionToken) {
        if (state.officialHandoverSession === sessionToken) return;
        state.officialHandoverSession = sessionToken;

        const alive = () => sessionToken === state.activeSessionToken && state.isSwitching;
        const LEAD_SEC = 4;
        const isLive = state.isLiveStream;
        let retryDelayMs = 1000;

        while (alive()) {
            const isLeadPlaying = () =>
                Boolean(!isLive && fromVid && fromVid.readyState >= 3 && !fromVid.ended && !fromVid.paused);
            const position = () => (fromVid && fromVid.readyState > 0 ? fromVid.currentTime : startSec);
            const target = () => {
                if (!isLeadPlaying()) return position();
                const end = getContiguousBufferedEnd(fromVid.buffered, position()) ?? position();
                return position() + Math.max(0, Math.min(LEAD_SEC, end - position() - 1));
            };

            const next = await prepareOfficialPlayer(
                videoId,
                target,
                sessionToken,
                () => isLeadPlaying() || state.userPausedPreview
            );
            if (!alive()) {
                next?.dispose();
                return;
            }
            if (!next) {
                await sleep(retryDelayMs);
                retryDelayMs = Math.min(8000, retryDelayMs * 2);
                continue;
            }

            // 元の映像が準備位置に来るまで待つ（途切れた・シークされた場合は待たずに切り替える）
            while (
                alive() &&
                isLeadPlaying() &&
                fromVid.currentTime < next.vid.currentTime - 0.05 &&
                next.vid.currentTime - fromVid.currentTime < LEAD_SEC + 8
            ) {
                await sleep(20);
            }
            if (!alive()) {
                next.dispose();
                return;
            }
            if (!isLive && Math.abs(position() - next.vid.currentTime) > 1) {
                next.api.seekTo?.(position(), true);
            }

            if (!state.userPausedPreview) {
                const from = next.vid.currentTime;
                next.api.playVideo?.();
                next.vid.play().catch(() => {});
                const deadline = Date.now() + 4000;
                while (alive() && Date.now() < deadline && !(next.vid.currentTime !== from && next.vid.readyState >= 3)) {
                    await sleep(15);
                }
                // 再生開始にかかった時間だけ遅れるので、元の映像に追い付かせてから切り替える
                for (let i = 0; i < 3 && alive() && isLeadPlaying(); i++) {
                    if (Math.abs(fromVid.currentTime - next.vid.currentTime) < 0.15) break;
                    next.vid.currentTime = fromVid.currentTime + 0.1;
                    const seekDeadline = Date.now() + 1500;
                    await sleep(30);
                    while (alive() && Date.now() < seekDeadline && (next.vid.seeking || next.vid.readyState < 3)) {
                        await sleep(15);
                    }
                }
            }
            if (!alive()) {
                next.dispose();
                return;
            }

            adoptOfficialPlayer(next);
            log(`Active Engine: official player at ${formatTime(next.vid.currentTime)}`);

            // エラーになった、または長く固まったら、止まった位置から作り直す
            let lastTime = -1;
            let lastMoveAt = Date.now();
            let failure = '';
            const hideIfAd = () => {
                if (failure || !isVideoAdShowing(next.api)) return;
                failure = 'own-ad';
                if (alive()) discardOfficialPlayer(next, videoId);
            };
            const adObserver = new MutationObserver(hideIfAd);
            adObserver.observe(next.api, { attributes: true, attributeFilter: ['class'] });
            hideIfAd();
            while (alive() && !failure) {
                await sleep(250);
                if (failure) break;
                const cur = getPreviewCurrentTime();
                if (cur !== lastTime || state.userPausedPreview || next.vid.ended) {
                    lastTime = cur;
                    lastMoveAt = Date.now();
                }
                if (next.host.querySelector('.ytp-error')) failure = 'error-after-start';
                else if (Date.now() - lastMoveAt > 12000) failure = 'stalled';
            }
            adObserver.disconnect();
            if (!alive()) return;
            addDiag(`official:${failure}`);
            showGateNotice();
            fromVid = null;
            startSec = state.previewLastTime;
            await sleep(retryDelayMs);
            retryDelayMs = Math.min(8000, retryDelayMs * 2);
        }
    }

    // どの再生方式でも、理由を問わず映像が止まったら公式プレイヤーへ引き継ぐ最後の保険
    function recoverStalledPreview(videoId) {
        const vid = state.previewVideoEl;
        const now = Date.now();
        if (!vid || !isDirectVideoPreviewMode() || state.userPausedPreview || vid.ended || state.isHandingOver) {
            state.previewStallSince = 0;
            return;
        }
        if (vid.currentTime !== state.previewStallTime) {
            state.previewStallTime = vid.currentTime;
            if (state.previewStallSince && state.officialHandoverSession === state.activeSessionToken) hideGateNotice();
            state.previewStallSince = 0;
            return;
        }
        if (!state.previewStallSince) state.previewStallSince = now;
        // 再生開始前の読み込みを停止と誤判定しないよう、最初の1コマが出るまでは長めに待つ
        const hasPlayed = vid.played?.length > 0 && vid.played.end(vid.played.length - 1) - vid.played.start(0) > 0.1;
        if (now - state.previewStallSince < (hasPlayed ? 1500 : 4000)) return;
        showGateNotice();
        if (state.officialHandoverSession !== state.activeSessionToken) {
            addDiag(`stalled:${state.previewMode}@${formatTime(vid.currentTime)} rs=${vid.readyState}`);
            runOfficialPlayerHandover(videoId, vid, getPreviewCurrentTime(), state.activeSessionToken);
        }
    }

    // 公式プレイヤー自身が広告を始めたら、見える前に隠して破棄する（位置は previewLastTime に残る）
    function discardOfficialPlayer(next, videoId) {
        next.host.classList.add('yt-ad-ip-standby');
        next.dispose();
        state.inlineApiPlayer = null;
        state.previewVideoEl = null;
        showPosterFrameForEntry(videoId);
        showGateNotice();
    }

    function adoptOfficialPlayer(next) {
        const oldCleanup = state.activeMseCleanup;
        const oldApi = state.inlineApiPlayer;
        state.activeMseCleanup = null;
        state.inlineApiPlayer = next.api;
        state.previewVideoEl = next.vid;
        state.standbyApiPlayer = null;
        state.previewMode = 'inline_preview';
        state.previewLastTime = next.vid.currentTime;

        next.host.classList.remove('yt-ad-ip-standby');
        applySavedAudioAndSpeedToPreview();
        hideGateNotice();
        hidePosterFrame();
        ui.overlay.classList.remove('no-controls');

        try {
            oldCleanup?.();
        } catch (_) {}
        for (const child of [...ui.stage.children]) {
            if (child === next.host) continue;
            silenceAndDestroyPlayerTree(child, oldApi, false);
            if (child.tagName === 'VIDEO') {
                child.muted = true;
                child.pause();
            }
            child.remove();
        }
    }

    function restoreBorrowedVideoPreview() {
        const origin = state.borrowedVpOrigin;
        if (!origin || !origin.el) return;
        state.borrowedVpOrigin = null;
        try {
            const { el: vp, parent, next, style, wasHidden } = origin;
            silenceAndDestroyPlayerTree(vp, state.inlineApiPlayer, true);
            if (style) vp.setAttribute('style', style);
            else vp.removeAttribute('style');
            if (wasHidden) vp.setAttribute('hidden', '');
            if (parent && isDomNode(parent)) {
                if (next && next.parentNode === parent) parent.insertBefore(vp, next);
                else parent.appendChild(vp);
            }
        } catch (_) {}
    }

    function loadVideoIntoApiPlayer(apiPlayer, videoId, startSeconds) {
        if (!apiPlayer) return;
        const floorStart = Math.max(0, Math.floor(startSeconds));

        if (typeof apiPlayer.loadVideoByPlayerVars === 'function') {
            apiPlayer.loadVideoByPlayerVars({
                video_id: videoId,
                autoplay: '1',
                mute: '0',
                controls: '0',
                inline: '1',
                params: INLINE_PREVIEW_PLAYER_PARAMS,
                start: String(floorStart),
            });
        } else if (typeof apiPlayer.loadVideoById === 'function') {
            apiPlayer.loadVideoById({
                videoId,
                startSeconds: floorStart,
            });
        }

        if (typeof apiPlayer.setSize === 'function' && ui?.stage) {
            try {
                apiPlayer.setSize(ui.stage.clientWidth || 854, ui.stage.clientHeight || 480);
            } catch (_) {}
        }
        if (typeof apiPlayer.playVideo === 'function') {
            try {
                apiPlayer.playVideo();
            } catch (_) {}
        }
    }

    function waitForPreviewVideoReady(container, timeoutMs, sessionToken, startSeconds) {
        return new Promise((resolve) => {
            const deadline = Date.now() + timeoutMs;

            const check = () => {
                if (sessionToken !== state.activeSessionToken) {
                    resolve(false);
                    return;
                }

                const innerPlayer = deepQuery(container, '.html5-video-player');
                if (innerPlayer && innerPlayer.classList.contains('ad-showing')) {
                    addDiag('e1-had-ad');
                    silenceAndDestroyPlayerTree(container, state.inlineApiPlayer, Boolean(state.borrowedVpOrigin));
                    resolve(false);
                    return;
                }

                const vid = deepQuery(container, 'video');
                if (vid && !vid.error && (vid.readyState >= 2 || (!vid.paused && vid.currentTime > 0))) {
                    state.previewVideoEl = vid;
                    if (startSeconds > 1 && Math.abs(vid.currentTime - startSeconds) > 2.5) {
                        try {
                            if (typeof state.inlineApiPlayer?.seekTo === 'function') {
                                state.inlineApiPlayer.seekTo(startSeconds, true);
                            } else {
                                vid.currentTime = startSeconds;
                            }
                        } catch (_) {}
                    }
                    applySavedAudioAndSpeedToPreview();
                    hidePosterWhenVideoPaints(vid, sessionToken);
                    if (vid.paused && !state.userPausedPreview) {
                        vid.play().catch(() => {});
                    }
                    resolve(true);
                    return;
                }

                if (Date.now() >= deadline) {
                    addDiag('e1-timeout');
                    resolve(false);
                    return;
                }
                setTimeout(check, 60);
            };

            check();
        });
    }

    function startEmbedFallback(videoId, startSeconds, sessionToken) {
        clearStageChildren();
        const floorStart = Math.max(0, Math.floor(startSeconds));
        // ライブ配信時は start= 秒数指定を付けずライブ最新位置から再生する
        const startQuery = state.isLiveStream ? '' : `&start=${floorStart}`;
        const src =
            `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}` +
            `?autoplay=1${startQuery}&playsinline=1&rel=0&iv_load_policy=3&enablejsapi=1`;

        const iframe = el('iframe', {
            id: 'yt-ad-ip-iframe',
            referrerpolicy: 'strict-origin-when-cross-origin',
            allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share',
            allowfullscreen: 'true',
            src,
        });

        iframe.addEventListener('load', () => {
            if (sessionToken !== state.activeSessionToken || !iframe.contentWindow) return;
            setTimeout(() => {
                if (sessionToken === state.activeSessionToken) hidePosterFrame();
            }, 220);
            postIframeCommand(iframe, { event: 'listening', id: 'yt-ad-ip' });
            postIframeCommand(iframe, { event: 'command', func: 'addEventListener', args: ['onError'] });
            if (state.savedMain.wasMuted) {
                postIframeCommand(iframe, { event: 'command', func: 'mute', args: [] });
            } else {
                postIframeCommand(iframe, { event: 'command', func: 'unMute', args: [] });
                postIframeCommand(iframe, { event: 'command', func: 'setVolume', args: [state.savedMain.volume] });
            }
            if (state.savedMain.playbackRate !== 1) {
                postIframeCommand(iframe, {
                    event: 'command',
                    func: 'setPlaybackRate',
                    args: [state.savedMain.playbackRate],
                });
            }
        });

        ui.stage.appendChild(iframe);
        state.iframeEl = iframe;
    }

    function postIframeCommand(iframe, payload) {
        try {
            iframe?.contentWindow?.postMessage(JSON.stringify(payload), '*');
        } catch (_) {}
    }

    pageWin.addEventListener('message', (event) => {
        if (!state.isSwitching || state.previewMode !== 'embed' || !state.iframeEl) return;
        if (event.source !== state.iframeEl.contentWindow) return;
        try {
            const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
            if (data?.event === 'infoDelivery' && data.info) {
                if (typeof data.info.currentTime === 'number' && data.info.currentTime >= 0) {
                    state.iframeCurrentTime = data.info.currentTime;
                    state.iframeHasReportedTime = true;
                }
                if (typeof data.info.playerState === 'number') {
                    state.userPausedPreview = data.info.playerState === 2;
                }
            } else if (data?.event === 'onError') {
                state.previewMode = 'restricted';
                clearEmbedIframe();
                if (ui) {
                    ui.overlay.classList.remove('iframe-mode');
                    ui.overlay.classList.add('no-controls');
                    ui.endedMainText.textContent = tr('広告の終了を待っています（スキップ可能になり次第、自動でスキップします）', 'Waiting for the ad to finish (it will be skipped automatically when possible)');
                    ui.diagText.textContent = state.diagLog.length > 0 ? `[${tr('診断', 'Diagnostics')}: ${state.diagLog.join(' / ')}]` : '';
                    ui.endedMsg.classList.add('visible');
                }
            }
        } catch (_) {}
    });

    function applySavedAudioAndSpeedToPreview() {
        const { wasMuted, volume, playbackRate } = state.savedMain;
        const api = state.inlineApiPlayer;
        const vid = state.previewVideoEl;
        const aud = state.previewAudioEl;

        try {
            if (wasMuted) {
                api?.mute?.();
            } else {
                api?.unMute?.();
                api?.setVolume?.(volume);
            }
            api?.setPlaybackRate?.(playbackRate);
        } catch (_) {}

        const normVol = Math.max(0, Math.min(1, volume / 100)) * state.previewLoudnessFactor;
        if (vid) {
            vid.muted = aud ? true : Boolean(wasMuted);
            vid.volume = aud ? 0 : normVol;
            vid.playbackRate = playbackRate || 1;
        }
        if (aud) {
            aud.muted = Boolean(wasMuted);
            aud.volume = normVol;
            aud.playbackRate = playbackRate || 1;
        }

        if (ui) {
            updateVolumeIconAndBarUI(wasMuted, volume);
            updateSpeedMenuUI(playbackRate || 1);
        }
    }

    function stopPreviewPlayback() {
        state.activeSessionToken += 1;
        state.previewSanitizeUntilMs = 0;
        clearStageChildren();
        state.previewMode = 'none';
    }

    function clearEmbedIframe() {
        if (state.iframeEl) {
            try {
                state.iframeEl.src = 'about:blank';
                state.iframeEl.remove();
            } catch (_) {}
            state.iframeEl = null;
        }
    }

    function clearStageChildren() {
        restoreBorrowedVideoPreview();
        clearEmbedIframe();
        if (state.standbyApiPlayer) {
            silenceAndDestroyPlayerTree(null, state.standbyApiPlayer, false);
            state.standbyApiPlayer = null;
        }

        if (typeof state.activeMseCleanup === 'function') {
            const fn = state.activeMseCleanup;
            state.activeMseCleanup = null;
            try {
                fn();
            } catch (_) {}
        }

        if (ui?.stage) {
            silenceAndDestroyPlayerTree(ui.stage, state.inlineApiPlayer, false);
            while (ui.stage.firstChild) {
                ui.stage.removeChild(ui.stage.firstChild);
            }
        } else if (state.inlineApiPlayer) {
            silenceAndDestroyPlayerTree(null, state.inlineApiPlayer, false);
        }

        state.inlineApiPlayer = null;
        state.previewVideoEl = null;
        state.previewAudioEl = null;
    }

    // =========================================================================
    // プレビュー用コントロール操作
    // =========================================================================

    function isDirectVideoPreviewMode() {
        return (
            state.previewMode === 'mse_dash' ||
            state.previewMode === 'live_dash' ||
            state.previewMode === 'inline_preview' ||
            state.previewMode === 'direct_stream'
        );
    }

    function getPreviewCurrentTime() {
        if (isDirectVideoPreviewMode()) {
            // 公式プレイヤーが広告を流している間の currentTime は本編の位置ではない
            if (!state.previewVideoEl || isVideoAdShowing(state.inlineApiPlayer)) return state.previewLastTime;
            const vidTime = state.previewVideoEl.currentTime;
            // プレイヤーがエラーで初期化されると currentTime が 0 に戻るため、直前の位置を使う
            if (state.previewVideoEl?.readyState === 0) return state.previewLastTime;
            if (vidTime > 0) state.previewLastTime = vidTime;
            if (typeof vidTime === 'number' && Number.isFinite(vidTime) && vidTime >= 0) {
                return vidTime;
            }
            const apiTime = state.inlineApiPlayer?.getCurrentTime?.();
            if (typeof apiTime === 'number' && Number.isFinite(apiTime) && apiTime >= 0) {
                return apiTime;
            }
            return state.savedMain.startTime;
        }
        if (state.previewMode === 'embed') {
            if (state.iframeHasReportedTime) return state.iframeCurrentTime;
            advancePlayClock();
            return state.accumulatedPlaySec;
        }
        return state.savedMain.startTime;
    }

    function getPreviewDuration() {
        const vidDur = state.previewVideoEl?.duration;
        if (Number.isFinite(vidDur) && vidDur > 0) return vidDur;
        const apiDur = state.inlineApiPlayer?.getDuration?.();
        if (Number.isFinite(apiDur) && apiDur > 0) return apiDur;
        return state.lastContentDuration || 0;
    }

    function seekPreviewTo(seconds) {
        state.previewLastTime = seconds;
        try {
            if (state.previewMode === 'inline_preview' && typeof state.inlineApiPlayer?.seekTo === 'function') {
                state.inlineApiPlayer.seekTo(seconds, true);
            } else if (state.previewVideoEl) {
                state.previewVideoEl.currentTime = seconds;
                if (state.previewAudioEl) state.previewAudioEl.currentTime = seconds;
            }
            resetPlayClock(seconds);
        } catch (_) {}
    }

    function togglePreviewPlayPause() {
        const vid = state.previewVideoEl;
        if (!vid) return;
        advancePlayClock();
        if (vid.paused) {
            state.userPausedPreview = false;
            state.inlineApiPlayer?.playVideo?.();
            vid.play().catch(() => {});
            state.previewAudioEl?.play?.().catch(() => {});
            updatePlayPauseIconUI(false);
            flashCenterBezel(false);
        } else {
            state.userPausedPreview = true;
            state.inlineApiPlayer?.pauseVideo?.();
            vid.pause();
            state.previewAudioEl?.pause?.();
            updatePlayPauseIconUI(true);
            flashCenterBezel(true);
            ui.overlay.classList.remove('controls-hidden', 'idle-cursor');
        }
    }

    function togglePreviewMute() {
        state.savedMain.wasMuted = !state.savedMain.wasMuted;
        applySavedAudioAndSpeedToPreview();
    }

    function setPreviewVolume(vol) {
        const clamped = Math.max(0, Math.min(100, Math.round(vol)));
        state.savedMain.volume = clamped;
        state.savedMain.wasMuted = clamped === 0;
        applySavedAudioAndSpeedToPreview();
    }

    function setPreviewPlaybackRate(rate) {
        advancePlayClock();
        state.savedMain.playbackRate = rate;
        applySavedAudioAndSpeedToPreview();
    }

    function toggleTheaterMode(moviePlayer) {
        try {
            const sizeBtn = moviePlayer?.querySelector('.ytp-size-button');
            if (sizeBtn) {
                sizeBtn.click();
                setTimeout(() => mountOverlayContainer(getMoviePlayer()), 80);
            }
        } catch (_) {}
    }

    function toggleFullscreen(moviePlayer) {
        try {
            if (typeof moviePlayer?.toggleFullscreen === 'function') {
                moviePlayer.toggleFullscreen();
            } else if (!document.fullscreenElement) {
                (moviePlayer?.parentElement || moviePlayer)?.requestFullscreen?.();
            } else {
                document.exitFullscreen?.();
            }
        } catch (_) {}
    }

    // =========================================================================
    // 広告検知・背面広告の完全ミュート・復帰ロジック
    // =========================================================================

    function getMoviePlayer() {
        return document.getElementById('movie_player');
    }

    function getAllMainPlayerMedia(moviePlayer) {
        if (!moviePlayer) return [];
        const all = moviePlayer.querySelectorAll('video, audio');
        const result = [];
        for (const m of all) {
            if (!m.closest('#yt-ad-inline-preview-overlay')) {
                result.push(m);
            }
        }
        return result;
    }

    function getMainVideo(moviePlayer) {
        const medias = getAllMainPlayerMedia(moviePlayer);
        return medias.find((m) => m.tagName === 'VIDEO') || null;
    }

    function isFiniteBackgroundAd(moviePlayer, mainVideo) {
        if (!mainVideo) return false;
        const dur = mainVideo.duration;
        if (!Number.isFinite(dur) || dur <= 1 || dur > 7200) return false;
        // ライブ配信で duration が伸び続けている場合や .ytp-live-badge が見えている場合は
        // ライブストリーム本体 (SSAI) なので有限広告扱いにしない
        if (state.isLiveStream) {
            if (state.bgAdDurationGrew) return false;
            const liveBadge = moviePlayer?.querySelector('.ytp-live-badge');
            if (liveBadge && isElementVisibleInPlayer(liveBadge, moviePlayer, false)) {
                return false;
            }
        }
        return true;
    }

    function enforceMainPlayerSilent(moviePlayer) {
        const medias = getAllMainPlayerMedia(moviePlayer);
        for (const m of medias) {
            if (!hookedMainMediaSet.has(m)) {
                hookedMainMediaSet.add(m);
                const guardMute = () => {
                    if (state.isSwitching && !m.muted) {
                        m.muted = true;
                    }
                };
                m.addEventListener('volumechange', guardMute, true);
                m.addEventListener('play', guardMute, true);
                m.addEventListener('playing', guardMute, true);
            }
            if (!m.muted) m.muted = true;

            // 重要: 終了間際や ended 状態の有限広告に play() を呼ぶと 100% 位置で固まるため呼ばない。
            // 一方でライブSSAI広告（duration≒currentTime）は ended=false なので、意図せず一時停止されたら再開する。
            if (m.tagName === 'VIDEO') {
                const finiteAd = isFiniteBackgroundAd(moviePlayer, m);
                const nearEnd = finiteAd && m.currentTime >= m.duration - 0.4;
                if (m.paused && !m.ended && !nearEnd && !m.seeking && m.readyState >= 2) {
                    bgAdPausedTicks += 1;
                    if (bgAdPausedTicks >= 3) {
                        bgAdPausedTicks = 0;
                        if (typeof moviePlayer.getPlayerState === 'function' && moviePlayer.getPlayerState() === 2) {
                            try {
                                moviePlayer.playVideo?.();
                            } catch (_) {}
                        }
                        m.play().catch(() => {});
                    }
                } else {
                    bgAdPausedTicks = 0;
                }

                // 早送りした広告が末尾直前(残り0.8秒)に来たら 1x に戻して自然な ended 遷移を促す。
                if (finiteAd && m.playbackRate > 2 && m.currentTime >= m.duration - 0.8) {
                    try {
                        m.playbackRate = 1;
                    } catch (_) {}
                }
            }
        }
    }

    function detectLiveStreamState(moviePlayer, mainVideo) {
        if (!moviePlayer) return { isLive: state.isLiveStream, atLiveEdge: state.wasAtLiveEdge };
        let isLive = state.isLiveStream;
        let atLiveEdge = state.wasAtLiveEdge;

        // 1. MAIN_WORLD API / 初期データ
        const vData = moviePlayer.getVideoData?.();
        if (typeof vData?.isLive === 'boolean') {
            isLive = vData.isLive;
        } else if (pageWin.ytInitialPlayerResponse?.videoDetails?.videoId === getCurrentVideoId()) {
            if (typeof pageWin.ytInitialPlayerResponse.videoDetails.isLive === 'boolean') {
                isLive = pageWin.ytInitialPlayerResponse.videoDetails.isLive;
            }
        }

        // 2. DOM (ISOLATED ワールドでも確実に判定可能 — 2026 Delhi UI は .ytp-time-display.ytp-live に付与される)
        if (moviePlayer.classList.contains('ytp-live') || moviePlayer.querySelector('.ytp-time-display.ytp-live')) {
            isLive = true;
        }
        const liveBadge = moviePlayer.querySelector('.ytp-live-badge');
        if (liveBadge) {
            const st = pageWin.getComputedStyle(liveBadge);
            const visible = st && st.display !== 'none' && st.visibility !== 'hidden';
            if (visible) {
                isLive = true;
                // YouTubeの「● ライブ」ボタンはライブ先端にいるとき disabled / ytp-live-badge-is-livehead が付く
                atLiveEdge =
                    liveBadge.disabled ||
                    liveBadge.hasAttribute('disabled') ||
                    liveBadge.classList.contains('ytp-live-badge-is-livehead');
            }
        }

        if (isLive && mainVideo && Number.isFinite(mainVideo.duration) && mainVideo.duration > 0) {
            if (mainVideo.duration - mainVideo.currentTime < 15) {
                atLiveEdge = true;
            }
        }

        return { isLive, atLiveEdge };
    }

    function isVideoAdShowing(moviePlayer) {
        if (!moviePlayer) return false;
        return (
            moviePlayer.classList.contains('ad-showing') ||
            moviePlayer.classList.contains('ad-interrupting')
        );
    }

    function isElementVisibleInPlayer(node, moviePlayer, requireEnabled = true) {
        if (!node) return false;
        if (requireEnabled && (node.disabled || node.getAttribute?.('aria-disabled') === 'true')) return false;
        let cur = node;
        while (cur && cur !== moviePlayer && cur.nodeType === 1) {
            if (cur.hasAttribute?.('hidden')) return false;
            const st = pageWin.getComputedStyle?.(cur);
            if (st) {
                if (st.display === 'none' || st.visibility === 'hidden') return false;
                // 親が pointer-events: none でも子の auto が優先されるため、判定するのは要素自身だけ
                if (requireEnabled && cur === node && st.pointerEvents === 'none') return false;
                // 当スクリプトがオーバーレイ層に適用する 0.01 は除外し、YouTube自身が opacity: 0 で隠した要素のみ弾く
                if (cur === node && parseFloat(st.opacity) === 0) return false;
            }
            cur = cur.parentElement;
        }
        if (typeof node.getBoundingClientRect === 'function') {
            const rect = node.getBoundingClientRect();
            if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
        }
        return true;
    }

    function findNativeSkipButton(moviePlayer) {
        if (!moviePlayer) return null;
        const selectors = [
            '.ytp-skip-ad-button',
            '.ytp-ad-skip-button',
            '.ytp-ad-skip-button-modern',
            '.ytp-ad-skip-button-slot button',
            '.ytp-ad-skip-button-container button',
            '[id^="skip-button"] button',
            '[id^="skip-button"]',
        ];
        for (const sel of selectors) {
            const candidates = moviePlayer.querySelectorAll(sel);
            for (const btn of candidates) {
                if (sel === '[id^="skip-button"]' && btn.tagName !== 'BUTTON' && btn.getAttribute?.('role') !== 'button') {
                    continue;
                }
                if (isElementVisibleInPlayer(btn, moviePlayer, true)) {
                    return btn;
                }
            }
        }
        return null;
    }

    function dispatchRobustSkipClick(skipBtn) {
        if (!skipBtn) return;
        let cx = 0;
        let cy = 0;
        try {
            const r = skipBtn.getBoundingClientRect?.();
            if (r && r.width > 0 && r.height > 0) {
                cx = Math.round(r.left + r.width / 2);
                cy = Math.round(r.top + r.height / 2);
            }
        } catch (_) {}

        const evtInit = {
            bubbles: true,
            cancelable: true,
            composed: true,
            button: 0,
            buttons: 1,
            clientX: cx,
            clientY: cy,
        };
        try {
            if (typeof pageWin.PointerEvent === 'function') {
                skipBtn.dispatchEvent(new pageWin.PointerEvent('pointerdown', Object.assign({ pointerType: 'mouse', isPrimary: true }, evtInit)));
            }
            if (typeof pageWin.MouseEvent === 'function') {
                skipBtn.dispatchEvent(new pageWin.MouseEvent('mousedown', evtInit));
            }
            if (typeof pageWin.PointerEvent === 'function') {
                skipBtn.dispatchEvent(new pageWin.PointerEvent('pointerup', Object.assign({ pointerType: 'mouse', isPrimary: true }, evtInit, { buttons: 0 })));
            }
            if (typeof pageWin.MouseEvent === 'function') {
                skipBtn.dispatchEvent(new pageWin.MouseEvent('mouseup', Object.assign({}, evtInit, { buttons: 0 })));
            }
        } catch (_) {}
        try {
            skipBtn.click();
        } catch (_) {}
    }

    // 左上の広告表示の文言
    const AD_STATUS_TEXTS = {
        ja: {
            playing: '広告が再生されています',
            withType: (type) => `広告が再生されています（${type}）`,
            skippable: 'スキップ可能広告',
            nonSkippable: 'スキップ不可広告',
            bumper: 'バンパー広告',
        },
        en: {
            playing: 'Ad playing',
            withType: (type) => `Ad playing (${type})`,
            skippable: 'Skippable ad',
            nonSkippable: 'Non-skippable ad',
            bumper: 'Bumper ad',
        },
    };

    function getAdStatusTexts() {
        return isJapaneseUi() ? AD_STATUS_TEXTS.ja : AD_STATUS_TEXTS.en;
    }

    // 広告の種類を AD_STATUS_TEXTS のキーで返す。広告が始まった直後でまだ判別できない間だけ空文字
    function getAdTypeLabel(moviePlayer) {
        if (!moviePlayer || !isVideoAdShowing(moviePlayer)) return '';
        const dur = getMainVideo(moviePlayer)?.duration;
        // 長さが変わったら次の広告に切り替わったとみなし、判別の猶予を取り直す（ライブ本体の長さが少しずつ伸びる分は除く）
        if (!Object.is(dur, state.adTypeDuration)) {
            const diff = dur - state.adTypeDuration;
            const isLiveGrowth = state.isLiveStream && diff > 0 && diff < 15;
            state.adTypeDuration = dur;
            if (!isLiveGrowth) state.adEnteredAt = Date.now();
        }
        // スキップボタンは、押せるようになる前から非表示の状態で存在する。
        // アカウントや実験によってクラス名が変わるため部分一致で探す
        if (moviePlayer.querySelector('[class*="skip-ad-button"], [class*="ad-skip-button"], [id^="skip-button"]')) {
            return 'skippable';
        }
        // ボタンの描画は広告開始より少し遅れるため、猶予を過ぎるまでスキップ不可と決めない
        if (Date.now() - state.adEnteredAt < 1000 || getMainVideo(moviePlayer)?.currentTime < 0.7) return '';
        // バンパー広告は最長6秒（実ファイルの端数を見込む）
        return dur > 0 && dur < 6.9 ? 'bumper' : 'nonSkippable';
    }

    function getAdStatusText(moviePlayer) {
        const type = getAdTypeLabel(moviePlayer);
        if (type && type !== state.lastAdTypeLabel) {
            state.lastAdTypeLabel = type;
            log(`Ad type: ${type} (duration=${getMainVideo(moviePlayer)?.duration})`);
        }
        const texts = getAdStatusTexts();
        return type ? texts.withType(texts[type]) : texts.playing;
    }

    // スキップ可能になった広告を自動で終わらせる。手動クリックは求めない
    function skipAdAutomatically(moviePlayer, mainVideo, skipBtn, isStuck) {
        const now = Date.now();
        if (now - state.lastAutoSkipAttemptAt >= 600) {
            state.lastAutoSkipAttemptAt = now;
            dispatchRobustSkipClick(skipBtn);
        }

        // YouTube はスクリプトからのクリックを無視することがあるため、残りを早送りして終わらせる。
        // 配信本体に埋め込まれたライブ広告(SSAI)は早送りすると復帰できなくなるので isFiniteBackgroundAd で除外される
        if (!mainVideo || mainVideo.ended || !isFiniteBackgroundAd(moviePlayer, mainVideo)) return;
        if (mainVideo.currentTime >= mainVideo.duration - 0.9 && !isStuck) return;

        if (isStuck) {
            // 早送りしても進まない場合は、末尾へ移動して終了させる（2秒間隔）
            if (now - state.lastAdUnstickAt < 2000) return;
            state.lastAdUnstickAt = now;
            log('Ad is stuck; seeking to its end');
            try {
                mainVideo.playbackRate = 1;
                mainVideo.currentTime = Math.max(mainVideo.currentTime, mainVideo.duration - 0.3);
                mainVideo.play().catch(() => {});
            } catch (_) {}
            return;
        }

        if (now - state.adSkipFirstSeenAt <= 350) return;

        // 早送りでも5秒以上かかる長い広告は、末尾の直前へ移動する
        if ((mainVideo.duration - mainVideo.currentTime) / 16 > 5 && now - state.lastAdUnstickAt > 2000) {
            state.lastAdUnstickAt = now;
            log(`Long ad (${formatTime(mainVideo.duration)}); jumping to its end`);
            try {
                mainVideo.currentTime = mainVideo.duration - 1.5;
            } catch (_) {}
            return;
        }

        // 速度を戻されても次の周期で掛け直す
        if (mainVideo.playbackRate <= 2) {
            for (const rate of [16, 8, 4]) {
                try {
                    mainVideo.playbackRate = rate;
                    break;
                } catch (_) {}
            }
        }
    }

    function enterAdPreviewMode(moviePlayer, mainVideo, urlVideoId) {
        if (state.adEndTimer) {
            clearTimeout(state.adEndTimer);
            state.adEndTimer = null;
        }
        if (state.isSwitching && state.activeSwitchVideoId === urlVideoId) {
            return;
        }

        const wasMuted =
            typeof moviePlayer.isMuted === 'function'
                ? Boolean(moviePlayer.isMuted())
                : Boolean(mainVideo?.muted);
        const volume =
            typeof moviePlayer.getVolume === 'function'
                ? Number(moviePlayer.getVolume())
                : Math.round((mainVideo?.volume ?? 1) * 100);
        const currentRate =
            typeof moviePlayer.getPlaybackRate === 'function'
                ? Number(moviePlayer.getPlaybackRate()) || 1
                : (mainVideo?.playbackRate || 1);
        const playbackRate =
            state.lastContentPlaybackRate && Number.isFinite(state.lastContentPlaybackRate)
                ? state.lastContentPlaybackRate
                : currentRate;

        const liveInfo = detectLiveStreamState(moviePlayer, mainVideo);
        state.isLiveStream = liveInfo.isLive;
        state.wasAtLiveEdge = liveInfo.atLiveEdge;

        const liveOffsetSec =
            liveInfo.isLive && !liveInfo.atLiveEdge && state.lastContentDuration > 0
                ? Math.max(0, state.lastContentDuration - (state.lastContentTime || 0))
                : 0;

        state.savedMain = {
            wasMuted,
            volume: Number.isFinite(volume) ? volume : 100,
            playbackRate,
            startTime: state.lastContentTime || 0,
            wasLive: liveInfo.isLive,
            wasAtLiveEdge: liveInfo.atLiveEdge,
            liveOffsetSec,
        };

        state.isSwitching = true;
        state.activeSwitchVideoId = urlVideoId;
        state.userPausedPreview = false;
        state.adSkipFirstSeenAt = 0;
        state.lastAutoSkipAttemptAt = 0;
        state.bgAdLastTime = mainVideo && Number.isFinite(mainVideo.currentTime) ? mainVideo.currentTime : -1;
        state.bgAdLastProgressAt = Date.now();
        state.bgAdLastDuration = mainVideo && Number.isFinite(mainVideo.duration) ? mainVideo.duration : 0;
        state.bgAdDurationGrew = false;
        bgAdPausedTicks = 0;

        log(
            `Ad detected on ${liveInfo.isLive ? 'LIVE' : 'VOD'} video=${urlVideoId} at ${formatTime(state.savedMain.startTime)}; switching to inline preview`
        );

        enforceMainPlayerSilent(moviePlayer);
        moviePlayer.classList.add('yt-ad-ip-masked');

        ensureOverlayUI(moviePlayer);
        if (ui.autonavBtn) {
            const checked = moviePlayer.querySelector('.ytp-autonav-toggle-button')?.getAttribute('aria-checked') === 'true';
            if (checked) ui.autonavBtn.classList.add('on');
            else ui.autonavBtn.classList.remove('on');
        }
        state.adEnteredAt = Date.now();
        state.lastAdTypeLabel = '';
        ui.statusText.textContent = getAdStatusText(moviePlayer);
        ui.overlay.classList.remove('no-controls', 'live-mode');
        if (liveInfo.isLive) ui.overlay.classList.add('live-mode');
        ui.overlay.classList.add('active');
        revealControlsTemporarily();

        const sessionToken = ++state.activeSessionToken;

        // ライブ配信は現在時刻≒durationのためポストロール判定を絶対に発火させない
        const isPostRoll =
            !liveInfo.isLive &&
            state.lastContentDuration > 5 &&
            state.savedMain.startTime >= state.lastContentDuration - 1.2;

        if (isPostRoll) {
            state.previewMode = 'ended';
            hidePosterFrame();
            ui.overlay.classList.add('no-controls');
            ui.endedMainText.textContent = tr('動画本編は終了しました（後広告の終了を待機中...）', 'The video has ended (waiting for the ad to finish...)');
            ui.diagText.textContent = '';
            ui.endedMsg.classList.add('visible');
        } else {
            showPosterFrameForEntry(urlVideoId);
            startPreviewPlayback(urlVideoId, state.savedMain.startTime, sessionToken);
        }
    }

    function scheduleExitAdPreviewMode() {
        if (state.adEndTimer || state.isHandingOver) return;
        const mpNow = getMoviePlayer();
        const mvNow = getMainVideo(mpNow);
        const expectedId = getCurrentVideoId();
        const loadedId = mpNow?.getVideoData?.()?.video_id;
        // 本編動画へすでに切り替わって再生中ならデバウンス待ち 0ms で即シームレス復帰へ入る
        if (
            mpNow &&
            mvNow &&
            !isVideoAdShowing(mpNow) &&
            loadedId &&
            expectedId &&
            loadedId === expectedId &&
            mvNow.readyState >= 2 &&
            !mvNow.paused
        ) {
            exitAdPreviewMode(true);
            return;
        }
        state.adEndTimer = setTimeout(() => {
            state.adEndTimer = null;
            const moviePlayer = getMoviePlayer();
            if (!isVideoAdShowing(moviePlayer)) {
                exitAdPreviewMode(true);
            }
        }, CONFIG.AD_END_DEBOUNCE_MS);
    }

    function snapMainLiveToEdge(mp, mv) {
        if (!mp || !mv || isVideoAdShowing(mp)) return;
        const now = Date.now();
        if (now - state.lastLiveSnapMs < 350) return;

        // 1. 公式の「ライブ」バッジが遅延状態ならクリックのみ実行（直後に mv.currentTime を同時変更しない）
        const liveBadge = mp.querySelector('.ytp-live-badge');
        if (
            liveBadge &&
            !liveBadge.disabled &&
            !liveBadge.hasAttribute('disabled') &&
            !liveBadge.classList.contains('ytp-live-badge-is-livehead')
        ) {
            state.lastLiveSnapMs = now;
            try {
                liveBadge.click();
            } catch (_) {}
            return;
        }
        // 2. ライブバッジが不要な場合のみ、既にデコード可能なバッファ先端が 2秒以上先にあればスナップ
        try {
            if (mv.readyState >= 3 && !mv.seeking && mv.buffered && mv.buffered.length > 0) {
                const bufEnd = mv.buffered.end(mv.buffered.length - 1);
                if (Number.isFinite(bufEnd) && bufEnd - mv.currentTime > 2.0) {
                    state.lastLiveSnapMs = now;
                    mv.currentTime = Math.max(mv.currentTime, bufEnd - 0.25);
                }
            }
        } catch (_) {}
    }

    // 裏で消音中の本編を、再生中のプレビューと同じ位置に合わせる。音が重複・欠落しないよう、揃ってから切り替える
    async function alignMainToPreview(isCurrent, seekMain, baseRate, isPaused) {
        const ALIGNED_SEC = 0.05;
        const NUDGE_MAX_SEC = 1.5;
        const deadline = Date.now() + 8000;
        let lastSeekAt = Date.now();
        let seekLatencySec = 0;
        let waitingSeek = true;
        let mv = null;

        while (isCurrent() && Date.now() < deadline) {
            const mp = getMoviePlayer();
            mv = getMainVideo(mp);
            if (!mp || !mv || isVideoAdShowing(mp) || state.previewVideoEl?.ended) break;
            if (mv.readyState < 3 || mv.seeking) {
                await sleep(15);
                continue;
            }
            const diff = mv.currentTime - getPreviewCurrentTime();
            if (Math.abs(diff) < ALIGNED_SEC || (isPaused && Math.abs(diff) < 0.2)) break;

            if (isPaused || Math.abs(diff) > NUDGE_MAX_SEC) {
                // 大きなズレはシークし直す。シークにかかる時間の分だけ先を狙う
                const elapsedMs = Date.now() - lastSeekAt;
                if (elapsedMs > 400 || Math.abs(diff) < 8) {
                    if (waitingSeek) seekLatencySec = Math.min(3, elapsedMs / 1000);
                    lastSeekAt = Date.now();
                    seekMain(mp, mv, getPreviewCurrentTime() + (isPaused ? 0 : seekLatencySec * baseRate));
                    await sleep(120);
                }
            } else {
                // 小さなズレは消音のまま速度を変えて詰める（再シークの待ち時間が発生しない）
                waitingSeek = false;
                if (mv.paused) mv.play().catch(() => {});
                const rate = diff < 0 ? baseRate * 2 : baseRate * 0.5;
                if (mv.playbackRate !== rate) mv.playbackRate = rate;
            }
            await sleep(10);
        }
        if (mv && mv.playbackRate !== baseRate) mv.playbackRate = baseRate;
    }

    function exitAdPreviewMode(syncSeekToMain, options = {}) {
        const manualDismiss = Boolean(options.manualDismiss);
        if (state.adEndTimer) {
            clearTimeout(state.adEndTimer);
            state.adEndTimer = null;
        }
        if (state.controlsHideTimer) {
            clearTimeout(state.controlsHideTimer);
            state.controlsHideTimer = null;
        }
        if (!state.isSwitching) return;

        const moviePlayer = getMoviePlayer();
        const shouldSync =
            syncSeekToMain &&
            !manualDismiss &&
            state.previewMode !== 'ended' &&
            state.previewMode !== 'restricted' &&
            state.previewMode !== 'none' &&
            state.activeSwitchVideoId === getCurrentVideoId();

        const isLiveSession = Boolean(state.isLiveStream || state.savedMain.wasLive || state.previewMode === 'live_dash');
        const watchedLiveElapsedSec = Math.max(0, state.accumulatedPlaySec - state.savedMain.startTime);
        const previewDur = getPreviewDuration();
        const previewCur = getPreviewCurrentTime();
        const isPostRollEnded = !isLiveSession && state.previewMode === 'ended';
        const previewFinished = Boolean(
            !isLiveSession &&
            (isPostRollEnded ||
                state.previewVideoEl?.ended ||
                (previewDur > 5 && previewCur >= previewDur - 1.0))
        );

        let resumeTime = !shouldSync
            ? null
            : isLiveSession
              ? state.savedMain.wasAtLiveEdge
                  ? null // ライブ先端視聴中だった場合は過去秒へシークせずライブ最新位置に復帰
                  : state.savedMain.startTime + watchedLiveElapsedSec
              : previewFinished && previewDur > 0
                ? Math.max(0, previewDur - 0.1)
                : Math.max(state.savedMain.startTime, previewCur);
        const shouldJumpToLiveEdge = Boolean(shouldSync && isLiveSession && state.savedMain.wasAtLiveEdge);
        const shouldPauseMain = !manualDismiss && (state.userPausedPreview || previewFinished);
        const saved = Object.assign({}, state.savedMain);
        const myHandoverToken = ++state.handoverToken;

        const applySeekToMain = (mp, mv, targetTime) => {
            if (targetTime === null || !Number.isFinite(targetTime)) return;
            state.lastContentTime = targetTime;
            try {
                if (typeof mp.seekTo === 'function') {
                    mp.seekTo(targetTime, true);
                } else {
                    mv.currentTime = targetTime;
                }
            } catch (_) {}
        };

        const finalizeSwapToMain = () => {
            if (myHandoverToken !== state.handoverToken) return;
            state.isHandingOver = false;

            const mp = getMoviePlayer();
            // 別の動画へ移動した・閉じた場合は、広告中でも前の動画のプレビューを必ず終わらせる
            const currentId = getCurrentVideoId();
            const leftVideo = state.activeSwitchVideoId !== currentId;
            if (!manualDismiss && !leftVideo && isVideoAdShowing(mp)) {
                // ハンドオーバー中に次の広告が割り込んだ場合はオーバーレイを維持してチラつきを防止
                return;
            }
            // 本編の準備を待つ間もプレビューは進むため、復帰位置を今の位置に更新する（古い位置へ巻き戻さない）
            if (resumeTime !== null && !isLiveSession && !previewFinished) {
                resumeTime = Math.max(resumeTime, getPreviewCurrentTime());
            }

            log(
                `${manualDismiss ? 'Manual return' : 'Ad finished'}; restoring main player${
                    shouldJumpToLiveEdge ? ' at LIVE edge' : resumeTime !== null ? ` at ${formatTime(resumeTime)}` : ''
                }`
            );

            state.isSwitching = false;
            state.activeSwitchVideoId = null;
            state.lastAdEndMs = Date.now();

            stopPreviewPlayback();
            if (ui) {
                setSettingsMenuOpen(false);
                ui.overlay.classList.remove('active', 'iframe-mode', 'no-controls', 'live-mode', 'has-urgent-action');
                hideGateNotice();
                ui.skipBtn.style.display = 'none';
            }

            if (!mp) return;
            mp.classList.remove('yt-ad-ip-masked');

            const restoreMainPlayer = (attempt = 0) => {
                const curMp = getMoviePlayer();
                const mv = getMainVideo(curMp);
                if (!curMp || !mv) return;
                const stillInAd = isVideoAdShowing(curMp);
                if (stillInAd && !manualDismiss && !leftVideo) return;

                const loadedVidId = curMp.getVideoData?.()?.video_id;
                const expectedVidId = getCurrentVideoId();
                if (!stillInAd && shouldSync && loadedVidId && expectedVidId && loadedVidId !== expectedVidId && attempt < 15) {
                    setTimeout(() => restoreMainPlayer(attempt + 1), 80);
                    return;
                }

                const medias = getAllMainPlayerMedia(curMp);
                for (const m of medias) {
                    m.muted = Boolean(saved.wasMuted);
                    m.volume = Math.max(0, Math.min(1, saved.volume / 100));
                    if (m.tagName === 'VIDEO') {
                        try {
                            m.playbackRate = stillInAd ? 1 : (saved.playbackRate || 1);
                        } catch (_) {}
                    }
                }
                if (!saved.wasMuted && typeof curMp.isMuted === 'function' && curMp.isMuted()) {
                    try {
                        curMp.unMute();
                    } catch (_) {}
                }
                if (typeof curMp.setVolume === 'function') {
                    try {
                        curMp.setVolume(saved.volume);
                    } catch (_) {}
                }
                if (!stillInAd && typeof curMp.setPlaybackRate === 'function') {
                    try {
                        curMp.setPlaybackRate(saved.playbackRate);
                    } catch (_) {}
                }
                try {
                    mv.playbackRate = stillInAd ? 1 : (saved.playbackRate || 1);
                } catch (_) {}

                // 閉じられたプレイヤーを勝手に再生し直さない
                if (!currentId) return;

                if (stillInAd) {
                    if (mv.paused && !mv.ended) {
                        curMp.playVideo?.();
                        mv.play().catch(() => {});
                    }
                    return;
                }

                if (shouldJumpToLiveEdge) {
                    snapMainLiveToEdge(curMp, mv);
                    // 復帰直後に YouTube 本体側でライブバッジが遅延表示に切り替わった場合も即座に先端へ合わせる
                    for (const delay of [250, 700]) {
                        setTimeout(() => {
                            const mp2 = getMoviePlayer();
                            const mv2 = getMainVideo(mp2);
                            if (mp2 && mv2 && !isVideoAdShowing(mp2) && !state.isSwitching) {
                                snapMainLiveToEdge(mp2, mv2);
                            }
                        }, delay);
                    }
                } else {
                    const liveTargetTime =
                        resumeTime !== null
                            ? Math.max(resumeTime, !isLiveSession && !previewFinished ? getPreviewCurrentTime() : 0)
                            : null;
                    if (liveTargetTime !== null && !mv.seeking && Math.abs(mv.currentTime - liveTargetTime) > 1.2) {
                        applySeekToMain(curMp, mv, liveTargetTime);
                    } else if (liveTargetTime !== null) {
                        state.lastContentTime = liveTargetTime;
                    }

                    if (shouldSync && liveTargetTime !== null && mv.readyState === 0) {
                        mv.addEventListener(
                            'loadedmetadata',
                            () => {
                                if (!isVideoAdShowing(curMp) && !state.isSwitching && !mv.seeking) {
                                    applySeekToMain(curMp, mv, liveTargetTime);
                                }
                            },
                            { once: true }
                        );
                    }

                    if (liveTargetTime !== null && liveTargetTime > 1.5) {
                        setTimeout(() => {
                            const mp2 = getMoviePlayer();
                            const mv2 = getMainVideo(mp2);
                            if (mp2 && mv2 && !isVideoAdShowing(mp2) && !state.isSwitching && !mv2.seeking && mv2.readyState >= 2) {
                                if (Math.abs(mv2.currentTime - liveTargetTime) > 2.5 && mv2.currentTime < liveTargetTime) {
                                    applySeekToMain(mp2, mv2, liveTargetTime);
                                }
                            }
                        }, 650);
                    }
                }

                if (isPostRollEnded) {
                    // 後広告（動画本編は既に終了済み）の後は playVideo() を絶対に呼ばない（最初からリプレイ防止）
                    return;
                }

                if (shouldPauseMain) {
                    curMp.pauseVideo?.();
                    mv.pause();
                } else {
                    const mainAlreadyEnded =
                        curMp.classList.contains('ended-mode') ||
                        mv.ended ||
                        (!isLiveSession && Number.isFinite(mv.duration) && mv.duration > 5 && mv.currentTime >= mv.duration - 1.0);
                    if (mv.paused && !mainAlreadyEnded) {
                        curMp.playVideo?.();
                        mv.play().catch(() => {});
                    }
                    for (const delay of [350, 900, 1800, 3000]) {
                        setTimeout(() => {
                            const mp2 = getMoviePlayer();
                            const mv2 = getMainVideo(mp2);
                            if (!mp2 || !mv2 || isVideoAdShowing(mp2) || state.isSwitching) return;
                            const ended2 =
                                mp2.classList.contains('ended-mode') ||
                                mv2.ended ||
                                (!isLiveSession && Number.isFinite(mv2.duration) && mv2.duration > 5 && mv2.currentTime >= mv2.duration - 1.0);
                            if (mv2.paused && !ended2) {
                                mp2.playVideo?.();
                                mv2.play().catch(() => {});
                            }
                        }, delay);
                    }
                }
            };

            restoreMainPlayer(0);
        };

        // ゼロ遅延シームレス・ハンドオーバー：
        // オーバーレイを消す前に背面（ミュート中）の本体プレイヤーを目標フレーム／ライブ先端へ先行同期し、
        // デコード完了と同時に 1 フレームで切り替える（暗転・スピナー・音声途切れを防止）
        const mvNow = getMainVideo(moviePlayer);
        if (shouldSync && !previewFinished && moviePlayer && mvNow && !isVideoAdShowing(moviePlayer)) {
            if (shouldJumpToLiveEdge) {
                snapMainLiveToEdge(moviePlayer, mvNow);
            } else if (resumeTime !== null) {
                applySeekToMain(moviePlayer, mvNow, resumeTime);
            }
            if (!shouldPauseMain && mvNow.paused && !mvNow.ended) {
                moviePlayer.playVideo?.();
                mvNow.play().catch(() => {});
            }

            if (!isLiveSession && resumeTime !== null) {
                state.isHandingOver = true;
                alignMainToPreview(
                    () => myHandoverToken === state.handoverToken,
                    (mp, mv, sec) => applySeekToMain(mp, mv, sec),
                    saved.playbackRate || 1,
                    shouldPauseMain
                ).then(finalizeSwapToMain, finalizeSwapToMain);
                return;
            }

            const isMainFrameReady = () => {
                if (myHandoverToken !== state.handoverToken) return true;
                const mpCheck = getMoviePlayer();
                const mvCheck = getMainVideo(mpCheck);
                if (!mpCheck || !mvCheck || isVideoAdShowing(mpCheck)) return true;
                if (mvCheck.readyState < 3 || mvCheck.seeking) return false;
                if (!shouldJumpToLiveEdge && resumeTime !== null && Math.abs(mvCheck.currentTime - resumeTime) > 1.5) {
                    return false;
                }
                return true;
            };

            if (isMainFrameReady()) {
                finalizeSwapToMain();
                return;
            }

            state.isHandingOver = true;
            let done = false;
            const complete = () => {
                if (done) return;
                done = true;
                clearTimeout(maxTimer);
                clearInterval(pollTimer);
                mvNow.removeEventListener('seeked', onSignal);
                mvNow.removeEventListener('canplay', onSignal);
                mvNow.removeEventListener('playing', onSignal);
                finalizeSwapToMain();
            };
            const onSignal = () => {
                if (isMainFrameReady()) complete();
            };
            const maxTimer = setTimeout(complete, CONFIG.HANDOVER_MAX_WAIT_MS);
            const pollTimer = setInterval(onSignal, 35);
            mvNow.addEventListener('seeked', onSignal);
            mvNow.addEventListener('canplay', onSignal);
            mvNow.addEventListener('playing', onSignal);
            return;
        }

        finalizeSwapToMain();
    }

    // =========================================================================
    // メイン監視ループ & イベントフック
    // =========================================================================

    function updateWhileSwitching(moviePlayer, mainVideo) {
        advancePlayClock();

        // 背面広告の進行・2本目広告への切替・ライブSSAI duration増加を監視
        const now = Date.now();
        if (mainVideo) {
            const ct = mainVideo.currentTime;
            const dur = mainVideo.duration;
            if (Number.isFinite(dur) && dur > 0) {
                if (state.bgAdLastDuration > 0) {
                    const durDiff = dur - state.bgAdLastDuration;
                    // ライブSSAIでは duration が少しずつ増え続ける一方、2本目広告は currentTime が先頭に戻る
                    if (state.isLiveStream && durDiff > 0.25 && durDiff < 15 && ct >= state.bgAdLastTime - 0.5) {
                        state.bgAdDurationGrew = true;
                        // 配信本体に埋め込まれた広告と分かったら早送りを解除する
                        if (mainVideo.playbackRate > 2) mainVideo.playbackRate = 1;
                    } else if (
                        (state.bgAdLastTime > 3 && ct < 1.5) ||
                        (Math.abs(durDiff) > 2 && ct < 2)
                    ) {
                        // 2本目以降の広告 (Ad 2/2) へ移行
                        state.adEnteredAt = now;
                        state.adSkipFirstSeenAt = 0;
                        state.lastAutoSkipAttemptAt = 0;
                        state.bgAdDurationGrew = false;
                        if (mainVideo.playbackRate > 2) {
                            try {
                                mainVideo.playbackRate = 1;
                            } catch (_) {}
                        }
                    }
                }
                state.bgAdLastDuration = dur;
            }
            if (Number.isFinite(ct) && Math.abs(ct - state.bgAdLastTime) > 0.05) {
                state.bgAdLastTime = ct;
                state.bgAdLastProgressAt = now;
            }
        }

        enforceMainPlayerSilent(moviePlayer);

        if (!ui) return;
        recoverStalledPreview(state.activeSwitchVideoId);
        mountOverlayContainer(moviePlayer);

        const bgStalledSec = state.bgAdLastProgressAt > 0 ? (now - state.bgAdLastProgressAt) / 1000 : 0;
        const bgAdStuck = Boolean(mainVideo && ((mainVideo.ended && bgStalledSec > 2.5) || bgStalledSec > 5.0));

        const statusText = getAdStatusText(moviePlayer);
        if (ui.statusText.textContent !== statusText) ui.statusText.textContent = statusText;

        const nativeSkip = findNativeSkipButton(moviePlayer);
        if (nativeSkip) {
            ui.skipBtn.style.display = 'inline-flex';
            if (!state.adSkipFirstSeenAt) state.adSkipFirstSeenAt = now;
            skipAdAutomatically(moviePlayer, mainVideo, nativeSkip, bgAdStuck);
        } else {
            state.adSkipFirstSeenAt = 0;
            ui.skipBtn.style.display = 'none';
        }

        if (nativeSkip || bgAdStuck) ui.overlay.classList.add('has-urgent-action');
        else ui.overlay.classList.remove('has-urgent-action');

        if (isDirectVideoPreviewMode()) {
            const vid = state.previewVideoEl;
            if (state.previewMode === 'live_dash' || state.isLiveStream) {
                ui.overlay.classList.add('live-mode');
            } else {
                const cur = getPreviewCurrentTime();
                const dur = getPreviewDuration();
                if (dur > 0) {
                    const ratio = Math.max(0, Math.min(1, cur / dur));
                    ui.seekInput.value = String(Math.round(ratio * 1000));
                    if (ui.progressPlay) ui.progressPlay.style.transform = `scaleX(${ratio})`;
                    if (ui.scrubber) ui.scrubber.style.left = `${ratio * 100}%`;
                    if (ui.progressLoad && vid?.buffered?.length > 0) {
                        const bufEnd = vid.buffered.end(vid.buffered.length - 1);
                        ui.progressLoad.style.transform = `scaleX(${Math.max(0, Math.min(1, bufEnd / dur))})`;
                    }
                }
                if (ui.timeCurrentEl) ui.timeCurrentEl.textContent = formatTime(cur);
                if (ui.timeDurationEl) ui.timeDurationEl.textContent = formatTime(dur);
            }
            const paused = Boolean(vid?.paused);
            updatePlayPauseIconUI(paused);
        }
    }

    function recordContentProgress(moviePlayer, mainVideo, urlVideoId) {
        if (!mainVideo || !urlVideoId) return;
        const loadedVideoId = moviePlayer.getVideoData?.()?.video_id;
        if (loadedVideoId && loadedVideoId !== urlVideoId) return;

        const liveInfo = detectLiveStreamState(moviePlayer, mainVideo);
        state.isLiveStream = liveInfo.isLive;
        state.wasAtLiveEdge = liveInfo.atLiveEdge;

        const ct = mainVideo.currentTime;
        if (Number.isFinite(ct) && ct >= 0) {
            if (ct < 0.3 && state.lastContentTime > 3 && !mainVideo.seeking) {
                return;
            }
            state.lastContentTime = ct;
        }

        const dur = mainVideo.duration;
        if (Number.isFinite(dur) && dur > 0) {
            state.lastContentDuration = dur;
        }

        const pr =
            typeof moviePlayer.getPlaybackRate === 'function'
                ? Number(moviePlayer.getPlaybackRate())
                : mainVideo.playbackRate;
        if (Number.isFinite(pr) && pr > 0 && pr <= 4) {
            state.lastContentPlaybackRate = pr;
        }

        if (state.mainAudioTrack.videoId !== urlVideoId || Date.now() - state.mainAudioTrack.readAt > 2000) {
            state.mainAudioTrack = { videoId: urlVideoId, id: readMainAudioTrackId(moviePlayer), readAt: Date.now() };
        }

        captureMainVideoFrame(mainVideo, urlVideoId);
    }

    function tick() {
        if (checkAndHandlePremium()) return;
        injectStyles();
        applyYouTubePlusLogo();

        const urlVideoId = getCurrentVideoId();
        if (!urlVideoId) {
            if (state.isSwitching) exitAdPreviewMode(false);
            state.trackedVideoId = null;
            return;
        }

        if (state.trackedVideoId !== urlVideoId) {
            if (state.isSwitching && state.activeSwitchVideoId !== urlVideoId) {
                exitAdPreviewMode(false);
            }
            state.trackedVideoId = urlVideoId;
            state.lastContentTime = parseUrlStartTime();
            state.lastContentDuration = 0;
            state.lastContentPlaybackRate = null;
            state.isLiveStream = false;
            state.wasAtLiveEdge = false;
            state.manuallyDismissedAdBreak = false;
            // 動画ページ遷移直後にストリーム情報＋先頭チャンクを裏で先読み開始し、プリロール広告の初動を即再生化
            prewarmVideoStream(urlVideoId);
        }

        const moviePlayer = getMoviePlayer();
        if (!moviePlayer) return;
        const mainVideo = getMainVideo(moviePlayer);
        const adShowing = isVideoAdShowing(moviePlayer);

        if (adShowing) {
            if (state.manuallyDismissedAdBreak) {
                return;
            }
            if (!state.isSwitching) {
                enterAdPreviewMode(moviePlayer, mainVideo, urlVideoId);
            } else {
                if (state.adEndTimer) {
                    clearTimeout(state.adEndTimer);
                    state.adEndTimer = null;
                }
                if (state.isHandingOver) {
                    state.handoverToken += 1;
                    state.isHandingOver = false;
                }
                updateWhileSwitching(moviePlayer, mainVideo);
            }
        } else {
            state.manuallyDismissedAdBreak = false;
            if (state.isSwitching) {
                scheduleExitAdPreviewMode();
            } else {
                recordContentProgress(moviePlayer, mainVideo, urlVideoId);
            }
        }
    }

    let observedPlayer = null;
    let pendingMutationTick = false;
    const playerClassObserver = new MutationObserver(() => {
        if (pendingMutationTick) return;
        pendingMutationTick = true;
        setTimeout(() => {
            pendingMutationTick = false;
            tick();
        }, 0);
    });

    function attachPlayerObserver() {
        const mp = getMoviePlayer();
        if (mp && mp !== observedPlayer) {
            playerClassObserver.disconnect();
            playerClassObserver.observe(mp, {
                attributes: true,
                attributeFilter: ['class'],
            });
            observedPlayer = mp;
        }
    }

    function extractVideoIdFromHref(href) {
        if (!href || typeof href !== 'string') return null;
        try {
            const u = new URL(href, pageWin.location.origin);
            if (u.pathname === '/watch') return u.searchParams.get('v');
            const lm = u.pathname.match(/^\/live\/([A-Za-z0-9_-]{11})/);
            return lm ? lm[1] : null;
        } catch (_) {
            return null;
        }
    }

    // YouTube SPA 遷移: サムネイルにホバー（120ms滞在）またはクリックした瞬間からストリーム＋先頭チャンクを先読み
    let hoverPrewarmTimer = null;
    let lastHoverPrewarmId = null;
    document.addEventListener(
        'mouseover',
        (e) => {
            const link = e.target?.closest?.('a[href*="/watch"], a[href*="/live/"]');
            if (!link) return;
            const nextId = extractVideoIdFromHref(link.getAttribute('href'));
            if (!nextId || nextId === state.trackedVideoId || nextId === lastHoverPrewarmId) return;
            if (hoverPrewarmTimer) clearTimeout(hoverPrewarmTimer);
            hoverPrewarmTimer = setTimeout(() => {
                hoverPrewarmTimer = null;
                lastHoverPrewarmId = nextId;
                prewarmVideoStream(nextId, true);
            }, 120);
        },
        true
    );

    document.addEventListener(
        'pointerdown',
        (e) => {
            if (hoverPrewarmTimer) {
                clearTimeout(hoverPrewarmTimer);
                hoverPrewarmTimer = null;
            }
            const link = e.target?.closest?.('a[href*="/watch"], a[href*="/live/"]');
            if (!link) return;
            const nextId = extractVideoIdFromHref(link.getAttribute('href'));
            if (nextId && nextId !== state.trackedVideoId) {
                prewarmVideoStream(nextId, true);
            }
        },
        true
    );

    pageWin.addEventListener('yt-navigate-start', (e) => {
        if (state.isSwitching) exitAdPreviewMode(false);
        const nextId =
            e?.detail?.endpoint?.watchEndpoint?.videoId ||
            extractVideoIdFromHref(e?.detail?.url);
        if (nextId && nextId !== state.trackedVideoId) {
            prewarmVideoStream(nextId, true);
        }
    });

    pageWin.addEventListener('yt-navigate-finish', () => {
        attachPlayerObserver();
        tick();
    });

    document.addEventListener('fullscreenchange', () => {
        const mp = getMoviePlayer();
        if (mp && ui) mountOverlayContainer(mp);
        updateFullscreenIconUI();
    });

    // YouTube 本家同等のキーボードショートカット (captureフェーズで先に処理し、背面の広告プレイヤーへの二重発火を防止)
    document.addEventListener(
        'keydown',
        (e) => {
            if (!state.isSwitching || !isDirectVideoPreviewMode()) return;
            const target = e.target;
            const tag = target?.tagName;
            if (
                tag === 'INPUT' ||
                tag === 'TEXTAREA' ||
                tag === 'SELECT' ||
                target?.isContentEditable ||
                target?.closest?.('[contenteditable="true"]') ||
                e.ctrlKey ||
                e.metaKey ||
                e.altKey
            ) {
                return;
            }
            const consume = () => {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation?.();
            };
            const key = e.key;
            if (key === 'Escape' && ui?.settingsMenu?.classList.contains('open')) {
                consume();
                setSettingsMenuOpen(false);
            } else if (key === 'k' || key === 'K' || key === ' ') {
                consume();
                togglePreviewPlayPause();
                revealControlsTemporarily();
            } else if (key === 'm' || key === 'M') {
                consume();
                togglePreviewMute();
                revealControlsTemporarily();
            } else if (key === 'f' || key === 'F') {
                consume();
                toggleFullscreen(getMoviePlayer());
            } else if (key === 't' || key === 'T') {
                consume();
                toggleTheaterMode(getMoviePlayer());
            } else if ((key === 'ArrowLeft' || key === 'j' || key === 'J') && !state.isLiveStream) {
                consume();
                const delta = key === 'ArrowLeft' ? 5 : 10;
                seekPreviewTo(Math.max(0, getPreviewCurrentTime() - delta));
                revealControlsTemporarily();
            } else if ((key === 'ArrowRight' || key === 'l' || key === 'L') && !state.isLiveStream) {
                consume();
                const delta = key === 'ArrowRight' ? 5 : 10;
                const dur = getPreviewDuration();
                seekPreviewTo(dur > 0 ? Math.min(dur, getPreviewCurrentTime() + delta) : getPreviewCurrentTime() + delta);
                revealControlsTemporarily();
            }
        },
        true
    );

    // =========================================================================
    // 統合モジュール1: ページ内広告非表示（ホーム・検索・関連動画サイドバー等）
    //   - #movie_player 内には一切干渉しない
    //   - YouTube Premium 加入時は自動無効
    // =========================================================================

    const PAGE_AD_STYLE_ID = 'yt-page-ad-hider-style';
    const PAGE_AD_HIDE_CSS = `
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
    const PAGE_AD_MARKERS_SELECTOR = [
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

    let pageAdObserver = null;
    let pageAdSweepScheduled = false;

    function injectPageAdCss() {
        if (!CONFIG.HIDE_PAGE_ADS || state.disabledForPremium) return;
        if (document.getElementById(PAGE_AD_STYLE_ID)) return;
        const root = document.head || document.documentElement;
        if (!root) return;
        const style = document.createElement('style');
        style.id = PAGE_AD_STYLE_ID;
        style.textContent = PAGE_AD_HIDE_CSS;
        root.appendChild(style);
    }

    function hidePageAdContainers(root = document) {
        if (!CONFIG.HIDE_PAGE_ADS || state.disabledForPremium || !root?.querySelectorAll) return;
        const nodes = root.querySelectorAll(PAGE_AD_MARKERS_SELECTOR);
        for (const node of nodes) {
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

    function disablePageAdHider() {
        const styleEl = document.getElementById(PAGE_AD_STYLE_ID);
        if (styleEl && styleEl.parentNode) {
            styleEl.parentNode.removeChild(styleEl);
        }
        document.querySelectorAll('.yt-pah-hidden').forEach((node) => {
            node.classList.remove('yt-pah-hidden');
        });
        try {
            pageAdObserver?.disconnect?.();
        } catch (_) {}
        pageAdObserver = null;
    }

    function schedulePageAdSweep() {
        if (!CONFIG.HIDE_PAGE_ADS || state.disabledForPremium || pageAdSweepScheduled) return;
        pageAdSweepScheduled = true;
        const run = () => {
            pageAdSweepScheduled = false;
            if (checkAndHandlePremium()) return;
            injectPageAdCss();
            hidePageAdContainers(document);
        };
        if (typeof pageWin.requestAnimationFrame === 'function') {
            pageWin.requestAnimationFrame(run);
        } else {
            setTimeout(run, 16);
        }
    }

    function initPageAdHider() {
        if (!CONFIG.HIDE_PAGE_ADS || checkAndHandlePremium()) return;
        injectPageAdCss();
        hidePageAdContainers(document);
        if (!pageAdObserver) {
            pageAdObserver = new MutationObserver((mutations) => {
                if (state.disabledForPremium) return;
                for (const m of mutations) {
                    if (m.addedNodes && m.addedNodes.length > 0) {
                        schedulePageAdSweep();
                        return;
                    }
                }
            });
            const target = document.documentElement || document.body;
            if (target) {
                pageAdObserver.observe(target, { childList: true, subtree: true });
            }
        }
        pageWin.addEventListener('yt-navigate-finish', schedulePageAdSweep);
        pageWin.addEventListener('yt-page-data-updated', schedulePageAdSweep);
    }

    // =========================================================================
    // 統合モジュール2: 旧左サイドバー復元（Fox 新UI解除）
    //   - 右側の関連動画欄には一切干渉しない
    //   - YouTube Premium 加入アカウントでも常時有効
    // =========================================================================

    const CLASSIC_SIDEBAR_STYLE_ID = 'yt-classic-sidebar-style';
    const CLASSIC_LEFT_SIDEBAR_CSS = `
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

        ytd-guide-collapsible-section-entry-renderer[is-expanded] #section-items ytd-guide-entry-renderer {
            opacity: 1 !important;
            visibility: visible !important;
            transition: background-color 0.12s ease !important;
            animation: none !important;
        }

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

        ytd-mini-guide-renderer {
            width: 72px !important;
            padding: 0 4px !important;
        }

        ytd-mini-guide-renderer #items {
            margin-top: 4px !important;
        }

        ytd-mini-guide-entry-renderer {
            width: 64px !important;
            margin: 0 !important;
            padding: 0 !important;
            border-radius: 10px !important;
        }

        ytd-mini-guide-entry-renderer:hover {
            background-color: var(--yt-spec-badge-chip-background) !important;
        }

        ytd-mini-guide-entry-renderer a#endpoint {
            box-sizing: border-box !important;
            width: 64px !important;
            height: auto !important;
            padding: 16px 0 14px !important;
            border-radius: 10px !important;
        }

        ytd-mini-guide-entry-renderer .guide-icon {
            margin: 0 0 6px !important;
            padding: 0 !important;
        }

        /* 新UIは hidden 属性で文字を消しているため、属性が残っていても表示する */
        ytd-mini-guide-entry-renderer .title,
        ytd-mini-guide-entry-renderer .title[hidden] {
            display: block !important;
            max-width: 100% !important;
            font-size: 1rem !important;
            line-height: 1.4rem !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            white-space: nowrap !important;
        }

        ytd-mini-guide-entry-renderer #brand-rim,
        ytd-mini-guide-entry-renderer yt-light-touch-feedback-shape,
        ytd-mini-guide-entry-renderer tp-yt-paper-tooltip {
            display: none !important;
        }
    `;

    let classicSidebarScheduled = false;

    function injectClassicSidebarCss() {
        if (!CONFIG.CLASSIC_LEFT_SIDEBAR) return;
        if (document.getElementById(CLASSIC_SIDEBAR_STYLE_ID)) return;
        const root = document.head || document.documentElement;
        if (!root) return;
        const style = document.createElement('style');
        style.id = CLASSIC_SIDEBAR_STYLE_ID;
        style.textContent = CLASSIC_LEFT_SIDEBAR_CSS;
        root.appendChild(style);
    }

    function stripFoxLayoutAttributes() {
        if (!CONFIG.CLASSIC_LEFT_SIDEBAR) return;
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
            const shouldPinExpanded = !isMoreToggle || CONFIG.CLASSIC_SIDEBAR_EXPAND_MORE;
            if (shouldPinExpanded) {
                sec.setAttribute('data-yt-cs-pinned', '1');
                if (!sec.hasAttribute('is-expanded')) {
                    sec.setAttribute('is-expanded', '');
                }
            }
        }
        for (const node of document.querySelectorAll('ytd-mini-guide-renderer, ytd-mini-guide-entry-renderer')) {
            for (const attr of ['no-labels', 'rail', 'brand-style']) {
                if (node.hasAttribute(attr)) node.removeAttribute(attr);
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

    function scheduleClassicSidebarSync() {
        if (!CONFIG.CLASSIC_LEFT_SIDEBAR || classicSidebarScheduled) return;
        classicSidebarScheduled = true;
        const run = () => {
            classicSidebarScheduled = false;
            injectClassicSidebarCss();
            stripFoxLayoutAttributes();
        };
        if (typeof pageWin.requestAnimationFrame === 'function') {
            pageWin.requestAnimationFrame(run);
        } else {
            setTimeout(run, 16);
        }
    }

    function initClassicLeftSidebar() {
        if (!CONFIG.CLASSIC_LEFT_SIDEBAR) return;
        injectClassicSidebarCss();
        stripFoxLayoutAttributes();
        const sidebarObserver = new MutationObserver(() => {
            scheduleClassicSidebarSync();
        });
        const target = document.documentElement || document.body;
        if (target) {
            sidebarObserver.observe(target, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['fox-layout', 'brand-style', 'hover-grow', 'is-expanded', 'no-labels', 'rail'],
            });
        }
        pageWin.addEventListener('yt-navigate-finish', scheduleClassicSidebarSync);
        pageWin.addEventListener('yt-page-data-updated', scheduleClassicSidebarSync);
    }

    // =========================================================================
    // 起動シーケンス
    // =========================================================================

    injectClassicSidebarCss();
    if (!checkAndHandlePremium()) {
        injectPageAdCss();
    }

    mainTickTimer = setInterval(() => {
        if (checkAndHandlePremium()) return;
        attachPlayerObserver();
        tick();
    }, CONFIG.POLL_INTERVAL_MS);

    // 直接開いた動画のプリロール広告に間に合うよう、DOM 構築を待たずに先読みを始める
    const earlyId = getCurrentVideoId();
    if (earlyId) prewarmVideoStream(earlyId);

    const startAll = () => {
        // 旧左サイドバー復元は YouTube Premium 加入時でも常時有効
        initClassicLeftSidebar();
        if (checkAndHandlePremium()) return;
        initPageAdHider();
        const bootId = getCurrentVideoId();
        if (bootId) prewarmVideoStream(bootId);
        attachPlayerObserver();
        tick();
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startAll, { once: true });
    } else {
        startAll();
    }
})();
