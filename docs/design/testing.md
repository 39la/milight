# テスト方針

この文書は、どの層で何をテストし、どこまでを契約として固定するかを定めます。
PBT（property-based testing）、Fuzzing、Mutation testing は導入予定として、
対象と運用ルールを先に決めておきます。

- ブラックボックステスティング
- misskey / mastodon仕様を元にしたPBT

## 現状

- 23 ファイル / 259 passed + 7 expected fail（266 件）、実行は約 25 秒。
- L1（純粋関数）と L2（`app.request` + 実 D1 / KV / WebAuthn）が中心。
- L3（`cf dev` を起動する E2E）は削除済み。将来再導入する。
- PBT は `fast-check` で導入済み（`test/**/*.property.test.ts`、8 files / 57 tests）。
- Fuzzing は Jazzer.js を導入済み（`fuzz/http.fuzz.ts`、`bun run test:fuzz`）。
- Mutation は StrykerJS を導入済み（`stryker.config.json`、現在は
  `src/lib/http.ts:6-12` に限定）。
- PBT 導入時に Misskey の `limit` が 0 になる境界を検出し、修正した。
- 最大の穴は ActivityPub（Fedify を Workers Vitest で import できない）と
  Queue consumer。

## 層

### L1: 純粋関数

バインディングを使わない関数をテストします。

- 入力パーサ（`src/lib/http.ts`, `src/api/*/params.ts`, `src/lib/consent.ts`）
- 可視性・audience の変換（`src/domain/posts.ts`）
- シリアライザ（`src/api/*/serializers.ts`）
- エラー envelope の組み立て（`src/lib/errors.ts`）
- `src/env.ts` / `src/lib/origin.ts`

### L2: Workers 統合

`app.request(path, init, env)` で HTTP 契約をテストします。実 D1 / KV /
WebAuthn を使います。

- `test/routes/api.test.ts`: mount 順、名前空間の取り合い、request id
- `test/routes/api.integration.test.ts`: 読み取り API、admin、NodeInfo、HTML
- `test/routes/auth.integration.test.ts`: OAuth、パスキー、MiAuth、Misskey 認証

### L3: E2E

現在はありません。`cf dev` を起動する L3 は一旦削除しましたが、将来再導入
します。再導入するときは [design/e2e-testing.md](./e2e-testing.md) の設計を
出発点にします。

## カバレッジ

Workers Vitest は V8 のネイティブカバレッジに対応していないため、Istanbul を
使います。

```sh
bun run test:coverage
```

- `vitest run --coverage` を実行する。
- `vite.config.ts` の `test.coverage` で `provider: "istanbul"`、
  reporter は `text` / `html` / `lcov`、出力先は `coverage/`。
- 2026-12-09 のベースライン: 23 files / 266 tests（259 passed + 7 expected fail）、
  **All files 66.99% statements / 49.95% branches / 71.16% functions /
  70.60% lines**。
- しきい値はまだ固定していない。まずベースラインを記録し、退行したときだけ
  レビューで止める。生出力は `.saqula/metrics/coverage.txt`。
- `coverage/` は `.gitignore` 済み。

## 実行環境

### ランナー

- `bun run test` → `vp test`（Vitest 5 + `@cloudflare/vitest-plugin`）
- 対象は `test/**/*.test.ts`
- `test/setup.ts` が `src/db/schema.ts` から生成した DDL を
  `applyD1Migrations` で適用する

### D1 / KV

- D1 はテスト間で分離されない。書き込みテストは `beforeEach` で
  `test/helpers/db.ts` の `resetDb` を呼ぶ。
- OAuth の KV は `resetOAuthKv` で消す。
- 読み取りテストは一意な ID で assert するか、`resetDb` で初期化する。
- セットアップは HTTP ではなく seed ヘルパーを使う。テスト対象がその HTTP
  でない限り、API 経由で前提を作らない。

### WebAuthn

`test/helpers/webauthn.ts` のソフトウェア認証器を使います。CBOR / COSE / DER
署名の検証経路は本物を通し、`@simplewebauthn/server` をスタブしません。

