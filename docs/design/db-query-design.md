# DB クエリ設計の見直し（提案）

最終更新: 2026-12-09

D1 は 1 クエリあたり平均 14.6ms、p99 25ms の往復コストがある。これまでの
改善でホットパスに `db.batch()` を入れてきたが、**「1 関数 = 1 クエリ」の
API が残っているため、新しいコードを自然に書くと往復が増える**。ここでは
`src/db` の設計を、クエリ回数が自然に減り、bulk が書きやすい形に組み直す
提案をまとめる。

## 現状

- `src/db/*.ts` は 25 ファイル、約 4,700 行。
- `orm(db)` の呼び出しは 157 箇所。
- `db.batch()` は 5 箇所だけ（`post-view-relations`, `account-stats`,
  `insertPostWithRelations`, `viewerStateForPosts`, `insertUserWithKeys`）。
- `findPostsByIds` が `reactions.ts` にある、`reactions.ts` が 471 行で
  favourites / announces / bookmarks / post 検索を混在させている、など
  境界が曖昧。
- `db/index.ts` は一部のモジュールだけ re-export しており、import 経路が
  2 通りある。
- `listPostTags` / `listFilesByPostIds` は batched loader 導入後に未使用。
- validation は「低頻度の insert だけ `drizzle-valibot`」という方針だが、
  関数ごとに `parseRow` を呼ぶものと呼ばないものが混在している。

## 問題

### P1. 合成すると往復が増える

```ts
const actor = await findActorById(db, id);
const user = await findUserById(db, user.id);
const counts = await loadMisskeyCounts(db, actor.id);
```

この形は読みやすいが、D1 では 3 往復になる。`Promise.all` にしても
**並列になるだけで往復数は減らない**。batch は明示的に書いた箇所だけ。

### P2. batched loader と単発 finder でマッピングが重複する

`post-view-relations.ts` は tags / reactions / files の行を独自に
Map へ変換している。元の `tags.ts` / `emoji-reactions.ts` / `files.ts` にも
同じ変換があり、片方だけ直すとズレる。

### P3. モジュール境界が曖昧

- `reactions.ts`: favourites / announces / bookmarks / `findPostsByIds` /
  `listAnnouncesByActors` / counts。大きすぎる。
- `relations.ts`: blocks / mutes。`follows.ts` と名前が紛らわしい。
- `emoji-reactions.ts` と `reactions.ts` の名前も紛らわしい。

### P4. validation の境界が中途半端

`insertNotification` は `parseRow` を使わず、`insertCredential` は使う。
HTTP 層も Valibot で検証しているため、どこが正なのか読み取りづらい。

### P5. `inArray` のパラメータ上限を扱っていない

D1 は 1 クエリの bound parameter に上限がある（目安 100）。現在の
`findActorsByIds` などは件数をそのまま `inArray` に入れるため、大量 ID で
失敗しうる。ページサイズが小さいうちは問題にならないが、bulk を進める前に
方針を決めるべき。

### P6. count 系が 1 関数 1 クエリ

`loadStats` は 7 個の count を `Promise.all` しており、7 往復。
`/api/meta` は頻度が低いが、同じ形が他にも増えやすい。

## 設計原則（提案）

1. **単一テーブルの操作と、画面・API 単位の read model を分ける。**
2. **read model は 1 回の `db.batch()` で必要なものを取る。**
3. **クエリ builder と実行を分け、builder を batch に渡せるようにする。**
4. **行 → Map / 配列の変換は純粋関数として共有する。**
5. **write は単一テーブルなら単発、複数テーブルなら `db.batch()`。**
6. **validation は境界を 1 つに決める。**
7. **`inArray` は必ず chunk する。**

## 提案する構造

```
src/db/
  client.ts            orm(), batch(), chunk()
  schema.ts
  tables/              単一テーブルの CRUD と query builder
    users.ts
    actors.ts
    posts.ts
    follows.ts
    favourites.ts
    announces.ts
    bookmarks.ts
    emoji-reactions.ts
    notifications.ts
    ...
  rows/                行 → Map / 配列の純粋関数
    actors.ts
    posts.ts
    reactions.ts
    files.ts
  read-models/         API / 画面単位の batched loader
    post-page.ts       （旧 post-view-relations）
    account-page.ts    （旧 account-stats）
    instance-stats.ts  （旧 loadStats）
    timeline.ts
    notifications.ts
  writes/
    post-create.ts
    registration.ts
    notifications.ts
```

