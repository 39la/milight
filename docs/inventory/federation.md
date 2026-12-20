# 連合（ActivityPub S2S）実装状況

最終更新: 2026-12-09

## この文書の位置づけ

- [activitypub.md](./activitypub.md): プロトコル面の全量棚卸し。**設計・目標**であり、未実装の項目を含む。
- [implementation-status.md](./implementation-status.md): REST ファサード（Misskey / Mastodon）の公開面。
- 本書: 連合（S2S）について、**現在のコードが実際に何をしているか**を記録する。
  受信・送信・リモート解決・モデレーション・テストの欠落を把握するための文書。

## 記号

| 記号 | 意味 |
|---|---|
| ✅ | 実装済み。既知の欠落は備考に記載 |
| △ | 部分実装。動くが制限・欠落がある |
| ❌ | 主要な挙動が誤り（宛先、可視性、表現など） |
| ⬜ | 未実装 |

## サマリ

| 領域 | 状態 | 概要 |
|---|---|---|
| Discovery | △ | WebFinger / host-meta / NodeInfo 2.0・2.1 はある。instance actor と署名付き GET が無い |
| Actor・鍵 | △ | Person/Service と鍵、icon/image/attachment/manuallyApprovesFollowers を出す。鍵ローテーションが無い |
| Collections | ✅ | followers / following / outbox。followers / following はカーソルページング |
| Note の送信表現 | ✅ | `inReplyTo` / `tag`（Mention / Hashtag / Emoji）/ `attachment` / 引用を出力。`direct` はブロードキャスト停止 |
| 受信 | △ | Note / quote の保存。Block / Flag / Move / QuoteRequest / Question は未対応 |
| 送信 | △ | Create / Update / Delete / Follow / Like / Announce / EmojiReact / Update(Actor) を送る。Question / Vote は未対応 |
| リモート解決 | △ | WebFinger / `ap/show` の照会 / `users/show` の acct 解決は実装。スレッド取得・TTL キャッシュは無い |
| モデレーション | ❌ | ドメインブロック・停止・通報が無い |
| メディア・絵文字 | ✅ | 添付とカスタム絵文字を送受信。受信した URL を Note / User / Status に反映する |
| 自動テスト | △ | Object 可視性・Create 所有権・AP 表現をテスト。WebFinger / 署名付き GET / Outbox / Queue は未テスト |

## 1. Discovery

| 機能 | 状態 | 実装 | 備考 |
|---|---|---|---|
| WebFinger | ✅ | Fedify（`src/ap/federation.ts` の actor dispatcher） | カスタムの links dispatcher は未設定。60 秒キャッシュ（`src/app.ts`） |
| host-meta | ✅ | `src/routes/well-known.ts` | 固定 XML。`lrdd` テンプレート |
| NodeInfo 2.0 | ✅ | `src/routes/well-known.ts` | 手書き。`software` / `usage` は基本項目のみ |
| NodeInfo 2.1 | △ | `src/ap/federation.ts` | `metadata` は `nodeName` のみ。`localComments` は 0 固定、active users・repository 等は無い |
| Instance actor (`/actor`) | ⬜ | — | shared inbox の署名主体になる actor を公開していない |
| Shared inbox | ✅ | `src/ap/federation.ts` | `POST /inbox` を受ける |
| 受信 HTTP Signature | ✅ | Fedify | 明示的な skip 設定は無い。ただし `InboxContext.authentication` は使っていない（後述） |
| 送信 HTTP Signature | ✅ | Fedify | 署名は dispatcher の鍵で行う |
| Authorized fetch（署名付き GET） | ⬜ | — | `ctx.lookupObject()` は無署名。secure mode の相手は取得に失敗しうる |
| メタデータのキャッシュ | ✅ | `src/app.ts` | `/.well-known/*` 60 秒、`/nodeinfo/*` 300 秒 |

## 2. Actor と鍵

`src/ap/federation.ts` の `setActorDispatcher` が出すもの。

