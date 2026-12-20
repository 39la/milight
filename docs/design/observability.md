# 計測・プロファイリング方針

最終更新: 2026-12-09

Workers 上で動く milight の性能を、どの層で何を使って測るかをまとめる。
目的は「速くする」ことではなく、**Free プランの CPU 制約の中で退行を早く見つける**
ことと、**本番でしか出ない問題を再現可能な形で切り分ける**こと。

> 注: actor key pool と `POST /api/signup` は廃止した。以下の測定記録には
> 当時の構成（プールからの鍵取得、API サインアップ）に依存する記述が残っている。

## 前提

- 実行環境は Cloudflare Workers（V8 isolate）。Node のプロファイラは直接使えない。
- Free プランは CPU 時間が厳しい。平均より **p99 と CPU time** を見る。
- 本番は Access 保護下。負荷試験はサービスドメインではなく Workers URL と
  Access サービスドメインを使う。
- 計測結果は「条件（runtime / commit / データ量 / 同時実行数）」とセットで残す。
  条件のない数字は比較に使わない。

## 層ごとの道具

| 層 | 目的 | 道具 |
| --- | --- | --- |
| L1 純粋関数 | パーサ・シリアライザのスループット | Vitest Bench |
| L2 Hono アプリ | ルーティング + ハンドラの相対比較 | Hono CLI `benchmark` |
| L2 フロー | 認証→投稿→取得などの回帰 | Hono CLI `batch` / `snapshot` / `diff` |
| L3 ローカル E2E | `cf dev` + 実ブラウザ | Playwright |
| 本番 | ログ・トレース・メトリクス | cf CLI `o11y` / Workers Observability |
| 本番 CPU/Heap | isolate の実プロファイル | `cf workers versions profile` |
| 負荷 | 同時実行・持続負荷 | k6 |
| 例外・性能 | エラー追跡とトランザクション | Sentry（必要なら OTel export） |

## 1. Hono CLI

開発中の確認と、リリース前の相対ベンチマークに使う。

### ベンチマーク

`@cloudflare/workers-oauth-provider` は `cloudflare:workers` を import するため、
Node で動く Hono benchmark では external にする。ラッパーを `package.json` に
用意してある。

```sh
bun run bench -- -P /health -P /login -P /nodeinfo/2.0 -P /.well-known/host-meta
```

- `app.request()` 直呼びなので、ネットワークや Workers の実行時間は含まない。
- **ルーティングとハンドラの相対比較**にだけ使う。絶対値を本番の CPU time と
  混同しない。
- 前後比較は同じマシンで、1 本ずつ、複数回実行する。
- Bindings が無いので、D1 / KV / R2 を読むルートは 500 になる。
  `/health`, `/login`, `/nodeinfo/2.0`, `/.well-known/*` のように
  binding-free なルートだけを対象にする。認証が必要なルートは
  `scripts/load-local.ts` と `cf dev` で測る。
- `@cloudflare/workers-oauth-provider` は `src/lib/oauth.ts` で遅延 import して
  いる。benchmark 中に OAuth を呼ばなければ Node でも読み込まれない。

### フローと回帰

```sh
bunx hono routes --verbose
bunx hono batch - <<'EOF'
{"method":"GET","path":"/health","expect":{"status":200}}
{"method":"POST","path":"/api/meta","expect":{"status":200}}
EOF
bunx hono diff
```

- パスキー登録を含むフローは WebAuthn が必要なため `hono batch` では再現できない。
  `scripts/scenario-local.ts` が登録から投稿までを実行する。

- `batch` は Cookie を引き継ぐので、ログイン後のフローを 1 プロセスで再現できる。
- `snapshot` / `diff` は「振る舞いが変わっていないか」の確認。性能ではない。
- `browse` はブラウザ側 JS の確認。必要になったら happy-dom を入れる。

## 2. Vitest Bench

L1 の純粋関数に限定する。DB や Hono を含めるとノイズが大きい。

- 対象: `src/api/*/params.ts`、`src/lib/http.ts`、`src/api/*/serializers.ts`
- `test/bench/*.bench.ts` に置き、`bun run bench:unit`（`vitest bench`）で実行する。
- Vitest 5 では `bench` は test context の fixture。`test("...", async ({ bench }) => {
  await bench("...", () => { ... }).run({ time: 500, warmupTime: 100 });
  })` の形で書く（top-level export ではない）。
- 現在の bench:
  - `test/bench/params.bench.ts`: `parsePagination` / `parseUserRef` /
    `parseNoteId` / `parseVisibility`
  - `test/bench/http.bench.ts`: `stringValue` / `optionalString` /
    `numberValue` / `booleanValue` / `splitStringValues` / `bearerToken`
  - `test/bench/serializers.bench.ts`: `serializeUser` / `serializeNote` /
    `misskeyVisibility`
- しきい値は CI で固定しない。まずベースラインを記録し、大きく落ちたときだけ
  レビューで止める。
- Vitest 5 の module-runner は export getter の警告を出すことがある。数値は
  同一マシン・同一バージョンでの相対比較にだけ使う。
- 2026-12-09 の全 13 bench は 38.6s で完走。生出力は
  `.saqula/metrics/bench-baseline.txt`。
- PBT / Fuzzing（fast-check / Jazzer.js）は正しさの担当。性能とは分ける。

## 3. ローカル `cf dev` での計測

`cf dev` は Vite + Miniflare(workerd) で動くため、本番に近い実行モデルのまま
ローカルで計測できる。次の 3 つが使える。

### ローカル Observability SQL

開発サーバはリクエストの span と console ログをメモリに保持し、SQL で照会
できる。本番の `cf o11y` と同じ感覚で使えるが、データはローカルだけ。

```sh
curl -s -X POST http://localhost:8787/cdn-cgi/local/explorer/api/local/observability/query \
  -H 'Content-Type: application/json' \
  -d '{"sql":"SELECT name, count(*) n, round(avg(duration_ms),2) avg_ms, max(duration_ms) max_ms FROM spans WHERE parent_id IS NULL GROUP BY name ORDER BY avg_ms DESC"}'

curl -s -X POST http://localhost:8787/cdn-cgi/local/explorer/api/local/observability/clear
```

- `spans`: `trace_id`, `span_id`, `parent_id`, `service`, `name`, `kind`,
  `duration_ms`, `outcome`, `error`, `attributes`
- `logs`: `json(attributes)` で属性を読む
- D1 / R2 / KV のローカル呼び出しも span として出る
- 本番の D1 と違い、ローカル DB は同一プロセスの SQLite。
  **D1 の往復時間は本番と比較できない**。JS のホットスポット用。

### V8 Inspector（CPU / Heap）

Vite プラグインはデフォルトで inspector を 9229 に開く。手で CDP を叩く代わりに
`scripts/profile-local.ts` を使える。

