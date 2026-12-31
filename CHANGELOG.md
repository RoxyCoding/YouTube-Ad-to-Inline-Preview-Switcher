# v2.1.13

### 修正項目
- ライブ配信で、広告が終わった直後に配信が止まることがある問題を修正
  - 広告のあとは、最新の場面より少し遅れて再生されることがあります

---

### Fixes
- Fixed live streams sometimes stalling right after an ad ends
  - After an ad, playback may run slightly behind the newest moment of the stream

# v2.1.12

### 修正項目
- 動画の冒頭や途中で、アンケート広告が表示されてしまう問題を修正
  - アンケートを表示前に取り除き、そのまま動画が再生されるようにしました
- スキップできる広告が、終わるまで数秒かかることがある問題を修正
- 裏のタブで開いた動画で、広告中のプレビューの準備に失敗する問題を修正
- プレビューへの切り替えに失敗しても、広告中であればすぐに切り替え直すように改善
- 広告中の左上の表示から、広告の種類（スキップ可能など）を削除
- 広告中の右上に出るスキップボタンを削除（自動スキップはこれまでどおり動作します）
- 広告中の右上に、ミニプレイヤー用のボタンが通常の画面でも出てしまう問題を修正

---

### Fixes
- Fixed an issue where survey ads appeared at the start of or partway through a video
  - Surveys are now removed before they appear, so the video plays without interruption
- Fixed skippable ads sometimes taking several seconds to end
- Fixed the preview failing to load during ads in videos opened in a background tab
- If switching to the preview fails, it is now retried right away while the ad is still playing
- Removed the ad type (skippable, etc.) from the label shown during ads
- Removed the skip button shown in the top-right corner during ads (automatic skipping still works as before)
- Fixed miniplayer buttons also appearing in the top-right corner of the regular player during ads
