# 類似実装・先行事例の調査

| 項目 | 内容 |
|---|---|
| ステータス | Draft v0.1 |
| 更新日 | 2026-12-07 |
| 対象 | ActivityPub サーバーの縮小実装、Cloudflare Workers / FaaS 向け実装 |
| 目的 | 設計判断の妥当性確認と、再利用できる知見の抽出 |

> 調査時点の情報。GitHub の star 数などは API レート制限のため一部省略し、設計上の位置づけを重視している。
> ライセンスは各リポジトリの `LICENSE` を確認した。コードを流用する場合は必ず再確認すること。

---

## 1. 結論

1. **Fedify + Hono + 単一 Worker という構成は妥当**。Kopje は「1 Worker + 1 Durable Object」で 1〜10 人向けの Mastodon 互換サーバーを実運用しており、単一 Worker 構成の現実性を裏付けている。
2. **ただし Cloudflare 無料枠での本番連合は楽観できない**。Kopje は Workers Paid を必須と明記し、Wildebeest / SiliconBeest / cf-activitypub も実質的に有料前提の機能群を持つ。無料枠は「開発・小規模検証」、本番は **Workers Paid $5/月** を現実的な基準に置くべき。
3. **D1 を主ストア、DO をストリーミング / レート制限に限定する現在案は維持**。Kopje の「単一 DO SQLite」は魅力的だが、Mastodon API の読み取り中心ワークロードと Fedify の D1 KV を考えると、MVP で全面採用する理由は薄い。書き込みが D1 の 70% を超えた時点で再検討する。
4. **Fedify の KV に Workers KV を使わない**。SiliconBeest は KV ベースの Fedify ストアを使っており、無料枠 1,000 writes/日との衝突が構造的に避けられない。`WorkersD1KvStore`（2.5 系）の vendor か 2.5.0-dev の pin を継続する。
5. **配信キューは「1 配信 1 メッセージ」ではなく「ドアベル + DB スキャン」**。Kopje の方式が Queues の operations を節約し、再試行・DLQ・バッチ送信と相性がよい。本プロジェクトの `deliveries` テーブル + Queue + Cron フォールバックにそのまま取り込める。
6. **API は Mastodon 優先、Misskey は AP 拡張 + サブセット**。Hollo は Mastodon API だけで単独ユーザー向けとして成立している。SiliconBeest は Misskey の全 API ではなく `EmojiReact` / `_misskey_content` / `_misskey_quote` など AP レイヤの拡張で相互運用しており、本プロジェクトの「AP 正規 + 互換ファサード」方針と一致する。
7. **メディアは R2 + クライアント側縮小を維持**。Kopje は Cloudflare Images を前提とし、Images プラン（無料枠 5,000 transforms/月）を要求する。無料枠優先の本プロジェクトでは、Images 依存を避ける判断が妥当。
8. **運用面は Kopje が最も参考になる**。セットアップウィザード、管理 CLI、日次暗号化バックアップ、DO マイグレーションのゲート、Access による管理画面保護、ログの秘匿化など、単独運営に必要な部品が揃っている。

---

## 2. 比較表

