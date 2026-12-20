# Mastodon API エンドポイント棚卸し

Mastodon 本家の `config/routes.rb` と `config/routes/api.rb`（main, 2026-12 時点）を基準にした互換対象の棚卸しです。
本実装は Mastodon の完全互換を目指さず、**クライアントが「使えた」と感じる範囲**に絞ります。

## 記号

- **P0 / P1 / P2**: 実装優先度。P0 は MVP、P1 は初期運用で追加、P2 は余力対応。
- **対象外**: 実装しない、または 404/501 を返す。
- **実装**: `✅` = 実装済み（主要な挙動が実データで動作）、`△` = ルートは登録済みだが部分実装・固定値や空配列のプレースホルダーを含む、`—` = 未登録。品質・欠落の詳細は [implementation-status.md](./implementation-status.md) を参照。
- **必要層**: `W` = Workers (FaaS)、`D` = D1、`Q` = Queues、`O` = Durable Objects、`R` = R2、`S` = 静的配信。
- Mastodon API は `Authorization: Bearer <token>`、エラーは `{"error":"..."}`、ページネーションは `max_id` / `since_id` / `min_id` / `limit` を基本とする。
- ID はクライアントにとって不透明なので、内部の ULID をそのまま文字列で返してよい。

## サマリ

| 領域 | P0 | P1 | P2 | 対象外 |
|---|---:|---:|---:|---:|
| Discovery / OAuth / Instance | 9 | 5 | 2 | 0 |
| Statuses | 18 | 9 | 6 | 0 |
| Timelines / Streaming | 4 | 3 | 1 | 0 |
| Accounts / Relationships | 14 | 8 | 5 | 0 |
| Notifications | 6 | 4 | 2 | 0 |
| Media | 4 | 0 | 0 | 0 |
| Search / Trends / Directory | 2 | 5 | 2 | 0 |
| Lists / Filters / Markers | 4 | 8 | 2 | 0 |
| Tags / Featured / Endorsements | 2 | 6 | 3 | 0 |
| Polls / Announcements / Conversations | 2 | 8 | 3 | 0 |
| Apps / Push / Profile | 3 | 2 | 5 | 0 |
| Admin | 0 | 0 | 30+ | 0 |
| Web API | 0 | 1 | 2 | 0 |
| 実験・内部 | 0 | 0 | 0 | 3 |

> 件数はグループ単位の概算。実際の実装可否は本文の表を正とする。

実装列は 2026-12-20 時点の状況です。213 行中 58 行が登録済みで、`✅` 47 件・`△` 11 件です。Mastodon の API ルートに加え、Fedify が処理する WebFinger / NodeInfo / ActivityPub ルートも含みます。

---

