# セキュリティレビュー（現行実装）

- 対象: `91f2651` 時点の実装とワーキングツリー
- 方法: コードリーディング（動的ペネトレーションテストは未実施）
- 対象範囲: 認証、OAuth / MiAuth、ActivityPub 連合、Mastodon / Misskey API、メディア、ストリーミング、Cloudflare 設定
- 前提: 単独運営・小規模インスタンス。ただし公開連合と公開登録を有効にする場合は、以下を「許容済み」にしない限り危険

重大度の目安:

| 重大度 | 意味 |
|---|---|
| Critical | 未認証で個人データが読める、またはアカウント侵害・投稿改ざんに直結する |
| High | 認可・可視性の破綻、恒久的なトークン漏洩、連合経由の攻撃など |
| Medium | 条件付きの漏洩・DoS・フィッシング。運用設定で影響が変わる |
| Low | hardening / 情報漏洩 / 将来の事故の芽 |

> 注: `docs/inventory/implementation-status.md` は P0/P1 を「敵対的監査済み」としているが、本レビューでは P2 以降だけでなく、連合・認可・メディアに Critical / High が見つかっている。P0/P1 の監査範囲は「API の形と主要な可視性」に限られていると解釈すべき。

---

## 1. 結論

認証の土台（パスキー、トークンのハッシュ保存、OAuth の PKCE 対応、アクター鍵の AES-GCM 暗号化）は比較的堅実である。一方で、**認可（誰が何を読めるか）と連合入力の信頼境界が弱い**。

特に、公開連合を有効にする前に必ず直すべきものは次の 5 点:

1. **S-01 ストリーミングの内部ヘッダ偽装** — 未認証で他人の通知・ホームタイムライン（DM 含む）を購読できる
2. **S-02 `direct` がフォロワー全員に連合配信される** — DM がフォロワーに漏れる
3. **S-03 `/api/ap/get` / `/api/ap/show` が可視性を無視** — 非公開投稿を未認証で取得できる
4. **S-04 リモート `Create` が既存投稿を上書きできる** — 他人の投稿内容を差し替えられる
5. **S-05 SVG アップロードによる同一オリジン XSS** — トークン窃取・アカウント侵害につながる

これらは「設定で緩和」ではなくコード修正が必要である。修正までは `OPEN_REGISTRATIONS=true` と公開連合を有効にしないことを推奨する。

---

## 2. リスク一覧

| ID | 重大度 | 領域 | リスク |
|---|---|---|---|
| S-01 | Critical | ストリーミング | `X-Stream-Actor` 偽装で他人の通知・ホーム TL を購読 |
| S-02 | Critical | 連合 / 可視性 | `direct` の送信先がフォロワーコレクションになっている |
| S-03 | Critical | API / 可視性 | `ap/get`・`ap/show` が非公開投稿を返す |
| S-04 | Critical | 連合 / 整合性 | リモート `Create` の URI upsert で既存投稿を上書き |
| S-05 | Critical | メディア | SVG を同一オリジンで配信し、保存型 XSS |
| S-06 | High | 認可 | read スコープ未適用、`write:*` が全 write 権限になる |
| S-07 | High | 認可 | 一部の書き込み API に write / admin スコープ検査がない |
| S-08 | High | API / 可視性 | `users/reactions` が非公開投稿を露出 |
| S-09 | High | API / 可視性 | `notes/mentions` と mention 通知が非公開投稿を露出 |
| S-10 | High | API / 可視性 | 引用が引用元の非公開投稿をネストして返す |
| S-11 | High | 可用性 | レート制限・本文サイズ制限・容量クォータがない |
| S-12 | High | 可用性 / 保持 | activities・期限切れセッション・raw JSON の GC がない |
| S-13 | High | 認証 | Misskey トークンが無期限・失効不能。トークンが URL / ログに出る |
| S-14 | High | 認証 | MiAuth のセッション ID・permission・callback の検証が弱い |
| S-15 | High | モデレーション | block / mute / locked / ドメインブロック / 通報が機能しない |
| S-16 | High | XSS | リモート HTML を無加工で保存し、API でそのまま返す |
| S-17 | Medium | OAuth | PKCE が実際には必須になっていない |
| S-18 | Medium | OAuth | 動的クライアント登録が無制限。同意画面が redirect 先を出さない |
| S-19 | Medium | 設定 | `INSTANCE_ORIGIN` 未設定時の Host 依存と workers.dev の併存 |
| S-20 | Medium | 鍵管理 | アクター秘密鍵をブラウザから受け取る設計。ローテーションがない |
| S-21 | Low | 設定 | CORS が全オリジン許可（要件の許可リストと不一致） |
| S-22 | Low | 情報漏洩 | 統計・health が非公開投稿を含む/内部情報を出す |
| S-23 | Low | 認証 | 未使用の `X-Setup-Token` フォールバックが残っている |
| S-24 | Low | セッション | Cookie が `__Host-` でなく、ログアウトもない |
| S-25 | Low | 入力検証 | リモートの `url` / `website` のスキーム検証がない |
| S-26 | Low | 認可 | 停止ユーザーの既存トークンが join で除外されない |
| S-27 | Low | 情報漏洩 | `notes/show-partial-bulk` が可視性を見ずにリアクションを返す |
| S-28 | Low | サプライチェーン | dev / RC 依存の pin と脆弱性スキャン未設定 |

