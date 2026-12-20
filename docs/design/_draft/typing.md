# Misskey DTO types

## 決定

- API境界（`src/api/misskey/`）のレスポンス型は `misskey-js` の公開DTOを使う。
- `misskey-js` は `frontend/misskey/lock.json` と同じ `2026.12.0-beta.1` を devDependency に固定する。
  type-only import なので Worker のバンドルには入らない。
- domain / DB row の型は Misskey DTO に寄せない。変換は serializer / presenter の1層だけに閉じる。

## 適用済み

- `MisskeyUser = entities.UserDetailedNotMe`
- `MisskeyNote = entities.Note`
- `MisskeyDriveFile = entities.DriveFile`
- `MisskeyNotification = entities.Notification & { isRead: boolean }`
- `MisskeyMe = entities.MeDetailed`
- `serializeUser`, `serializeNote`, `misskeyVisibility`, `presentDriveFile`,
  `presentNote`, `presentNotes`, `presentNotification`, `presentNotifications`,
  `presentGroupedNotifications`, `presentRenoteNote`, `presentMe` に型を付けた。
- `renderNotes` / `renderNote` / `renderTimeline` / `renderNoteOrThrow` /
  `mePayload` も Misskey DTO を返すようにした。
- streaming の `publish` / `notify` payload を `MisskeyNote` /
  `MisskeyNotification` にし、送信フレームは `Channels` の event から抽出した型で
  受けた。
- channel の接続 params は `Channels['localTimeline']['params']` を
  `TimelineParams` として使い、受信JSONをその形に正規化した。
- `/api` 以下の実装済みエンドポイントを `MISSKEY_ENDPOINTS` に列挙し、route一覧と
  突合するテストを追加した。
- 達成名の一覧を `src/domain/achievements.ts` に置き、`i/claim-achievement` の
  picklist と `/api/i` / `/users/achievements` で共有する。
- `AchievementRecord.name` を `AchievementName` にし、`listAchievements` が既知の
  名前だけを返す。presenter は map するだけで、castも型ガードも不要。

## 型を当てて見つかった差分

- `MisskeyUser.emoji` → `emojis`（frontend は `user.emojis` を読む）。
- `accountId` は `UserDetailedNotMe` に存在しない。Misskey のユーザーIDは `id`。
- `Note.updatedAt` は Note schema に存在しない。
- `Note.reactionAcceptance` が required だが返していなかった。
- `serializeNote().files` が `DriveFile[]` ではなく `Record<string, unknown>[]` だった。
- `noCrawle` / `preventAiLearning` / `isExplorable` / `hideOnlineStatus` は
  `MeDetailed` 専用。`serializeUser` から外し、`presentMe` で追加するようにした。
- `Notification` は `type` ごとに `note` が required。note の無い通知を
  `note: null` で返していたので、note 必須の型は note が無ければ `null` を返して
  落とすようにした。
- `isRead` は Misskey の `Notification` schema にはない。milight のテストが
  read 状態の検証に使っているので、`MisskeyNotification` の拡張として明示した。
- grouped 通知も `reaction:grouped` / `renote:grouped` の payload に合わせ、
  `note` / `reactions` / `users` を型で縛った。
- `MeDetailed` は required field が多く、`presentMe` に不足していた
  `avatarId` / `bannerId` / `followedMessage` / `notificationRecieveConfig` /
  `loggedInDays` / `securityKeysList` などを追加した。
- `avatarId` / `bannerId` は `users.avatar_file_id` / `banner_file_id` に保存し、
  `followedMessage` と `notificationRecieveConfig` も `users` に保存するようにした。
- `loggedInDays` は `users.logged_in_dates` に UTC 日付を記録し、その件数を返す。
- `securityKeys` / `securityKeysList` は `webauthn_credentials` から返す。
- `MISSKEY_POLICIES` は `as const` の readonly tuple を含むため、そのままでは
  `RolePolicies` に代入できない。`uploadableFileTypes` だけ mutable array にコピーした。
- `/notifications` と `/notifications/mark-as-read` は上流の `Endpoints` に存在しない
  ローカルaliasだった。route一覧テストで炙り出されたので削除し、テストは
  `i/notifications` と `notifications/mark-all-as-read` に寄せた。
- 達成名は上流では JSON Schema の enum。milight は未知の名前も保存していたため
  `AchievementName` に収まらない場合があった。DB読み出し層で既知の名前だけに
  絞り、claim 自体も picklist で検証するようにした。

## 未適用 / 次にやる

- `isRead` は引き続き `MisskeyNotification` のローカル拡張。上流DTOに合わせるなら
  テストの read 状態検証方法を別途決める必要がある。
- `Endpoints` の request 側（`req`）はまだ使っていない。Valibot schema との
  突合は入力正規化が絡むので別途。
- `usePasswordLessLogin` と `twoFactorEnabled` はまだ既定値。パスキー運用に合わせた
  意味付けは別途決める。

## 注意

- `misskey-js` は MIT。backend の `paramDef` / `models/json-schema/*` は AGPL なので
  コピーしない。
- `skipLibCheck: true` 前提。root import で `entities` / `Endpoints` / `Channels` が
  取れる（TS 7.0.2 で確認）。
- バージョンを上げるときは `frontend/misskey/lock.json` と同時に上げる。