| 実装 | 位置づけ | スタック | 主ストア | API | Cloudflare 無料枠 | ライセンス | 本プロジェクトへの参考度 |
|---|---|---|---|---|---|---|---|
| **Hollo** | 単独ユーザー向け headless microblog | Fedify 2.4.6 + Hono + PostgreSQL + Drizzle / Node・Docker | PostgreSQL | Mastodon API、引用、絵文字リアクション | 対象外（Workers 非対応） | AGPL-3.0 | ◎ 機能範囲・Fedify 利用法 |
| **Kopje** | 1〜10 人向け Mastodon 互換 | Hono + 独自連合実装 / 1 Worker + 1 SQLite DO | DO SQLite | Mastodon v5 API | **Paid 必須**、Images プラン必要 | Apache-2.0 | ◎ 単一 Worker・運用・キュー |
| **Wildebeest** | Cloudflare 公式デモ（アーカイブ済み） | Workers + Pages + D1 + Queues + DO + Images + Access | D1 | Mastodon 互換 | 実質有料前提 | Apache-2.0 | ○ 全体構成・歴史的教訓 |
| **SiliconBeest** | フル機能 Mastodon 互換 | Fedify 2.3.3 + Hono + Vue / 3 Workers | D1 + KV | Mastodon 全般 + Misskey 拡張 | 実質有料前提 | AGPL-3.0 | ○ API 網羅・Misskey 相互運用 |
| **cf-activitypub** | 高機能 Mastodon 互換 | Next.js 16 + vinext / Workers | D1 + KV | Mastodon API | 実質有料前提（AI/Vectorize 等） | MIT | ○ DO ストリーミング・API 実装 |
| **Minidon** | 最小 ActivityPub | Hono 3 + Workers + D1 | D1 | なし（Web UI のみ） | 無料枠で動作可能 | MIT | ◎ Phase 0 の最小形 |
| **Fedify microblog** | Fedify 教材 | Fedify 1.x + Hono + SQLite / Node | SQLite | なし | 対象外 | MIT | ○ Fedify の基本パターン |
| **log-lu** | 極小 Mastodon 互換 | Hono + Workers | 不明 | Mastodon 一部 | 不明 | 不明 | △ 実装の薄さの参考 |
| **ActivityPub-Relay** | AP リレー | Workers | 不明 | リレー | 不明 | 不明 | △ リレー対応時 |
| **cfbbs** | AP 対応掲示板 | Workers | 不明 | AP | 不明 | 不明 | △ 非マイクロブログの例 |
| **shaanpub** | 静的 AP プロフィール | Cloudflare Pages | 静的 | 読み取りのみ | 無料 | 不明 | △ 静的 Actor 配信 |
| **fedi-any-page** | AP ライブラリ集 | JS/TS Workers | 任意 | AP | 無料 | 不明 | △ 静的サイトの AP 化 |
| **mycroblog/my** | 単独〜小規模 AP | Go + SQLite/PostgreSQL | SQLite/PostgreSQL | Mastodon 一部 | 対象外（scale-to-zero コンテナ） | 不明 | ○ 単独運営の機能取舍 |

---

## 3. 個別レビュー

### 3.1 Fedify 系

#### Hollo

- **概要**: 「個人用 Mastodon の最小版」を掲げる headless な単独ユーザー向け microblog。Web UI を持たず、Mastodon 互換 API で既存クライアントから使う。
- **スタック**: Fedify 2.4.6（`@fedify/fedify`, `@fedify/hono`, `@fedify/postgres`, `@fedify/backfill`, `@fedify/interaction-controls` など）、Hono 4.13、PostgreSQL、Drizzle。Node.js / Docker / Railway での配備が案内されており、Cloudflare Workers 用の `wrangler` 設定は持たない。
- **機能**: Mastodon API、引用投稿、Misskey 風の絵文字リアクション、検索、バックフィル、モデレーション。単独ユーザーでも「連合先から見て一人前のインスタンス」になることを重視している。
- **学べること**:
  - 単独運営でも Mastodon API だけでプロダクトとして成立する。Misskey API は差別化要素であり、MVP の必須条件ではない。
  - Fedify の機能をフルに使うと依存パッケージが増える。Cloudflare では CPU とバンドルサイズに直結するため、`@fedify/backfill` や `interaction-controls` の採用は Phase 2 以降に送る。
  - 引用・リアクションを AP の拡張として扱う設計は、本プロジェクトの「AP 正規 + ファサード」に一致する。
- **注意**: AGPL-3.0。コードを参照するのはよいが、コピーすると本プロジェクトのライセンス選択に影響する。PostgreSQL 前提のクエリは D1 にそのまま移せない。

#### Fedify microblog

