<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# セキュリティ監査（2026-12-13 時点）

- 対象: `bdbc530`（`feat(invite): implement P1.5 invite endpoints`）と未追跡の `docs/`
- 方法: コードリーディング、`bun audit`、既存テストの確認、一部レスポンスヘッダの実測
- 制約: 動的ペネトレーションテスト、Cloudflare 本番環境（WAF / Rate Limiting / Access）の設定確認は未実施
- 前提: 単独運営・小規模インスタンス。ただし「公開連合を有効にする」「公開登録を有効にする」場合の安全性で評価

重大度の目安:

| 重大度 | 意味 |
|---|---|
| Critical | 未認証で個人データが読める、またはアカウント侵害・投稿改ざんに直結する |
| High | 認可・可視性の破綻、恒久的なトークン漏洩、連合経由の攻撃など |
| Medium | 条件付きの漏洩・DoS・フィッシング。運用設定で影響が変わる |
| Low | hardening / 情報漏洩 / 将来の事故の芽 |

---

## 1. 結論

認証の土台は堅実である。パスキーのみ・ユーザー検証必須、トークンの SHA-256 ハッシュ保存、Actor 秘密鍵の AES-GCM 暗号化、Fedify の HTTP Signature / Digest / 時刻窓 / keyId と actor の束縛、`direct` の個別配送、`ap/get`・`ap/show` の可視性検査、受信 `Create` の insert-only と host 検査は、いずれも現行コードで確認できた。

一方で、**「誰が何を読めるか」と「連合から受け取ったデータをどこまで信頼するか」が弱い**。特に公開連合の前に必ず直すべきものは次の 4 点である。

1. **SEC-01 ストリーミングの `X-Stream-Actor` 偽装** — 未認証で他人の通知・ホームタイムライン・DM を購読できる
2. **SEC-02 SVG アップロードによる同一オリジン XSS** — アカウント侵害に直結する
3. **SEC-03 受信引用が非公開ローカル投稿をネストして公開** — フォロワー限定/DM の本文が未認証で読める
4. **SEC-05 mention 通知が可視性を無視** — 非受信者にフォロワー限定/DM の本文が返る

これらは「設定で緩和」ではなくコード修正が必要である。修正までは `OPEN_REGISTRATIONS=true` と公開連合を有効にしないことを推奨する。

---

## 2. リスク一覧

| ID | 重大度 | 領域 | リスク | 旧ID |
|---|---|---|---|---|
| SEC-01 | Critical | ストリーミング | `X-Stream-Actor` 偽装で他人の通知・ホーム TL を購読 | S-01 |
| SEC-02 | Critical | メディア | SVG を同一オリジンで配信し、保存型 XSS | S-05 |
| SEC-03 | High | 連合 / 可視性 | 受信 Quote が非公開ローカル投稿をネスト | S-10 残存 |
| SEC-04 | High | 認可 | `write:*` が全 write、read スコープ未適用 | S-06 |
| SEC-05 | High | 通知 / 可視性 | mention 通知が非公開投稿の本文を返す | S-09 残存 |
| SEC-06 | High | 可用性 | レート制限・クォータ・WS 上限がない | S-11 |
| SEC-07 | High | 認証 | トークンが実質永久・失効不能・URL に出る | S-13 |
| SEC-08 | High | 認証 | MiAuth のセッション ID / permission / callback が弱い | S-14 |
| SEC-09 | High | モデレーション | block / mute / ドメインブロック / 通報が機能しない | S-15 |
| SEC-10 | High | XSS | リモート HTML / URL を無加工で保存・返却 | S-16, S-25 |
| SEC-11 | High | 認可 | 管理系・一部 write にスコープ検査がない | S-07 |
| SEC-12 | High | 保持 / 可用性 | activities・期限切れセッション・raw JSON の GC がない | S-12 |
| SEC-13 | Medium | 認可 | お気に入り/ブックマークが現在の可視性を再検査しない | 新規 |
| SEC-14 | Medium | プライバシー | フォロー/フォロワー一覧の公開設定を迂回できる | 新規 |
| SEC-15 | Medium | 可視性 | Mastodon 返信が親の可視性を広げられる | 新規 |
| SEC-16 | Medium | OAuth | PKCE が実質必須でない | S-17 |
| SEC-17 | Medium | OAuth | 動的クライアント登録が無制限、同意画面が redirect 先を出さない | S-18 |
| SEC-18 | Medium | SSRF / 可用性 | `/proxy` がオープンプロキシ兼 SSRF 入口 | 新規 |
| SEC-19 | Medium | 連合 / スパム | 任意の連合アクターが公開 TL に投稿を注入できる | 新規 |
| SEC-20 | Medium | 招待 | 招待能力・上限・期限の設計が弱い | 新規 |
| SEC-21 | Medium | 入力検証 | リモート reaction / poll / emoji / actor fields に長さ制限がない | 新規 |
| SEC-22 | Medium | サプライチェーン | 本番に dev/RC 依存、既知脆弱性、監査自動化なし | S-28 |
| SEC-23 | Low | XSS 多層防御 | プロフィール等の HTML に CSP がない | 新規 |
| SEC-24 | Low | セッション | `__Host-` なし・ログアウトなし | S-24 |
| SEC-25 | Low | 設定 | 未使用の `X-Setup-Token` フォールバック | S-23 |
| SEC-26 | Low | 情報漏洩 | `/health` が origin と DB 状態を返す | S-22 |
| SEC-27 | Low | 設定 | CORS が全オリジン許可 | S-21 |
| SEC-28 | Low | 設定 | `INSTANCE_ORIGIN` 未設定時の Host 依存（残存） | S-19 |
| SEC-29 | Low | 鍵管理 | 鍵ローテーション / KEK バージョニングがない | S-20 |
| SEC-30 | Low | プライバシー | 統計・タグ・チャートが非公開投稿を含む | S-22 |
| SEC-31 | Low | メディア | 削除・センシティブ指定がキャッシュに残る | 新規 |
| SEC-32 | Low | 認証 | 停止ユーザーの既存トークンを検査しない | S-26 |
| SEC-33 | Low | 招待 | 招待コードが URL / ログに残る | 新規 |
| SEC-34 | Low | 登録 | 重複 credential でアカウントだけが残る | 新規 |
| SEC-35 | Low | 入力検証 | `mentionLimit` / fileIds 件数などが未強制 | 新規 |
| SEC-36 | Low | 連合 | NodeInfo 取得が redirect follow・サイズ上限なし | 新規 |
| SEC-37 | Low | ローカル秘密 | `.dev.vars` が 0644 | S-29 |
| SEC-38 | Low | テスト | 上記 Critical/High の回帰テストがない | 新規 |

