# Misskey API エンドポイント棚卸し

Misskey の `packages/backend/src/server/api/endpoint-list.ts`（develop, 438 endpoints）を基準にした一覧です。
Misskey の HTTP API は基本的に `POST /api/{endpoint}` に JSON を送り、トークンを本文の `i` に入れます。
一部エンドポイントは GET も許容しますが、本実装は POST を正とし、必要に応じて GET を追加します。

## 記号

- **P0 / P1 / P2**: 実装優先度。P0 は MVP、P1 は初期運用で追加、P2 は余力対応。
- **P1.5**: `invite` の優先度。P2 より先に実装する。
- **B1〜B7**: 今後の実装バッチ。数字が小さいほど先。B3 は `invite` のため `P1.5` として扱う。
- **未定**: 実装するか未決定（レガシーな `app` / `auth`）。
- **別軸**: セキュリティ・プライバシー・情報の別マイルストーン（export）。可能なら優先する。
- **対象外**: 実装しない（`admin` は必要になった場合のみ個別対応）。
- **実装**: `✅` = 実装済み（主要な挙動が実データで動作）、`△` = ルートは登録済みだが部分実装・固定値や空配列のプレースホルダーを含む、`—` = 未登録。品質・欠落の詳細は [implementation-status.md](./implementation-status.md)、連合（S2S）は [federation.md](./federation.md) を参照。
- **必要層**: `W` = Workers (FaaS)、`D` = D1、`Q` = Queues、`O` = Durable Objects、`R` = R2。
  - ストリーミング (`/streaming`) はエンドポイント一覧に含まれないため別途 `O` 必須。
  - すべての API は `W` を必須とする。`D` は永続データの読み書きがあることを示す。
- 実装対象は **P0 / P1 / P1.5 / B1〜B7**。実装順は P0 → P1 → P1.5 → B1〜B7。P2 は未計画のバックログ、`未定` は判断待ち、`別軸` は別マイルストーン。

## サマリ

| 優先度 | 件数 |
|---|---:|
| P0 | 45 |
| P1 | 39 |
| P1.5 (B3 invite) | 4 |
| B1 | 25 |
| B2 | 17 |
| B4 | 6 |
| B5 | 35 |
| B6 | 19 |
| B7 | 31 |
| P2 | 39 |
| 未定 | 7 |
| 別軸 | 9 |
| 対象外 | 162 |
| 合計 | 438 |

実装列は 2026-12-20 時点の状況です。棚卸し表では登録済み 89 件のうち `✅` 69 件、`△` 20 件です。棚卸し外の `signin-with-passkey` が `✅` 1 件、ストリーミングは 3 件中 2 件が登録済み（`△`）です。

追記（2026-12-20）: `△` は固定値・空配列のみのプレースホルダーや主要オプションの欠落を含みます。
主なものは `notes/create` の AP `Vote`・`channelId`・`noExtractEmojis`、`notes/featured` の疑似実装、
`notes/state` のスレッドミュート常時 false、`pinned-users` の常時空配列、`i/update` の
avatarDecorations / movedTo、Drive / charts / `users/relation` の一部固定フィールドです。
`Question` の送受信とプロフィールの基本更新は実装済みです。Block / Flag / Move、検索・下書き・
ユーザーリスト等は引き続き未実装です。
詳細は [federation.md](./federation.md)。

## 実装バッチ

番号は実装順。`invite` は B3 だが、優先度 `P1.5` として先に実装する。

- **B1**: `announcements`, `following`, `i/pin`, `i/unpin`, `pages`, `i/page-likes`, `i/pages`, `i/read-announcement`
- **B2**: `notes/drafts`, `users/lists`
- **B3**: `invite`（P1.5）
- **B4**: `mute`, `blocking`
- **B5**: `channels`, `charts`, `antennas`
- **B6**: `flash`, `gallery`
- **B7**: `Drive`, `clips`

`i/unpin`, `i/pages`, `i/read-announcement` は対になる機能のため、指定されたバッチに含めている。

`i/export-*` と `export-custom-emojis` はセキュリティ・プライバシー・情報の別軸（可能なら優先）。`app` / `auth` レガシーは未定。

