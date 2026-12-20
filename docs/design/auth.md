# 認証設計（OAuth / MiAuth / パスキー / アクセストークン）

Mastodon クライアント向けの OAuth 2.1 Authorization Code + PKCE と、
Misskey クライアント向けの MiAuth を扱います。ActivityPub の HTTP Signature
とは独立しており、こちらは API 呼び出し用です。

OAuth のプロトコル部分は `@cloudflare/workers-oauth-provider` に委ね、
クライアント登録・グラント・認可コード・トークンは Workers KV
（`OAUTH_KV`）に保存します。D1 に残すのは表示用の `apps` サイドテーブルと、
MiAuth / ログインセッション / パスキー / アクター鍵です。

ブラウザのログインはパスキー（WebAuthn）のみです。パスワードは保存せず、
リカバリ用のメール送信もありません。登録は `/login` のページと
`/login/register/*` で行い、アカウント作成とパスキーの紐付けが 1 フローになります。
登録の公開/招待制は `OPEN_REGISTRATIONS` で切り替えます。`false` のときは
未使用の招待コードが必須です。

独自ドメイン全般（フェデレーション・OAuth・メディア・移行手順への影響）は
[custom-domain.md](./custom-domain.md) を参照してください。

実装:

- `src/db/schema.ts`（D1 スキーマの正）
- `src/db/client.ts`（Drizzle クライアント）
- `src/lib/oauth.ts`（OAuth プロバイダ）
- `src/lib/token-auth.ts`（Bearer / `i` の解決とトークン検証）
- `src/lib/session.ts`（同意画面用 Cookie セッション）
- `src/lib/webauthn.ts`（パスキーの RP 設定と検証）
- `src/lib/scopes.ts`（スコープ語彙と write/follow 判定）
- `src/lib/crypto.ts`（トークン生成・ハッシュ）
- `src/ap/keys.ts`（アクター鍵の検証・暗号化）
- `src/domain/registration.ts`（アカウント作成）
- `src/domain/passkeys.ts`（登録・ログインのドメインフロー）
- `src/domain/tokens.ts`（Misskey トークン発行）
- `src/routes/well-known.ts`（NodeInfo / host-meta / ROR の `/.well-known/webauthn`）
- `src/routes/auth/login.ts`（`/login`, `/login/options`, `/login/verify`, `/login/register/*`）
- `src/routes/auth/oauth.ts`
- `src/routes/auth/miauth.ts`
- `src/routes/mastodon/apps.ts`（`/api/v1/apps`、`verify_credentials`）
- `src/routes/misskey/signin.ts`（`/api/signin-with-passkey`）
- `src/routes/misskey/users.ts`（`/api/i`、`/api/username/available`）
- `src/ui/passkey.ts`（ログイン / 登録ページの HTML とブラウザ側処理）

## データモデル

| 保存先 | 用途 |
|---|---|
| `OAUTH_KV` | OAuth クライアント、グラント、認可コード、アクセストークン、リフレッシュトークン。ライブラリが管理 |
| `apps`（D1） | クライアントの表示情報とアプリ別スコープ。`client_secret_hash`、`redirect_uris`（JSON 配列）、`scopes` |
| `tokens`（D1） | Misskey のアクセストークンのみ。`token_hash`、`token_prefix`、`scopes`、`last_used_at` |
| `miauth_sessions` | MiAuth の一時セッション。10 分・`check` は単回 |
| `login_sessions` | 同意画面用のブラウザセッション。12 時間 |
| `webauthn_credentials` | パスキーの公開鍵（COSE）、カウンタ、トランスポート、表示名 |
| `webauthn_challenges` | 登録・認証のチャレンジ。5 分・単回使用。登録中は `username` を持つ |
| `invitations` | 招待制の単回コード。`code`、`created_at`、`expires_at`（任意）、`used_at` |
| `actor_keys` | Actor の RSA / Ed25519 鍵。秘密鍵は `USER_KEK` で暗号化した JWK |

秘密値はすべてハッシュ保存です。平文が存在するのは、作成レスポンスを返す
その瞬間だけです。

- OAuth のクライアントシークレット・認可コード・トークン: ライブラリが
  KV にハッシュ（またはハッシュをキーにした暗号化レコード）で保存。