---

## 3. Critical

### SEC-01 ストリーミングの `X-Stream-Actor` 偽装（Critical / S-01 未修正）

**根拠**

- Worker は受信ヘッダをそのまま複製し、`x-stream-kind` だけを上書きする: `src/routes/streaming.ts:77-78`
- Misskey の `/streaming` は匿名接続を許可しており、トークンがない場合も `x-stream-actor` を削除せず DO へ転送する: `src/routes/streaming.ts:71-98`
- DO は `x-stream-actor` をそのまま `session.actorId` に採用する: `src/streaming.ts:80-88`
- 通知は `session.actorId === payload.userId` で配信する: `src/streaming.ts:201-207`
- ホーム配信は `session.actorId === payload.actorId` を self として扱う: `src/streaming.ts:167-175`
- ローカル actor id は user id と同一: `src/domain/actors.ts:29-30`

**攻撃**

1. `GET /streaming` に `Upgrade: websocket` と `X-Stream-Actor: <被害者の actor id>` を付け、トークンなしで接続する。
2. `{"type":"connect","body":{"id":"main","channel":"main"}}` を送る。
3. 被害者の通知（mention・リアクション・DM 本文を含み得る）と、`main` / `homeTimeline` の投稿（自分宛の `direct`・フォロワー限定を含む）が流れる。

actor id は `/api/users/show` の `id` や ActivityPub actor URI の末尾として公開情報である。

**影響**

未認証で任意ユーザーの通知・ホームタイムライン・DM を購読できる。トークンもパスキーも不要。

**修正**

- 匿名・認証済みを問わず、`upgrade()` の先頭で `headers.delete("x-stream-actor")` する。認証成功後のみ設定する。
- DO はクライアント由来ヘッダを信頼せず、Worker が HMAC 署名した短命チケット（actor id + 期限 + nonce）から actor を決める。
- ルート経由で `X-Stream-Actor` を偽装しても無効化される統合テストを追加する。既存テストは DO を直接叩いてヘッダを渡しており、この穴を検出できない: `test/routes/streaming.integration.test.ts:189-192`

### SEC-02 SVG アップロードによる同一オリジン XSS（Critical / S-05 未修正）

**根拠**

- `inferType()` は `image/svg+xml` を許可し、クライアント指定の `File.type` をそのまま使う: `src/routes/misskey/drive.ts:27-47`
- 検査は `type.startsWith("image/")` だけ: `src/routes/misskey/drive.ts:79-82`
- マジックバイト検証はない。`imageSize()` は寸法を読むだけで、内容と MIME の一致を検査しない: `src/routes/misskey/drive.ts:84-88`
- `/files/:id` は保存された `file.type` をそのまま `Content-Type` にして返す: `src/routes/files.ts:118-132`
- `/files` には CSP も `Content-Disposition` もない。CSP は `/login`・`/miauth`・`/oauth/authorize` のみ: `src/app.ts:107-132`
- SVG をクライアントに広告している: `src/api/misskey/policies.ts:47-54`
- 要件は SVG 拒否を求めている: `docs/requirements.md` 9.3

**攻撃**

1. `<script>` を含む SVG を `Content-Type: image/svg+xml` でアップロードする（認証＋write スコープのみ）。
2. 返却された `/files/<id>` を投稿・DM・プロフィールで共有し、被害者に直接開かせる。
3. SVG 文書として同一オリジンで JS が実行される（`<img>` 経由では動かないが、トップレベル遷移で動く）。

**影響**

同一オリジン JS により、Misskey クライアントがブラウザに保持するトークン（localStorage 等）を窃取できる。同一オリジンなので CSRF 検査（Origin 一致）も通過し、`/miauth/<id>` の同意を自動承認して `/api/miauth/<id>/check` で新規トークンを取得する、といったアカウント完全掌握が成立する。`/files` に CSP がないため外部送信も自由である。

**修正**

- SVG を拒否する（`policies.ts` の広告も削除）。
- `image/png` / `jpeg` / `gif` / `webp` / `avif` に限定し、マジックバイトとデコード結果を検証する。`imageSize()` が `null` の場合は拒否する。
- `/files` に `Content-Security-Policy: default-src 'none'; sandbox` と、ラスタ以外は `Content-Disposition: attachment` を付ける。
- できればメディアを別オリジン（専用ホスト）から配信する。
- SVG 拒否・MIME 偽装拒否の統合テストを追加する。

---

## 4. High

### SEC-03 受信 Quote が非公開ローカル投稿をネストして公開（High / S-10 の受信経路）

**根拠**

- `handleCreate` はリモート Note の `quoteUrl` / `quote` を `findPostByUri` で解決し、可視性・削除を検査せず `renote_id` に保存する: `src/ap/inbox.ts:381-403`
- 表示側は renote を ID だけでロードし、`deleted_at` も可視性も検査しない: `src/db/read-models/post-page.ts:119-124`
- `loadPostViews` は取得した renote を無条件にネストする: `src/domain/views.ts:346-364`
- Misskey シリアライザはネストした `renote` の本文・添付をそのまま返す: `src/api/misskey/present.ts:107-114`、`src/api/misskey/serializers.ts:147-151`
- 匿名で読める global timeline がこのビューを返す: `src/routes/misskey/notes.ts:553-582`

**攻撃**