`tables/` は「SQL の形」だけを持ち、`read-models/` が「1 リクエストで
何をまとめて取るか」を持つ。routes と domain は read-model を呼ぶ。

### client.ts

```ts
export function orm(db: D1Database): Database;

/** D1 の batch を型付きで扱う。1 件ならそのまま実行する。 */
export async function batch<T extends readonly Query[]>(
  db: D1Database,
  queries: T,
): Promise<{ [K in keyof T]: ResultOf<T[K]> }>;

/** bound parameter 上限に収まるよう分割する。 */
export function chunk<T>(values: T[], size = 90): T[][];
```

`batch()` は 2 件以上のときだけ `client.batch` を使い、1 件なら通常実行する。
D1 の batch は同一トランザクションで順次実行されるため、write のまとめにも
使える。

### query builder + mapper

```ts
// tables/actors.ts
export function actorsByIdQuery(ids: string[]) {
  return orm(db)....; // db は呼び出し側から渡す
}
export function groupActors(rows: ActorRecord[]): Map<string, ActorRecord> {
  return new Map(rows.map((row) => [row.id, row]));
}
```

実際には `orm` を引数に取る builder か、`Database` を受け取る関数にする。

```ts
export function selectActorsByIds(client: Database, ids: string[]) {
  return client.select().from(actors).where(inArray(actors.id, chunk(ids)[0]!));
}
```

chunk が必要な場合は read model 側で `chunk(ids).map(...)` して batch に
積む。ページサイズ 100 以下なら 1 チャンクで済む。

### read model の例

```ts
export async function loadPostPage(
  db: D1Database,
  input: {
    postIds: string[];
    actorIds: string[];
    parentIds: string[];
    renoteIds: string[];
    viewerActorId: string | null;
    viewerUserId: string | null;
  },
) {
  const client = orm(db);
  const [actors, posts, tags, reactions, files, counts, viewer] = await batch(db, [
    selectActorsByIds(client, input.actorIds),
    selectPostsByIds(client, input.postIds),
    selectPostTags(client, input.postIds),
    selectReactions(client, input.postIds),
    selectPostFiles(client, input.postIds),
    selectEngagement(client, input.postIds),
    selectViewerState(client, input),
  ]);
  return {
    actors: groupActors(actors),
    tags: groupTags(tags),
    reactions: summarizeReactionRows(reactions, input.viewerActorId),
    files: groupFiles(files),
    ...
  };
}
```

`post-view-relations.ts` が現在やっていることを、table 層の query builder と
純粋な mapper の合成に置き換える。これで単発 finder と batched loader が
同じ変換を共有できる。

## validation の境界

推奨は **HTTP 層で Valibot、db 層は型付き入力だけを信じる**。

- routes / API: 外部入力（JSON, query, form）を Valibot で検証。
- domain: 業務ルール（可視性、文字数、所有者）を検証。
- db: `New*` 型を受け取り、原則として再検証しない。
- 例外: migration / backfill / 管理スクリプトは `parseRow` を使ってよい。

`drizzle-valibot` を残す場合でも、`insertRow(table, schema, value)` と
`insertRows(...)` を用意し、関数ごとに `parseRow` を書かない。
「低頻度だけ検証する」という現在の方針は docs に明記し、hot path では
呼ばないことを統一する。

## inArray の chunk

```ts
export function inChunks<T>(values: T[], size = 90): T[][] { ... }
```

- 1 クエリの bound parameter は 100 未満に抑える。
- 100 件超は batch に複数 statement を積む（1 往復のまま）。
- それでも収まらない場合は複数 batch に分ける。
- 件数が増える read model は `chunk()` を必須にする。

## モジュール分割

| 現在 | 提案 |
| --- | --- |
| `reactions.ts` | `favourites.ts` / `announces.ts` / `bookmarks.ts` に分割 |
| `reactions.ts` の `findPostsByIds` | `posts.ts` へ移動 |
| `relations.ts` | `blocks.ts` / `mutes.ts` に分割、または `moderation.ts` に改名 |
| `emoji-reactions.ts` | そのまま（名前を `reactions/emoji.ts` にしてもよい） |
| `charts.ts` | 2 クエリを batch に |
| `passkeys.consumeChallenge` | `DELETE ... RETURNING` 1 回に |
| `db/index.ts` | 削除するか、全モジュールを re-export するか統一 |

