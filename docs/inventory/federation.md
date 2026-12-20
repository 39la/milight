# 連合（ActivityPub S2S）実装状況

最終更新: 2026-12-20

## この文書の位置づけ

- [activitypub.md](./activitypub.md): プロトコル面の全量棚卸し。**設計・目標**であり、未実装の項目を含む。
- [implementation-status.md](./implementation-status.md): REST ファサード（Misskey / Mastodon）の公開面。
- 本書: 連合（S2S）について、**現在のコードが実際に何をしているか**を記録する。
  受信・送信・リモート解決・モデレーション・テストの欠落を把握するための文書。
- 実装とプロトコル仕様の差異を確認した検証記録は [lab/FINDINGS.md](../../lab/FINDINGS.md) にある。

## 記号

| 記号 | 意味 |
|---|---|
| ✅ | 実装済み。既知の欠落は備考に記載 |
| △ | 部分実装。動くが制限・欠落がある、または固定値のプレースホルダーを含む |
| ❌ | 主要な挙動が誤り（宛先、可視性、表現など） |
| ⬜ | 未実装 |

## サマリ

| 領域 | 状態 | 概要 |
|---|---|---|
| Discovery | △ | WebFinger / host-meta / NodeInfo 2.0・2.1 はある。instance actor と Authorized Fetch は無い |
| Actor・鍵 | △ | Person/Service と鍵、icon/image/attachment/aliases/manuallyApprovesFollowers/discoverable を出す。鍵ローテーションと movedTo は無い |
| Collections | ✅ | followers / following / outbox。outbox は公開・未収載のローカル Note のみ |
| Note の送信表現 | ✅ | `inReplyTo` / `tag` / `attachment` / 引用を出力。投票は `Question`、`direct` は個別配送 |
| 受信 | △ | Note / Question / quote / Update(Person) / Like / EmojiReact / Announce / Follow 等を処理。`Vote` / Block / Flag / Move / QuoteRequest は未対応 |
| 送信 | △ | Create / Update / Delete / Follow / Undo / Like / Announce / EmojiReact / Accept / Reject / Update(Actor) を送る。`Vote` は未対応 |
| リモート解決 | △ | WebFinger / `ap/show` / `ap/get` / `users/show` の acct 解決と受信アクティビティからのオンデマンド取得。`Question` の直接 URI 解決と TTL キャッシュは無い |
| モデレーション | ❌ | ドメインブロック・停止・通報が無い。Block / Flag / Move も未対応 |
| メディア・絵文字 | ✅ | 添付とカスタム絵文字を送受信し、受信 URL を Note / User / Status に反映する。プロキシのキャッシュは無い |
| 自動テスト | △ | AP 表現・可視性・受信処理のテストと Lab E2E がある。署名付き GET や配送失敗経路の網羅は限定的 |

## 1. Discovery

| 機能 | 状態 | 実装 | 備考 |
|---|---|---|---|
| WebFinger | ✅ | Fedify（`src/ap/federation.ts` の actor dispatcher） | カスタムの links dispatcher は未設定。60 秒キャッシュ（`src/app.ts`） |
| host-meta | ✅ | `src/routes/well-known.ts` | 固定 XML。`lrdd` テンプレート |
| NodeInfo 2.0 | ✅ | `src/routes/well-known.ts` | 手書き。`software` / `usage` は基本項目のみ |
| NodeInfo 2.1 | △ | `src/ap/federation.ts` | `metadata` は `nodeName` のみ。`localComments` は 0 固定、active users 等は無い |
| Instance actor (`/actor`) | ⬜ | — | shared inbox の署名主体になる actor を公開していない |
| Shared inbox | ✅ | `src/ap/federation.ts` | `POST /inbox` を受ける |
| 受信 HTTP Signature | ✅ | Fedify | 明示的な skip 設定は無い。ただし `InboxContext.authentication` は使っていない（後述） |
| 送信 HTTP Signature | ✅ | Fedify | 署名は dispatcher の鍵で行う |
| Authorized Fetch | ⬜ | — | `ctx.lookupObject()` は無署名。secure mode の相手は取得に失敗しうる |
| メタデータのキャッシュ | ✅ | `src/app.ts` | `/.well-known/*` 60 秒、`/nodeinfo/*` 300 秒 |