- **概要**: Fedify 公式の教材用 microblog。1 アカウント、follow / unfollow、投稿、followers / following の表示。
- **スタック**: Fedify 1.0.2、Hono 4.5、better-sqlite3、Node.js。
- **学べること**: Fedify の dispatcher、Actor、Inbox / Outbox、WebFinger の最小構成。Phase 0 の写経元として有用。
- **注意**: 明示的に「教育用、セキュリティ未検証」とされている。認証・削除・編集・like / boost / reply・検索がない。Fedify 1.x なので 2.x の API に読み替える必要がある。

### 3.2 Cloudflare ネイティブ

#### Kopje

- **概要**: 1 人〜約 10 人のローカルアカウント向け Mastodon 互換サーバー。**1 つの Worker と 1 つの SQLite バックエンド Durable Object（`Store`）**で動く。Wildebeest の精神的後継。
- **スタック**: Hono、独自の ActivityPub / HTTP Signature 実装（Fedify 非依存）、Queues、R2、Cloudflare Images、Zero Trust Access、Rate Limiting binding、Cron、Static Assets。
- **ストレージ**: D1 も KV も使わない。すべてのアプリケーションデータを単一の DO SQLite に置く。マイグレーションは DO 自身が起動時に適用し、未適用の間はリクエストを拒否する。
- **無料枠**: README / setup で **Workers Paid 必須**と明記。Free の 10 ms CPU / 50 subrequests では、連合リクエストの署名検証・日次バックアップ・メディア処理が収まらない。`wrangler.jsonc` で `limits.cpu_ms = 60000` を設定しており、これは Paid でしか使えない。加えて Cloudflare Images のプラン（無料枠 5,000 transforms/月）を要求する。
- **キュー**: 配信ごとに 1 メッセージではなく、**ドアベル**を 1 通送り、consumer が DB の未配送分をスキャンして最大 16 POST / ラウンドで送る。`max_concurrency = 4`、`max_batch_timeout = 1s`、`max_retries = 100`、DLQ 付き。Queue の operations を節約しつつ、再試行と滞留を DB で管理する。
- **運用**: `/setup` ウィザード、`kopje-admin` CLI、日次暗号化バックアップ、Access による `/admin` と `/oauth/authorize` の保護、ログの秘匿化（`invocation_logs` 無効、クエリ文字列の redact）、ドメイン変更不可の警告。
- **学べること**:
  - 単一 Worker + 単一 DO で、Mastodon クライアントが使えるサーバーを実運用できる。
  - ただしその代償として **Paid 前提**、単一 DO への書き込み直列化、独自連合実装の保守コストがある。
  - キュー設計、DLQ、マイグレーションのゲート、バックアップ、CLI は本プロジェクトにそのまま取り込める。
  - `global_fetch_strictly_public` で SSRF を避ける、`keep_vars` でダッシュボード設定を保持する、といった Workers 固有の運用ノウハウが豊富。
- **注意**: Fedify を使っていないため、AP の実装パターンは参考にできるが、コードは流用できない（Apache-2.0 なのでライセンス上は可能だが、設計思想が異なる）。単一 DO は本プロジェクトの読み取り中心ワークロードには合わない可能性が高い。

#### Wildebeest

- **概要**: Cloudflare 公式の ActivityPub / Mastodon 互換サーバー。Workers、Pages、D1、Queues、DO、Cloudflare Images、Access を組み合わせる。現在はアーカイブ済み。
- **学べること**:
  - Cloudflare の各プロダクトを AP サーバーにどう割り当てるかの原典。D1 にアプリデータ、Queues に配信、DO にストリーミング、Images にメディア変換、Access に管理画面。
  - 「フル Mastodon 互換」を目指すと、D1 のクエリ数・書き込み・CPU がすぐ厳しくなる。結果として有料前提の構成になった。
  - アーカイブされた事実は、Cloudflare の無料枠だけでフル機能サーバーを維持する難しさの証拠でもある。
- **注意**: 2023 年頃の設計であり、Fedify 2.x の D1 KV や現在の Queues / DO の制限を反映していない。そのまま使わず、部品単位で参照する。

#### SiliconBeest