---

## 3. 詳細（Critical / High）

### S-01 ストリーミングの `X-Stream-Actor` 偽装（Critical）

**根拠**

- Worker は受信ヘッダをそのまま複製し、`x-stream-kind` だけを上書きする: [routes/streaming.ts:77](../src/routes/streaming.ts:77)
- トークンがない場合（Misskey は匿名接続を許可）は、クライアント由来の `x-stream-actor` を消さずに DO へ転送する: [routes/streaming.ts:80-98](../src/routes/streaming.ts:80)
- DO は `x-stream-actor` を信頼して `session.actorId` にする: [streaming.ts:60-67](../src/streaming.ts:60)
- `notify` は `session.actorId === payload.userId` で通知を配信する: [streaming.ts:188-200](../src/streaming.ts:188)
- `home` 配信も `session.actorId === payload.actorId` で自分宛の投稿を流す: [streaming.ts:155-170](../src/streaming.ts:155)

**攻撃**

1. `GET /streaming` に `Upgrade: websocket` と `X-Stream-Actor: <被害者の actor id>` を付けて接続する（ブラウザ外のクライアントでよい）。
2. `{"type":"connect","body":{"id":"main","channel":"main"}}` を送る。
3. 被害者の `main` 通知、`homeTimeline` / `main` の投稿（自分宛の `direct` を含む）が流れてくる。

actor id は `/api/users/show` や ActivityPub の actor 文書から公開情報として取得できる。ローカル actor の id は user id と同一なので、`notify` の `userId` 比較もそのまま成立する。

**影響**

未認証で、任意ユーザーの通知・ホームタイムライン・DM を購読できる。トークンもパスキーも不要。

**修正方針**

- 匿名接続では `x-stream-actor` を含む `x-stream-*` を必ず削除する。
- DO はクライアント由来ヘッダを信頼せず、Worker が署名した短命チケット（または DO 側で検証できる内部トークン）から actor を決める。
- Worker 経由の WebSocket 統合テスト（ヘッダ偽装が無効化されること）を追加する。

---

### S-02 `direct` がフォロワー全員に連合配信される（Critical）

**根拠**

- `noteAudience()` の `direct` が `followers` を返している: [ap/objects.ts:29-36](../src/ap/objects.ts:29)
- `sendPostCreate()` は可視性に関係なく `"followers"` に送る: [ap/outbound.ts:56-71](../src/ap/outbound.ts:56)
- ローカルの可視性判定では `direct` は投稿者だけ: [domain/visibility.ts:17-27](../src/domain/visibility.ts:17)

**何が起きるか**

ローカルで `visibility=direct`（Misskey の `specified`）を付けた投稿は、API 上は投稿者だけに見えるが、ActivityPub の `Create` は `to: <followers collection>` で配送される。リモートのフォロワーは自分のサーバー上でその投稿を見られる。つまり「DM のつもりがフォロワー全員に配られる」。

さらに、受信側の `direct` は `canViewPost` で投稿者以外を拒否するため、**送られてきた DM を宛先ユーザーが読めない**（メンションによる audience モデルがない）。送信も受信も壊れている。

**修正方針**

- `direct` の `to` を「メンションされた宛先」だけにする。そのためには mention / audience をデータモデルに持たせる。
- それができるまで `direct` / `specified` を API で拒否する（`followers` にフォールバックさせない）。
- 送信 audience のテストを追加する（`direct` が followers collection を含まないこと）。

---

### S-03 `ap/get` / `ap/show` が非公開投稿を返す（Critical）

**根拠**

- `findPostByUri()` の結果を可視性検査なしで `renderNote()` に渡している: [routes/misskey/ap.ts:18-36](../src/routes/misskey/ap.ts:18)
- `ap/show` は viewer に `null` を渡している: [routes/misskey/ap.ts:38-48](../src/routes/misskey/ap.ts:38)

**攻撃**

投稿の URI（ActivityPub の object id）を知っていれば、未認証で `/api/ap/get` または `/api/ap/show` に POST するだけで、`followers` / `direct` の本文・添付・引用先を取得できる。URI は連合先や通知、返信、外部リンクに含まれるため、秘匿値ではない。

**修正方針**

- `findVisiblePost(db, idOrUri, viewer)` を使い、見えない場合は 404。
- `ap/show` も `optionalActorId` で viewer を解決する。
- `notes/show` と同じ可視性テストを追加する。

---

### S-04 リモート `Create` による既存投稿の上書き（Critical）

**根拠**

- `handleCreate` は `attribution` が無い場合を許容し、送信 actor をそのまま採用する: [ap/inbox.ts:233-245](../src/ap/inbox.ts:233)
- `insertPost()` は `uri` の衝突時に `content_html` / `summary` / `sensitive` を UPDATE する: [db/tables/posts.ts:66-82](../src/db/tables/posts.ts:66)
- UPDATE 対象に `actor_id` / `visibility` / `is_local` は含まれない。