## admin (102) — 管理者向け。対象外（必要時のみ個別対応）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `admin/abuse-report/notification-recipient/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/abuse-report/notification-recipient/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/abuse-report/notification-recipient/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/abuse-report/notification-recipient/show` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/abuse-report/notification-recipient/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/abuse-user-reports` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/accounts/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/accounts/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/accounts/find-by-email` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/ad/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/ad/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/ad/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/ad/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/announcements/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/announcements/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/announcements/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/announcements/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/avatar-decorations/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/avatar-decorations/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/avatar-decorations/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/avatar-decorations/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/captcha/current` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/captcha/save` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/delete-account` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/delete-all-files-of-a-user` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/drive/clean-remote-files` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/drive/cleanup` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/drive/files` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/drive/show-file` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/add` | ✅ | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/add-aliases-bulk` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/copy` | ✅ | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/delete` | ✅ | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/delete-bulk` | ✅ | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/import-zip` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/list-remote` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/remove-aliases-bulk` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/set-aliases-bulk` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/set-category-bulk` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/set-license-bulk` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/emoji/update` | ✅ | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/federation/delete-all-files` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/federation/refresh-remote-instance-metadata` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/federation/remove-all-following` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/federation/update-instance` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/forward-abuse-user-report` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/get-index-stats` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/get-table-stats` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/get-user-ips` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/invite/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/invite/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/meta` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/promo/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/clear` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/deliver-delayed` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/inbox-delayed` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/retry-job` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/remove-job` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/show-job` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/show-job-logs` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/promote-jobs` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/pause` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/resume` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/jobs` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/stats` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/queues` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/queue/queue-stats` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/relays/add` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/relays/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/relays/remove` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/reset-password` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/resolve-abuse-user-report` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/assign` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/show` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/unassign` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/update-default-policies` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/roles/users` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/send-email` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/server-info` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/show-moderation-logs` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/show-user` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/show-users` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/suspend-user` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/create` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/delete` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/list` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/show` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/test` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/system-webhook/update` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/unset-mfa` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/unset-user-avatar` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/unset-user-banner` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/unsuspend-user` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/update-abuse-user-report` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/update-meta` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/update-proxy-account` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |
| `admin/update-user-note` | — | 対象外 | W D | 管理API。対象外（必要になった場合のみ個別実装） |

## announcements (2) — 運営お知らせ

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `announcements` | — | B1 | W D |  |
| `announcements/show` | — | B1 | W D |  |

## antennas (7) — キーワード購読

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `antennas/create` | — | B5 | W D | Misskey固有機能 |
| `antennas/delete` | — | B5 | W D | Misskey固有機能 |
| `antennas/list` | — | B5 | W D | Misskey固有機能 |
| `antennas/notes` | — | B5 | W D | Misskey固有機能 |
| `antennas/remove-note` | — | B5 | W D | Misskey固有機能 |
| `antennas/show` | — | B5 | W D | Misskey固有機能 |
| `antennas/update` | — | B5 | W D | Misskey固有機能 |

## ap (2) — ActivityPubオブジェクト取得

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `ap/get` | ✅ | P0 | W D | APオブジェクト取得。ローカル→DB→リモート解決。認証必須。上流の管理者向けraw取得とは形状が異なる |
| `ap/show` | ✅ | P0 | W D | 照会。ローカル→DB→リモート解決。認証必須。ローカルNoteは可視性を検査 |

## app (2) — レガシーアプリ登録（未定）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `app/create` | — | 未定 | W D | 実装するか未定 |
| `app/show` | — | 未定 | W D | 実装するか未定 |

## auth (4) — レガシーセッション認証（未定）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `auth/accept` | — | 未定 | W D | 実装するか未定 |
| `auth/session/generate` | — | 未定 | W D | レガシーアプリ認証。実装するか未定 |
| `auth/session/show` | — | 未定 | W D | レガシーアプリ認証。実装するか未定 |
| `auth/session/userkey` | — | 未定 | W D | レガシーアプリ認証。実装するか未定 |

## blocking (3) — ブロック

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `blocking/create` | — | B4 | W D Q |  |
| `blocking/delete` | — | B4 | W D Q |  |
| `blocking/list` | — | B4 | W D Q |  |

## bubble-game (2) — ゲーム（対象外）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `bubble-game/ranking` | — | 対象外 | W D | ゲーム。対象外 |
| `bubble-game/register` | — | 対象外 | W D | ゲーム。対象外 |

