# 実装状況と優先度（Misskey / Mastodon）

最終更新: 2026-12-09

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
| ✅ | 実装済み。オプションの欠落は備考に記載 |
| △ | 部分実装。既知の欠落を備考に記載 |
| ❌ | 主要な挙動が誤り（可視性・語彙・形状など） |
| ⬜ | 未実装（未登録。404 になる） |

## サマリ

数は**登録済みの REST エンドポイント**（WebSocket を除く）。
P0/P1 は敵対的監査済み。P2 以降は未監査のため、暫定値です。

| ファサード | 登録済み | ✅ | △ | ❌ | ⬜（未登録） |
|---|---:|---:|---:|---:|---:|
| Mastodon (`/api/v1`, `/api/v2`) | 40 | 30 | 10 | 0 | 約20 |
| Misskey (`/api/*`) | 89 | 87 | 2 | 0 | 約30 |
| 合計 | 129 | 117 | 12 | 0 | 約50 |

WebSocket は 2 プロトコル（`/api/v1/streaming`, `/streaming`）を △ で提供。

※ 2026-12-20 追記: 固定値・常に空配列・未追跡値を返すだけの項目は △ に格下げした。上のサマリ件数は旧集計のままなので、下表の行の状態を優先すること。

## Mastodon

### P0 — 起動・認証

| Method | Path | 状態 | 備考 |
|---|---|---|---|
| POST | `/api/v1/apps` | ✅ | 動的クライアント登録 |
| GET | `/api/v1/apps/verify_credentials` | ✅ | Bearer / Basic |
| GET | `/api/v1/accounts/verify_credentials` | ✅ | `source` を返す（既定値は公開固定） |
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
| POST | `/api/v1/statuses` | △ | `private`・返信の可視性継承・親の可視性判定は実装済み。`media_ids` は無視 |
| PUT | `/api/v1/statuses/:id` | ✅ | 省略フィールドは保持し、明示的な空文字でクリア |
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
| GET | `/api/v1/accounts/:id/followers` | ✅ | |
| GET | `/api/v1/accounts/:id/following` | ✅ | |
| GET | `/api/v1/accounts/relationships` | △ | `showing_reblogs` 等は固定 |
| GET | `/api/v1/statuses/:id/reblogged_by` | ✅ | 可視性チェックあり |
| GET | `/api/v1/statuses/:id/favourited_by` | ✅ | 可視性チェックあり |
| GET | `/api/v1/favourites` | ✅ | |
| GET | `/api/v1/bookmarks` | ✅ | |
| GET | `/api/v1/markers` | ✅ | |
| POST | `/api/v1/markers` | ✅ | |
| PATCH | `/api/v1/accounts/update_credentials` | △ | 名前と自己紹介のみ |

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
| P3 | `POST /api/v1/accounts/:id/block|unblock`, `mute|unmute` | ⬜ |
| P4 | `POST/GET/PUT/DELETE /api/v1/media*` | ⬜ |
| P4 | `lists`, `filters`, `polls`, `scheduled_statuses` | ⬜ |
| P4 | `announcements`, `featured_tags`, push 購読 | ⬜ |

## Misskey

すべて `POST /api/{endpoint}`。

### P0 — 起動・認証

| Endpoint | 状態 | 備考 |
|---|---|---|
| `meta`（GET/POST） | ✅ | 実値のみ。任意キーは一部欠落 |
| `stats` | △ | reaction/reply/renote は実値。`notesCount` は public のみ |
| `ping` | ✅ | |
| `i` | ✅ | |

### P1 — コアループ