## 1. Discovery / OAuth / Instance

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/.well-known/webfinger` | ✅ | P0 | W D | Fedify が処理。`acct:` 解決 |
| GET | `/.well-known/host-meta` | ✅ | P0 | S | 固定 XML。Worker を通さない |
| GET | `/.well-known/nodeinfo` | ✅ | P0 | W | Fedify。2.0 へのリンクも独自追加 |
| GET | `/nodeinfo/2.0` | ✅ | P0 | W D | 独自ルート。件数は D1 から |
| GET | `/nodeinfo/2.1` | ✅ | P0 | W D | Fedify |
| GET | `/.well-known/oauth-authorization-server` | ✅ | P0 | W | `@cloudflare/workers-oauth-provider` が生成 |
| POST | `/oauth/token` | ✅ | P0 | W D | authorization_code / refresh_token |
| GET/POST | `/oauth/authorize` | ✅ | P0 | W D | ログイン画面は WebUI 側 |
| POST | `/oauth/revoke` | ✅ | P0 | W D | トークン失効 |
| GET/POST | `/oauth/userinfo` | ✅ | P0 | W D | OIDC UserInfo |
| GET | `/api/v1/instance` | △ | P0 | W D | 旧クライアント向け。`version` は互換値。連絡先・説明・サムネイル・言語などは固定値（TODO） |
| GET | `/api/v2/instance` | △ | P0 | W D | 新クライアント向け。`configuration` を返すが連絡先・ルール・一部 stats は固定値・未追跡値 |
| GET | `/api/v1/instance/peers` | — | P1 | W D | 連合先一覧 |
| GET | `/api/v1/instance/rules` | — | P1 | W D | 運営ルール |
| GET | `/api/v1/instance/domain_blocks` | — | P1 | W D | 公開ブロック一覧 |
| GET | `/api/v1/instance/terms_of_service` | — | P2 | W D | 利用規約 |
| GET | `/api/v1/instance/privacy_policy` | — | P2 | W D | プライバシーポリシー |
| GET | `/api/v1/instance/extended_description` | — | P2 | W D | 詳細説明 |
| GET | `/api/v1/instance/translation_languages` | — | P2 | W D | 翻訳対応言語 |
| GET | `/api/v1/instance/languages` | — | P2 | W D | 対応言語 |
| GET | `/api/v1/instance/activity` | — | P2 | W D | 週次アクティビティ |
| GET | `/api/oembed` | — | P2 | W D | oEmbed |
| GET | `/api/v1_alpha/async_refreshes/:id` | — | 対象外 | W | 実験API |

**実装メモ**

- `/.well-known/host-meta` と `/.well-known/oauth-authorization-server` はドメイン固定なら静的ファイルでよい。ただし将来の issuer 変更に注意。
- `/api/v1/instance` の `version` はクライアントの機能判定に使われる。互換バージョン（例: `4.5.0-compat`）を返し、`description` に「互換実装」であることを明記する。
- `configuration` では `statuses.max_characters`、`media_attachments.supported_mime_types`、`polls.max_options` など、実装済みの値だけを返す。

---

## 2. Statuses

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| POST | `/api/v1/statuses` | △ | P0 | W D Q | 投稿。`media_ids` は無視（TODO）。投票・カードは未対応 |
| GET | `/api/v1/statuses/:id` | ✅ | P0 | W D | |
| PUT | `/api/v1/statuses/:id` | ✅ | P0 | W D Q | 編集。`Update` 連合 |
| DELETE | `/api/v1/statuses/:id` | ✅ | P0 | W D Q | `Delete` + Tombstone |
| GET | `/api/v1/statuses/:id/context` | ✅ | P0 | W D | ancestors / descendants |
| POST | `/api/v1/statuses/:id/favourite` | ✅ | P0 | W D Q | Like |
| POST | `/api/v1/statuses/:id/unfavourite` | ✅ | P0 | W D Q | Undo Like |
| POST | `/api/v1/statuses/:id/reblog` | ✅ | P0 | W D Q | Announce |
| POST | `/api/v1/statuses/:id/unreblog` | ✅ | P0 | W D Q | Undo Announce |
| POST | `/api/v1/statuses/:id/bookmark` | ✅ | P0 | W D | ローカルのみ |
| POST | `/api/v1/statuses/:id/unbookmark` | ✅ | P0 | W D | |
| GET | `/api/v1/statuses/:id/reblogged_by` | ✅ | P0 | W D | |
| GET | `/api/v1/statuses/:id/favourited_by` | ✅ | P0 | W D | |
| GET | `/api/v1/statuses/:id/history` | — | P1 | W D | 編集履歴 |
| GET | `/api/v1/statuses/:id/source` | — | P1 | W D | 元テキスト |
| POST | `/api/v1/statuses/:id/pin` | — | P1 | W D | プロフィール固定 |
| POST | `/api/v1/statuses/:id/unpin` | — | P1 | W D | |
| POST | `/api/v1/statuses/:id/mute` | — | P1 | W D | 会話ミュート |
| POST | `/api/v1/statuses/:id/unmute` | — | P1 | W D | |
| GET | `/api/v1/statuses/:id/quotes` | — | P1 | W D | 引用一覧 |
| POST | `/api/v1/statuses/:id/quotes/:quoting_status_id/revoke` | — | P1 | W D Q | 引用承認の取消 |
| PUT | `/api/v1/statuses/:id/interaction_policy` | — | P1 | W D Q | 4.5 の相互作用ポリシー |
| POST | `/api/v1/statuses/:id/translate` | — | P2 | W D | 外部翻訳。無効でも 501 でよい |
| GET | `/api/v1/statuses` | — | P2 | W D | 旧一覧API。通常は使われない |

**実装メモ**

- `visibility` は `public` / `unlisted` / `private` / `direct` を受け、内部では `public` / `unlisted` / `followers` / `direct` に正規化する。
- `spoiler_text` は `summary`、`sensitive` は `sensitive` に対応する。`media_ids` は現状無視される（TODO）。投稿本文が空でメディアのみの投稿は未対応。
- `in_reply_to_id` は内部 ULID。返信先の可視性を検査し、返信の可視性を親に合わせてクランプする。
- AP 側では引用の `quote` / `quoteUrl` を解釈して保存・通知するが、Mastodon Status DTO は `quote` フィールドを返さず、Mastodon 4.5 の引用認可（QuoteRequest / quote_approval）は未対応。
- `favourites_count` / `reblogs_count` / `replies_count` は非正規化カウンタを持たず D1 から集計する。
- `serializeStatus` の `mentions` は常に空配列、`poll` は常に `null`（TODO）。添付は `note_files` / 受信添付から生成する。

---

## 3. Timelines / Streaming

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/timelines/home` | ✅ | P0 | W D | fanout-on-read |
| GET | `/api/v1/timelines/public` | △ | P0 | W D | `local=true` は動作。`remote` / `only_media` は無視 |
| GET | `/api/v1/timelines/tag/:tag` | ✅ | P0 | W D | ハッシュタグ |
| GET | `/api/v1/timelines/list/:list_id` | — | P1 | W D | リスト |
| GET | `/api/v1/timelines/link` | — | P2 | W D | リンクカード |
| GET | `/api/v1/streaming` | △ | P1 | W O | WebSocket。`update` と `user` の `notification` のみで delete 等は未実装。SSE は未実装 |
| GET | `/api/v1/streaming/*` | — | P1 | W O | `user` / `public` / `hashtag` など |
| GET | `/api/v1/streaming/health` | — | P1 | W | ヘルスチェック |