- `apps.client_secret_hash`: ライブラリが返したシークレットの SHA-256。
  `verify_credentials` の Basic 認証と表示に使う。
- Misskey トークン: 32 bytes の乱数を base64url。D1 には SHA-256 の hex。
- `token_prefix`: 先頭 8 文字。運用時の識別用で、認証には使わない。
- パスキー: 公開鍵と署名カウンタのみ。秘密鍵は端末（オーセンティケータ）
  の中にあり、サーバーには渡らない。
- アクター鍵: ブラウザで生成した秘密鍵 JWK を `USER_KEK`（32 bytes の
  AES-GCM 鍵）で暗号化して保存。復号は署名時だけ。

OAuth の状態はすべてライブラリが `OAUTH_KV` に保存します。D1 の `tokens` は
Misskey 専用で、OAuth トークンは入りません。MiAuth / パスキーログインの
トークンに有効期限は設けていません（OAuth は 10 年 TTL）。D1 トークンの
個別失効 API もありません。

## アクター鍵

アカウント作成時にブラウザが RSA と Ed25519 の鍵ペアを Web Crypto で生成し、
**秘密鍵 JWK を `/login/register/verify` に 1 回だけ送ります**。サーバーは
以下を行います。

1. RSA が `RS256` かつ 2048 bit 以上であることを確認する。
2. Ed25519 が `OKP` / `Ed25519` であることを確認する。
3. 秘密鍵から公開鍵 JWK を導出する（クライアントの公開鍵は信用しない）。
4. 秘密鍵を `USER_KEK` で AES-GCM 暗号化し、`actor_keys` に保存する。
5. `users` と `actor_keys` を 1 つの D1 batch で挿入する。

RSA の生成を Worker のリクエスト内で行うと CPU 制限に触れるため、鍵プールを
持たずクライアント生成にしています。秘密鍵は TLS 上を 1 回通るだけで、
D1 には暗号文しか残りません。リクエスト本文に秘密鍵が含まれるため、
ボディをログに残す設定にしてはいけません。

鍵の検証に失敗した場合、アカウント行は作りません（400、`Invalid actor keys.`）。

## アカウント作成（パスキー登録）

1. `GET /login` が登録ページを返す。招待制のときは招待コード入力欄を出す。
2. `POST /login/register/options` に
   `{ username, name?, invitationCode? }` を送る。
   - `OPEN_REGISTRATIONS` が true でなければ、未使用・未失効の招待コードが
     必要。無ければ 403。
   - 既に同名ユーザーがいれば 409。**この時点ではユーザー行を作らない**。
   - 5 分間有効な登録チャレンジを作り、`webauthn_challenges` に
     `kind='registration'` と `username` を保存する。
   - WebAuthn の `user.id` はこの場でランダムに生成し、DB のユーザー ID とは
     独立させる。認証はクレデンシャル ID で引くため問題にならない。
3. ブラウザが `navigator.credentials.create()` を実行する。
4. 成功後、ブラウザが RSA / Ed25519 の鍵ペアを生成し、
   `POST /login/register/verify` に
   `{ id, response, name?, keys, invitationCode? }` を送る。
5. サーバーはチャレンジを単回消費し、WebAuthn を検証する。招待制なら
   検証成功後に招待コードを単回消費し、鍵を検証・暗号化して
   ユーザー・アクター鍵・クレデンシャルを作成する。続けてログインセッション
   Cookie と Misskey トークン（`read write follow push`）を発行する。

アカウント作成を verify 後に寄せたことで、WebAuthn を完了しなかった登録が
ユーザー名を予約したままになる問題と、既存のパスキー未登録ユーザーに
第三者がパスキーを後付けできる問題を避けています。同名ユーザーの作成が
競合した場合は、鍵の保存前に 409 を返します。

登録チャレンジは 5 分で失効し、検証の成否に関わらず 1 回で消費します。
`USER_KEK` が未設定なら 503、鍵が不正なら 400 です。

## 招待コードの運用

`OPEN_REGISTRATIONS=false` のインスタンスでは、オペレーターが D1 に直接
コードを挿入します。管理 API / CLI はまだありません。

