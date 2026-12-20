# ActivityPub エンドポイント・アクティビティ棚卸し

本実装の正となるプロトコルは ActivityPub (S2S) です。Mastodon / Misskey API は、同じデータモデルの上に載る互換ファサードと位置づけます。
この文書は、Fedify が提供する範囲と、アプリケーション側で実装する範囲を分けて整理します。

> 現在の実装状況は [federation.md](./federation.md) を参照してください。本書は設計上の
> 全量であり、未実装の項目を含みます。

## 記号

- **P0 / P1 / P2**: 実装優先度。
- **層**: `S` = 静的、`W` = Workers、`D` = D1、`Q` = Queues、`O` = Durable Objects、`R` = R2。
- **Fedify**: `○` = Fedify の dispatcher / listener で概ね賄える、`△` = 一部独自実装、`—` = 独自実装。
- 断らない限り `GET` は `Accept: application/activity+json` または `application/ld+json; profile="https://www.w3.org/ns/activitystreams"` を要求する。
- HTML ブラウザからのアクセスは WebUI へ 302 リダイレクトする（`Vary: Accept`）。

## 1. Discovery

| メソッド | パス | P | 層 | Fedify | 備考 |
|---|---|---|---:|---|---|
| GET | `/.well-known/webfinger` | P0 | W D | ○ | `resource=acct:user@domain`。`application/jrd+json` |
| GET | `/.well-known/host-meta` | P0 | S | — | 固定 XML。`lrdd` テンプレート |
| GET | `/.well-known/nodeinfo` | P0 | W | ○ | 2.1 のみリンクするため 2.0 を独自追加 |
| GET | `/nodeinfo/2.0` | P0 | W D | — | 独自ルート。Mastodon 互換 |
| GET | `/nodeinfo/2.1` | P0 | W D | ○ | 標準 |
| GET | `/.well-known/oauth-authorization-server` | P0 | S | — | Mastodon クライアント用。固定 JSON |
| GET | `/.well-known/change-password` | P2 | S | — | WebUI へリダイレクト |

**WebFinger の返却例**

```json
{
  "subject": "acct:alice@example.com",
  "aliases": ["https://example.com/@alice", "https://example.com/users/alice"],
  "links": [
    { "rel": "self", "type": "application/activity+json", "href": "https://example.com/users/alice" },
    { "rel": "http://webfinger.net/rel/profile-page", "type": "text/html", "href": "https://example.com/@alice" }
  ]
}
```

**NodeInfo**

- `software.name` は `milight` などの独自名、`version` は実装バージョン。
- `protocols: ["activitypub"]`。
- `usage.users.total` / `activeMonth` / `activeHalfyear`、`localPosts`、`localComments`。
- `openRegistrations: false`（単独運営）。
- `metadata` に `nodeName`、`nodeDescription`、`staffAccounts`、`features`（`emoji_reactions`, `quote_posts` など）を入れる。

## 2. Actor / Object / Collection

| メソッド | パス | P | 層 | Fedify | 備考 |
|---|---|---|---:|---|---|
| GET | `/users/:username` | P0 | W D | ○ | `Person`。`setActorDispatcher` |
| GET | `/users/:username/outbox` | P0 | W D | ○ | `OrderedCollection` |
| GET | `/users/:username/inbox` | P0 | W D | ○ | POST のみ。GET は 405 |
| GET | `/users/:username/followers` | P0 | W D | ○ | `OrderedCollection` |
| GET | `/users/:username/following` | P0 | W D | ○ | `OrderedCollection` |
| GET | `/users/:username/liked` | P1 | W D | ○ | `setLikedDispatcher` |
| GET | `/users/:username/featured` | P1 | W D | ○ | `setFeaturedDispatcher` |
| GET | `/users/:username/featured_tags` | P1 | W D | ○ | `setFeaturedTagsDispatcher` |
| GET | `/users/:username/collections/:id` | P1 | W D | △ | 4.5 コレクション。`featured` 以外は独自 |
| GET | `/users/:username/statuses/:id` | P0 | W D | ○ | `Note` / `Question`。`setObjectDispatcher` |
| GET | `/users/:username/statuses/:id/activity` | P1 | W D | △ | `Create` アクティビティ |
| GET | `/users/:username/statuses/:id/replies` | P1 | W D | △ | `replies` コレクション |
| GET | `/users/:username/statuses/:id/likes` | P1 | W D | △ | `likes` コレクション |
| GET | `/users/:username/statuses/:id/shares` | P1 | W D | △ | `shares` コレクション |
| GET | `/users/:username/activities/:id` | P1 | W D | △ | 個別アクティビティ |
| GET | `/users/:username/quote_authorizations/:id` | P1 | W D | △ | `QuoteAuthorization` |
| GET | `/users/:username/followers_synchronization` | P2 | W D | — | Mastodon 拡張。任意 |
| GET | `/actor` | P0 | W D | △ | Instance actor (`Service`) |
| POST | `/actor/inbox` | P0 | W D Q | △ | Shared inbox の署名主体 |
| GET | `/actor/outbox` | P0 | W D | △ | 空の Outbox でよい |
| POST | `/inbox` | P0 | W D Q | ○ | Shared inbox |
| GET | `/objects/:id` | P1 | W D | ○ | 正規 URL を分ける場合の別名 |
| GET | `/media/:id` | P0 | W R | — | R2 から返す。AP の `url` と同一 |
| GET | `/emoji/:shortcode` | P0 | S R | — | カスタム絵文字画像 |
| GET | `/tags/:name` | P1 | W D | △ | ハッシュタグコレクション |