## 移行ステップ

1. **掃除（低リスク）**
   - 未使用の `listPostTags` / `listFilesByPostIds` を削除
   - `findPostsByIds` を `posts.ts` へ移動
   - `db/index.ts` を削除し、import を直接参照に統一
   - `charts.ts` / `consumeChallenge` を 1 クエリ化
2. **batch / chunk の共通化**
   - `client.ts` に `batch()` / `chunk()` を追加
   - `loadStats` を 1 batch に
   - `loadAccountStats` / `post-view-relations` を新 helper に移行
3. **read model の分離**
   - `post-view-relations.ts` を `read-models/post-page.ts` に改名
   - `tags` / `reactions` / `files` の mapper を `rows/` に切り出す
4. **reactions の分割**
   - favourites / announces / bookmarks に分ける
   - 参照側は import を変えるだけ
5. **validation の統一**
   - HTTP 層 Valibot、db 層は型付き入力、を docs に明記
   - 残す場合は `insertRow` / `insertRows` に集約

各ステップで `scenario:local` と本番 30 iterations、`cf o11y` の
`d1_all` / CPU を見る。

## 進捗（2026-12-09）

優先順位 1 と 6 の一部を実施した。

- `src/db/client.ts` に `batch()` / `chunk()` を追加
- `src/db/instance-stats.ts` を追加し、`loadStats` の 7 往復を 1 batch に
- 未使用の `countPublicPosts` / `countReplies` / `countReactions` /
  `countAnnounces` を削除
- 未使用の `listPostTags` / `listFilesByPostIds` を削除
- `src/db/index.ts` を削除し、import を直接参照に統一

ローカル `/api/meta`（10 並列 3 秒）:

- before: 110.3 req/s、p99 134ms
- after: 139.0 req/s、p99 156ms

`/api/stats` は 202.5 req/s。往復が 7 → 1 になったことでスループットが改善した。

### 2026-12-09 追加実施（優先順位 2 の一部）

- `reactions.ts` を分割
  - `favourites.ts`
  - `announces.ts`
  - `bookmarks.ts`
  - `engagement.ts`（viewerState / listPostActors / PostEngagementCounts）
- `findPostsByIds` を `posts.ts` へ移動
- `PageIds` / `idConditions` を `pagination.ts` に集約し、
  `PostPageOptions` を `PageIds` の alias に
- mapper を共有
  - `selectPostTags` / `groupPostTags`
  - `selectReactions` / `summarizeReactionRows`
  - `selectPostFiles` / `groupPostFiles`
  - `post-view-relations.ts` はこれらを batch に積むだけに
- 未使用の `listPostTags` / `listFilesByPostIds` を削除

テスト 202 passed。ローカルの `scenario:local` は分割前と同等
（signup 15.5ms / post 11.5ms / timeline 13.6ms / renote 15.1ms）。
本番 3 iterations も分割前と同水準。

残り:

- `consumeChallenge` の `DELETE ... RETURNING` 化
- `charts.ts` の 2 クエリを batch 化

### 2026-12-09 追加実施（validation 境界）

- `New*` 型を Drizzle の `$inferInsert` から構築するように変更
  - `NewUser`, `NewPost`, `NewFollow`, `NewActivity`, `NewActorKey`,
    `NewChallenge` は `typeof table.$inferInsert`
  - camelCase の入力（`NewFile`, `NewReaction`, `NewCredential`）は
    `Omit<typeof table.$inferInsert, ...> & { ... }` で構築
- `src/db/validation.ts` と `drizzle-valibot` を削除
- DB 層の `parseRow` を全廃
  - 外部入力は HTTP 層の Valibot と domain のルールで検証
  - DB 層は型付き入力と DB 制約を信じる
- `upsertMarker` は insert + select を `.returning()` の 1 クエリに

### 2026-12-09 物理移動

提案していたディレクトリ構造に移動した。

```text
src/db/
  client.ts       orm(), batch(), chunk()
  pagination.ts   PageIds / idConditions
  schema.ts
  tables/         単一テーブルの CRUD と query builder
  rows/           行 → Map の純粋関数
  read-models/    API / 画面単位の batched loader
  writes/         複数テーブルにまたがる write
```