```sql
INSERT INTO invitations (code, created_at, expires_at)
VALUES ('<code>', '<ISO 8601 UTC>', NULL);
```

`expires_at` が NULL なら無期限です。`used_at` が入ったコードは再利用できません。
コードは登録 verify の成功後に単回消費されます。発行例:

```sh
cf d1 query <database-id> --sql \
  "INSERT INTO invitations (code, created_at, expires_at)
   VALUES ('<code>', '2026-12-09T00:00:00Z', NULL)"
```

## ログイン

1. `POST /login/options` に `{ return_to? }` を送る。
   - パスキーが 1 つも登録されていなければ 409。
   - `allowCredentials` を空にした認証オプションを返す。ユーザー名の入力は
     不要（ディスカバラブルクレデンシャル）。
   - チャレンジは 5 分・単回使用。`return_to` は同一オリジンの相対パスのみ
     受け付け、`//`、バックスラッシュ、制御文字、2000 文字超は `/` に落とす。
2. ブラウザが `navigator.credentials.get()` を実行する。
3. `POST /login/verify` に `{ id, response }` を送る。
   - チャレンジを消費し、`response.id` でクレデンシャルを引く。
   - 検証成功時にカウンタと `last_used_at` を更新し、セッション Cookie を
     発行する。
   - 期限切れは 400、未知のクレデンシャル・検証失敗は 401。

ブラウザセッションは同意画面専用です。API は Bearer トークンのみを使い、
Cookie では認証しません。

- Cookie 名: `milight_session`
- 12 時間
- `HttpOnly`, `SameSite=Lax`, `Path=/`
- `INSTANCE_ORIGIN` が https のときだけ `Secure`
- DB には SHA-256 ハッシュのみ

ライブラリの同意トランザクションは `__Host-oauth-consent-*` Cookie で
ブラウザに束縛されます。こちらはライブラリが発行・削除します。

## WebAuthn（RP ID / オリジン / ROR）

パスキーは RP ID に紐づきます。RP ID を変えると、それまでに登録した
パスキーはすべて無効になります。ROR（Related Origin Requests）で共有
できるのは同じ RP ID を使う別オリジンだけで、RP ID をまたいだ移行は
できません。

### 設定

すべて git-ignored の `config.ts` で決まり、Worker の bindings に焼き込まれます。

| 設定 | binding | 既定値 |
|---|---|---|
| `origin` | `INSTANCE_ORIGIN` | 必須。正規オリジン |
| `domains` | — | なし。`cf` の `domains` に渡す所有ドメイン |
| `workersDev` | — | `domains` が空なら `true` |
| `passkey.rpId` | `PASSKEY_RP_ID` | `origin` のホスト名 |
| `passkey.rpName` | `PASSKEY_RP_NAME` | `INSTANCE_NAME` |
| `passkey.allowedOrigins` | `PASSKEY_ALLOWED_ORIGINS`（JSON 配列） | `origin` と `domains` |

許可オリジンは常に `origin`、`domains`、`passkey.allowedOrigins` の和です。
`INSTANCE_ORIGIN` が正規オリジンなので、所有ドメインを付けたら
`origin` もそのドメインに切り替えてください。

### RP ID

既定値は正規オリジンのホスト名（例 `milight.example.com`）。親ドメイン
（例 `example.com`）を RP ID にすると、その配下の全サブドメインで同じ
パスキーが使えますが、`https://example.com/.well-known/webauthn` を
Worker が配信できるよう、親ドメインもアタッチする必要があります。
迷う場合はホスト名そのものを RP ID にしてください。Worker が配信している
ホストと RP ID が一致するので、well-known の配置で詰まりません。

### Allowed Origins と Related Origins

- Allowed Origins: `clientDataJSON.origin` として受け付ける全オリジン。
  検証時は `expectedOrigin` に配列で渡します。
- Related Origins: Allowed Origins のうち、RP ID にカバーされないもの
  （RP ID 自身とそのサブドメイン以外）。RP ID にカバーされるオリジンは
  仕様どおりドキュメントに含めません。