**攻撃**

1. 攻撃者は自分の actor を立て、HTTP Signature 付きで `Create` を送る。
2. `object.id` にローカル投稿の URI（例: `https://instance/users/alice/statuses/01...`）を指定し、`attribution` を省略する。
3. `handleCreate` は attribution チェックを通過し、`insertPost` の upsert が既存行の `content_html` を攻撃者の HTML で上書きする。
4. 行の `actor_id` は alice のままなので、**alice が投稿したように見える改ざん**になる。

`Note.id` のホストと actor のホストの一致も検査していないため、任意の URI を狙える。Mastodon API の `content` はこの `content_html` をそのまま返す: [api/mastodon/serializers.ts:145](../src/api/mastodon/serializers.ts:145)。

**修正方針**

- 受信 `Create` では「URI が既存なら actor が一致する場合だけ更新」する。一致しなければ破棄する。
- 受信経路は `onConflictDoNothing` を基本にし、`Update` だけが更新できるようにする。
- `attribution` を必須にし、`Note.id` のホストが actor のホストと一致することを検証する。
- 可能なら受信 HTML をサニタイズする（S-16）。

---

### S-05 SVG アップロードによる同一オリジン XSS（Critical）

**根拠**

- `inferType()` は `image/svg+xml` を許可し、クライアント指定の `File.type` をそのまま使う: [routes/misskey/drive.ts:27-45](../src/routes/misskey/drive.ts:27)
- 検査は `type.startsWith("image/")` だけ: [routes/misskey/drive.ts:79-80](../src/routes/misskey/drive.ts:79)
- マジックバイト検証はない（`imageSize()` は寸法を読むだけで、内容と MIME の一致を検査しない）。
- `/files/:id` は保存された `file.type` をそのまま `Content-Type` にして返す: [routes/files.ts:16-24](../src/routes/files.ts:16)
- アップロード可能形式として SVG をクライアントに広告している: [api/misskey/policies.ts:47-53](../src/api/misskey/policies.ts:47)

**攻撃**

攻撃者は `image/svg+xml` として `<script>` を含む SVG をアップロードし、`/files/<id>` の URL を被害者に開かせる。レスポンスはインスタンスと同一オリジンで、`/files` には CSP も `Content-Disposition: attachment` もない。トップレベルで開くと SVG 内のスクリプトが実行される。

同一オリジンで JS が動くと、Misskey 公式クライアントがブラウザ側に保持している認証情報を読む、UI を操作する、同一オリジンの API を叩く、といったことが可能になる。Cookie は HttpOnly でも、同一オリジンに保存されたトークンや DOM は守れない。

**修正方針**

- SVG を拒否する（`docs/requirements.md` の 9.3 も SVG 禁止としている）。
- `image/png` / `jpeg` / `gif` / `webp` / `avif` に限定し、マジックバイトとデコード結果を検証する。
- `/files` に `Content-Security-Policy: default-src 'none'; sandbox` と `Content-Disposition: attachment` を付ける。
- できればメディアを別オリジン（専用ホスト）から配信する。
- アップロードの統合テスト（SVG 拒否、偽装 MIME 拒否）を追加する。

---

### S-06 read スコープ未適用と `write:*` の過剰権限（High）

**根拠**

- `allowsWrite()` は `write` または `write:` で始まる任意のスコープを「書き込み可」とする: [lib/scopes.ts:60-71](../src/lib/scopes.ts:60)
- 読み取り系は `optionalActor()` / `requireAuth()` でトークンの存在だけを見て、`read` を検査しない: [routes/misskey/shared.ts:265-320](../src/routes/misskey/shared.ts:265)
- 設計書にも「読み取りスコープはまだ検査していません」と明記されている: [docs/design/auth.md](design/auth.md)

**影響**

- `read` を持たないトークン（`write` だけ、`follow` だけ）でも、そのユーザーが見られるすべての読み取り API を呼べる。
- MiAuth の `permission=write:notes` は「ノート書き込みだけ」の意図で承認されるが、`allowsWrite` によりプロフィール変更・Drive・削除など**すべての write** が可能になる。
- OAuth の `read` トークンも全読み取りが可能。スコープは同意画面の表示以上の意味を持っていない。

**修正方針**

- 読み取りエンドポイントで `read` / `read:*` を検査する。
- MiAuth の permission を既知の語彙に正規化し、`write:notes` → ノート書き込みだけ、のようにアクション単位へ写像する。
- 既存の `allowsWrite` の `startsWith("write:")` を、許可されたアクション集合の判定に置き換える。

---

### S-07 write / admin スコープ検査の漏れ（High）

**根拠**

- `PATCH /api/v1/accounts/update_credentials` は `requireUser` だけで write を要求しない: [routes/mastodon/accounts.ts:144-160](../src/routes/mastodon/accounts.ts:144)
- `POST /api/v1/markers` も認証だけ: [routes/mastodon/collections.ts:93-115](../src/routes/mastodon/collections.ts:93)
- `POST /api/i/notifications` は read トークンでも既読化する（既定 `markAsRead: true`）: [routes/misskey/users.ts:288-318](../src/routes/misskey/users.ts:288)
- `/api/admin/emoji/*` は `is_admin` だけを見て、`admin:write` を要求しない: [routes/misskey/emojis.ts:63-70](../src/routes/misskey/emojis.ts:63)

