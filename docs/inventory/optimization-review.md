# 最適化レビュー（現時点）

最終更新: 2026-12-09

対象は登録・ログイン、投稿、タイムライン、閲覧、いいね / リアクション /
リノート、削除の重要ループ。D1 の往復回数と Rows Read を主な指標にしている。

> 注: actor key pool と `POST /api/signup` は廃止した。以下のレビューには
> 当時の構成に依存する記述が残っている。

## 現在地

- 本番 version: `27304434`（2026-12-09 07:50 時点のデプロイ）
- テスト: 216 passed（query budget テストを含む、2026-12-09 08:03）
- スタック: Hono 5 + Drizzle + D1 Native batch + Valibot + Vitest/workerd
- DB 構造:

```text
src/db/
  client.ts       orm(), batch(), batchRows(), chunk(), chunked()
  pagination.ts
  schema.ts
  tables/         単一テーブル
  rows/           行 → Map
  read-models/    1 リクエスト単位の batched loader
  writes/         複数テーブル write
```

## 実施済みの改善

| 施策 | 効果 |
| --- | --- |
| `loadPostViews` の D1 batch 化 | ページ表示の往復を約 10 → 6 |
| token + user + actor の join | 認証 3 往復 → 1 |
| streaming / AP / 通知を `waitUntil` | post / renote の latency を大幅短縮 |
| signup の RETURNING + batch + fresh payload | signup を約 35% 短縮 |
| delete の UPDATE / DELETE RETURNING | delete 系を約 30〜40% 短縮 |
| timeline の render 統合 | リノート込みページの batch を 1 回削減 |
| `batch()` / `chunk()` 統一 | batch 呼び出しを一本化、inArray の上限対策 |
| DB 層の runtime validation 削除 | 型は `$inferInsert`、検証は HTTP / domain に一本化 |
| `/streaming` の 101 + secureHeaders 修正 | 有効 token で 101、無効 token で 401 |
| Query Budget テスト | N+1 と Rows Read の回帰を検出 |

## 現在の数値

### ローカル `scenario:local`（10 iterations、ウォーム後）

| step | avg |
| --- | ---: |
| signup | 12.1ms |
| post | 9.2ms |
| timeline | 12.0ms |
| show | 7.8ms |
| favourite | 12.0ms |
| reaction | 10.8ms |
| renote | 11.9ms |
| delete 系 | 7.9〜14.1ms |

### 本番 `scenario`（15 iterations × 2、Access 経由）

| step | avg |
| --- | ---: |
| signup | 約 153ms |
| post | 約 95ms |
| timeline | 約 107ms |
| show | 約 67ms |
| favourite | 約 90ms |
| reaction | 約 107ms |
| renote | 約 118ms |
| delete 系 | 約 84〜91ms |

以前の 30 iterations（`5a0b4e5d`）は signup 127ms / post 82ms /
timeline 80ms だった。ただし同時刻の `d1_all` 平均は 14.6ms → 16.8ms に
上がっており、D1 側の条件も変わっている。version 固定の比較では、
1 iteration あたりの `d1_all` は 36.5 → 37.9、`d1_batch` は 6.0 → 5.12。
N+1 の増加ではなく、D1 latency の上振れと解釈している。

### CPU / D1

- 重要パスの CPU は 2〜9ms。
- D1 `d1_all` avg 17ms / p99 27ms。
- wall time の大半は D1 往復と Access / ネットワーク。

### Query Budget（workerd + ローカル D1）

| endpoint | requests | rowsRead |
| --- | ---: | ---: |
| `/api/meta` | 1 | 5 |
| `/api/notes/show` | 2 | 1 |
| timeline（5 投稿） | 6 | 34 |
| timeline（30 投稿） | 6 | ≤200 |

## D1 Insights / EXPLAIN の結論

- rows_read 上位はすべて `count(*)`:
  - public posts / local posts / users / announces
- duration 上位は auth join（tokens + users + actors）。
  unique index で 1 回あたり約 3 行。
- EXPLAIN:
  - public posts count: `idx_posts_public_published`
  - auth join: `tokens_token_hash_unique` → users PK
  - home posts: `MULTI-INDEX OR` + temp B-tree
  - announces: unique index + temp B-tree