**実装メモ**

- ホームタイムラインは **fanout-on-write をしない**。`follows` と `posts` の JOIN + keyset pagination で読む。無料枠の D1 書き込みを守るための重要な判断。
- `max_id` / `since_id` / `min_id` は ULID の辞書順で比較できるため、そのままカーソルに使える。
- ストリーミングは Durable Object + WebSocket Hibernation API。2026-12-20 時点では WebSocket のみで、SSE は未実装。
- Mastodon のストリーム名: `user`, `user:notification`, `public`, `public:local`, `public:remote`, `hashtag`, `hashtag:local`, `list`, `direct`。現状は `update` と `user` の `notification` が中心で、`public`/`local` は匿名接続可。未知のストリームや delete 等のイベントは未対応。

---

## 4. Accounts / Relationships

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/accounts/verify_credentials` | ✅ | P0 | W D | `source` の privacy/sensitive/language/fields は固定既定値（TODO） |
| PATCH | `/api/v1/accounts/update_credentials` | △ | P0 | W D | 更新できるのは表示名と自己紹介のみ。avatar/header/bot/locked/fields は無視（TODO） |
| GET | `/api/v1/accounts/:id` | ✅ | P0 | W D | |
| GET | `/api/v1/accounts/lookup` | ✅ | P0 | W D | `acct` 解決 |
| GET | `/api/v1/accounts/:id/statuses` | ✅ | P0 | W D | |
| GET | `/api/v1/accounts/:id/followers` | △ | P0 | W D | Misskey 側のフォロー一覧可視性設定を検査しない（TODO） |
| GET | `/api/v1/accounts/:id/following` | △ | P0 | W D | 同上 |
| GET | `/api/v1/accounts/relationships` | △ | P0 | W D | `id[]`。`showing_reblogs`/`notifying`/`languages`/`domain_blocking` 等は固定値（TODO） |
| POST | `/api/v1/accounts/:id/follow` | △ | P0 | W D Q | Follow。再フォロー時に通知が重複する既知の問題あり |
| POST | `/api/v1/accounts/:id/unfollow` | ✅ | P0 | W D Q | Undo Follow |
| POST | `/api/v1/accounts/:id/block` | — | P1 | W D Q | Block |
| POST | `/api/v1/accounts/:id/unblock` | — | P1 | W D Q | Undo Block |
| POST | `/api/v1/accounts/:id/mute` | — | P1 | W D | |
| POST | `/api/v1/accounts/:id/unmute` | — | P1 | W D | |
| GET | `/api/v1/accounts/search` | — | P1 | W D | ローカル + 既知リモート |
| GET | `/api/v1/accounts/familiar_followers` | — | P1 | W D | |
| POST | `/api/v1/accounts/:id/remove_from_followers` | — | P1 | W D Q | |
| POST | `/api/v1/accounts/:id/note` | — | P1 | W D | 個人メモ |
| GET | `/api/v1/accounts/:id/lists` | — | P1 | W D | |
| GET | `/api/v1/accounts/:id/identity_proofs` | — | P2 | W D | 原則空配列 |
| GET | `/api/v1/accounts/:id/featured_tags` | — | P2 | W D | |
| GET | `/api/v1/accounts/:id/endorsements` | — | P2 | W D | |
| GET | `/api/v1/accounts/:id/collections` | — | P2 | W D | 4.5 コレクション |
| GET | `/api/v1/accounts/:id/in_collections` | — | P2 | W D | |
| POST | `/api/v1/accounts/:id/pin` | — | P2 | W D | 旧エンドース |
| POST | `/api/v1/accounts/:id/unpin` | — | P2 | W D | |
| POST | `/api/v1/accounts/:id/endorse` | — | P2 | W D | |
| POST | `/api/v1/accounts/:id/unendorse` | — | P2 | W D | |
| POST | `/api/v1/accounts/:id/email_subscriptions` | — | P2 | W D | メール通知。無効化 |
| GET | `/api/v1/accounts` | — | P2 | W D | 旧一覧 |
| POST | `/api/v1/accounts` | — | P2 | W D | 登録。原則無効 |

**実装メモ**

- `acct` は `username@domain`（ローカルは `username`）。既知リモートは WebFinger で解決し、未取得のリモート照会は要認証。
- `serializeAccount` は `locked: false`、`discoverable: true`、`noindex: false`、`fields: []` を固定値で返す（TODO）。内部の Follow 判定は `users.is_locked` を使い、リモートユーザーも `actors.is_locked` を保持しているが、Mastodon Account DTO には反映されていない。
- `update_credentials` は表示名と自己紹介のみ更新できる（TODO）。`serializeCredentialSource` の privacy/sensitive/language/fields は固定既定値。
- `Relationship` は `following` / `followed_by` / `requested` / `blocking` / `muting` を返すが、`showing_reblogs` は true、`notifying` は false、`languages` は null、`domain_blocking` は false、`muting_notifications` は false 固定（TODO）。
- `accounts/:id/followers` / `following` は現状プロフィールのフォロー一覧可視性設定を検査しない（TODO）で、取得件数にも上限がある。

---

## 5. Notifications

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/notifications` | ✅ | P0 | W D | `types[]`, `exclude_types[]` |
| GET | `/api/v1/notifications/unread_count` | ✅ | P0 | W D | |
| POST | `/api/v1/notifications/clear` | ✅ | P0 | W D | |
| POST | `/api/v1/notifications/:id/dismiss` | △ | P0 | W D | 未知 ID でも 200 を返す |
| GET | `/api/v1/notifications/:id` | — | P1 | W D | |
| GET | `/api/v1/notifications/requests` | — | P1 | W D | 未承認通知 |
| POST | `/api/v1/notifications/requests/:id/accept` | — | P1 | W D | |
| POST | `/api/v1/notifications/requests/:id/dismiss` | — | P1 | W D | |
| GET/POST | `/api/v1/notifications/policy` | — | P1 | W D | |
| GET | `/api/v2/notifications` | — | P1 | W D | グループ化 |
| GET | `/api/v2/notifications/:group_key` | — | P1 | W D | |
| GET | `/api/v2/notifications/:group_key/accounts` | — | P1 | W D | |
| POST | `/api/v2/notifications/clear` | — | P1 | W D | |
| GET | `/api/v2/notifications/unread_count` | — | P1 | W D | |
| POST | `/api/v2/notifications/:group_key/dismiss` | — | P1 | W D | |
| GET/POST | `/api/v2/notifications/policy` | — | P1 | W D | |

