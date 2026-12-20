# エラーハンドリング設計

クライアントは Mastodon / Misskey / OAuth の 3 種類があり、それぞれ期待する
エラー形式が違います。この文書は「どの失敗を、どの形で、どのレイヤーが返すか」
を固定するための指針です。

## 方針

優先順に並べます。迷ったら上の項目を優先してください。

### 1. HTTP ハンドラーに HTTP レスポンスを明示する

ルートハンドラーを読めば、どんな HTTP レスポンスを返し得るかが分かる状態を
保ちます。エラーを例外に隠して `onError` だけに任せません。

```ts
const result = await verifyPasskeyLogin(...);
if (!result.ok) return loginError(c, result.reason);

await createLoginSession(c, result.user.id, rp.origin);
return c.json({ ok: true, redirect: result.redirect });
```

### 2. 正常系を直線にする

ガードを抜けた後の成功パスは、上から下へ一直線に読めるようにします。

- ガードは早期 return。
- 成功パスに `if` を混ぜない。
- エラーの分岐は写像関数に閉じ込める。

### 3. 異常系の存在を見せる

すべての異常系をハンドラーに並べる必要はありません。ただし、**何が失敗し得る
か**は型で見えるようにします。

- 期待される失敗は、ドメインの Result union に列挙する。
- ルートのガードで「失敗があり得る」ことが見える。
- 想定外の異常は throw して `onError` に任せてよい。

### 4. 境界を整える

HTTP ハンドラーに、入力の形の吸収や複数ステップの DB 処理を書かないように
します。

- 入力の整形・必須チェックは境界パーサへ。
- 複数ステップの処理は domain / service へ。
- ルートは「パース → 呼ぶ → 写像 → 返す」に寄せる。
- 単純な 1 クエリの読み取りは、アーキテクチャの例外としてルートから `db/` を
  呼んでよい。

### 5. エラーは union で表す

失敗の集合は文字列リテラルの union で表します。TypeScript の `enum` は
使わず、`switch` の網羅性チェックと `assertNever` を組み合わせます。

```ts
type PasskeyLoginError =
  | "expired_challenge"
  | "unknown_credential"
  | "verification_failed";

type PasskeyLoginResult =
  | { ok: true; user: UserRecord; redirect: string }
  | { ok: false; reason: PasskeyLoginError };
```

## レスポンス

### 全体像

```text
外部入力
  → 境界パーサ（形を型にする）
  → domain / service（意味的検証。Result union を返す）
  → ルート（早期 return + エラー写像）
  → HTTP レスポンス

想定外の例外
  → onError（5xx をマスクし、名前空間の envelope にする）
```

### 名前空間

#### 判定

パスから名前空間を選びます。上から順に判定します。

| パス | 名前空間 |
|---|---|
| `/api/v1`, `/api/v1/*` | `mastodon` |
| `/api/v2`, `/api/v2/*` | `mastodon` |
| `/api`, `/api/*`（上記以外） | `misskey` |
| `/admin`, `/admin/*` | `admin` |
| `/oauth`, `/oauth/*` | `oauth` |
| `/.well-known/oauth-authorization-server` | `oauth` |
| それ以外 | `generic` |

Mastodon を Misskey より先に判定します。`/api/miauth/*` は Misskey の
名前空間です（MiAuth は Misskey の仕組み）。

#### Mastodon

```json
{ "error": "not found" }
```

コードは body に含めません。ステータスコードとメッセージだけです。

#### Misskey

```json
{
  "error": {
    "code": "NO_SUCH_ENDPOINT",
    "message": "No such endpoint.",
    "id": "0f6c0f0f-..."
  }
}
```

`id` はリクエスト ID です。`X-Request-Id` ヘッダーと同じ値になります。

#### OAuth

```json
{ "error": "invalid_request", "error_description": "..." }
```

RFC 6749 の形式です。`error_description` は任意ですが、クライアントが
原因を表示できる範囲で付けます。

#### admin / generic

```json
{ "error": "not found" }
```

body にコードは含めません。コードはログとテストのためだけに使います。

### ステータスコード