- **概要**: Cloudflare 上で「フル Mastodon API + Fediverse」を目指すフル機能実装。Fedify 2.3.3 と Hono、Vue 3 の Web UI。
- **スタック**: 3 Workers（API、Queue consumer、Email sender）、D1、R2、KV、Queues、DO。OAuth 2.0 + PKCE、TOTP、WebAuthn、Web Push、管理 API、Vue フロントエンド。
- **連合**: HTTP Signatures、RFC 9421 double-knock、Linked Data Signatures、FEP-8b32、FEP-8fcf、FEP-67ff、FEP-e232。Misskey 拡張として `EmojiReact`、`_misskey_content`、`_misskey_quote` を実装。
- **学べること**:
  - Mastodon API の全機能を実装すると 100+ エンドポイント、680+ テストになる。P0 を絞る本プロジェクトの判断は正しい。
  - Misskey の全 API を実装せず、AP レイヤの拡張で相互運用するアプローチが有効。本プロジェクトの Misskey ファサードは「全 438 エンドポイント」ではなく、P0/P1 のサブセットに留めるべき。
  - Queue consumer を別 Worker に分ける構成は、CPU と失敗隔離の面で参考になる。ただし MVP では 1 Worker + `queue()` ハンドラで十分。
  - **Cloudflare Bot Fight Mode が連合を壊す**という警告。WAF の除外設定は必須。
- **注意**: Fedify の KV ストアに Workers KV を使っており、無料枠 1,000 writes/日と衝突する。本プロジェクトでは D1 KV を使う。AGPL-3.0。

#### cf-activitypub

- **概要**: Cloudflare Workers + D1 + KV + R2 + Queues + DO で動く Mastodon 互換サーバー。Next.js 16 を vinext で Workers に載せている。
- **機能**: Mastodon API、Web Push、WebRTC シグナリング、Workers AI による alt text、Vectorize によるモデレーション、アカウント期限切れ、管理 API。
- **学べること**:
  - `TimelineStreamDO` のように、DO をストリーミング専用に切る構成は本プロジェクトと同じ。DO をアプリデータの主ストアにしない方が、読み取り中心の API と相性がよい。
  - D1 のスキーマ、Mastodon API の実装、OpenAPI 生成など、実装の網羅性が高い。
  - AI / Vectorize / WebRTC は無料枠から遠い。機能を足すほど Workers AI や外部 SaaS に依存する好例。
- **注意**: Next.js + vinext は本プロジェクトの Hono 構成より重い。MIT なので参照しやすいが、フレームワークごと持ってくる必要はない。

#### Minidon

- **概要**: 「Cloudflare Workers と D1 による ActivityPub の最小実装」。1 Actor、WebFinger、フォロワーへの新着通知、Basic 認証付きの投稿 Web UI。
- **スタック**: Hono 3.0.0-rc.10、Workers、D1、静的 Assets。2023 年製。
- **学べること**:
  - Phase 0 の最小形。Actor、WebFinger、Inbox、Outbox、署名、D1 スキーマの「動く最小」を確認できる。
  - 1 Actor でも WebFinger で発見され、フォロワーに投稿が届くことを実証している。
- **注意**: 1 Actor 固定、削除・編集・like / boost / reply・メディア・Queue なし。Hono 3 RC なので API は現行と異なる。MIT。

#### 小規模・実験系

| リポジトリ | 内容 | 参考になる点 |
|---|---|---|
| `willin/log-lu` | Hono 製の小さな Mastodon 互換 AP サーバー | 実装の薄さ。README がほぼないため設計の参考にはなりにくい。 |
| `mattyatea/ActivityPub-Relay` | Workers 上の AP リレー | リレーを P2 で検討する際の構成。 |
| `lukelzlz/cfbbs` | Workers ネイティブの AP 対応掲示板 | マイクロブログ以外の AP データモデル。 |
| `shaanvision/shaanpub` | Cloudflare Pages 上の静的読み取り専用 AP プロフィール | Actor / WebFinger / NodeInfo を静的配信する発想。Inbox は持たない。 |
| `csjewell/fedi-any-page` | JS/TS Workers 向け AP ライブラリ集 | 静的サイトを AP 化する際の部品。 |
| `divinevideo/divine-activity-pub` | Nostr → ActivityPub ゲートウェイ | ブリッジは本プロジェクトの範囲外だが、AP の変換層の例。 |