## channels (16) — チャンネル

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `channels/create` | — | B5 | W D | Misskey固有機能 |
| `channels/favorite` | — | B5 | W D | Misskey固有機能 |
| `channels/featured` | — | B5 | W D | Misskey固有機能 |
| `channels/follow` | — | B5 | W D | Misskey固有機能 |
| `channels/followed` | — | B5 | W D | Misskey固有機能 |
| `channels/my-favorites` | — | B5 | W D | Misskey固有機能 |
| `channels/owned` | — | B5 | W D | Misskey固有機能 |
| `channels/search` | — | B5 | W D | Misskey固有機能 |
| `channels/show` | — | B5 | W D | Misskey固有機能 |
| `channels/timeline` | — | B5 | W D | Misskey固有機能 |
| `channels/unfavorite` | — | B5 | W D | Misskey固有機能 |
| `channels/unfollow` | — | B5 | W D | Misskey固有機能 |
| `channels/update` | — | B5 | W D | Misskey固有機能 |
| `channels/mute/create` | — | B5 | W D | Misskey固有機能 |
| `channels/mute/delete` | — | B5 | W D | Misskey固有機能 |
| `channels/mute/list` | — | B5 | W D | Misskey固有機能 |

## charts (12) — 統計グラフ

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `charts/active-users` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/ap-request` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/drive` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/federation` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/instance` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/notes` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/user/drive` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/user/following` | △ | B5 | W D | 日別の増加数は実データだが `dec` は常に 0、`span=hour` も同じ日別系列 |
| `charts/user/notes` | △ | B5 | W D | 日別集計は実データだが `withFile` は常に 0、`span=hour` も同じ日別系列 |
| `charts/user/pv` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/user/reactions` | — | B5 | W D | 集計。Cronでmaterialize |
| `charts/users` | — | B5 | W D | 集計。Cronでmaterialize |

## clips (11) — クリップ

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `clips/add-note` | — | B7 | W D | Misskey固有機能 |
| `clips/create` | — | B7 | W D | Misskey固有機能 |
| `clips/delete` | — | B7 | W D | Misskey固有機能 |
| `clips/favorite` | — | B7 | W D | Misskey固有機能 |
| `clips/list` | — | B7 | W D | Misskey固有機能 |
| `clips/my-favorites` | — | B7 | W D | Misskey固有機能 |
| `clips/notes` | — | B7 | W D | Misskey固有機能 |
| `clips/remove-note` | — | B7 | W D | Misskey固有機能 |
| `clips/show` | — | B7 | W D | Misskey固有機能 |
| `clips/unfavorite` | — | B7 | W D | Misskey固有機能 |
| `clips/update` | — | B7 | W D | Misskey固有機能 |

## drive (20) — Drive（R2メディア）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `drive` | — | B7 | W D |  |
| `drive/files` | △ | B7 | W D R | R2に実体、D1にメタデータ。`md5: ""`、`blurhash: null`、`thumbnailUrl` 等は固定値 |
| `drive/files/attached-notes` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/attached-chat-messages` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/check-existence` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/create` | △ | B7 | W D R | アップロードは動作。ファイル DTO の一部フィールドは固定値 |
| `drive/files/delete` | △ | B7 | W D R | 削除は動作。ファイル DTO の一部フィールドは固定値 |
| `drive/files/find` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/find-by-hash` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/show` | △ | B7 | W D R | 実体・メタデータは読めるがファイル DTO の一部フィールドは固定値 |
| `drive/files/update` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/move-bulk` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/files/upload-from-url` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders/create` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders/delete` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders/find` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders/show` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/folders/update` | — | B7 | W D R | R2に実体、D1にメタデータ |
| `drive/stream` | — | B7 | W D R | R2に実体、D1にメタデータ |

## email-address (1) — メールアドレス確認（対象外）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `email-address/available` | — | 対象外 | W D |  |

## emoji (1) — 単一絵文字取得

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `emoji` | ✅ | P0 | W D | カスタム絵文字 |

## emojis (1) — 絵文字一覧

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `emojis` | ✅ | P0 | W D | カスタム絵文字。送信 tag と受信したリモート絵文字を Note / User / Status に反映 |

## endpoint (1) — 単一エンドポイント情報

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `endpoint` | — | P2 | W D |  |