1. リモート攻撃者（任意の連合アクター）が、フォロワー限定/DM のローカル投稿 URI を知得する（受信者・転送された引用・返信通知などから容易）。
2. `to: [Public]` の `Create` に `quoteUri: <そのローカル投稿URI>` を入れて `/inbox` へ署名付き配送する。
3. `handleCreate` は対象の可視性を確認せず `renote_id` を保存する。
4. 未認証の `POST /api/notes/show` または `/notes/global-timeline` で、ネストされた `renote.text`・添付 URL が返る。

**影響**

フォロワー限定投稿・DM の本文/添付が、フォロー関係のない未認証の読者へ公開される。削除済み投稿も同様に露出し得る。ローカル作成経路（`clampRenoteVisibility`）は修正済みだが、受信経路が同種の可視性破綻を残している。

**修正**

- `handleCreate` で `quoted` に `canViewPost(db, quoted, sender.id)` を要求し、`public` / `unlisted` 以外は拒否する（または引用側の可視性を引用先以下にクランプする）。
- `loadPostViews` / `presentNote` で viewer による `renote` の可視性フィルタと `deleted_at` 除外を行う。
- 回帰テスト（フォロワー限定/DM の引用が 404 になること）を追加する。

### SEC-04 `write:*` が全 write、read スコープ未適用（High / S-06 未修正）

**根拠**

- `allowsWrite()` は `write` または `write:` で始まる任意のスコープを「全 write」とみなす: `src/lib/scopes.ts:60-63`
- MiAuth の `permission` は語彙検証なしで保存され、そのままトークンのスコープになる: `src/api/miauth/params.ts:35-41`、`src/domain/tokens.ts:21-26`
- 読み取り系は `optionalActor()` / `requireAuth()` でトークンの存在だけを見て、`read` を検査しない: `src/routes/misskey/shared.ts:317-333`、`:356-366`、`src/routes/mastodon/shared.ts:57-73`
- `allowsRead` は存在しない

**攻撃**

- ユーザーが `permission=write:notes` を承認したアプリは、ノート以外にプロフィール変更・Drive 削除・follow/unfollow まで実行できる。
- `follow` だけのトークン、または `write` だけのトークンでも、そのユーザーが見られるすべての読み取り API を呼べる。

**影響**

同意画面のスコープが実権限と一致せず、最小権限の意味がなくなる。特に DM を読まれることを意図していないアプリに、読み取り権限が実質付与される。

**修正**

- MiAuth の permission を Misskey の既知語彙に正規化し、`write:notes` → ノート書き込みだけ、のようにアクション単位へ写像する。
- 読み取りエンドポイントで `read` / `read:*` を検査する。
- 未知の permission は 400 で拒否する。
- 「read-only トークンで write が 403」「write:notes トークンでプロフィール変更が 403」の統合テストを追加する。

### SEC-05 mention 通知が可視性を無視して本文を返す（High / S-09 の通知側）

**根拠**

- `notifyNoteRecipients` は visibility に関係なく本文中のローカル mention を通知する: `src/domain/note-notifications.ts:64-77`
- `loadNotificationViews` は投稿を可視性検査せずロードする: `src/domain/views.ts:512-552`
- presenter は note/status をそのまま埋め込む: `src/api/misskey/present.ts:134-156`、`src/api/mastodon/present.ts:85-98`
- Misskey の `/api/i/notifications` は viewer に `null` を渡しており、仮にローダーを直しても可視性判定ができない: `src/routes/misskey/users.ts:596-602`

**攻撃**

- Bob が `visibility=followers` の本文に `@alice` と書く（Alice は非フォロワー）。または `visibleUserIds=[Carol]` の direct に `@alice` と書く。
- Alice の `/api/i/notifications` に本文全体が返る。`notes/show` は Alice には 404 なので、API 間で可視性判定が矛盾している。
- リモート投稿の mention も `notifyRemoteNote` 経由で同様: `src/ap/inbox.ts:271-323`

**影響**

非受信者がフォロワー限定/DM の本文・添付を読める。Mastodon 通知も同じ presenter 経由で同様。

**修正**

- `loadNotificationViews` で `canViewPost` を通し、見えない場合は note を落とす。
- `notifyNoteRecipients` も `canViewPost` を満たす相手にだけ mention 通知を作る（direct は `visible_actor_ids` のみ）。
- Misskey の通知ルートでも viewer を渡す。
- 統合テストを追加する。

### SEC-06 レート制限・クォータ・WebSocket 上限がない（High / S-11 未修正）

**根拠**

- `bodyLimit` は `/api/*` のみ 12 MB: `src/app.ts:159-170`
- アプリにレート制限ミドルウェアがない。`rateLimitFactor` は表示用定数のみ: `src/api/misskey/policies.ts:39`
- `/inbox` は Fedify の 16 MB 上限があるが、回数制限はない。署名検証・JSON-LD 検証の前に読み込みが走る
- 未認証で状態を書き込める入口が多い: `/api/v1/apps`（`:100-121`）、`/miauth/:session` の GET（`:170-190`）、`/login/register/options`、`/api/signin-with-passkey`
- Drive は 1 ファイル 10 MB だが、ユーザー合計容量のクォータがない: `src/routes/misskey/drive.ts:25`、`src/api/misskey/policies.ts:27-28`
- registry の value は任意 JSON で上限がない: `src/api/misskey/schemas.ts:35-48`
- WebSocket は接続数・チャネル数・メッセージ数の上限がない: `src/streaming.ts:61`、`:80-88`、`:124-131`
- `/api/v1/apps`、`/inbox`、`/api/*`、`/proxy` にレート制限がない

**影響**

- 未認証の HTML/img だけで MiAuth セッションやアプリ登録を大量に発生させ、D1 / KV / R2 の無料枠を枯渇させられる。
- 1 ユーザーが 10 MB のファイルを無制限にアップロードできる。registry / プロフィール / CW / fileIds も無制限。
- 匿名 WebSocket を大量に張り、単一ハブ DO のメモリと fan-out CPU を消費させられる。
- `/inbox` に 16 MB の JSON-LD を送ると、署名検証・JSON-LD 展開で CPU / メモリを消費する。