### 3.3 Cloudflare 以外の参照

| 実装 | 言語 / ストレージ | 参考になる点 |
|---|---|---|
| **GoToSocial** | Go / SQLite・PostgreSQL | 軽量 AP サーバーの代表格。Mastodon API のサブセット実装、単独〜小規模の運用。 |
| **Snac** | C / SQLite | 極小の AP サーバー。依存を減らす設計。 |
| **microblog.pub** | Python / SQLite | 単独ユーザー向け。Hollo の思想的祖先。 |
| **Mitra** | Rust / PostgreSQL | FEP の積極実装、暗号通貨・引っ越しなど。機能の取舍の参考。 |
| **Takahē** | Python / PostgreSQL | 複数ドメイン・モデレーション。管理機能の参考。 |
| **Wafrn** | TypeScript / PostgreSQL | Bluesky とのブリッジ。クロスプロトコルの参考。 |
| **mycroblog/my** | Go / SQLite・PostgreSQL | scale-to-zero コンテナ。単独運営の機能セット。 |

これらは Cloudflare 固有の制約を持たないが、「単独運営で何を削るか」の判断材料になる。特に GoToSocial と Snac は、Mastodon 互換 API をどこまで実装するかの現実的な線を示している。

---

## 4. 設計への示唆

### 4.1 ストレージ: D1 か、単一 DO SQLite か

| 観点 | D1 | 単一 DO SQLite（Kopje 方式） |
|---|---|---|
| 一貫性 | 読み取りは強い一貫性、書き込みは `batch()` で原子的 | 単一 DO 内で完全なトランザクション |
| 向くワークロード | 読み取り中心、JOIN、FTS、集計 | 書き込み中心、小さな状態、直列化してよい処理 |
| 無料枠 | 5M rows read/日、100k rows written/日、500 MB/DB | 100k requests/日、5M rows read/日、100k rows written/日、5 GB |
| スケール | クエリ並列、D1 側で分散 | 単一 DO に直列化。複数 DO に分割すると整合性設計が必要 |
| Fedify KV | `WorkersD1KvStore` で同一ストアに置ける | 独自 KV 実装が必要（Kopje は Fedify 非依存） |
| トランザクション | インタラクティブ・トランザクションなし。`batch()` のみ | SQLite のトランザクションが使える |
| クエリ数制限 | 50 queries / invocation | 目立った制限はないが、DO の CPU / ストレージ制限あり |
| 運用 | `wrangler d1 export`、Time Travel、マイグレーション | DO 内マイグレーション、バックアップは自前 |
| 障害時の影響 | D1 障害で全体停止 | 単一 DO 障害で全体停止 |

**判断**: MVP は **D1 を主ストア**とする。

- 本プロジェクトの API は Mastodon / Misskey のタイムライン、通知、検索が中心で、**読み取りが圧倒的に多い**。fanout-on-read と組み合わせると D1 の書き込みは抑えられる。
- Fedify の KV を D1 に同居させると、鍵・カウンタ・CAS も同じバックアップ / マイグレーション体系に収まる。
- DO を主ストアにすると、Mastodon API の全リクエストが単一 DO に直列化され、読み取り性能と障害隔離の両面で不利。
- Kopje が単一 DO を選べたのは、**Fedify を使わず、1〜10 人・書き込み中心の独自実装**に振り切っているから。本プロジェクトの前提とは異なる。

**再検討トリガー**:

- D1 の書き込みが無料枠の 70% を超える、または `batch()` の競合で 5xx が出る。
- Fedify の D1 KV の CAS 競合が無視できない。
- 1 インスタンスあたりのローカルユーザーが 10 人を超え、タイムラインの JOIN が D1 の 50 queries / invocation に収まらない。

