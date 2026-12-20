<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# ローカル検証ラボ

本物の上流 Misskey と、手元の `cf dev`（milight）を HTTPS で相互接続する検証用ラボです。
自動テスト専用ではなく、実装の動作確認・エラー応答の観察・細かい挙動の比較に好き勝手使うための環境です。

- Misskey: `https://misskey.test` — `frontend/misskey/lock.json` と同じ `2026.12.0-beta.1` の公式イメージ
- milight: `https://milight.test` — ホストで動く `cf dev` を Caddy 経由で公開
- sink: `https://sink.test` — リクエストを記録し、返すステータス・ヘッダ・ボディ・遅延をルールで差し替えられる観測用エンドポイント
- どれもホストの `/etc/hosts` で `127.0.0.1` に向け、Caddy が SNI で振り分ける
- Misskey コンテナ内では compose ネットワークの alias で各ホスト名が Caddy（sink は sink コンテナ）を指す

生成物・トークン・ログ・D1 状態はすべて `lab/.state/` に置き、gitignore しています。

## 前提

- Docker（この環境では OrbStack。止まっていれば `orb start`）
- ポート 80 / 443 が空いていること
- ホストの `/etc/hosts` に次の行があること（初回のみ）:

```text
127.0.0.1 milight.test misskey.test sink.test
```

- ローカル CA は `lab/.state/certs/rootCA.crt`。ブラウザで UI を開く場合は
  この CA をキーチェーンに信頼させてください（curl / Bun / Node は下記の環境変数で足ります）。

```sh
# 任意: ブラウザから https://misskey.test を開く場合
security add-trusted-cert -d -r trustRoot -k ~/Library/Keychains/login.keychain-db lab/.state/certs/rootCA.crt
```

## 起動

```sh
bun run lab:up          # 証明書生成（初回のみ実質作業） + compose up --wait
bun run lab:migrate     # lab 専用のローカル D1 に migration を適用
bun run dev:lab         # 別ターミナルまたはバックグラウンドで常駐（http://localhost:8787）
bun run lab:bootstrap   # Misskey / milight の初期ユーザーとトークンを作成
```

`dev:lab` は次を設定した `cf dev` です。

- `INSTANCE_ORIGIN=https://milight.test`
- `NODE_EXTRA_CA_CERTS=lab/.state/certs/rootCA.crt`（workerd からローカル CA の相手へ fetch するため必須）
- `MILIGHT_LAB_STATE=lab/.state/cf-state`（開発用の `.cloudflare/state` と分離し、消しても壊れないようにする）

`lab:bootstrap` は再実行可能です。既存トークンを検証して使い回し、足りないアカウントだけ作ります。

## アカウントとトークン

| 場所    | ユーザー                       | 認証                                    |
| ------- | ------------------------------ | --------------------------------------- |
| Misskey | `admin` / `admin`              | パスワード（管理者）                    |
| Misskey | `alice` / `alice-lab-password` | パスワード                              |
| Misskey | `bob` / `bob-lab-password`     | パスワード                              |
| milight | `alice`, `bob`                 | パスキーのみ。トークンを state から使う |

- `lab/.state/misskey.json`
  - `admin.id` / `admin.token` — 管理者トークン
  - `users.<name>.id` / `.token` / `.password`
- `lab/.state/milight.json`
  - `users.<name>.id` / `.token`
- milight のユーザーはブートストラップ時に本物のパスキー登録フロー（ソフトウェア認証器）を通って作られます。

curl とシェルの下準備:

```sh
export CURL_CA_BUNDLE="$PWD/lab/.state/certs/rootCA.crt"
export MISSKEY_ADMIN_TOKEN=$(jq -r .admin.token lab/.state/misskey.json)
export MISSKEY_ALICE_TOKEN=$(jq -r .users.alice.token lab/.state/misskey.json)
export MILIGHT_ALICE_TOKEN=$(jq -r .users.alice.token lab/.state/milight.json)

# 生死確認
curl -sS -X POST https://misskey.test/api/meta -H 'content-type: application/json' -d '{}' | jq '{name,version,federation,uri}'
curl -sS -X POST https://milight.test/api/meta -H 'content-type: application/json' -d '{}' | jq '{name,version,uri}'
curl -sS -X POST https://milight.test/api/i -H 'content-type: application/json' -d "{\"i\":\"$MILIGHT_ALICE_TOKEN\"}" | jq '{id,username}'
```

Node / Bun のスクリプトからは `NODE_EXTRA_CA_CERTS="$PWD/lab/.state/certs/rootCA.crt"` を付けてください。
`bun run lab:bootstrap` が中で使っている `lab/scripts/bootstrap.ts` が参考になります。

## よく使う検証フロー

### 1. 相手のアクターを解決する

