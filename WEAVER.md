# Weaver モバイルアプリ（mattermost-mobile の自社ビルド）

> このリポジトリは `mattermost/mattermost-mobile`（Apache-2.0）を基にした、Weaver 専用アプリのソースです。
> 設計と全体計画: `C:\Docker\Redmine\.claude\commands\task17_weaver_mobile_app.md` ／ 台帳 K-39

## なぜ自社ビルドするのか

公式アプリには次の制約があり、Weaver の要件を満たせない（2026-09-21 実機・公式ドキュメントで確認）。

1. **プッシュ通知が使えない** — 公式アプリへ通知を送れるのは Mattermost 社の HPNS のみ（Enterprise/Professional の年間サブスクが必要）
2. **サーバーURLの自動設定ができない** — 初回に手入力が必要
3. **SSOボタンが「GitLab」固定** — サーバー側の `ButtonText` を無視する
4. **ディープリンクが機能しない** — `mattermost://` でアプリが開くだけ

## 上流との関係

- `upstream` = `mattermost/mattermost-mobile`、`origin` = `H-Inoue2/weaver-mobile`
- セキュリティ更新に追従するため、**定期的に upstream を取り込む**こと。これが本プロジェクト最大の継続コスト。
- `.github/workflows-upstream-disabled/` は上流のCI定義。**このリポジトリでは使わないので無効化**（削除はしていない。取り込み時の参照用）。

## ビルド

GitHub Actions の **Weaver iOS Build** を手動起動する（`workflow_dispatch`）。

- 自動実行にしていないのは、ビルドが長時間（初回52分・2026-09-21実測）かかるため。
- リポジトリを公開にしている間は Actions の従量課金は発生しない。非公開に戻す場合は
  **macOSランナーが通常の10倍の分単位を消費する**点に注意（60分のビルドで600分を消費）。
- このリポジトリは React Native を**ソースからビルドする設定**（`ios/Podfile.properties.json` の
  `buildReactNativeFromSource=true`）。`patches/react-native+0.83.9.patch` がネイティブの
  `RCTScrollViewComponentView.mm` を書き換えるため、**プリビルド版へは切り替えられない**。
- 2回目以降の短縮のため **ccache を有効化**している（ワークフローで `USE_CCACHE=1`）。
  ビルド前後に ccache の hit 率がログに出るので、効いているか確認すること。

### 環境の要件
| 項目 | 値 |
|---|---|
| Node | `.nvmrc` = 24.15.0 |
| npm | 10 または 11 |
| iOS deployment target | 18.0 |
| ワークスペース | `ios/Mattermost.xcworkspace` / scheme `Mattermost` |

### Androidのビルド

GitHub Actions の **Weaver Android AAB**（`.github/workflows/weaver-android-aab.yml`）を手動起動する（`workflow_dispatch`。K-79）。入力は `clear_cache`・`for_submission`・`upload_to_play` の3つだけ。

- **署名の有無は入力にしない**。リポジトリの状態だけで決める: `.github/android_firebase_real`（目印）が無ければ**署名なし検証ビルド**（成果物の kind は `unsigned-verification-only`。Play にはアップロードできない）。目印があり、実の `google-services.json` とアップロード鍵・Secrets（GitHub の Environment `android-upload-key`）がそろっているときだけ署名する。
- 5つのジョブ: `verify`（型・テスト・actionlint）→ `preflight`（鍵の事前確認）→ `build`（版の注入・ガード・`bundleUnsigned`）→ `inspect`（署名前AABの全検査）→ `sign`（検査したAABと同一のsha256にだけ `jarsigner` で署名）。署名用の資格情報が見えるのは `preflight` と `sign` だけで、第三者のコードが動く `build` には渡さない。
- ガード・検査は `.github/scripts/weaver_android_guard.sh`（権限・google-services.json・署名・namespace・ブランド・平文通信・版・rnbeta・端末種別・秘密の追跡・ABI・SDK）、`weaver_android_aab.sh`、`weaver_android_16k_check.sh`（16KBページ整列）、`weaver_android_inject_version.sh`。データは `.github/android_permissions_allowlist.txt`・`android_baseline.json`・`android_upstream_asset_hashes.txt`。
- **versionCode は `1000 + github.run_number`**。ワークフローを作り直す・ファイル名を変えると `run_number` が1に戻り、Google Play が小さい versionCode を拒否する。作り直す・改名するときは、先に `VERSION_CODE_BASE`（`weaver-android-aab.yml` の `env`）を、Play に上げた最大の versionCode より大きくなるよう上げること。
- 署名ありのビルド（`.github/android_firebase_real` がある状態）は、`weaver-prepare-js` が `npm ci --ignore-scripts` で依存を入れていないとガードで止まる（`package-lock.json` をクリーンにコミットしてから切り替える）。
- 失敗したら**全ジョブを再実行**（Re-run all jobs）する。失敗したジョブだけの再実行は、成果物の名前（`run_attempt` を含む）が合わず失敗する（設計どおり）。
- 上流の更新を取り込むときは、下の「変更したファイル一覧」の Android の行（`build.gradle`・`AndroidManifest.xml`・`network_security_config.xml`・`strings.xml`・`google-services.json`）を見直す。

