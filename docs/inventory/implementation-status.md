# 実装状況と優先度（Misskey / Mastodon）

最終更新: 2026-12-20

`docs/inventory/` の 2 つの棚卸しは「上流の全エンドポイント」を P0/P1/P2 で
分類したものです。この文書は**このサーバーが公開している面**を対象に、
もう少し細かい 5 段階の優先度と現在の実装状況をまとめたものです。

棚卸し（全量）:

- [Misskey](./misskey.md)
- [Mastodon](./mastodon.md)
- [連合（ActivityPub S2S）](./federation.md) — 現在の実装状況

## 優先度

| 優先度 | 意味 | 目安 |
|---|---|---|
| **P0** | 起動・認証。無いとログインも初期表示も成立しない | クライアント登録、インスタンス情報、自分、認証 |
| **P1** | コアループ。読む・書く・反応する・フォローする・通知 | 投稿、TL、リアクション、Fav/Boost、Follow、通知 |
| **P2** | 常用の周辺。無くても致命的ではないが、よく使う | スレッド、プロフィール参照/編集、リスト、検索、マーカー |
| **P3** | 補助。あると嬉しい | ミュート/ブロック一覧、絵文字、トレンド、お気に入り一覧 |
| **P4** | リッチ・運用。後回しでよい | メディア、Drive、投票、ストリーミング拡張、管理 |

## 状態

| 記号 | 意味 |
|---|---|
| ✅ | 実装済み。主要な挙動が実データで動作する。補助フィールドの固定値などは備考に記載 |
| △ | 部分実装。プレースホルダー・固定値・空配列のみの項目や、主要なオプションの欠落を含む。登録済みでも実装済みとして数えない |
| ❌ | 主要な挙動が誤り（可視性・語彙・形状など） |
| ⬜ | 未実装（未登録。404 になる） |

## サマリ

数は各棚卸し（`misskey.md` / `mastodon.md`）に載る**登録済みのルート**です。
Mastodon は OAuth / WebSocket / ActivityPub ルートを含み、Misskey は admin ルートと棚卸し外の `signin-with-passkey` を含みます。
P0/P1 は敵対的監査済み。P2 以降は未監査のため、暫定値です。

| ファサード | 登録済み | ✅ | △ | ❌ |
|---|---:|---:|---:|---:|
| Mastodon (`/api/v1`, `/api/v2` + OAuth/AP/WS) | 58 | 47 | 11 | 0 |
| Misskey (`/api/*` + admin) | 90 | 70 | 20 | 0 |
| 合計 | 148 | 117 | 31 | 0 |

WebSocket は 2 プロトコル（`/api/v1/streaming`, `/streaming`）を △ で提供。

※ 登録済みルートでも、固定値・常に空配列・未追跡値を返すだけの項目や主要オプションが未処理のものは △ として集計する。

## Mastodon

### P0 — 起動・認証

| Method | Path | 状態 | 備考 |
|---|---|---|---|
| POST | `/api/v1/apps` | ✅ | 動的クライアント登録 |
| GET | `/api/v1/apps/verify_credentials` | ✅ | Bearer / Basic |
| GET | `/api/v1/accounts/verify_credentials` | ✅ | `source` を返すが privacy/sensitive/language/fields は固定既定値（TODO） |
| GET | `/api/v1/instance` | △ | 言語・連絡先が固定値（TODO） |
| GET | `/api/v2/instance` | △ | 連絡先・ルールなどが固定値 |

### P1 — コアループ