```sh
# milight から Misskey の alice を WebFinger + Actor 取得（milight 側には remote actor の ID ができる）
curl -sS -X POST https://milight.test/api/users/show -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" '{i:$i,username:"alice",host:"misskey.test"}')" \
  | jq '{id,username,host,name,uri}'

# Misskey から milight の alice を取得（Misskey 側の userId は .object.id）
curl -sS -X POST https://misskey.test/api/ap/show -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" '{i:$i,uri:"https://milight.test/users/alice"}')" \
  | jq '{type, object: {id: .object.id, username: .object.username, host: .object.host, uri: .object.uri}}'
```

### 2. フォローする

反映は非同期なので、`users/relation` をポーリングして確認します（数秒〜10 秒程度）。

```sh
# Misskey alice -> milight alice
REMOTE_ON_MISSKEY=$(curl -sS -X POST https://misskey.test/api/ap/show -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" '{i:$i,uri:"https://milight.test/users/alice"}')" | jq -r .object.id)
curl -sS -X POST https://misskey.test/api/following/create -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" --arg userId "$REMOTE_ON_MISSKEY" '{i:$i,userId:$userId}')" >/dev/null
# 確認
curl -sS -X POST https://misskey.test/api/users/relation -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" --arg userId "$REMOTE_ON_MISSKEY" '{i:$i,userId:$userId}')" | jq '.[0] | {isFollowing, hasPendingFollowRequestFromYou}'

# milight alice -> Misskey alice
REMOTE_ON_MILIGHT=$(curl -sS -X POST https://milight.test/api/users/show -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" '{i:$i,username:"alice",host:"misskey.test"}')" | jq -r .id)
curl -sS -X POST https://milight.test/api/following/create -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" --arg userId "$REMOTE_ON_MILIGHT" '{i:$i,userId:$userId}')" >/dev/null
# 確認
curl -sS -X POST https://milight.test/api/users/relation -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" --arg userId "$REMOTE_ON_MILIGHT" '{i:$i,userId:$userId}')" | jq '.[0] | {isFollowing, hasPendingFollowRequestFromYou}'
```

### 3. Note を投稿して相手のタイムラインに出るか見る

```sh
# milight -> Misskey
curl -sS -X POST https://milight.test/api/notes/create -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" --arg text "hello from milight $(date +%s)" '{i:$i,text:$text}')" \
  | jq '{id: .createdNote.id, text: .createdNote.text}'

curl -sS -X POST https://misskey.test/api/notes/timeline -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" '{i:$i,limit:10}')" \
  | jq '.[] | select(.user.host == "milight.test") | {id,text,uri,user: .user.username}'

# Misskey -> milight
curl -sS -X POST https://misskey.test/api/notes/create -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MISSKEY_ALICE_TOKEN" --arg text "hello from misskey $(date +%s)" '{i:$i,text:$text}')" \
  | jq '{id: .createdNote.id, text: .createdNote.text}'

curl -sS -X POST https://milight.test/api/notes/timeline -H 'content-type: application/json' \
  -d "$(jq -nc --arg i "$MILIGHT_ALICE_TOKEN" '{i:$i,limit:10}')" \
  | jq '.[] | select(.user.host == "misskey.test") | {id,text,uri,user: .user.username}'
```

Mastodon API、Misskey の管理 API、`/api/admin/*` なども普通に curl で叩けます。
milight 側も通常の API で操作でき、テスト専用の管理エンドポイントやバックドアはありません。

## 観察する

```sh
# コンテナログ（Misskey 本体、Caddy のアクセスログ JSON）
docker compose -f lab/compose.yaml logs -f misskey
docker compose -f lab/compose.yaml logs --no-log-prefix proxy | jq -r 'select(.logger? == "http.log.access") | "\(.request.method) \(.request.host)\(.request.uri) -> \(.status)"'

# cf dev のログ（QUEUE の配信、request failed のスタックなど）
# dev:lab を前面で動かしていればその出力。バックグラウンドなら lab/.state/cf-dev.log などに保存する

# Misskey の DB を直接見る
docker compose -f lab/compose.yaml exec db psql -U postgres -d misskey -c 'select id, username, host from "user" order by id;'
docker compose -f lab/compose.yaml exec db psql -U postgres -d misskey -c 'select id, uri, "userId", text from note order by id desc limit 10;'
# 例: リモートユーザー / フォロー / 通知
docker compose -f lab/compose.yaml exec db psql -U postgres -d misskey -c 'select id, username, host, uri from "user" where host is not null;'

# Misskey の Redis（キュー・レート制限キー）
docker compose -f lab/compose.yaml exec redis redis-cli --scan --pattern '*limit*'

# milight のローカル D1（SQLite）を直接見る
DB=$(ls lab/.state/cf-state/v3/d1/miniflare-D1DatabaseObject/*.sqlite | head -1)
sqlite3 "$DB" 'select id, uri, preferred_username, domain from actors;'
sqlite3 "$DB" 'select id, uri, visibility, substr(content_html, 1, 60) from posts order by created_at desc limit 10;'
sqlite3 "$DB" 'select direction, type, uri from activities order by rowid desc limit 10;'
```