**URL 設計**

- Actor: `https://example.com/users/{username}`
- Object: `https://example.com/users/{username}/statuses/{ulid}`
- Activity: `https://example.com/users/{username}/activities/{ulid}`
- Media: `https://example.com/media/{ulid}`
- Emoji: `https://example.com/emoji/{shortcode}`
- 正規 URL は 1 つに固定し、Mastodon 互換の別名を増やしても `id` は変えない。

**Actor の必須・推奨プロパティ**

```json
{
  "@context": [
    "https://www.w3.org/ns/activitystreams",
    "https://w3id.org/security/v1",
    { "manuallyApprovesFollowers": "as:manuallyApprovesFollowers",
      "discoverable": "toot:discoverable",
      "indexable": "toot:indexable",
      "featured": "toot:featured",
      "featuredTags": "toot:featuredTags" }
  ],
  "id": "https://example.com/users/alice",
  "type": "Person",
  "preferredUsername": "alice",
  "name": "Alice",
  "summary": "<p>...</p>",
  "url": "https://example.com/@alice",
  "inbox": "https://example.com/users/alice/inbox",
  "outbox": "https://example.com/users/alice/outbox",
  "followers": "https://example.com/users/alice/followers",
  "following": "https://example.com/users/alice/following",
  "liked": "https://example.com/users/alice/liked",
  "featured": "https://example.com/users/alice/featured",
  "featuredTags": "https://example.com/users/alice/featured_tags",
  "endpoints": { "sharedInbox": "https://example.com/inbox" },
  "publicKey": {
    "id": "https://example.com/users/alice#main-key",
    "owner": "https://example.com/users/alice",
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----..."
  },
  "icon": { "type": "Image", "url": "https://example.com/media/avatar.png" },
  "image": { "type": "Image", "url": "https://example.com/media/header.png" },
  "manuallyApprovesFollowers": false,
  "discoverable": true,
  "indexable": true,
  "published": "2026-12-01T00:00:00Z",
  "attachment": [
    { "type": "PropertyValue", "name": "Website", "value": "<a href=\"...\">...</a>" }
  ],
  "tag": []
}
```

**Object (Note) の必須・推奨プロパティ**

```json
{
  "@context": "https://www.w3.org/ns/activitystreams",
  "id": "https://example.com/users/alice/statuses/01J...",
  "type": "Note",
  "attributedTo": "https://example.com/users/alice",
  "content": "<p>Hello</p>",
  "contentMap": { "ja": "<p>こんにちは</p>" },
  "published": "2026-12-01T00:00:00Z",
  "updated": "2026-12-01T00:00:00Z",
  "url": "https://example.com/@alice/01J...",
  "to": ["https://www.w3.org/ns/activitystreams#Public"],
  "cc": ["https://example.com/users/alice/followers"],
  "inReplyTo": null,
  "sensitive": false,
  "summary": null,
  "attachment": [],
  "tag": [],
  "replies": "https://example.com/users/alice/statuses/01J.../replies",
  "likes": "https://example.com/users/alice/statuses/01J.../likes",
  "shares": "https://example.com/users/alice/statuses/01J.../shares"
}
```

**Visibility と to/cc**

| 内部 | Mastodon | to | cc |
|---|---|---|---|
| `public` | `public` | Public | followers |
| `unlisted` | `unlisted` | followers | Public |
| `followers` | `private` | followers | — |
| `direct` | `direct` | 宛先 Actor | — |