| Method | Path | 状態 | 備考 |
|---|---|---|---|
| GET | `/api/v1/timelines/home` | ✅ | ブースト元の可視性を判定し、wrapper も id で取得可能 |
| GET | `/api/v1/timelines/public` | △ | `unlisted` は除外。`remote`/`only_media` は無視 |
| GET | `/api/v1/accounts/lookup` | ✅ | ローカルのみ（リモートは解決しない） |
| GET | `/api/v1/accounts/:id` | ✅ | |
| GET | `/api/v1/accounts/:id/statuses` | ✅ | フォロワー限定とブーストを含む |
| GET | `/api/v1/statuses/:id` | ✅ | `in_reply_to_account_id` とブースト wrapper に対応 |
| GET | `/api/v1/statuses/:id/context` | ✅ | 子孫を再帰的に取得 |
| POST | `/api/v1/statuses` | △ | `private`・返信の可視性継承・親の可視性判定は実装済み。`media_ids` は無視（TODO） |
| PUT | `/api/v1/statuses/:id` | ✅ | 本文・CW・sensitive を編集し AP `Update` を送る。添付・投票の編集は未対応 |
| DELETE | `/api/v1/statuses/:id` | ✅ | |
| POST | `/api/v1/statuses/:id/favourite` / `unfavourite` | ✅ | 可視性チェックあり |
| POST | `/api/v1/statuses/:id/reblog` / `unreblog` | ✅ | 可視性チェックあり |
| POST | `/api/v1/statuses/:id/bookmark` / `unbookmark` | ✅ | 可視性チェックあり |
| POST | `/api/v1/accounts/:id/follow` / `unfollow` | △ | `follow` スコープ対応済み。再フォローで通知が重複 |
| GET | `/api/v1/notifications` | ✅ | `min_id`/`since_id`・limit 上限・`types[]` 対応。reaction→favourite、reply/quote→mention、receiveFollowRequest→follow_request。`followRequestAccepted` は Mastodon に対応型がないため非表示（未読数からも除外） |
| GET | `/api/v1/notifications/unread_count` | ✅ | |
| POST | `/api/v1/notifications/clear` | ✅ | write スコープ必須 |
| POST | `/api/v1/notifications/:id/dismiss` | △ | write スコープ必須。未知 ID も 200 |

### P2 — 常用の周辺（未監査）

| Method | Path | 状態 | 備考 |
|---|---|---|---|
| GET | `/api/v1/timelines/tag/:tag` | ✅ | 公開/未収載のみ（監査で修正） |
| GET | `/api/v1/accounts/:id/followers` | △ | Misskey 側のフォロー一覧可視性設定を検査しない（TODO） |
| GET | `/api/v1/accounts/:id/following` | △ | 同上 |
| GET | `/api/v1/accounts/relationships` | △ | `showing_reblogs`/`notifying`/`languages`/`domain_blocking` 等は固定（TODO） |
| GET | `/api/v1/statuses/:id/reblogged_by` | ✅ | 可視性チェックあり |
| GET | `/api/v1/statuses/:id/favourited_by` | ✅ | 可視性チェックあり |
| GET | `/api/v1/favourites` | ✅ | |
| GET | `/api/v1/bookmarks` | ✅ | |
| GET | `/api/v1/markers` | ✅ | |
| POST | `/api/v1/markers` | ✅ | |
| PATCH | `/api/v1/accounts/update_credentials` | △ | 名前と自己紹介のみ。avatar/header/bot/locked/fields は無視（TODO） |
| - | 全 Account レスポンス | △ | `locked: false`・`discoverable: true`・`fields: []`・`noindex: false` が固定（TODO） |

### P3 — 補助（未監査）

| Method | Path | 状態 | 備考 |
|---|---|---|---|
| GET | `/api/v1/blocks` | ✅ | 一覧のみ（block/unblock は未実装） |
| GET | `/api/v1/mutes` | ✅ | 一覧のみ（mute/unmute は未実装） |

### 未実装（404）