この場合の移行先は「全部を DO に移す」ではなく、**ホットなカウンタ / セッション / レート制限だけ DO に逃がす**か、**DO SQLite をユーザー単位にシャードする**方向が現実的。リポジトリ層を切っておき、D1 依存を局所化する。

### 4.2 Fedify KV

- **Workers KV は使わない**。無料枠 1,000 writes/日、結果整合、CAS なし。連合の鍵・フォロワー・配送状態を置くとすぐ破綻する。SiliconBeest の KV 依存は、無料枠で運用する場合のアンチパターンとして扱う。
- **`WorkersD1KvStore`（Fedify 2.5 系）を vendor する**か、`2.5.0-dev` を pin する。2.4.6 安定版には存在しない。
- D1 KV のテーブルはアプリ用テーブルと分け、マイグレーションとバックアップを共通化する。KV の書き込みも D1 の 100k rows/日に含まれるため、キー設計は「1 アクター 1 行」のように粗くする。
- Fedify のバージョンアップで KV インターフェースが変わる可能性がある。`vendor/fedify-d1-kv` のように隔離し、回帰テストを置く。

### 4.3 配信キュー

Kopje の「ドアベル + DB スキャン」を採用する。

```
投稿 / Accept / Announce
  → deliveries テーブルに宛先を INSERT（状態 = pending）
  → Queue に「配送トリガー」を 1 通だけ送る（重複可）
  → consumer: pending を最大 N 件取り、共有 Inbox 単位でまとめて POST
  → 成功: sent、失敗: attempts++ / next_attempt_at を更新
  → 100 回失敗 or 4xx: DLQ / failed
Cron: 5 分ごとに期限切れ pending を再キュー（Queue 障害時のフォールバック）
```

- Queue のメッセージは「宛先ごと」ではなく「ラウンド」単位。共有 Inbox への集約と合わせて、無料枠 10,000 ops/日を守る。
- `max_concurrency` は 4 程度、`max_batch_timeout` は 1 秒、DLQ を設定する。Kopje の設定値を初期値にする。
- `deliveries` は D1 に置く。Queue の 24 時間保持を超えても Cron で再送できる。
- 署名は送信時に付ける。共有 Inbox へは 1 リクエストで複数宛先分を運べるが、宛先ごとの署名が必要な場合はバッチを分ける。

### 4.4 CPU 10 ms 問題

- Kopje は Free の 10 ms / 50 subrequests では足りないと明言している。Fedify の受信処理は JSON-LD 展開 + 署名検証 + D1 書き込みで、10 ms に収まる可能性は低い。
- **Phase 0 でベンチマークを取る**。`inbox` の p95 CPU が 8 ms を超えたら Paid に移行する。設計は Free を前提に保ちつつ、`limits.cpu_ms` は Paid 移行時に設定する。
- 削減策:
  - 受信時の JSON-LD を必要最小限のプロパティに絞る。`@context` の完全展開を避ける。
  - リモート Actor / 公開鍵を D1 にキャッシュし、毎回の fetch を避ける。
  - 重い処理（メディア取得、HTML サニタイズ、通知生成）は Queue に逃がす。
  - D1 への書き込みは `batch()` にまとめる。
  - `waitUntil` を過信せず、レスポンス後に落ちても再執行できる設計にする。
- 50 subrequests 制限も、署名検証のための鍵取得で消費する。鍵キャッシュを必須にする。

### 4.5 メディア

- **Cloudflare Images は使わない**。Kopje は Images プランを前提にしており、無料枠でも 5,000 transforms/月の範囲で使うが、本プロジェクトは R2 のみで完結させる。
- 画像の縮小はクライアント側で行い、サーバーは MIME / マジックバイト / サイズだけ検証する。動画は保存のみ。
- R2 の公開 / 非公開プレフィックスを分ける。DM のメディアを公開バケットに置かない。
- リモートメディアは保持期間を決め、Cron で GC する。ホットリンクを避ける場合は R2 にキャッシュするが、無料枠 10 GB を意識する。

### 4.6 API スコープ