| ステータス | 用途 |
|---|---|
| 400 | 形式不正、必須パラメータの欠落、JSON のパース失敗 |
| 401 | 未認証、トークン無効、パスキー検証失敗 |
| 403 | 認証済みだがスコープ不足 |
| 404 | 未知のパス、リソース不在 |
| 409 | 一意制約違反、状態の競合（登録済み、bootstrap 済み） |
| 422 | 意味的な検証失敗（Mastodon のみ。後述） |
| 429 | レート制限（将来。形式はこの文書に追記する） |
| 500 | 想定外の例外 |
| 501 | ルートは定義済みだが未実装 |
| 503 | 設定不足（`USER_KEK` 未設定など） |

405 は使いません。Hono はパスが一致してメソッドが一致しない場合も
`notFound` に落とすため、現状は 404 になります。

#### 4xx で返してよい情報

| ステータス | 返してよいもの |
|---|---|
| 400 | 入力検証の詳細（どの項目が不正か） |
| 401 / 403 | 名前空間ごとに固定の文言。ユーザーやトークンの存在を区別しない |
| 404 | リソース種別ごとに固定の文言（`account not found` など） |
| 409 | 競合の内容（`username is already taken` など） |

401 では「そのユーザーは存在するがパスキーが違う」のか「ユーザーが存在
しない」のかを区別しません。403 でも、対象リソースの存在を漏らさない
文言にします。

返してはいけないもの:

- スタックトレース、SQL、テーブル名、設定値。
- 他ユーザーの ID、メールアドレス、トークン。
- `Authorization`、Cookie、`USER_KEK` の値。

#### 400 と 422

名前空間ごとに使い分けを固定します。

| 名前空間 | 形式不正 | 意味的検証 |
|---|---|---|
| Mastodon | 400 | 422 |
| Misskey | 400 + `INVALID_PARAM` | 400 + `INVALID_PARAM` |
| admin | 400 | 400（競合は 409） |
| OAuth | 400 | 400（RFC 6749 のコード） |

Mastodon の 422 は、本文の長さ超過や添付の不備など、リクエストの形は
正しいが内容が受け付けられない場合に使います。Mastodon クライアントが
422 を期待するエンドポイントに限り、テストで固定します。

#### 5xx

- `AppError` の `status >= 500` は、メッセージを `internal server error` に
  置き換えます。
- 想定外の throw は 500 / `internal_error` にします。
- `HTTPException` の 5xx も同じです。
- レスポンスにスタック、原因、内部コードを含めません。

#### 404 と 501

- 未知のパスは 404。名前空間ごとの envelope で返します。
- 501 は「ルートは定義済みだが機能が未実装」のときだけ使います。
  Misskey は `NOT_IMPLEMENTED`、それ以外は 501 + 固定文言です。
- typo による未知パスを 501 にしないこと。クライアントが「その機能は
  存在するが未実装」と誤解します。

### エラーコード

#### Misskey

外部に出す契約なので、型で語彙を固定します。

```ts
type MisskeyErrorCode =
  | "NO_SUCH_ENDPOINT"
  | "NOT_IMPLEMENTED"
  | "AUTHENTICATION_REQUIRED"
  | "INVALID_PARAM"
  | "NO_SUCH_USER"
  | "NO_SUCH_NOTE"
  | "NO_SUCH_FILE"
  | "NO_SUCH_EMOJI"
  | "NO_SUCH_ANNOUNCEMENT"
  | "NO_SUCH_HASHTAG"
  | "NO_SUCH_SESSION";
```

新しいコードを足すときは、Misskey 本体の慣習に合わせ、この型に追加します。
自由な文字列を渡せないようにします。

#### Mastodon

コードは外部に出しませんが、ログとテストのために内部で型を持ちます。

```ts
type MastodonErrorCode =
  | "invalid_request"
  | "invalid_token"
  | "insufficient_scope"
  | "not_found"
  | "conflict"
  | "internal_error";
```

`mastodonError()` はコードを引数で受け取りますが、body にはメッセージと
ステータスだけを使います。コードは語彙の統一とテストのためのもので、
クライアントには出しません。

#### OAuth

トークン・認可エンドポイントのコードは RFC 6749 の集合に限定します。

```text
invalid_request
invalid_client
invalid_grant
unauthorized_client
unsupported_grant_type
invalid_scope
server_error
temporarily_unavailable
```

500 は `server_error` に写像します。トークンエンドポイントの
`invalid_client` は 401 と `WWW-Authenticate` を伴いますが、これは
`@cloudflare/workers-oauth-provider` の応答に従います。

UserInfo の 401 は RFC 6750 の `invalid_token` を使います。未知パスの
404 は `not_found` です（404 なのでクライアントはコードを解釈しません）。