| 優先度 | グループ | 状態 |
|---|---|---|
| P2 | `GET /api/v2/search` | ⬜ |
| P3 | `GET /api/v1/custom_emojis` | ⬜ |
| P3 | `GET /api/v1/preferences` | ⬜ |
| P3 | `GET /api/v1/followed_tags` | ⬜ |
| P3 | `GET /api/v1/trends`（`/tags` `/statuses` `/links`） | ⬜ |
| P3 | `POST /api/v1/accounts/:id/block` / `unblock` / `mute` / `unmute` | ⬜ |
| P4 | `POST/GET/PUT/DELETE /api/v1/media*` | ⬜ |
| P4 | `lists`, `filters`, `polls`, `scheduled_statuses` | ⬜ |
| P4 | `announcements`, `featured_tags`, push 購読 | ⬜ |

## Misskey

すべて `POST /api/{endpoint}`。

### P0 — 起動・認証

| Endpoint | 状態 | 備考 |
|---|---|---|
| `meta`（GET/POST） | △ | 実値と固定設定が混在。`languages` 等一部は固定値（TODO） |
| `stats` | △ | reaction/reply/renote は実値。`notesCount` は public のみ |
| `ping` | ✅ | |
| `server-info` | △ | Workers では machine stats を取得できず、上流の無効時と同じ固定プレースホルダを返す |
| `i` | ✅ | |

### P1 — コアループ

| Endpoint | 状態 | 備考 |
|---|---|---|
| `notes/create` | △ | 純リノート・引用・添付・CW・可視性・`localOnly`・`visibleUserIds`・`reactionAcceptance`・投票（ローカル）に対応。AP `Question` は送受信するが `Vote` は未対応。`channelId` と `noExtractEmojis` は未処理 |
| `notes/delete` | ✅ | AP の Delete を送信 |
| `notes/show` | ✅ | リノート ID を wrapper Note として解決 |
| `notes/timeline` | ✅ | 自分の specified を含む。純リノートも合成して返す |
| `notes/local-timeline` | ✅ | `home` は除外済み。純リノートも合成 |
| `notes/global-timeline` | ✅ | `home` は除外済み。純リノートも合成 |
| `notes/hybrid-timeline` | ✅ | `home` は除外済み。自分の specified を含む。純リノートも合成 |
| `notes/children` | △ | `limit`/`untilId`・新しい順に対応。引用は子に含まない |
| `notes/conversation` | ✅ | 祖先のみ・近い順 |
| `notes/reactions` | ✅ | `type`/`limit`/`untilId`/`sinceId` に対応。`offset` は未対応 |
| `notes/reactions/create` | ✅ | 形式を検証し、同一リアクションの再送は 400 |
| `notes/reactions/delete` | ✅ | |
| `notes/polls/vote` | △ | ローカル投票は集計するが、ActivityPub `Vote` の送信・受信は無い |
| `notes/favorites/create` | ✅ | 通知を生成しない |
| `notes/favorites/delete` | ✅ | |
| `notes/renotes` | ✅ | 完全な Note 形状で返す |
| `notes/unrenote` | ✅ | |
| `following/create` | ✅ | 既フォローは `ALREADY_FOLLOWING`。未作成 actor も解決 |
| `following/delete` | ✅ | |
| `notifications` | ✅ | `sinceId`・mark-as-read・include/excludeTypes に対応。reply/quote/mention 通知はローカル投稿時に生成 |
| `notifications/mark-all-as-read` | ✅ | |
| `notifications/mark-as-read` | ✅ | 単一通知を既読化 |
| `notifications/flush` | ✅ | |
| `users/show` | ✅ | 関係フラグを返す |
| `users/notes` | ✅ | フォロワー限定と renote を含む |

### P2 — 常用の周辺（未監査）