## endpoints (1) — エンドポイント一覧

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `endpoints` | ✅ | P0 | W | 登録済みエンドポイント一覧 |

## export-custom-emojis (1) — 絵文字エクスポート（別軸）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `export-custom-emojis` | — | 別軸 | W D R | セキュリティ・プライバシー・情報の別軸。可能なら優先 |

## federation (7) — 連合情報

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `federation/followers` | — | P1 | W D | 連合先一覧・統計 |
| `federation/following` | — | P1 | W D | 連合先一覧・統計 |
| `federation/instances` | △ | P1 | W D | NodeInfoのソフトウェア名/バージョン・名称・説明・アイコン・テーマ色、following/followers数、`federating`/`subscribing`/`publishing`フィルタは実データ。モデレーション状態は常にfalse、blocked/suspended/silencedフィルタは常に空 |
| `federation/show-instance` | — | P1 | W D | 連合先一覧・統計 |
| `federation/stats` | — | P1 | W D | 連合先一覧・統計 |
| `federation/update-remote-user` | ✅ | P2 | W D Q | 認証付きで既知のリモート Actor を再取得し `actors` を更新（204）。Fedify の remoteDocument キャッシュを無効化して最新プロフィールを取得 |
| `federation/users` | — | P1 | W D | 連合先一覧・統計 |

## fetch-external-resources (1) — 外部リソース取得

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `fetch-external-resources` | — | 対象外 | W D | 外部取得 |

## fetch-rss (1) — RSS取得

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `fetch-rss` | — | 対象外 | W D | 外部取得 |

## flash (10) — Flash（短文投稿）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `flash/create` | — | B6 | W D | Misskey固有機能 |
| `flash/delete` | — | B6 | W D | Misskey固有機能 |
| `flash/featured` | — | B6 | W D | Misskey固有機能 |
| `flash/like` | — | B6 | W D | Misskey固有機能 |
| `flash/my` | — | B6 | W D | Misskey固有機能 |
| `flash/my-likes` | — | B6 | W D | Misskey固有機能 |
| `flash/show` | — | B6 | W D | Misskey固有機能 |
| `flash/unlike` | — | B6 | W D | Misskey固有機能 |
| `flash/update` | — | B6 | W D | Misskey固有機能 |
| `flash/search` | — | B6 | W D | Misskey固有機能 |

## following (11) — フォロー管理

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `following/create` | ✅ | B1 | W D Q | `users/show` で解決したリモートActorをフォロー可能。lockedは保留Followになり、`following/requests/*` で承認する |
| `following/delete` | ✅ | B1 | W D Q |  |
| `following/invalidate` | — | B1 | W D Q |  |
| `following/list` | ✅ | B1 | W D Q |  |
| `following/requests/accept` | ✅ | B1 | W D Q |  |
| `following/requests/cancel` | ✅ | B1 | W D Q |  |
| `following/requests/list` | ✅ | B1 | W D Q |  |
| `following/requests/reject` | ✅ | B1 | W D Q |  |
| `following/requests/sent` | — | B1 | W D Q |  |
| `following/update` | ✅ | B1 | W D Q |  |
| `following/update-all` | — | B1 | W D Q |  |

