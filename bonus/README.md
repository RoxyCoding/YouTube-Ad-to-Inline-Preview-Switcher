# YouTube Page Ad Hider (Bonus)

YouTube の **ホーム画面・検索結果・視聴ページ横の関連動画欄・バナー・プロモーション枠** など、動画プレイヤー以外に表示されるページ内広告を非表示にするボーナス版スクリプト・拡張機能です。

- `#movie_player`（動画再生プレイヤー本体）内には一切干渉しないため、親フォルダの **YouTube Ad to Inline Preview Switcher** とそのまま併用できます。
- ホーム画面のグリッドに空白の穴が残らないよう、広告カードは親コンテナ（`ytd-rich-item-renderer`）ごと非表示にします。

---

## 導入方法

### 方法A: Tampermonkey / Violentmonkey（ユーザースクリプト版）

1. Tampermonkey / Violentmonkey で「新規スクリプトを追加」を開きます。
2. [`yt-page-ad-hider.user.js`](./yt-page-ad-hider.user.js) の中身をすべて貼り付けて保存します。
3. YouTube (`https://www.youtube.com/`) をリロードすると有効になります。

### 方法B: Chrome / Edge / Brave（拡張機能版）

1. アドレスバーで `chrome://extensions`（Edge は `edge://extensions`）を開きます。
2. **「デベロッパー モード」** をオンにします。
3. **「パッケージ化されていない拡張機能を読み込む」** をクリックし、[`bonus/extension`](./extension) フォルダを選択します。
4. YouTube (`https://www.youtube.com/`) をリロードすると有効になります。