| 項目 | 状態 | 備考 |
|---|---|---|
| Actor ドキュメント | ✅ | `Person` 固定。`id` / `preferredUsername` / `name` / `summary` / `url` / `inbox` / `outbox` / `followers` / `following` / `endpoints.sharedInbox` |
| 鍵 | ✅ | RSA (RS256) + Ed25519。`publicKey` と `assertionMethods` の両方で公開 |
| 鍵の保存 | ✅ | ブラウザ生成の秘密鍵を `USER_KEK` で AES-GCM 暗号化（`src/ap/keys.ts`） |
| `icon` / `image` | ✅ | ローカルのアバター・バナーを AP の `Image { url }` として出力する |
| `attachment`（プロフィール項目） | ✅ | `users.fields` を `PropertyValue` として Actor に出力する |
| `published` | ⬜ | — |
| `featured` / `featuredTags` | ⬜ | dispatcher 自体が無い |
| `tag`（カスタム絵文字） | ⬜ | 絵文字の連合は無い |
| `manuallyApprovesFollowers` | ✅ | `users.is_locked` を反映する |
| `discoverable` | ✅ | `users.is_explorable` を反映する |
| `alsoKnownAs` / `movedTo` | ⬜ | アカウント移行に未対応 |
| 鍵ローテーション・失効 | ⬜ | 生成は signup 時のみ（`docs/design/security.md` S-20） |
| 受信 `Update`(Actor) | ✅ | `handleUpdate` が `Person` の name / summary / icon / image / fields / locked を保存する |
| 送信 `Update`(Actor) | ✅ | `i/update` / Mastodon プロフィール更新でリモートフォロワーへ送る |

## 3. Collections

| コレクション | 状態 | 備考 |
|---|---|---|
| followers | ✅ | `accepted` のみ。`follows.id` のカーソルで 50 件ずつページング |
| following | ✅ | 同じく `follows.id` のカーソルで 50 件ずつページング |
| outbox | △ | `public` / `unlisted` のみ、20 件/ページ。純リノート（`announces`）と Like は含まない |
| liked | ⬜ | `setLikedDispatcher` 未設定 |
| featured | ⬜ | `setFeaturedDispatcher` 未設定 |
| replies / likes / shares | ⬜ | Note にコレクション URL を載せていない |
| featured_tags | ⬜ | — |
| collections/:id | ⬜ | — |

## 4. Object（Note）

| 項目 | 状態 | 備考 |
|---|---|---|
| Note の基本表現 | ✅ | `content` / `summary` / `sensitive` / `url` / `published` / `updated` / `to` / `cc` |
| Tombstone | ✅ | 削除済み投稿は `Tombstone` |
| 可視性の強制 | ✅ | `.authorize()` を設定。followers / direct は署名付き GET の署名者を照合し、未署名は拒否する |
| `inReplyTo` | ✅ | `postToNote()` が `in_reply_to_uri` から `replyTarget` を出す |
| `tag`（Mention / Hashtag / Emoji） | ✅ | 送信は Mention / Hashtag / ローカル絵文字。受信した Emoji tag は `remote_emojis` に保存（`src/ap/tags.ts`） |
| `attachment` | ✅ | 送信は `note_files` から Image / Document。受信は `post_attachments` に保存して API に反映 |
| `replies` / `likes` / `shares` | ⬜ | 出さない |
| 引用（`quote` / `_misskey_quote` 等） | △ | 送信は `quote` / `quoteUrl`、受信は `quoteId` / `quoteUrl` から保存。QuoteRequest / 認可は未対応 |
| `Question` / `Article` / `Page` | ⬜ | Note 以外の dispatcher が無い。投票は連合しない |
| audience（`direct` / `specified`） | △ | `direct` は配送を停止（S-02 の漏洩は解消）。mention / specified の宛先モデルは未実装で、audience は暫定値 |
| 受信 JSON の保存 | ✅ | `posts.raw_json` に保存 |