| Endpoint | 状態 | 備考 |
|---|---|---|
| `notes` | △ | `local`/`host`/`reply`/`renote`/`withFiles` は実データで動作。`poll: true` は未実装で常に `[]`（TODO） |
| `notes/mentions` | ✅ | |
| `notes/replies` | ✅ | |
| `i/update` | △ | 名前・自己紹介・場所・誕生日・lang・fields・各種フラグ・可視性・`alsoKnownAs`・`followedMessage`・`notificationRecieveConfig`・avatar/banner に対応。`avatarDecorations` は非空で 403・DTO は常に `[]`、`movedTo` は未対応、onlineStatus は常に unknown |
| `i/notifications` | ✅ | |
| `i/notifications-grouped` | ✅ | 反応とRenoteを連続分でグループ化 |
| `i/favorites` | ✅ | |
| `users` | ✅ | |
| `users/followers` | ✅ | |
| `users/following` | ✅ | |
| `users/relation` | △ | 関係フラグは実データだが `isRenoteMuted` は常に false（ミュート未実装） |
| `following/list` | ✅ | |
| `hashtags/trend` | ✅ | 10日分の日別系列と usersCount。GET も受ける |
| `hashtags/search` | ✅ | |
| `hashtags/show` | ✅ | mentionedUsersCount も実値 |
| `hashtags/list` | ✅ | |
| `notes/search-by-tag` | △ | タグタイムライン。GET も受ける。`poll: true` は常に `[]`（TODO） |
| `notes/featured` | △ | featured / ピン留めではなく最新の公開ローカル Note を返す。`channelId` 指定は常に `[]` |
| `notes/show-partial-bulk` | ✅ | Note のリアクション差分（不明な ID は落とす） |
| `notes/state` | △ | Favourite 状態は実データ。スレッドミュートは未実装で常に false |
| `users/achievements` | ✅ | クレーム済みアチーブメント |
| `pinned-users` | △ | ピン留め設定・保存が無く常に `[]`（実質未実装） |
| `federation/instances` | △ | NodeInfo・アイコン・following/followers数・pub/subフィルタに対応。`isSuspended` / `isSilenced` / `isBlocked` / `isMediaSilenced` は常に false、`suspensionState` は常に `none`、blocked/suspended/silenced フィルタは常に `[]` |
| `federation/update-remote-user` | ✅ | 認証済みユーザーが既知のリモート Actor を明示的に再取得する（204）。リモートプロフィール・アバター・絵文字を更新し、Fedify の文書キャッシュも無効化する。 |
| `i/registry/get` | ✅ | アカウント単位の JSON ストア |
| `i/registry/get-all` | ✅ | スコープ内を key → value で返す |
| `i/registry/get-detail` | ✅ | `value` と `updatedAt` |
| `i/registry/keys` | ✅ | |
| `i/registry/set` | ✅ | `write` スコープが必要 |
| `i/registry/remove` | ✅ | `write` スコープが必要 |
| `i/registry/scopes-with-domain` | △ | 保存済みスコープを返す。`domain` は常に null（ドメイン付きスコープ未実装） |
| `charts/user/notes` | △ | 日別の note/reply/renote は集計。`withFile` は常に 0、`span=hour` も同じ日別系列 |
| `charts/user/following` | △ | 日別の follow/follower（local/remote）の増加は実データ。`dec` は常に 0、`span=hour` も同じ日別系列 |
| `i/claim-achievement` | ✅ | クレームを保存し `/api/i` の `achievements` に反映 |
| `signin-with-passkey` | ✅ | 公式クライアント用のパスキー2段階ログイン。`/api/i` 用トークンを発行 |

### P3 — 補助（未監査）

| Endpoint | 状態 | 備考 |
|---|---|---|
| `users/reactions` | ✅ | |
| `ap/get` | ✅ | ローカル + リモート解決。要認証 |
| `ap/show` | ✅ | ローカル + リモート解決。要認証、ローカル Note は可視性検査 |

### P4 — メディア（未監査）