#### admin / generic

body にコードを含めません。内部コードは Mastodon と同じ語彙を使います。

### ログと request id

- request id は `cf-ray` があればそれ、なければ `crypto.randomUUID()`。
- すべてのレスポンスに `X-Request-Id` を付けます。
- Misskey は body の `error.id` にも同じ値を入れます。
- 5xx だけ `console.error` に残します。項目は request id、method、path、
  status、error です。
- 4xx はログしません。入力ミスや認証失敗でログが埋まるのを避けます。
- リクエスト本文、ヘッダー、Cookie、トークン、秘密値はログに出しません。

### ヘッダー

- OAuth のトークン応答は `Cache-Control: no-store` と `Pragma: no-cache` を
  付けます。これは `@cloudflare/workers-oauth-provider` が行うため、
  アプリ側では触りません。
- その他のエラー応答にキャッシュ制御は付けません。

## 実装

### パターン

#### サービスは Result union を返す

複数の失敗モードがあるサービス（パスキーログイン、アプリ登録、MiAuth の
`check` など）は、ドメインごとの Result union を返します。成功の payload は
トップレベル、失敗は `reason` です。`reason` は HTTP ではなく、意味的な
文字列 union です。

```ts
type PasskeyLoginResult =
  | { ok: true; user: UserRecord; redirect: string }
  | { ok: false; reason: PasskeyLoginError };

return { ok: false, reason: "unknown_credential" };
```

#### ルートはガードして写像する

ハンドラーにはガードを残し、HTTP への写像はルート層の関数に置きます。

```ts
if (!result.ok) return loginError(c, result.reason);
```

```ts
function loginError(c: Context<AppEnv>, error: PasskeyLoginError): Response {
  switch (error) {
    case "expired_challenge":
      return c.json({ error: "This sign-in attempt has expired." }, 400);
    case "unknown_credential":
    case "verification_failed":
      return c.json({ error: "Sign-in failed." }, 401);
    default:
      return assertNever(error);
  }
}
```

- 正常系はガードの下に一直線。
- ガードがあることはハンドラーで見える。
- エラーの一覧は型、処理は 1 つの関数。
- `assertNever` で写像漏れを防ぐ。

写像が短く 1 つのルートだけなら、ハンドラー内の `switch` のままでよいです。
関数に出すのは、写像が長い・テストしたい・複数ルートで共有する場合です。

エラーとレスポンスを `Record<E, { status, body }>` で対応させることも
できますが、Misskey の `error.id` のように動的な値があるため、今は関数
（`switch`）を標準にします。

#### 単純な lookup は `T | null`

`find` して 404 を返すだけの処理は、Result にしません。

```ts
const user = await findUserByUsername(c.env.DB, username);
if (user == null) return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
```

すべてを Result にすると分岐が増えるだけなので、複数ステップのフローに
限定します。

#### 想定外は例外 + `onError`

想定外の例外は throw して `onError` に任せます。

- `AppError` の `status >= 500` は、メッセージを `internal server error` に
  置き換える。
- 想定外の throw（`Error` 以外も含む）は 500 / `internal_error` にする。
- `HTTPException` も名前空間の JSON に変換する。
- レスポンスにスタック、原因、内部コードを含めない。

`onError` は最後の砦であり、通常の 4xx をここに集めません。理由は、
HTML を返す画面（同意画面、ログイン）やストリーム応答では、例外に
ならずにレスポンスを組み立てる必要があるためです。

`HTTPException` が独自の `Response` を持っていても、そのまま返しません。
envelope が混ざるのを防ぐためです。

### アンチパターンと理想

#### 1. 期待される失敗を例外で隠す

❌ 何が失敗するかルートから見えない

```ts
// domain
throw new AppError(401, "invalid_token", "Sign-in failed.");

// route
const user = await verifyPasskeyLogin(...);
```

✅ ルートにガードが残る

```ts
const result = await verifyPasskeyLogin(...);
if (!result.ok) return loginError(c, result.reason);

await createLoginSession(c, result.user.id, rp.origin);
return c.json({ ok: true, redirect: result.redirect });
```

#### 2. 汎用 `Result<T, E>` で `.value` を掘る

❌ 型注釈が汎用で、成功の形が見えにくい

```ts
function verifyPasskeyLogin(...): Promise<Result<PasskeyLogin, PasskeyLoginError>>;

const { user } = result.value;
```