**実装メモ**

- 実際に返す通知種別は `follow`, `favourite`, `reblog`, `mention`, `follow_request`。内部の reaction は favourite、reply/quote は mention に写像する。`followRequestAccepted` は Mastodon に対応型が無いため非表示。`poll` / `update` 等は未対応。
- `/api/v2/notifications` とグループ化（`group_key`）は未登録。通知生成は同期で行い、WebSocket への push のみ DO に投げる。

---

## 6. Media

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| POST | `/api/v1/media` | — | P0 | W D R | 同期アップロード。小さいファイルのみ |
| GET | `/api/v1/media/:id` | — | P0 | W D | |
| PUT | `/api/v1/media/:id` | — | P0 | W D | 説明・焦点 |
| DELETE | `/api/v1/media/:id` | — | P0 | W D R | |
| POST | `/api/v2/media` | — | P1 | W D R Q | 非同期アップロード。P0 では v1 にフォールバック |

**実装メモ**

**未実装のため設計メモ**: R2 に原本を置き、`/media/:id` は Worker 経由でストリーミング返却する想定。
画像リサイズ・動画トランスコードは行わない方針。ファイルアップロード自体は Misskey の Drive API（実装済み・メタデータ一部固定）で可能だが、Mastodon `/api/v1/media` は未登録で、`POST /api/v1/statuses` の `media_ids` も無視される。

