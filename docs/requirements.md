# milight 要件定義書

| 項目 | 内容 |
|---|---|
| ステータス | Draft v0.1 |
| 更新日 | 2026-12-06 |
| 対象 | Fedify + Hono による ActivityPub サーバー / Mastodon・Misskey 互換 API |
| 実行基盤 | Cloudflare Workers 無料枠を第一候補 |
| クライアント | 別実装の WebUI。本サーバーは API と連合用 |
| 運営形態 | 単独運営（数アカウントまで許容） |

関連文書:

- [ActivityPub エンドポイント・アクティビティ棚卸し](./inventory/activitypub.md)
- [Mastodon API エンドポイント棚卸し](./inventory/mastodon.md)
- [Misskey API エンドポイント棚卸し](./inventory/misskey.md)
- [D1 スキーマ管理](./design/db.md)
- [エラーハンドリング設計](./design/error.md)
- [テスト方針](./design/testing.md)
- [類似実装・先行事例の調査](./related-work.md)
- [Phase 0 実装メモ](./phase0.md)

---

## 1. 要約

Fedify + Hono を中核に、ActivityPub を正規プロトコルとして実装する。
Mastodon API と Misskey API は、同じ D1 データモデルの上に載る**互換ファサード**として提供する。
Mastodon / Misskey の完全互換は目指さず、主要クライアントで「日常操作が成立する」体験を目標とする。

Cloudflare 無料枠での実現性は **条件付き GO** とする。

- 単独運営、5 アカウント程度、フォロワー合計 200 程度、投稿 100 件/日、受信 2,000 アクティビティ/日までなら、設計次第で無料枠に収まる見込み。
- 最大のリスクは **Workers Free の CPU 10 ms/リクエスト**。Fedify の受信処理（JSON-LD + HTTP Signature + D1）がこれを超える場合は、Workers Paid（$5/月）を最低コストとして受け入れる。
- 類似実装の Kopje は Workers Paid を必須と明記している。本プロジェクトも、無料枠は開発・小規模検証の範囲で維持し、**本番運用は $5/月を現実的な基準**とする。
- 次点のリスクは **Queues Free の 10,000 operations/日**（約 3,300 メッセージ/日）。共有 Inbox への集約とフォロワー上限で運用する。
- Fedify 2.4.6 安定版には `WorkersD1KvStore` がない。Workers KV は 1,000 writes/日で連合には使えないため、**2.5.0-dev.2884 を pin する**。

## 2. 目的と非目的

### 2.1 目的

1. ActivityPub の S2S 連合が安定して動く、単独運営向けのサーバーを作る。
2. Mastodon 系クライアントと Misskey 系クライアントで、ログイン・タイムライン・投稿・リアクション・通知・メディア投稿ができる。
3. Cloudflare の無料枠でも成立する設計を維持し、必要な場合は Workers Paid（$5/月）まで許容する。
4. WebUI を別実装できるよう、API と認証を分離する。
5. 運用はスクリプトと最小限の管理 API に寄せ、フル管理画面を作らない。

### 2.2 非目的

- Mastodon / Misskey の完全 API 互換。
- 大規模インスタンス（数千ユーザー、数万フォロワー）。
- 連合全体の全文検索。
- 動画トランスコード、画像リサイズ、ウイルススキャン。
- フル機能の管理ダッシュボード。
- 公開登録、招待コード、メール配信基盤。
- ActivityPub C2S を主要クライアントプロトコルにすること。
- E2E 暗号化チャット、ゲーム、Misskey の全固有機能。

### 2.3 体験目標

| 体験 | 目標 |
|---|---|
| Mastodon クライアント | OAuth ログイン、ホーム/ローカル/タグ、投稿、返信、 favourite、boost、bookmark、通知、画像投稿、検索（ローカル） |
| Misskey クライアント | MiAuth ログイン、ホーム/ローカル/ハイブリッド、ノート作成、リアクション、リノート、引用、通知、Drive 基本 |
| 連合 | Mastodon / Misskey / Pleroma / GoToSocial と follow / post / reply / like / boost / delete が通る |
| 絵文字リアクション | Misskey 系から付けたリアクションが WebUI と Misskey API で見える。Mastodon API では独自フィールドで返す |
| 引用 | Mastodon 4.5 と Misskey の引用をおおむね相互運用できる（P1） |

## 3. 前提

- ドメインは 1 つ（例: `example.com`）。WebUI と API は同一オリジン配信を推奨。
- 公開登録はしない。管理者が CLI でユーザーを作る。
- ローカルユーザーは最大 5、実質 1〜2 を想定。
- 投稿はテキスト中心。メディアは画像中心で、動画は保存のみ。
- 可用性は Cloudflare の無料枠 SLA に依存する。99.9% は保証しない。
- Cloudflare の無料枠は変更されうる。数字は 2026-12 時点の公開情報であり、実装時に再確認する。
- Fedify は `2.5.0-dev.2884` を pin し、D1 KV を使う。安定版 2.4.6 には `WorkersD1KvStore` がない。

## 4. 用語

| 用語 | 意味 |
|---|---|
| AP | ActivityPub |
| S2S | サーバー間連合 |
| C2S | クライアント・サーバー間 ActivityPub |
| Actor | AP のアクター。本実装ではローカルユーザーまたはリモートユーザー |
| Object | Note / Question などの投稿オブジェクト |
| Activity | Create / Follow / Like などの行動 |
| Facade | Mastodon / Misskey API の互換層 |
| Fanout-on-read | タイムラインを読む時に follow 関係から組み立てる方式 |
| Fanout-on-write | 投稿時に各フォロワーのタイムラインへ書き込む方式 |
| Shared Inbox | 複数 Actor 宛の Activity をまとめて受ける `/inbox` |
| D1 KV | Fedify の `KvStore` を D1 で実装したもの |

## 5. 全体アーキテクチャ

### 5.1 レイヤ構成

実装上のディレクトリ構成、依存規則、ルーティング順は
[architecture.md](./architecture.md) にまとめている。