- `cf d1 insights recommendations` は空。

**判断**: 不足している複合 index はない。Rows Read の改善は index 追加ではなく、
`count(*)` をキャッシュ / 非正規化する方が効果的。

## 追加の N+1 修正（2026-12-09）

- `loadNotificationViews`: 通知ごとの `findPostById` を `findPostsByIds` に
- Misskey `users/notes`: announce ごとの `findVisiblePost` + `renderNote` を
  `findPostsByIds` + `filterVisiblePosts` + 1 回の `renderNotes` に
- Mastodon accounts の boosts: `presentAnnounceEntries` を追加し、
  対象投稿・booster・viewer state をまとめて取得
- `loadAccountViews` / `loadMisskeyUserViews`: actor ごとの counts ループを
  `loadAccountStatsForActors`（4 集計を 1 batch、chunk 対応）に
- 追加の Promise.all → batch:
  - `instances`
  - `tags` trend
  - `charts`（notes / following）
  - Mastodon `/api/v1/instance` / `/api/v2/instance` は `loadInstanceStats` を共用
- Query Budget に「renote 数が増えても `users/notes` の request が増えない」
  テストを追加

本番 version `595f23da` の 3 iterations:

| step | avg |
| --- | ---: |
| signup | 134ms |
| post | 86ms |
| timeline | 81ms |
| renote | 96ms |

## 追加の batch / キャッシュ（2026-12-09）

- `listHomePostsQueries` / `listAnnouncesByActorsQueries` /
  `listPublicPostsQuery` / `listPublicAnnouncesQuery` を追加
- `loadHomeTimeline` / `loadHybridTimeline` は posts + announces を
  1 回の `batchRows()` に
- `filterVisiblePosts` は followers-only の投稿者を集め、
  `listAcceptedFolloweeIds` で follow を一括確認（投稿ごとの N+1 を削除）
- `/api/meta` / `/api/stats` / Mastodon instance は
  `loadInstanceStatsCached` を利用。isolate 内 30 秒 TTL。
- テストでは `resetDb()` が stats cache をクリアする
- Query Budget に「2 回目の `/api/meta` は D1 request 0」を追加

ローカル `/api/meta` は 461 req/s。本番 version `27304434` の
3 iterations は signup 153ms / post 107ms / timeline 98ms で、
サンプル数が少なく D1 の揺れの範囲。

## 現在のボトルネック

1. **D1 の往復 latency**（17〜20ms）
   - クエリ本数は主要ループでほぼ下限。
   - これ以上の短縮はキャッシュ、読み取りレプリカ、またはクエリ統合。
2. **`/api/meta` の `count(*)`**
   - clients が頻繁に呼ぶ。Rows Read の最大要因。
   - 30 秒 TTL の isolate キャッシュは実装済み。binding の同一性に依存するため、
     本番の rows_read でヒット率を確認する。
3. **本番の wall time の分散**
   - Access / ネットワーク / D1 latency の影響が大きい。
   - ローカルの絶対値と比較しない。
4. **key pool の枯渇**
   - 実際に 1102 を踏んだ。作業ツリーでは client-generated keys 方式に移行し、
     key pool は削除済み。本番 version はまだ旧方式なので、デプロイ後に再評価する。
5. **cold start**
   - bundle 12.6MB。`ap/keys.ts` の静的な Fedify import を除去した結果、
     ローカル `cf workers check` の startup active は中央値 約 113ms
     （以前の 45ms とは条件が違う）。
   - SimpleWebAuthn の lazy import は効果が測定誤差だったため不採用。

## 次の優先順位

| 優先 | 施策 | 狙い |
| --- | --- | --- |
| P0 | `/api/meta` の counts をキャッシュ / 非正規化 | Rows Read 削減 |
| P0 | key pool の補充しきい値とアラート | 1102 の再発防止 |
| P1 | Query Budget を主要 endpoint に拡大 | N+1 の回帰防止 |
| P1 | 本番 30 iterations を version 固定で複数回 | wall / CPU の分散を把握 |
| P1 | `cf workers versions profile` の空プロファイル調査 | 本番 CPU の内訳 |
| P2 | cold start の遅延 import 検証 | 初回 latency |
| P2 | D1 Read Replication の評価 | 読み取り latency |
| P3 | k6 / 負荷試験 | 持続負荷・同時実行 |
| P3 | Sharding | 単一 DB の限界が見えてから |