---

## 7. Search / Trends / Directory

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v2/search` | — | P0 | W D | `type=accounts\|statuses\|hashtags` |
| GET | `/api/v1/trends` | — | P1 | W D | タグトレンド |
| GET | `/api/v1/trends/tags` | — | P1 | W D | |
| GET | `/api/v1/trends/links` | — | P2 | W D | リンクトレンド |
| GET | `/api/v1/trends/statuses` | — | P2 | W D | |
| GET | `/api/v1/peers/search` | — | P1 | W D | 連合先検索 |
| GET | `/api/v1/directory` | — | P2 | W D | ディレクトリ |
| GET | `/api/v1/suggestions` | — | P2 | W D | フォロー候補 |
| DELETE | `/api/v1/suggestions/:id` | — | P2 | W D | |
| GET | `/api/v2/suggestions` | — | P2 | W D | |

**実装メモ**

- 検索は D1 FTS5。ローカル投稿と、既に取得済みのリモート投稿のみ対象。連合全体の全文検索は提供しない。
- `resolve=true` は WebFinger / AP fetch を試みるが、SSRF 対策とレート制限を必須とする。
- トレンドは Cron で 24h / 7d の集計テーブルを作る。リクエスト毎の全件集計はしない。

---

## 8. Lists / Filters / Markers

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/lists` | — | P1 | W D | |
| POST | `/api/v1/lists` | — | P1 | W D | |
| GET | `/api/v1/lists/:id` | — | P1 | W D | |
| PUT | `/api/v1/lists/:id` | — | P1 | W D | |
| DELETE | `/api/v1/lists/:id` | — | P1 | W D | |
| GET | `/api/v1/lists/:id/accounts` | — | P1 | W D | |
| POST | `/api/v1/lists/:id/accounts` | — | P1 | W D | |
| DELETE | `/api/v1/lists/:id/accounts` | — | P1 | W D | |
| GET | `/api/v1/filters` | — | P1 | W D | v1 |
| POST | `/api/v1/filters` | — | P1 | W D | |
| GET/PUT/DELETE | `/api/v1/filters/:id` | — | P1 | W D | |
| GET | `/api/v1/markers` | ✅ | P0 | W D | 既読位置 |
| POST | `/api/v1/markers` | ✅ | P0 | W D | |
| GET | `/api/v2/filters` | — | P1 | W D | v2 |
| POST | `/api/v2/filters` | — | P1 | W D | |
| GET/PUT/DELETE | `/api/v2/filters/:id` | — | P1 | W D | |
| GET/POST | `/api/v2/filters/:id/keywords` | — | P1 | W D | |
| GET/PUT/DELETE | `/api/v2/filters/keywords/:id` | — | P1 | W D | |
| GET/POST | `/api/v2/filters/:id/statuses` | — | P1 | W D | |
| GET/DELETE | `/api/v2/filters/statuses/:id` | — | P1 | W D | |