**修正**

- 全ルートに既定の本文サイズ制限を置く（`/login`、`/oauth`、`/miauth` は現状 100 MB 級まで読める）。
- Cloudflare Rate Limiting または DO ベースの制限を、認証・登録・MiAuth・inbox・WebFinger・メディア・`/proxy` に導入する。
- Drive の合計容量、registry のサイズ・キー数、アプリ登録数、WebSocket 接続数・チャネル数・メッセージレートに上限を設ける。
- `mentionLimit`、`fileIds` 件数、`visibleUserIds` 件数、`cw` 長を実際に強制する。

### SEC-07 トークンが実質永久・失効不能・URL に出る（High / S-13 未修正）

**根拠**

- OAuth アクセストークンは 10 年、リフレッシュは 90 日: `src/lib/oauth.ts:41-44`
- Misskey トークンは有効期限なし・個別失効 API なし: `src/domain/tokens.ts:21-26`、`src/db/schema.ts:781-795`
- ログアウト / セッション一覧 / 全失効のエンドポイントがない
- ストリーミングは `access_token` / `i` をクエリから読む: `src/routes/streaming.ts:80-83`
- Workers の invocation log と trace を永続化している: `cloudflare.config.ts:211-217`
- WebSocket の URL が Cloudflare のログ・ブラウザ履歴に残る

**影響**

トークンが 1 回漏れると実質永久に使える。パスキーを再登録しても既存トークンは無効にならない。端末を紛失した場合に、その端末のトークンだけを失効させられない。

**修正**

- トークンに有効期限を設け、リフレッシュ / ローテーションを導入する。
- Misskey トークンの失効 API（本人用）とログアウトを追加する。
- ストリーミングは短命・ワンタイムのチケットを発行し、クエリに恒久トークンを置かない。
- ログではクエリの `access_token` / `i` をマスクする。

### SEC-08 MiAuth のセッション ID / permission / callback が弱い（High / S-14 未修正）

**根拠**

- セッション ID はクライアントが自由に決められ、1〜128 文字の `[A-Za-z0-9_-]` なら通る: `src/api/miauth/params.ts:11`
- callback は `http` も許可: `src/api/miauth/params.ts:23-33`
- permission は語彙検証せず、そのまま保存・表示・トークンに付与: `src/api/miauth/params.ts:35-41`
- 既存セッションがあればクライアントのパラメータを無視して再利用: `src/routes/auth/miauth.ts:78-111`
- GET で未認証のセッション作成が可能: `src/routes/auth/miauth.ts:170-190`
- 同意画面はアプリ名とスコープだけで、callback ホストを表示しない: `src/ui/consent.ts:14-42`
- `/api/*` は CORS `*` のため、`/api/miauth/:session/check` を任意オリジンからポーリング可能: `src/app.ts:75-84`

**攻撃**

- 攻撃者が 1 文字のセッション ID を攻撃者 callback で先に作成しておく。正規クライアントが同じ短い ID を使うと既存セッションが再利用され、承認後のリダイレクトが攻撃者へ向かう。
- 低エントロピー ID のセッションを総当たり・ポーリングし、`/check` が単回消費であるため正規クライアントより先にトークンを取得する。
- `http` callback はセッション ID を平文で運ぶ。
- permission が `write:notes` でも実際には全 write（SEC-04）。

**影響**

アクセストークン窃取、フィッシング、未認証の D1 書き込み。単回消費はあるが、上記の奪取経路は残る。

**修正**

- セッション ID をサーバー生成の十分なエントロピー（UUIDv4 以上）に限定する。
- callback は https のみ（localhost 例外）。
- permission を既知語彙に限定し、同意画面に callback のオリジンを表示する。
- セッション作成を POST + CSRF にするか、使い捨て nonce を付ける。
- `/check` にレート制限を設ける。

### SEC-09 block / mute / ドメインブロック / 通報が機能しない（High / S-15 未修正）

**根拠**

- `blocks` / `mutes` テーブルはあるが、作成・削除 API は未実装。GET 一覧のみ: `src/routes/mastodon/collections.ts:59-81`
- `addRelation` / `removeRelation` は呼び出し元なし: `src/db/tables/relations.ts:6-36`
- `hasRelation` は関係表示にしか使われていない: `src/domain/views.ts:624-632`
- inbox ハンドラ（Follow / Like / Announce / EmojiReact / Create / Update）に block / mute 検査がない: `src/ap/inbox.ts:141-630`
- ドメインブロック / サイレンス / 通報のモデル自体がない: `src/db/schema.ts:573-596`、`src/routes/misskey/federation.ts:71-85`
- `is_locked` の Follow 保留は修正済み: `src/domain/interactions.ts:246-258`、`src/ap/inbox.ts:169-189`

**影響**

嫌がらせ・スパムを止められない。ユーザーはブロックできず、仮に DB に block 行を作っても相手の投稿・通知・リアクションは届く。公開連合では、任意のリモートアクターがフォローしてフォロワー限定投稿を収集できる。スパムドメインを遮断できず、SEC-06 / SEC-19 の被害を運用で止められない。

**修正**

- block / mute の作成・削除 API を実装し、可視性判定・タイムライン・通知・inbox・ストリーミングのすべてに適用する。
- ドメインブロック / サイレンス / 通報を最低限実装する（公開連合の前提）。
- `is_locked` の承認フローは既にあるので、block と組み合わせる。

### SEC-10 リモート HTML / URL を無加工で保存・返却（High / S-16, S-25 未修正）

**根拠**