| Endpoint | 状態 | 備考 |
|---|---|---|
| `drive/files/create` | △ | R2 に実体、D1 にメタデータを保存する。ファイル DTO の一部フィールドは固定値（`md5: ""`、`blurhash: null` 等） |
| `drive/files` | △ | 一覧は実データ。ファイル DTO の `md5`/`blurhash`/`thumbnailUrl` 等に固定値あり |
| `drive/files/show` | △ | 同上 |
| `drive/files/delete` | △ | 削除は動作するが DTO は同上 |

### 未実装（404）

| 優先度 | グループ | 状態 |
|---|---|---|
| P1/P2 | `notes/search`、`notes/drafts/*`、`notes/thread-muting/*`、`notes/translate`、`notes/user-list-timeline`、`notes/clips`、`notes/polls/recommendation` | ⬜ |
| P1/P2 | `users/search`、`users/search-by-username-and-host`、`users/featured-notes`、`users/lists/*`、`following/requests/sent`、`following/invalidate`、`following/update-all`、`i/pin`、`i/unpin` | ⬜ |
| P3 | `announcements`, `announcements/show` | ⬜ |
| P4 | `drive`（情報・残量）、`drive/files/update`・`find` 等、`drive/folders/*`、`drive/stream` | ⬜ |
| P4 | `messaging`, `pages`, `user-groups`, `antennas` | ⬜ |
| P4 | `clips`, `channels`, `gallery`, `flash` | ⬜ |
| P4 | `charts/user/pv`, `charts/user/drive` | ⬜ |
| P4 | `i/signin-history`, `i/webhooks/*` | ⬜ |
| P4 | `i/registry/keys-with-type` | ⬜ |
| P4 | `admin/*` | ⬜ |

## WebSocket

| Path | 状態 | 備考 |
|---|---|---|
| `GET /api/v1/streaming`（`user`/`public`/`local`） | △ | `update` と `user` の `notification` に対応。`public`/`local` は匿名接続可 |
| `GET /streaming`（Misskey） | △ | `main` / `homeTimeline` / `localTimeline` / `globalTimeline` / `hybridTimeline`。note / 純リノート / notification / mention。匿名は local/global のみ |

## 連合（ActivityPub S2S）

REST ファサードとは別に S2S の面を持つ。詳細な実装状況・欠落・テストは
[federation.md](./federation.md) に分離した。

- 受信は Note / Question / Follow / Like / Announce / EmojiReact / Update(Person) など主要アクティビティに対応。
  `Like` / `EmojiReact` はリアクションとして保存し、カスタム絵文字も解決する。`Vote` は未対応。
- 送信は Create / Update / Delete / Follow / Like / Announce / EmojiReact / Accept / Reject / Update(Person) に対応。
  Create / Update / Delete はフォロワーに加え返信先・引用先・メンション先・direct の宛先へ配送する。
- リモート解決は `users/show`（`username@host`）と `ap/show` / `ap/get`、受信アクティビティからの
  オンデマンド解決に対応（未取得のリモート照会は認証必須）。`following/create` は解決済み Actor の `userId` を取る。
  `Question` の URI 解決と Object dispatcher は依然として `Note` 中心で、`Vote` は無い。
- Object dispatcher は `.authorize()` を持ち、followers / direct の Note は署名付き GET の署名者を照合する。
- モデレーション（ドメインブロック・停止・通報・Block/Flag/Move）は未実装。

## 2026-12-13 の互換修正

上流クライアントとの契約監査に基づき、以下を追加・修正した。