Allowed Origins は RP ID のパスキーを使えるオリジンそのものです。設定
ミスはそのままフィッシング面になるため、`config.ts` では自インスタンスの
配信オリジンだけを列挙してください。ビルド時に https（ローカル開発の
loopback を除く）であることと、パスを含まないことを検証します。

`https://<RP ID>/.well-known/webauthn` は RP ID のホストでのみ
`{"origins":[...]}` を返します。他のホストでは 404 です。Related Origins が
空（単一オリジン）のときも 404 です。Content-Type は `application/json`、
キャッシュは 1 時間です。

例: 正規オリジン `https://milight.example.com`、`workersDev: true`、
`passkey.allowedOrigins: ["https://milight.example.workers.dev"]` のとき

```json
{ "origins": ["https://milight.example.workers.dev"] }
```

を `https://milight.example.com/.well-known/webauthn` が返します。ブラウザは
workers.dev のページで `rpId: "milight.example.com"` を見ると、この
ドキュメントを取りに行き、オリジンが関連付けられていればセレモニーを続行します。

### ブラウザ対応とフォールバック

ROR は Chrome / Edge 128+、Safari 18+、Firefox 152+ でサポートされます
（passkeys.dev の Device Support）。ページのホストが RP ID にカバーされず、
かつ `PublicKeyCredential.getClientCapabilities()` が
`relatedOrigins: false` を返した場合、UI はセレモニーを開始せず、
正規オリジンへ誘導するエラーを表示します。`getClientCapabilities` が
無いブラウザではそのまま試行し、ブラウザの `SecurityError` に任せます。

### 運用上の注意

- パスキーを登録する前に、RP ID となるドメインを確定してください。
  後から RP ID を変えると再登録が必要です。
- 既存の workers.dev のパスキーを残したまま所有ドメインへ移すには、
  `workersDev: true` のまま `passkey.rpId` を workers.dev のホストに固定し、
  所有ドメインを `allowedOrigins` に入れます（well-known は workers.dev 側で
  配信）。ただし RP ID が workers.dev のサブドメインに固定され続けます。
- `workersDev: false` にすると workers.dev は配信されなくなり、
  ROR も不要になります。所有ドメインだけに寄せる場合はこちらが単純です。
  この場合 `origin` はアタッチしたドメインのいずれかである必要があります
  （そうでないとビルドが失敗します）。
- ローカル開発（`http://localhost`）は HTTPS ではないため ROR の対象外です。
  `origin` と RP ID が一致するので通常どおり動きます。

## OAuth フロー

### 1. クライアント登録

`POST /api/v1/apps` は form / JSON の両方を受けます。

- `client_name`（既定 `milight client`、100 文字まで）
- `redirect_uris`（単数 `redirect_uri`、`redirect_uris[]` も許容）
- `scopes`（空白区切り。既定 `read`）
- `website`（任意）

絶対 URI（`http` / `https` / `urn`）のみ許可します。`urn:` は
`urn:ietf:wg:oauth:2.0:oob` のような out-of-band 用です。

登録は二段階です。

1. `oauthApi().createClient()` が `OAUTH_KV` にクライアントを作り、
   `client_id` と一度きりの `client_secret` を返す。
2. D1 の `apps` に表示情報・アプリ別スコープ・シークレットのハッシュを保存。

レスポンスは Mastodon 互換で `client_id` と `client_secret` を含みます。
シークレットはこのときしか返しません。

`GET /api/v1/apps/verify_credentials` は Bearer トークン、または
`Authorization: Basic` のクライアント認証を受け付けます。シークレットは
返しません。

### 2. 認可画面

`GET /oauth/authorize` の必須パラメータ:

- `response_type=code`
- `client_id`
- `redirect_uri`（登録済みと完全一致）
- `code_challenge`
- `code_challenge_method=S256`
- `scope`（任意。省略時はアプリ登録時のスコープ）
- `state`（任意。そのまま返す）

PKCE は必須で、`S256` のみです。`plain` は受け付けません。

検証は `oauthApi().parseAuthRequest()` が行います。`client_id` または
`redirect_uri` が不正な場合は、リダイレクトせず HTML のエラーページを返します。
それ以外のパラメータエラーは、検証済みの `redirect_uri` に
`error` / `error_description` / `state` / `iss` を付けて返します。

