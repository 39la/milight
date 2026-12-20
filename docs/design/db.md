# D1 スキーマ管理

D1 のスキーマは **`src/db/schema.ts` が唯一の正** です。クエリも Drizzle ORM
経由に統一しています。

このリポジトリはソースコードだけを管理し、特定のインスタンスの migration 履歴
は追跡しません。`migrations/` は各インスタンスがローカルで生成するもので、
git の管理対象外です（`.gitignore` 済み）。

## 正となる定義

- `src/db/schema.ts`: Drizzle の `sqlite-core` でテーブル、列、制約、
  インデックス、外部キーを定義する。
- `src/db/client.ts`: `orm(env.DB)` で Drizzle クライアントを返す。
  `src/db/tables/*.ts` / `src/db/read-models/*.ts` / `src/db/writes/*.ts` のクエリはすべてこれを使う。
- `drizzle.config.ts`: 生成元と出力先だけを持つ。接続情報は不要。
- `vite.config.ts`: テスト用に `schema.ts` から DDL を組み立てる（Node 専用）。

スキーマの TS プロパティ名は DB の列名（snake_case）に揃えています。行の形が
API シリアライザまでそのまま流れるため、キャメルケースへの変換層を持ちません。

## インスタンスでの適用

migration の系譜はインスタンスごとに独立しています。`migrations/` を共有
しないため、別のマシンや別のインスタンスで `db:generate` を実行すると、その
環境のスナップショットから生成が始まります。

1. `src/db/schema.ts` を変更する。
2. `bun run db:generate` を実行する。
   - `migrations/<連番>_<名前>.sql` と `migrations/meta/` が生成される。
   - 既存スナップショットとの差分だけが出力される。
3. 生成された SQL をレビューする。SQLite の `ALTER TABLE` 制約により、
   テーブル再作成が必要な差分は Drizzle が `CREATE` / `INSERT` / `DROP` /
   `RENAME` を並べる。データが消える変更は特に確認する。
4. 対象の D1 に適用する: `cf d1 migrations apply <local-id> --local` または
   `cf d1 migrations apply "$D1_DATABASE_ID" --remote`。
5. デプロイする。

適用は `cf d1 migrations apply` に一本化します。`drizzle-kit migrate` や
`drizzle-kit push` は使いません。前者は D1 の `d1_migrations` とは別の履歴を
持ち、後者はレビューなしで DB を書き換えるためです。

新規インスタンスを作るときは、その環境で初回の `db:generate` が全テーブルの
`CREATE` を出力します。既存インスタンスのスキーマ変更は、そのインスタンスが
持つ `migrations/` の系譜で行います。

### テスト

テストは `migrations/` を読みません。`vite.config.ts` が `schema.ts` から
DDL を生成し、空の DB に適用します。

- `vite.config.ts` が `d1SchemaStatements()` の結果を `TEST_MIGRATIONS` と
  して渡し、`test/setup.ts` が `applyD1Migrations` で適用する。

fresh clone で `migrations/` が無い状態でも動きます。

### データ移行

スキーマ生成は構造変更だけを扱います。「旧トークンを消す」「既存行を埋める」
といったデータ操作は migration に混ぜず、使い捨てのスクリプトか
`cf d1 raw` で先に実行します。構造とデータを同じ履歴に混ぜると、再実行や
ロールバックの判断が難しくなるためです。

## 設計方針

- ID は ULID の `TEXT`。辞書順が時系列になる。
- 日時は ISO 8601 UTC の `TEXT`（例: `2026-12-06T12:00:00.000Z`）。
  期限や TTL はミリ秒の `INTEGER`。
- 真偽値は `INTEGER` の 0/1。Drizzle の boolean モードは使わない。
  既存のレコード型と API の形をそのまま保つため。
- JSON は `TEXT`。検索・更新する項目だけ列に出す。
- 論理削除は `deleted_at`。
- 外部キーは D1 の既定（有効）を前提にする。
- D1 の 1 行 2 MB 制限に注意。`raw_json` は必要なら別テーブルに分ける。
- FTS5 が使えない環境では `LIKE` フォールバックにする。

## テーブル

### ユーザーと Actor

| テーブル | 用途 |
|---|---|
| `users` | ローカルユーザー。`username` は一意。パスワードは持たない |
| `actor_keys` | Actor の RSA / Ed25519 鍵。ブラウザが生成し、秘密鍵は `USER_KEK` で暗号化した JWK |
| `actors` | ローカル / リモート共通。ローカルは `user_id` を持つ |
| `follows` | フォロー関係。`state` は `pending` / `accepted` / `rejected` |
| `activities` | 受信・送信 Activity の記録。重複は `uri` で無視する |

`actors` は `(domain, preferred_username)` が一意です。`domain` が `NULL` の
ローカル Actor はこの制約に引っかからないため、`user_id` の一意性で守ります。

### 投稿

| テーブル | 用途 |
|---|---|
| `posts` | Note / Question / Page / Article。可視性と論理削除を持つ |

公開タイムライン用に、`deleted_at IS NULL` を条件にした部分インデックスを
持っています。

### Fedify

| テーブル | 用途 |
|---|---|
| `fedify_kv` | `WorkersD1KvStore` のキーバリュー |
| `fedify_kv_atomic` | キーバリューストアの単調増加カウンタ |

Fedify が直接読み書きするため、同じ migration で管理します。

### 認証

OAuth のクライアント、グラント、認可コード、アクセストークンは D1 ではなく
`OAUTH_KV`（`@cloudflare/workers-oauth-provider`）に保存します。D1 に残るのは
表示用の `apps` サイドテーブルと、MiAuth / ログインセッション / パスキーです。

| テーブル | 用途 |
|---|---|
| `apps` | クライアントの表示情報とアプリ別スコープ。認可の正本は KV |
| `tokens` | Misskey アクセストークンのみ。SHA-256 ハッシュ、`token_prefix`、`scopes` |
| `miauth_sessions` | 10 分で失効。`check` は単回 |
| `login_sessions` | 同意画面用のブラウザセッション。12 時間 |
| `webauthn_credentials` | パスキーの公開鍵（COSE）と署名カウンタ |
| `webauthn_challenges` | 登録・認証チャレンジ。登録中は `username` を持つ。5 分で失効し、単回使用 |

秘密値はすべてハッシュ保存です。平文が存在するのは、作成レスポンスを返す
その瞬間だけです。