```sh
bun run dev                                  # 別ターミナル
bun run profile:local                        # /api/meta を 300 回
bun run profile:local -- --heap              # Heap snapshot も
bun run profile:local -- --path /api/notes/timeline --requests 500
```

出力は `.saqula/metrics/local-cpu.cpuprofile` と `local.heapsnapshot`。

CDP を直接使う場合は 9229 の `/json` から `webSocketDebuggerUrl` を取る。
**`Runtime.enable` と `Debugger.enable` を先に呼ばないと `Profiler.start` が
返らない**ので注意。

```js
await call("Runtime.enable");
await call("Debugger.enable");
await call("Profiler.enable");
await call("Profiler.setSamplingInterval", { interval: 100 });
await call("Profiler.start");
// ... 負荷をかける ...
const { profile } = await call("Profiler.stop");
```

- CPU プロファイルは Chrome DevTools の `.cpuprofile` 形式。
- Heap は `HeapProfiler.takeHeapSnapshot`。チャンクは
  `HeapProfiler.addHeapSnapshotChunk` イベントで届く。
- `Runtime.evaluate` はリクエスト前だと
  `Cannot find default execution context` になる。ウォームアップ後に使う。

### 負荷計測

```sh
bun run load:local
bun run load:local -- --path /nodeinfo/2.1 --method GET --concurrency 20 --duration 5
bun run load:local -- --path /api/notes/timeline --token "$TOKEN"
```

`scripts/load-local.ts` は依存なしの簡易ジェネレータ。`--token` は Misskey の
`i` として JSON body に足す。持続負荷の絶対値を見るなら autocannon も使える。

```sh
bunx autocannon -c 20 -d 5 -m POST \
  -H 'content-type=application/json' -b '{}' \
  http://localhost:8787/api/meta
```

- ローカルの絶対値は本番と比較しない。**同じマシンでの A/B 比較**に使う。
- Vite の変換・HMR・inspector が乗るため、本番より遅く出る。
- ローカル DB は空に近い。投稿やタイムラインは seed を入れてから測る。
- 登録時のアクター鍵はブラウザが生成する。Worker 側では鍵生成をしない。

### ローカル計測の使いどころ

| 向く | 向かない |
| --- | --- |
| JS のホット関数、GC、D1 API の呼び出し回数 | 本番の CPU time / p99 |
| 変更前後の相対比較 | D1 のネットワーク往復 |
| メモリリークの再現（Heap） | 同時実行時の Cloudflare の挙動 |
| ルートごとの span 内訳 | Access / CDN / コールドスタート |

## 4. Cloudflare Observability

`cloudflare.config.ts` で以下を有効化済み。

- Workers Logs（`invocationLogs: true`, `persist: true`）
- Traces（`persist: true`）
- Issues

### ログ・トレース・メトリクスの検索

```sh
cf o11y telemetry query --view calculations --timeframe-from <ms> --timeframe-to <ms>
cf o11y telemetry query --view events ...
cf o11y telemetry query --view invocations ...
cf o11y telemetry query --view traces ...
```

- `calculations`: 件数・平均・p99 などの集計。最初に見る。
- `invocations`: リクエスト単位。CPU time が大きい 1 件を特定する。
- `traces`: D1 / KV / 外部 fetch の内訳。どのスパンが遅いか。
- `events`: 個別ログ。`X-Request-Id` と `requestId` で突き合わせる。
- 保存済みクエリは `cf o11y queries create` で残す。毎回同じ条件を組み立てない。
- アカウント/ゾーンのデータセットは `cf logs query`。Workers の
  Observability とは別系統なので混同しない。

### 保存済みクエリ（2026-12-09）

| name | 用途 | id |
| --- | --- | --- |
| `milight-http-latency` | path 別の count / avg wall / p99 wall / p99 CPU | `ibtgsulr489uub3amygyafbw` |
| `milight-http-status` | status 別の count / p99 wall / p99 CPU | `hk6jxrmz0q42mxs557p1zw62` |
| `milight-cpu-hotspots` | path 別の count / avg CPU / p99 CPU / max CPU | `ol2lvlb8w9obqnh4gmaqpei0` |
| `milight-outcomes` | `$workers.outcome` 別の count | `vc7qjysqf15kv3ap8nc2olo2` |

```sh
cf o11y queries list
cf o11y telemetry query --query-id <id> --view calculations \
  --timeframe-from <ms> --timeframe-to <ms> --ignore-series
```

- ID はアカウント固有。別アカウントでは `cf o11y queries create` で作り直す。
- いずれも `$workers.scriptName = "milight"` で絞っている。
- `p50` / `p95` は保存クエリの operator としては 400 になったため、
  `count` / `avg` / `p99` / `max` を使っている。
- D1 の rows read は trace/span 側の値で、HTTP の calculations と同じ保存クエリ
  では集計できなかった。D1 は `cf o11y telemetry query --view traces` で見る。

### 見る指標

- リクエスト数、エラー率、p50 / p99 レイテンシ
- **CPU time**（Wall time ではなく CPU time）
- D1 の rows read / rows written、クエリ時間
- サブリクエスト数（R2、外部 fetch、Queue）
- 例外・Issues の増加

Free プランでは CPU time の中央値より、**上位 1% の外れ値**を見る。投稿や
登録のように重い 1 リクエストが上限に当たると全体が失敗する。

## 5. 本番の CPU / Heap プロファイル

### 負荷と profile をまとめて実行する

`scripts/profile-prod.ts` は指定エンドポイントに負荷をかけながら
`cf workers versions profile` を実行し、pprof を保存する。

```sh
# /api/meta（認証不要）
ACCESS_CLIENT_ID=... ACCESS_CLIENT_SECRET=... \
  bun run profile:prod -- --url https://... --path /api/meta \
  --duration 10 --warmup 3 --concurrency 4

# 認証付きの timeline（CPU が乗るので profile 向き）
bun run profile:prod -- --url https://... \
  --path /api/notes/timeline --token "$TOKEN" \
  --duration 10 --warmup 3 --concurrency 4
```

- `--duration` は 1〜50 秒。`--warmup` は 3 秒以上を推奨。
- `--version` は `latest-deployed` が既定。prefix で
  `No recent executions` になる場合は full UUID を渡す。
- `/api/meta` は CPU が軽く profile がほぼ空になることがある。
  `--path /api/notes/timeline --token ...` を使う。
- 出力は既定で `.saqula/metrics/prod-<type>-<timestamp>.pprof`。
- 空 profile（200 bytes 未満）のときは警告を出す。
- 2026-12-09 の smoke: timeline 4 並列・10 秒で 17,092 B。
  `/api/meta` は 2 並列・2 秒では 101 B（空）だった。

### 手動で実行する

