# ロードマップ（エンドポイント基準）

最終更新: 2026-12-20

要件定義は [requirements.md](./requirements.md)、API の棚卸しは
[inventory/](./inventory/) にあります。
エンドポイントごとの優先度と実装状況は
[inventory/implementation-status.md](./inventory/implementation-status.md) にまとめています。ディレクトリ構成とルーティングの
契約は [architecture.md](./architecture.md) を参照。
このドキュメントでは「どのエンドポイントが叩けるようになったら次へ進むか」を
マイルストーンの単位にしています。

## 0. 現在地

### 実装済み（△ は部分実装）

| 状態 | Method | Path | 実装 | 備考 |
|---|---|---|---|---|
| ✅ | GET | `/health` | Hono | D1 到達確認つき |
| ✅ | GET | `/` | Hono | 簡易ランディング |
| ✅ | GET | `/.well-known/host-meta` | Hono | XRD |
| ✅ | GET | `/.well-known/webfinger` | Fedify | `acct:` と Actor URI |
| ✅ | GET | `/.well-known/nodeinfo` | Hono | 2.0 / 2.1 へのリンク |
| ✅ | GET | `/nodeinfo/2.0` | Hono | `localPosts` は `posts` の実データ |
| ✅ | GET | `/nodeinfo/2.1` | Fedify | `localPosts` は `posts` の実データ |
| ✅ | GET | `/users/:username` | Hono + Fedify | `Accept` で HTML / AP を切替 |
| ✅ | GET | `/@:username` | Hono | HTML プロフィール |
| △ | GET | `/users/:identifier/outbox` | Fedify | `posts` から実データ（追記: public/unlisted のみ。Announce/Like を含まず、20 件/ページ） |
| ✅ | GET | `/users/:identifier/followers` | Fedify | `follows` から実データ（accepted のみ、50 件ずつカーソルページング） |
| ✅ | GET | `/users/:identifier/following` | Fedify | `follows` から実データ（50 件ずつカーソルページング） |
| △ | POST | `/users/:identifier/inbox` | Fedify | Follow / Accept / Undo / Create / Delete を保存（追記: Like / Announce / EmojiReact / Update / Reject も処理。Block / Flag / Move / Quote は未対応） |
| △ | POST | `/inbox` | Fedify | shared inbox でも同じ処理（追記: 個別 inbox と同じ Activity 対応） |
| ✅ | POST | `/login/register/options` | Hono | アカウントも同時に作る。`OPEN_REGISTRATIONS=true` のときのみ |
| ✅ | GET | `/api/v1/instance` ほか | Hono | Mastodon 公開読み取り（M1.5） |
| ✅ | POST | `/api/meta` ほか | Hono | Misskey 公開読み取り（M1.5） |
| ✅ | GET | `/.well-known/oauth-authorization-server` | Hono | OAuth メタデータ |
| ✅ | POST | `/api/v1/apps` | Hono | クライアント登録 |
| ✅ | GET/POST | `/oauth/authorize` | Hono | パスキーログイン + 同意（HTML） |
| ✅ | POST | `/oauth/token` | Hono | authorization_code / refresh_token |
| ✅ | POST | `/oauth/revoke` | Hono | トークン失効 |
| ✅ | GET/POST | `/oauth/userinfo` | Hono | OIDC UserInfo |
| ✅ | GET/POST | `/miauth/:session` | Hono | MiAuth 同意（HTML） |
| ✅ | POST | `/api/miauth/:session/check` | Hono | MiAuth トークン発行 |
| ✅ | GET | `/api/v1/accounts/verify_credentials` | Hono | OAuth の疎通確認 |
| ✅ | GET | `/api/v1/apps/verify_credentials` | Hono | クライアント確認 |
| ✅ | POST | `/api/i` | Hono | Misskey の疎通確認 |
| ✅ | POST | `/login/options` | Hono | パスキー認証オプション |
| ✅ | POST | `/login/verify` | Hono | パスキー検証 + セッション発行 |

### まだないもの

- liked / activities コレクション
- 書き込み系 API（Mastodon / Misskey）
- 送信 Queue の実配信、リモート Actor / Object の取得（追記: Queue 配信と inbox での Actor 取得は実装済み。未取得 Object の取得・TTL キャッシュは未実装）
- メディア（R2）、通知、検索、ストリーミング
- 本番デプロイ（Cloudflare 認証情報待ち）
- 連合の欠落（追記）: WebFinger による acct 解決、`ap/show` の照会、リモート Object の取得と TTL キャッシュ
- 連合の欠落（追記）: 引用の認可、メディアプロキシ、リモートスレッドの取得
- 連合の欠落（追記）: Block / Flag / Move、ドメインブロック、添付・カスタム絵文字の連合、Collections のページング、Object の可視性チェック

## 1. マイルストーン

凡例:

- ✅ 完了
- △ 部分実装（エンドポイント単位。連合動作などに欠落がある）
- 🚧 進行中
- ⬜ 未着手
- ⏸ 保留（前のマイルストーン待ち）

表の `△` はエンドポイント/機能単位の部分実装（主に連合動作の欠落）を示す。
マイルストーン見出しの `✅` は当初スコープの完了を示し、配下に `△` が残ることを許容する。