```
[Browser / Mastodon client / Misskey client / Fediverse server]
        │
        ├── 静的アセット (Workers Assets / R2 public)
        │     WebUI, host-meta, OAuth metadata, robots.txt, emoji, public media
        │
        └── Cloudflare Worker (Hono + Fedify)
              ├── /.well-known/*        WebFinger, NodeInfo, host-meta
              ├── /users/*, /inbox      ActivityPub S2S
              ├── /api/v1/*, /api/v2/*  Mastodon facade
              ├── /api/*                Misskey facade
              ├── /oauth/*, /miauth/*   認証
              ├── /media/*, /emoji/*    メディア
              └── /health, /admin/*     運用
                    │
        ┌───────────┼────────────┬─────────────┬──────────────┐
        │           │            │             │              │
       D1         Queues     Durable Object     R2            KV
    永続データ    連合配信     ストリーミング    メディア       キャッシュのみ
    Fedify KV    通知fanout   レート制限
```

### 5.2 デプロイ単位

**推奨: 1 Worker + 1 静的サイト。**

| 単位 | 内容 | 理由 |
|---|---|---|
| `server` Worker | Hono API、Fedify、Queue consumer、Cron、Streaming DO | 小規模では分けるほど無料枠の管理が複雑になる |
| `web` 静的アセット | WebUI の build 成果物 | Worker を起動せず配信。同一オリジンに置く |
| D1 | すべての永続データ | Fedify KV も同じ DB に置く |
| R2 | メディア、エクスポート、バックアップ | 公開/非公開を prefix で分ける |

Worker のコードサイズが無料枠の上限に近づいた場合、または CPU を分離したい場合に以下へ分割する。

- `api` Worker: Mastodon / Misskey facade、OAuth
- `federation` Worker: AP、WebFinger、NodeInfo、Inbox/Outbox
- `consumer` Worker: Queue consumer
- `streaming` Worker: Durable Object

分割しても無料枠のリクエスト数はアカウント単位で共有されるため、無料枠が増えるわけではない。

### 5.3 リクエストフロー

#### 通常の API

```
Client
  → Worker (Hono)
    → 認証 (Bearer / i / session)
    → レート制限 (DO or D1)
    → Service 層
    → D1 / R2
    → Serializer (Mastodon / Misskey)
  ← JSON
```

#### 連合の受信

```
Remote server
  → POST /users/:username/inbox or /inbox
    → Fedify: Content-Type / Digest / HTTP Signature 検証
    → 冪等チェック (activities.uri UNIQUE)
    → ドメインブロック / 停止確認
    → 宛先確認 (to / cc)
    → Activity ハンドラ
       → D1 batch (post / follow / reaction / notification)
       → Queue (通知 fanout, 追加取得)
       → DO (WebSocket push)
  ← 202 Accepted
```

#### 連合の送信

```
Local action (post / like / follow / ...)
  → D1 に Activity を保存
  → 宛先解決 (followers, mentions, shared inbox)
  → inbox URL で dedupe
  → Queue に 1 inbox = 1 message
  → Queue consumer
    → Fedify: HTTP Signature 付き POST
    → 成功: deliveries 更新
    → 失敗: 指数バックオフで再試行
```

### 5.4 なぜ fanout-on-read か

無料枠では **D1 の書き込み 100,000 rows/日** が最も制約になる。
fanout-on-write は 1 投稿 × フォロワー数 × タイムライン行の書き込みが発生し、200 フォロワー × 50 投稿/日で 10,000 行/日を超える。
fanout-on-read なら投稿 1 行 + 付随データだけで済み、読み取りは 5,000,000 rows/日まで使える。
単独〜小規模インスタンスでは読み取りクエリのコストより書き込みの節約が効くため、**fanout-on-read を正式採用**する。

### 5.5 なぜ shared inbox を優先するか

Queues Free は 10,000 operations/日 ≒ 3,300 メッセージ/日。
1 フォロワー = 1 メッセージではなく、**1 ドメインの shared inbox = 1 メッセージ** に集約する。
これにより、フォロワー数ではなく「フォロワーがいるドメイン数」で Queue 消費が決まる。

### 5.6 先行事例から確定した方針

類似実装の調査結果は [類似実装・先行事例の調査](./related-work.md) にまとめた。本設計に直結する判断は次の通り。

- **D1 を主ストア、DO をストリーミング / レート制限に限定**する。Kopje の単一 DO SQLite は「1〜10 人・独自連合実装」だから成立しており、Fedify + 読み取り中心の本プロジェクトには D1 が合う。D1 書き込みが 70% を超えたら再検討する。
- **Workers KV を Fedify ストアに使わない**。`WorkersD1KvStore` を vendor するか、2.5.0-dev を pin する。
- **配信キューはドアベル方式**。`deliveries` に貯め、Queue にはトリガーだけを送り、consumer がまとめて送る。DLQ と Cron フォールバックを置く。
- **Mastodon API を P0 の中心、Misskey は AP 拡張 + サブセット**。Hollo が Mastodon API のみで単独ユーザー向けとして成立している。
- **Cloudflare Images は使わない**。R2 + クライアント側縮小で無料枠を守る。
- **本番は Workers Paid $5/月を現実的な基準**にする。無料枠は開発・小規模検証の範囲で維持し、CPU ベンチマークで判断する。

## 6. 機能要件

### 6.1 ActivityPub 連合（P0）

- WebFinger で `acct:user@domain` を解決できる。
- Actor は `Person`、インスタンス Actor は `Service`。
- `inbox` / `outbox` / `followers` / `following` / `liked` / `featured` を返す。
- 投稿は `Note`、投票は `Question`、削除は `Tombstone`。
- `Create` / `Update` / `Delete` / `Follow` / `Accept` / `Reject` / `Undo` / `Like` / `Announce` を送受信できる。
- `EmojiReact` / `QuoteRequest` / `QuoteAuthorization` / `Block` / `Flag` / `Move` / `Add` / `Remove` は P1/P2。
- HTTP Signature（draft-cavage）を検証・生成できる。RFC 9421 も受信できる。
- Shared Inbox `/inbox` を実装する。
- Authorized Fetch を設定で有効化できる。
- NodeInfo 2.0 と 2.1 を返す。
- `/.well-known/host-meta` を返す。

詳細は [activitypub.md](./inventory/activitypub.md)。

### 6.2 Mastodon 互換 API（P0/P1）

P0 の範囲:

- OAuth: `POST /oauth/token`, `GET/POST /oauth/authorize`, `POST /oauth/revoke`, `GET/POST /oauth/userinfo`
- App: `POST /api/v1/apps`
- Instance: `GET /api/v1/instance`, `GET /api/v2/instance`
- Account: `verify_credentials`, `:id`, `lookup`, `statuses`, `followers`, `following`, `relationships`, `follow`, `unfollow`
- Status: create/show/update/delete, context, favourite/unfavourite, reblog/unreblog, bookmark/unbookmark
- Timeline: home, public, tag
- Notification: index, unread_count, clear, dismiss
- Media: `POST /api/v1/media`, show/update/delete
- Search: `GET /api/v2/search`（ローカル + 既知リモート）
- Marker: `GET/POST /api/v1/markers`
- Custom emoji: `GET /api/v1/custom_emojis`
- Favourites / bookmarks / blocks / mutes の一覧

P1 の範囲:

- Lists、Filters、Follow requests、Announcements、Trends、Polls、Conversations、Streaming、Quotes、Scheduled statuses の一部。
- `/api/v2/notifications` のグループ化。

詳細は [mastodon.md](./inventory/mastodon.md)。

### 6.3 Misskey 互換 API（P0/P1）

ルーティングは `/api/v1/*` と `/api/v2/*` を Mastodon として先に評価し、`/api/*` の残りを Misskey とする。
`/api/v1/streaming` は Mastodon、`/api/miauth/*` は MiAuth として扱う。

P0 の範囲:

- `meta`, `stats`, `server-info`, `ping`, `endpoints`
- MiAuth: `GET /miauth/:session`, `POST /api/miauth/:session/check`
- `i`, `i/update`, `i/notifications`, `i/favorites`
- `notes`, `notes/create`, `notes/show`, `notes/delete`, `notes/timeline`, `notes/local-timeline`, `notes/hybrid-timeline`, `notes/global-timeline`, `notes/mentions`, `notes/replies`, `notes/children`, `notes/conversation`, `notes/reactions`, `notes/reactions/create`, `notes/reactions/delete`, `notes/favorites/create`, `notes/favorites/delete`, `notes/renotes`, `notes/unrenote`
- `users`, `users/show`, `users/notes`, `users/followers`, `users/following`, `users/relation`, `users/reactions`
- `following/create`, `following/delete`, `following/list`
- `notifications`, `notifications/mark-all-as-read`, `notifications/flush`
- `hashtags/trend`, `hashtags/search`, `hashtags/show`, `hashtags/list`
- `emojis`, `emoji`
- `announcements`, `announcements/show`
- `ap/get`, `ap/show`
- Drive 基本: `drive`, `drive/files`, `drive/files/create`, `drive/files/show`, `drive/files/delete`, `drive/stream`
- `GET /streaming`（WebSocket）

P1 の範囲:

- Follow requests、Polls、Search、Featured、Thread mute、Lists、Filters、Blocking/Mute、Drive folders、Federation 情報、Roles、Charts、Announcements の既読。
- `GET /api/v1/streaming`（Mastodon 互換 WebSocket）。

詳細は [misskey.md](./inventory/misskey.md)。

### 6.4 認証

| 方式 | 用途 | 保存 |
|---|---|---|
| OAuth 2.0 Authorization Code + PKCE | Mastodon クライアント、WebUI | `OAUTH_KV`（`apps` は表示情報のみ） |
| MiAuth | Misskey クライアント | `miauth_sessions`, `tokens` |
| Personal Access Token | CLI、スクリプト | `tokens` |
| 管理者セッション | 管理スクリプト | `tokens`（短命・`admin:*` スコープ） |

要件:

- トークンは 32 bytes の乱数。OAuth トークンは `OAUTH_KV`、MiAuth トークンは
  D1 に SHA-256 ハッシュのみ保存する。
- トークンの先頭 8 文字を `token_prefix` として保存し、検索に使う。
- スコープ: `read`, `write`, `follow`, `push`, `admin:read`, `admin:write`。
- `redirect_uri` は完全一致。PKCE は必須で `S256` のみ。
- アクセストークンの有効期限は実質無期限（Mastodon 互換）。OAuth は 10 年
  TTL、MiAuth は無期限で、最終使用日時を記録する。
- MiAuth セッションは 10 分で失効。`check` は 1 回だけトークンを返す。
- ブラウザのログインはパスキー（WebAuthn）のみ。パスワードは保存しない。
  ディスカバラブルクレデンシャルと必須のユーザー検証を使う。
- アカウントはパスキー登録と同時に作られる。登録の公開/閉鎖は `OPEN_REGISTRATIONS` で切り替える。
- パスキーの登録は `/login` の登録ページと `/login/register/*` で行う。
  メールによるリカバリは提供しない。
- ログアウトはトークン失効。全端末ログアウトは `i/revoke-token` 相当。

### 6.5 投稿とタイムライン

- 投稿文字数は 5,000 文字（設定可能）。Mastodon 互換のため `max_characters` を返す。
- 可視性: `public`, `unlisted`, `followers`, `direct`。
- 返信、引用、メンション、ハッシュタグ、カスタム絵文字を扱う。
- 投稿編集は `Update` を送る。編集履歴は P1。
- 削除は論理削除 + `Delete` + `Tombstone`。メディアは参照カウントで GC。
- タイムライン:
  - Home: フォロー中の投稿 + 自分。
  - Local: ローカルの public。
  - Hybrid: ローカル + フォロー中（Misskey）。
  - Global: 既知の public。
  - Tag: ハッシュタグ。
  - List: リスト。
- ページネーションは ULID の keyset。`max_id` / `since_id` / `min_id` / `untilId` / `sinceId` を相互変換する。
- タイムラインの N+1 を避けるため、Actor / Media / Count をバッチ取得する。

### 6.6 リアクション

- 内部モデルは `reactions`（`post_id`, `actor_id`, `name`, `uri`）。
- Unicode 絵文字と `:shortcode:` の両方。
- Misskey API では `notes/reactions` で集計、`notes/reactions/create` / `delete` で操作。
- AP では `EmojiReact` を送受信する。
- Mastodon API では status reaction が標準にないため、`reactions` 独自フィールドを返す。Mastodon クライアントは無視する。
- 送信先が Mastodon の場合は `EmojiReact` を送らない（誤解を避ける）。
- リアクション数は `reactions` の `GROUP BY` で取得。投稿ごとのカウンタは持たない。

### 6.7 メディア

