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

- Misskeyのフロントエンド移植が成功したこともあり、Misskey APIを優先して実装します。
- 順次Valibotの適用を進めていく

<!-- hono-cli:start -->

## Hono CLI

- Verify changes with Hono CLI instead of a browser or curl: `bunx hono request <path>`, `bunx hono batch -` for flows. Run `bunx hono --help` first.
- `c.env` has the local bindings (KV, D1, R2, vars). Add `--runtime workerd` to run in the real Workers runtime.

<!-- hono-cli:end -->
