# YouTube Plus

[Japanese](README.md)

---

When an ad plays while you are watching a YouTube video or live stream, this script keeps the ad playing in the background and automatically switches the foreground player to an inline preview of the video or stream (MSE DASH / Live DASH).

When the ad finishes, the original player automatically resumes from where you were watching. Skippable ads are skipped for you.

---

## Features

- **How it differs from uBlock Origin and similar tools:** Unlike uBlock Origin or uBlock Lite, this script does not block ad requests. It keeps the ad playing in the background while switching the foreground player to a preview of the video or stream.
- **Keeps the ad playing:** Because ad requests are not blocked, false buffering indicators (loading messages) or the “Are you experiencing interruptions?” message associated with ad blocker detection generally do not appear.
- **Automatic ad skipping:** Skippable ads are ended automatically as soon as skipping becomes available (usually after about 5 seconds), with no click needed. Non-skippable and bumper ads play to the end in the background.
- **Ad type label:** While an ad is playing, the top-left corner of the player shows whether it is a skippable, non-skippable, or bumper ad.
- **Smooth switching:** The preview matches the original player's volume, playback speed, and audio language, and the playback position is aligned before switching back.
- **Ads covered:** Handles ads during YouTube video and live stream playback (via inline preview switching) as well as hiding non-video page ads on the home page, search results, and sidebars.
- **YouTube Plus custom logo:** Alternates the header logo between `YouTube` and a shimmering `Plus` wordmark every 10 seconds. Right-click the logo to switch color themes (4 presets) and transition styles (Glide / 3D Flip / Glitch).
- **Classic left sidebar restorer:** Reverts YouTube's newer `fox-layout` left sidebar (curved tree lines, indentation truncation, collapsible arrows) back to the classic flush-left compact layout. The collapsed mini sidebar also goes back to showing icons with labels.
- **Auto-disable for YouTube Premium:** On accounts subscribed to YouTube Premium, all features except the classic left sidebar restorer are automatically disabled.
- **English and Japanese:** The interface is shown in Japanese when YouTube's display language is Japanese, and in English for every other language.

---

## Installation

Choose the method that best fits your setup.

### Method A: Tampermonkey / Violentmonkey

Install it as a userscript.

1. Install **Tampermonkey** or **Violentmonkey** in your browser.
2. From the extension menu, open **Create a new script**.
3. Copy the entire contents of [`youtube-plus.user.js`](./youtube-plus.user.js) and paste them into the editor.
4. Press `Ctrl + S` (`⌘ + S` on Mac) to save.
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

> Enable only one of Method A and Method B. If both are enabled, only the one that loads first is used.

---

## Updating

- **Method A:** Delete everything in the editor, paste the contents of the new [`youtube-plus.user.js`](./youtube-plus.user.js), and save.
- **Method B:** Replace the `extension` folder with the new one, then click the reload button (↻) on the extensions page.

In both cases, reload YouTube afterward.

---

## Notes

- **Video quality:** While an ad is playing, playback temporarily switches to the inline preview stream, so the video or stream quality may decrease. After the ad finishes, playback returns to the original player and its original quality.
- **Mid-roll ads:** On some videos, the preview can take about 5 seconds to appear during a mid-roll ad. The last frame is shown in the meantime.
- **Live streams:** Ads embedded directly in the stream itself cannot be skipped automatically.
- **Background playback:** While the ad is playing, the original player in the background remains in a playing state so the ad timer can advance. This allows the script to return automatically to the video or stream after the ad finishes, even if you switch the tab to the background.