## 2. Actor と鍵

`src/ap/federation.ts` の `setActorDispatcher` が出すもの。

| 項目 | 状態 | 備考 |
|---|---|---|
| Actor ドキュメント | ✅ | `is_bot` に応じて `Person` / `Service`。`id` / `preferredUsername` / `name` / `summary` / `url` / `inbox` / `outbox` / `followers` / `following` / `endpoints.sharedInbox` |
| 鍵 | ✅ | RSA (RS256) + Ed25519。`publicKey` と `assertionMethods` の両方で公開 |
| 鍵の保存 | ✅ | ブラウザ生成の秘密鍵を `USER_KEK` で AES-GCM 暗号化（`src/ap/keys.ts`） |
| `icon` / `image` | ✅ | ローカルのアバター・バナーを AP の `Image { url }` として出力する。受信側は埋め込み `Image.url` も読む |
| `attachment`（プロフィール項目） | ✅ | `users.fields` を `PropertyValue` として Actor に出力する |
| `published` | ⬜ | — |
| `featured` / `featuredTags` | ⬜ | dispatcher 自体が無い |
| `tag`（カスタム絵文字） | ⬜ | Actor 文書の tag としての絵文字連合は無い。Note / API の絵文字マップは別途対応 |
| `manuallyApprovesFollowers` | ✅ | `users.is_locked` を反映する |
| `discoverable` | ✅ | `users.is_explorable` を反映する |
| `alsoKnownAs`（aliases） | ✅ | `users.also_known_as` を Actor の `aliases` に出力し、`i/update` で設定可能 |
| `movedTo` / アカウント移行 | ⬜ | Move の送受信と移行処理は未実装。`movedTo` は DTO でも常に null |
| 鍵ローテーション・失効 | ⬜ | 鍵の再生成・失効 API は無い |
| 受信 `Update`(Actor) | ✅ | `handleUpdate` が Person 等の name / summary / icon / image / fields / locked を `actors` に保存する。削除・停止状態は持たない |
| 送信 `Update`(Actor) | ✅ | `i/update`（Misskey）と Mastodon プロフィール更新からリモートフォロワーへ送る（Mastodon 側は更新できる項目が表示名・bio のみ） |

## 3. Collections

| コレクション | 状態 | 備考 |
|---|---|---|
| followers | ✅ | `accepted` のみ。`follows.id` のカーソルでページング |
| following | ✅ | 同じく `follows.id` のカーソルでページング |
| outbox | △ | `public` / `unlisted` のローカル Note のみ、20 件/ページ。純リノート（`announces`）と Like は含まない |
| liked | ⬜ | `setLikedDispatcher` 未設定 |
| featured | ⬜ | `setFeaturedDispatcher` 未設定 |
| replies / likes / shares | ⬜ | Note にコレクション URL を載せていない |
| featured_tags | ⬜ | — |
| collections/:id | ⬜ | — |

## 4. Object（Note / Question）