- `tables/`: users, actors, posts, follows, favourites, announces, bookmarks,
  emoji-reactions, files, tags, notifications, auth, passkeys, emojis, registry,
  markers, achievements, activities, instances, keys, key-pool, relations
- `rows/`: `groupPostTags`, `summarizeReactionRows`, `groupPostFiles`
- `read-models/`: `post-page`（旧 post-view-relations）, `account-page`,
  `instance-stats`, `charts`, `engagement`
- `writes/`: `post-create`（`insertPostWithRelations`）,
  `registration`（`insertUserWithKeys`）

これで「SQL の形」「行の変換」「1 リクエストの読み取り」「複数テーブルへの
書き込み」が分離された。テスト 202 passed、ローカル `scenario:local` と
本番 3 iterations は移動前と同水準。

残り:

- 既存 `client.batch` を `batch()` helper に統一（1 件なら通常実行）
- `chunk()` を `find*ByIds` / `select*` に適用
- `tables/relations.ts` を `moderation.ts` に改名、または blocks/mutes に分割
- `consumeChallenge` の `DELETE ... RETURNING` 化
- `charts.ts` の 2 クエリを batch 化

### 2026-12-09 batch / chunk の統一

- `batch()` は 1 クエリなら通常実行、2 件以上なら D1 batch に
- `batchRows()` を追加（クエリ配列 → 行配列の配列）
- `chunked()` を追加（値のチャンクごとに query builder を展開）
- 既存の `client.batch` をすべて `batch(db, ...)` に置換
- `chunk()` を以下に適用
  - `findActorsByIds` / `findUsersByIds` / `findPostsByIds` / `findFilesByIds`
  - `listAnnouncesByActors`
  - `listHomePosts`（following の数）
  - `listRepliesToActor`
  - `summarizeReactions`
  - `loadPostViewRelations`（postIds / actorIds / parentIds / renoteIds）
  - `viewerStateForPosts`

ローカル `scenario:local` は統一前と同水準（3 回目で signup 12.1ms /
post 9.2ms / timeline 12.0ms / renote 11.9ms）。

本番 15 iterations は signup 153ms / post 95〜108ms / timeline 107ms で、
以前の 30 iterations（127ms / 82ms / 80ms）より wall が高い。ただし同じ
時間帯の `d1_all` は avg 14.6ms → 16.8ms に上がっており、D1 側の条件も
変わっている。CPU も 2〜9ms の範囲で、単独の原因は特定できていない。

残り:

- `tables/relations.ts` を `moderation.ts` に改名、または blocks/mutes に分割
- `consumeChallenge` の `DELETE ... RETURNING` 化
- `charts.ts` の 2 クエリを batch 化
- `listDescendantTree` の frontier と tag trend の chunk

### 2026-12-09 D1 round-trip budget tests

N+1 をレビューで見つけるのではなく、テストで検出できるようにした。
「query budget」ではなく、D1 の往復回数を見ているので round-trip budget と呼ぶ。

- `test/helpers/db-metrics.ts`
  - D1 binding を Proxy で包み、`prepare` / `batch` を計測
  - `requests`（D1 往復、batch は 1）
  - `statements`（batch 内の SQL 数）
  - `durationMs` / `rowsRead` / `rowsWritten`
  - SQL ごとの実行回数
- `test/db/d1-budget.test.ts`（15 tests）
  - `/api/meta` は 1 batch 以内、2 回目は 0 requests（stats cache）
  - timeline は投稿数 5 と 30 で `requests` が増えない（N+1 ガード）
  - `/api/notes/show` は 3 requests 以内
  - `/api/i` は 4 requests 以内
  - `/api/users/show` は 3 requests 以内
  - `/api/notes/create` は 5 requests 以内
  - `/api/notes/favorites/create` は 6 requests 以内
  - `/api/i/notifications` は通知 2 件と 20 件で `requests` が増えない
  - `/api/notes/children` は返信 2 件と 20 件で `requests` が増えない
  - `/api/users/followers` はフォロワー 2 人と 20 人で `requests` が増えない
  - `/api/notes/reactions` はリアクション 2 件と 20 件で `requests` が増えない
  - Mastodon `/api/v1/statuses/:id/context` は返信 2 件と 20 件で `requests` が増えない
  - Mastodon `/api/v1/timelines/home` は boost 2 件と 20 件で `requests` が増えない
  - Mastodon `/api/v1/instance` の 2 回目は 0 requests
  - `/api/users/notes` は renote 数が増えても 6 requests 以内

