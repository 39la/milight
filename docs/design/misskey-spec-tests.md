# Misskey 未実装仕様の spec test

最終更新: 2026-12-09

Misskey 本体の仕様と現在の実装の差分を、実行可能なテストとして残す。
目的は「未実装を忘れない」ことと、「実装された瞬間に検出する」こと。

参照する Misskey:

- commit: `8caa2c7dd0be82967715cc7414fc35744b8ff842`
- 主な参照先: `packages/backend/src/server/api/endpoints/`、
  `packages/backend/src/core/`、`packages/backend/src/const.ts`

## 書き方

未実装の契約は `it.fails` で書く。

```ts
it.fails("spec: notes/create creates a poll", async () => {
  const response = await call("notes/create", { text: "x", poll: { ... } }, token);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.createdNote.poll).toBeDefined();
});
```

- いまは assertion が失敗するので suite は緑。
- 実装して期待する挙動になると test が成功し、`it.fails` が
  「expected to fail but passed」で赤くなる。
- 赤くなったら `it.fails` を `it` に変え、この表の状態を更新する。

`it.fails` はセットアップエラーでも通るため、status と主要な応答だけに
絞り、1 test 1 契約を守る。`it.todo` / `it.skip` は使わない
（実装しても気づけないため）。

## 実行

```sh
bun run test:spec
```

`test/spec/**/*.test.ts` だけを実行する。通常の `bun run test` にも含まれる。
Mutation の `testFiles` からは除外する。

## 現在の spec

| 領域 | Misskey 側 | 現状 | spec test | marker |
| --- | --- | --- | --- | --- |
| `notes/create` `poll` | `endpoints/notes/create.ts` | 投票が作成されない | `notes-create.test.ts` | `it.fails` |
| `notes/create` `cw` 100 文字上限 | 同上 | 上限なし | 同上 | `it.fails` |
| `notes/create` 空の `cw` | 同上（minLength 1） | 空文字を許可 | 同上 | `it.fails` |
| `notes/create` `visibleUserIds` | 同上 | specified の宛先に反映されない | 同上 | `it.fails` |
| `notes/create` `fileIds` の uniqueItems | 同上 | 重複を許可 | 同上（schema） | `it.fails` |
| `notes/reactions` `type` | `endpoints/notes/reactions.ts` | 無視される | `notes-reactions.test.ts` | `it.fails` |
| `notes/reactions` `untilId` | 同上 | 無視される | 同上 | `it.fails` |

## 次の候補（未着手）

| 領域 | 現状 | 書く契約 |
| --- | --- | --- |
| `notes/create` `channelId` | 無視 | 未対応なら 400 |
| `notes/create` `localOnly` / `reactionAcceptance` / `noExtract*` | 無視 | 未対応なら 400 |
| `notes/create` `poll` の正常系 | 未対応 | 投票が作成される |
| `notes/reactions` `sinceId` / `sinceDate` / `untilDate` | 無視 | カーソルで絞る |
| `notes/children` の引用 | 子に含まない | Misskey 仕様と比較 |
| `users/relation` の `isRenoteMuted` など | 固定値 | 実データを反映 |
| `notes/state` のスレッドミュート | 常に false | ミュート状態を返す |
| `federation/instances` の icon / NodeInfo | 未取得 | 取得できる |
| `charts/user/notes` の `withFile` | 常に 0 | 実数を返す |
| `charts/user/following` の `dec` | 常に 0 | 実数を返す |
| `notes/polls/*` | 404 | 正常系が 200 |
| `drive/*` / `emoji` / `announcements` | 404 | 正常系が 200 |
| `clips` / `channels` / `flash` / `gallery` | 404 | 正常系が 200 |

## 実装完了時の手順

1. `it.fails` を `it` に変える。
2. この表の `現状` を ✅ にし、`marker` を `it` にする。
3. `bun run test:spec` と `bun run test` を通す。
4. 可能なら PBT で不変条件を追加する。

## 注意

- Misskey のテストコードは AGPL。コピーせず、`paramDef` と振る舞いだけを
  参考に自前で書く。
- 未対応フィールドを黙って無視しない。未実装なら 400 で拒否する契約を
  優先する（クライアントのデータ損失を防ぐ）。
- 仕様が変わったら Misskey の commit hash を更新し、この表を見直す。