- **Mastodon API を P0 の中心**にする。Hollo が単独ユーザーで成立している事実が根拠。Tusky / Elk / Ivory / Mona などの実クライアントで契約テストを置く。
- **Misskey API は P0/P1 のサブセット**。全 438 エンドポイントは実装しない。`notes/create`、タイムライン、リアクション、通知、Drive 基本に絞る。
- Misskey の相互運用は、API よりも **AP の拡張**で先に成立させる:
  - `EmojiReact`（リアクション）
  - `_misskey_content`（Misskey 形式の本文）
  - `_misskey_quote` / FEP-e232 `quoteUri`（引用）
- 未実装エンドポイントは 404 ではなく 501 を返し、クライアント側のフォールバックを促す。Mastodon のエラー形式（`error`, `error_description`）は守る。

### 4.7 ストリーミング

- DO はストリーミング専用に切る。cf-activitypub の `TimelineStreamDO`、SiliconBeest の `StreamingDO` と同じ役割。
- WebSocket Hibernation を使い、接続時間ではなくメッセージ数 / リクエスト数で課金されるようにする。無料枠 13,000 GB-s/日を守る。
- タイムラインの更新は、Queue / Cron から DO に「更新あり」を通知し、DO が購読者に配る。DO に全投稿を保存しない。
- SSE は P2。まず WebSocket。

### 4.8 運用

Kopje から取り込む:

- **管理 CLI**: ユーザー作成、パスワードリセット、ドメインブロック、鍵ローテーション、バックアップ。`bun run admin ...`。
- **セットアップゲート**: 初期設定が終わるまで連合リクエストを拒否する。Kopje の `requireSetup` と同じ。
- **日次バックアップ**: D1 を R2 にエクスポートし、暗号化する。GitHub Actions または Cron + Workers。`wrangler d1 export` の結果をそのまま R2 に置く。
- **マイグレーションのゲート**: 未適用のマイグレーションがある間は読み取り専用または 503。破損を避ける。
- **Access の任意利用**: `/admin` と `/oauth/authorize` を Zero Trust Access で保護できるようにする。無料枠でも使えるが、カード登録が必要な場合がある。
- **ドメイン変更不可の警告**: Actor の URI は永続。セットアップ時に強く警告する。
- **ログの秘匿化**: クエリ文字列、Authorization、トークンを redact する。`invocation_logs` は無効化を検討する。

### 4.9 セキュリティ

- **WAF / Bot Fight Mode の除外**: `application/activity+json`、`application/ld+json`、WebFinger、NodeInfo をブロックしない。SiliconBeest の警告を運用チェックリストに入れる。
- **SSRF**: `global_fetch_strictly_public` は Kopje の重要な知見。Workers の `fetch` はプライベート IP にも届くため、URL 検証と合わせて使う。ただし、このフラグは自ホストへの fetch も Cloudflare の前段を通すため、連合のテストに影響する。採用は Phase 2 で検証する。
- **HTML サニタイズ**: ローカル・リモート双方に allowlist ベースのサニタイザを適用する。
- **トークン**: SHA-256 でハッシュ保存。ログに出さない。
- **レート制限**: Cloudflare の Rate Limiting binding は無料でも使える（Kopje のコメント）。アプリ層の制限と併用する。

### 4.10 ライセンス

| 実装 | ライセンス | 本プロジェクトへの影響 |
|---|---|---|
| Hollo | AGPL-3.0 | コードをコピーすると AGPL 化。参照に留める。 |
| SiliconBeest | AGPL-3.0 | 同上。 |
| Kopje | Apache-2.0 | コード流用可能。NOTICE の保持が必要。 |
| Wildebeest | Apache-2.0 | コード流用可能。アーカイブ済み。 |
| cf-activitypub | MIT | コード流用しやすい。 |
| Minidon | MIT | コード流用しやすい。 |
| Fedify microblog | MIT | コード流用しやすい。 |