✅ ドメイン名の Result union

```ts
type PasskeyLoginResult =
  | { ok: true; user: UserRecord; redirect: string }
  | { ok: false; reason: PasskeyLoginError };

function verifyPasskeyLogin(...): Promise<PasskeyLoginResult>;
```

#### 3. ハンドラーで入力の形を吸収する

❌ `typeof` と正規化がルートに散る

```ts
const body = await c.req.json();
if (typeof body.username !== "string") return ...;
const username = body.username.trim().replace(/^@/, "").toLowerCase();
```

✅ 境界パーサに寄せる

```ts
const values = await readJsonObject(c);
if (values == null) return c.json({ error: "invalid JSON body" }, 400);

const { username } = parseBootstrapInput(values);
```

#### 4. 複数ステップの DB 処理をハンドラーに書く

❌ ルートがチャレンジ・クレデンシャル・ユーザー・検証・更新を全部持つ

```ts
const challenge = await consumeChallenge(...);
const credential = await findCredentialByCredentialId(...);
const user = await findUserById(...);
const verified = await verifyAuthentication(...);
await touchCredential(...);
```

✅ ルートは「呼ぶ・ガード・写像」だけ

```ts
const result = await verifyPasskeyLogin(c.env, c.req.raw, input);
if (!result.ok) return loginError(c, result.reason);
```

#### 5. エラー写像をルートに散らす

❌ 同じ文言とステータスが複数箇所に出る

```ts
if (error === "expired_challenge") return c.json({ error: "..." }, 400);
if (error === "unknown_credential") return c.json({ error: "..." }, 401);
if (error === "verification_failed") return c.json({ error: "..." }, 401);
```

✅ 名前付きの写像関数

```ts
function loginError(c: Context<AppEnv>, error: PasskeyLoginError): Response {
  switch (error) {
    case "expired_challenge":
      return c.json({ error: "This sign-in attempt has expired." }, 400);
    case "unknown_credential":
    case "verification_failed":
      return c.json({ error: "Sign-in failed." }, 401);
    default:
      return assertNever(error);
  }
}
```

#### 6. `default` で握りつぶす

❌ 新しいエラーを足しても気づけない

```ts
default:
  return c.json({ error: "unknown error" }, 500);
```

✅ `assertNever` でコンパイルエラーにする

```ts
default:
  return assertNever(error);
```

#### 7. 正常系を `if` でネストする

❌ 成功パスが深くなる

```ts
if (result.ok) {
  if (user != null) {
    if (credential != null) {
      // 正常系
    }
  }
}
```

✅ 早期 return でフラットにする

```ts
if (!result.ok) return loginError(c, result.reason);
if (user == null) return notFound(c);
if (credential == null) return unauthorized(c);

// 正常系
```

#### 8. 単純な lookup まで Result にする

❌ 1 つの失敗のために毎回 `ok` を剥がす

```ts
type FindUserResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "not_found" };
```

✅ 単一失敗は `T | null`

```ts
const user = await findUserByUsername(c.env.DB, username);
if (user == null) {
  return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
}
```

#### 9. 401 で存在を漏らす

❌ 「ユーザーがいない」「パスキーが違う」を区別する

```ts
if (user == null) return c.json({ error: "user not found" }, 404);
if (!verified) return c.json({ error: "passkey mismatch" }, 401);
```

✅ 同じ文言に寄せる

```ts
if (user == null || !verified) {
  return c.json({ error: "Sign-in failed." }, 401);
}
```

#### 10. 想定外までハンドラーで catch する

❌ 期待される失敗と想定外が同じ `catch` に入る

```ts
try {
  const user = await verifyPasskeyLogin(...);
  return c.json(user);
} catch {
  return c.json({ error: "internal server error" }, 500);
}
```

✅ 期待される失敗だけ domain で処理し、想定外は `onError` へ

```ts
// domain
try {
  verified = await verifyAuthentication(...);
} catch {
  return { ok: false, reason: "verification_failed" };
}

// route: 想定外はそのまま throw して onError に任せる
const result = await verifyPasskeyLogin(...);
if (!result.ok) return loginError(c, result.reason);
```

#### 11. domain が `Response` を返す

❌ domain が Hono を知る

```ts
export async function verifyPasskeyLogin(c: Context) {
  return c.json({ ok: true, ... });
}
```