### M0 ✅ 基盤・発見（完了）

Actor を連合先から解決できるところまで。

- [x] Worker / D1 / Queue の配線
- [x] `users` / `actor_keys` / Fedify KV
- [x] RSA + Ed25519 鍵、AES-GCM 暗号化保存
- [x] WebFinger / host-meta / NodeInfo 2.0 / 2.1
- [x] Actor / inbox / outbox / followers / following
- [x] `/health` とアカウント作成を兼ねるパスキー登録

**完了条件**: リモートから WebFinger で Actor を解決でき、NodeInfo が valid。
2026-12-07 にローカルで確認済み。詳細は [phase0.md](./phase0.md)。

---

### M1 🚧 連合コア: Follow / Note / Outbox

**目的**: 認証やクライアント API の前に、ActivityPub の最小単位を
D1 に永続化する。Mastodon / Misskey API は M1.5 で公開読み取りだけ作る。

#### 追加・変更するエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| △ | POST | `/users/:identifier/inbox` | `Follow` / `Accept` / `Reject` / `Undo` / `Create` / `Delete` を保存 |
| △ | POST | `/inbox` | shared inbox でも同じ処理 |
| △ | GET | `/users/:identifier/outbox` | ローカル Note を実データで返す |
| ✅ | GET | `/users/:identifier/followers` | `follows` から実データ（カーソルページング） |
| ✅ | GET | `/users/:identifier/following` | `follows` から実データ（カーソルページング） |
| ⬜ | GET | `/users/:identifier/liked` | Like した Note |
| ✅ | GET | `/users/:identifier/statuses/:id` | Note 単体（公開のみ未署名、非公開は署名付き GET） |
| ⬜ | GET | `/users/:identifier/activities/:id` | Activity 単体 |
| ⬜ | GET | `/users/:identifier/collections/featured` | P1。固定投稿 |

開発用の投稿 API は置かない。M4 の投稿 API ができるまで、テストは
`createLocalPost` か DB seed で投稿を作る。

#### 必要なデータ

- `actors`: ローカル / リモート共通。ローカルは `user_id` を持つ
- `posts`: ULID、作者 Actor、本文 HTML、可視性、`published_at`、`deleted_at`
- `follows`: フォロワー / フォロー先 / 状態 / Activity URI
- `activities`: 受信・送信した Activity の生データと処理状態
- `users` に `followers_count` / `following_count` を持たせるかは、
  まず `COUNT` で実装してから判断する

#### 完了条件

- ローカルで作成した Note が outbox と
  `/users/:identifier/statuses/:id` で取得できる。
- リモートから `Follow` を受けると `followers` に載り、
  `Accept` が送信される。
- リモートの `Create` が inbox で保存され、DB から確認できる。
- `Undo Follow` でフォロワーが消える。
- NodeInfo の `localPosts` が実データになる。
- `curl` またはテスト用の署名済みリクエストで一連を再現できる。

#### メモ

- Hono のルートは Fedify の catch-all より前に置く。
- Fedify の listener は `Follow` / `Accept` / `Undo` / `Create` / `Delete`
  ごとに分ける。`Activity` 一括のままにしない。
- 送信は Fedify の Queue に載せ、`deliveries` の永続化は M6 で行う。
- ローカル投稿はまず D1 に保存する。フォロワーへの実配信は M6 で Queue に
  載せる。

2026-12-07 時点で、投稿の作成・削除、outbox / statuses / followers /
following、inbox の受信保存、NodeInfo の `localPosts` をローカル D1 で
確認済み。`liked` と `activities/:id` は残っている。

追記（2026-12-09）: 連合の欠落は [inventory/federation.md](./inventory/federation.md)
に整理した。この M1 の範囲では、outbox は public/unlisted のみで
Announce / Like を含まず、followers / following は 50 件ずつカーソルページングする。
`statuses/:id` は Object dispatcher に可視性チェックを追加し、followers / direct は
署名付き GET のみ返す。受信 Activity は URI で重複を記録するが、処理自体は
再実行される。inbox は Block / Flag / Move / Quote などが未対応で、
Create の添付・タグ・引用・投票も取り込まない。Create は insert-only とし、
attribution と host を検査する。

---

### M1.5 ✅ 公開読み取り API（認証なし）

**目的**: OAuth / MiAuth の前に、Mastodon / Misskey の公開 API を
認証なしで出せる形にする。クライアントのログイン画面はまだ通らないが、
`curl` と公開 Web ページで同じデータを確認できる。

**認証を後回しにする理由**: ActivityPub は HTTP Signature で成立し、
ユーザーログインを必要としない。M1 の連合コアを先に固めたほうが、
API の形がデータモデルに引きずられない。

#### 追加するエンドポイント

Mastodon:

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| ✅ | GET | `/api/v1/instance` | 旧クライアント向け |
| ✅ | GET | `/api/v2/instance` | 新クライアント向け |
| ✅ | GET | `/api/v1/accounts/:id` | Account |
| ✅ | GET | `/api/v1/accounts/lookup?acct=` | ローカル `acct` 解決 |
| ✅ | GET | `/api/v1/accounts/:id/statuses` | 公開投稿一覧 |
| ✅ | GET | `/api/v1/statuses/:id` | Status 単体 |
| ✅ | GET | `/api/v1/timelines/public` | Local / Federated |
| ✅ | GET | `/api/v1/timelines/tag/:tag` | ハッシュタグ（M1.5 では空でも可） |