## 5. 受信（Inbox）

`src/ap/federation.ts` で `on(...)` を登録しているリスナーと、`src/ap/inbox.ts` の実装。

| Activity | 状態 | 備考 |
|---|---|---|
| `Follow` | △ | 即 `accepted` で保存し `Accept` を返す。リモート Actor の取得に失敗しても follow 行は作り、`Accept` を送らないことがある |
| `Accept` | ✅ | followee の一致を確認して `accepted` に |
| `Reject` | ✅ | こちらからの Follow を拒否された場合に削除。ローカル宛て Follow は自動承認なので、この経路は使われない |
| `Undo` | △ | Follow / Like / Announce / 埋め込み EmojiReact のみ。Block の Undo は無い |
| `Create` | △ | Note / 添付 / 絵文字 / 引用を保存。投票・言語は捨てる。attribution / host を検査し、既存 URI は上書きしない（S-04 解消）。重複配信の処理自体は再実行される |
| `Update` | △ | Note の本文 / summary / sensitive / 添付と Actor プロフィール更新に対応。Note のタグ・メンション・可視性の更新は未対応 |
| `Delete` | △ | Note のみ。Actor の削除は無視し、投稿は残る |
| `Like` | ✅ | 対象 Note が未取得なら取得して保存し、リアクションと通知を生成 |
| `Announce` | ✅ | 対象 Note が未取得なら取得して保存し、Announce と通知を生成 |
| `EmojiReact` | △ | `content` の文字列のみ保存。カスタム絵文字 URL は解決しない |
| `Block` | ⬜ | フォールバックで `ignored` 記録のみ |
| `Flag` | ⬜ | 通報・管理者通知は無い |
| `Move` | ⬜ | アカウント移行は無い |
| `Add` / `Remove` | ⬜ | featured / pinned の連合は無い |
| `Question` / `Vote` | ⬜ | 投票は無い |
| `QuoteRequest` / `QuoteAuthorization` | ⬜ | 引用許可は無い |
| `Listen` | ⬜ | 記録のみ |
| 未知の Activity | ✅ | `handleOtherActivity` が raw JSON を `ignored` として保存 |

### 受信の共通処理と注意点

- 署名検証は Fedify に委譲している。ただし Fedify 2.5 の `InboxContext.authentication` /
  `isActorAuthenticated()` は使っておらず、**宣言された `actor` が認証済み主体と一致するかを
  明示的には検証していない**（転送・成りすましの扱いは Fedify の既定挙動に依存）。
- `activities` への記録は `uri` の UNIQUE で重複を無視するが、`insertActivity()` は戻り値を
  返さないため**処理は再実行される**。副作用の冪等性は各テーブルの UNIQUE に依存する。
- ホスト単位のレート制限・バックオフ・ドメインポリシーは無い（S-11 / S-15）。
- リモート HTML を無加工で保存・返却する（S-16）。
- リモート `Create` は reply / mention の通知を生成する（quote は未対応）。
  ストリーミングには流さない。
- リスナーの例外は `onError` でログするだけ。

## 6. 送信（Outbox / delivery）

`src/ap/outbound.ts` と `src/domain/interactions.ts` から Fedify の `sendActivity()` を呼ぶ。