**影響**

- 読み取り専用の OAuth アプリがプロフィールを変更できる。
- 管理者の read トークン（第三者のアプリが発行したもの）がカスタム絵文字を追加・削除できる。
- 通知の既読状態が read トークンで変わる。

**修正方針**

- 状態を変える API は一貫して `requireWrite` / `requireWriteScope` を通す。
- 管理系は `is_admin` に加えて `admin:write` を要求する。
- 「読み取り専用トークンで write が 403 になる」統合テストを追加する。

---

### S-08 `users/reactions` が非公開投稿を露出（High）

**根拠**

- 任意ユーザーの reaction 先 ID を取得し、可視性フィルタなしで `renderNotes()` に渡している: [routes/misskey/users.ts:451-465](../src/routes/misskey/users.ts:451)
- `listReactedPostIds()` は `posts` の可視性を見ない: [db/tables/emoji-reactions.ts:124-146](../src/db/tables/emoji-reactions.ts:124)

**攻撃**

あるユーザーが自分の DM やフォロワー限定投稿にリアクションすると、`/api/users/reactions` にその投稿 ID が載り、本文まで返る。認証不要。相手がリアクションした投稿を公開タイムラインで見つける、あるいは ID を推測するだけで非公開投稿を読める。

**修正方針**

- `filterVisiblePosts(db, posts, viewer)` を通す。viewer を `optionalActorId` で解決する。
- 非公開投稿へのリアクションを一覧から除外する（または本人だけに返す）。

---

### S-09 `notes/mentions` / mention 通知の可視性漏れ（High）

**根拠**

- `notes/mentions` は本文の LIKE 結果を可視性フィルタなしで返す: [routes/misskey/notes.ts:459-470](../src/routes/misskey/notes.ts:459)
- 検索条件は `content_source LIKE '%@username%'` で、可視性条件も単語境界もない: [db/tables/posts.ts:377-395](../src/db/tables/posts.ts:377)
- ローカル投稿作成時、本文に `@name` があれば可視性に関係なく mention 通知を作る: [domain/note-notifications.ts:60-75](../src/domain/note-notifications.ts:60)
- 通知の描画は `loadNotificationViews()` → `loadPostViews()` で、投稿の可視性を再検査しない: [domain/views.ts:236-276](../src/domain/views.ts:236)

**攻撃**

- `@alice` を探すと `@alice2` を含む投稿もヒットする。
- フォロワー限定投稿や、第三者宛ての `direct` 投稿に `@alice` が含まれていると、alice は `notes/mentions` で本文を読める。
- 同じ経路で mention 通知が作られ、通知 API からも本文が読める。`direct` の宛先でないユーザーに通知が飛ぶケースがある。

**修正方針**

- mention を正規表現の単語境界で抽出し、`@user@host` の完全一致にする。
- mention 通知・`notes/mentions` の両方で `canViewPost` / `filterVisiblePosts` を通す。
- `direct` は mention audience が実装されるまで通知も含めて無効化する。

---

### S-10 引用が引用元の非公開投稿を返す（High）

**根拠**

- 引用（text + renoteId）の可視性は返信親からしか継承せず、引用元の可視性を見ない。既定は `public`: [domain/notes.ts:71-121](../src/domain/notes.ts:71)
- `PostView.renote` は `renote_id` から無条件にロードされる: [domain/views.ts:159-176](../src/domain/views.ts:159)
- renote 先のクエリに可視性条件がない: [db/read-models/post-page.ts:118-124](../src/db/read-models/post-page.ts:118)
- Misskey シリアライザは `view.renote` をそのままネストする: [api/misskey/present.ts:59-73](../src/api/misskey/present.ts:59)

**攻撃**

フォロワーがフォロワー限定投稿を引用し、引用側を public で投稿する。引用を読める全員に、ネストされた引用元の本文が返る。引用元の可視性は検査されない。

**修正方針**

- 引用の可視性は引用元の可視性以上に制限する（public 引用を拒否 or followers に落とす）。
- `loadPostViews` / `presentNote` でネストする renote を viewer の可視性でフィルタする。
- 引用の可視性テストを追加する。

---

### S-11 レート制限・本文サイズ制限・容量クォータがない（High）

**根拠**

- `bodyLimit` は `/api/*` だけ: [app.ts:150-163](../src/app.ts:150)
- `/inbox`、`/login/*`、`/oauth/*`、`/miauth/*` は本文サイズ制限なし。`/login/register/verify` は登録が閉じていても JSON パースが先に走る: [routes/auth/login.ts:145-160](../src/routes/auth/login.ts:145)
- アプリケーションコードにレート制限ミドルウェアはない。`rateLimitFactor` は Misskey の表示用定数のみ: [api/misskey/policies.ts:39](../src/api/misskey/policies.ts:39)
- 未認証で状態を書き込める入口がある:
  - `POST /api/v1/apps`（OAuth クライアント登録）: [routes/mastodon/apps.ts:90-120](../src/routes/mastodon/apps.ts:90)
  - `POST /api/signin-with-passkey`（1 回目で challenge 作成）
  - `GET /miauth/:session`（セッション作成）: [routes/auth/miauth.ts:75-110](../src/routes/auth/miauth.ts:75)
  - `POST /login/options` / `/login/register/options`（challenge 作成）
