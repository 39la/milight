<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# 上流テスト資産の活用方針

Mastodon / ActivityPub / Misskey の上流リポジトリが持つテスト資産を、
この実装のテストにどこまで再利用できるかを整理します。

結論として、**そのまま実行できるものは少ない**。一方で、
**Mastodon の OpenAPI スキーマ**と **Misskey のテストケース・エラー定義**は
「仕様のオラクル」としてすぐ使えます。上流テストの丸ごと実行より、
契約の抽出と差分検出に寄せる方が費用対効果が高いです。

## 前提

- 対象は 2026-12-09 時点の上流。
- Misskey はローカルの checkout を `MISSKEY_DIR` で渡す。バージョンは
  `frontend/misskey/lock.json` を正とする。特定の git-ignored ディレクトリを
  前提にしない。
- Mastodon はリポジトリを保持していない。必要なファイルだけ取得する。
- 上流テストをそのまま `vp test` に混ぜない。実行環境も前提データも違う。

## 資産台帳

| 出所 | 資産 | 規模 | そのまま実行 | 使える形 | ライセンス |
|---|---|---|---:|---|---|
| Mastodon | `spec/requests/api/v1` | 109 spec | 不可（RSpec / Rails / DB） | ケースの抽出、期待値の参照 | AGPL-3.0 |
| Mastodon | `spec/requests/api/v2` | 12 spec | 不可 | 同上 | AGPL-3.0 |
| Mastodon | `spec/requests/activitypub` | 11 spec | 不可 | inbox / outbox の期待値 | AGPL-3.0 |
| Mastodon | `spec/serializers/activitypub` | 43 spec | 不可 | JSON-LD の形の参照 | AGPL-3.0 |
| Mastodon | `spec/fixtures/requests/*.txt` | 36 files | 一部可 | AP / WebFinger の生HTTP fixture | AGPL-3.0 |
| Mastodon | [abraham/mastodon-openapi](https://github.com/abraham/mastodon-openapi) | 174 paths / 153 schemas | **可** | **レスポンスのスキーマ検証** | MIT |
| Misskey | `packages/backend/test/e2e` | 31 files | 一部可（adapter、`api-visibility` 46/78） | 実行 + ケース抽出 | AGPL-3.0 |
| Misskey | `packages/backend/test-federation` | 9 files | 不可（Misskey 2台構成） | 連合シナリオの参照 | AGPL-3.0 |
| Misskey | `packages/misskey-js` の型 | endpoint 型・entity 型 | 型検査のみ | 型オラクル、クライアントE2E | MIT |
| Misskey | endpoint の `errors` 定義 | 438 endpoints | 可（データ抽出） | `code` / `id` の互換検証 | AGPL-3.0 |
| ActivityPub | [FediTest](https://github.com/fediverse-devnet/feditest) | framework + 11 WebFinger cases + system2/3 | 不可（Python / 実サーバー / 対話） | WebFinger ケースの移植 | MIT |
| ActivityPub | `@fedify/testing` | MockFederation / MockContext | 可（Node） | AP 層の単体テスト | MIT |
| ActivityPub | [go-fed/testsuite](https://github.com/go-fed/testsuite) | 旧世代 | 条件付き | inbox の外部テスト | AGPL-3.0 |

## 実測: Mastodon OpenAPI はすぐ使える

`abraham/mastodon-openapi` の `dist/schema.json` を Ajv 2020 で読み、
現在の serializer の返却値を `components.schemas` に直接突き合わせた結果です。

| 型 | 結果 | 不足している必須フィールド |
|---|---|---|
| `Account` | NG | `uri`, `indexable` |
| `Status` | NG | ネストした `account` の `uri`, `indexable` |
| `Relationship` | NG | `note`, `requested_by` |
| `V1Instance` | NG | `rules`、`configuration.accounts`、`configuration.media_attachments`、`configuration.polls` |
| `Marker` | OK | — |

これは「ドキュメント上の必須項目」との差であり、実クライアントが落ちるとは
限りません。ただし `Account.indexable` や `Relationship.note` のような
比較的新しいフィールドは、公式クライアントが無条件で読む可能性があります。
**テストで検出できる種類の差分**なので、最初に自動化する価値があります。

### 使い方

1. スキーマを commit で固定する（`main` を直接読まない）。
2. 実装済みの path と `components.schemas` だけを抽出した小さな JSON を作る。
   - 全量は約 1.5 MB あり、テスト fixture としては大きい。
   - 抽出スクリプトは上流の schema を入力にする。
3. Ajv 2020 で `allErrors: true`、`strict: false`、`validateFormats: false`。
4. L1 の serializer テストでは返却値、L2 では実際のレスポンスを検証する。
5. `additionalProperties` は許容する。必須フィールドの欠落だけを見る。

注意点:

- これは Mastodon 本体の実行時スキーマではなく、ドキュメントから生成した
  非公式スキーマ。仕様の正はあくまで上流のドキュメントと実装。
- `format` は検証しない。`date-time` の揺れでノイズになる。
- バージョンは固定しないと、上流の週次更新でテストが勝手に変わる。

## 実測: Misskey の資産

### エラー `id` はエンドポイント固有

Misskey の `error.id` は「エラー種別ごとの固定 UUID」ではなく、
**エンドポイントごとの定義**です。上流の `endpoints/**/*.ts` から
`code` と `id` の組を抽出すると、184 種類の `code` に対して多数の UUID があり、
同じ `code` でもエンドポイントが違えば `id` が異なります。

例:

- `NO_SUCH_USER`: 29 種類の `id`
- `NO_SUCH_FILE`: 20 種類の `id`
- `NO_SUCH_NOTE`: 21 種類の `id`
- `ALREADY_FOLLOWING`: 2 種類の `id`

現在の実装は `MISSKEY_ERROR_IDS` に 2 種類だけを持ち、それ以外は
リクエストIDを返します。公式クライアントが `code` ではなく `id` で分岐する
箇所に限れば問題になりませんが、上流の e2e は多くの `id` を固定しています。

**推奨**: 全エンドポイントの全 `id` を追うのではなく、実装済みエンドポイントの
うちクライアントが分岐に使うものだけを `(endpoint, code) -> id` で持つ。
その一覧を上流から生成し、レスポンスの `id` を検証する。

### e2e はアダプタ経由で一部動く

`packages/backend/test/e2e` は Vitest で書かれており、`../utils.js` を差し替えると
**上流ファイルをコピーせずに** 一部を実行できます。`MISSKEY_DIR` の
`api-visibility.ts` を Workers Vitest 上で走らせた結果は
**46 passed / 32 failed（78件）**。`note-notify.ts` は **2 passed / 6 failed（8件）**。

ハーネス:

- `test/upstream/vitest.config.ts`: `MISSKEY_DIR` の e2e を include し、
  importer が上流 e2e のときだけ `../utils.js` を `test/upstream/utils.ts` に解決する。
- `test/upstream/utils.ts`: `signup` を seed に置き換え、`api()` を
  `app.request()` に接続する。
- 実行: `MISSKEY_DIR=/path/to/misskey bunx vitest run --config test/upstream/vitest.config.ts api-visibility`
- 既定の `bun run test` には含めない。AGPL のテストをコピーしない。CI では回さない。

障害:

- `test/utils.ts` が `@/...` を import するファイルは、このアダプタでは解決できない。
  `initTestDb` / 管理API / upload を使うファイルも対象外。
- `signup` を seed に置き換えるため、signup 自体を検証するテストには使えない。
- 既知の `error.id` を固定するテストは、実装が request id を返す間は落ちる。
- DB リセットを前提にするファイルは、アダプタ側に reset を足す必要がある。

**失敗は仕様差のリストとして読めます**。今回の32件は主に次です。

1. `notes/show` の hidden note: Misskey は 200 + `isHidden: true`、こちらは 404。
2. `notes/reactions` の不可視ノート: Misskey は 400 `NO_SUCH_NOTE` +
   固定 `id`、こちらは 404 + request id。
3. `visibleUserIds` を無視しているため、specified の宛先判定ができない。
4. `following/list` の通知設定フィルタ（`note-notify.ts`）が未実装。

frontend の Playwright e2e は `reset-db` / `admin/accounts/create` /
パスワード signin を前提にするため、そのままは動きません。公式クライアントの
起動は既存の CDP ハーネスで見ます。federation は Misskey 2台構成なので対象外です。

そのため、丸ごと実行するのではなく **アダプタで動くファイルから** 始め、
失敗を `test/spec` の `it.fails` に落とすのが現実的です。

優先して拾う価値があるファイル:

| 上流ファイル | 拾う内容 | 既存テストとの関係 |
|---|---|---|
| `test/e2e/note.ts` | 本文の trim、空文字→`text: null`、引用/返信/renote の境界 | 一部あり。境界が薄い |
| `test/e2e/api-visibility.ts` | public/home/followers/specified の全組み合わせ | 一部あり。組合せが薄い |
| `test/e2e/endpoints.ts` | `signup`、`i/update`、バリデーション、エラー | 一部あり |
| `test/e2e/users.ts` | プロフィール、relation、pin | 一部あり |
| `test/e2e/well-known.ts` / `nodeinfo.ts` | discovery の完全な期待値 | AP/Fedify 側が未テスト |
| `test/e2e/announcements.ts` | お知らせの未読管理 | 未テストに近い |

移植するときは、上流のテスト名を `describe` に残すと
「どの上流ケースを拾ったか」が追えます。コードはコピーせず、
こちらの API 契約として書き直します（AGPL の混入を避ける）。

### `misskey-js` の型

`misskey-js` は MIT で、`Endpoints` と `entities` の型を持ちます。
これを devDependency として固定できれば、response の型検査に使えます。

ただし現状の serializer は `Record<string, unknown>` を返すため、
そのままでは型オラクルになりません。次のどちらかが必要です。

- serializer の返却型を `misskey.entities.Note` などに寄せる（本質的だが変更大）
- テスト側で最小限の `Pick` を定義し、クライアントが読むフィールドだけを型で固定する

まずは後者で十分です。公式クライアントの E2E（CDP ハーネス）は既にあり、
そちらは `misskey-js` の型に依存せず動いています。

### OpenAPI 生成

Misskey 本体には `src/server/api/openapi/gen-spec.ts` があり、
endpoint の `meta` / `paramDef` から OpenAPI を生成できます。
生成には backend のビルドが必要で、今すぐの採用は重い。
Mastodon 側の Ajv 検証が軌道に乗った後の P2 とします。

## ActivityPub

### FediTest

MIT で、WebFinger のサーバー側ケースが 11 本、連合の system2/3 ケースがあります。
ただし実行には Python と実サーバー、テストプラン、ノードドライバが必要です。
Mastodon 用ドライバは UBOS / SaaS 前提で、fallback は対話プロンプトです。
この実装をそのままノードとして差し込むのは現実的ではありません。

**使える部分**: WebFinger の MUST ケース。

- `resource` なしは 400
- `resource` なしで JRD を返さない
- `Content-Type` が `application/jrd+json`
- 存在しない resource は 404
- CORS ヘッダ
- 不正な `resource` を拒否
- HTTPS へのリダイレクト

これらは Fedify の WebFinger 実装に対して、こちらの L3 / Node テストとして
書き直せます。FediTest のコードをコピーする必要はありません。

連合の system2/3（follow / reply / announce / delete / update）は、
2台以上のノードと非同期の反映待ちが必要です。L3 を再導入してからです。

### `@fedify/testing`

MIT で、`MockFederation` / `MockContext` / `createInboxContext` を提供します。
`@fedify/fedify` を Workers Vitest で import できない問題を避け、
Node 側のテストプロジェクトで AP 層を単体テストできます。

対象:

- `src/ap/parse.ts` の `parseRemoteActor` / `parseRemoteNote`
- `src/ap/objects.ts` の `postToNote` / `postToCreate`
- `src/ap/inbox.ts` の各ハンドラ（`InboxContext` をモック）
- `src/ap/keys.ts` の鍵生成・復号

ただし `@fedify/testing` は Fedify 自体のテスト用で、Mastodon / Misskey の
テストケースではありません。上流資産というより「AP をテスト可能にする道具」です。

### Mastodon の AP fixture

`spec/fixtures/requests/*.txt` には actor、WebFinger、host-meta、Atom feed の
生HTTPレスポンスが 36 個あります。AP のパース境界の実データとして有用です。

- `activitypub-actor.txt`: Person actor
- `activitypub-webfinger.txt`: JRD
- `activitypub-feed.txt`: feed
- `.host-meta.txt`: XRD
- 文字コード・リダイレクト・壊れた入力のケース

AGPL の fixture なので、リポジトリへコピーするのではなく、
上流チェックアウトから読むか、同等の入力を自作するのが安全です。
Fedify が既にパースする部分に使うより、`ap/parse.ts` の境界値に使う方が効果的です。

### 採用しないもの

- W3C の AP Test Suite Taskforce: 実体は管理用リポジトリで、実行可能なスイートではない。
- `go-fed/testsuite`: 2020 年で更新が止まっており、AGPL。inbox の外部テストに
  使う余地はあるが、優先度は低い。

## 再利用パターン

| パターン | 内容 | 向く資産 | コスト |
|---|---|---|---|
| A. スキーマ検証 | 上流の JSON Schema / OpenAPI にレスポンスを突き合わせる | Mastodon OpenAPI | 小 |
| B. データ抽出 | 上流の定義（error id、endpoint 一覧）を fixture 化する | Misskey errors | 小 |
| C. ケース移植 | 上流テストの振る舞いをこちらのテストとして書き直す | Misskey e2e、Mastodon RSpec | 中 |
| D. 外部実行 | 上流チェックアウトのテストをアダプタ経由で実行する | Misskey e2e（一部） | 中 |
| E. 外部ツール | 別プロセスの適合性テストを実サーバーに当てる | FediTest、go-fed | 大 |

推奨は **A → B → D（動くファイルのみ）→ C → E** の順。
D は認証・管理API・DB が合わないファイルには使わない。

## 実行 tier の提案

```text
test/
  contract/                 # 上流スキーマとの契約。速い。通常の vp test に含める
    mastodon-openapi.test.ts
  compat/                   # 上流ケースを移植した互換テスト。通常の vp test
    misskey/
  upstream/                 # 外部チェックアウトや実サーバー。別コマンド
```

- `test/contract` はネットワーク不要。schema の抽出物を commit する。
- `test/compat` は既存の `app.request` + D1 で動く。上流ケース名を残す。
- `test/upstream` は `MISSKEY_DIR` や `cf dev` がなければ skip し、
  「実行していない」ことを明示する。CI では回さない。
- 既定の `vp test` には contract と compat だけを入れる。
  上流の実サーバー依存テストで通常のフィードバックを遅くしない。

## 優先順位

| 優先 | 施策 | 成果 | 工数 | 前提 |
|---:|---|---|---:|---|
| P0 | Mastodon OpenAPI の Ajv 検証 | 必須フィールド欠落を自動検出。既に8件検出済み | 0.5〜1日 | なし |
| P0 | Misskey `error.id` の `(endpoint, code)` 表 | 公式クライアント互換の改善 | 0.5〜1日 | 実装済み endpoint の確定 |
| P1 | Misskey e2e のアダプタ常設化 | 実行可能なファイルの回帰スコアボード | 0.5〜1日 | `test/upstream` |
| P1 | Misskey e2e からのケース移植 | visibility / note / profile の穴を埋める | 2〜4日 | 既存 L2 |
| P1 | Node 側 AP テスト（`@fedify/testing`） | parse / objects / inbox の単体テスト | 2〜3日 | 第2の Vitest project |
| P1 | FediTest WebFinger ケースの移植 | discovery の MUST を固定 | 1〜2日 | AP ルートをテスト可能に |
| P2 | Misskey OpenAPI 生成 | Misskey 側のスキーマ検証 | 3〜5日 | backend build |
| P2 | FediTest 連合シナリオ | follow / reply / announce の E2E | 3〜5日 | L3 の復活 |
| P2 | Mastodon RSpec のケース抽出 | エッジケースの拡充 | 継続 | 対象 endpoint の選定 |

## 今すぐ直すべき差分

1. `serializeAccount` に `uri` と `indexable` を追加する。
2. `serializeRelationship` に `note` と `requested_by` を追加する。
3. `serializeInstanceV1` に `rules` と `configuration.accounts` /
   `configuration.media_attachments` / `configuration.polls` を追加する。
4. Misskey の `error.id` を、実装済み endpoint の範囲で上流に合わせる。
5. `cf dev` がこの環境で `ECONNRESET` で起動しない問題を切り分ける。
   これは FediTest / Misskey e2e の前提になる。

## 未解決

- Mastodon OpenAPI は非公式。どのバージョンを正とするか。
- `error.id` の互換をどこまで追うか。クライアントが実際に分岐する ID の一覧が必要。
- Misskey e2e のケースをどこまで移植するか。全 31 ファイルは過剰。
- AP の Node テストを Vitest の別 project にするか、`node --test` にするか。
- `cf dev` の起動失敗が環境依存か、現在の作業ツリーの変更由来か。