D1 round-trip budget は 15 tests passed。

**Mastodon home timeline の N+1 を修正**:

`presentAnnounceEntry` を boost ごとに呼んでいたため、boost 数に比例して
D1 往復が増えていた。既存の `presentAnnounceEntries`（batch 版）に置き換え、
2 件と 20 件で requests が 12 のままになった。

### 2026-12-09 D1 Insights / EXPLAIN / version 比較

**D1 round-trip budget に Rows Read を追加**:

- `/api/meta`: 1 request / 5 rows
- `/api/notes/show`: 2 requests / 1 row
- timeline（5 投稿）: 6 requests / 34 rows
- timeline（30 投稿）: rowsRead <= 200

**`cf d1 insights queries`（7 日）**:

rows_read 上位はすべて `count(*)` だった。

| 実行数 | rows_read | クエリ |
| ---: | ---: | --- |
| 989 | 35,962 | public posts count |
| 709 | 24,565 | local posts count |
| 549 | 16,575 | users count |
| 166 | 4,960 | replies count |
| 823 | 1,532 | announces count |

duration 上位は認証 join（tokens + users + actors）で、1697 回・685ms。
avg 0.404ms。rows_read は 5088 で、1 回あたり約 3 行。

`cf d1 insights recommendations` は空。アカウントの AI Insights 設定が
無効か、推奨が出るほどのクエリパターンがない。

**EXPLAIN QUERY PLAN（ローカル）**:

| クエリ | プラン |
| --- | --- |
| public posts count | `SEARCH posts USING INDEX idx_posts_public_published` |
| local posts count | `SCAN posts USING INDEX idx_posts_public_published` |
| users count | `SCAN users USING COVERING INDEX users_username_unique` |
| auth join | `tokens_token_hash_unique` → `users_..._1` |
| home posts | `MULTI-INDEX OR` + `USE TEMP B-TREE FOR ORDER BY` |
| announces by actors | unique index + `USE TEMP B-TREE FOR ORDER BY` |

**結論**: duration 上位のクエリはすでに unique / partial index を使っている。
不足している複合 index は見当たらない。rows_read の主因は `count(*)` の
全行走査で、インデックス追加ではなく **カウントのキャッシュ / 非正規化** が
正しい対処。特に `/api/meta` はクライアントが頻繁に呼ぶ。

**version 固定の比較**:

`d1_all` / `d1_batch` を `cloudflare.script_version.id` で集計。

| 指標 | 5a0b4e5d | 1311af9a |
| --- | ---: | ---: |
| scenario iterations | 30 | 33 |
| d1_all / iteration | 36.5 | 37.9 |
| d1_batch / iteration | 6.0 | 5.12 |
| d1_run / iteration | 5.2 | 5.1 |
| D1 avg duration | 17.6ms | 19.9ms |

クエリ数はほぼ横ばい、batch は約 15% 減。wall time の悪化は D1 の
avg duration 上昇（+13%）と整合しており、N+1 の増加ではない。

## 期待できる効果

- `loadStats`: 7 往復 → 1。
- 新しい read model を書くときに、自然と 1 batch になる。
- mapper の二重実装が消え、`post-view-relations` と単発 finder のズレがなくなる。
- `inArray` の上限を意識せずに bulk を書ける。
- モジュール名と責務が一致し、`reactions.ts` の 471 行が解消する。

## やらないこと

- DataLoader のような暗黙の microtask batching。Workers では挙動が
  読みづらく、テストもしにくい。明示的な `batch()` の方が安全。
- 何でも repository クラスに包むこと。SQL の形が見えなくなる。
- 単発クエリまで常に `batch()` にすること。1 件なら通常実行の方が軽い。
- 巨大な `db/index.ts` barrel。循環依存と import の曖昧さを招く。

## 優先順位

1. `batch()` / `chunk()` の共通化と `loadStats` の 1 batch 化
2. `post-view-relations` の mapper 共有（重複削除）
3. `reactions.ts` の分割と `findPostsByIds` の移動
4. validation 境界の文書化と `insertRow` 集約
5. `consumeChallenge` / `charts` の 1 クエリ化