| Endpoint | 状態 | 備考 |
|---|---|---|
| `notes/create` | △ | 純リノート・引用に対応。`poll`/`visibleUserIds` は未対応 |
| `notes/delete` | ✅ | AP の Delete を送信 |
| `notes/show` | ✅ | リノート ID を wrapper Note として解決 |
| `notes/timeline` | ✅ | 自分の specified を含む。純リノートも合成して返す |
| `notes/local-timeline` | ✅ | `home` は除外済み。純リノートも合成 |
| `notes/global-timeline` | ✅ | `home` は除外済み。純リノートも合成 |
| `notes/hybrid-timeline` | ✅ | `home` は除外済み。自分の specified を含む。純リノートも合成 |
| `notes/children` | △ | `limit`/`untilId`・新しい順に対応。引用は子に含まない |
| `notes/conversation` | ✅ | 祖先のみ・近い順 |
| `notes/reactions` | △ | `type` を返す。`type`/`untilId`/`offset` パラメータは未対応 |
| `notes/reactions/create` | ✅ | 形式を検証し、同一リアクションの再送は 400 |
| `notes/reactions/delete` | ✅ | |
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
| `notes` | ✅ | `local`/`host`/`reply`/`renote`/`withFiles` に対応。`withFiles: true` は空（メディア未実装） |
| `notes/mentions` | ✅ | |
| `notes/replies` | ✅ | |
| `i/update` | ✅ | 名前・自己紹介・場所・誕生日・lang・fields・フラグ・memo |
| `i/notifications` | ✅ | |
| `i/notifications-grouped` | ✅ | 反応とRenoteを連続分でグループ化 |
| `i/favorites` | ✅ | |
| `users` | ✅ | |
| `users/followers` | ✅ | |
| `users/following` | ✅ | |
| `users/relation` | △ | `isRenoteMuted` 等は固定 |
| `following/list` | ✅ | |
| `hashtags/trend` | ✅ | 10日分の日別系列と usersCount。GET も受ける |
| `hashtags/search` | ✅ | |
| `hashtags/show` | ✅ | mentionedUsersCount も実値 |
| `hashtags/list` | ✅ | |
| `notes/search-by-tag` | △ | タグタイムライン。GET も受ける。`poll: true` は常に `[]`（未対応） |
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

### 未実装（404）

| 優先度 | グループ | 状態 |
|---|---|---|
| P2 | `emoji`（`emojis` は空配列を返す） | ⬜ |
| P3 | `announcements`, `announcements/show` | ⬜ |
| P4 | `notes/polls/recommendation`（投票の作成・投票は実装済み） | ⬜ |
| P4 | `drive`, `drive/files*`, `drive/stream` | ⬜ |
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

- 受信は Note / Follow / Like / Announce / EmojiReact など主要アクティビティに対応。
- 送信は Create / Update / Delete / Follow / Like に対応。Announce は宛先が誤っている。
- リモート解決は `users/show`（`username@host`）と `ap/show` / `ap/get` で実装済み
  （未取得のリモートは認証必須）。`following/create` は解決済み Actor の `userId` を取る。
- Object dispatcher に可視性チェックが無く、followers / direct の Note を URI で取得できる。
- モデレーション（ドメインブロック・停止・通報）は未実装。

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

## コード上の TODO 一覧

| 場所 | 内容 |
|---|---|
| `src/domain/notes.ts` | 引用の ActivityPub 表現（`_misskey_quote` など）を送らない |
| `src/routes/misskey/notes.ts` | ActivityPub `Question` / `Vote` を送受信しない（ローカル投票は実装済み） |
| `src/routes/misskey/users.ts` | `i/update` の avatarDecorations / alsoKnownAs / movedTo は未対応 |
| `src/domain/interactions.ts` | 受信 Note の quote 通知は未生成（mention/reply は対応） |
| `src/routes/mastodon/statuses.ts` | `media_ids` 未対応 |
| `src/routes/mastodon/accounts.ts` | プロフィール更新の対象フィールドが限定的 |
| `src/api/mastodon/serializers.ts` | relationships の固定フィールド |
| `src/api/mastodon/instance.ts` | 言語・連絡先などの固定値 |
| `src/api/misskey/meta.ts` | 言語が固定 |
| `src/streaming.ts` | note / notification / mention のみ。delete、noteUpdated、direct/list/tag は未実装 |

## 更新ルール

- エンドポイントを追加したら、この文書の該当表に 1 行追加する。
- スタブ（固定値・空配列のみ）は追加しない。未実装なら登録しない。
- 部分実装にする場合は `TODO` をコードに残し、状態を △ にする。
