# milight

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/39la/milight)

- Hono製のMisskey API/Mastodon API互換を目指す軽量Activitypubバックエンド
  - Activitypubでの連合が可能
  - Misskey APIの優先的な対応を目指しています。
- misskey純正フロントエンドにパッチを当て、利用が可能です。
- Cloudflare Stackでのホスティングが可能です。
- おひとりさまインスタンス、または数人程度の運用を想定しています。
  - スケールができないことはないと思うのですが、未確認です。

## 制限

- 認証
  - パスキーによるアカウント作成・ログインのみに対応しています。
  - パスワード、2FAのサポート予定はありません。
- Misskeyの機能の多くは未サポートです。

## LICENSE

- [AGPL-3.0-or-later](LICENSE), Copyright (C) 2026 saqula
- `frontend/misskey/patches`: AGPL-3.0-only (upstream license)