| 項目 | 状態 | 備考 |
|---|---|---|
| Note の基本表現 | ✅ | `content` / `summary` / `sensitive` / `url` / `published` / `updated` / `to` / `cc` |
| Tombstone | ✅ | 削除済み投稿は `Tombstone` |
| 可視性の強制 | ✅ | `setObjectDispatcher(Note, ...)` に `.authorize()` を設定。followers / direct は署名付き GET の署名者を照合し、未署名・未検証は拒否する |
| `inReplyTo` | ✅ | `postToNote()` が `in_reply_to_uri` から返信先を出す |
| `tag`（Mention / Hashtag / Emoji） | ✅ | 送信は Mention / Hashtag / ローカル絵文字。受信した Emoji tag は `remote_emojis` に保存する |
| `attachment` | ✅ | 送信は `note_files` から Image / Document。受信は `post_attachments` に保存して API に反映する |
| `replies` / `likes` / `shares` | ⬜ | 出さない |
| 引用（`quote` / `quoteUrl` 等） | △ | 送信は `quote` / `quoteUrl`、受信は `quoteId` / `quoteUrl` から保存し通知する。QuoteRequest / QuoteAuthorization は無い |
| `Question`（投票） | △ | ローカル投票付き Note は `Create` と outbox で `Question` として送り、受信 `Create` / `parseRemoteNote` は options と endTime を poll として保存する。dispatcher は `Note` のみで、`resolveRemote` も `Question` を直接解決しない。`Vote` は未対応 |
| `Article` / `Page` | ⬜ | Note / Question 以外の dispatcher が無い |
| audience / `direct` / `specified` | ✅ | 送信は返信先・引用先・メンション先と `visible_actor_ids` の個別 Inbox へ配送（重複排除）。受信 direct は `to`/`cc` と Mention から local 宛先を `visible_actor_ids` に保存する |
| 受信 JSON の保存 | ✅ | `posts.raw_json` に保存する |

## 5. 受信（Inbox）

`src/ap/federation.ts` で `on(...)` を登録しているリスナーと、`src/ap/inbox.ts` の実装。

| Activity | 状態 | 備考 |
|---|---|---|
| `Follow` | ✅ | 鍵アカウントは pending、通常は accepted。follow 通知を生成し、通常は `Accept` を返す。ロック時はローカル API で承認・拒否する |
| `Accept` | ✅ | followee の一致と pending 状態を確認して accepted にし、`followRequestAccepted` 通知を生成する |
| `Reject` | ✅ | 送信済み Follow の URI に一致する行を削除する |
| `Undo` | △ | Follow / Like（リアクション）/ EmojiReact / Announce の埋め込み・URI 解決に対応。Block の Undo は無い |
| `Create` | △ | Note / Question / 添付 / 絵文字 / 引用 / 返信を保存し、reply / mention / quote 通知を生成する。投票は `Question` の options を保存するが `Vote` は処理しない。言語は捨てる。attribution / host を検査し既存 URI は上書きしない |
| `Update` | △ | `Update(Person)` はプロフィール項目を保存する。Note の Update は本文 / summary / sensitive / 添付を更新するが、タグ・メンション・可視性・投票の更新は未対応 |
| `Delete` | △ | Note のみ soft delete して通知を消す。Actor の削除は無視し、投稿は残る |
| `Like` | ✅ | Misskey と同じく全 Like をリアクションとして保存し、`_misskey_reaction` → `content` → `name` → ❤ の順で解決する。カスタム絵文字の正規化・通知・Undo に対応。お気に入り（favourite）はローカル専用なので Like から作らない |
| `Announce` | ✅ | 対象 Note が未取得なら取得して保存し、Announce と通知を生成する |
| `EmojiReact` | ✅ | リアクション文字列と tag のカスタム絵文字を保存し通知する。正規化と Undo に対応 |
| `Block` / `Flag` / `Move` | ⬜ | フォールバックで `ignored` 記録のみ。通報・移行・ブロックは無い |
| `Add` / `Remove` | ⬜ | featured / pinned の連合は無い |
| `Vote` | ⬜ | 投票の受信は無い（ローカル投票と `Question` の保存のみ） |
| `QuoteRequest` / `QuoteAuthorization` | ⬜ | 引用許可の交渉は無い |
| `Listen` | ⬜ | 記録のみ |
| 未知の Activity | ✅ | `handleOtherActivity` が raw JSON を `ignored` として保存する |

### 受信の共通処理と注意点

- 署名検証は Fedify に委譲している。ただし Fedify 2.5 の `InboxContext.authentication` /
  `isActorAuthenticated()` は使っておらず、**宣言された `actor` が認証済み主体と一致するかを
  明示的には検証していない**（転送・成りすましの扱いは Fedify の既定挙動に依存する）。
- `activities` への記録は `uri` の UNIQUE で重複を無視するが、`insertActivity()` は戻り値を
  返さないため**処理は再実行される**。副作用の冪等性は各テーブルの UNIQUE に依存する。