- 受信 Note の `content` / `summary` をそのまま保存する: `src/ap/parse.ts:260-261`、`src/ap/inbox.ts:394`、`:606`
- Mastodon API は `content` に `content_html` をそのまま返す: `src/api/mastodon/serializers.ts:186`
- Misskey API は `cw` / `text`（`htmlToMfm` 経由）/ actor `description` を返す: `src/api/misskey/serializers.ts:79-81`、`:147-158`
- `htmlToText` はタグ除去後に実体参照を復号する（`&lt;script&gt;` → `<script>`）: `src/lib/html.ts:24-42`
- `htmlToMfm` は `<a href>` をスキーム検証なしで MFM リンク化する: `src/lib/html.ts:50-62`
- リモート actor の `url` / `icon` / 添付 `url` / `mediaType` / 絵文字 `url` にスキーム検証がない: `src/ap/parse.ts:65-73`、`:118-148`、`:152-188`

**影響**

Mastodon 互換 API の `content` は攻撃者が制御する HTML である。Mastodon 公式クライアントはサニタイズするが、互換クライアントや将来の WebUI が `v-html` 等で描画すると保存型 XSS になる。`javascript:` URL は `url` フィールドに残り、`href` に使うクライアントでクリック時 JS 実行の source になる。本リポジトリのサーバーレンダリングには `content_html` の描画箇所がないため、現時点の影響は API コンシューマ側に限定されるが、データは恒久的に汚染される。

**修正**

- 受信時に許可リスト方式でサニタイズする（`<p>`, `<br>`, `<a href=https?>` など最小限）。`summary` / `cw` も同様。
- `url` / `icon` / attachment / emoji の URL は `http(s)` のみ許可し、`mediaType` を画像/動画/音声の allowlist にする。
- `htmlToText` / `htmlToMfm` を安全な変換に置き換える（タグ除去後の復号をやめる、リンクは http/https のみ）。
- `script` / `img onerror` / `javascript:` を含むフィクスチャでテストする。

### SEC-11 管理系・一部 write にスコープ検査がない（High / S-07 未修正）

**根拠**

- `PATCH /api/v1/accounts/update_credentials` は `requireUser` だけで write を要求しない: `src/routes/mastodon/accounts.ts:182-223`
- `POST /api/v1/markers` も認証だけ: `src/routes/mastodon/collections.ts:92-111`
- `/api/i/notifications` は既定 `markAsRead: true` で、read トークンでも既読化する: `src/routes/misskey/users.ts:596-602`
- admin emoji は `is_admin` だけを見て、`admin:write` を要求しない: `src/routes/misskey/emojis.ts:63-73`、`:107`、`:135`、`:193`、`:263`、`:277`
- `admin:write` は定義だけで参照 0: `src/lib/scopes.ts:15-16`

**影響**

- 読み取り専用の OAuth アプリがプロフィールを変更できる。
- 管理者の read トークン（第三者のアプリが発行したもの）がカスタム絵文字を追加・削除できる。
- 通知の既読状態が read トークンで変わる。

**修正**

- 状態を変える API は一貫して `requireWrite` / `requireWriteScope` を通す。
- 管理系は `is_admin` に加えて `admin:write` を要求する。
- `markAsRead` を write 必須にするか、既定 false にする。
- 「read-only トークンで write が 403 になる」統合テストを追加する。

### SEC-12 activities・期限切れセッション・raw JSON の GC がない（High / S-12 未修正）

**根拠**

- `triggers` は Queue のみで cron なし、`scheduled` ハンドラもない: `cloudflare.config.ts:259-266`、`src/index.ts:11-16`
- 受信 Activity の raw JSON を保存している: `src/ap/inbox.ts:104-122`
- 期限切れ MiAuth / login セッションの削除関数は定義されているが、呼び出しがない: `src/db/tables/auth.ts:167`、`:207`
- `activities` / remote post の `raw_json` を削除する経路がない: `src/db/schema.ts:732-759`、`:199`
- MiAuth セッションは GET で作成され、期限切れでもアクセスされるまで残る: `src/routes/auth/miauth.ts:78-111`

**影響**

D1 の容量と行数が単調増加する。無料枠では連合の受信量しだいで枯渇する。期限切れセッションが残ることはプライバシー保持の観点でも望ましくない。raw JSON は本文のコピーでもあり、削除・編集の反映漏れになる。

**修正**

- Cron Trigger と `scheduled` ハンドラ（または DO alarm）で、`activities` の保持期間（例 30 日）、期限切れセッション、削除済み投稿の `raw_json`、孤立 R2 オブジェクトを定期削除する。
- MiAuth セッションの TTL と GC を明示する。
- 受信 raw JSON はデバッグ用途に限定し、保持期間を決める（または保存しない）。

---

## 5. Medium

### SEC-13 お気に入り / ブックマークが現在の可視性を再検査しない

- Mastodon の `/api/v1/favourites`・`/bookmarks` は削除だけを見て可視性を見ない: `src/routes/mastodon/collections.ts:27-57`
- Misskey の `/api/i/favorites` も同様: `src/routes/misskey/users.ts:639-675`
- フォロー中に followers-only 投稿を favorites し、その後 unfollow / 解除されても、一覧から本文を読み続けられる。
- 影響は本人が保存したデータに限られるが、可視性の再検査としては漏れ。`filterVisiblePosts` を viewer で適用する。

### SEC-14 フォロー / フォロワー一覧の公開設定を迂回できる

- Mastodon の `GET /api/v1/accounts/:id/followers`・`/following` は可視性チェックなし・未認証可: `src/routes/mastodon/accounts.ts:225-247`
- Misskey の `POST /api/following/list` も `userId` 指定時は `canViewFollowList` を通らない: `src/routes/misskey/social.ts:127-169`
- 正しい実装は `src/routes/misskey/users.ts:722-746`。非公開設定のユーザーの関係が漏洩する。
- 両方に `canViewFollowList` 相当を適用する（Mastodon は `optionalViewer` で viewer 解決）。

### SEC-15 Mastodon 返信が親の可視性を広げられる

- Mastodon の作成は `parsedVisibility ?? parent.visibility` で、クライアント指定をそのまま採用する: `src/routes/mastodon/statuses.ts:95-115`
- Misskey は `clampReplyVisibility` で広げられない: `src/domain/notes.ts:81-98`、`:210-216`
- followers-only / direct 投稿に `visibility=public` で返信すると、返信の `in_reply_to_id` / `in_reply_to_account_id` が公開され、親 URI が SEC-03 の引用攻撃の入力になる。
- Mastodon 経路でも `clampReplyVisibility` を適用する（direct は direct 固定）。