## gallery (9) — ギャラリー

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `gallery/featured` | — | B6 | W D | Misskey固有機能 |
| `gallery/popular` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/create` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/delete` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/like` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/show` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/unlike` | — | B6 | W D | Misskey固有機能 |
| `gallery/posts/update` | — | B6 | W D | Misskey固有機能 |

## get-avatar-decorations (1) — アバター装飾

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `get-avatar-decorations` | — | P1 | W D |  |

## get-online-users-count (1) — オンライン人数

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `get-online-users-count` | — | P2 | W D |  |

## hashtags (5) — ハッシュタグ

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `hashtags/list` | ✅ | P0 | W D |  |
| `hashtags/search` | ✅ | P0 | W D |  |
| `hashtags/show` | ✅ | P0 | W D |  |
| `hashtags/trend` | ✅ | P0 | W D |  |
| `hashtags/users` | — | P1 | W D |  |

## i (57) — 本人向け設定・情報

認証はパスキー + 独自認証のみ。パスワード、2FA、アプリ認可、トークン管理、メール変更は対象外。`i/export-*` は別軸へ分離する。

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `i` | ✅ | P0 | W D | トークン本人情報 |
| `i/2fa/done` | — | 対象外 | W D | 2FA |
| `i/2fa/key-done` | — | 対象外 | W D | 2FA |
| `i/2fa/password-less` | — | 対象外 | W D | 2FA |
| `i/2fa/register` | — | 対象外 | W D | 2FA |
| `i/2fa/register-key` | — | 対象外 | W D | 2FA |
| `i/2fa/remove-key` | — | 対象外 | W D | 2FA |
| `i/2fa/unregister` | — | 対象外 | W D | 2FA |
| `i/2fa/update-key` | — | 対象外 | W D | 2FA |
| `i/apps` | — | 対象外 | W D |  |
| `i/authorized-apps` | — | 対象外 | W D |  |
| `i/change-password` | — | 対象外 | W D |  |
| `i/claim-achievement` | ✅ | P2 | W D |  |
| `i/delete-account` | — | P2 | W D Q |  |
| `i/export-antennas` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-blocking` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-clips` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-favorites` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-following` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-mute` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-notes` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/export-user-lists` | — | 別軸 | W D R | エクスポートファイルをR2に生成。セキュリティ・プライバシー・情報の別軸。可能なら優先 |
| `i/favorites` | ✅ | P0 | W D |  |
| `i/gallery/likes` | — | P2 | W D |  |
| `i/gallery/posts` | — | P2 | W D |  |
| `i/import-antennas` | — | P2 | W D | インポート |
| `i/import-blocking` | — | P2 | W D | インポート |
| `i/import-following` | — | P2 | W D | インポート |
| `i/import-muting` | — | P2 | W D | インポート |
| `i/import-user-lists` | — | P2 | W D | インポート |
| `i/move` | — | P2 | W D Q |  |
| `i/notifications` | ✅ | P0 | W D |  |
| `i/notifications-grouped` | ✅ | P1 | W D |  |
| `i/page-likes` | — | B1 | W D |  |
| `i/pages` | — | B1 | W D |  |
| `i/pin` | — | B1 | W D |  |
| `i/read-announcement` | — | B1 | W D |  |
| `i/regenerate-token` | — | 対象外 | W D |  |
| `i/registry/get` | ✅ | P2 | W D | KVストア |
| `i/registry/get-all` | ✅ | P2 | W D | KVストア |
| `i/registry/get-detail` | ✅ | P2 | W D | KVストア |
| `i/registry/keys` | ✅ | P2 | W D | KVストア |
| `i/registry/keys-with-type` | — | P2 | W D | KVストア |
| `i/registry/remove` | ✅ | P2 | W D | KVストア |
| `i/registry/scopes-with-domain` | △ | P2 | W D | 保存済みスコープは返すが `domain` は常に null |
| `i/registry/set` | ✅ | P2 | W D | KVストア |
| `i/revoke-token` | — | 対象外 | W D |  |
| `i/signin-history` | — | 対象外 | W D |  |
| `i/unpin` | — | B1 | W D |  |
| `i/update` | △ | P0 | W D Q | 名前・bio・場所・誕生日・lang・fields・各種フラグ・可視性・`alsoKnownAs`・avatar/banner 等に対応し AP Actor へ反映。`avatarDecorations` は非空で403・DTOは常に空、`movedTo` 未対応、onlineStatus は `unknown` 固定 |
| `i/update-email` | — | 対象外 | W D |  |
| `i/webhooks/create` | — | P2 | W D | Webhook |
| `i/webhooks/delete` | — | P2 | W D | Webhook |
| `i/webhooks/list` | — | P2 | W D | Webhook |
| `i/webhooks/show` | — | P2 | W D | Webhook |
| `i/webhooks/test` | — | P2 | W D | Webhook |
| `i/webhooks/update` | — | P2 | W D | Webhook |

## invite (4) — 招待（P1.5 / B3）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `invite/create` | ✅ | P1.5 | W D | 招待コード作成。`inviteLimit` / `inviteLimitCycle` / `inviteExpirationTime` に従う |
| `invite/delete` | ✅ | P1.5 | W D | 作成者のみ。使用済みコードは削除不可 |
| `invite/limit` | ✅ | P1.5 | W D | 残り作成可能数 |
| `invite/list` | ✅ | P1.5 | W D | 自分の招待コード一覧 |