- ホスト単位のレート制限・バックオフ・ドメインポリシーは無い。
- 受信した HTML は保存・返却前にサニタイズする（`sanitizeRemoteHtml`）。
- 受信 `Create` の reply / mention / quote 通知は実装済み。内容はストリーミングへ流さない。
- リスナーの例外は `onError` でログするだけ。

## 6. 送信（Outbox / delivery）

`src/ap/outbound.ts` と `src/domain/interactions.ts` から Fedify の `sendActivity()` を呼ぶ。

| Activity | 状態 | 宛先 | 備考 |
|---|---|---|---|
| `Create` | ✅ | リモート followers + 返信先 / 引用先 / メンション先。`direct` は `visible_actor_ids` の各 Inbox へ個別配送 | フォロワーと明示宛先は重複排除。投票付き投稿は `Question` を内包する |
| `Update`(Note) | ✅ | リモート followers + 返信先 / 引用先 / メンション先（direct は個別） | Mastodon の `PUT /api/v1/statuses/:id` から送る。更新できるのは本文・summary・sensitive |
| `Delete`(Note) | ✅ | リモート followers + 返信先 / 引用先 / メンション先（direct は個別） | Tombstone を送る |
| `Follow` | ✅ | 対象 actor の inbox | リモート Actor が既知で inbox を持つ場合のみ |
| `Undo`(Follow) | ✅ | 対象 actor の inbox | follow URI が必要 |
| `Accept` | ✅ | フォローしてきた actor | 受信ハンドラ内で送る。ロックされていなければ自動承認 |
| `Reject` | ✅ | フォローしてきた actor | `following/requests/reject` から送る。失敗時はログのみ |
| `Like` / `Undo`(Like) | ✅ | 投稿者 | — |
| `Announce` / `Undo`(Announce) | ✅ | booster のリモート followers + 投稿者 | audience も元 Note に合わせる。`direct` は送らない。ラボでは Misskey 側の `renoteCount` が Undo 後に残る事象を確認 |
| `EmojiReact` / `Undo`(EmojiReact) | ✅ | リモート作者 | Undo は保存した activity URI を使う |
| `Update`(Actor) | ✅ | リモート followers | name / summary / icon / image / fields / aliases / locked / discoverable を反映 |
| `Block` / `Flag` / `Move` | ⬜ | — | — |
| 配信キュー | ✅ | — | Cloudflare Queue + `processQueuedTask`（`src/queue.ts`） |
| 再試行 | △ | — | 失敗は `message.retry()`。Queue の `maxRetries` 後は DLQ・送信ログが無い |
| 送信失敗時 | △ | — | ログだけ出してローカル処理は成功扱い |

## 7. リモート解決と連合 UX

| 機能 | 状態 | 備考 |
|---|---|---|
| 受信 Activity からの Actor 取得 | ✅ | inbox ハンドラが `lookupActor` / `ensureRemoteActor` で取得・保存する |
| 未知 Note のオンデマンド取得 | △ | 受信 Announce / 引用 / 返信 / Like / EmojiReact は `resolveInboundPost` で取得・保存する。`Question` の直接 URI 解決は限定的 |
| Actor の再取得・更新 | △ | 受信 `Update(Person)` と `federation/update-remote-user` は反映するが、TTL による定期再取得は無い |
| WebFinger（acct → actor） | ✅ | `resolveRemote()` が Fedify の `lookupObject("acct:…")` を使う。未取得の acct は認証必須 |
| `users/show`（`username@host`） | ✅ | 未取得なら WebFinger で解決して保存（要認証。`src/routes/misskey/users.ts`） |
| Mastodon `accounts/lookup`（`user@host`） | ✅ | 同じ解決器。未知のリモートは要認証 |
| 照会（`ap/show` / `ap/get`） | ✅ | ローカル → DB → リモート取得の順。認証必須で、ローカル Note は可視性を検査 |
| リモートユーザーのフォロー | ✅ | `users/show` で Actor を保存した後、`following/create` にその `userId` を渡せる。ロックされた相手は保留 |
| 返信先・スレッドのオンデマンド取得 | △ | 受信 Announce / 引用 / 返信 / Like は対象 Note を取得するが、親をたどるスレッド全体の取得は無い |
| `federation/instances` | △ | NodeInfo キャッシュ（ソフトウェア・アイコン等）と Actor 集計は実データ。モデレーション状態は常に false / none、該当フィルタは常に空 |
| リモートのアバター表示 | ✅ | `icon_url` を保存して直リンク。埋め込み `Image.url` にも対応。メディアプロキシはキャッシュしない |
| アカウント移行（Move / alias） | △ | `aliases`（`alsoKnownAs`）は送出・設定できるが、Move によるアカウント移行は未実装 |