### SEC-16 PKCE が実質必須でない

- `src/domain/apps.ts:80` の `createClient` は `tokenEndpointAuthMethod` を指定しないため、provider 既定の `client_secret_basic`（confidential client）になる。
- provider は public client にのみ PKCE を要求するため、`code_challenge` なしの認可リクエストが通る。
- `src/routes/auth/oauth.ts:130-200` も `codeChallenge` の有無を検査していない。
- 認可コード横取りに対する防御が設計より弱い。`codeChallenge == null` または `codeChallengeMethod !== "S256"` を `invalid_request` で拒否する。

### SEC-17 動的クライアント登録が無制限、同意画面が redirect 先を出さない

- `POST /api/v1/apps` は未認証・レート制限なしで、任意の `client_name` と redirect URI を持つクライアントを作れる: `src/routes/mastodon/apps.ts:100-121`
- redirect URI は `http` / `urn` を許可: `src/domain/apps.ts:45-57`
- `website` のスキーム検証なし: `src/api/mastodon/params.ts:76-84`
- 同意画面はアプリ名とスコープだけで、redirect 先ホストを表示しない: `src/ui/consent.ts:14-42`
- 登録は D1 と OAuth KV の両方に書き込む: `src/domain/apps.ts:84-96`
- 登録のレート制限、https（localhost 例外）限定、同意画面への redirect ホスト表示、未使用クライアントの GC、`website` の https 検証を行う。

### SEC-18 `/proxy` がオープンプロキシ兼 SSRF 入口

- 未認証で任意 URL を `fetch`（`redirect` 未指定＝follow）: `src/routes/files.ts:45-68`
- 私的ホスト判定は文字列ベースで `0.0.0.0/8`、`100.64/10`、IPv6 ULA、`::ffff:` 等を網羅せず、リダイレクト後の URL は検査しない: `src/routes/files.ts:21-38`、`:56-63`
- サイズ検査は `Content-Length` がある場合のみ（無い場合は無制限ストリーム）: `src/routes/files.ts:75-84`
- 未認証のオープンプロキシとして帯域・コスト DoS、外部サービスへの踏み台、24 時間キャッシュの濫用が可能。Workers の egress 制限で実害は限定的だが、`cf dev` / Miniflare では実 SSRF になる。
- `redirect: "manual"` + 各ホップ検証、IP リテラル/解決後 IP の完全な非公開判定、実バイト数の上限、`/proxy` のレート制限を導入する。

### SEC-19 任意の連合アクターが公開 TL に投稿を注入できる

- `handleCreate` は `create` / `note` の `to` / `cc` や `ctx.recipient` を検査せず保存する: `src/ap/inbox.ts:325-357`
- 公開タイムラインは `is_local` を問わず全 public 投稿を返す: `src/db/tables/posts.ts:177-195`、`src/routes/misskey/notes.ts:553-582`
- 攻撃者は自分のアクター文書と鍵をホストし、`to: [Public]` の Create を `/inbox` に送るだけで、ローカルユーザーのフォロー・メンションと無関係に投稿を保存させ、未認証の global/public タイムラインに表示させられる。本文に `@alice` を書けば mention 通知も飛ばせる。
- スパム・フィッシング・違法コンテンツの注入、通知スパム、D1 の圧迫。ドメインブロック（SEC-09）もない。
- Create は「ローカルユーザーがフォロー/メンション/返信している相手」または「audience にローカルアクターを含む」場合のみ保存する。`ctx.recipient` または `to` / `cc` とローカルアクターの照合を追加する。

### SEC-20 招待能力・上限・期限の設計が弱い

- 招待コードは任意の認証ユーザーが作成できる（`canInvite: true` が全ユーザーに適用）: `src/api/misskey/policies.ts:16-19`、`src/routes/misskey/invite.ts:41-83`
- 上限は 7 日で 10 件だが、`count` と `insert` が単一トランザクションではなく、並列リクエストで上限を超えられる: `src/routes/misskey/invite.ts:51-80`
- `inviteExpirationTime: 0` のため、作成したコードは無期限に有効: `src/api/misskey/policies.ts:19`
- 招待制インスタンスでは、招待されたユーザーがさらに 10 人/週を招待でき、アクセス制御が連鎖的に広がる。
- 上限判定を原子的にする（条件付き INSERT または DO/バッチ）、招待権限をロール/ポリシーで制御する、既定の有効期限を設ける、招待作成にレート制限を付ける。

### SEC-21 リモート reaction / poll / emoji / actor fields に長さ制限がない

- EmojiReact の `content` を無検証で保存（最大 16 MB の文字列が 1 行に）: `src/ap/inbox.ts:553-569`
- Poll の選択肢数・長さ・期限が無制限: `src/ap/parse.ts:201-217`、`:245-255`
- リモート絵文字の name / URL を無検証で upsert: `src/ap/parse.ts:152-188`、`src/db/tables/remote-emojis.ts:18-40`
- Actor の `fields` / `summary` / `name` も無制限: `src/ap/parse.ts:44-78`
- 巨大な reaction / poll / emoji を送り、D1 行サイズや API レスポンスを肥大化させられる。reaction は 1〜100 文字、poll は選択肢数/長さ/期限、emoji は name パターンと URL スキーム、actor fields は件数/長さを制限する。

### SEC-22 サプライチェーン