```sh
cf workers versions profile latest-deployed \
  --worker <worker-name> \
  --profile-type cpu \
  --duration-ms 5000

cf workers versions profile latest-deployed \
  --worker <worker-name> \
  --profile-type heap \
  --duration-ms 5000
```

- `--duration-ms` の間、対象 isolate で CPU を使い続ける必要がある。profile は
  「すでにロード済みの isolate」にアタッチして一定時間サンプリングするだけなので、
  **実行中にリクエストを流さないと root / idle だけの空プロファイルになる**。
- 別ターミナルで負荷を流しながら実行する。負荷の継続時間を profile より長くし、
  開始前にウォームアップを済ませる。

  ```sh
  # terminal 1: 本番に負荷（Access ヘッダーは環境変数から）
  ACCESS_CLIENT_ID=... ACCESS_CLIENT_SECRET=... \
    bun scripts/scenario-local.ts --url https://... --iterations 30

  # terminal 2: profile
  cf workers versions profile latest-deployed \
    --worker <worker-name> --profile-type cpu --duration-ms 10000
  ```

- `scenario-local.ts` は 1 iteration が約 1 秒なので、`--iterations 30` で
  30 秒程度。`--duration-ms 10000` より十分長くする。
- `scenario-local.ts` は毎 iteration 登録する。アクター鍵の生成はスクリプト側
  （クライアント）で行われるため、Worker の profile には含まれない。
  認証済み token だけを対象にする場合は `load-local.ts --url ... --token ...`
  で対象エンドポイントだけを叩く。
- `latest-deployed` は traffic share の高い version から順に試す。特定 version を
  測るなら version ID（8 文字以上の prefix）を明示する。
- 直近にトラフィックのある isolate にアタッチする。アクセスが無いと失敗する。
- アカウントで Worker profiling 機能が有効になっている必要がある。
- Durable Object は `--namespace-id` と `--actor-id` で個別に指定できる。
  対象 actor が active で、要求した version で動いている必要がある。
- 起動時間は `cf workers check` で別に見る。

**注意:** `clinic.js` や `memlab` は Node プロセス用。Workers の本番 isolate には
アタッチできない。使うなら `scripts/` 配下のビルド・生成処理など、Node で動く
部分に限定する。Workers のメモリは heap profile と Observability の
メトリクスで見る。

## 6. 負荷試験（k6）

- 対象はテスト環境。Access はサービスドメイン（`.dev.vars.access`）で通す。
- 本番 Workers URL を無認証で叩くシナリオは作らない。
- 最初のシナリオ:
  1. `/api/meta`（読み取りのみ）
  2. `/api/notes/create`（認証 + D1 書き込み）
  3. `/api/notes/timeline`（読み取り + シリアライズ）
  4. 画像アップロード（R2）— 未実装のためまだ入れていない
- しきい値は CPU ではなく、まず HTTP の p95 とエラー率。CPU は
  Observability 側で確認する。
- 負荷試験の前に `hono batch` で同じフローが通ることを確認する。

### シナリオ

`scripts/load/k6.js` に mixed scenario を置いた。

```sh
# k6 は `brew install k6` などで入れておく
# k6 が PATH にある場合
BASE_URL=https://... MISSKEY_TOKEN=<token> \
  ACCESS_CLIENT_ID=... ACCESS_CLIENT_SECRET=... \
  bun run load:k6

# トークンを渡さない場合は setup で 1 ユーザーだけ signup する
BASE_URL=https://... ACCESS_CLIENT_ID=... ACCESS_CLIENT_SECRET=... \
  DURATION=10s META_VUS=5 TIMELINE_VUS=5 WRITE_VUS=1 \
  k6 run scripts/load/k6.js
```

- `meta` / `timeline` / `write`（create + delete）の3シナリオ。
- `DURATION`、`META_VUS`、`TIMELINE_VUS`、`WRITE_VUS`、`K6_P95` で調整。
- `MISSKEY_TOKEN` を渡さない場合、setup が1回だけ signup し、そのユーザーは残る。
  本番では事前に発行した token を渡す。
- しきい値は `http_req_failed < 1%` と `http_req_duration p95 < K6_P95`（既定1000ms）。
- 画像アップロード（R2）は実装後に追加する。

### 試行（2026-12-09）

本番 Workers URL に Access サービスドメインで 3 秒だけ流した。

- `DURATION=3s`、`META_VUS=2`、`TIMELINE_VUS=2`、`WRITE_VUS=1`
- HTTP 226 requests / 40.2 req/s、エラー 0、p95 106.4ms、max 496.3ms
- checks 255/255 passed
- 生データ: `.saqula/metrics/k6-smoke.txt` / `k6-smoke.json`

ローカル値ではなく本番の Access / ネットワーク込みなので、同じ条件での比較に使う。

## 7. OTel / Sentry

- まず **Sentry の Workers SDK** を検討する。例外、パンくず、簡易トレースが
  すぐ得られる。導入は `src/index.ts` の entrypoint をラップする形にする。
- OTel は「Cloudflare の外にトレースを出したい」場合だけ。Workers の
  Observability で足りるうちは二重管理にしない。
- 導入する場合も、`requestId` / `cf-ray` / Misskey の `error.id` を属性に含め、
  Access のサービスドメインや個人情報を送らない。
- サンプリングは最初から 100% にしない。エラーと遅いリクエストを優先する。

## 8. 運用ルール

1. 変更前後で `hono benchmark` と `hono batch` を同じ条件で実行する。
2. 本番に出したら `cf o11y telemetry query --view calculations` で
   24 時間の p99 / CPU time / エラー率を見る。
3. 重いエンドポイントを触ったら `cf workers versions profile` で CPU を見る。
4. 数字は `docs/` か PR に残す。条件（commit、データ量、同時実行数）を必ず添える。
5. ベンチマークのために本番データを増やさない。テスト環境の seed を使う。

## 初回ベースライン（2026-12-09）

`cf o11y` と `cf workers check` で取得した最初の数字。条件は Worker
`milight`、直近 6 時間（一部 24 時間）。

### リクエスト outcome（24h）

| outcome | 件数 |
| --- | ---: |
| ok | 737 |
| canceled | 93 |
| responseStreamDisconnected | 44 |
| exceededCpu | 20 |

`canceled` と `responseStreamDisconnected` はほぼ `/streaming`（WebSocket）。
`exceededCpu` は直近 6 時間では 0。24 時間内の内訳は次のとおり。

| path | 件数 | 平均 CPU | 最大 CPU |
| --- | ---: | ---: | ---: |
| `/login/register/options` | 13 | 249ms | 1114ms |
| `/api/notes/create` | 6 | 9.7ms | 11ms |
| `/api/i/update` | 1 | 10ms | 10ms |

`/login/register/options` は actor key pool が空だったときの鍵生成が原因と
考えられる。deploy 時の pool 補充が切れないようにする。

### CPU（6h、p99）