P0 の `/api/meta` キャッシュは実装済み（本番効果は未確認）。key pool は
client-generated keys 方式への移行で不要になった。P1 / P2 の実施結果は次節。

## P1 / P2 の実施結果（2026-12-09）

### P1 D1 round-trip budget の拡大

`test/db/d1-budget.test.ts` を 4 → 15 tests に拡大した（実装時点で 15 passed）。
追加した対象:

- `/api/i`: 4 requests / 7 statements / rowsRead 2
- `/api/users/show`: 3 requests / 6 statements / rowsRead 1
- `/api/notes/create`: 4 requests / 4 statements
- `/api/notes/favorites/create`: 5 requests / 5 statements
- `/api/i/notifications`: 2 件と 20 件で requests 不変（7 requests / 14 statements）
- `/api/notes/children`: 2 件と 20 件で requests 不変
- `/api/users/followers`: 2 人と 20 人で requests 不変（7 requests / 14 statements）
- `/api/notes/reactions`: 2 件と 20 件で requests 不変（4 requests / 4 statements）
- Mastodon `/api/v1/statuses/:id/context`: 2 件と 20 件で requests 不変
- Mastodon `/api/v1/timelines/home`: 2 件と 20 件で requests 不変（12 requests）
- Mastodon `/api/v1/instance`: 初回 1 request、2 回目 0 requests（stats cache）

timeline（posts 5 → 30 で requests 不変）、`/api/notes/show`、`/api/users/notes`
（renotes 増加で不変）は既存のまま。

Mastodon home timeline は boost ごとに `presentAnnounceEntry` を呼ぶ N+1 があり、
20 boosts で 57 requests まで増えていた。既存の `presentAnnounceEntries` に
置き換えて 12 requests で一定になった。

### P1 本番 30 iterations ×2

version `27304434` に対して、同じシナリオを 30 iterations ×2 実行した
（2026-12-09 07:49–07:50 JST、Access 経由）。p50 は run 間で約 10% 以内に
収まったが、p99 は timeline 131.7ms → 321.3ms、delete 系 120ms → 260ms など
2 倍以上変動した。**p99 の比較には 3 回以上の反復が必要**。

| step | run1 p50 | run2 p50 |
| --- | ---: | ---: |
| signup | 149.9ms | 145.3ms |
| post | 96.9ms | 91.9ms |
| timeline | 101.8ms | 97.1ms |
| show | 60.1ms | 59.1ms |
| favourite | 89.2ms | 84.2ms |
| reaction | 107.7ms | 99.3ms |
| renote | 118.7ms | 109.1ms |
| delete 系 | 82.5〜88.7ms | 82.5〜85.5ms |

生データ: `.saqula/metrics/prod-scenario-27304434.txt`。

### P1 本番 CPU / Heap プロファイル

version `27304434` に `/api/notes/timeline` を 4 並列で流しながら、
`cf workers versions profile --duration-ms 10000` を実行した。

- CPU: 16,745 B の pprof、317 samples、total CPU 317ms / 10.0s。
  inclusive top: `authenticateToken` 94ms、`findTokenAuthByHash` 93ms、
  `loadHomeTimeline` 60ms、Drizzle `batch` 46ms、`buildSelectQuery` 35ms。
- Heap: 6,182 B の pprof、44 samples、`alloc_objects` / `alloc_space`。
  auth lookup と Drizzle の SQL 組み立てが上位。
- 保存先: `.saqula/metrics/prod-cpu-27304434.pprof`、
  `.saqula/metrics/prod-heap-27304434.pprof`。

以前の空プロファイル（約 100 bytes）は、profile のサンプリング窓に
リクエストが流れていなかったためと考えられる。並行負荷なしでは
root / idle しか取れない。

### P2 cold start: Fedify / WebAuthn の遅延化