本プロジェクトのライセンスは **AGPL-3.0-or-later**（バックエンド）、`frontend/misskey/patches` は Misskey 由来の **AGPL-3.0-only**。フロントの改変物を配る前提では §13 のソース提供がどのみち必要で、上流コードの取り込みも合法になるため AGPL を選択した。MIT で始めると過去版は MIT のまま残り、後から AGPL に戻せない。詳細と運用は [licensing.md](./licensing.md)。

---

## 5. 本プロジェクトへの反映

### 5.1 採用する

- 単一 Worker + Static Assets + `fetch` / `queue` / `scheduled` の構成（Kopje、SiliconBeest の簡略版）。
- D1 を主ストア、DO をストリーミング / レート制限に限定。
- Fedify の D1 KV（vendor または 2.5.0-dev pin）。
- 配信のドアベル + `deliveries` テーブル + DLQ + Cron フォールバック。
- 共有 Inbox への集約と、`max_concurrency` / `max_batch_timeout` の制限。
- Mastodon API 優先、Misskey は AP 拡張 + サブセット。
- 管理 CLI、セットアップゲート、日次バックアップ、マイグレーションゲート。
- R2 + クライアント側縮小。Cloudflare Images 不使用。
- WAF の AP 除外、SSRF 対策、HTML サニタイズ、トークンハッシュ。
- ドメイン変更不可の警告。

### 5.2 採用しない

- 単一 DO SQLite への全面移行（MVP では D1）。
- Cloudflare Images / Workers AI / Vectorize / WebRTC（無料枠とスコープ外）。
- Mastodon 全 API / Misskey 全 438 エンドポイントの完全実装。
- 3 Worker 分割（API / Queue / Email）。MVP は 1 Worker + `queue()`。
- メール配信基盤、公開登録、フル管理ダッシュボード。
- Workers KV を Fedify ストアに使うこと。

### 5.3 追加で検証する

1. **Phase 0**: Fedify の D1 KV で WebFinger / Actor / NodeInfo が動くか。`WorkersD1KvStore` の vendor 可否。
2. **Phase 0**: Inbox の CPU ベンチマーク。Free 10 ms に収まるか、Paid が必要か。
3. **Phase 1**: Mastodon クライアント（Tusky / Elk）での OAuth / タイムライン / 投稿の契約テスト。
4. **Phase 1**: Misskey クライアントでの MiAuth / ノート / リアクションの契約テスト。
5. **Phase 2**: 共有 Inbox 集約とドアベルキューの実測。Queue ops / 日が 10,000 に収まるか。
6. **Phase 2**: `global_fetch_strictly_public` の採用可否。自ホスト fetch と連合の挙動。
7. **Phase 3**: D1 書き込み 70% トリガーでの DO シャード / ホット状態移行の設計。
8. **Phase 3**: 日次バックアップからのリストア演習。

---

## 6. 参考リンク

- Hollo: <https://github.com/fedify-dev/hollo>
- Kopje: <https://github.com/shuymn/kopje>
- Wildebeest: <https://github.com/cloudflare/wildebeest>
- SiliconBeest: <https://github.com/SJang1/siliconbeest>
- cf-activitypub: <https://github.com/manalejandro/cf-activitypub>
- Minidon: <https://github.com/yusukebe/minidon>
- Fedify microblog: <https://github.com/fedify-dev/microblog>
- log-lu: <https://github.com/willin/log-lu>
- ActivityPub-Relay: <https://github.com/mattyatea/ActivityPub-Relay>
- cfbbs: <https://github.com/lukelzlz/cfbbs>
- shaanpub: <https://github.com/shaanvision/shaanpub>
- fedi-any-page: <https://github.com/csjewell/fedi-any-page>
- mycroblog/my: <https://github.com/mycroblog/my>
- GoToSocial: <https://github.com/superseriousbusiness/gotosocial>
- Snac: <https://github.com/grunfink/snac2>
- microblog.pub: <https://github.com/tsileo/microblog.pub>
- Mitra: <https://github.com/silverpill/mitra>
- Takahē: <https://github.com/jointakahe/takahe>
- Wafrn: <https://github.com/gabboman/wafrn>