## meta (1) — サーバーメタ情報

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `meta` | △ | P0 | W D | クライアントの機能判定に使用。実値と固定設定が混在し、言語等は固定値（TODO） |

## miauth (1) — MiAuth

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `miauth/gen-token` | — | 対象外 | W D | 対象外。MiAuth は /api/miauth/:session/check で提供済み |

## mute (3) — ミュート

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `mute/create` | — | B4 | W D Q |  |
| `mute/delete` | — | B4 | W D Q |  |
| `mute/list` | — | B4 | W D Q |  |

## my (1) — 内部用

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `my/apps` | — | 未定 | W D | 実装するか未定 |

## notes (36) — ノート（投稿）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `notes` | △ | P0 | W D | `local`/`host`/`reply`/`renote`/`withFiles` は動作。`poll: true` は未実装で常に空 |
| `notes/children` | ✅ | P0 | W D |  |
| `notes/clips` | — | P1 | W D |  |
| `notes/conversation` | ✅ | P0 | W D |  |
| `notes/create` | △ | P0 | W D Q | 返信・引用・添付・Mention/Hashtag/絵文字タグ・投票（ローカル）・`localOnly`・`visibleUserIds`・`direct`・`reactionAcceptance`に対応し、AP `Question` も送受信する。AP `Vote` 送受信、`channelId`、`noExtractEmojis` は未対応 |
| `notes/delete` | ✅ | P0 | W D Q |  |
| `notes/drafts/list` | — | B2 | W D | 下書き。P1 |
| `notes/drafts/create` | — | B2 | W D | 下書き。P1 |
| `notes/drafts/delete` | — | B2 | W D | 下書き。P1 |
| `notes/drafts/update` | — | B2 | W D | 下書き。P1 |
| `notes/drafts/count` | — | B2 | W D | 下書き。P1 |
| `notes/favorites/create` | ✅ | P0 | W D Q |  |
| `notes/favorites/delete` | ✅ | P0 | W D Q |  |
| `notes/featured` | △ | P1 | W D | 実装済みの featured ではなく最新の公開ローカル Note を返す。`channelId` は常に空 |
| `notes/global-timeline` | ✅ | P0 | W D |  |
| `notes/hybrid-timeline` | ✅ | P0 | W D |  |
| `notes/local-timeline` | ✅ | P0 | W D |  |
| `notes/mentions` | ✅ | P0 | W D |  |
| `notes/polls/recommendation` | — | P1 | W D |  |
| `notes/polls/vote` | △ | P1 | W D Q | ローカル投票は検証・集計するが、ActivityPub `Vote` は送信しない |
| `notes/reactions` | ✅ | P0 | W D | `type`/`limit`/`untilId`/`sinceId` に対応。`offset` は未対応 |
| `notes/reactions/create` | ✅ | P0 | W D Q | リアクションを保存し、リモート作者へ EmojiReact を送信 |
| `notes/reactions/delete` | ✅ | P0 | W D Q | Undo(EmojiReact) を送信 |
| `notes/renotes` | ✅ | P0 | W D Q | Announceをboosterのリモートフォロワーと投稿者へ送る |
| `notes/replies` | ✅ | P0 | W D |  |
| `notes/search` | — | P1 | W D |  |
| `notes/search-by-tag` | △ | P1 | W D | タグタイムラインは動作。`poll: true` は未実装で常に空 |
| `notes/show` | ✅ | P0 | W D |  |
| `notes/show-partial-bulk` | ✅ | P1 | W D |  |
| `notes/state` | △ | P1 | W D | Favourite 状態は実データだが `isMutedThread` は常に false |
| `notes/thread-muting/create` | — | P1 | W D |  |
| `notes/thread-muting/delete` | — | P1 | W D |  |
| `notes/timeline` | ✅ | P0 | W D |  |
| `notes/translate` | — | P2 | W D |  |
| `notes/unrenote` | ✅ | P0 | W D Q | Undo Announceも同じ宛先へ送る |
| `notes/user-list-timeline` | — | P2 | W D |  |

## notifications (4) — 通知

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `notifications/create` | — | P1 | W D |  |
| `notifications/flush` | ✅ | P0 | W D |  |
| `notifications/mark-all-as-read` | ✅ | P0 | W D |  |
| `notifications/test-notification` | — | P2 | W D |  |