### 時刻と乱数

- 期限まわりは `now` を引数で注入し、`sleep` しない。
- 乱数に依存するテストは、結果の一意性や形式だけを assert する。
- PBT / Fuzzing の seed は失敗時にログへ出し、再現できるようにする。

## 配置と命名

```text
test/
  env.test.ts
  lib/                 純粋関数
  domain/              ドメインの純粋ロジック
  api/                 シリアライザ
  routes/              L2 統合
  helpers/             seed / WebAuthn
  setup.ts
```

- ファイル名は `<area>.test.ts`。
- PBT は `<area>.property.test.ts`。`*.test.ts` にマッチするので追加設定は不要。
- Fuzzing は `test/fuzz/<area>.fuzz.test.ts`。通常の `vp test` には混ぜず、
  導入時に `vite.config.ts` の `test.exclude` へ `test/fuzz/**` を追加して、
  別スクリプトから実行する。
- `describe` には層が分かる接頭辞を付けてよい（例: `L2-04 Mastodon status`）。
  ただし必須ではない。ファイルの場所で層が分かることを優先する。

## 何を assert するか

### 契約

- ステータスコード
- レスポンスの envelope（Mastodon / Misskey / OAuth / admin / generic）
- `X-Request-Id` と Misskey の `error.id` の一致
- 可視性、ページネーション、NodeInfo の件数
- 認証後のトークンで叩けること、失効後に叩けないこと

実装の内部構造（SQL の形、関数の呼び出し回数）は assert しません。

### エラー

- 4xx は名前空間ごとの文言と status を assert する。
- 5xx は「内部情報が出ないこと」を assert し、内部メッセージは assert
  しない。マスクが外れたときにテストが通ってしまうため。
- `assertNever` の網羅性は型で守る。テストで全エラー種を列挙しない。

## PBT

### ツール

`fast-check@4.11.0` を導入済みです。Vitest との連携には
`@fast-check/vitest` を使う予定ですが、現在は `fc.assert(fc.property(...))`
を直接使っています。

### 対象

L1 の純粋関数を中心にします。

- `stringValue` / `optionalString` / `stringArrayValue` / `splitStringValues`
- `numberValue`
- `parsePagination`（Mastodon / Misskey）
- `parseVisibility`（Misskey → サーバーの可視性）
- `parseUserRef` / `parseNoteId`
- `misskeyIdSchema` / `integerParamSchema` / `booleanParamSchema`
- `noteVisibilitySchema` / `noteCreateSchema` / `notePartialBulkSchema`
- `isValidReaction` / `birthdaySchema` / `emojiNameSchema`
- `notificationTypesForClient`（Misskey → 保存語彙）
- `serializeNote` / `misskeyVisibility`
- `parseConsentAction`
- `visibilityFromAudience`
- `parseRemoteActor` / `parseRemoteNote`（Node 専用テスト）
- シリアライザの「JSON にできる」「必須フィールドが欠けない」

### プロパティの例

```ts
// 入力リーダーは任意の値で例外を投げない
fc.assert(
  fc.property(fc.anything(), (value) => {
    const result = stringValue({ value }, "value");
    expect(result === null || (result !== "" && result === result.trim())).toBe(
      true,
    );
  }),
);

// 可視性の分類は必ず 4 つのどれかで、public が最優先
fc.assert(
  fc.property(fc.array(fc.webUrl()), fc.array(fc.webUrl()), (to, cc) => {
    const visibility = visibilityFromAudience(to, cc, null);
    expect(["public", "unlisted", "followers", "direct"]).toContain(
      visibility,
    );
  }),
);

// ページネーションの limit は範囲内か fallback
fc.assert(
  fc.property(fc.string(), (limit) => {
    const { limit: parsed } = parsePagination({ limit });
    expect(parsed).toBeGreaterThan(0);
    expect(parsed).toBeLessThanOrEqual(40);
  }),
);
```

### 実行