## 8. モデレーション・ポリシー

| 機能 | 状態 | 備考 |
|---|---|---|
| ドメインブロック / サイレンス | ⬜ | 受信を拒否する層が無い |
| ドメイン許可リスト | ⬜ | — |
| ユーザーの block / mute | ⬜ | 未実装 |
| locked（承認制フォロー） | ✅ | `manuallyApprovesFollowers` を `users.is_locked` から出力し、保留 Follow の Accept / Reject と通知に対応する |
| 通報（Flag） | ⬜ | 受信も管理者通知も無い |
| 停止（suspend） | ⬜ | Actor / ドメイン単位の停止状態が無い |
| Authorized Fetch | ⬜ | 自分の Object を署名必須にしていない。public / unlisted の Note は無署名 GET に応答する |
| Object の可視性チェック | ✅ | Object dispatcher の `.authorize()` が followers / direct の署名付き GET を検査する |

## 9. データ・配信基盤

| 項目 | 状態 | 備考 |
|---|---|---|
| 受信 Activity ログ | ✅ | `activities`（direction は常に `in`）。`error` 列は未使用 |
| 送信 Activity ログ | ⬜ | 配信結果を記録していない |
| Activity の GC | ⬜ | 無期限に増える |
| `raw_json` の GC | ⬜ | `posts.raw_json` も無期限 |
| インスタンスメタデータ | △ | NodeInfo のソフトウェア情報・アイコン等を D1 にキャッシュし `federation/instances` に反映するが、モデレーション状態は保持しない |
| メディアキャッシュ | ⬜ | リモート添付は URL のみ保存。アバターも直リンクでプロキシキャッシュしない |
| 配信メトリクス | ⬜ | 成功・失敗・レイテンシの記録が無い |

## 10. テスト

| 対象 | 状態 | 備考 |
|---|---|---|
| Actor 鍵（暗号化・検証） | ✅ | `test/ap/keys.test.ts` |
| followers の配送先・リモートフォロワー判定 | ✅ | `test/db/follows.test.ts` |
| NodeInfo 2.0 | ✅ | `test/routes/api.integration.test.ts` |
| AP 表現（`inReplyTo` / Announce audience / `direct` 除外） | ✅ | `test/ap/federation.ap-test.ts` |
| Object の可視性（未署名 GET を拒否） | ✅ | `test/ap/federation.ap-test.ts` |
| Inbox `Create` の所有権・insert-only | ✅ | `test/ap/federation.ap-test.ts` |
| リモート解決（acct / URI / host 検査） | ✅ | `test/ap/federation.ap-test.ts` |
| 受信 Note の mention / reply / quote 通知 | ✅ | `test/ap/federation.ap-test.ts` |
| 送信 Note の Mention / Hashtag / Emoji tag | ✅ | `test/ap/federation.ap-test.ts` |
| 添付ファイルの attachment と alt テキスト | ✅ | `test/ap/federation.ap-test.ts` / `test/routes/media.integration.test.ts` |
| 引用の送受信 | ✅ | `test/ap/federation.ap-test.ts` |
| 受信した添付・カスタム絵文字の保存と反応正規化 | ✅ | `test/ap/federation.ap-test.ts` |
| EmojiReact / Like リアクションの activity 構築・URI 保存・Undo | ✅ | `test/ap/federation.ap-test.ts` |
| followers / following のページング | ✅ | `test/db/follows.test.ts` |
| `Update(Person)` の送受信・再取得 | ✅ | `test/ap/federation.ap-test.ts` / Lab E2E |
| Lab E2E（実 Misskey 相互運用） | ✅ | `lab/e2e/` の delivery / discovery / follow / notes / notifications / profiles-media / reactions / replies / sink。結果は [lab/FINDINGS.md](../../lab/FINDINGS.md) |
| WebFinger / Actor / Collections の実 HTTP | ✅ | Lab E2E で確認。単体テストは注入した lookup 中心 |
| 署名付き GET の成功経路 | △ | Lab E2E で実 Misskey との相互運用を確認。単体テストは署名生成が必要なため限定的 |
| Outbox / delivery / Queue の失敗経路 | △ | 正常系は Lab E2E で確認。再試行・DLQ のテストは無い |
| `parseRemoteActor` / `parseRemoteNote` の PBT・fuzz | ⬜ | — |