Misskey:

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| ✅ | POST | `/api/meta` | インスタンス情報 |
| ✅ | POST | `/api/stats` | 統計 |
| ✅ | POST | `/api/ping` | 疎通 |
| ✅ | POST | `/api/users/show` | ユーザー（未取得のリモートは認証付きで WebFinger 解決） |
| ✅ | POST | `/api/users/notes` | ユーザーの公開 Note |
| ✅ | POST | `/api/notes/show` | Note 単体 |
| ✅ | POST | `/api/notes/local-timeline` | Local |
| ✅ | POST | `/api/notes/global-timeline` | 既知の公開 Note |

#### 完了条件

- `GET /api/v1/instance` と `POST /api/meta` が 200。
- ローカルで作成した投稿が
  `GET /api/v1/timelines/public`、`POST /api/notes/local-timeline`、
  `GET /api/v1/statuses/:id`、`POST /api/notes/show` で同じ内容になる。
- `GET /api/v1/accounts/:id` と `POST /api/users/show` が同じ Actor を返す。
- 認証が必要なエンドポイント（Home / 通知 / 書き込み）はまだ 501。
- 未知の `/api/*` が Fedify に落ちない。

#### メモ

- 公開範囲は `public` と `unlisted` だけ。`followers` / `direct` は返さない。
- ページネーションは ULID の keyset。Mastodon の `max_id` / `since_id` と
  Misskey の `untilId` / `sinceId` を相互変換する。
- この段階では投稿用の公開 API がなく、テストは DB に直接 seed する。
- クライアントでログイン確認するのは M2 以降。

2026-12-07 時点で、Mastodon / Misskey の公開読み取りが同じ投稿を返すこと、
削除後に Status が 404 になり Tombstone が返ることをローカルで確認済み。
確認手順は L2 の統合テストに固定した。

追記（2026-12-09）: `users/show` は未取得のリモート acct を WebFinger で解決する
（未取得時は認証必須）。

---

### M2 ✅ 認証: OAuth / MiAuth

**目的**: Mastodon / Misskey クライアントがログインできるようにする。
この時点では読み取り API は最小限でよい。

#### 追加したエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| ✅ | GET | `/.well-known/oauth-authorization-server` | OAuth メタデータ |
| ✅ | POST | `/api/v1/apps` | クライアント登録 |
| ✅ | GET | `/oauth/authorize` | 同意画面（HTML） |
| ✅ | POST | `/oauth/authorize` | 承認 / 拒否 |
| ✅ | POST | `/login/options` | パスキー認証オプション |
| ✅ | POST | `/login/verify` | パスキー検証とセッション発行 |
| ✅ | POST | `/oauth/token` | authorization_code / refresh_token |
| ✅ | POST | `/oauth/revoke` | トークン失効 |
| ✅ | GET | `/oauth/userinfo` | OIDC UserInfo |
| ✅ | POST | `/oauth/userinfo` | OIDC UserInfo |
| ✅ | GET | `/miauth/:session` | MiAuth 同意画面（HTML） |
| ✅ | POST | `/api/miauth/:session/check` | MiAuth トークン発行 |
| ✅ | GET | `/api/v1/accounts/verify_credentials` | OAuth の疎通確認 |
| ✅ | GET | `/api/v1/apps/verify_credentials` | クライアント確認 |
| ✅ | POST | `/api/i` | Misskey の疎通確認 |

#### データと実装

- OAuth の状態（クライアント / グラント / 認可コード / トークン）は
  `@cloudflare/workers-oauth-provider` が `OAUTH_KV` に保存する。
- `src/db/schema.ts`: `apps` / `tokens` / `miauth_sessions` /
  `login_sessions` / `webauthn_*` を含む D1 スキーマの正。migration は
  インスタンスごとに生成し、リポジトリでは追跡しない。
- `apps`（D1）: 表示情報とアプリ別スコープのサイドテーブル。
  `client_id`、`client_secret_hash`、`redirect_uris`、`scopes`。
- `tokens`（D1）: MiAuth トークンのみ。SHA-256 ハッシュ、`token_prefix`、
  スコープ、最終使用日時。
- `miauth_sessions`: 10 分で失効、`check` は 1 回だけ。
- ログインはパスキーのみ。`@simplewebauthn/server` で検証し、
  公開鍵とカウンタを `webauthn_credentials` に保存する。
- ログインセッション: 12 時間の HttpOnly Cookie（同意画面のみ）。
- PKCE は `S256` のみ。アクセストークンは 10 年 TTL（実質無期限）、
  リフレッシュトークンは 90 日でローテーション。
- 詳細は [design/auth.md](./design/auth.md) を参照。

#### 完了条件（確認済み）

- `POST /api/v1/apps` → `/oauth/authorize` → `/oauth/token` で
  アクセストークンが取れる。