### ストアへの提出（K-281・K-292）

提出用ビルドの内部テスト（Android）への投入から、審査への提出・結果の確認まで、GitHub Actions だけで行う。App Store Connect・Play Console の画面へのサインインは要らない。どのワークフローも `main` で手動起動する（作業用の枝から起動すると、最初に理由を出して止まる）。**入力を何も付けずに起動すると確認モード**（読み取りだけ。審査中でも動かせる）。

流れ:
1. 提出用ビルド: iOS は `Weaver iOS TestFlight Deploy` を `for_submission` と `upload_to_testflight` をオンにして起動する。Android は `Weaver Android AAB` を `for_submission` で起動し、続けて `Weaver Android Play` の `aab_run_id` で内部テストへ投入する。
2. 提出: iOS は `Weaver iOS Submit`、Android は `Weaver Android Play` の `production_version_code`。どちらも、審査へ送り、承認後は自動で公開される。
3. 審査待ちの間は、両方の確認モードで状態（審査中・公開・却下・手動の公開待ち）を見る。

**ログは誰でも見られる**（公開リポジトリ）。版・ビルド番号・versionCode・コミット・実行番号・状態名・掲載言語・ストアのエラー文・更新内容（入力。公開してよい文だけを書く）は出す。鍵・トークン・審査用アカウント・連絡先・審査メモは出さず、API の応答もそのまま出さない。

#### iOS: `Weaver iOS Submit`（`.github/workflows/weaver-ios-submit.yml`・`.github/scripts/weaver_ios_submit.sh`）

| 入力 | 中身 |
|---|---|
| `build_run_id` | 提出用ビルド（`Weaver iOS TestFlight Deploy`）の実行の番号（実行の URL の末尾の数字）。**空なら確認モード**（版ごとの状態と掲載言語を出す） |
| `version` | 依頼された版（例 `2.45.10`）。数字とドットだけ。提出のとき必須 |
| `release_notes_ja` | 更新内容（日本語）。提出のとき必須・500文字まで。空白・改行だけは空と同じ扱い |
| `release_notes_en` | 更新内容（英語）。500文字まで。App Store に英語の掲載があるときは必須 |

- 先に、読むだけの照合をすべて済ませる。1つでも外れたら、書き込み0回で止まる: ①その実行が `main` で成功した手動起動で、ステップ `Summary (submission build)` と `Upload to TestFlight` がどちらも成功（成果物は14日で消えるので使わない）②その番号のビルドが1件だけあり、版が `version` と一致・処理が終わっている・期限切れでない ③版の状態（別の版が審査中・未終了なら止まる。依頼の版が提出済みで同じビルドなら、何も書かずに成功）④掲載言語が ja と en だけで、英語があるなら `release_notes_en` が入っている ⑤未送信の下書きの提出が、0件か、1件で中身が空かこの版だけ。
- 書き込みは、版の作成（無いときだけ）→ 承認後に自動公開の指定とビルドの紐づけ → 更新内容（言語ごと）→ 審査用アカウントが空でないことの確認 → 提出の下書きに版を入れる → 審査へ送信、の順。
- **途中で失敗したとき**: 版と下書きが「未送信」で残る（公開中の版には影響しない。下書きは API で消せない）。原因を直して**同じ入力で再実行**する（残ったものを使い、二重に作らない）。
- 作り直したビルドを出したくなったとき: `APP_VERSION` を変えずにビルドし直し、新しい実行番号で起動する（ビルドが入れ替わる）。版を上げると、前の版が審査待ちのままなので止まる。
- 審査で却下されたとき: 確認モードに状態が出る。理由の全文・返信と、iOS の再提出は App Store Connect の画面で行う（サインインが要る）。
- 新しい規約・申告が増えたときは、API がエラーを返して止まる（エラー文がログに出る）。同意・申告は API ではできず、そのときだけ画面のサインインが要る。