**実装メモ**

- フィルタは正規表現ではなくキーワード完全一致 / 部分一致でよい。`filter_action` は `warn` / `hide`。
- マーカーは `home` / `notifications` のタイムライン位置を ULID で保存する。

---

## 9. Tags / Featured / Endorsements

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/tags/:id` | — | P1 | W D | |
| POST | `/api/v1/tags/:id/follow` | — | P1 | W D | |
| POST | `/api/v1/tags/:id/unfollow` | — | P1 | W D | |
| POST | `/api/v1/tags/:id/feature` | — | P1 | W D | |
| POST | `/api/v1/tags/:id/unfeature` | — | P1 | W D | |
| GET | `/api/v1/followed_tags` | — | P1 | W D | |
| GET | `/api/v1/featured_tags` | — | P2 | W D | |
| POST | `/api/v1/featured_tags` | — | P2 | W D | |
| DELETE | `/api/v1/featured_tags/:id` | — | P2 | W D | |
| GET | `/api/v1/featured_tags/suggestions` | — | P2 | W D | |
| GET | `/api/v1/endorsements` | — | P2 | W D | |

---

## 10. Polls / Announcements / Conversations

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/api/v1/polls/:id` | — | P1 | W D | |
| POST | `/api/v1/polls/:id/votes` | — | P1 | W D Q | |
| GET | `/api/v1/announcements` | — | P1 | W D | |
| POST | `/api/v1/announcements/:id/dismiss` | — | P1 | W D | |
| PUT | `/api/v1/announcements/:id/reactions/:id` | — | P1 | W D | お知らせリアクション |
| DELETE | `/api/v1/announcements/:id/reactions/:id` | — | P1 | W D | |
| GET | `/api/v1/conversations` | — | P1 | W D | DM 一覧 |
| DELETE | `/api/v1/conversations/:id` | — | P1 | W D | |
| POST | `/api/v1/conversations/:id/read` | — | P1 | W D | |
| POST | `/api/v1/conversations/:id/unread` | — | P1 | W D | |
| GET | `/api/v1/scheduled_statuses` | — | P2 | W D | |
| GET | `/api/v1/scheduled_statuses/:id` | — | P2 | W D | |
| PUT | `/api/v1/scheduled_statuses/:id` | — | P2 | W D | |
| DELETE | `/api/v1/scheduled_statuses/:id` | — | P2 | W D | |
| GET | `/api/v1/annual_reports` | — | P2 | W D | |
| GET | `/api/v1/annual_reports/:id` | — | P2 | W D | |
| POST | `/api/v1/annual_reports/:id/read` | — | P2 | W D | |
| POST | `/api/v1/annual_reports/:id/generate` | — | P2 | W D | |
| GET | `/api/v1/annual_reports/:id/state` | — | P2 | W D | |
| GET | `/api/v1/donation_campaigns` | — | P2 | W D | |