- そのトークンで `GET /api/v1/accounts/verify_credentials` が 200。
- Misskey クライアントで MiAuth ログインでき、`POST /api/i` が 200。
- トークンは DB に平文で保存されていない。
- パスキーは `/login` のページから登録でき、アカウントも同時に作られる。
- `test/routes/auth.integration.test.ts` で OAuth（PKCE・refresh・revoke）、
  MiAuth、`/api/i`、パスキー登録・ログイン・管理を検証している。

---

### M3 ✅ Mastodon 読み取り

**目的**: クライアントのタイムラインとプロフィール画面を出す。
書き込みは M4。

#### 追加するエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| ✅ | GET | `/api/v1/instance` | 旧クライアント向け |
| ✅ | GET | `/api/v2/instance` | 新クライアント向け |
| ✅ | GET | `/api/v1/accounts/:id` | Account |
| ✅ | GET | `/api/v1/accounts/lookup` | `acct` 解決 |
| ✅ | GET | `/api/v1/accounts/:id/statuses` | 投稿一覧 |
| ✅ | GET | `/api/v1/accounts/:id/followers` | フォロワー |
| ✅ | GET | `/api/v1/accounts/:id/following` | フォロー中 |
| ✅ | GET | `/api/v1/accounts/relationships` | 関係 |
| ✅ | GET | `/api/v1/statuses/:id` | Status |
| ✅ | GET | `/api/v1/statuses/:id/context` | ancestors / descendants |
| ✅ | GET | `/api/v1/statuses/:id/reblogged_by` | Boost した人 |
| ✅ | GET | `/api/v1/statuses/:id/favourited_by` | Favourite した人 |
| ✅ | GET | `/api/v1/timelines/home` | Home |
| ✅ | GET | `/api/v1/timelines/public` | Local / Federated |
| ✅ | GET | `/api/v1/timelines/tag/:tag` | ハッシュタグ |
| ✅ | GET | `/api/v1/notifications` | 通知 |
| ✅ | GET | `/api/v1/notifications/unread_count` | 未読数 |
| ✅ | GET | `/api/v1/favourites` | Favourite 一覧 |
| ✅ | GET | `/api/v1/bookmarks` | Bookmark 一覧 |
| ✅ | GET | `/api/v1/blocks` | Block 一覧 |
| ✅ | GET | `/api/v1/mutes` | Mute 一覧 |
| ✅ | GET | `/api/v1/markers` | 既読位置 |
| ⬜ | GET | `/api/v1/custom_emojis` | カスタム絵文字 |
| ⬜ | GET | `/api/v2/search` | ローカル + 既知リモート |

#### 完了条件

- Elk または Tusky でログイン後、Home / Local / Tag が表示される。
- Status 単体、Account、通知、Favourite / Bookmark 一覧が表示される。
- ページネーションが `max_id` / `since_id` / `min_id` で動く。
- まだ書き込みは 501 でもよい。

2026-12-08 時点: Elk で Home / Local / Tag、Status 単体、通知、Favourite /
Bookmark 一覧を確認。カスタム絵文字と検索は未実装（スタブは削除済み）。

---

### M4 ✅ Mastodon 書き込み（一部 △ あり）

**目的**: クライアントから投稿・反応・フォローができる。

#### 追加するエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| △ | POST | `/api/v1/statuses` | 投稿。`media_ids` 無視、投票・カード未対応、`Idempotency-Key` 未対応 |
| ✅ | PUT | `/api/v1/statuses/:id` | 編集 |
| ✅ | DELETE | `/api/v1/statuses/:id` | 削除 |
| ✅ | POST | `/api/v1/statuses/:id/favourite` | Like |
| ✅ | POST | `/api/v1/statuses/:id/unfavourite` | Undo Like |
| ✅ | POST | `/api/v1/statuses/:id/reblog` | Announce |
| ✅ | POST | `/api/v1/statuses/:id/unreblog` | Undo Announce |
| ✅ | POST | `/api/v1/statuses/:id/bookmark` | Bookmark |
| ✅ | POST | `/api/v1/statuses/:id/unbookmark` | Bookmark 解除 |
| ⬜ | POST | `/api/v1/statuses/:id/pin` | P1 |
| ⬜ | POST | `/api/v1/statuses/:id/unpin` | P1。未登録 |
| ✅ | POST | `/api/v1/accounts/:id/follow` | Follow |
| ✅ | POST | `/api/v1/accounts/:id/unfollow` | Undo Follow |
| △ | PATCH | `/api/v1/accounts/update_credentials` | 表示名と自己紹介のみ更新。avatar/header/bot/locked/fields は無視 |
| ✅ | POST | `/api/v1/notifications/clear` | 通知全消し |
| ✅ | POST | `/api/v1/notifications/:id/dismiss` | 通知個別消し |
| ✅ | POST | `/api/v1/markers` | 既読位置の更新 |

#### 完了条件

- Tusky / Elk から投稿でき、outbox とタイムラインに反映される。
- Favourite / Boost / Bookmark がローカルに反映される。
- フォローすると AP の `Follow` が送られ、`Accept` で関係が確定する。
- 投稿削除で `Delete` が送られる。
- 返信・メンション・ハッシュタグが最低限動く。