**WebAuthn の lazy import は効果なし。** `src/lib/webauthn.ts` の
`@simplewebauthn/server` を関数内の動的 import に変えて `cf workers check` で
A/B したが、startup active は中央値 273ms → 271ms、bundle は約 3KB 増えた。
ASN.1 / WebAuthn の self time は 2.6ms → 0ms になったが、全体は別の module init
が支配していた。採用せず static import に戻した。

**本命は `src/ap/keys.ts` の静的な `@fedify/fedify` import だった。**
`registration.ts` → `ap/keys.ts` の経路で Fedify の JSON-LD / RDF バンドルが
起動時に初期化されていた。`importJwk` を Fedify と同じ Web Crypto 実装
（RSA RS256 / Ed25519、Workers では Ed25519 の `alg` を削除）に置き換え、
起動時の Fedify 依存を外した。

| 条件 | startup active（6 回） | 中央値 | bundle |
| --- | --- | ---: | ---: |
| static Fedify import | 264.5 / 273.0 / 286.5ms | 273.0ms | 12,611,905 B |
| local Web Crypto `importJwk` | 111.0 / 147.7 / 114.7 / 103.8 / 103.4 / 124.8ms | 約 113ms | 12,613,738 B |

startup active は約 60% 減、bundle は約 1.8KB 増。auth 29 tests と
D1 round-trip budget 15 tests は通過。startup profile は
`.saqula/metrics/startup-static-fedify.cpuprofile` と
`.saqula/metrics/startup-local-jwk.cpuprofile` に保存した。

次の候補は `src/queue.ts` の `@fedify/cfworkers`、`src/routes/activitypub.ts` の
`@fedify/hono`。ただし Fedify 本体は AP / queue の実行時に必要なので、
起動時の初期化をどこまで遅らせられるかで判断する。ローカルの
`cf workers check` は active 約 113ms で、以前の 45ms とは条件が違うため
直接比較しない。

### P2 D1 Read Replication 評価

現状: `cf d1 get 5b39d863...` は `read_replication.mode = "disabled"`。
primary は APAC（NRT）。

- 有効化は `cf d1 edit <database-id> --read-replication-mode auto`。
  無効化は最大 24 時間かかる。
- **Sessions API（`env.DB.withSession()`）を使わないと全クエリが primary のまま**。
- replica は ENAM / WNAM / WEUR / EEUR / APAC / OC。primary と同一 region にも
  replica が作られる。
- 書き込みは常に primary。Sessions API は bookmark で sequential consistency を
  保証する。ローカル `cf dev` では `served_by_region` が undefined で検証できない。
- このアプリの primary は APAC で、主な利用者が日本なら同一 region の replica に
  なるため、latency 改善は限定的。認証は token + user + actor を 1 クエリで読むが、
  書き込み直後の read-after-write があるため、session / bookmark なしで replica に
  逃がすと不整合になる。
- 全 DB 呼び出しを `withSession` に通すには `orm` / `batch` / read model の API 変更が
  必要で、テストへの影響も大きい。Public beta の料金・制限も未確認。

**判断: 今は有効化しない。** まず `/api/meta` キャッシュの本番 rows_read を確認し、
APAC 以外の利用者が増えた段階で、公開読み取り（meta / timeline）だけを
`withSession("first-unconstrained")` にする実験を検討する。認証と書き込みは
primary / bookmark 必須のままにする。

## やらないこと（現時点）

- 複合 index の追加。EXPLAIN 上、duration 上位はすでに index を使っている。
- 読み取りレプリカの即時導入。まず count のキャッシュで足りるか確認する。
- Sharding。単一 DB の限界が実際に見えるまで不要。
- DataLoader 的な暗黙 batching。明示的な `batch()` の方がテストしやすい。

## リスク / 注意

- `waitUntil` の side effect は失敗してもログだけ。再試行は未実装。
- Query Budget の rowsRead はローカル D1 の meta に依存する。
- `chunk()` は 90 件超の実データでまだテストしていない。large page のテストが必要。
- D1 Insights の index recommendations は AI 設定が無効だと空になる。
- `/streaming` は修正済みだが、古い token のクライアント再接続は別途監視。