| Activity | 状態 | 宛先 | 備考 |
|---|---|---|---|
| `Create` | ✅ | リモート followers + 返信先 / 引用先 / メンション先 | `direct` は `visible_actor_ids` の各 Inbox へ個別配送。フォロワーと明示宛先は重複排除 |
| `Update`(Note) | ✅ | リモート followers + 返信先 / 引用先 / メンション先（direct は個別） | — |
| `Delete`(Note) | ✅ | リモート followers + 返信先 / 引用先 / メンション先（direct は個別） | Tombstone を送る |
| `Follow` | ✅ | 対象 actor の inbox | リモート Actor が既知で inbox を持つ場合のみ |
| `Undo`(Follow) | ✅ | 対象 actor の inbox | follow URI が必要 |
| `Accept` | ✅ | フォローしてきた actor | 受信ハンドラ内で送る。インスタンス運用上は自動承認 |
| `Reject` | ⬜ | — | 送る経路が無い |
| `Like` / `Undo`(Like) | ✅ | 投稿者 | — |
| `Announce` / `Undo`(Announce) | ✅ | booster のリモート followers + 投稿者 | audience も元 Note に合わせる。`direct` は送らない |
| `EmojiReact` / `Undo`(EmojiReact) | ✅ | リモート作者 | Undo は保存した activity URI を使う |
| `Update`(Actor) | ✅ | リモート followers | name / summary / icon / image / fields / locked / discoverable を反映 |
| `Block` / `Flag` / `Move` | ⬜ | — | — |
| 配信キュー | ✅ | — | Cloudflare Queue + `processQueuedTask`（`src/queue.ts`） |
| 再試行 | △ | — | 失敗は `message.retry()`。Queue の `maxRetries: 5` で打ち切り、DLQ・送信ログは無い（`cloudflare.config.ts`） |
| 送信失敗時 | △ | — | ログだけ出してローカル処理は成功扱い |

## 7. リモート解決と連合 UX

| 機能 | 状態 | 備考 |
|---|---|---|
| 受信 Activity からの Actor 取得 | ✅ | inbox ハンドラが `ctx.lookupObject()` で取得し `ensureRemoteActor` |
| Actor の再取得・更新 | △ | `Update(Person)` と `federation/update-remote-user` は反映するが、TTL による定期再取得は無い |
| WebFinger（acct → actor） | ✅ | `resolveRemote()` が Fedify の `lookupObject("acct:…")` を使う。未取得の acct は認証必須 |
| `users/show`（`username@host`） | ✅ | 未取得なら WebFinger で解決して保存（要認証。`src/routes/misskey/users.ts`） |
| Mastodon `accounts/lookup`（`user@host`） | ✅ | 同じ解決器。未知のリモートは要認証 |
| 照会（`ap/show` / `ap/get`） | ✅ | ローカル → DB → リモート取得の順。認証必須で、ローカル Note は可視性を検査 |
| リモートユーザーのフォロー | ✅ | `users/show` で Actor を保存した後、`following/create` にその `userId` を渡せる |
| 返信先・スレッドのオンデマンド取得 | △ | 受信 Announce / 引用 / 返信 / Like は対象 Note が未取得なら取得して保存する。親をたどるスレッド全体の取得は無い |
| Actor の TTL キャッシュ・定期更新 | ⬜ | 照会のたびに取得する。既知 Actor の再取得は Note / inbox 欠落時のみ |
| `federation/instances` | △ | `actors` から集計。NodeInfo・ソフトウェア名・アイコン・モデレーション状態は無い（`src/routes/misskey/federation.ts`） |
| リモートのアバター表示 | ✅ | `icon_url` を保存し直リンク。メディアプロキシは無い |
| アカウント移行（Move / alias） | ⬜ | — |

## 8. モデレーション・ポリシー

| 機能 | 状態 | 備考 |
|---|---|---|
| ドメインブロック / サイレンス | ⬜ | 受信を拒否する層が無い |
| ドメイン許可リスト | ⬜ | — |
| ユーザーの block / mute | ⬜ | `docs/design/security.md` S-15 |
| locked（承認制フォロー） | ✅ | `manuallyApprovesFollowers` を `users.is_locked` から出力し、保留 Follow の Accept / Reject と通知に対応 |
| 通報（Flag） | ⬜ | 受信も管理者通知も無い |
| 停止（suspend） | ⬜ | Actor / ドメイン単位の停止状態が無い |
| Authorized fetch | ⬜ | 自分の Object を署名要求にしていない |
| Object の可視性チェック | ❌ | dispatcher に `.authorize()` が無い |

## 9. データ・配信基盤