milight のログに Worker の `console.warn` などが出ない場合は、D1 の状態や Caddy のアクセスログ、必要なら一時的なデバッグ出力で確認します。

## sink で送受信とエラー応答を観察する

`https://sink.test` 宛てのリクエスト（`/__health` と `/__control/*` を除く）は、メソッド・パス・ヘッダ・生ボディを記録します。

- 記録先: `lab/.state/sink/requests.jsonl`（1 行 1 リクエスト）と `GET https://sink.test/__control/requests`
- 既定の応答: `202` + `{"ok":true}`
- 制御 API:
  - `POST /__control/reset` — 記録とルールを全消去
  - `GET /__control/requests` / `DELETE /__control/requests` — 記録の取得・消去
  - `GET /__control/rules` / `POST /__control/rules` — ルールの取得・置き換え（JSON 配列）
  - `GET /__health`

```sh
export CURL_CA_BUNDLE="$PWD/lab/.state/certs/rootCA.crt"

# 記録だけ見る（jq で本文やレスポンスも取れる）
curl -sS https://sink.test/__control/requests | jq '.[-1] | {method, path, headers, json, response}'
jq -c 'select(.path | startswith("/users/")) | {path, type: .json.type, response}' lab/.state/sink/requests.jsonl | tail

# 1 回だけ 500 を返す / 250ms 遅らせる
curl -sS -X POST https://sink.test/__control/reset
curl -sS -X POST https://sink.test/__control/rules -H 'content-type: application/json' -d '[
  {"method":"POST","path":"/users/bob/inbox","status":500,"body":{"error":"boom"},"times":1},
  {"path":"/slow","delayMs":250,"body":"ok"}
]'
curl -sS -X POST https://sink.test/users/bob/inbox -H 'content-type: application/json' -d '{"type":"Follow"}' -w ' HTTP %{http_code}\n'   # 500
curl -sS -X POST https://sink.test/users/bob/inbox -d '{}' -w ' HTTP %{http_code}\n'                                              # 既定の 202
curl -sS https://sink.test/slow -w ' HTTP %{http_code} in %{time_total}s\n'
```

ルールは上から順にマッチし、指定できるフィールドは次のとおりです。

| フィールド                       | 内容                                         |
| -------------------------------- | -------------------------------------------- |
| `method` / `path` / `pathPrefix` | HTTP メソッド、パス完全一致、パスの前方一致  |
| `bodyIncludes`                   | 生ボディに含まれる文字列                     |
| `headerIncludes`                 | `{ "名前": "含まれる文字列" }`               |
| `status`                         | 返すステータス（既定 202）                   |
| `headers`                        | 追加・上書きするレスポンスヘッダ             |
| `body`                           | 文字列はそのまま、それ以外は JSON にして返す |
| `delayMs`                        | 応答前の待ち（最大 120000）                  |
| `times`                          | マッチする回数上限。省略すると無制限         |

sink を「本物の偽アクター」として使う実例が [lab/e2e/sink.test.ts](./e2e/sink.test.ts) にあります。WebFinger と Actor 文書を sink のルールとして返し、milight に `bob@sink.test` を解決させて Follow を送らせると、sink には milight の署名付き `POST /users/<name>/inbox`（`Signature-Input` / `Signature` / `Content-Digest` 付き）が記録されます。Misskey 側から sink の偽アクターへ Follow させれば、Misskey が送る Activity の観察にも同じ手が使えます。

## 自動テスト

```sh
bun run test:lab
```

`lab/e2e/` の連合 E2E を、起動中のラボに対して実行します（opt-in。通常の `bun run test` には含まれません）。

- `discovery.test.ts` — 双方向の WebFinger / Actor 解決
- `follow.test.ts` — 双方向の Follow / Accept / Undo と Follow 通知
- `notes.test.ts` — 双方向の Note 配送と Delete の伝播
- `replies.test.ts` — Misskey からの返信のスレッド反映・通知
- `notifications.test.ts` — 実 Misskey の Follow / リアクション / 返信 / 引用 / リノート / メンションから milight の通知を作り、Mastodon API の型マッピング・フィルタ・未読数を確認
- `reactions.test.ts` — Misskey からの Unicode / カスタム絵文字リアクションの保存・通知・解除、リモート絵文字 URL の canonical key と media proxy 経由の画像取得
- `delivery.test.ts` — 非フォロワーへの返信・メンション・direct 配送と、未取得 Note を参照する Announce / 引用の取得・取り込み
- `profiles-media.test.ts` — 双方向のプロフィール / アバター更新（`Update(Person)`）、`federation/update-remote-user` によるキャッシュ更新、添付メディアの alt テキスト・メタデータ
- `sink.test.ts` — sink の記録・ルール応答、署名付き Follow の捕捉