```sh
bun run test:pbt
```

`vitest run property` で `*.property.test.ts` だけを実行する。現在は
8 ファイル / 57 tests。

Misskey 仕様から起こした主な不変条件:

- `parseVisibility` と `misskeyVisibility` の逆写像（public / home / followers /
  specified）
- `parsePagination` の limit 1..100・fallback・cursor の通過
- `noteCreateSchema` の「text か renoteId が必須」、text 上限、fileIds 16 件上限
- `:shortcode:` と絵文字リアクション。旗（regional indicator pair）は
  `Extended_Pictographic` に含まれないため、`isValidReaction` で明示的に許可した
- `birthdaySchema` の実在日チェック（うるう年を含む）
- `notificationTypesForClient` の favourite/reaction → 2 types、renote → reblog、
  未知タイプの無視
- `serializeNote` の可視性写像と JSON 直列化

### 実行ルール

- ケース数は純粋関数で 100、DB を伴うもので 10〜20 を目安にする。
- DB を伴う PBT は、各ケースの前に `resetDb` する。遅くなる場合は
  ケース数を減らすか、純粋関数に切り出す。
- 失敗時は seed と shrink 後の最小ケースをログに残す。
- PBT は「例」のテストを置き換えない。プロトコル契約は例で固定し、
  不変条件をプロパティで補う。

## 未実装仕様の spec test

Misskey の未実装仕様は `test/spec/` に `it.fails` で書き、実装された瞬間に
赤くなるようにしている。一覧と運用は
[misskey-spec-tests.md](./misskey-spec-tests.md) を参照。

```sh
bun run test:spec
```

## Fuzzing

### 対象

- HTTP の JSON body / query / header（admin, login, OAuth, Mastodon, Misskey）
- 入力パーサ（`readJsonObject`, `readRequestObject`, `parse*`）
- ActivityPub の JSON-LD（Node 専用）

### ルール

- 任意の入力で **500 を返さない**ことを主な契約にする。壊れた入力は 4xx。
- 例外が `onError` に落ちるのは想定外だけ。パーサの fuzz では
  「例外を投げない」または「既知のエラー型だけを投げる」を assert する。
- ネットワークアクセスはしない。Fedify の fetch が必要なものは Node 専用
  テストに分ける。
- 実行時間が長いので、通常の `vp test` には入れず `bun run test:fuzz` のような
  別スクリプトにする。

### 試行（Jazzer.js）

`@jazzer.js/core@4.0.0` を導入し、L1 の入力リーダーを対象にした。

```sh
bun run test:fuzz
```

- ターゲット: `fuzz/http.fuzz.ts`
  - `src/lib/http.ts` の `stringValue` / `optionalString` / `stringArrayValue` /
    `splitStringValues` / `numberValue` / `booleanValue`
  - `src/api/misskey/params.ts` の `parsePagination` / `parseUserRef` /
    `parseNoteId` / `parseVisibility`
- `bun build` で Node 用 ESM にバンドルしてから `jazzer` に渡す。
  Jazzer は TypeScript を直接読めないため。
- `bun run test:fuzz` は 10,000 runs。2026-12-09 時点ではクラッシュなし。
- Jazzer は Node 専用。Workers runtime の統合テストには使わない。
- 生成物は `.saqula/fuzz/`（gitignore 済み）。

## Mutation testing

### ツール

StrykerJS（`@stryker-mutator/core` + `@stryker-mutator/vitest-runner`）を
想定しています。

### 対象

まずは L1 のコアに限定します。

- `src/lib/http.ts`
- `src/lib/consent.ts`
- `src/domain/posts.ts`
- `src/domain/passkeys.ts`
- `src/domain/miauth.ts`
- `src/domain/apps.ts`
- `src/api/*/params.ts`
- `src/api/*/serializers.ts`

`src/routes/*` は HTTP の配線が中心なので、最初は対象外にします。L2 の契約
テストが厚くなったら追加します。

### 運用