アプリ別スコープの検査だけはアプリ側で行います。`parseAuthRequest()` は
サーバー全体の `scopesSupported` しか見ないためです。登録スコープを超える
要求や未知のスコープは `invalid_scope` にします。

未ログインならパスキーのログインページを表示します。ログイン済みなら
`beginConsent()` で同意トランザクションを作り、スコープ一覧と Allow / Deny を
表示します。フォームの `action` には認可クエリをそのまま含め、同意フォームには
`beginConsent()` が返した `handle` を hidden で入れます。

- 未ログイン: `renderSignInPage()`。ページは `POST /login/options` で
  チャレンジを取り、`navigator.credentials.get()` の結果を
  `POST /login/verify` に送る。成功すると `login_sessions` と Cookie を
  発行し、`return_to` へ戻る。
- `allow`: `approveConsent()` → `completeAuthorization()` で認可コードを発行。
- `deny`: `denyConsent()` で `error=access_denied` を返す。

`POST /oauth/authorize` はログイン処理を持ちません。セッションがなければ
GET へ 303 で戻し、パスキーページを描画します。

`completeAuthorization()` は `revokeExistingGrants: false` で呼びます。
Mastodon クライアントは 1 ユーザーが複数トークンを持てるため、再認可で既存の
グラントを消しません。

`urn:ietf:wg:oauth:2.0:oob` のような HTTP(S) 以外のリダイレクト先では、
302 の代わりにコードを HTML で表示します。

### 3. トークン交換

`POST /oauth/token` はライブラリのトークンエンドポイントへ転送します。
form / JSON と Basic 認証を受け付けます。

`grant_type=authorization_code`:

- `code`, `redirect_uri`, `code_verifier`
- クライアント認証（Basic または `client_id` / `client_secret`）

ライブラリが次を検証します。

- コードが存在し、未使用で、10 分以内。
- コード発行時のクライアントと一致。
- `redirect_uri` が発行時と完全一致。
- PKCE `S256`。コードは単回使用。

`grant_type=refresh_token`:

- リフレッシュトークンをローテーションする。
- 新しいリフレッシュトークンを使うまで、直前のトークンも有効（grace）。
  新しいトークンを使うと古いトークンは拒否される。
- `scope` を指定する場合は元のグラントの範囲内のみ。
- リフレッシュトークンは 90 日で失効。

アクセストークンの TTL は 10 年で、Mastodon 互換のため実質無期限です。

レスポンスは Mastodon 互換に変換します。ライブラリの `token_type: "bearer"`
を `Bearer` にし、`created_at` を追加し、`expires_in` を落とします。

```json
{
  "access_token": "...",
  "token_type": "Bearer",
  "scope": "read write",
  "created_at": 1765000000,
  "refresh_token": "..."
}
```

### 4. 失効と UserInfo

`POST /oauth/revoke` はパスだけ `/oauth/token` に書き換えてライブラリへ
転送します。ライブラリは未知のトークンでも RFC 7009 に従って 200 を返します。

`GET|POST /oauth/userinfo` は Bearer 必須です。`sub` にユーザー ID、
`preferred_username`、`profile`、`picture` を返します。無効なら 401 と
`WWW-Authenticate` です。

### 5. トークン検証

`authenticateToken()` は OAuth と Misskey を次の順で解決します。

- OAuth トークンは `userId:grantId:secret` の形式（コロン区切り 3 要素）なので、
  `oauthServer().validateToken(<origin>/api, token, env)` に渡す。
  グラントの `props` から `userId` を得て `users` を引く。
- それ以外は D1 の `tokens` を SHA-256 で引き、Misskey トークンとして扱う。
  `last_used_at` は 1 分に 1 回までに間引いて更新する。

OAuth トークンは `clientId` を返すので、`verify_credentials` は D1 の `apps`
を引いてクライアント情報を返せます。Misskey トークンは `clientId` を持ちません。

## MiAuth フロー

1. クライアントが UUID などのセッション ID を作り、
   `/miauth/<session>?name=...&callback=...&permission=...` を開く。