- アップロードは `POST /api/v1/media` と `drive/files/create`。
- R2 に原本を保存。D1 にメタデータ。
- 画像は最大 5 MB、動画は最大 20 MB、音声は最大 10 MB。
- サーバー側でリサイズ・トランスコードをしない。WebUI がアップロード前に縮小する。
- サムネイルはクライアント生成、または原本 URL を返す。
- `blurhash` はクライアントが生成して送る。なければ null。
- 公開メディアは `media.example.com` の R2 カスタムドメインで配信。非公開（DM）は Worker 経由の署名付き URL。
- SVG は拒否。HTML を含むファイルは拒否。
- MIME / 拡張子 / マジックバイトを検証する。
- ウイルススキャンはしない。信頼できないファイルは公開しない運用も選べる。

### 6.8 検索

- D1 FTS5 を使う（利用不可の場合は `LIKE` フォールバック）。
- 対象: ローカル投稿、既知のリモート投稿、アカウント、ハッシュタグ。
- 連合全体の検索はしない。
- `resolve=true` は WebFinger / AP fetch を試みる。SSRF 対策とレート制限を必須とする。
- 検索結果のスニペットは HTML をサニタイズする。

### 6.9 通知

- 種別: `mention`, `reply`, `quote`, `favourite`, `reblog`, `follow`, `follow_request`, `poll`, `reaction`, `update`, `admin.report`。
- 通知は D1 に保存し、WebSocket で push する。
- 未読管理は **marker 方式**。`users.notifications_read_at` を持ち、`mark-all-as-read` は 1 行更新で済ませる。
- 個別 dismiss は `dismissed_at` を立てる。
- グループ化は `group_key = type:target_id`。
- Web Push は P2。

### 6.10 ストリーミング

- `GET /streaming`（Misskey）と `GET /api/v1/streaming`（Mastodon）を WebSocket で提供。
- Durable Object の `StreamingHub` が接続を管理。
- チャンネル: `homeTimeline`, `localTimeline`, `hybridTimeline`, `globalTimeline`, `user`, `note`, `notifications`, `hashtag`, `list`, `public`, `public:local`, `user:notification`。
- 認証はクエリ/初回メッセージのトークン。
- WebSocket Hibernation API を使い、アイドル接続の duration 課金を避ける。
- SSE は P2。Mastodon の SSE のみのクライアントは制限される。
- 同時接続は 20 を上限とする。

### 6.11 管理・運用

- フル管理画面は作らない。
- CLI:
  - `user:create`, `user:delete`, `user:grant-admin`
  - `domain:block`, `domain:unblock`, `domain:list`
  - `media:prune`, `fts:rebuild`, `delivery:retry`, `backup:export`
- 最小限の HTTP 管理:
  - `GET /health`（D1 / Queue / R2 / migrations）
  - `GET /admin/status`（管理者トークン）
  - `POST /admin/reload`（設定キャッシュ）
- 監査ログ: `audit_log` に操作・実行者・IP・日時。
- 管理 API は P2。MVP は CLI のみ。

### 6.12 WebUI 向け API

- WebUI は同一オリジンの静的アセットとして配信する（推奨）。
- API は Bearer トークンで認証する。Cookie は使わない。
- 同一オリジンなら CORS は不要。別オリジンの場合は許可オリジンを設定する。
- WebUI 用に以下を追加で提供する:
  - `GET /api/v1/profile`（自分）
  - `GET /api/v1/preferences`
  - `GET /api/v1/custom_emojis`
  - `GET /api/v1/markers`
- リアクションは Mastodon 拡張 `reactions` フィールドで返す。

## 7. データモデル

### 7.1 方針

- ID は ULID（26 文字、辞書順 = 時系列）。Mastodon / Misskey には文字列として返す。
- 日時は ISO 8601 UTC 文字列で保存する（SQLite の TEXT）。
- JSON は必要な箇所だけ `TEXT` に保存し、検索・更新する項目は列に出す。
- 論理削除を基本とし、`deleted_at` で除外する。
- 外部キーは `ON DELETE CASCADE` を基本。ただし監査・連合の都合で残すものは `SET NULL`。
- すべてのクエリは prepared statement。複数文の原子性が必要な箇所は D1 の `batch()`（単一トランザクション）を使う。

### 7.2 主要テーブル