- Drive の容量はポリシー表示だけで、実装上のクォータがない: [api/misskey/policies.ts:27-28](../src/api/misskey/policies.ts:27)
- registry の value は任意の JSON で、上限がない: [schemas.ts:35-48](../src/api/misskey/schemas.ts:35)
- WebSocket は接続数・チャネル数・メッセージ数の上限がない。`connect` のたびに Map が増える: [streaming.ts:100-120](../src/streaming.ts:100)

**影響**

- 少なくとも `/api/v1/apps`（フォーム）と `/miauth/:session`（img）は、クロスサイトの HTML だけで未認証の書き込みを大量に発生させ、D1 / KV / R2 の無料枠を枯渇させられる。
- `/inbox` に巨大な JSON-LD を送ると、署名検証・JSON-LD 展開・D1 書き込みで CPU / メモリを消費する。
- 1 ユーザーが 10MB のファイルを無制限にアップロードできる。registry も無制限。
- 匿名 WebSocket を大量に張ると、単一ハブ DO のメモリと fan-out CPU を消費する。

**修正方針**

- 全ルートに共通の本文サイズ制限を置く（特に `/inbox`、`/login/*`、`/oauth/*`、`/miauth/*`）。
- Cloudflare の Rate Limiting / DO ベースの制限を、認証・書き込み・読み取り・メディア・WebFinger・inbox に導入する（`docs/requirements.md` 9.3 の想定値）。
- Drive の合計容量、registry のサイズ、アプリ登録数、WebSocket 接続数・チャネル数に上限を設ける。
- 送信元ドメイン単位の inbox 制限と、`activities` の保持期間を設ける。

---

### S-12 連合データ・期限切れセッションの GC がない（High）

**根拠**

- すべての受信 Activity の raw JSON を保存している: [ap/inbox.ts:81-95](../src/ap/inbox.ts:81)
- `activities` を削除するコードがない。cron / scheduled handler もない: [cloudflare.config.ts:86-93](../cloudflare.config.ts:86)
- 期限切れ MiAuth / login session の削除関数は定義されているが、呼び出しがない: [db/tables/auth.ts:167-215](../src/db/tables/auth.ts:167)
- remote post の `raw_json` はソフト削除後も残る: [db/schema.ts:239](../src/db/schema.ts:239)

**影響**

- D1 の容量と行数が単調増加する。無料枠では連合の受信量しだいで枯渇する。
- 期限切れセッションが残ることは、プライバシー保持の観点でも望ましくない。
- raw JSON は本文のコピーでもあり、削除・編集の反映漏れになる。

**修正方針**

- Cron / Queue で `activities`、期限切れ `miauth_sessions` / `login_sessions`、削除済み投稿の `raw_json` を定期的に削除する。
- 受信 raw JSON はデバッグ用途に限定し、保持期間を決める（または保存しない）。
- 削除・編集時に raw JSON も更新・削除する。

---

### S-13 トークンの寿命・失効・ログ漏洩（High）

**根拠**

- OAuth アクセストークンは 10 年、リフレッシュは 90 日: [lib/oauth.ts:41-44](../src/lib/oauth.ts:41)
- Misskey トークンは有効期限なし・個別失効 API なし: [domain/tokens.ts:10-30](../src/domain/tokens.ts:10)
- ログアウト / セッション一覧 / 全失効のエンドポイントがない。
- ストリーミングは `access_token` / `i` をクエリから読む: [routes/streaming.ts:80-82](../src/routes/streaming.ts:80)
- Workers の invocation log は URL（クエリを含み得る）を保持する設定になっている: [cloudflare.config.ts:23-33](../cloudflare.config.ts:23)

**影響**

- トークンが 1 回漏れると、実質永久に使える。パスキーを再登録しても既存トークンは無効にならない。
- WebSocket の URL が Cloudflare のログ・アクセスログ・ブラウザ履歴に残り、トークンが漏れる。
- 端末を紛失した場合に、その端末のトークンだけを失効させられない。

**修正方針**

- トークンに有効期限を設け、リフレッシュ / ローテーションを導入する。
- Misskey トークンの失効 API（本人用）とログアウトを追加する。
- ストリーミングは短命チケット（ワンタイム）を発行し、クエリに恒久トークンを置かない。
- ログではクエリの `access_token` / `i` をマスクする。

---

### S-14 MiAuth のセッション・permission・callback（High）

**根拠**