- `endpoints`, `server-info`（P0補完）
- `invite/{create,delete,limit,list}`（P1.5）
- `following/update`, `following/requests/{list,accept,reject,cancel}`（鍵アカウントの保留Follow）
- `users/update-memo`（viewer単位のメモ）
- `notes/polls/vote` とローカル投票の作成・DTO
- `users/show` の `userIds` 一括取得、`Following` / `NoteReactionWithNote` / `NoteFavorite` の形状
- `notes/create` の `text: null`、`localOnly`、`visibleUserIds`、`poll`、`reactionAcceptance`、`mediaIds`
- 返信・Renoteの可視性クランプ、削除済みNoteのブースト除外
- タイムラインの返信/メディア/Renoteフィルタ、`sinceId` 昇順、日付カーソル
- `i/update` の null クリア、可視性設定、アバター画像検証、AP Actorのicon/image/fields/locked
- `/api/meta` の `mediaProxy` と `/proxy/*`（octet-stream の APNG 等も magic bytes で画像判定）、`/emoji/:name@host.webp` のリモート絵文字プロキシ、`/identicon/*`
- AP `Question` の送受信、`i/update` の `alsoKnownAs`、`federation/instances` のNodeInfoキャッシュ

## 2026-12-20 の連合・プロフィール修正

- direct 投稿を `visible_actor_ids` の各 Inbox へ個別配送し、返信・引用・メンション先への明示配送も追加。
- 受信 `Like` を Misskey と同じリアクション扱いに統一し、カスタム絵文字リアクションの正規化と Undo に対応。
- 受信返信の `in_reply_to_id` 保存、未知 Note の Announce / 引用 / 返信 / リアクション対象のオンデマンド取得、
  受信 quote 通知の生成。
- `Update(Person)` の送受信、リモートプロフィール再取得（`federation/update-remote-user`）、埋め込み `Image.url`
  からのアバター取得、添付の alt テキスト・サイズ・sensitive の送受信。
- `/proxy/*` の magic bytes による画像判定と `/emoji/:name@host.webp` のリモート絵文字プロキシ。

残る主な差分は、`Vote` 連合、`Question` の直接 URI 解決 / dispatcher、引用認可（QuoteRequest）、
Block / Flag / Move、モデレーション、メディアプロキシのキャッシュ。Lab では milight → Misskey の
リノート解除後に相手側の `renoteCount` が減らない事象も残っている。

## コード上の TODO 一覧

| 場所 | 内容 |
|---|---|
| `src/routes/misskey/notes.ts` | ActivityPub `Vote` は未送受信（`Question` は送受信済み）。`channelId`・`noExtractEmojis`・`poll` フィルタ・スレッドミュートは未対応 |
| `src/routes/misskey/users.ts` | `i/update` の `avatarDecorations` は非空で 403・DTO は空配列、`movedTo` 未対応。`pinned-users` は常に `[]` のプレースホルダー |
| `src/api/misskey/serializers.ts` | User DTO の blurhash・isSilenced/isSuspended・onlineStatus・badgeRoles・verifiedLinks・movedTo・pinnedNotes・roles・chat 系が固定値 |
| `src/domain/notifications.ts` | `notificationRecieveConfig` の `list` 型は user lists 未実装のため常に通知を抑制する |
| `src/api/misskey/meta.ts` | 言語など一部設定が固定 |
| `src/routes/misskey/federation.ts` | モデレーション状態をモデル化しておらず、isSuspended/isSilenced/isBlocked 等は常に false、該当フィルタは常に空 |
| `src/ap/resolve.ts` | `resolveRemote` が `Question` を直接解決しない |
| `src/routes/mastodon/statuses.ts` | `media_ids` 未対応 |
| `src/routes/mastodon/accounts.ts` | プロフィール更新は名前と自己紹介のみ。フォロー一覧の可視性設定を検査しない |
| `src/api/mastodon/serializers.ts` | Account の locked/discoverable/fields 等、Status の mentions/poll、relationships が固定値 |
| `src/api/mastodon/instance.ts` | 言語・連絡先・一部 stats が固定値 |
| `src/streaming.ts` | note / notification / mention のみ。delete、noteUpdated、direct/list/tag は未実装 |

## 更新ルール

- エンドポイントを追加したら、この文書の該当表に 1 行追加する。
- スタブ（固定値・空配列のみ）は追加しない。未実装なら登録しない。
- 部分実装にする場合は `TODO` をコードに残し、状態を △ にする。