---

## 11. Apps / Push / Profile

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| POST | `/api/v1/apps` | ✅ | P0 | W D | 動的クライアント登録 |
| GET | `/api/v1/apps/verify_credentials` | ✅ | P0 | W D | |
| GET | `/api/v1/profile` | — | P0 | W D | WebUI 用プロフィール |
| PATCH | `/api/v1/profile` | — | P1 | W D | |
| DELETE | `/api/v1/profile/avatar` | — | P2 | W D R | |
| DELETE | `/api/v1/profile/header` | — | P2 | W D R | |
| POST/GET/PUT/DELETE | `/api/v1/push/subscription` | — | P2 | W D Q | Web Push。VAPID 必要 |
| POST/GET/PUT/DELETE | `/api/web/push_subscriptions` | — | P2 | W D Q | WebUI 用 |
| POST | `/api/web/settings` | — | P2 | W D | |
| GET | `/api/web/embeds/:id` | — | P2 | W D | |

**実装メモ**

- `POST /api/v1/apps` は `client_name`, `redirect_uris`, `scopes`, `website` を受け、`client_id` / `client_secret` を返す。secret はハッシュ保存。
- OAuth は Authorization Code + PKCE。`redirect_uri` は完全一致で検証する。
- Web Push は P2。無料枠で VAPID 署名と送信を行う場合、`web-push` 互換の WebCrypto 実装を使う。

---

## 12. Admin

管理 API は **MVP では実装しない**。`cf d1 query` / `cf d1 raw` と管理スクリプトで代替する。
どうしても必要な操作だけ、別 Worker の `/admin` にトークン保護で生やす（P2）。

| 領域 | 代表パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| アカウント | `/api/v1/admin/accounts` | — | P2 | W D | 一覧・停止・承認 |
| 通報 | `/api/v1/admin/reports` | — | P2 | W D | 通報対応 |
| ドメイン | `/api/v1/admin/domain_blocks` | — | P2 | W D | 連合ブロック |
| ドメイン許可 | `/api/v1/admin/domain_allows` | — | P2 | W D | |
| メールドメイン | `/api/v1/admin/email_domain_blocks` | — | P2 | W D | |
| IP | `/api/v1/admin/ip_blocks` | — | P2 | W D | |
| トレンド | `/api/v1/admin/trends/*` | — | P2 | W D | 承認・拒否 |
| 指標 | `/api/v1/admin/measures` | — | P2 | W D | |
| 次元 | `/api/v1/admin/dimensions` | — | P2 | W D | |
| リテンション | `/api/v1/admin/retention` | — | P2 | W D | |
| 正規メール | `/api/v1/admin/canonical_email_blocks` | — | P2 | W D | |
| タグ | `/api/v1/admin/tags` | — | P2 | W D | |
| v2 アカウント | `/api/v2/admin/accounts` | — | P2 | W D | |
| v2 サーバーチェック | `/api/v2/admin/server_checks` | — | P2 | W D | |

---