- セッション ID は 1〜128 文字の `[A-Za-z0-9_-]` で、クライアントが自由に決められる: [api/miauth/params.ts:11-15](../src/api/miauth/params.ts:11)
- `permission` は語彙検証せず、そのまま保存・表示・トークンに付与する: [api/miauth/params.ts:35-59](../src/api/miauth/params.ts:35)
- callback は `http` も許可する: [api/miauth/params.ts:20-28](../src/api/miauth/params.ts:20)
- 同意画面はアプリ名とスコープだけで、callback のホストを表示しない: [ui/consent.ts:44-75](../src/ui/consent.ts:44)
- 承認後のリダイレクトは callback に `?session=` を付けるだけ: [routes/auth/miauth.ts:236-246](../src/routes/auth/miauth.ts:236)
- `/api/miauth/:session/check` は CORS `*` で、セッション ID だけでトークンを取得できる: [app.ts:76-84](../src/app.ts:76)

**影響**

- クライアントが短い / 推測可能なセッション ID を使うと、第三者が `/check` をポーリングしてトークンを奪える。
- `http` callback は平文でセッション ID を運ぶ。ネットワーク上で盗まれると、正規クライアントより先に `/check` を叩ける。
- `permission=write:notes` のような表示でも、実際には全 write 権限（S-06）。
- callback 先が見えないため、攻撃者が用意した callback に誘導するフィッシングが成立する。

**修正方針**

- セッション ID を UUIDv4 など十分なエントロピーに限定する。
- callback は https のみ（localhost 例外）。http は拒否する。
- permission を Misskey の既知語彙に限定し、実際の権限へ厳密に写像する。
- 同意画面に callback のオリジンとアプリの実体を表示する。
- GET でのセッション作成をやめ、POST + CSRF にする（または短命の使い捨てにする）。

---

### S-15 block / mute / locked / ドメインブロック / 通報が機能しない（High）

**根拠**

- block / unblock / mute / unmute 自体が未実装で、`blocks` / `mutes` は一覧取得だけ。可視性・タイムライン・inbox・通知・ストリーミングのどこにも適用されない: [routes/mastodon/collections.ts:59-80](../src/routes/mastodon/collections.ts:59)
- `hasRelation()` は関係表示にしか使われていない: [domain/views.ts:344-356](../src/domain/views.ts:344)
- `is_locked` は保存・表示されるが、フォロー承認には使われない: [api/misskey/serializers.ts:81](../src/api/misskey/serializers.ts:81)
- ローカルへのフォローは無条件に `accepted`: [domain/interactions.ts:223-255](../src/domain/interactions.ts:223)
- リモートからの Follow も無条件に `accepted` で保存し、Accept を返す: [ap/inbox.ts:118-165](../src/ap/inbox.ts:118)
- ドメインブロック・サイレンス・通報の実装がない。

**影響**

- 嫌がらせ・スパムを止められない。ユーザーはブロックできず、仮に DB に block 行を作っても相手の投稿・通知・リアクションは届く。
- `is_locked=true` にしてもフォローは自動承認され、フォロワー限定投稿が配られる。ユーザーはロックが効いていると誤解する。
- 公開連合では、任意のリモートアクターがフォローしてフォロワー限定投稿を収集できる。

**修正方針**

- block / mute を可視性判定、タイムライン、inbox、通知、ストリーミングのすべてに適用する。
- `is_locked` のアカウントは Follow を `pending` にし、承認フローを実装する。
- ドメインブロック / サイレンス / 通報を最低限実装する（公開連合の前提）。

---

### S-16 リモート HTML を無加工で保存・返却（High / Medium）

**根拠**

- 受信 Note の `content` / `summary` をそのまま保存する: [ap/parse.ts:80-95](../src/ap/parse.ts:80)
- Mastodon API は `content_html` をそのまま `content` として返す: [api/mastodon/serializers.ts:145](../src/api/mastodon/serializers.ts:145)
- Misskey API はリモート actor の `summary` を `description` として返す: [api/misskey/serializers.ts:90](../src/api/misskey/serializers.ts:90)
- Misskey の `text` は `content_html` を正規表現でタグ除去したもの: [api/misskey/serializers.ts:152](../src/api/misskey/serializers.ts:152)、[lib/html.ts:35-43](../src/lib/html.ts:35)

**影響**

- Mastodon API の `content` は攻撃者が制御する HTML である。Mastodon 公式クライアントはサニタイズするが、互換クライアントや将来の WebUI が `v-html` 等で描画すると保存型 XSS になる。
- `htmlToText()` はタグ除去後に実体参照を復号するため、`&lt;script&gt;` がテキストとして `<script>` に戻る。MFM 側のエスケープに依存した危険な変換である。
- S-04 の上書きと組み合わさると、ローカル投稿の `content_html` にも攻撃者 HTML が入る。

**修正方針**

- 受信時に許可リスト方式でサニタイズする（`<p>`, `<br>`, `<a>` など最小限）。
- サニタイズをクライアントに委ねるなら、API ドキュメントで明示し、サーバー側の HTML 描画を禁止する。
- `htmlToText` を「タグ除去 → エンティティ復号」の順から、テキストとして安全な変換に置き換える。
- `script` / `img onerror` / `javascript:` を含むフィクスチャでテストする。

---

## 4. Medium

### S-17 PKCE が必須になっていない

