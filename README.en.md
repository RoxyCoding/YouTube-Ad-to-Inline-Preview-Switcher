# YouTube Plus

[Japanese](README.md)

---

When an ad plays while you are watching a YouTube video or live stream, this script keeps the ad playing in the background and automatically switches the foreground player to an inline preview of the video or stream (MSE DASH / Live DASH).

When the ad finishes, the player automatically returns to the original video or stream.

---

## Features

- **How it differs from uBlock Origin and similar tools:** Unlike uBlock Origin or uBlock Lite, this script does not block ad requests. It keeps the ad playing in the background while switching the foreground player to a preview of the video or stream.
- **Keeps the ad playing:** Because ad requests are not blocked, false buffering indicators (loading messages) or the “Are you experiencing interruptions?” message associated with ad blocker detection generally do not appear.
- **Ads covered:** This applies to ads inserted during YouTube video or live stream playback. It does not affect ads shown elsewhere, such as on the home page or in search results.
- **YouTube Plus custom logo:** Alternates the header logo between `YouTube` and a shimmering `Plus` wordmark every 10 seconds. Right-click the logo to switch color themes (4 presets) and transition styles (Glide / 3D Flip / Glitch).
- **Auto-disable for YouTube Premium:** On accounts subscribed to YouTube Premium, all features except the classic left sidebar restorer (`bonus/yt-classic-sidebar.user.js`) are automatically disabled.

---

## Installation

Choose the method that best fits your setup.

### Method A: Tampermonkey / Violentmonkey

Install it as a userscript.

1. Install **Tampermonkey** or **Violentmonkey** in your browser.
2. From the extension menu, open **Create a new script**.
3. Copy the entire contents of [`youtube-plus.user.js`](./youtube-plus.user.js) and paste them into the editor.
4. Press `Ctrl + S` to save.
5. Open YouTube (https://www.youtube.com). If it is already open, reload the page.

The script is now active.

### Method B: Browser extension

Install it through your browser's built-in extension manager, without using a userscript manager such as Tampermonkey.

Supported browsers: Chrome / Edge / Brave

1. Enter the following URL in your browser's address bar to open the extensions page:
   - Chrome / Brave: `chrome://extensions`
   - Edge: `edge://extensions`
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select the [`extension`](./extension) folder in this project.
5. Reload YouTube (https://www.youtube.com).

The extension is now active.

---

### Bonus

- The [`bonus`](./bonus) folder contains scripts and extensions for hiding non-video ads (such as on the home page or search results) and restoring the classic left sidebar layout.

---

## Notes

- **Video quality:** While an ad is playing, playback temporarily switches to the inline preview stream, so the video or stream quality may decrease. After the ad finishes, playback returns to the original player and its original quality.
- **Inline playback setting:** For smoother operation, turn on YouTube's **Settings → Playback and performance → Inline playback** setting. Playback also has a fallback when this setting is off.
- **Background playback:** While the ad is playing, the original player in the background remains in a playing state so the ad timer can advance. This allows the script to return automatically to the video or stream after the ad finishes, even if you switch the tab to the background.