- 本番依存に Fedify の dev ビルド `2.5.0-dev.2884`、`hono 5.0.0`、dev に TypeScript 7 RC・`tsrs 7.1.0-rc.2`・`misskey-js` beta: `package.json:40-70`
- CI に `bun audit` / Dependabot / Renovate がない: `.github/workflows/ci.yml:43-48`
- Actions は `checkout@v6` / `setup-bun@v2` / `cache@v4` の可変タグ: `.github/workflows/ci.yml:23-32`
- `bun audit --json` の結果: 5 パッケージが該当（`@opentelemetry/core 2.7.1` は Fedify 経由で本番バンドルに入り得る Moderate。`tar` は dev の High、`qs` / `minimatch` / `esbuild` は dev）
- Fedify を安定版へ、RC/beta を本番から外す。CI に `bun audit`（High/Critical で失敗）と Dependabot/Renovate を追加する。Actions をコミット SHA で固定する。

---

## 6. Low

| ID | 内容 | 根拠 |
|---|---|---|
| SEC-23 | `/`・`/users/:username`・`/@handle` に CSP がない（bio はエスケープ済み） | `src/app.ts:107-132`、`src/routes/web.ts:12-44` |
| SEC-24 | セッション Cookie が `__Host-` でなく、ログアウトもない | `src/lib/session.ts:19-30` |
| SEC-25 | 未使用の `X-Setup-Token` フォールバックが残る | `src/lib/http.ts:5-12`（利用箇所なし） |
| SEC-26 | `/health` が DB 状態と origin を未認証で返す | `src/routes/health.ts:9-31` |
| SEC-27 | `/api/*` の CORS が `origin: "*"`（設計コメントで意図的） | `src/app.ts:70-84` |
| SEC-28 | `INSTANCE_ORIGIN` 未設定時は Host 依存。Queue は localhost にフォールバック。本番 `cf` 設定では埋め込み済み | `src/lib/origin.ts:8-16`、`src/queue.ts:14-20`、`cloudflare.config.ts:241-257` |
| SEC-29 | Actor 鍵のローテーション / KEK バージョニングがない | `src/ap/keys.ts:79-111`、`src/db/schema.ts:129-142` |
| SEC-30 | `hashtags/trend`・`hashtags/search`・`charts/user/*`・instance statistics が非公開投稿を含む | `src/db/tables/tags.ts:125-222`、`src/db/read-models/charts.ts:38-62`、`src/db/read-models/instance-stats.ts:53-66` |
| SEC-31 | 削除済み・センシティブメディアが 1 年 immutable キャッシュに残り、`isSensitive` を見ずに誰でも取得できる | `src/routes/files.ts:118-132` |
| SEC-32 | `findTokenAuthByHash` は `is_suspended` を見ない | `src/db/tables/auth.ts:35-48` |
| SEC-33 | 招待コードが `/login?invite=` の URL とログに残る（Referrer-Policy は no-referrer） | `src/ui/passkey.ts:274`、`:294-301` |
| SEC-34 | `insertCredential` の重複時にアカウントと招待だけが消費され、パスキーなしのアカウントが残る | `src/domain/passkeys.ts:196-208` |
| SEC-35 | `mentionLimit`、`fileIds` 件数、`visibleUserIds` 件数、`cw` 長が実際には強制されない | `src/api/misskey/policies.ts:15`、`src/routes/misskey/notes.ts:134-160` |
| SEC-36 | NodeInfo 取得が `redirect: "follow"` でサイズ上限なし（5 秒タイムアウトのみ） | `src/ap/instance-info.ts:43-66`、`:114` |
| SEC-37 | `.dev.vars` が 0644（ローカルのみ、追跡外） | `.dev.vars`、`.gitignore` |
| SEC-38 | SEC-01〜SEC-12 の回帰テストがない。既存のストリーミングテストは DO を直接叩く | `test/routes/streaming.integration.test.ts:189-192` |

---

## 7. 前回監査（`docs/design/security.md`）との対応

| 旧ID | 現状 | 備考 |
|---|---|---|
| S-01 | **未修正** | SEC-01 |
| S-02 | **修正済み** | `direct` は `visible_actor_ids` へ個別配送: `src/ap/objects.ts:45-63`、`src/ap/outbound.ts:94-141` |
| S-03 | **修正済み** | `ap/get`・`ap/show` は認証 + `canViewPost`、リモートは public/unlisted のみ: `src/routes/misskey/ap.ts:48-113` |
| S-04 | **修正済み** | attribution / host 検査 + insert-only: `src/ap/inbox.ts:331-357`、`src/db/tables/posts.ts:93-103` |
| S-05 | **未修正** | SEC-02 |
| S-06 | **未修正** | SEC-04 |
| S-07 | **一部修正** | Misskey の主要 write は `requireWriteAuth` 済み。Mastodon プロフィール/markers、admin emoji、通知既読は SEC-11 |
| S-08 | **修正済み** | `users/reactions` は `filterVisiblePosts`: `src/routes/misskey/users.ts:900-919` |
| S-09 | **一部修正** | `notes/mentions` は修正済み。mention 通知は SEC-05 |
| S-10 | **一部修正** | ローカル作成は clamp 済み。受信 Quote は SEC-03 |
| S-11 | **未修正** | SEC-06 |
| S-12 | **未修正** | SEC-12 |
| S-13 | **未修正** | SEC-07 |
| S-14 | **未修正** | SEC-08（単回消費のみ実装済み） |
| S-15 | **一部修正** | `is_locked` の Follow 保留は実装済み。block / mute / ドメインブロック / 通報は SEC-09 |
| S-16 | **未修正** | SEC-10 |
| S-17 | **未修正** | SEC-16 |
| S-18 | **未修正** | SEC-17 |
| S-19 | **本番設定では緩和** | `INSTANCE_ORIGIN` をビルド時に埋め込み、origin/domains を検証: `cloudflare.config.ts:157-192`、`:241-257`。残存は SEC-28 |
| S-20 | **未修正** | SEC-29 |
| S-21 | **未修正** | SEC-27 |
| S-22 | **一部修正** | `notes` 統計は public/unlisted のみ。`localNotes` / replies / tags / charts は SEC-30 |
| S-23 | **未修正** | SEC-25 |
| S-24 | **未修正** | SEC-24 |
| S-25 | **未修正** | SEC-10 |
| S-26 | **未修正** | SEC-32 |
| S-27 | **修正済み** | `notes/show-partial-bulk` は `filterVisiblePosts`: `src/routes/misskey/notes.ts:293-319` |
| S-28 | **一部修正** | CI は追加されたが、`bun audit` / Dependabot なし。SEC-22 |
| S-29 | **未修正** | SEC-37（ローカルのみ） |