設計書は「PKCE 必須・S256 のみ」としているが、`normalizeAuthorization()` は `request.codeChallenge` の有無を検査していない: [routes/auth/oauth.ts:130-200](../src/routes/auth/oauth.ts:130)。

`@cloudflare/workers-oauth-provider` は public client（`token_endpoint_auth_method=none`）にだけ PKCE を要求し、`createClient()` の既定は `client_secret_basic` である。本実装の `/api/v1/apps` はこの既定を使うため、**code_challenge なしの認可リクエストが通る**。認可コード横取りに対する防御が設計より弱い。

**対応**: `request.codeChallenge == null` または `codeChallengeMethod !== "S256"` を `invalid_request` で拒否する。テストを追加する。

### S-18 動的クライアント登録の乱用と同意画面のフィッシング

`POST /api/v1/apps` は未認証・レート制限なしで、任意の `client_name` と redirect URI を持つクライアントを作れる: [routes/mastodon/apps.ts:90-120](../src/routes/mastodon/apps.ts:90)。同意画面はアプリ名とスコープだけを表示し、redirect 先ホストを表示しない: [ui/consent.ts:14-42](../src/ui/consent.ts:14)。

攻撃者は「Mastodon for iPhone」のような名前のクライアントを作り、同意させてコードを自分の callback に受け取れる。また、KV / D1 の書き込みを大量に発生させられる。`website` もスキーム検証なしで保存・返却される: [domain/apps.ts:98-107](../src/domain/apps.ts:98)。

**対応**: 登録のレート制限、未使用クライアントの GC、同意画面への redirect ホスト表示、`website` の `https` 限定。

### S-19 `INSTANCE_ORIGIN` 未設定時の Host 依存

`resolveOrigin()` は設定がなければリクエストの origin を返す: [lib/origin.ts:8-16](../src/lib/origin.ts:8)。workers.dev も既定で有効: [cloudflare.config.ts](../cloudflare.config.ts)。

`INSTANCE_ORIGIN` が未設定・誤設定だと、Actor URI、WebAuthn の RP ID / origin、OAuth issuer、メディア URL、署名の keyId がリクエストの Host に依存する。Queue はリクエストがないため `http://localhost:8787` にフォールバックする: [queue.ts:14-24](../src/queue.ts:14)。

**対応**: 本番では `INSTANCE_ORIGIN` を必須にし、未設定なら起動時に失敗させる。workers.dev を無効化するか、別オリジンとして明示的に扱う。`resolveOrigin` で https とホストの妥当性を検証する。独自ドメイン運用の全体像は [custom-domain.md](./custom-domain.md) を参照。

### S-20 クライアント生成のアクター秘密鍵

登録時にブラウザが RSA / Ed25519 の秘密鍵 JWK を作り、`/login/register/verify` に 1 回送る: [routes/auth/login.ts:145-160](../src/routes/auth/login.ts:145)、[ap/keys.ts:193-218](../src/ap/keys.ts:193)。サーバーは `USER_KEK` で AES-GCM 暗号化して保存する。

設計上のトレードオフ（Worker の CPU 制限回避）だが、次のリスクが残る:

- リクエスト本文に秘密鍵が含まれる。本文ログ・APM・プロキシで漏れないことを運用で保証する必要がある。
- サーバー侵害時に `USER_KEK` と DB が揃うと全鍵が復号される。
- 鍵ローテーション・バージョニングがない。`USER_KEK` を変えると署名できなくなる。
- クライアントが生成した鍵の「所有証明」はない（サーバーは JWK の形式だけを見る）。

**対応**: 本文ログ禁止を明文化・テストする。鍵バージョンとローテーションを設計する。可能ならサーバー側生成 + 非同期処理に移す。

---

## 5. Low / 補足

| ID | 内容 | 根拠 |
|---|---|---|
| S-21 | CORS が `origin: "*"`。Bearer トークン前提なので資格情報の自動送信はないが、要件の許可リスト方式ではない | [app.ts:70-84](../src/app.ts:70) |
| S-22 | `/health` が DB 状態と origin を返す。instance stats / charts / hashtag counts は非公開投稿を含む | [routes/health.ts:9-31](../src/routes/health.ts:9)、[db/read-models/instance-stats.ts:35-65](../src/db/read-models/instance-stats.ts:35) |
| S-23 | `bearerToken()` に未使用の `X-Setup-Token` フォールバックが残る。将来の管理 API が誤って使うと危険 | [lib/http.ts:5-12](../src/lib/http.ts:5) |
| S-24 | セッション Cookie は `milight_session` で `__Host-` なし。`Secure` は origin が https のときだけ。ログアウトがない | [lib/session.ts:19-29](../src/lib/session.ts:19) |
| S-25 | リモート actor の `url` / `icon_url`、アプリの `website` のスキーム検証がない。クライアントが `href` に使うと `javascript:` になり得る | [ap/parse.ts:39-48](../src/ap/parse.ts:39) |
| S-26 | `findTokenAuthByHash` は `is_suspended` を見ない。停止ユーザーの既存トークンが join で通る（停止 API は未実装） | [db/tables/auth.ts:35-48](../src/db/tables/auth.ts:35) |
| S-27 | `notes/show-partial-bulk` は可視性を見ず、任意 ID のリアクション情報を返す（本文は返さない） | [routes/misskey/notes.ts:220-245](../src/routes/misskey/notes.ts:220) |
| S-28 | Fedify は dev pin、Hono 5.0.0、TypeScript 7 RC、cf RC。`bun audit` / Dependabot などの継続的スキャンがない | [package.json](../package.json) |
| S-29 | `.dev.vars` / `.dev.vars.test` が 0644（追跡はされていない）。ローカル秘密の取り扱い | `.gitignore` |