| path | n | avg | p99 | max |
| --- | ---: | ---: | ---: | ---: |
| `/api/users/show` | 74 | 9.4ms | 31ms | 31ms |
| `/api/i` | 8 | 10.9ms | 28ms | 28ms |
| `/api/notes/timeline` | 12 | 16.8ms | 26ms | 26ms |
| `/streaming` | 71 | 8.4ms | 24ms | 24ms |
| `/api/users/notes` | 10 | 16.1ms | 24ms | 24ms |
| `/api/notes/create` | 7 | 10.6ms | 15ms | 15ms |

読み取り系は D1 の往復が支配的。SQL 自体は 1ms 未満で、rows read も小さい。

### スパン（6h、p99）

| span | n | avg | p99 | max |
| --- | ---: | ---: | ---: | ---: |
| r2_get | 7 | 317ms | 608ms | 608ms |
| durable_object_subrequest | 72 | 59ms | 578ms | 578ms |
| r2_put | 7 | 150ms | 252ms | 252ms |
| fetch | 7 | 65ms | 158ms | 158ms |
| d1_all | 2822 | 32ms | 103ms | 113ms |

`d1_all` は件数が多く、p99 が 100ms 前後。`d1_run` の p99 は 44ms なので、
SQL 実行より D1 への往復・待ち時間が大きい。改善はインデックスではなく
**クエリ本数の削減**（batch / キャッシュ / 1 リクエストあたりの往復削減）。

### 起動（`cf workers check`）

以前の計測:

- bundle: 12,597,670 bytes（gzip 1,839,559 bytes）
- startup profile window: 78.5ms
- active: 45.1ms / GC: 1.3ms / idle: 21.8ms
- 上位: module init、`drizzle-valibot` の schema 生成
  （`sqliteTableBase`, `createInsertSchema`）、SimpleWebAuthn
  （`toUint8Array`, `fromBER`）、`Hono.use`

2026-12-09 07:5x の再計測では active の中央値が約 273ms だった
（ローカル、3 回）。原因は `src/ap/keys.ts` の静的な `@fedify/fedify` import で、
Fedify の JSON-LD / RDF バンドルが起動時に初期化されていた。`importJwk` を
Web Crypto の実装に置き換えたところ、active は中央値 約 113ms（6 回、
103.4〜147.7ms）まで下がった。bundle は約 1.8KB 増。SimpleWebAuthn の
lazy import は startup active が中央値 273ms → 271ms で測定誤差のため
採用していない。詳細は `docs/design/optimization-review.md` の cold start 節。

### 本番 CPU / Heap プロファイル

2026-12-09 07:50 に version `27304434` で、`/api/notes/timeline` を 4 並列で
流しながら `--duration-ms 10000` で実行し、CPU 16,745 B / Heap 6,182 B の
pprof を取得した。以前の空プロファイル（約 100 bytes）は、profile の
サンプリング窓にリクエストが流れていなかったためと考えられる。
**profile 実行中は必ず並行負荷を流す。**

- CPU: 317 samples、10.0s で total CPU 317ms。
  inclusive top: `authenticateToken` 94ms、`findTokenAuthByHash` 93ms、
  `loadHomeTimeline` 60ms、Drizzle の `batch` 46ms、
  `buildSelectQuery` 35ms。
- Heap: 44 samples、sample type は `alloc_objects` / `alloc_space`。
  auth lookup と Drizzle の SQL 組み立てが上位。
- 取得物: `.saqula/metrics/prod-cpu-27304434.pprof`、
  `.saqula/metrics/prod-heap-27304434.pprof`。

### Hono CLI の制約

- `hono routes` / `hono batch --runtime vite` は動作。
  signup → notes/create → notes/show → timeline → i の 5 ステップは成功。
- `hono benchmark` は `-e @cloudflare/workers-oauth-provider` で動く。
  binding-free なルートの実測:

  | route | rps | p99 |
  | --- | ---: | ---: |
  | `/health` | 2066 | 1.60ms |
  | `/login` | 2640 | 1.59ms |
  | `/.well-known/host-meta` | 4115 | 0.92ms |
  | `/.well-known/nodeinfo` | 2001 | 1.85ms |
  | `/nodeinfo/2.0` | 2905 | 1.94ms |

- `/login` は鍵生成をしない。アクター鍵は登録クライアントが生成する。

### ローカル `cf dev`

- `/api/meta` 30 回: 平均 7.0ms / max 24ms
- `/nodeinfo/2.1` 20 回: 平均 3.9ms / max 5ms
- autocannon 20 並列 5 秒: 約 240 req/s、p99 196ms
  （Vite dev + 単一 isolate + inspector 込み。本番比較用ではない）
- CPU プロファイル（300 req）: idle 643ms、Hono の `search` 16.8ms、
  D1 API の `toJson` / `_send` が約 50ms
- Heap snapshot: 約 17.8MB（ウォーム後の isolate 全体）

ローカルは **JS のホットスポットと D1 呼び出し回数**を見るのに向く。D1 の
往復時間、コールドスタート、同時実行の挙動は本番でしか測れない。

### 改善ループ #1（閲覧・投稿・タイムライン）

`scripts/scenario-local.ts` で signup → 投稿 → timeline → show → favourite →
reaction → renote → cleanup を 10 回実行し、同じ条件で前後を比較した。

**仮説**: `loadPostViews` が 1 ページあたり約 10 回 D1 へ往復しており、
これが投稿・閲覧・タイムライン・いいね・リノートの共通コストになっている。

**変更**:

- favourites / announces / replies の 3 クエリを `countPostEngagement` で
  `db.batch()` にまとめた
- viewer の favourited / reblogged / bookmarked の 3 クエリを
  `viewerStateForPosts` 内で `db.batch()` にまとめた
- 返信・リノートの親投稿を `findPostById` の N 回から `findPostsByIds` の
  1 回に置き換えた

**結果（ローカル、10 iterations、profile なし）**:

| step | before | after |
| --- | ---: | ---: |
| signup | 39.0ms | 21.8ms |
| post | 57.0ms | 21.4ms |
| timeline | 47.6ms | 16.5ms |
| show | 26.3ms | 11.1ms |
| favourite | 27.0ms | 12.9ms |
| reaction | 32.4ms | 15.0ms |
| renote | 58.2ms | 27.0ms |
| favourite-delete | 26.7ms | 11.9ms |
| reaction-delete | 29.1ms | 13.3ms |
| renote-delete | 26.7ms | 11.6ms |
| post-delete | 34.9ms | 17.1ms |

timeline 1 リクエストあたりの D1 span は約 10 から 6 に減った
（`d1_all` 6 回）。CPU プロファイルでも drizzle のクエリ組み立てが
約 600ms → 約 80ms に減っている。

**本番シナリオ（デプロイ後、Access 経由、3 iterations）**:

| step | avg |
| --- | ---: |
| signup | 207.9ms |
| post | 167.7ms |
| timeline | 114.2ms |
| show | 57.8ms |
| favourite | 118.3ms |
| reaction | 113.3ms |
| renote | 215.2ms |
| favourite-delete | 126.8ms |
| reaction-delete | 98.2ms |
| renote-delete | 125.2ms |
| post-delete | 147.4ms |

`scripts/scenario-local.ts --url https://... --header ...` で本番も同じ
シナリオを流せる。Access のヘッダーはシェル履歴に残さないよう、環境変数から
渡すか、実行後に履歴を消す。

**次の仮説**:

- 残る 6 回（actors / tags / reactions / files / counts / viewer）を
  1 回の `db.batch()` にまとめれば、本番の D1 往復 30〜100ms × 5 を削れる。
- `sha256Bytes` が 10 iterations で約 87ms。トークン認証のたびに
  SHA-256 している。MiAuth と OAuth を prefix で分けられれば OAuth の
  KV 参照も省けるが、既存トークンとの互換が問題になる。
- `enterSpan` / `setAttributes` の tracing オーバーヘッドはローカルで
  目立つ。本番の trace 設定と比較して、属性を減らせるか確認する。

### 改善ループ #2（D1 1 batch + token 分岐）

**仮説 1**: `loadPostViews` に残った 6 往復（actors / parents / renotes /
counts / viewer / tags / reactions / files）を 1 回の `db.batch()` にすれば、
本番の D1 往復 30〜100ms × 5 を削れる。

**仮説 2**: MiAuth トークンは base64url でコロンを含まない。OAuth トークンは
`userId:grantId:secret` の 3 分割。コロン数で分岐すれば、Misskey の全リクエストで
OAuth provider の dynamic import・KV 参照・二重ハッシュを避けられる。

**変更**:

- `src/db/post-view-relations.ts` を追加し、ページ表示に必要な reads を
  1 つの `client.batch()` にまとめた
- `loadPostViews` はこのローダーだけを使う
- `authenticateToken` はコロン 3 分割なら OAuth、それ以外は MiAuth として
  D1 だけを見る

**結果（ローカル、10 iterations、profile なし）**:

| step | #1 after | #2 after |
| --- | ---: | ---: |
| signup | 21.8ms | 21.0ms |
| post | 21.4ms | 24.2ms |
| timeline | 16.5ms | 14.8ms |
| show | 11.1ms | 13.3ms |
| favourite | 12.9ms | 12.9ms |
| reaction | 15.0ms | 16.0ms |
| renote | 27.0ms | 23.4ms |
| deletes | 11.6〜17.1ms | 13.2〜22.7ms |

ローカルの wall time はほぼ横ばい（ローカル D1 は同一プロセスの SQLite で、
往復そのものがほぼ無いため）。一方で CPU プロファイルは明確に変わった。

- profile の sample window: 3686ms → 1384ms（同じ 10 iterations）
- `src/lib/crypto.ts`: 87ms → 7ms
- `@cloudflare/workers-oauth-provider` はプロファイルから消えた
- drizzle relations は依然 237ms だが、全体に占める割合は約 17%

**本番（5 iterations、Access 経由）**:

| step | #1 after | #2 after |
| --- | ---: | ---: |
| signup | 207.9ms | 216.8ms |
| post | 167.7ms | 202.9ms |
| timeline | 114.2ms | 118.5ms |
| show | 57.8ms | 54.8ms |
| favourite | 118.3ms | 124.9ms |
| reaction | 113.3ms | 124.1ms |
| renote | 215.2ms | 223.8ms |

5 サンプルでは Access とネットワークの揺れが大きく、明確な差は出ていない。
D1 batch の効果を見るには、`cf o11y` で同じパスの CPU time と D1 span を
デプロイ前後で比較する必要がある。

**次の仮説**:

- 本番の D1 round trip を `cf o11y` の `d1_all` span 数で前後比較する。
- `relations` のクエリ組み立て（約 17%）を減らすには、Drizzle を経由しない
  固定 SQL / prepared statement が必要になる。
- `post-view-relations.ts` と既存の `tags.ts` / `reactions.ts` / `files.ts` の
  マッピング重複を整理する。

### 改善ループ #2 の本番確認（cf o11y）

デプロイ version で比較した。`$workers.scriptVersion.id` で絞れる。

- before: `d72189a9`（ループ #1 後）
- after: `7db09003`（ループ #2 後）

**重要パスの CPU（avg）**:

| path | before | after |
| --- | ---: | ---: |
| `/api/notes/create` | 6.86ms | 5.44ms |
| `/api/notes/show` | 3.00ms | 1.25ms |
| `/api/notes/favorites/create` | 3.50ms | 2.75ms |
| `/api/notes/reactions/create` | 3.00ms | 2.60ms |
| `/api/signup` | 6.33ms | 5.80ms |
| `/api/notes/timeline` | 4.33ms | 4.80ms |

件数は各 3〜9 件なので、有意差ではなく方向性として読む。加重平均では
約 4.8ms → 約 4.1ms（-15%）。wall time は Access とネットワークの揺れが
大きく、明確な差は出ていない。

**D1**:

シナリオ実行分を 1 分単位で見ると、`d1_all` は

- before: 3 iterations で 261（87 / iteration）
- after: 5 iterations で 358（72 / iteration）

`d1_batch` は after のみ 26 回（約 5.2 / iteration）。Observability は
batch 内の各 statement を `d1_all` として数えるため、span 数は round trip 数を
そのまま表さない。ただし、約 5 回/iteration の batch が複数 statement を
1 round trip にまとめている。

**結論**: CPU は重要パスで下がる方向。wall time は本番の Access / ネットワーク
が支配的で、5 サンプルでは判断できない。次は同一シナリオを 20 iterations
以上流して p50 を比較する。

### 30 iterations 本番計測（2026-12-09）

`7db09003` に対して 30 iterations を実行。初回は actor key pool が 0 で
`1102 Worker exceeded resource limits` になり、60 個補充してから再実行した。

**シナリオ（30 iterations）**:

| step | avg | p50 | p99 | max |
| --- | ---: | ---: | ---: | ---: |
| signup | 227.6ms | 223.4ms | 310.8ms | 310.8ms |
| post | 179.5ms | 174.9ms | 268.8ms | 268.8ms |
| timeline | 119.9ms | 119.8ms | 129.3ms | 129.3ms |
| show | 52.5ms | 51.6ms | 61.2ms | 61.2ms |
| favourite | 125.2ms | 125.1ms | 137.7ms | 137.7ms |
| reaction | 127.9ms | 125.5ms | 176.3ms | 176.3ms |
| renote | 237.0ms | 219.6ms | 532.6ms | 532.6ms |
| favourite-delete | 142.8ms | 141.4ms | 161.0ms | 161.0ms |
| reaction-delete | 110.9ms | 109.2ms | 150.0ms | 150.0ms |
| renote-delete | 146.4ms | 144.6ms | 181.7ms | 181.7ms |
| post-delete | 176.3ms | 174.3ms | 216.7ms | 216.7ms |