**Collection のページング**

- `OrderedCollection`: `totalItems`, `first`, `last`。
- `OrderedCollectionPage`: `partOf`, `next`, `prev`, `orderedItems`。
- 1 ページ 20〜40 件。ULID の keyset で `next` を作る。
- `followers` / `following` は `totalItems` を数えるクエリを別に持つ。大規模化したら概算でよい。

## 3. Inbox / Outbox

### Inbox (S2S)

- `POST /users/:username/inbox` と `POST /inbox`。
- `Content-Type: application/activity+json`。
- HTTP Signature を必須。`Digest` も必須。
- 処理順:
  1. リクエストサイズ・Content-Type・Date・Digest を検証。
  2. 署名を検証（Fedify が実施）。
  3. Activity の `id` で冪等チェック（D1 の UNIQUE）。
  4. Actor のドメインブロック・停止を確認。
  5. `to` / `cc` にローカル Actor またはローカル followers コレクションが含まれるか確認。
  6. 所有者・対象の整合性を確認（例: `Create` の `attributedTo` が署名者と一致）。
  7. D1 に保存し、副作用（通知、削除、フォロー状態）を実行。
  8. 必要な配信・通知を Queue / DO に投げる。
- 未登録の Activity type は 202 を返して破棄する（または `Activity` リスナーで raw 保存）。
- 検証失敗は 401、署名鍵取得失敗は 502、処理済みは 202。

### Outbox (S2S / C2S)

- `GET /users/:username/outbox`: ローカルの `Create` / `Announce` / `Like` などを新しい順に返す。
- `POST /users/:username/outbox`: ActivityPub C2S。**MVP では無効**（403/405）。クライアントは Mastodon/Misskey API を使う。
- Fedify の `setOutboxListeners()` は C2S 用。使う場合も永続化・採番・連合は自前で行う。

### Shared Inbox

- `/inbox` は複数ローカルユーザー宛の Activity を 1 リクエストで受ける。
- `setSharedKeyDispatcher()` で instance actor の鍵を返す。
- 宛先ごとに処理し、重複する副作用は冪等に。
- 配信側は `endpoints.sharedInbox` があれば優先する。Queue メッセージ数を減らすために重要。

## 4. アクティビティ対応マトリクス

| Activity | 受信 | 送信 | P | 層 | 主な処理 |
|---|---|---|---|---|---|
| `Create` | ○ | ○ | P0 | W D Q | 投稿・返信・引用・投票を保存、通知、タイムライン |
| `Update` | ○ | ○ | P0 | W D Q | 投稿編集、プロフィール更新。所有者検証 |
| `Delete` | ○ | ○ | P0 | W D | Tombstone。論理削除 + メディア削除 |
| `Follow` | ○ | ○ | P0 | W D Q | フォロー要求。`Accept`/`Reject` を返す |
| `Accept` | ○ | ○ | P0 | W D | フォロー成立 |
| `Reject` | ○ | ○ | P0 | W D | フォロー拒否 |
| `Undo` | ○ | ○ | P0 | W D Q | Follow / Like / Announce / Block の取消 |
| `Like` | ○ | ○ | P0 | W D Q | お気に入り。通知 |
| `Announce` | ○ | ○ | P0 | W D Q | ブースト。通知 |
| `EmojiReact` | ○ | ○ | P1 | W D Q | カスタム絵文字リアクション。Misskey 連合 |
| `QuoteRequest` | ○ | ○ | P1 | W D Q | 引用許可要求 |
| `QuoteAuthorization` | ○ | ○ | P1 | W D Q | 引用許可 |
| `Block` | ○ | ○ | P1 | W D Q | ブロック。フォロー解除 |
| `Flag` | ○ | ○ | P1 | W D | 通報。管理者通知 |
| `Move` | ○ | ○ | P2 | W D Q | アカウント移行。`alsoKnownAs` 検証 |
| `Add` | ○ | ○ | P2 | W D | featured / pinned 追加 |
| `Remove` | ○ | ○ | P2 | W D | featured / pinned 削除 |
| `Listen` | ○ | ○ | P2 | W D | 視聴記録。保存のみ |
| `Tombstone` | ○ | — | P0 | W D | 削除済み Object の表現 |
| `Question` (Object) | ○ | ○ | P1 | W D Q | 投票 |
| `Vote` (実装依存) | ○ | ○ | P1 | W D | 投票。`Create`/`Update` で表現 |
| `Event` | — | — | 対象外 | — | カレンダー |