| テーブル | 目的 | 主な列 |
|---|---|---|
| `users` | ローカルアカウント | `id`, `username`, `email`, `display_name`, `bio`, `avatar_media_id`, `header_media_id`, `is_admin`, `is_suspended`, `notifications_read_at`, `created_at` |
| `webauthn_credentials` | パスキー | `id`, `user_id`, `credential_id`, `public_key`, `counter`, `transports`, `device_type`, `backed_up`, `name`, `created_at`, `last_used_at` |
| `webauthn_challenges` | 登録・認証チャレンジ | `id`, `challenge`, `user_id`, `kind`, `username`, `return_to`, `expires_at`, `created_at` |
| `actors` | AP Actor（ローカル/リモート） | `id`, `user_id`, `type`, `preferred_username`, `domain`, `uri`, `inbox_url`, `shared_inbox_url`, `followers_url`, `following_url`, `public_key_id`, `public_key_pem`, `raw_json`, `fetched_at` |
| `actor_keys` | 署名鍵 | `id`, `actor_id`, `private_key_pem`, `public_key_pem`, `algorithm`, `created_at`, `expires_at` |
| `posts` | 投稿 | `id`, `actor_id`, `uri`, `url`, `type`, `content_html`, `content_source`, `summary`, `sensitive`, `visibility`, `language`, `published_at`, `edited_at`, `deleted_at`, `in_reply_to_id`, `quote_of_id`, `poll_json`, `raw_json` |
| `post_edits` | 編集履歴（P1） | `id`, `post_id`, `content_html`, `created_at` |
| `activities` | 送受信した AP Activity | `id`, `uri`, `actor_id`, `type`, `object_uri`, `target_uri`, `direction`, `raw_json`, `received_at`, `status` |
| `follows` | フォロー関係 | `id`, `follower_id`, `followee_id`, `state`, `uri`, `created_at`, `accepted_at` |
| `reactions` | 絵文字リアクション | `id`, `post_id`, `actor_id`, `name`, `uri`, `created_at` |
| `favourites` | Like / favourite | `id`, `post_id`, `actor_id`, `uri`, `created_at` |
| `announces` | Announce / boost | `id`, `post_id`, `actor_id`, `uri`, `created_at` |
| `bookmarks` | ブックマーク | `id`, `user_id`, `post_id`, `created_at` |
| `notifications` | 通知 | `id`, `user_id`, `type`, `actor_id`, `post_id`, `activity_id`, `group_key`, `read_at`, `dismissed_at`, `created_at` |
| `media` | メディアメタデータ | `id`, `user_id`, `post_id`, `storage_key`, `url`, `preview_url`, `mime`, `size`, `width`, `height`, `blurhash`, `description`, `is_public`, `created_at` |
| `emojis` | カスタム絵文字 | `id`, `shortcode`, `domain`, `url`, `category`, `visible_in_picker`, `created_at` |
| `hashtags` | ハッシュタグ | `id`, `name`, `domain`, `created_at` |
| `post_hashtags` | 投稿とタグ | `post_id`, `hashtag_id` |
| `mentions` | メンション | `post_id`, `actor_id` |
| `apps` | OAuth クライアントの表示情報（認可の正本は `OAUTH_KV`） | `id`, `client_id`, `client_secret_hash`, `name`, `redirect_uris`, `scopes`, `website` |
| `tokens` | Misskey アクセストークン | `id`, `user_id`, `token_prefix`, `token_hash`, `scopes`, `created_at`, `last_used_at` |
| `miauth_sessions` | MiAuth | `id`, `app_name`, `callback`, `permissions`, `user_id`, `approved_at`, `expires_at` |
| `lists` | リスト | `id`, `user_id`, `title`, `replies_policy`, `exclusive` |
| `list_members` | リストメンバー | `list_id`, `actor_id` |
| `filters` | フィルタ | `id`, `user_id`, `phrase`, `context`, `action`, `expires_at` |
| `markers` | 既読位置 | `user_id`, `timeline`, `last_read_id`, `updated_at` |
| `instances` | 連合先 | `domain`, `software`, `version`, `nodeinfo_json`, `last_fetched_at`, `blocked`, `silenced` |
| `domain_blocks` | ドメインブロック | `domain`, `severity`, `reason`, `created_at` |
| `deliveries` | 送信キュー | `id`, `activity_id`, `inbox_url`, `status`, `attempts`, `next_attempt_at`, `last_error` |
| `jobs` | 汎用ジョブ | `id`, `type`, `payload`, `run_at`, `attempts`, `status`, `last_error` |
| `fedify_kv` | Fedify KV | `key`, `value`, `expires_at` |
| `audit_log` | 監査 | `id`, `actor_id`, `action`, `target`, `ip`, `created_at` |

### 7.3 主要インデックス

```sql
CREATE INDEX idx_posts_actor_published ON posts(actor_id, published_at DESC);
CREATE INDEX idx_posts_public_published ON posts(visibility, published_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_posts_reply ON posts(in_reply_to_id);
CREATE INDEX idx_follows_follower ON follows(follower_id, state);
CREATE INDEX idx_follows_followee ON follows(followee_id, state);
CREATE INDEX idx_reactions_post ON reactions(post_id);
CREATE UNIQUE INDEX idx_reactions_unique ON reactions(post_id, actor_id, name);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX idx_media_user ON media(user_id, created_at DESC);
CREATE INDEX idx_deliveries_status ON deliveries(status, next_attempt_at);
```

### 7.4 集計値の扱い

- `favourites_count` / `reblogs_count` / `replies_count` は**カウンタ列を持たない**。
- タイムラインでは投稿 ID 群に対して `GROUP BY` で一括取得する。
- 単一投稿では `COUNT` を実行する。
- フォロワー数・フォロー数は `follows` の `COUNT`。頻繁に呼ばれるなら Actor にキャッシュ列を持つ（P1）。

### 7.5 保持期間

| データ | 保持 |
|---|---|
| ローカル投稿 | 無期限（ユーザー削除まで） |
| リモート投稿 | 90 日（設定可能）。フォロー中・返信・引用は延長 |
| リモートメディアキャッシュ | 30 日 |
| 通知 | 180 日 |
| Activity | 90 日（監査・再送用） |
| Queue | 24 時間（Cloudflare の上限） |
| ログ | 7 日 |
| バックアップ | 30 日 |

Cron で期限切れを削除する。削除はバッチで行い、1 回の実行で書き込み上限を超えないようにする。

## 8. 無料枠の予算

### 8.1 上限（2026-12 時点の公開情報）

| サービス | 無料枠 | 本実装での扱い |
|---|---|---|
| Workers | 100,000 requests/日、10 ms CPU/request、128 MB、50 subrequests、6 同時接続、5 cron triggers | API + 連合 + Queue consumer + Cron |
| Workers Static Assets | 20,000 files、25 MiB/file | WebUI、host-meta、OAuth metadata |
| D1 | 5M rows read/日、100k rows written/日、500 MB/DB、5 GB/account、10 DB、50 queries/invocation | すべての永続データ + Fedify KV |
| Queues | 10,000 operations/日（約 3,300 messages/日）、24h retention | 連合配信、通知 fanout |
| Durable Objects | 100k requests/日、13,000 GB-s/日、5M rows read/日、100k rows written/日、5 GB | ストリーミング、レート制限 |
| R2 | 10 GB-month、1M Class A/月、10M Class B/月、egress 無料 | メディア、エクスポート |
| KV | 100k reads/日、1k writes/日、1 GB | **Fedify KV には使わない**。低書き込みキャッシュのみ |

> 無料枠は予告なく変更される。実装時に Cloudflare の最新ドキュメントを確認し、この表を更新する。

### 8.2 シナリオ

#### A. 個人インスタンス（目標）

- ローカル 1 ユーザー、フォロワー 50、投稿 10/日、受信 100/日、API 3,000/日、ストリーミング 2 接続 × 2h。

| 資源 | 見積り | 上限比 |
|---|---:|---:|
| Workers requests | 3,000 API + 100 inbox + 600 queue = 3,700 | 3.7% |
| Queue messages | 10 投稿 × 50 フォロワー（共有 Inbox で 20 ドメインに集約と仮定） = 200 + 100 = 300 | 9% |
| D1 writes | 10 投稿 × 10 + 100 inbox × 3 = 400 | 0.4% |
| D1 reads | 3,000 API × 30 rows = 90,000 | 1.8% |
| DO GB-s | 2 接続 × 2h × 0.125 GB × 3,600 = 1,800 | 14% |
| R2 storage | 10 media/日 × 1 MB = 300 MB/月 | 3% |

