# YouTube Ad to Inline Preview Switcher

[Japanese](README.md)

---

When an ad plays while you are watching a YouTube video or live stream, this script keeps the ad playing in the background and automatically switches the foreground player to an inline preview of the video or stream (MSE DASH / Live DASH).

When the ad finishes, the player automatically returns to the original video or stream.

---

## Features

- **A different approach from ad blockers:** Instead of blocking ad requests like uBlock Lite or uBlock Origin, this script lets the ad play in the background while switching the foreground player to a preview of the video or stream.
- **Helps avoid ad blocker detection:** Because the ad itself is not blocked, this behaves differently from uBlock Lite and uBlock Origin. False buffering indicators (loading messages) caused by ad blocker detection generally do not occur.
- **Ads covered:** This applies only to ads inserted during YouTube video or live stream playback. It does not affect ads shown elsewhere, such as on the home page or in search results.

---

## Installation

Choose the method that best fits your setup.

### Method A: Tampermonkey / Violentmonkey

Install it as a userscript.

1. Install **Tampermonkey** or **Violentmonkey** in your browser.
2. From the extension menu, open **Create a new script**.
3. Copy the entire contents of [`yt-ad-inline-preview.user.js`](./yt-ad-inline-preview.user.js) and paste them into the editor.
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

- The `bonus` folder contains scripts and extensions for hiding ads shown elsewhere, such as on the home page or in search results.

---

## Notes

- **Video quality:** While an ad is playing, playback temporarily switches to the inline preview stream, so the video or stream quality may decrease. After the ad finishes, playback returns to the original player and its original quality.
- **Inline playback setting:** For smoother operation, turn on YouTube's **Settings → Playback and performance → Inline playback** setting. Playback also has a fallback when this setting is off.
- **Background playback:** While the ad is playing, the original player in the background remains in a playing state so the ad timer can advance. This allows the script to return automatically to the video or stream after the ad finishes, even if you switch the tab to the background.