- 最初はレポートのみ。閾値はベースラインを取ってから決める。
- 全コミットでは回さず、手動または夜間に回す。
- 生き残った mutant は「テストが弱い場所」として、PBT か例のテストを足す。

### 試行（StrykerJS）

`@stryker-mutator/core@10.1.1` + `@stryker-mutator/vitest-runner@10.1.1` を
導入した。設定は `stryker.config.json`。

```sh
bun run test:mutation
```

- 対象はまず `src/lib/http.ts:6-12`（`bearerToken`）だけ。
- テストは `test/lib/http.test.ts` と `test/lib/http.property.test.ts` に限定。
- 初回は 13 mutants すべて生存。`bearerToken` のテストを追加したところ
  **13/13 killed（mutation score 100%）** になった。所要 約30秒。
- HTML レポート: `.saqula/mutation/index.html`。
- 全ファイルを一度に回すと 163 mutants で時間がかかるため、まずは範囲を
  絞ってベースラインを取る。
- TypeScript 7 と Stryker 10.1.1 の `ts.parseConfigFileTextToJson` 非互換を
  避けるため、`tsconfigFile` を存在しないパスにして TSConfig の書き換えを
  スキップし、`disableTypeChecks: false` にしている。TypeScript を更新したら
  この回避策を見直す。
- `scripts/misskey-client` は `%%CLIENT_CONFIG%%` を含むため、
  `ignorePatterns` で除外している。

## ActivityPub の扱い

### 現状

- `@fedify/fedify` を Workers Vitest で import すると worker が落ちる。
- そのため actor / outbox / inbox / WebFinger / NodeInfo 2.1 は L2 にない。
- E2E（L3）は削除済みだが、将来再導入する。

### 方針

- `vp test` のテストから Fedify を import しない。
- `ap/parse` / `ap/objects` など Fedify 依存の薄いものは、Node 専用の
  テスト（`node --test`）に切り出す。
- inbox / federation は、Node で `InboxContext` をモックするか、L3 を
  再導入するまで未テストとして明示する。
- 未テストのままにする場合も、`docs/design/error.md` や roadmap に
  「どこが未検証か」を残す。

## 未テストの領域

現時点で意図的にテストしていない、またはテストが薄い領域です。

- ActivityPub の受信・送信（inbox / outbox / WebFinger / actor 文書）
- `POST /login/register/options` の新規ユーザー作成（Fedify の鍵生成を通る）
- `src/queue.ts` の Queue consumer
- `/health` の D1 エラー時の 503
- OAuth の不正 `action`（実装は修正済み、テストは未追加）
- レート制限、スコープ強制、アカウント停止

上流のテスト資産（Mastodon OpenAPI、Misskey e2e、FediTest など）を
どこまで使うかは [testing-by-upstream-e2e.md](./testing-by-upstream-e2e.md) に
整理しています。

## CI

- 通常: `bun run check` + `bun run test`
- PBT: 通常の `bun run test` に含める（ケース数を抑える）
- PBT: `bun run test:pbt`（通常の `bun run test` にも含まれる）
- Spec: `bun run test:spec`（未実装仕様は `it.fails`、通常の `bun run test` にも含まれる）
- Fuzzing: `bun run test:fuzz`（Jazzer.js、10,000 runs）
- Mutation: `bun run test:mutation`（StrykerJS、現在は `bearerToken` のみ）
- 負荷: `bun run load:k6`（`scripts/load/k6.js`）
- Fuzzing / Mutation / k6 は CI では手動または夜間。

## テスト追加チェックリスト

1. どの層か（L1 / L2 / Node 専用）を決める。
2. 契約を assert する。実装の内部構造は assert しない。
3. 書き込みテストは `resetDb`、OAuth は `resetOAuthKv` を `beforeEach` に入れる。
4. 5xx はマスクだけを assert する。
5. 期限は `now` を注入する。
6. 例のテストで契約を固定し、必要なら PBT で不変条件を足す。
7. 未テストの領域を増やしたら、この文書の「未テストの領域」を更新する。