### Create

- `object.type` が `Note` / `Question` / `Page` など。
- `attributedTo` が署名 Actor と一致すること。
- `inReplyTo` が既知の投稿、または取得可能な URI であること。
- `to` / `cc` から visibility を決定。
- `tag` の `Mention` / `Hashtag` / `Emoji` を抽出。
- `attachment` の `url` / `mediaType` / `name` / `blurhash` を保存。
- `quote` / `quoteUrl` / `_misskey_quote` を解決。
- 受信した `Create` の `object.id` と `activity.id` の両方で冪等化。

### Update

- `object.id` の所有者が署名 Actor であること。
- 既存の `published` は保持し、`updated` を更新。
- `content` の差分が大きい場合も全置換でよい。
- 編集履歴を残す場合は `post_edits` に保存（P1）。

### Delete

- `object` が URI の場合は Tombstone として扱う。
- 論理削除 (`deleted_at`) にし、タイムライン・検索・通知から除外。
- メディアは R2 から削除、または参照カウントで GC。
- `Delete` の再送に備え、冪等に。

### Follow / Accept / Reject / Undo

- `Follow.object` がローカル Actor であること。
- `locked` の場合は `pending`、そうでなければ即 `accepted`。
- `Accept` は `Follow` の `id` を `object` に持つ。
- `Undo` は `Follow` / `Like` / `Announce` / `Block` の URI を `object` に持つ。
- フォロー解除は `Undo Follow`。相手が送ってきた `Undo Follow` も処理する。

### Like / Announce

- `object` がローカル投稿、または既知のリモート投稿。
- 同一 Actor・同一 Object の重複を UNIQUE で防ぐ。
- 通知は `favourite` / `reblog`。
- `Announce` の `object` が `Note` の場合は boost、`Announce` の場合は re-boost として扱う。

### EmojiReact（Misskey 連合）

- `content` に Unicode 絵文字または `:shortcode:`。
- `_misskey_reaction` があれば優先。
- `tag` の `Emoji` でカスタム絵文字 URL を解決。
- 同一 Actor・同一 Object・同一 reaction を UNIQUE。
- Mastodon 側には status reaction がないため、Mastodon API では独自フィールド `reactions` を返すか、WebUI のみで表示する。
- 送信時は `EmojiReact` を理解するソフトウェア（Misskey, Pleroma, Akkoma など）にだけ送る。Mastodon には送らない。

### QuoteRequest / QuoteAuthorization

- Mastodon 4.5 と FEP-044f の両方を受信できるようにする。
- `interactionPolicy.canQuote` が `automatic` / `manual` / `denied`。
- 手動承認の場合、`QuoteRequest` を受けて `QuoteAuthorization` を返す。
- `QuoteAuthorization` は `interactingObject` と `interactionTarget` を持つ。
- 引用元が削除されたら引用側の `quote` を無効化する。

### Move

- `object` が旧 Actor、`target` が新 Actor。
- 旧 Actor の `alsoKnownAs` に新 Actor が含まれること。
- 新 Actor の `alsoKnownAs` に旧 Actor が含まれること。
- フォロワーを新 Actor に移行し、`Update` を送る。
- 失敗時はログを残し、手動対応。

### Block / Flag

- `Block` 受信時はフォロー関係を削除し、相手の投稿を非表示にする。`Block` を返す必要なし。
- `Flag` は `object` に対象 Actor / 投稿、`content` に理由。管理者通知を作る。
- 送信側の `Block` は `Undo Block` で解除。

## 5. HTTP Signatures / 認証

| 項目 | 方針 |
|---|---|
| 署名方式 | draft-cavage HTTP Signatures を主、RFC 9421 を副 |
| アルゴリズム | `rsa-sha256`、`hs2019`、可能なら `ed25519` |
| 必須ヘッダ | `(request-target)`, `host`, `date`, `digest`（POST） |
| Digest | `SHA-256` を必須。本文と一致すること |
| Clock skew | ±1 時間。超えたら 401 |
| 鍵取得 | Actor の `publicKey.publicKeyPem`。JWKS は任意 |
| 鍵キャッシュ | D1 + Cache API。TTL 1 時間、失敗時は短縮 |
| Double-knocking | Fedify の挙動に従う。失敗時は `Accept` を変えて再取得 |
| Authorized fetch | 設定で有効化。有効時は署名なし GET を 401 |
| LD Signatures | 検証は任意。生成はしない |
| Object Integrity Proofs | FEP-8b32。P2 で検証 |
| Instance actor | `/actor` の鍵で署名付き GET を行う |