| 項目 | 状態 | 備考 |
|---|---|---|
| 受信 Activity ログ | ✅ | `activities`（direction は常に `in`）。`error` 列は未使用 |
| 送信 Activity ログ | ⬜ | 配信結果を記録していない |
| Activity の GC | ⬜ | 無期限に増える（S-12） |
| `raw_json` の GC | ⬜ | `posts.raw_json` も無期限（S-12） |
| インスタンス表 | ⬜ | 専用テーブルは無く `actors` から都度集計 |
| メディアキャッシュ | ⬜ | リモート添付は URL のみ保存。アバターも直リンクでプロキシしない |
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
| 受信 Note の mention / reply 通知 | ✅ | `test/ap/federation.ap-test.ts` |
| 送信 Note の Mention / Hashtag / Emoji tag | ✅ | `test/ap/federation.ap-test.ts` |
| 添付ファイルの attachment | ✅ | `test/ap/federation.ap-test.ts` |
| 引用の送受信 | ✅ | `test/ap/federation.ap-test.ts` |
| 受信した添付・カスタム絵文字の保存 | ✅ | `test/ap/federation.ap-test.ts` |
| EmojiReact の activity 構築・URI 保存 | ✅ | `test/ap/federation.ap-test.ts` |
| followers / following のページング | ✅ | `test/db/follows.test.ts` |
| WebFinger / Actor / Collections の HTTP | ⬜ | 解決器は注入した lookup でテスト。実 HTTP は未テスト |
| 署名付き GET の成功経路 | ⬜ | 署名生成が必要 |
| Outbox / delivery / Queue | ⬜ | テストが無い |
| `parseRemoteActor` / `parseRemoteNote` の PBT・fuzz | ⬜ | — |

`@fedify/vocab` を全 Vitest ワーカーで読み込むとプールが枯渇するため、
連合テストは `bun run test:federation` で 1 ファイルだけ実行する（CI でも実行）。

## 11. 既知の乖離と関連レビュー

- `docs/design/security.md` のうち連合に直接関係する項目:
  2026-12-09 に S-02（`direct` の配送停止）、S-04（`Create` の insert-only 化と
  attribution / host 検査）、Object dispatcher の可視性を修正した。
  S-03（`ap/show` の可視性）も認証と可視性検査で解消した。
  S-15（モデレーション不全）、S-16（リモート HTML の未サニタイズ）、S-12（保持・GC）は未修正。
- [misskey.md](./misskey.md) と [roadmap.md](../roadmap.md) では、連合動作に欠落がある
  項目を `△` に修正済み（以前は `✅`）。リモート解決と `ap/get` / `ap/show` は
  今回の修正で実装済みになった。
- [activitypub.md](./activitypub.md) の P0 / P1 には、instance actor、liked / featured、
  `Question`、`Block` / `Flag` / `Move`、引用など、本書で ⬜ の項目が含まれる。
  あちらは目標仕様として読む。

## 12. 次に着手するなら

依存関係を考慮した順序。部分実装を増やさないため、各項目はテストまで含めて完了させる。

1. 引用の認可（`QuoteRequest` / `QuoteAuthorization`）と、未知の引用先の取得。
2. メディアプロキシ / キャッシュと、受信添付のサイズ検証。
3. モデレーション: ドメインブロック、停止、通報（`Flag`）。
4. 受信 Note の quote 通知のストリーミング配信。
5. スレッドのオンデマンド取得と Actor の TTL キャッシュ。
6. 連合の HTTP 統合テストの拡充（Inbox / Outbox / Queue / 署名付き GET / EmojiReact 配送）。

## 更新ルール

- Activity の受信・送信を追加したら、該当する表に 1 行追加し、状態を更新する。
- 設計上の仕様は [activitypub.md](./activitypub.md)、REST の公開面は
  [implementation-status.md](./implementation-status.md) に書き、本書には現在の挙動だけを書く。
- 未実装のままスタブを登録しない。部分実装はコードに TODO を残し、△ にする。