**判定: 余裕あり。CPU のみ要検証。**

#### B. 小規模コミュニティ（上限目標）

- ローカル 5 ユーザー、フォロワー合計 200、投稿 50/日、受信 1,000/日、API 20,000/日、ストリーミング 10 接続 × 3h。

| 資源 | 見積り | 上限比 |
|---|---:|---:|
| Workers requests | 20,000 API + 1,000 inbox + 3,000 queue = 24,000 | 24% |
| Queue messages | 50 投稿 × 40 ドメイン = 2,000 + 1,000 = 3,000 | 90% |
| D1 writes | 50 × 10 + 1,000 × 3 = 3,500 | 3.5% |
| D1 reads | 20,000 × 30 = 600,000 | 12% |
| DO GB-s | 10 × 3h × 0.125 × 3,600 = 13,500 | 104% |
| R2 storage | 50 media/日 × 1 MB = 1.5 GB/月 | 15% |

**判定: 条件付き。Queue が 90% と危険。DO は Hibernation 前提で実質大幅に減る。**
**フォロワー 200 / 投稿 50/日 / 受信 1,000/日を超える場合は、Workers Paid + Queues Paid を検討する。**

#### C. 中規模（無料枠では不可）

- 50 ユーザー、フォロワー 2,000、投稿 300/日、受信 10,000/日、API 200,000/日。

| 資源 | 見積り | 判定 |
|---|---:|---|
| Workers requests | 200,000+ | 上限超過 |
| Queue messages | 12,000 + 10,000 = 22,000 | 上限の 6.6 倍 |
| D1 writes | 32,400 | 範囲内 |
| D1 reads | 6,000,000 | 上限超過 |

**判定: 無料枠では不可。Workers Paid + Queues Paid + D1 監視が必須。**

### 8.3 ガードレール

無料枠を守るため、以下を設定値として持つ。

| 設定 | 初期値 |
|---|---|
| `MAX_LOCAL_USERS` | 5 |
| `MAX_TOTAL_FOLLOWERS` | 200 |
| `MAX_POSTS_PER_DAY` | 100 |
| `MAX_INBOUND_ACTIVITIES_PER_DAY` | 2,000 |
| `MAX_QUEUE_MESSAGES_PER_DAY` | 3,000 |
| `MAX_MEDIA_BYTES_PER_DAY` | 100 MB |
| `MAX_STREAM_CONNECTIONS` | 20 |
| `MAX_UPLOAD_BYTES_IMAGE` | 5 MB |
| `MAX_UPLOAD_BYTES_VIDEO` | 20 MB |
| `MAX_UPLOAD_BYTES_AUDIO` | 10 MB |
| `RETENTION_REMOTE_POST_DAYS` | 90 |
| `RETENTION_REMOTE_MEDIA_DAYS` | 30 |

上限の 70% でログ警告、90% で新規連合配信を抑制する（受信は継続）。

### 8.4 CPU 10 ms の検証計画

1. Mastodon / Misskey / Pleroma の実 Activity を 100 件用意する。
2. `cf dev` または staging で `cf observability tail` の `cpuTime` を収集する。
3. p50 / p95 / p99 を出す。
4. 目標: inbox の p95 が 8 ms 以下。
5. 超えた場合:
   - Workers Paid（$5/月）へ移行する（第一候補）。
   - JSON-LD の context を事前展開し、リモート context 取得をなくす。
   - 受信を「署名検証 + 生データ保存 + Queue」に分割し、重い処理を consumer に移す（それでも 10 ms 制限は同じ）。
   - 署名検証だけを行う軽量 Worker に分離する。
   - 外部の常時起動サービスへオフロードする（最終手段。無料枠の前提が崩れる）。

**決定**: 無料枠を第一候補とするが、CPU が超えた場合は $5/月の Workers Paid を許容する。これを「無料枠の失敗」ではなく「最小運用コスト」と位置づける。

## 9. 非機能要件

### 9.1 性能

| 項目 | 目標 |
|---|---|
| API p95 | 300 ms 以下（ネットワーク除く） |
| タイムライン p95 | 200 ms 以下（50 件） |
| Inbox p95 | 500 ms 以下、CPU p95 8 ms 以下 |
| メディア配信 | R2 から直接、TTL 1 年 |
| 同時ストリーミング | 20 接続 |
| コールドスタート | 500 ms 以下 |

### 9.2 可用性・復旧

- 目標稼働率: 99.5%（無料枠の範囲でベストエフォート）。
- RPO: 24 時間。RTO: 4 時間。
- D1 のバックアップを毎日 R2 にエクスポートする（GitHub Actions または `cf d1 raw` / Time Travel）。
- リストア手順を四半期に 1 回テストする。
- D1 の Time Travel が使える場合は併用する。
- Queue の 24 時間を超えた未達は `deliveries` から Cron で再送する。

### 9.3 セキュリティ