#### Android: `Weaver Android Play`（`.github/workflows/weaver-android-play.yml`・`.github/scripts/weaver_android_play.sh`。K-281・K-292）

| 入力 | 中身 |
|---|---|
| `aab_run_id` | `for_submission` で作った `Weaver Android AAB` の実行の番号（実行の URL の末尾の数字。一覧の `#番号` ではない）。指定すると**内部テストへ投入**する |
| `production_version_code` | 内部テストにある版の versionCode（数字だけ）。指定すると**製品版へ昇格して審査へ送る**（AAB は再アップロードしない）。`aab_run_id` と同時なら止まる |
| `release_notes_ja` | 更新内容（日本語）。投入・昇格のときは必須・500文字まで。空白・改行だけは空と同じ扱い |
| `release_notes_en` | 更新内容（英語）。任意・500文字まで |

- **両方とも空なら確認モード**: edit を開かず、製品版と内部テストのリリースごとに versionCode と審査の状態を出す（何も変えない。審査中でも動かせる）。
- 昇格（`production_version_code`）の順: 入力の検査 → 製品版の状態を読む → 内部テストで配布中の版がその versionCode と一致することを確かめる → 製品版にその versionCode だけを割り当てる → commit（審査中の変更があればエラーにする指定つき）。製品版の状態が次のときは動きが変わる: その versionCode が審査中・公開済みなら何も書かずに成功（提出済み）／その versionCode が別の状態なら止まる／別の版が公開済み・却下だけなら進む（却下の後に、直した版を出せる）／別の版が審査中・未送信・手動の公開待ち・下書きなら止まる。
- 投入できるのは、`main` で成功した提出用ビルドの、最新の試行の成果物だけ（保存は14日）。versionCode の番号は `1000 + run_number` で、版名は 2.45.0 のまま固定のため、Android の版は versionCode だけで区別する。
- 失敗したら、原因を直して**このワークフローを再実行**する。commit の前の失敗は edit を捨てるので Play は変わらない。commit の応答を受け取れないと失敗と表示されるので、確認モードで状態を見る。
- Google 側の設定で要る値は、GitHub の Variables の `PLAY_WIF_PROVIDER`（Workload Identity のプロバイダのリソース名）と `PLAY_SERVICE_ACCOUNT`（サービスアカウントのメール）の2つだけ。鍵のファイルと Secrets は使わない。
- ワークフローのファイル名を変えるときは、Google 側の属性条件（このファイル名と `main` を指定している）も直す。
- 提出専用の Google Cloud プロジェクトには、このサービスアカウントと Workload Identity のプール以外を足さない（別の主体・鍵・メンバーを足すと、借りられる経路ができる）。
- Play の権限は内部テストだけに絞れず、公開テスト・クローズドテストにも届く。これらのテストは開始しないままにする。内部テスト以外のテスト版にリリースがあると、投入・昇格の実行の Summary に警告が出る。

#### 権限と、残るリスク

- 必要な権限: ① Play Console の「ユーザーと権限」で、サービスアカウントに「製品版としてのリリース、デバイスの除外、Play アプリ署名の使用」があること ② App Store Connect の API キーの役割が App Manager か Admin であること。足りないときは、App Manager のキーを環境 `appstore-submit` の Secrets `APPSTORE_PRIVATE_KEY`・`APPSTORE_KEY_ID` に入れる（同じ名前があれば、環境の値が優先される）。
- Play の画面に残った未送信の変更のうち、API で見えないもの（掲載文など）は、昇格の commit で一緒に審査へ送られうる。画面で保存した変更は、その場で送るか捨てる。
- 提出の取り消しは画面（サインインが要る）で行う。
- 権限を止めるとき: Play Console の「ユーザーと権限」でサービスアカウントの上記の権限を外す。新しい App Store Connect のキーを作った場合は、App Store Connect で取り消す。
- 仕組みを戻すとき: このコミットを revert する（状態を持たない）。公開された後は戻せないので、番号を上げた版を出す。