## page-push (1) — Page push

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `page-push` | — | 対象外 | W D | 外部取得 |

## pages (7) — Page

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `pages/create` | — | B1 | W D | Misskey固有機能 |
| `pages/delete` | — | B1 | W D | Misskey固有機能 |
| `pages/featured` | — | B1 | W D | Misskey固有機能 |
| `pages/like` | — | B1 | W D | Misskey固有機能 |
| `pages/show` | — | B1 | W D | Misskey固有機能 |
| `pages/unlike` | — | B1 | W D | Misskey固有機能 |
| `pages/update` | — | B1 | W D | Misskey固有機能 |

## ping (1) — 疎通確認

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `ping` | ✅ | P0 | W |  |

## pinned-users (1) — 固定ユーザー

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `pinned-users` | △ | P1 | W D | 登録済みだが常に空配列。ピン留め設定・保存が無いプレースホルダー |

## promo (1) — プロモ

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `promo/read` | — | P2 | W D |  |

## renote-mute (3) — リノートミュート

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `renote-mute/create` | — | P1 | W D Q |  |
| `renote-mute/delete` | — | P1 | W D Q |  |
| `renote-mute/list` | — | P1 | W D Q |  |

## request-reset-password (1) — パスワードリセット要求

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `request-reset-password` | — | 対象外 | W D |  |

## reset-db (1) — 内部用

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `reset-db` | — | 対象外 | W D | テスト/内部用。対象外 |

## reset-password (1) — パスワードリセット

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `reset-password` | — | 対象外 | W D |  |

## retention (1) — データ保持

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `retention` | — | P2 | W D |  |

## reversi (7) — ゲーム（対象外）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `reversi/cancel-match` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/games` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/invitations` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/match` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/show-game` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/surrender` | — | 対象外 | W D | ゲーム。対象外 |
| `reversi/verify` | — | 対象外 | W D | ゲーム。対象外 |

## roles (4) — ロール

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `roles/list` | — | P1 | W D |  |
| `roles/notes` | — | P1 | W D |  |
| `roles/show` | — | P1 | W D |  |
| `roles/users` | — | P1 | W D |  |

## server-info (1) — サーバー情報

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `server-info` | △ | P0 | W D | Workersでは上流のmachine stats無効時と同じ固定プレースホルダを返す |

## stats (1) — 統計

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `stats` | △ | P0 | W D | 集計値。D1から都度計算。`notesCount` は public のみ |

## sw (4) — Service Worker

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `sw/register` | — | P2 | W D |  |
| `sw/show-registration` | — | P2 | W D |  |
| `sw/unregister` | — | P2 | W D |  |
| `sw/update-registration` | — | P2 | W D |  |

## test (1) — テスト

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `test` | — | 対象外 | W D | テスト/内部用。対象外 |

## username (1) — ユーザー名可用性

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `username/available` | ✅ | P2 | W D |  |

## users (32) — ユーザー

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `users` | ✅ | P0 | W D |  |
| `users/achievements` | ✅ | P1 | W D |  |
| `users/clips` | — | P1 | W D |  |
| `users/featured-notes` | — | P1 | W D |  |
| `users/flashs` | — | P1 | W D |  |
| `users/followers` | ✅ | P0 | W D |  |
| `users/following` | ✅ | P0 | W D |  |
| `users/get-following-users-by-birthday` | — | P2 | W D |  |
| `users/gallery/posts` | — | P1 | W D |  |
| `users/get-frequently-replied-users` | — | P2 | W D |  |
| `users/lists/create` | — | B2 | W D |  |
| `users/lists/create-from-public` | — | B2 | W D |  |
| `users/lists/delete` | — | B2 | W D |  |
| `users/lists/favorite` | — | B2 | W D |  |
| `users/lists/get-memberships` | — | B2 | W D |  |
| `users/lists/list` | — | B2 | W D |  |
| `users/lists/pull` | — | B2 | W D |  |
| `users/lists/push` | — | B2 | W D |  |
| `users/lists/show` | — | B2 | W D |  |
| `users/lists/unfavorite` | — | B2 | W D |  |
| `users/lists/update` | — | B2 | W D |  |
| `users/lists/update-membership` | — | B2 | W D |  |
| `users/notes` | ✅ | P0 | W D |  |
| `users/pages` | — | P1 | W D |  |
| `users/reactions` | ✅ | P0 | W D |  |
| `users/recommendation` | — | P1 | W D |  |
| `users/relation` | △ | P0 | W D | 配列で返し関係フラグは実データだが、`isRenoteMuted` は常に false |
| `users/report-abuse` | — | P1 | W D Q |  |
| `users/search` | — | P1 | W D |  |
| `users/search-by-username-and-host` | — | P1 | W D |  |
| `users/show` | ✅ | P0 | W D | `username@host`はWebFingerで解決して保存（未取得時は要認証）。`userIds`一括、`memo`、`notify`、`withReplies`、`followedMessage`に対応 |
| `users/update-memo` | ✅ | P1 | W D |  |