**セキュリティ**

- 署名者と `attributedTo` / `actor` の一致を必ず確認する。
- `object` の所有者と署名者が異なる `Update` / `Delete` は拒否する。
- リモート URL 取得は SSRF 対策（プライベート IP、localhost、metadata endpoint を拒否）。
- リダイレクトは最大 3 回、HTTPS のみ。
- レスポンスサイズ上限（例: 1 MB）、タイムアウト（例: 5 秒）。
- `Content-Type` は AP のものだけ許可。
- HTML はサーバー側でサニタイズする（`content` をそのまま返さない）。
- `summary` / `content` の長さ上限を設ける。

## 6. キャッシュと Content Negotiation

- Actor / Object / Collection は `Cache-Control: public, max-age=60, s-maxage=300`。
- `ETag` と `Last-Modified` を返し、`If-None-Match` / `If-Modified-Since` に対応。
- `Vary: Accept` を必ず付ける。
- `Accept: text/html` の場合は WebUI のプロフィール URL へ 302。
- `Accept` がない場合は AP を返す（ボット・デバッガ対応）。
- `Content-Type: application/activity+json; charset=utf-8`。
- 削除済みは 410 Gone + Tombstone。
- 存在しない Actor は 404。停止済みは 410。

## 7. Fedify との分担

| 機能 | Fedify | アプリ側 |
|---|---|---|
| WebFinger | ○ | Actor 解決 |
| NodeInfo 2.1 | ○ | 2.0、メタデータ |
| Actor dispatcher | ○ | D1 から Actor を組み立て |
| Key pairs dispatcher | ○ | 鍵の生成・暗号化保存・ローテーション |
| Inbox listeners | ○ | 各 Activity の副作用 |
| Shared inbox | ○ | instance actor、宛先解決 |
| Outbox | ○ | 永続化、ページング、C2S の可否 |
| Followers / Following | ○ | D1 クエリ、ページング |
| Liked / Featured | ○ | D1 クエリ |
| Object dispatcher | ○ | Note / Question の組み立て |
| Media upload | ○ | R2 保存、検証、認可 |
| Queue | ○ | 再試行、DLQ、失敗ジョブ |
| KV | ○ | D1 実装（`WorkersD1KvStore`） |
| 署名検証 | ○ | 失敗時のログ、レート制限 |
| 鍵生成 | ○ | 秘密鍵の暗号化、KMS 代替 |

## 8. 連合先ごとの差分

| ソフトウェア | 注意点 |
|---|---|
| Mastodon | `EmojiReact` 非対応。引用は 4.5 以降。`FeatureRequest` など独自拡張 |
| Misskey | `EmojiReact`、`quote`、`_misskey_quote`、`reaction` を理解 |
| Pleroma / Akkoma | `EmojiReact`、`quoteUrl`。独自の `pleroma` 名前空間 |
| GoToSocial | Mastodon 互換。引用は独自実装 |
| Threads | AP 対応範囲が狭い。引用・リアクションは期待しない |
| Lemmy / Peertube | `Group` / `Video` など独自 Object。MVP では保存のみ |

**方針**

- 送信時に相手ソフトウェアを判定し、理解されない拡張は付けない。
- 受信時に未知のプロパティがあっても落とさず、`raw_json` に保存する。
- `@context` は既知のものだけ解決し、外部 JSON-LD の取得はキャッシュ + 制限付き。

## 9. エラーと冪等性

| 状況 | ステータス | 備考 |
|---|---|---|
| 署名なし / 不正 | 401 | `WWW-Authenticate: Signature` |
| Digest 不一致 | 401 | |
| 時刻ずれ | 401 | |
| 宛先がローカルでない | 202 | 処理せず受理 |
| 未対応 Activity | 202 | ログのみ |
| 重複 Activity | 202 | 冪等 |
| 対象が存在しない | 202 | 再送に備え 404 にしない |
| ドメインブロック | 202 | 相手に悟らせない |
| レート制限 | 429 | `Retry-After` |
| サーバーエラー | 500 | 再送される |

- `activities` テーブルの `uri` に UNIQUE 制約。
- 副作用は D1 の `batch()` でまとめ、途中失敗時は再試行可能にする。
- Queue の再試行は指数バックオフ。24 時間を超えたら `jobs` に残す。