2. 初回 GET で `miauth_sessions` を作成（10 分）。`callback` は http(s) のみ。
3. パスキーでログイン → 同意。`allow` で `approved_at` と `user_id` を保存。
4. コールバックへ `?session=<id>` を付けて 302。
5. クライアントが `POST /api/miauth/<session>/check` を呼ぶ。
   - 未承認: `{ "ok": false }`（200）
   - 承認済み: トークンを 1 回だけ発行し、セッションを削除
   - 存在しない / 期限切れ: Misskey の 404 `NO_SUCH_SESSION`

`check` は「承認済みセッションを条件付き DELETE で消費してからトークンを
発行」するため、同時ポーリングでも二重発行しません。MiAuth の `permission`
は Misskey の語彙（`read:account`, `write:notes` など）をそのまま保存します。
OAuth のスコープ語彙とは別物です。

## Misskey 公式クライアント

公式クライアントはブラウザの `/login` ページを使わず、`signin-with-passkey` を
2 回呼びます。

1. 1 回目（本文なし）: `{ option, context }` を返す。`context` は
   `webauthn_challenges` の ID。
2. 2 回目: `{ credential, context }` を受け取り、検証に成功したら
   `{ signinResponse: { finished: true, id, i } }` を返す。

`i` は Misskey のアクセストークンで、スコープは
`read write follow push` に固定です。パスワード経路はありません。公式
クライアントのユーザー名→パスワードの `signin-flow` は実装していないため、
画面の「パスキーでログイン」だけが機能します。

`POST /api/username/available` はユーザー名の空き確認です。`/api/i` は
本文の `i` または Bearer を受け付けます。

アカウント作成とパスキー登録は `/login/register/*` に統一しました。
`POST /api/signup` は削除しています。公式クライアントのサインアップ
ダイアログはパッチ `0004-signup-passkey.patch` でパスキー登録を呼び、
検証後にアクター鍵を生成して送信します。

## スコープ

`read` / `write` / `follow` / `push` / `admin:read` / `admin:write` のみを
受理します。未知のスコープは `invalid_scope` にします。

アプリ登録時のスコープがそのアプリの上限です。認可時に要求されたスコープが
登録範囲を超える場合は `invalid_scope` でリダイレクトします。`scope` を省略
した場合はアプリ登録時のスコープを付与します。

API 側の認可は書き込み系を中心に検査しています。Mastodon / Misskey の
書き込みエンドポイントは `write` または `write:*` を要求し、フォロー系は
`follow` または write を要求します。読み取りスコープはまだ検査していません。
MiAuth の `permission` は語彙検証せず、そのまま保存します。

## エラー

- OAuth: `{ "error": "...", "error_description": "..." }`（ライブラリの形式）
- Mastodon: `{ "error": "..." }`
- Misskey: `{ "error": { "code": "...", "message": "...", "id": "..." } }`

5xx の内部詳細は返しません。`/api/v1` と `/api/v2` は Mastodon、
`/api/miauth` は MiAuth、その他の `/api` は Misskey、
`/oauth` と discovery は OAuth のエラー形になります。

## テスト

`test/routes/auth.integration.test.ts` が L2 で次を検証します。

- OAuth メタデータ（`code_challenge_methods_supported` は `S256` のみ）、
  クライアント登録、Basic クライアント認証
- パスキー登録 → ログイン → 同意（`handle` 付き）→ コード発行 →
  PKCE トークン交換
- アクター鍵の検証・暗号化と、復号した鍵での署名（`test/ap/keys.test.ts`）
- 登録 options がユーザーを作らないこと、不正なアクター鍵と `USER_KEK`
  未設定でアカウントが作られないこと
- `verify_credentials`、`userinfo`、失効
- 誤った verifier、コードの再利用、リフレッシュローテーション
- 不正な `redirect_uri` でリダイレクトしないこと
- MiAuth の未承認 / 承認 / 単回 `check`
- `/api/i` の本文 `i` と Bearer
- `signin-with-passkey` の 2 段階ログインと `context` の再送拒否
- `return_to` のサニタイズ

`beforeEach` で D1 のテーブルと `OAUTH_KV` の両方を消します。KV は D1 と
違って自動では分離されないため、`resetOAuthKv()` を明示的に呼びます。