## verify-email (1) — メール確認

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `verify-email` | — | 対象外 | W D |  |

## chat (25) — チャット

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `chat/messages/create-to-user` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/create-to-room` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/delete` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/show` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/react` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/unreact` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/user-timeline` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/room-timeline` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/messages/search` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/create` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/delete` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/join` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/leave` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/mute` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/show` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/owned` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/joining` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/update` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/members` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/invitations/create` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/invitations/ignore` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/invitations/inbox` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/rooms/invitations/outbox` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/history` | — | 対象外 | W D | Misskey Chat。対象外 |
| `chat/read-all` | — | 対象外 | W D | Misskey Chat。対象外 |

## v2 (1) — 内部用（admin 対象外）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `v2/admin/emoji/list` | ✅ | 対象外 | W D | admin 配下。対象外（実装済み） |

## ストリーミング（エンドポイント一覧外）

| エンドポイント | 実装 | 優先度 | 必要層 | 備考 |
|---|---|---|---|---|
| `GET /streaming` (WebSocket) | △ | P0 | W O | Misskeyクライアント向け。Durable Object + WebSocket Hibernation。note / 純リノート / notification / mention のみで delete 等は未実装 |
| `GET /api/v1/streaming` (WebSocket) | △ | P1 | W O | Mastodon互換。`update` と `user` の `notification` のみ。SSEはP2 |
| `GET /api/v1/streaming/health` | — | P1 | W | ヘルスチェック |

## 棚卸し外の実装

上流の `endpoint-list.ts` には無いが、この実装が登録しているルート:

- `notifications`: `i/notifications` と同じ通知一覧を返す。
- `notifications/mark-as-read`: 単一の通知を既読にする。
- `signin-with-passkey`: 公式クライアント向けのパスキー2段階ログイン。

補足:

- `miauth/gen-token` は未登録（`—`）。MiAuth は `/api/miauth/:session/check` で提供する。
- `GET /api/v1/streaming/health` は未登録。

## 実装上の注意

- すべての `notes/*` は内部の `posts` テーブルに対する操作として実装し、Mastodon の `Status` と同一データを参照する。
- `notes/reactions/*` は ActivityPub の `EmojiReact` として連合する。Mastodon 側には status reaction が存在しないため、Mastodon API では独自拡張または非公開とする。
- Misskey の User / Note DTO には固定値のプレースホルダーが残る（例: `avatarBlurhash`/`bannerBlurhash: null`、`onlineStatus: "unknown"`、`badgeRoles: []`、`verifiedLinks: []`、`movedTo: null`、`pinnedNotes: []`、`roles: []`、Note の `md5: ""` 等）。`isSilenced`/`isSuspended` は連合プロフィールでは常に false。
- `pinned-users` は常に空配列のプレースホルダーであり、実装済みとして扱わない。
- `drive/*` の実体は R2、メタデータは D1。サムネイル生成は行わない（クライアント側で縮小）。
- `admin/*` は 102 件すべて対象外。必要になった場合のみ個別に実装する。既存の `admin/emoji/*` の一部（`add` / `copy` / `delete` / `delete-bulk` / `update`）と `v2/admin/emoji/list` は登録済みだが、今後の実装対象には含めない。
- `chart/*` はリクエスト毎集計ではなく、Cron で `chart_daily` 等に materialize する。
- `i/export-*` は R2 にファイルを生成し、署名付き URL を返す。セキュリティ・プライバシー・情報の別軸として扱い、無料枠の R2 操作とストレージに注意する。
- `chat/*`, `reversi/*`, `bubble-game/*`, `test`, `reset-db` は対象外。