---

## 6. 既に効いている対策

- パスキーのみ・ユーザー検証必須・discoverable credential・RP origin 検証・チャレンジ単回消費: [lib/webauthn.ts:40-100](../src/lib/webauthn.ts:40)、[db/tables/passkeys.ts:105-145](../src/db/tables/passkeys.ts:105)
- トークンは SHA-256 ハッシュで保存、比較は定数時間: [lib/crypto.ts:55-75](../src/lib/crypto.ts:55)
- アクター鍵は RSA 2048bit / RS256・Ed25519 に制限し、公開鍵を秘密鍵から導出。秘密鍵は AES-GCM: [ap/keys.ts:105-218](../src/ap/keys.ts:105)
- Fedify の HTTP Signature 検証は明示的に無効化されていない。`build()` に `skipSignatureVerification` / `allowPrivateAddress` を渡しておらず、private address 遮断と 1 時間の時刻窓が既定: [ap/federation.ts:185-196](../src/ap/federation.ts:185)
- Auth ページの CSP nonce、`frame-ancestors 'none'`、`form-action 'self'`: [app.ts:95-125](../src/app.ts:95)
- CSRF ミドルウェアをフォーム系に適用。Cookie は HttpOnly / SameSite=Lax: [app.ts:165-172](../src/app.ts:165)
- `return_to` のオープンリダイレクト対策: [ui/passkey.ts:22-30](../src/ui/passkey.ts:22)
- OAuth は redirect URI 完全一致、アプリ別スコープの絞り込み、クライアントシークレットのハッシュ保存: [routes/auth/oauth.ts:130-200](../src/routes/auth/oauth.ts:130)
- SQL は Drizzle のパラメータ化で、生 SQL への文字列連結は見当たらない。
- 秘密情報のコミットなし（`.dev.vars*` は ignore、追跡は `.dev.vars.example` のみ）。
- エラーは 5xx の内部詳細をマスクし、request id で追跡できる: [lib/errors.ts:75-95](../src/lib/errors.ts:75)

---

## 7. 推奨対応順

### P0（公開連合・公開登録の前）

1. S-01 `x-stream-actor` の削除と DO の信頼境界の修正
2. S-02 `direct` の連合送信を止める（実装まで API でも拒否）
3. S-03 `ap/get` / `ap/show` の可視性検査
4. S-04 受信 `Create` の upsert と attribution / host 検証
5. S-05 SVG 拒否・マジックバイト検証・`/files` の CSP / attachment
6. S-06 / S-07 read / write / admin スコープの適用
7. S-11 / S-12 レート制限・本文サイズ・クォータ・保持期間

### P1（公開前に強く推奨）

8. S-08 / S-09 / S-10 の可視性修正
9. S-13 / S-14 トークン失効・MiAuth 強化・ログマスク
10. S-15 モデレーション（block / mute / locked / ドメインブロック / 通報）
11. S-16 リモート HTML のサニタイズ
12. S-17 PKCE 必須化
13. S-19 `INSTANCE_ORIGIN` の必須化

### P2（継続的）

14. S-18 クライアント登録の制限
15. S-20 鍵ローテーション
16. S-21〜S-29 の hardening
17. 敵対的テスト: 可視性の PBT、受信 Activity の fuzz、WebSocket のヘッダ偽装テスト、inbox のサイズ・レート制限テスト、SVG / MIME 偽装テスト

---

## 8. 本レビューの限界

- 動的ペネトレーションテストは未実施。コード上の経路と設定の読解に基づく。
- Fedify / `@cloudflare/workers-oauth-provider` の内部挙動は、依存パッケージの実装を読んだ範囲で判断した。バージョン更新で変わり得る。
- Cloudflare Access / WAF / Bot Fight / Rate Limiting の本番設定はリポジトリ外。これらが有効でも、本レポートのアプリケーション層の指摘は解消されない。
- `docs/inventory/implementation-status.md` の「P0/P1 は敵対的監査済み」は、本レポートの Critical / High をカバーしていない。
- 本レポートは修正を含まない。修正時は `AGENTS.md` の互換性・管理 API・CLI に関する制約に従うこと。

---

## 9. 参照

- [認証設計](design/auth.md)
- [要件定義 9.3 セキュリティ](requirements.md)
- [実装状況](inventory/implementation-status.md)
- [ActivityPub 棚卸し](inventory/activitypub.md)
- [エラーハンドリング](design/error.md)
- [計測・プロファイリング](design/observability.md)