**同じ実行の CPU / wall（直近 2 分）**:

| path | avg CPU | p99 CPU | avg wall | p99 wall |
| --- | ---: | ---: | ---: | ---: |
| signup | 9.07ms | 19ms | 206.7ms | 228ms |
| notes/create | 8.31ms | 18ms | 178.5ms | 265ms |
| notes/delete | 7.00ms | 23ms | 156.6ms | 170ms |
| favourites/delete | 5.50ms | 9ms | 125.1ms | 145ms |
| unrenote | 5.31ms | 11ms | 124.5ms | 133ms |
| reactions/create | 4.64ms | 7ms | 108.5ms | 129ms |
| favourites/create | 4.61ms | 6ms | 107.6ms | 120ms |
| timeline | 5.80ms | 8ms | 102.6ms | 113ms |
| reactions/delete | 3.76ms | 5ms | 92.0ms | 107ms |
| show | 2.47ms | 4ms | 35.3ms | 45ms |

**D1（5 分間）**:

- `d1_all`: 2,567 spans、avg 14.6ms、p99 25ms
- `d1_batch`: 188 spans、avg 17.8ms、p99 32ms
- durable object subrequest: 77 spans、avg 29.7ms、p99 50ms
- fetch: 79 spans、avg 22.3ms、p99 34ms

**読み取れること**:

- CPU は 2〜9ms に対し wall は 35〜227ms。**待ち時間の大半は D1**。
- signup は D1 往復が約 10 回（ユーザー検索 2 回、key claim、user+keys insert、
  token insert、actor 検索/作成、counts 3 回、achievements）。
- 認証付きリクエストは毎回 token + user + actor で 3 往復している。
- notes/create と renote は D1 に加えて、streaming DO（30ms）と AP fetch（22ms）
  をレスポンス内で await している。
- 30 iterations の初回が 1102 になったのは、deploy 時の pool 20 個を
  これまでのシナリオで使い切っていたため。**burst signup には 20 では足りない。**

### 30 iterations ×2（version `27304434`、2026-12-09 07:49–07:50）

同じ version・同じシナリオで 30 iterations を 2 回実行した。wall の p50 は
安定しており、p99 は D1 / Access の揺れで大きく変動した。

| step | run1 p50 | run2 p50 | run1 p99 | run2 p99 |
| --- | ---: | ---: | ---: | ---: |
| signup | 149.9ms | 145.3ms | 177.4ms | 222.5ms |
| post | 96.9ms | 91.9ms | 153.3ms | 121.8ms |
| timeline | 101.8ms | 97.1ms | 131.7ms | 321.3ms |
| show | 60.1ms | 59.1ms | 114.1ms | 169.4ms |
| favourite | 89.2ms | 84.2ms | 112.4ms | 113.1ms |
| reaction | 107.7ms | 99.3ms | 147.7ms | 186.9ms |
| renote | 118.7ms | 109.1ms | 144.3ms | 162.7ms |
| favourite-delete | 86.9ms | 82.5ms | 120.2ms | 199.0ms |
| reaction-delete | 88.5ms | 82.9ms | 139.7ms | 228.9ms |
| renote-delete | 88.7ms | 85.5ms | 180.4ms | 260.9ms |
| post-delete | 86.9ms | 84.6ms | 140.8ms | 245.2ms |

p50 の run 間差は約 10% 以内。p99 は同じ version でも 2 倍以上動くため、
p99 の改善判断には 3 回以上の反復が必要。生データは
`.saqula/metrics/prod-scenario-27304434.txt`。

### 改善提案（優先順）

1. **認証の 1 クエリ化**
   - token の検証で token + user + actor を join し、`requireActorSession` の
     `ensureLocalActor` を省略する。
   - 全認証リクエストで 2 往復（約 30ms）削減。timeline 102ms → 70ms 前後を狙う。
2. **side effect を `waitUntil` に逃がす**
   - `publishNote` の DO fetch、`sendPostCreate` の AP 配信、
     `notifyNoteRecipients` の通知 insert をレスポンス後に回す。
   - notes/create 178ms、renote 237ms から 50ms 前後の削減。
   - 失敗時の再試行とログは残す。
3. **signup の往復削減**
   - `insertUserWithKeys` の RETURNING で user を返し、再検索を消す。
   - user + keys + actor + token を 1 `db.batch()` にする。
   - `loadMisskeyCounts` の 3 クエリを 1 batch / 1 SQL に。
   - signup 227ms → 100ms 台を狙う。
4. **登録時の鍵生成をクライアントへ移す**（完了）
   - サーバー側の鍵生成と key pool を廃止し、ブラウザ生成 + 検証 + 暗号化にした。
5. **`loadMisskeyCounts` の共通 batch**
   - `/api/i`、signup、users/show で 3 往復 → 1 往復。
6. **renote の tail（p99 533ms）**
   - DO/AP の await が tail に出ている可能性。2 の waitUntil 後に再測する。

### 改善ループ #3（認証 join + waitUntil）

**仮説 1**: 認証付きリクエストは token / user / actor を別々に引いており、
毎回 3 往復している。token + user + actor を join すれば 2 往復削減できる。

**仮説 2**: notes/create と renote は streaming DO への publish、AP 配信、
通知 insert をレスポンス内で await している。`waitUntil` に逃がせば
ユーザー向け latency を削れる。

**変更**:

- `findTokenAuthByHash()` で token + user + actor を 1 クエリに
- OAuth も `findUserWithActorById()` で user + actor を 1 クエリに
- `AuthSession.actor` を追加し、`requireActorSession` / `optionalActor` は
  actor があれば再検索しない
- `mePayload` は既知の actor を受け取れるように
- `src/lib/background.ts` を追加し、`requestBackground(c)` で
  `c.executionCtx.waitUntil()` に逃がす。テストでは await する
- `createNote` / `reblogPost` / `favouritePost` / `unreblogPost` /
  `setNoteReaction` に `background` を渡せるようにし、Misskey の
  create / delete / favourite / reaction / unrenote から渡す

**結果（ローカル、10 iterations）**:

| step | #2 after | #3 after |
| --- | ---: | ---: |
| signup | 21.0ms | 18.7ms |
| post | 24.2ms | 11.5ms |
| timeline | 14.8ms | 12.9ms |
| show | 13.3ms | 11.0ms |
| favourite | 12.9ms | 9.1ms |
| reaction | 16.0ms | 12.1ms |
| renote | 23.4ms | 13.8ms |
| deletes | 13.2〜22.7ms | 11.4〜16.4ms |

