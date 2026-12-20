# AGENTS.md

- 後方互換性・互換Path・shimの維持をしないでください。このコードベースはproductionではありませんし、私以外が使うことを想定していません。
  - 技術的負債を溜める段階にはいませんから、やめてください。
  - 特にTSのAPI / パスや、SQLのスキーマなどです。

- routes/admin.tsを触らないでください。
- CLIも作らないでください。
  - 管理用APIエンドポイント / CLI / ダッシュボードなどは現時点で作成しないでください。あとから体系的に必要なもののみを作成する予定です。
- 現状のui以上のものは作成しないでください。Web UIは別パッケージとして開発する予定です。
- 勢いに任せてエンドポイントにスタブを作らないでください。エンドポイントの実装状況把握を難しくし、却って保守を難しくします。
  - 完全なモックのみのスタブは必ず実装してはいけません。
  - 部分実装、未対応なオプションがある場合はそれを明記し、該当部分にTODOを記載するべきです。
    - 部分実装は明示的に求められていない限りはやるべきではありません。
    - 求められている場合にも、極めて実装が難しいなどの事情がない限りはやるべきではありません。
- 不完全な実装・モック・プレースホルダーをもってそのエンドポイントや機能を「実装済み」とするのは実装状況の把握を難しくするため、やめてください。

- ここはインスタンス運用repoではありません。一般化された運用スクリプト以外を一切含めないでください。
  - そのため、例としてmigrationなどはgitignoreされています。
  - `saqu.la`, `saqula.workers.dev`などがgitに含まれているのは望ましくない状態です。
- `/.saqula`はあくまでglobalignoreされている空間です。これ前提のスクリプトを書かないでください。

## スタック

- Misskeyのフロントエンド移植が成功したこともあり、Misskey APIを優先して実装します。
- Valibot + Drizzleとhono/standard-validatorの適用を積極的に進める
- Hono Ecosystem（Middleware）の積極的な使用
- Hono CLIを積極的に使用
- cloudflareの操作ではcf CLI（wranglerでない）を使用

<!-- hono-cli:start -->

## Hono CLI

- Verify changes with Hono CLI instead of a browser or curl: `bunx hono request <path>`, `bunx hono batch -` for flows. Run `bunx hono --help` first.
- `c.env` has the local bindings (KV, D1, R2, vars). Add `--runtime workerd` to run in the real Workers runtime.

<!-- hono-cli:end -->

## 検証ラボ

- 上流 Misskey と連合できるローカル検証環境が `lab/` にある。自動テスト専用ではなく、実装確認・エラー応答の観察・細かい挙動の比較に自由に使う。
- 起動、アカウント、トークンの取得方法、curl 例、ログ・DB の覗き方、リセット手順は `lab/README.md` を参照。
- 基本手順: `bun run lab:up` → `bun run lab:migrate` → `bun run dev:lab` → `bun run lab:bootstrap`。
- `https://sink.test` で送受信の記録とエラー応答の差し替えができる。連合 E2E は `bun run test:lab`（opt-in、ラボ起動中のみ）。

## ライセンス

- リポジトリ全体はAGPL-3.0-or-later
- 新規ファイルには`SPDX-License-Identifier: AGPL-3.0-or-later`

## エラーハンドリング

## 型設計

## テスト

- vitest + Honoのベストプラクティスに従う
  - カバレッジもVitest Coverage
  - 統合テストとe2eを重視
- PlaywrightやcfによるE2E
- PBT: fast-check
- Fuzzing: Jazzer.js
- Mutation: StrykerJS, mizchi/Mutator

## 計測

- 単純関数→Hono CLIによるベンチマーク, batch
- cloudflare
  - cf CLIデバッグ環境
  - workers公式のLogs, Trace, MetricsなどのObservability機能
  - `cf workers versions profile`によるCPU / Heapプロファイル
- Vitest Bench
- k6検討
- ランタイムCPU / Heap Profiling