## 13. Web API / その他

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| POST | `/api/web/settings` | — | P2 | W D | WebUI 設定 |
| GET | `/api/web/embeds/:id` | — | P2 | W D | 埋め込み |
| POST/DELETE/PUT | `/api/web/push_subscriptions` | — | P2 | W D Q | |
| GET | `/api/v1/preferences` | — | P1 | W D | ユーザー設定 |
| GET | `/api/v1/custom_emojis` | — | P0 | W D | カスタム絵文字一覧 |
| GET | `/api/v1/blocks` | ✅ | P1 | W D | |
| GET | `/api/v1/mutes` | ✅ | P1 | W D | |
| GET | `/api/v1/favourites` | ✅ | P0 | W D | |
| GET | `/api/v1/bookmarks` | ✅ | P0 | W D | |
| POST | `/api/v1/reports` | — | P1 | W D Q | Flag |
| GET | `/api/v1/follow_requests` | — | P1 | W D | |
| POST | `/api/v1/follow_requests/:id/authorize` | — | P1 | W D Q | |
| POST | `/api/v1/follow_requests/:id/reject` | — | P1 | W D Q | |
| GET | `/api/v1/domain_blocks/preview` | — | P2 | W D | |
| GET/POST/DELETE | `/api/v1/domain_blocks` | — | P2 | W D | |
| POST | `/api/v1/emails/confirmations` | — | P2 | W D | メール基盤が必要 |
| GET | `/api/v1/emails/check_confirmation` | — | P2 | W D | |

---

## 14. ActivityPub ルート（Mastodon 側の実装）

Mastodon は Web と AP を同じ URL で兼ねる。本実装もそれに合わせる。
詳細は [`activitypub.md`](./activitypub.md) を参照。
実装列は、Hono の HTML ルートに加えて、Fedify の actor / object / inbox / collection の各 dispatcher で処理するルートも `✅` とする。

| メソッド | パス | 実装 | P | 層 | 備考 |
|---|---|---|---|---:|---|
| GET | `/users/:username` | ✅ | P0 | W D | Actor。`Accept` で HTML と AP を分ける |
| GET | `/users/:username/outbox` | ✅ | P0 | W D | |
| POST | `/users/:username/inbox` | ✅ | P0 | W D Q | |
| GET | `/users/:username/followers` | ✅ | P0 | W D | |
| GET | `/users/:username/following` | ✅ | P0 | W D | |
| GET | `/users/:username/collections/:id` | — | P1 | W D | featured など |
| GET | `/users/:username/followers_synchronization` | — | P2 | W D | Mastodon 拡張 |
| GET | `/users/:username/quote_authorizations/:id` | — | P1 | W D | |
| GET | `/users/:username/statuses/:id` | ✅ | P0 | W D | Object |
| GET | `/users/:username/statuses/:id/activity` | — | P1 | W D | |
| GET | `/users/:username/statuses/:id/replies` | — | P1 | W D | |
| GET | `/users/:username/statuses/:id/likes` | — | P1 | W D | |
| GET | `/users/:username/statuses/:id/shares` | — | P1 | W D | |
| POST | `/inbox` | ✅ | P0 | W D Q | Shared inbox |
| GET | `/actor` | — | P0 | W D | Instance actor |
| POST | `/actor/inbox` | — | P0 | W D Q | |
| GET | `/actor/outbox` | — | P0 | W D | |
| GET | `/contexts/:id` | — | P1 | W D | |
| GET | `/collections/:id` | — | P1 | W D | |

---

## 15. 実装しないもの（明示）

- Mastodon の完全な管理画面・Sidekiq 互換ジョブ・PgHero。
- 年次レポート、寄付キャンペーン、招待コード、メール配信基盤。
- 投稿の自動翻訳（外部 API 依存）。
- リンクカードのスクレイピング（SSRF と無料枠の都合）。
- 完全な全文検索（連合全体）。
- 動画トランスコード、画像リサイズ、ウイルススキャン。
- `/api/v1_alpha/*` などの実験 API。