**結果（本番、30 iterations）**:

| step | #2 | #3 | 変化 |
| --- | ---: | ---: | ---: |
| signup | 227.6ms | 194.2ms | -15% |
| post | 179.5ms | 90.7ms | -49% |
| timeline | 119.9ms | 75.2ms | -37% |
| show | 52.5ms | 46.9ms | -11% |
| favourite | 125.2ms | 67.7ms | -46% |
| reaction | 127.9ms | 80.6ms | -37% |
| renote | 237.0ms | 100.8ms | -57% |
| favourite-delete | 142.8ms | 81.9ms | -43% |
| reaction-delete | 110.9ms | 67.3ms | -39% |
| renote-delete | 146.4ms | 81.2ms | -45% |
| post-delete | 176.3ms | 108.2ms | -39% |

**同じ実行の CPU / wall**:

| path | before CPU | after CPU | before wall | after wall |
| --- | ---: | ---: | ---: | ---: |
| signup | 9.07ms | 5.20ms | 206.7ms | 179.6ms |
| notes/create | 8.31ms | 3.90ms | 178.5ms | 110.2ms |
| notes/delete | 7.00ms | 3.09ms | 156.6ms | 106.2ms |
| favourites/delete | 5.50ms | 2.55ms | 125.1ms | 79.8ms |
| unrenote | 5.31ms | 3.25ms | 124.5ms | 79.0ms |
| reactions/create | 4.64ms | 2.08ms | 108.5ms | 65.6ms |
| favourites/create | 4.61ms | 2.45ms | 107.6ms | 64.8ms |
| timeline | 5.80ms | 2.82ms | 102.6ms | 59.9ms |
| reactions/delete | 3.76ms | 1.08ms | 92.0ms | 50.2ms |
| show | 2.47ms | 1.27ms | 35.3ms | 31.8ms |

CPU は約 40〜70%、wall は約 30〜45% 減った（重要パス）。

**残っている観測**:

- `/streaming` が古いトークンで 500 を返す事象が 10 件。クライアントは
  再接続するが、401/エラー envelope にした方がよい。
- signup はまだ 179ms。D1 往復の削減（RETURNING + batch）が次の候補。
- `sendPostDelete` など delete 系はまだ D1 + AP が残る。

### 改善ループ #4（signup / account counts / delete）

**仮説 1**: signup はユーザー検索 2 回、counts 3 回、achievements 1 回などで
約 10 往復している。RETURNING と batch、新規ユーザー専用の payload で削れる。

**仮説 2**: `loadMisskeyCounts` / `loadAccountCounts` の 3〜4 クエリは
1 回の `db.batch()` にできる。

**仮説 3**: delete 系は「存在確認 → 削除 → 再取得 → 通知削除」で
余分な往復がある。update/delete の RETURNING にまとめられる。

**変更**:

- `insertUserWithKeys` が挿入した user を返すように（再検索を削除）
- `createLocalAccount` は事前の username 検索と事後の再検索を削除
- `createLocalActor` を追加し、signup は actor を select せず直接作成
- `mePayload` に `{ fresh: true }` を追加し、新規ユーザーの counts（0）と
  achievements（空）をクエリしない
- `loadAccountStats` を追加し、followers / following / statuses / latest を
  1 `batch()` に
- `deleteLocalPost` を ownership 条件付き UPDATE ... RETURNING に
- `removeFavourite` / `removeAnnounce` の RETURNING を使い、
  delete 前の find を削除
- `notes/delete` の事前 `findLivePost` を削除

**結果（本番、30 iterations）**:

| step | #3 | #4 | 変化 |
| --- | ---: | ---: | ---: |
| signup | 194.2ms | 125.9ms | -35% |
| post | 90.7ms | 92.8ms | ±0 |
| timeline | 75.2ms | 78.7ms | ±0 |
| show | 46.9ms | 48.0ms | ±0 |
| favourite | 67.7ms | 70.3ms | ±0 |
| reaction | 80.6ms | 82.4ms | ±0 |
| renote | 100.8ms | 102.6ms | ±0 |
| favourite-delete | 81.9ms | 70.3ms | -14% |
| reaction-delete | 67.3ms | 67.8ms | ±0 |
| renote-delete | 81.2ms | 71.5ms | -12% |
| post-delete | 108.2ms | 68.0ms | -37% |

**CPU / wall（同じ実行）**:

| path | #3 CPU | #4 CPU | #3 wall | #4 wall |
| --- | ---: | ---: | ---: | ---: |
| signup | 5.20ms | 4.20ms | 179.6ms | 108.0ms |
| notes/delete | 3.09ms | 2.00ms | 106.2ms | 64.4ms |
| favourites/delete | 2.55ms | 2.17ms | 79.8ms | 66.2ms |
| unrenote | 3.25ms | 2.50ms | 79.0ms | 66.6ms |
| timeline | 2.82ms | 3.29ms | 59.9ms | 61.9ms |
| show | 1.27ms | 1.11ms | 31.8ms | 31.3ms |

signup と delete 系は明確に改善。post / timeline / favourite は横ばいで、
新たな退行は見えていない。ローカルの wall time はノイズが大きく、
本番 30 iterations の方を判断材料にした。

### 改善ループ #5（投稿作成の D1 batch）

**仮説**: 投稿作成は `post` insert、tags insert、files insert を別々に
実行しており、さらに `createLocalPost` が actor を再検索している。
1 回の `batch()` と actor の受け渡しで削れる。

**変更**:

- `insertPostWithRelations()` を追加
  - post insert（RETURNING）
  - hashtags insert
  - note_files insert
  - すべて 1 `db.batch()`
- `createLocalPost` は既知の actor を受け取れるように
- `createNote` / Mastodon statuses から actor を渡す
- `notifyNoteRecipients` は通知を配列に集め、`createNotifications()` で
  multi-row insert に

**結果（本番、30 iterations）**:

| step | #4 | #5 | 変化 |
| --- | ---: | ---: | ---: |
| signup | 125.9ms | 122.2ms | -3% |
| post | 92.8ms | 78.1ms | **-16%** |
| timeline | 78.7ms | 75.9ms | -4% |
| show | 48.0ms | 48.2ms | ±0 |
| favourite | 70.3ms | 68.5ms | -3% |
| reaction | 82.4ms | 82.1ms | ±0 |
| renote | 102.6ms | 104.7ms | ±0 |
| favourite-delete | 70.3ms | 67.2ms | -4% |
| reaction-delete | 67.8ms | 68.0ms | ±0 |
| renote-delete | 71.5ms | 68.1ms | -5% |
| post-delete | 68.0ms | 67.3ms | ±0 |

**CPU / wall（同じ実行）**:

| path | #4 CPU | #5 CPU | #4 wall | #5 wall |
| --- | ---: | ---: | ---: | ---: |
| signup | 4.20ms | 2.60ms | 108.0ms | 107.6ms |
| notes/create | 5.08ms | 3.71ms | 112.0ms | 104.6ms |
| favourites/create | 4.00ms | 2.71ms | 69.0ms | 67.3ms |
| unrenote | 2.50ms | 1.75ms | 66.6ms | 67.2ms |
| notes/delete | 2.00ms | 1.89ms | 64.4ms | 64.6ms |
| timeline | 3.29ms | 3.00ms | 61.9ms | 62.7ms |

post の CPU は約 27% 減。renote は純粋な renote で `createLocalPost` を
通らないため、今回の変更では変わらない（想定どおり）。

**ローカル確認**: `scenario:local` を 2 回実行し、post は 21.8ms → 12.0ms。
timeline はノイズが大きく横ばい。

### 改善ループ #6（timeline の render 統合 / renote の RETURNING）

**仮説 1**: `renderTimeline` は通常投稿とリノート元を別々に `renderNotes`
しており、relations batch を 2 回実行している。まとめて 1 回にできる。

**仮説 2**: 純粋な renote は `addAnnounce` の後に `findAnnounce` で
再取得している。RETURNING で挿入行を返せば 1 往復減る。

**変更**:

- `renderTimeline` は timeline 投稿とリノート元を 1 つの配列にまとめ、
  `renderNotes` を 1 回だけ実行。結果を id で振り分ける
- `addAnnounce` が `AnnounceRecord | null` を返すように
- `reblogPost` は挿入行をそのまま使い、重複時だけ `findAnnounce` に落ちる
- `createNote` の renote 経路から `findAnnounce` を削除

**結果（本番、30 iterations）**:

| step | #5 | #6 | 変化 |
| --- | ---: | ---: | ---: |
| signup | 122.2ms | 127.5ms | ±0 |
| post | 78.1ms | 82.0ms | ±0 |
| timeline | 75.9ms | 79.8ms | ±0 |
| show | 48.2ms | 48.2ms | ±0 |
| favourite | 68.5ms | 69.7ms | ±0 |
| reaction | 82.1ms | 82.5ms | ±0 |
| renote | 104.7ms | 90.9ms | **-13%** |
| favourite-delete | 67.2ms | 70.2ms | ±0 |
| reaction-delete | 68.0ms | 69.5ms | ±0 |
| renote-delete | 68.1ms | 71.4ms | ±0 |
| post-delete | 67.3ms | 68.4ms | ±0 |

renote は明確に改善。timeline はローカルでは 25.5ms → 14.6ms だったが、
本番 30 サンプルでは D1 の揺れに埋もれて横ばい。

**CPU / wall（同じ実行）**:

| path | #5 CPU | #6 CPU | #5 wall | #6 wall |
| --- | ---: | ---: | ---: | ---: |
| signup | 2.60ms | 2.89ms | 107.6ms | 112.9ms |
| notes/create | 3.71ms | 5.05ms | 104.6ms | 96.3ms |
| timeline | 3.00ms | 3.12ms | 62.7ms | 64.8ms |
| show | 1.11ms | 2.44ms | 31.8ms | 32.7ms |

timeline は round trip を 1 回減らしたが、wall の支配要因が D1 の絶対 latency
なので、サンプル数を増やさないと差が見えない。renote は往復削減がそのまま
出た。

### streaming の 500 修正

本番ログで `/streaming` が `500` を返していた。原因は WebSocket の
`101 Switching Protocols` に対して `secureHeaders` がヘッダを書き換えようと
していたこと。

```text
TypeError: Can't modify immutable headers.
  at secureHeaders (...)
```

`src/app.ts` のグローバル `secureHeaders` を、`Upgrade: websocket` の
リクエストでは実行しないようにした（101 のヘッダは immutable）。

確認:

- ローカル: 有効トークン → `101` + `{"type":"hello"}`、無効 → `401`
- 本番: 有効トークン → `101`、無効 → `401`
- 回帰テストを `test/routes/streaming.integration.test.ts` に追加

## 直近の TODO

- [x] `hono routes` でルート一覧を取得する。
- [x] `hono batch` の signup → 投稿 → 取得 → timeline → i のフローを通す。
- [x] ローカル Observability SQL で span を集計する。
- [x] ローカル inspector で CPU プロファイルと Heap snapshot を取る。
- [x] ローカルの CPU / Heap 取得を `scripts/profile-local.ts` に整理する。
- [x] `scripts/load-local.ts` を追加する。
- [x] `scripts/scenario-local.ts` で重要ループを計測する。
- [x] `loadPostViews` の D1 往復を 10 → 6 に減らす。
- [x] 残る reads を 1 回の `db.batch()` にまとめる。
- [x] token 認証を OAuth / MiAuth に分岐し、MiAuth で OAuth KV を引かない。
- [x] `hono benchmark` を external 指定で動かす。
- [x] Vitest Bench を `test/bench/` に追加する（params / http / serializers）。
- [x] 負荷と `cf workers versions profile` をまとめて実行する
      `scripts/profile-prod.ts` を追加する。
- [x] binding-free 5 ルートのベースラインを記録する。
- [x] k6 のシナリオを `scripts/load/` に追加する（`scripts/load/k6.js`）。
- [x] 保存クエリ（p99、CPU time、outcome）を作る（4 件。D1 rows は traces 側）。
- [ ] `/api/users/show` など読み取り系の D1 往復を減らす。
- [x] 本番の `d1_all` / `d1_batch` と CPU time をデプロイ前後で比較する。
- [x] 本番 30 iterations のベースラインを記録する。
- [x] 認証を token + user + actor の 1 クエリにする。
- [x] streaming / AP / 通知を `waitUntil` に逃がす。
- [x] 本番 30 iterations で #3 の改善を確認する。
- [x] signup の D1 往復を削減する（RETURNING + batch + fresh payload）。
- [x] `loadMisskeyCounts` を 1 batch にする。
- [x] delete 系を RETURNING にまとめる。
- [x] `/streaming` の 101 で secureHeaders が落ちる問題を修正する。
- [x] `/streaming` の不正トークンを 401 にする（回帰テスト付き）。
- [x] actor key pool を廃止し、アクター鍵をクライアント生成に移行する。
- [x] `cf workers versions profile` を並行負荷つきで再実行する
      （CPU / Heap とも取得成功。保存先は `.saqula/metrics/`）。
- [x] D1 round-trip budget を主要 endpoint に拡大する（`/api/i`、
      `/api/users/show`、`/api/notes/create`、favourites、notifications、
      children、followers、reactions、Mastodon context / home / instance）。
- [x] 本番 30 iterations を version 固定で 2 回実行する（`27304434`）。
- [x] D1 Read Replication を評価する（現状は不採用・延期）。
- [ ] Sentry 導入の可否を、Free プランの CPU とバンドルサイズで判断する。