2026-12-08 時点（履歴）: 投稿・編集・削除、Favourite / Boost / Bookmark、Follow /
Unfollow、プロフィール更新、通知の消去、markers を実装。リモート配送は
Queue に載るところまで（送信の永続化と再送は M6）。メンションは本文の
保存のみで、通知と配送先の解決は M6。Pin は P1 のため未実装。

追記（2026-12-20）: メンション・返信・引用の通知と配送先解決は実装済み。
投稿は添付を除く本文・返信・可視性・CW・sensitive・言語に対応するが、`media_ids` は無視される。
プロフィール更新は表示名と自己紹介のみで、添付メディアのアップロード API は未登録。

---

### M5 ✅ Misskey P0（一部 △ あり）

**目的**: Misskey クライアントで MiAuth ログイン、投稿、リアクション、
タイムラインまで動かす。

#### 追加するエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| △ | POST | `/api/meta` | インスタンス情報。実値と固定設定が混在（言語等は固定） |
| △ | POST | `/api/stats` | 統計。`notesCount` は public のみ |
| △ | POST | `/api/server-info` | 固定プレースホルダーを返す（Workers では machine stats 取得不可） |
| ✅ | POST | `/api/ping` | 疎通 |
| ✅ | POST | `/api/endpoints` | 対応エンドポイント一覧 |
| ✅ | POST | `/api/i` | 自分 |
| △ | POST | `/api/i/update` | プロフィール更新。avatarDecorations は非空で 403、movedTo は未対応 |
| ✅ | POST | `/api/i/notifications` | 通知 |
| ✅ | POST | `/api/i/notifications-grouped` | 公式クライアントの通知欄（反応/Renote をグループ化） |
| ✅ | POST | `/api/i/registry/*` | アカウント単位の JSON ストア |
| ✅ | POST | `/api/i/claim-achievement` | アチーブメント |
| ✅ | POST | `/api/signin-with-passkey` | 公式クライアントのパスキーログイン |
| ✅ | POST | `/api/i/favorites` | Favourite |
| △ | POST | `/api/notes` | Note 一覧。`poll: true` は未実装で空配列 |
| △ | POST | `/api/notes/create` | 投稿。返信・引用・添付・可視性・投票（ローカル）・AP `Question` に対応。`Vote`・`channelId`・`noExtractEmojis` は未対応 |
| ✅ | POST | `/api/notes/show` | Note 単体 |
| ✅ | POST | `/api/notes/show-partial-bulk` | リアクション差分 |
| △ | POST | `/api/notes/state` | Favourite 状態は実データ。スレッドミュートは常に false |
| ✅ | POST | `/api/notes/delete` | 削除 |
| ✅ | POST | `/api/notes/timeline` | Home |
| ✅ | POST | `/api/notes/local-timeline` | Local |
| ✅ | POST | `/api/notes/hybrid-timeline` | Hybrid |
| ✅ | POST | `/api/notes/global-timeline` | Global |
| ✅ | POST | `/api/notes/mentions` | メンション |
| ✅ | POST | `/api/notes/replies` | 返信 |
| ✅ | POST | `/api/notes/children` | 子 |
| ✅ | POST | `/api/notes/conversation` | 会話 |
| ✅ | POST | `/api/notes/reactions` | リアクション一覧。`type`/`limit`/`untilId`/`sinceId` に対応 |
| ✅ | POST | `/api/notes/reactions/create` | リアクション（リモート作者へ EmojiReact） |
| ✅ | POST | `/api/notes/reactions/delete` | リアクション解除（Undo EmojiReact） |
| ✅ | POST | `/api/notes/favorites/create` | Favourite |
| ✅ | POST | `/api/notes/favorites/delete` | Favourite 解除 |
| ✅ | POST | `/api/notes/renotes` | Renote 一覧 |
| ✅ | POST | `/api/notes/unrenote` | Renote 解除 |
| ✅ | POST | `/api/users` | ユーザー一覧 |
| ✅ | POST | `/api/users/show` | ユーザー（未取得のリモートは認証付きで WebFinger 解決） |
| ✅ | POST | `/api/users/notes` | ユーザーの Note |
| ✅ | POST | `/api/users/achievements` | アチーブメント一覧 |
| ✅ | POST | `/api/users/followers` | フォロワー |
| ✅ | POST | `/api/users/following` | フォロー中 |
| △ | POST | `/api/users/relation` | 関係。`isRenoteMuted` は常に false |
| ✅ | POST | `/api/users/reactions` | リアクションした Note |
| ✅ | POST | `/api/following/create` | Follow |
| ✅ | POST | `/api/following/delete` | Unfollow |
| ✅ | POST | `/api/following/list` | Follow 一覧 |
| ✅ | POST | `/api/notifications` | 通知 |
| ✅ | POST | `/api/notifications/mark-all-as-read` | 既読 |
| ✅ | POST | `/api/notifications/flush` | 通知削除 |
| ✅ | POST | `/api/hashtags/trend` | トレンド（GET も受ける） |
| ✅ | POST | `/api/hashtags/search` | 検索 |
| ✅ | POST | `/api/hashtags/show` | ハッシュタグ |
| ✅ | POST | `/api/hashtags/list` | 一覧 |
| △ | POST | `/api/notes/search-by-tag` | タグタイムライン（GET も受ける）。`poll: true` は常に空 |
| △ | POST | `/api/notes/featured` | featured ではなく最新の公開ローカル Note（GET も受ける） |
| △ | POST | `/api/pinned-users` | 常に空配列。ピン留め設定・保存が無く実質未実装 |
| △ | POST | `/api/federation/instances` | 既知の Actor から集計（GET も受ける）。モデレーション状態は常に false / none、該当フィルタは常に空 |
| △ | POST | `/api/charts/user/notes` | 日別ノート数は集計。`withFile` は常に 0、`span=hour` も同じ日別系列 |
| △ | POST | `/api/charts/user/following` | 増加数は集計。`dec` は常に 0、`span=hour` も同じ日別系列 |
| ✅ | POST | `/api/emojis` | 絵文字一覧。ローカルと受信したリモート絵文字を Note / User / Status に反映 |
| ✅ | POST | `/api/emoji` | 絵文字単体 |
| ⬜ | POST | `/api/announcements` | お知らせ |
| ⬜ | POST | `/api/announcements/show` | お知らせ単体 |
| ✅ | POST | `/api/ap/get` | AP オブジェクト取得（ローカル + リモート、要認証） |
| ✅ | POST | `/api/ap/show` | AP オブジェクト表示（ローカル + リモート、要認証） |