- HTTPS 必須。HSTS。
- CSP、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`。
- HTML サニタイズ（`content` / `summary` / `display_name` / `bio`）。
- SSRF 対策: プライベート IP、localhost、`169.254.169.254`、`file:`、`gopher:` を拒否。HTTPS のみ。リダイレクト 3 回まで。
- HTTP Signature 検証。Digest 検証。時刻ずれ ±1h。
- トークンはハッシュ保存。ログに出さない。
- 秘密鍵は AES-GCM で暗号化し、マスターキーは Worker Secret に置く。
- レート制限: 認証 10/min、書き込み 30/min、読み取り 300/min、メディア 10/min、WebFinger 60/min。
- 管理 API は別トークン + IP 制限（可能なら Cloudflare Access）。
- CORS は同一オリジンなら無効。別オリジンなら許可リスト。
- 依存関係の脆弱性スキャン（`bun audit` / Dependabot）。
- Cloudflare WAF / Bot Fight が AP の `application/activity+json` をブロックしないよう、除外ルールを設定する。
- メディアは MIME / マジックバイト検証。SVG 禁止。`Content-Disposition: attachment` を適切に。
- 通報（Flag）とドメインブロックを用意する。

### 9.4 プライバシー

- アクセス解析・トラッキングを入れない。
- ログは 7 日で削除。IP は監査ログのみ。
- アカウント削除は投稿・メディア・フォロー・通知・トークンを削除し、AP の `Delete` を送る。
- リモートメディアのキャッシュは TTL 付き。ホットリンクを避ける場合は R2 経由。
- データエクスポート（`i/export-*`）は本人のみ。

### 9.5 監視

- 構造化 JSON ログ（`request_id`, `path`, `status`, `duration_ms`, `cpu_ms`, `user_id`, `activity_type`）。
- `cf observability tail` で一時確認。常時は Workers Logs（無料枠の範囲）。
- `/health` で D1 / Queue / R2 / migration の状態を返す。
- Cron で 5 分ごとに heartbeat を D1 に書き、外部 uptime 監視から `/health` を叩く。
- アラート: Queue 滞留、D1 書き込み 70%、5xx 率 1%、連合配信失敗 10 件/時。
- 通知先は Discord / Slack Webhook（無料）。

### 9.6 コスト

- 目標: $0/月（開発・小規模検証）。本番連合の推奨は Workers Paid $5/月。
- 許容: Workers Paid $5/月（CPU またはリクエスト超過時）。
- 許容しない: 常時起動 VM、マネージド DB、画像変換 SaaS、全文検索 SaaS。
- コスト監視: Cloudflare ダッシュボードの無料枠使用率を週次で確認。

## 10. 実装フェーズ

エンドポイント単位の詳細な計画と現在地は [roadmap.md](./roadmap.md) を参照。
以下の Phase は要件レベルの大きな区切りとして残す。

### Phase 0: 基盤（完了）

- [x] Hono + Fedify の Worker 雛形。
- [x] `cf` + `cloudflare.config.ts`、D1 / Queue バインディング（R2 / DO は Phase 2 以降）。
- [x] Vite+ (`vp`) / `tsrs` のツールチェーン。
- [x] D1 マイグレーション（`users`、`actor_keys`、Fedify KV）。
- [x] `/.well-known/host-meta`、WebFinger、NodeInfo 2.0/2.1。
- [x] Actor dispatcher、RSA + Ed25519 鍵生成、AES-GCM 暗号化保存、`/users/:username`。
  鍵は登録クライアントが生成し、サーバーは検証・暗号化だけを行う。
- [x] `/health`。
- [x] アカウント作成を兼ねたパスキー登録（公開/閉鎖は設定で切替。管理 CLI の代わり）。
- [x] Queue handler の配線（`processMessage` → `processQueuedTask`）。

**完了条件**: リモートから WebFinger で Actor を解決でき、NodeInfo が valid。

2026-12-07 にローカル環境で確認済み。手順と確認結果は [Phase 0 実装メモ](./phase0.md) を参照。
Queue の実配信テストは送信系を実装する Phase 2 で行う。

### Phase 1: ローカル投稿と Mastodon 互換（2〜3 週間）

- 投稿作成・削除・タイムライン（home/local/tag）。
- Follow / Accept / Reject / Undo。
- OAuth、`/api/v1/apps`、`verify_credentials`。
- Mastodon の Status / Account / Timeline / Notification / Media の P0。
- Misskey の MiAuth、`i`、`notes/create`、タイムライン、リアクションの P0。
- WebUI がなくても curl / クライアントで確認できる状態。

**完了条件**: Tusky または Elk でログインし、投稿・favourite・boost・通知が見える。Misskey クライアントで MiAuth ログインし、投稿・リアクションができる。

### Phase 2: 連合と体験（2〜3 週間）

- Inbox / Shared Inbox の全 P0 Activity。
- 送信 Queue、再試行、`deliveries`。
- リモート Actor / Object の取得とキャッシュ。
- メディアアップロード（R2）。
- 通知、検索（FTS5）、ストリーミング（DO）。
- 絵文字リアクションの連合。
- 引用（P1）。
- レート制限。

**完了条件**: Mastodon / Misskey の実アカウントと相互 follow / post / reply / like / boost / delete が通る。リアクションが Misskey と WebUI で見える。

### Phase 3: 運用と拡張（2〜3 週間）

- Lists、Filters、Follow requests、Polls、Announcements、Conversations。
- ドメインブロック、通報、監査ログ。
- バックアップ、Cron、保持期間、メディア GC。
- 管理 CLI の完成。
- 負荷試験（シナリオ A/B）。
- CPU ベンチマークと Paid 移行判断。

**完了条件**: 7 日間の soak test で無料枠内。バックアップから復元できる。

### Phase 4: 任意

- Quote posts の相互運用改善。
- Misskey の Clips / Antennas / Channels / Pages / Flash / Gallery。
- Web Push、SSE、翻訳、OAuth の細かい互換。
- 管理 UI。

## 11. リスクと対策

| # | リスク | 影響 | 確率 | 対策 | トリガー |
|---|---|---|---|---|---|
| R1 | Workers Free の CPU 10 ms を Fedify が超える | 高 | 高 | ベンチマーク、JSON-LD 最適化、$5 Paid（Kopje も Free では不足と明記） | inbox p95 > 8 ms |
| R2 | Fedify 2.4.6 に D1 KV がない | 高 | 確実 | 2.5.0-dev.2884 を pin（実施済み）、安定版が出たら更新 | 実装開始時 |
| R3 | Queues Free 3,300 messages/日を超える | 高 | 中 | shared inbox 集約、フォロワー上限、Cron フォールバック | Queue 70% |
| R4 | D1 100k writes/日を超える | 中 | 中 | fanout-on-read、marker、保持期間、バッチ | D1 70% |
| R5 | DO の duration 課金で 13k GB-s/日を超える | 高 | 中 | WebSocket Hibernation、接続上限、SSE を P2 | DO 70% |
| R6 | R2 10 GB を超える | 中 | 低 | アップロード上限、保持期間、クライアント縮小 | R2 70% |
| R7 | Mastodon / Misskey クライアントの互換不足 | 高 | 高 | 実クライアントで契約テスト、P0 を絞る、501 を返す | 主要操作が失敗 |
| R8 | Mastodon に status reaction がない | 低 | 確実 | 独自 `reactions` フィールド、WebUI/Misskey で表示 | — |
| R9 | Cloudflare WAF が AP をブロック | 高 | 中 | `application/activity+json` の除外、テスト | 連合が 403 |
| R10 | D1 で FTS5 が使えない | 中 | 低 | `LIKE` フォールバック、外部検索なし | migration 失敗 |
| R11 | セキュリティ事故（SSRF / XSS / トークン漏洩） | 高 | 低 | 入力検証、サニタイズ、秘密管理、レビュー | 不審なログ |
| R12 | Fedify の破壊的変更 | 中 | 中 | バージョン pin、vendor、回帰テスト | アップデート時 |
| R13 | パスキーを紛失するとログイン不可 | 中 | 低 | 複数パスキー登録、DB / 管理 API で直接削除・再登録 | 管理不能 |
| R14 | 静的アセット 20k ファイル超過 | 低 | 低 | WebUI の build を確認、コード分割 | build 時 |
| R15 | モデレーション負荷 | 中 | 中 | ドメインブロック、通報、単独運営の範囲を明示 | 通報増加 |
| R16 | Cloudflare の無料枠変更 | 高 | 低 | 予算監視、Paid への切り替え手順 | 枠縮小 |

## 12. 未解決事項

1. Workers Paid $5/月を許容できるか。無料枠に固執するか。
2. WebUI を同一オリジンに置くか、別オリジンにするか。別オリジンなら OAuth / CORS の設計が増える。
3. 主要テストクライアントは何か（Mastodon: Tusky / Elk / official、Misskey: official / Miria / Misskey.io 系）。
4. 公開登録を本当に不要とするか。招待制にするか。
5. 引用投稿を P0 に上げるか。Mastodon 4.5 の普及次第。
6. 絵文字リアクションを P0 に上げるか。データモデルは P0 で用意する。
7. リモート投稿の保持期間 90 日でよいか。フォロー中の投稿は無期限にするか。
8. メディアの公開範囲。DM のメディアを R2 公開バケットに置かない運用を徹底できるか。
9. D1 のバックアップ方法（`cf d1 raw` を GitHub Actions で回すか、Time Travel か）。
10. ドメイン名、インスタンス名、ソフトウェア名（NodeInfo の `software.name`）。
11. 本実装のライセンス。Fedify は MIT、Mastodon / Misskey のコードはコピーしない。
12. 連合先の最小対応ソフトウェア。Threads / Lemmy / Peertube まで対象にするか。

## 13. 受け入れ基準

### 13.1 連合

- [ ] Mastodon の実アカウントから `acct:user@example.com` を検索し、フォローできる。
- [ ] フォロー後にローカル投稿が相手のタイムラインに届く。
- [ ] 相手の投稿がローカルの home タイムラインに入る。
- [ ] 返信、favourite、boost、delete が相互に伝播する。
- [ ] Misskey から絵文字リアクションを付け、WebUI と Misskey API で見える。
- [ ] HTTP Signature が通り、401 にならない。
- [ ] NodeInfo 2.0 / 2.1 が valid。
- [ ] WebFinger が `application/jrd+json` を返す。
- [ ] 削除した投稿が 410 / Tombstone になる。

### 13.2 Mastodon API

- [ ] Tusky または Elk で OAuth ログインできる。
- [ ] home / local / tag タイムラインが表示される。
- [ ] テキスト投稿、画像投稿、返信、favourite、boost、bookmark ができる。
- [ ] 通知一覧と未読数が正しい。
- [ ] 検索でローカル投稿とアカウントが見つかる。
- [ ] 401 / 404 / 422 / 429 のエラー形式が壊れていない。

### 13.3 Misskey API

- [ ] Misskey クライアントで MiAuth ログインできる。
- [ ] home / local / hybrid タイムラインが表示される。
- [ ] ノート作成、リアクション、リノート、引用ができる。
- [ ] 通知が表示される。
- [ ] Drive に画像をアップロードし、ノートに添付できる。
- [ ] WebSocket `/streaming` でタイムラインが更新される。

### 13.4 無料枠

- [ ] シナリオ A で 7 日間 soak test し、Workers / D1 / Queue / DO / R2 が 70% 未満。
- [ ] シナリオ B で 24 時間のピークテストし、Queue が 90% 未満。
- [ ] inbox の CPU p95 が 8 ms 以下、または Paid 移行を決定済み。
- [ ] 429 / 5xx が負荷由来で発生しない（意図したレート制限を除く）。

### 13.5 運用・セキュリティ

- [ ] `bun run admin user:create` でユーザーを作れる。
- [ ] `bun run admin domain:block` で連合を止められる。
- [ ] D1 バックアップから復元できる。
- [ ] トークンがログに出ない。
- [ ] SSRF テスト（`http://127.0.0.1`, `http://169.254.169.254`）が拒否される。
- [ ] XSS テスト（`<script>` 入り投稿）がサニタイズされる。
- [ ] プライベートメディアが未認証で取得できない。