✅ domain はデータと意味的エラーだけ

```ts
export async function verifyPasskeyLogin(
  env: Env,
  request: Request,
  input: LoginInput,
): Promise<PasskeyLoginResult>;
```

#### 12. 同じ入力を複数回解釈する

❌ `userId` / `username` の判定がルートごとに違う

```ts
const userId = stringValue(params, "userId");
const username = stringValue(params, "username");
if (userId == null && username == null) return ...;
```

✅ 1 つのパーサに寄せる

```ts
const ref = parseUserRef(params);
if (ref == null) return misskeyError(c, "INVALID_PARAM", "...");
```

### 境界

#### HTTP 入力

入力の形は `src/api/*/params.ts` と `src/lib/http.ts` で吸収します。

- `readRequestObject` / `readJsonObject` / `readParams`
- `stringValue` / `optionalString` / `stringArrayValue` / `splitStringValues` /
  `numberValue`
- `parsePagination`（Mastodon / Misskey）
- `parseUserRef` / `parseNoteId`（Misskey）
- `parseAppRegistrationInput` / `parseBasicAuth`（Mastodon）
- `parseConsentAction`（OAuth / MiAuth）
- `parseBootstrapInput` / `parsePasskeyOptionsInput` /
  `parsePasskeyRegistrationInput`（admin）
- `parseMiauthSessionInput`（MiAuth）

境界パーサは「形」だけを扱います。`redirect_uri` の許可や scope の対応は
domain の Result で判定します。

#### ActivityPub

`src/ap/parse.ts` が `Actor` / `Note` を非 null の内部型に変換します。
`id` がない、attribution が送信者と違う、といった判定はここで `null` に
落とし、inbox ハンドラーは結果だけを見ます。

#### DB

DB の `find` は `T | null` を返します。不在が期待される呼び出し（ユーザー
入力の ID）はルートで 404 にし、内部の不変条件は domain で処理します。
複数テーブルにまたがる処理や状態遷移は `domain/` に置きます。

### 置き場所

| 場所 | 責務 |
|---|---|
| `src/api/*/errors.ts` | Mastodon / Misskey の envelope |
| `src/api/*/params.ts` | 入力の形の吸収 |
| `src/lib/http.ts` | 汎用の入力リーダー |
| `src/lib/consent.ts` | `allow` / `deny` のパース |
| `src/lib/errors.ts` | `AppError`、コード型、パス → 名前空間、5xx マスク、body 組み立て、`assertNever` |
| `src/ap/parse.ts` | ActivityPub → 非 null の内部型 |
| `src/domain/passkeys.ts` | パスキーのログイン / 登録フローと意味的エラー |
| `src/domain/miauth.ts` | MiAuth check の消費と意味的エラー |
| `src/domain/apps.ts` | Mastodon アプリ登録と意味的エラー |
| `src/app.ts` | request id、`onError`、`notFound` |
| `src/ui/*` | 成功パスの HTML のみ |

`src/lib/errors.ts` は Hono の型に依存しません。`Response` の生成は
`src/app.ts` が担当します。

### テスト

- `test/lib/errors.test.ts`: パス → 名前空間、5xx マスク、envelope の形。
- `test/lib/http.test.ts`: 入力リーダー。
- `test/domain/posts.test.ts`: 投稿の検証と可視性。
- `test/routes/*.integration.test.ts`:
  - 各名前空間の未知パスが 404 で正しい envelope を返す。
  - 401 / 400 / 422 のステータスと文言。
  - 5xx が `internal server error` になり、内部情報を含まない。
  - `X-Request-Id` と Misskey の `error.id` が一致する。

5xx のテストで内部メッセージを assert しないこと。マスクが外れたときに
テストが通ってしまいます。

### チェックリスト

1. 名前空間を決める。
2. ステータスを上の表から選ぶ。
3. コードを型に追加する（Misskey / Mastodon 内部 / OAuth RFC）。
4. 4xx の文言が存在や種類を漏らさないか確認する。
5. 5xx は汎用文言のままにする。
6. サービスなら Result union、単純な lookup なら `T | null` を選ぶ。
7. ルートでガードし、写像関数に `assertNever` を入れる。
8. L2 で envelope とステータスを assert する。

### 実装状況

この文書の決定はコードに反映済みです。エラーコードの型は
`src/api/mastodon/errors.ts` と `src/api/misskey/errors.ts` にあります。