Drive とストリーミングは M6。

#### 完了条件

- Misskey クライアントで MiAuth ログインできる。
- Note 作成、タイムライン、リアクション、Renote、Favourite が動く。
- `notes/show` と `users/show` の形がクライアントの期待を満たす。
- Mastodon API と Misskey API で同じ Note が見える。

2026-12-08 時点: 一覧の全エンドポイントを実装（`△` は連合動作が部分実装）。Note 作成・削除・タイムライン
（home / local / hybrid / global）・返信・メンション・会話・絵文字リアクション・
Favourite・Renote・Follow・通知・ハッシュタグ・`ap/get|show` を確認。
公式 Misskey フロントエンド（同一オリジン配信）からパスキーログイン・ホーム
タイムライン・投稿まで確認済み。`/api/meta` に `clientOptions` / `policies` /
`ads` を追加し、`signin-with-passkey`・`i/registry/*`・`i/claim-achievement`・
`emojis`・`i/notifications-grouped`（反応/Renote のグループ化）・
`notes/search-by-tag`・`notes/featured`・`pinned-users`・`federation/instances`
を実装した。`users` に場所・誕生日・プロフィール fields・各種フラグを追加し、
`i/update` と `users/show` で扱う。`notes/create` の text + `renoteId` は引用
Note として保存し、`notes/show-partial-bulk` / `notes/state` /
`charts/user/notes|following` / `i/registry/scopes-with-domain` も追加した。
タイムラインは純リノート（announces）を合成し、`notes` は
local / host / reply / renote / withFiles で絞り込める。ローカル投稿時の
mention / reply / quote 通知も生成する。
`scripts/misskey-client.mjs` が milight のフロントエンドを
ビルドして同一オリジンで配信する。
制限（当時）: カスタム絵文字・お知らせ・server-info の実測値・Drive の全機能・
`charts/user/pv|drive`・`i/signin-history`・webhooks は未実装だった。現在の状態は
[inventory/implementation-status.md](./inventory/implementation-status.md) を参照。
`pinned-users` は現在も常に空配列のプレースホルダーで、引用の ActivityPub 表現・
受信 Note 通知・poll 連合・streaming は後続で更新された。

追記（2026-12-09）: `ap/get` / `ap/show` はローカル + リモート解決（要認証）、
`users/show` は WebFinger で未取得の acct を解決し、その Actor をフォローできる。
`notes/create` の AP 出力は `inReplyTo` / `tag`（Mention / Hashtag / 絵文字）/
`attachment` / 引用に対応。EmojiReact の送信、受信 Note の mention / reply / quote
通知も実装した。残りは poll / visibleUserIds / direct、引用の認可、受信添付の解決。詳細は
[inventory/federation.md](./inventory/federation.md)。

追記（2026-12-20）: 上記の poll / visibleUserIds / direct・添付・引用・受信通知は実装済み。
AP `Question` は送受信するが `Vote` は未対応で、Mastodon の Status では poll が null のまま。
`emojis` と `emoji` は実装済み、Drive はアップロード・一覧・表示・削除が動くがファイル DTO の
一部メタデータは固定値。`notes/featured`・`notes/state`・`pinned-users`・`users/relation` 等の
プレースホルダー/部分実装は [inventory/implementation-status.md](./inventory/implementation-status.md) に明記した。
検索・下書き・スレッドミュート・ユーザー検索・リスト・お知らせ等は引き続き未実装。

---

### M6 🚧 連合配信・メディア・リアルタイム

**目的**: 実アカウントとの相互運用と、メディア・通知・検索を完成させる。