## 14. 参考

- ActivityPub: <https://www.w3.org/TR/activitypub/>
- ActivityStreams 2.0: <https://www.w3.org/TR/activitystreams-core/>
- HTTP Signatures (draft-cavage): <https://datatracker.ietf.org/doc/html/draft-cavage-http-signatures-12>
- RFC 9421: <https://www.rfc-editor.org/rfc/rfc9421>
- Fedify: <https://fedify.dev/>
- Fedify CHANGES: <https://github.com/fedify-dev/fedify/blob/main/CHANGES.md>
- Mastodon API: <https://docs.joinmastodon.org/api/>
- Mastodon routes: <https://github.com/mastodon/mastodon/blob/main/config/routes/api.rb>
- Misskey API: <https://misskey-hub.net/docs/api/>
- Misskey endpoint list: <https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoint-list.ts>
- Cloudflare Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>
- Cloudflare D1 limits: <https://developers.cloudflare.com/d1/platform/limits/>
- Cloudflare Queues limits: <https://developers.cloudflare.com/queues/platform/limits/>
- Cloudflare Durable Objects limits: <https://developers.cloudflare.com/durable-objects/platform/limits/>
- Cloudflare R2 pricing: <https://developers.cloudflare.com/r2/pricing/>
- 類似実装の比較: [docs/related-work.md](./related-work.md)
- Hollo: <https://github.com/fedify-dev/hollo>
- Kopje: <https://github.com/shuymn/kopje>
- Wildebeest: <https://github.com/cloudflare/wildebeest>
- SiliconBeest: <https://github.com/SJang1/siliconbeest>
- cf-activitypub: <https://github.com/manalejandro/cf-activitypub>
- Minidon: <https://github.com/yusukebe/minidon>