## カスタマイズ予定（Phase 5）

| 項目 | 変更先 | 設定場所 |
|---|---|---|
| アプリ名 | Weaver | `fastlane/.env` の `APP_NAME` |
| Bundle ID（本体） | 例 `com.HI-MET-Architect.Weaver` | `MAIN_APP_IDENTIFIER` |
| Bundle ID（共有拡張） | 上記 + `.MattermostShare` 相当 | `EXTENSION_APP_IDENTIFIER` |
| Bundle ID（通知サービス） | 上記 + `.NotificationService` 相当 | `NOTIFICATION_SERVICE_IDENTIFIER` |
| アイコン・起動画面 | Weaver のもの | `REPLACE_ASSETS=true`（公式の White Labeling） |
| SSOボタン文言 | 「Redmineでログイン」 | アプリ側のコード修正（要調査） |
| サーバーURL自動設定 | `weaver://setup?url=...` | アプリ側のコード追加（要調査） |

※ Bundle ID は `fastlane/env_vars_example` に変数が用意されており**変更前提の作り**。
  ただし公式ドキュメントに「元のままにする」旨の記述もあるため、**実ビルドで確定させる**こと。

## ライセンス

Apache-2.0。`LICENSE.txt` と `NOTICE.txt` を保持すること。
Mattermost の商標（名称・ロゴ）は使用しない。

## 変更したファイル一覧（Apache-2.0 §4(b)）

Mattermost Mobile（Apache License 2.0）を基に、Weaver 向けに変更したファイル。初期設定（Bundle ID・アイコン・起動画面・表示名）の変更は、上流のコミット `0c0d6c48ec` から `git diff --name-only 0c0d6c48ec HEAD` で再現できる。
以下は K-39/R1（App Store 審査対応）で変更した、コメントを書けないファイルを含む一覧。TS/TSX の既存ファイルには、先頭に `Modified for Weaver` の1行コメントを付けた。