`@fedify/vocab` を全 Vitest ワーカーで読み込むとプールが枯渇するため、
連合テストは `bun run test:federation` で 1 ファイルだけ実行する（CI でも実行）。

## 11. 既知の乖離と関連レビュー

- `docs/design/security.md` のうち連合に直接関係する項目:
  2026-12-09 に S-02（`direct` の配送停止）、S-04（`Create` の insert-only 化と
  attribution / host 検査）、Object dispatcher の可視性を修正した。S-03（`ap/show` の可視性）も
  認証と可視性検査で解消した。その後 2026-12-20 に direct の個別配送、受信リアクション、
  プロフィール更新、添付 alt、リモート絵文字プロキシを修正した。
- 未解決・部分実装:
  - ActivityPub `Vote` の送受信が無く、`Question` も直接 URI 解決と dispatcher が `Note` のみ。
  - `QuoteRequest` / `QuoteAuthorization` 引用認可、Block / Flag / Move、ドメインブロック・停止・通報が無い。
  - Actor の TTL キャッシュ・定期更新とメディアプロキシのキャッシュが無い。
  - ラボで milight → Misskey のリノート解除後に Misskey 側 `renoteCount` が減らない事象を確認した。
  - `reactionAcceptance`、投票（Question）の双方向連合、非画像メディア等は Lab の未検証範囲。
  - S-15（モデレーション不全）、S-12（保持・GC）、レート制限不足は未修正。
- [implementation-status.md](./implementation-status.md) と
  [misskey.md](./misskey.md) / [mastodon.md](./mastodon.md) は
  2026-12-20 時点のコードに合わせて更新済み。`activitypub.md` は目標仕様であり本書とは状態が異なる。

## 12. 次に着手するなら

依存関係を考慮した順序。部分実装を増やさないため、各項目はテストまで含めて完了させる。

1. ActivityPub `Vote` の送受信、`Question` の dispatcher / `resolveRemote` 対応、Mastodon 側の poll DTO。
2. Mastodon のメディアアップロード / `media_ids`、プロフィール DTO の固定値とフォロー一覧可視性。
3. メディアプロキシ / キャッシュと、受信添付のサイズ検証。
4. モデレーション: ドメインブロック、停止、通報（Flag）、Block / Move。
5. 引用認可（QuoteRequest / QuoteAuthorization）、Actor TTL 更新、スレッドのオンデマンド取得。
6. 受信 Note のストリーミング配信と、署名付き GET・配送失敗経路のテスト拡充。

## 更新ルール

- Activity の受信・送信を追加したら、該当する表に 1 行追加し、状態を更新する。
- 設計上の仕様は [activitypub.md](./activitypub.md)、REST の公開面は
  [implementation-status.md](./implementation-status.md) に書き、本書には現在の挙動だけを書く。
- 固定値・空配列のみのプレースホルダーや主要な欠落を含むものは `✅` にせず `△` とする。
- 未実装のままスタブを登録しない。部分実装にする場合は `TODO` をコードに残し、状態を `△` にする。