#### 追加・変更するエンドポイント

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| △ | POST | `/users/:identifier/inbox` | P0 Activity をすべて処理 |
| △ | POST | `/inbox` | shared inbox も同じ |
| ⬜ | POST | `/api/v1/media` | メディアアップロード（R2） |
| ⬜ | GET | `/api/v1/media/:id` | メディア取得 |
| ⬜ | PUT | `/api/v1/media/:id` | メディア更新 |
| ⬜ | DELETE | `/api/v1/media/:id` | メディア削除 |
| △ | POST | `/api/drive/files/create` | Misskey Drive。R2 保存は動作、DTO の md5/blurhash/thumbnailUrl 等は固定値 |
| △ | POST | `/api/drive/files/show` | Drive ファイル。実データだが DTO に固定値あり |
| △ | POST | `/api/drive/files/delete` | Drive 削除は動作、DTO に固定値あり |
| △ | POST | `/api/drive/files` | Drive 一覧は実データ、DTO に固定値あり |
| ⬜ | POST | `/api/drive` | Drive 情報 |
| ⬜ | POST | `/api/drive/stream` | Drive ストリーム |
| △ | GET | `/api/v1/streaming` | Mastodon WebSocket（DO）。update/user notification のみ、delete 等は未実装 |
| △ | GET | `/streaming` | Misskey WebSocket（DO）。note/純リノート/notification/mention のみ |

#### 内部タスク

- `deliveries` テーブルと送信 Queue、再試行、Cron フォールバック
- リモート Actor / Object の取得と TTL キャッシュ
- `Create` / `Update` / `Delete` / `Follow` / `Accept` / `Reject` / `Undo` /
  `Like` / `Announce` / `EmojiReact` の送受信
- 通知の生成（favourite / reblog / follow / mention / reaction）
- 検索（D1 FTS5）と `GET /api/v2/search`
- レート制限と Authorized Fetch の設定

2026-12-08 時点: 両プロトコルの WebSocket 配信と inbox の Like / Announce /
EmojiReact / Update / Reject まで実装。Misskey は匿名で local/global に接続でき、
純リノート・notification・mention イベントを配信する。メディア・Drive・検索は
スタブを削除して未実装に戻した（実装時に再追加する）。
配送は Fedify の Queue（再試行込み）に委ねており、`deliveries` テーブルと
Cron 回収は未実装。リモート Actor は初回参照時に取得するが TTL キャッシュは
持たない。通知は favourite / reblog / follow / reaction に加え、ローカル投稿の
mention / reply / quote を生成する（受信 Note 側は 12/20 に対応済み）。検索は LIKE ベースで、
FTS5 とレート制限は未着手。

追記（2026-12-09）: Announce / Undo Announce は booster のリモートフォロワーと
投稿者へ送るよう修正した。WebFinger とリモート Object のオンデマンド取得は
`users/show` / `ap/show` で実装し、送信側の添付・カスタム絵文字・引用も対応した。
TTL キャッシュ、メディアプロキシ、QuoteRequest、Block / Flag / Move の送受信、
ドメインブロックと Authorized Fetch は未実装。
`deliveries` テーブルと Cron 回収も未着手のまま。詳細は
[inventory/federation.md](./inventory/federation.md)。

追記（2026-12-20）: direct の個別配送、受信 Like のリアクション統一、返信の
スレッド接続、未知 Note のオンデマンド取得、受信 quote 通知、双方向の
`Update(Person)`、添付の alt テキスト、リモートカスタム絵文字の表示と
`federation/update-remote-user` を実装した。Lab E2E の結果と残課題は
[inventory/federation.md](./inventory/federation.md) と
[lab/FINDINGS.md](../lab/FINDINGS.md) を参照。`Vote` 連合・QuoteRequest・
Block / Flag / Move・モデレーション・TTL キャッシュ・メディアプロキシキャッシュ・
`deliveries` と Cron 回収は引き続き未着手。

#### 完了条件

- Mastodon / Misskey の実アカウントと相互 Follow / 投稿 / 返信 /
  Favourite / Boost / 削除が通る。
- 画像付き投稿が相互に表示される。
- 通知がクライアントに表示される。
- ストリーミングでタイムラインが更新される。
- Queue の失敗が再試行され、Cron で回収される。

---

### M7 ⬜ 運用・P1

**目的**: 単独運用に必要な管理・モデレーション・バックアップを揃える。

#### 追加するエンドポイント（主なもの）

| 状態 | Method | Path | 内容 |
|---|---|---|---|
| ⬜ | GET | `/api/v1/lists` | Lists |
| ⬜ | GET | `/api/v1/filters` | Filters |
| ⬜ | GET | `/api/v1/follow_requests` | Follow requests |
| ⬜ | GET | `/api/v1/announcements` | Announcements |
| ⬜ | GET | `/api/v1/trends` | Trends |
| ⬜ | GET | `/api/v1/polls/:id` | Polls |
| ⬜ | GET | `/api/v1/conversations` | Conversations |
| ⬜ | POST | `/api/v1/statuses/:id/quotes` | Quotes（P1） |
| ⬜ | POST | `/api/blocking/create` | Misskey Block |
| ⬜ | POST | `/api/mute/create` | Misskey Mute |
| ⬜ | POST | `/api/drive/folders/create` | Drive folders |
| ⬜ | POST | `/api/admin/*` | 管理 API は原則作らず CLI で代替 |

#### 内部タスク