| ファイル | 変更の要点 |
|---|---|
| `app/screens/settings/about/about.tsx` | ロゴ・タイトル・規約リンクを Weaver の部品に差し替え、Mattermost 社への宣伝リンクを削除（帰属表記は残した） |
| `app/screens/settings/settings.tsx` | 「アカウントの削除について」の項目を About の直下に追加 |
| `app/constants/screens.ts` | 画面ID `ACCOUNT_DELETION` を追加。画面ID `IMAGE_EDIT`（モーダル。画像を添付する前の編集画面。K-275）を追加。画面ID `WEAVER_EMBED`（アプリ内の埋め込みの重ね画面。K-279）を追加。画面ID `WEAVER_WORK`（下のタブ「ワークフローとカレンダー」。K-279）を追加 |
| `app/components/post_draft/quick_actions/attachment_quick_action/index.tsx` | 添付メニューの結果を受け取る `onUploadFiles` を `withImageEdit`（`app/weaver/image_edit/intercept.ts`）で包み、画像1件のときだけ編集画面を開く（それ以外は元の関数にそのまま渡す。K-275） |
| `app/screens/login/sso_options.tsx` | GitLab 互換ボタンの文言・画像を Weaver に |
| `app/components/system_avatar/index.tsx` | システム投稿のアバターを Weaver のロゴに |
| `app/screens/edit_profile/components/email_field.tsx` | 「GitLab」の表示を Weaver に |
| `app/screens/settings/notifications/send_test_notification_notice/send_test_notification_notice.tsx` | `mattermost.com`（ユーザーID等を付けて遷移）へのリンクを除去 |
| `app/constants/report_a_problem.ts` | 「問題を報告」の既定の宛先を Weaver のサポートに |
| `app/utils/share_logs.ts` | 既定のサポートリンク・メール件名を Weaver に |
| `ios/Mattermost/Info.plist` | 許可ダイアログの文言5つのアプリ名を Weaver に。`UIBackgroundModes` から `audio`・`voip` を削除（App Store審査 Guideline 2.5.4 の指摘。`fetch`・`remote-notification` は残す。K-39 ビルド18） |
| `ios/Mattermost.xcodeproj/project.pbxproj` | `TARGETED_DEVICE_FAMILY` を iPhone 専用（`1`）に |
| `ios/NotificationService/NotificationService.swift` | アプリが使用中（`ApplicationIsRunning` が `true`）の通知で、バッジを消す（`nil`）のを前面（`ApplicationIsForeground` が `true`）のときだけにした。それ以外はサーバーが付けた値を残す。該当箇所に変更表示（K-139） |
| `assets/base/images/icon.png` | アプリ内通知の既定アイコンを Weaver に |
| `eslint.config.mjs` | 末尾に Weaver 用ヘッダーの上書きブロックを追加 |
| `.github/workflows/weaver-ios-testflight.yml` | ビルド時ガードと、確認用／提出用ビルドの区別（`for_submission`）を追加。`APP_VERSION` を 2.45.7 に（iOS のみ。K-139で2.45.2、K-172で2.45.3、K-172/R3で2.45.4、K-275で2.45.5、K-279で2.45.6、K-279/R3で2.45.7） |
| `NOTICE.txt` | 冒頭に Weaver 版の変更の旨を追記 |
| `.gitattributes` | `.github/scripts/*.sh` を LF に固定 |
| `android/app/build.gradle` | `namespace` を上流のソースの `package` に合わせて `com.mattermost.rnbeta` に戻した（`applicationId` は `com.metarchitect.Weaver`）。先頭に変更表示（K-79） |
| `android/app/google-services.json` | Mattermost 社のものを**ダミー**（`DUMMY` で始まる値）に置換。実キーへの差し替えは、目印 `.github/android_firebase_real` と同じコミットで行う（JSON はコメントを書けないため本表で変更表示に代える） |
| `android/app/src/main/AndroidManifest.xml` | `FOREGROUND_SERVICE_MICROPHONE` と、ライブラリ由来の通話用フォアグラウンドサービス2件（`MMCallsForegroundService`・`MediaProjectionService`）を削除。`resizeableActivity` と `usesCleartextTraffic` を `false` に。先頭に変更表示 |
| `android/app/src/main/res/xml/network_security_config.xml` | 平文通信を禁止（`cleartextTrafficPermitted="false"`）。ユーザー追加CAの信頼は残す。先頭に変更表示 |
| `android/app/src/main/res/values/strings.xml` | `app_name` を `Weaver`（`app/weaver/constants.ts` の `APP_NAME` と同じ値）に |
| `.github/scripts/weaver_release_guard.sh` | `--shared-only`（`ios/` の検査 G1・G2 を飛ばす）を追加。IG1（通知拡張のバッジ代入と、AppDelegate の前面フラグ書き込みの形の検査）を追加（`--shared-only` では走らない）。合格時の出力は変えていない（K-139）。`Database+Mentions.swift` がある場合に、アイコンの数字の規則の固定文字列が残っていることを確かめる検査 K172 を追加（K-172） |
| `.gitignore` | `*.jks`・`*.p12`・`*.pem`・`*.p8`・`*.b64`・`*.base64`・`*service-account*.json`・`*service_account*.json`・`*-adminsdk-*.json` を追加（鍵・認証情報の誤コミット防止） |
| `app/routes/(modals)/(channel_info)/channel_add_members.tsx` | メンバー追加画面を、params の `serverUrl` のサーバーに固定（`app/weaver/components/pinned_server_scope.tsx` で包む）。last_active が替わっても文脈が入れ替わらない（K-114） |
| `app/routes/(modals)/(channel_info)/index.tsx` | チャンネル情報画面を、params の `serverUrl` のサーバーに固定（同上。K-114） |
| `app/screens/channel_info/options/add_members/add_members.tsx` | 「メンバーを追加」を押した時点のサーバー URL を、メンバー追加画面の params に積む（K-114） |
| `app/components/channel_actions/add_members_box/add_members_box.tsx` | 同上（クイックアクションのシート／チャンネル案内からの入口。K-114） |
| `app/components/channel_actions/info_box/index.tsx` | 「情報」を押した時点のサーバー URL を、チャンネル情報画面の params に積む（K-114） |
| `app/screens/channel/header/header.tsx` | タイトルのタップでサーバー URL を積み、クイックアクションのボトムシートを開いた時点のサーバーに固定（K-114） |
| `app/actions/remote/user.ts` | プロフィール写真のアップロードで、サーバーが拒否した（HTTP 4xx/5xx）ときにエラーを返す（上流は応答コードを見ていなかった。K-39） |
| `app/components/post_draft/quick_actions/index.ts` | アプリのログ添付を常に無効にする（`app/weaver/allow_download_logs.ts`。K-39） |
| `app/screens/report_a_problem/index.ts` | アプリのログのダウンロードを常に無効にする（同上。K-39） |
| `app/screens/settings/report_problem/index.ts` | 同上（設定画面側の入口。K-39） |
| `app/screens/settings/display/display.tsx` | 表示設定に「言語」の項目（`app/weaver/components/settings_language_item`）を追加（K-39） |
| `app/init/launch.ts` | 起動 URL が SSO の戻り URL のときは、ディープリンク起動として扱わない（`app/weaver/sso_callback_url.ts`。K-39）。通知からの起動のときは、ボットの DM の稟議のリンクを重ね画面でも開く（`app/weaver/embed/notification.ts`。K-279） |
| `app/routes/+native-intent.ts` | SSO の戻り URL（スキーム有無とも）をディープリンク処理より前に無視する。ログイン後に「無効なリンク」が出ないように（K-39） |
| `app/screens/home/hooks/use_home_effects.ts` | 開発ビルド（`__DEV__`）だけで、起動時の props を記録する（無効なリンクの警告の出どころの調査用。クエリ文字列は記録しない。K-39）。あわせて、通知の初期値（個人＝すべて・タウンスクエア＝メンションのみ）を、利用者ごとに1回だけ整える処理（`app/weaver/notify_defaults_hook.ts`）を呼ぶ（K-172）。アプリ内の埋め込みの状態をサーバーへ聞く処理（`app/weaver/embed/home_hook.ts`）を呼ぶ（K-279） |
| `app/screens/home/channel_list/servers/servers_list/server_item/index.ts` | `SHOW_PUSH_PROXY_WARNING`（`app/weaver/push_proxy_warning.ts`）が `false` の間、サーバー一覧の各行の警告（文言と三角アイコン）を、画面へ渡す値を `verified` にして止める。端末 DB の検証状態は変えない。戻し方: `SHOW_PUSH_PROXY_WARNING` を `true` にして再ビルド（テスト・他文書の更新が要る。K-120 詳細設計 §6）。K-120 |
| `app/screens/home/channel_list/categories_list/header/index.ts` | 同じ定数が `false` の間、ホームのサーバー名の横の警告アイコンを止める。注意: 次の K-39 の記述が K-120 で古くなった（ソースは変えない。`true` に戻せば再び正しい）: `app/utils/push_proxy.ts` L24（コメント「ヘッダーの警告アイコン…は従来どおり状態を示す」）、`app/weaver/__tests__/push_proxy_connect_alert.test.ts` L6・L56・L82、`app/utils/push_proxy.test.ts` L74。K-120 |
| `app/actions/websocket/posts.ts` | 新着で設定するメッセージ数を、チャンネルを既読にした後の最初の1件目から数え直す（既読前の件数を引き継がない）。見えているチャンネル・未読のままのチャンネルは現行どおり積み増し（`app/weaver/unread_badge.ts` の `getNextMessageCount`。K-172） |
| `app/components/channel_item/index.ts` | チャンネル一覧の各行の数字を、メンション数だけでなく、通常のチャンネルの未読の件数（件数とメンション数の大きい方）も数える（`app/weaver/unread_badge.ts` の `getChannelBadgeCount`。DM・GM・ミュートは現行どおりメンション数。K-172） |
| `app/components/post_list/post/post.tsx` | チャンネル画面の自分の投稿の本文の下（返信数の上）に、既読の表示の部品（`app/weaver/components/read_receipt.tsx`）を1つ差し込んだ（K-274）。対象でない投稿・チャンネル画面とスレッド画面以外では何も描かない |
| `app/screens/channel/channel_post_list/channel_post_list.tsx` | 見えている投稿の報告を、既読の取得の制御（`app/weaver/read_receipt/use_read_receipts.ts`）へ渡す hook を1回呼ぶ（K-274）。既存の「既読にする」「古い投稿の読み込み」は変えていない |
| `app/screens/thread/thread_post_list/thread_post_list.tsx` | スレッド画面でも、見えている投稿の報告を既読の取得の制御へ渡す hook を1回呼ぶ（K-274）。自分の返信にも既読を出すため。上流の既読・フォローの処理は変えていない |
| `app/utils/url/links.ts` | `openLink` の最後の分岐を2つに分けた: `http`／`https` のリンクは、アプリの上に重ねるブラウザ（`app/weaver/in_app_browser.ts`。iPhone＝Safari の部品、Android＝Chrome のカスタムタブ）で開く。開けないときと、それ以外の種類のリンク（`tel:` ほか）は従来どおり（外のブラウザ → 失敗ならエラー表示）。自サーバーのリンクの処理は変えていない（K-279）。そのサーバーの Weaver（Redmine）の画面へのリンクは、アプリ内の埋め込みの重ね画面で開き、ほかは従来のアプリ内ブラウザへ渡す（`app/weaver/embed/open.ts`。iPhone・Android。K-284） |
| `app/actions/local/session/index.ts` | `terminateSession` の最初で、アプリ内の埋め込みのログインを消す（`app/weaver/embed/purge.ts`。K-279。K-284 から Android でも。Android は WebView とアプリの通信がクッキーの置き場を共有するため、この消去はすべてのクッキーを消す。チャットの認証は Bearer トークンなのでログインは保たれる） |
| `app/actions/remote/notifications.ts` | `openNotification` を、上流の処理の後にボットの DM の稟議のリンクを重ね画面で開く口（`app/weaver/embed/notification.ts`）を呼ぶ形で包んだ。上流の処理と結果は変えていない（K-279） |
| `app/routes/(authenticated)/(home)/_layout.tsx` | 下のタブに「ワークフローとカレンダー」（`app/routes/(authenticated)/(home)/weaver_work.tsx`）を、保存済みとアカウントの間に足した（K-279。iPhone・Android＝K-284） |
| `app/screens/home/tab_bar/index.tsx` | 上のタブの絵と件数の札（`app/weaver/embed/work_tab_icon.tsx`）を対応表に足し、埋め込みを止めている OS（`embedSupported`。現在は無し）ではそのタブを並びから外す（K-279・K-284） |
| `app/screens/home/tab_bar/home.tsx` | ホームタブの数字とアプリのアイコンの合計を、自社の購読（`app/weaver/unread_badge_subscription.ts`）の値に替える。通常のチャンネルの未読も数える（一度も開いていないチャンネルは足さない＝K-172/R3）。サーバー一覧のボタンが使う共有の購読は変えない（K-172） |
| `ios/Gekidou/Sources/Gekidou/Storage/Database+Mentions.swift` | アプリが起動していない間に届いた通知・既読で通知を消したときのアイコンの数字の集計（`getChannelMentions` の SQL）を、通常のチャンネルの未読も数える規則（`app/weaver/unread_badge.ts` と同じ。一度も開いていないチャンネルは足さない＝K-172/R3）に替える。SUM の型は Int64・Double の両方を受ける（K-172） |
| `app/screens/sso/index.tsx` | iPhone・Android の GitLab 互換ログインを、アプリの WebView で行う部品（`app/weaver/login/web_login.tsx`）に分ける分岐を1つ足し、ログインの2つの関数が成否を返すようにした。ほかのログイン方式は従来どおり（K-283） |