---

## 8. 推奨対応順

### P0（公開連合・公開登録の前）

1. **SEC-01** `X-Stream-Actor` の削除と DO の信頼境界の修正
2. **SEC-02** SVG 拒否・マジックバイト検証・`/files` の CSP / attachment
3. **SEC-03** 受信 Quote の可視性検査と `loadPostViews` の renote フィルタ
4. **SEC-05** mention 通知の `canViewPost` 適用
5. **SEC-04 / SEC-11** read / write / admin スコープの適用
6. **SEC-06 / SEC-12** レート制限・本文サイズ・クォータ・GC

### P1（公開前に強く推奨）

7. **SEC-07 / SEC-08** トークン失効・MiAuth 強化・ログマスク
8. **SEC-09** block / mute / ドメインブロック / 通報
9. **SEC-10** リモート HTML のサニタイズと URL スキーム検証
10. **SEC-13 / SEC-14 / SEC-15** 可視性・プライバシーの残り
11. **SEC-16 / SEC-17** PKCE 必須化・クライアント登録の制限
12. **SEC-18 / SEC-19** `/proxy` の SSRF 対策・受信 Create の宛先検査

### P2（継続的）

13. **SEC-20 / SEC-22** 招待設計・サプライチェーン
14. **SEC-23〜SEC-38** の hardening
15. 敵対的テスト: 可視性の PBT、受信 Activity の fuzz、WebSocket のヘッダ偽装テスト、inbox のレート制限テスト、SVG / MIME 偽装テスト、引用の可視性テスト

---

## 9. 確認済みの防御

- **パスキー**: discoverable credential・`userVerification: required`・RP ID / origin 検証・チャレンジ単回消費・カウンタ更新: `src/lib/webauthn.ts:40-100`、`src/db/tables/passkeys.ts:105-145`
- **トークン**: 32 バイト乱数・SHA-256 ハッシュ保存・定数時間比較: `src/lib/crypto.ts:56-75`
- **Actor 鍵**: RSA 2048bit / RS256・Ed25519 に制限、公開鍵を秘密鍵から導出、秘密鍵は AES-GCM: `src/ap/keys.ts:105-218`
- **Fedify の署名検証**: `skipSignatureVerification` / `allowPrivateAddress` / `unverifiedActivityHandler` を指定していない。署名鍵の所有者をアクター文書で確認し、署名者と actor の不一致を拒否する。POST は Digest 必須・Date 必須・±1 時間の窓。
- **SSRF（連合フェッチ）**: Fedify の document loader が予約/非公開 IP を遮断し、リダイレクトを各ホップ検証する。アプリ独自 fetch（`/proxy`、NodeInfo）は SEC-18 / SEC-36。
- **受信の所有権検査**: Follow / Accept / Undo / Reject / Delete / Update は送信者と行の所有者を照合: `src/ap/inbox.ts:221-267`、`:435-437`、`:593-595`、`:624-627`
- **AP オブジェクトの可視性**: followers / direct は署名済み GET の署名者を解決して `canViewPost`。outbox は public/unlisted のみ: `src/ap/federation.ts:133-170`、`:224-240`
- **可視性の中心判定**: `canViewPost` は public/unlisted を全員、followers を accepted follow のみ、direct を `visible_actor_ids` のみに制限: `src/domain/visibility.ts:14-32`
- **削除・編集の所有権**: `deleteLocalPost` / `editLocalPost` は actor_id を条件にする。`handleDelete` / `handleUpdate` も所有者を確認。
- **CSRF**: 同意系フォーム（`/login/*`、`/miauth/*`、`/oauth/authorize`）に適用。API は Bearer のみで Cookie を使わない: `src/app.ts:172-177`
- **CSP nonce**: `/login`・`/miauth`・`/oauth/authorize` に nonce 付き CSP、`frame-ancestors 'none'`、`form-action 'self'`: `src/app.ts:107-132`
- **オープンリダイレクト対策**: `safeReturnTo` が絶対 URL・`//`・`\`・制御文字・2000 文字超を拒否: `src/ui/passkey.ts:22-29`
- **OAuth**: redirect URI 完全一致、アプリ別スコープの絞り込み、クライアントシークレットのハッシュ保存、認可コードの単回使用（provider）: `src/routes/auth/oauth.ts:130-200`
- **キャッシュ**: `/api/*` は `Cache-Control: private, max-age=0, must-revalidate` + `Vary: Authorization`: `src/app.ts:97-102`
- **エラー**: 5xx の内部詳細をマスクし、`X-Request-Id` で追跡: `src/lib/errors.ts:72-85`
- **秘密情報のコミットなし**: `.dev.vars*` は ignore、本番/プレビューは 0600、`USER_KEK` は secret binding。`git log` / `git grep` で実秘密を検出せず。
- **`/admin`**: 現時点では 404 のみで、`X-Setup-Token` を消費する経路はない: `src/routes/admin.ts:12-15`

---

## 10. 本監査の限界

- 動的ペネトレーションテストは未実施。コード上の経路と設定の読解に基づく。
- Fedify / `@cloudflare/workers-oauth-provider` の内部挙動は、依存パッケージの実装を読んだ範囲で判断した。バージョン更新で変わり得る。
- Cloudflare Access / WAF / Bot Fight / Rate Limiting の本番設定はリポジトリ外。これらが有効でも、本レポートのアプリケーション層の指摘は解消されない。
- `frontend/misskey` は patches のみで、実クライアントのレンダリング（`v-html` / MFM リンク / URL スキーム）は未検証。SEC-10 の影響はクライアント依存である。
- 本レポートは修正を含まない。修正時は `AGENTS.md` の互換性・管理 API・CLI に関する制約に従うこと。