- ドメインブロック、通報、監査ログ
- バックアップ / エクスポート、保持期間、メディア GC
- 管理 CLI（ユーザー作成、パスキー管理、ドメインブロック）
- 負荷試験、CPU ベンチマーク、Workers Paid 移行判断
- 管理 UI（任意）

#### 完了条件

- 7 日間の soak test が無料枠または Paid の予算内で回る。
- D1 のバックアップから復元できる。
- 通報・ブロック・メディア GC が管理 CLI で運用できる。

## 2026-12-13 互換監査の修正

上流 Misskey 2026.12.0-beta.1 のバックエンドと公式クライアントを基準に、
投稿・タイムライン・プロフィール・ユーザーAPIの契約を監査し、以下を修正した。

- `notes/create` の `text: null`、画像のみ投稿、`localOnly`、`visibleUserIds`、`poll`
- 返信・Renoteの可視性クランプ、ブースト元削除の除外、`notes/delete` の純リノート対応
- `Following` / `NoteReactionWithNote` / `NoteFavorite` / `users/show` の `userIds`
- `i/update` の null クリア、可視性設定、アバター検証、AP Actor の icon/image/fields
- タイムラインの返信・メディア・Renoteフィルタ、日付カーソル、`sinceId` 昇順
- `users/update-memo`、鍵アカウントの保留Follow、`following/requests/*`
- `/api/meta` の `mediaProxy` と `/proxy/*`、`/identicon/*`

AP の `Question` は送受信に対応したが、`Vote` の送受信と `Question` の直接 URI 解決 /
dispatcher は未対応。未実装・部分実装の P1 以降のエンドポイントは引き続き
[inventory](./inventory/implementation-status.md) に記載している。

## 2026-12-20 時点の更新

ノート・プロフィール関連の現状は以下のとおり（詳細な表は
[inventory/implementation-status.md](./inventory/implementation-status.md)）。

- Misskey ノート: 投稿・取得・タイムライン・スレッド・リアクション・Favourite・Renote・
  削除・ローカル投票・引用・添付・AP `Question` 送受信は動作。AP `Vote`、`channelId`、
  `noExtractEmojis`、`poll` フィルタ、スレッドミュート、全文検索・下書き・ユーザーリスト等は未実装。
  `notes/featured` は最新の公開ローカル Note を返す疑似実装。
- Mastodon ステータス: 投稿・取得・編集・削除・リアクション・スレッドは動作。
  `media_ids` は無視され、Status DTO の `mentions` は空配列・`poll` は null 固定。
- Misskey プロフィール: `i/update` の主要項目（avatar/banner・fields・可視性・
  alsoKnownAs 等）、フォロー管理、保留 Follow、メモ、可視性マスク、AP Actor 同期は動作。
  avatarDecorations は非空で 403・DTO は空配列、movedTo・ピン留め・ユーザー検索等は未対応。
  `pinned-users` は常に空配列のプレースホルダー。
- Mastodon プロフィール: 閲覧・Follow は動作。更新は表示名と自己紹介のみで、
  Account DTO の locked/discoverable/fields 等は固定値、フォロー一覧は可視性設定を検査しない。
- 連合: `Question` 送受信・プロフィールの `Update(Person)` 双方向・添付 alt・
  カスタム絵文字・direct 配送は 12/20 に実装。`Vote`・引用認可・Block / Flag / Move・
  モデレーションは未実装で、Misskey 側の Undo Announce 後の `renoteCount` 残存は既知の差分。

## 2. 横断タスク

### テスト

- 各マイルストーンで `test/` に Cloudflare Workers 環境の統合テストを追加する。
- 認証が必要な API は、トークン発行を含めたテストにする。
- 連合は署名付きリクエストのテストヘルパーを用意する。

### ドキュメント

- エンドポイントを追加したら [inventory/](./inventory/) の該当行を更新する。
- このロードマップのチェックボックスを更新する。
- 破壊的変更は `docs/phase*.md` に記録する。

### 既知の注意点

- `cf dev` 起動時に `node:process` の assertion が出ることがある。
  アプリ動作には影響しない。消す場合は開発時だけ alias を入れる。
- 本番 / preview の Worker 名・D1 / KV ID・R2 / Queue 名・origin は
  `config.ts` に集約している。`USER_KEK` だけが secret で、
  `.dev.vars.production` / `.dev.vars.preview` を
  `cf deploy --secrets-file` で渡す。
- `USER_KEK` を失うと既存 Actor の署名ができなくなる。バックアップ必須。

## 3. 直近の作業（M3）— 2026-12-08 時点の履歴

M2 は完了した。次は Mastodon / Misskey の読み取りを厚くする。

1. `/api/v1/accounts/:id/followers` / `following` / `relationships`
2. `/api/v1/statuses/:id/context` / `reblogged_by` / `favourited_by`
3. `/api/v1/timelines/home`（フォロー関係の取得後）
4. Misskey の `users/followers` / `users/following` / `notes/timeline`
5. 書き込みは M4。トークンの `write` / `follow` スコープを実際に検査する。

クライアント実機（Tusky / Elk / Misskey）でのログイン確認は、
M3 の読み取り API が揃ったタイミングでまとめて行う。