`.gitattributes` には、Android のワークフロー・データファイルを LF に固定する行も追加した（K-79）。

新規: `app/weaver/`（Weaver 固有の定数・文言・画像・部品・画面・テスト）、`app/weaver/login/`（アプリの WebView で行うログイン。K-283）、`app/routes/(modals)/(settings)/account_deletion.tsx`、`app/routes/(modals)/image_edit.tsx`、`app/routes/(authenticated)/weaver_embed.tsx`、`app/routes/(authenticated)/(home)/weaver_work.tsx`、`assets/base/images/Weaver_Logo*.png`・`Icon_Weaver*.png`、`.github/scripts/weaver_release_guard.sh`、`.github/workflows/weaver-android-aab.yml`・`weaver-android-smoke-trial.yml`、`.github/actions/weaver-prepare-js/`、`.github/scripts/weaver_android_*.sh`、`.github/workflows/weaver-ios-submit.yml`・`.github/scripts/weaver_ios_submit.sh`（K-292）、`.github/android_*`。K-275（画像を添付する前の編集）は、`package.json` に依存1件（`react-native-view-shot` 6.4.1）を足した。描画は `app/weaver/image_edit/` の自前の実装（`ios/`・`Podfile.lock` は変えない）。K-279（アプリ内の埋め込み）は、`package.json` に依存1件（`react-native-webview` 14.0.1）を足した。実装は `app/weaver/embed/`（`ios/`・`Podfile.lock` は変えない）。