テストごとに `e2e*` の使い捨てアカウントを Misskey（admin API）と milight（実パスキー登録）に作るので、`alice` / `bob` の状態には依存しません。実行には `lab:up`・`dev:lab`・`lab:bootstrap` 済みのラボが必要です（全体で 40 秒前後）。`reactions.test.ts` のために Misskey 側で一時的なカスタム絵文字をアップロードするので、`lab:bootstrap` 済みの Misskey admin トークンを使います。

## リセット

`dev:lab` を止めてから実行します。コンテナとボリューム、milight の lab 用 D1 状態、トークン、ログを消します（証明書は残します）。

```sh
bun run lab:reset
bun run lab:up
bun run lab:migrate
bun run dev:lab &
bun run lab:bootstrap
```

Misskey の DB だけ初期化したい場合は `docker compose -f lab/compose.yaml down -v` のあと `bun run lab:up` でも構いません（`lab:bootstrap` が既存 state の無効トークンを検出して作り直します）。

## 仕組み・注意点

- Misskey は `lab/misskey/default.yml` で `url: https://misskey.test/`、`allowedPrivateNetworks: 10.222.0.0/24` を設定しています。lab ネットワークは固定サブネットです。
- Caddy の設定は `lab/caddy/Caddyfile`、sink の実装は `lab/sink/server.mjs` です。compose はファイルではなくディレクトリをマウントしているので、編集後は `docker compose -f lab/compose.yaml up -d --wait` で反映できます（単一ファイルの bind mount はエディタの rename でコンテナ側から消えるため避けています）。
- コンテナ内の Misskey も workerd も、相手が `.test`（ホストの `/etc/hosts` では 127.0.0.1、コンテナ内では Caddy コンテナ IP）になるため、Fedify の SSRF 検査を通す必要があります。`bun run dev:lab`（`MILIGHT_LAB_STATE` 指定時）の開発環境だけ `ALLOW_PRIVATE_ADDRESSES=true` をバインドし、`src/ap/federation.ts` が `allowPrivateAddress` を有効にしています。通常の `bun run dev` や本番・preview の設定には入りません。
- `cf dev` の workerd からローカル CA を信頼させるには `NODE_EXTRA_CA_CERTS` が必須です。付け忘れると、milight からの WebFinger / Actor 取得が TLS エラーで失敗し、`users/show` などが `NO_SUCH_USER` を返します。
- `vite.config.ts` には lab 用の開発時設定があります: `server.allowedHosts` に `milight.test`、開発時のみ `node:process` を `lab/shims/node-process.ts` に alias（Cloudflare Vite plugin の dev module fallback が `node:process` を拒否するため）、`MILIGHT_LAB_STATE` 指定時は lab 用の状態ディレクトリを使うようにする設定です。
- Misskey のサインインは IP 単位のレート制限があります。ブートストラップは 1.1 秒空けてサインインしますが、手動で失敗を繰り返して `429 TOO_MANY_AUTHENTICATION_FAILURES` になったら次で消せます:

```sh
docker compose -f lab/compose.yaml exec -T redis sh -c "redis-cli --scan --pattern '*:limit:*:signin' | xargs -r redis-cli del"
```

- 連合の反映は非同期です（この環境では数秒〜10 秒程度）。固定 sleep ではなく、対象の API を条件付きでポーリングしてください。
- Misskey のアップロード画像は `lab/.state/misskey-files` に保存されます（コンテナ内 uid 991 が書けるよう `init-certs.sh` が 0777 で作成）。milight の画像は lab 用 D1 / R2 状態に入ります。
- milight にはまだ admin を作る API / CLI がないため、`admin/emoji/*` を試す場合は lab の D1 で直接 `users.is_admin` を 1 にしてください（検証用の手段で、製品側の認可は変えていません）:

```sh
DB=$(ls lab/.state/cf-state/v3/d1/miniflare-D1DatabaseObject/*.sqlite | grep -v metadata | head -1)
sqlite3 "$DB" "update users set is_admin=1 where username='alice';"
```

- このディレクトリは検証専用です。本番デプロイ用の compose や運用スクリプトではありません。
- 2026-12-20 時点の連合挙動の詳細な検証結果（不具合・差分の一覧）は [FINDINGS.md](./FINDINGS.md) にまとめています。
