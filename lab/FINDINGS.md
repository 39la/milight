<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# 連合ラボ検証記録（2026-12-20）

対象: 上流 Misskey `2026.12.0-beta.1`（公式イメージ）と milight（`lab/` の `dev:lab`）。
使い捨てアカウント同士を相互フォローさせ、実際の API と両者の DB、milight が受信した生 Activity を確認した。
特記のない限り、双方向で非同期反映（数秒〜10 秒程度）をポーリングして確認済み。

## 結果サマリ

| 機能                                                   | milight → Misskey                                                                       | Misskey → milight                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| WebFinger / Actor 解決                                 | OK                                                                                      | OK                                                                                        |
| プロフィールの基本項目（名前・bio・アイコン URL など） | 初期解決は OK                                                                           | 初期解決は OK。ただし milight は Misskey のアバターを表示できない（下記 7）               |
| プロフィール更新（`i/update`）                         | **反映されない**（milight の Actor 文書は更新されるが、Misskey のキャッシュが古いまま） | **反映されない**（Misskey は `Update(Person)` を送るが milight が無視する）               |
| Follow / Accept / Undo                                 | OK                                                                                      | OK                                                                                        |
| Follow 通知                                            | Misskey 側は `follow` / `followRequestAccepted` を生成                                  | OK（`follow` / `followRequestAccepted` を生成）【修正済み】                               |
| 公開 Note・Delete 伝播                                 | OK                                                                                      | OK                                                                                        |
| followers 限定 Note                                    | OK                                                                                      | OK（非フォロワーには本文を返さない）                                                      |
| 返信（スレッド）                                       | OK（Misskey の `replyId` / `repliesCount` / `notes/replies` / 通知あり）                | OK（`replyId` / `repliesCount` / `notes/replies` / 通知あり）【修正済み】                 |
| メンション                                             | OK（Misskey で `mention` 通知）                                                         | OK（milight で `mention` 通知）                                                           |
| Unicode リアクション                                   | OK（Misskey の `reactions` に反映、`reaction` 通知）                                    | OK（`Like` の `content` をリアクションとして保存・通知）【修正済み】                      |
| カスタム絵文字リアクション                             | OK（Misskey で `:name@milight.test:` に正規化、`reactionEmojis` も解決、Undo も反映）   | OK（`reactions` と `reactionEmojis` に反映、正しい絵文字で通知）【修正済み】              |
| カスタム絵文字入り Note                                | OK（Misskey の `emojis` マップに URL が入り画像取得も可能）                             | OK（milight の `emojis` マップに URL が入り画像取得も可能。本文に U+200B が付く）         |
| 画像添付 Note                                          | 配送・寸法・型・センシティブは OK。**alt テキストが消える**（下記 8）                   | 配送・寸法・型は OK。**alt テキストが `files[].name` に入り `comment` が null**（下記 8） |
| アバター                                               | OK（Actor の `icon` を Misskey がプロキシ経由で表示）                                   | **NG**（Actor に `icon` があるのに milight が取り込めず identicon 表示。下記 7）          |
| お気に入り（favourite）                                | Misskey では ❤ リアクションとして扱われる（Misskey の仕様）                             | Misskey のお気に入りはもともと連合しないため、何も届かない（Misskey の仕様）              |
| 純リノート（Announce）                                 | OK（Misskey のタイムライン・通知・`renoteCount`）                                       | OK（milight のタイムライン・通知・`renoteCount`）                                         |
| リノート解除（Undo Announce）                          | タイムラインからは消えるが **Misskey 側の `renoteCount` が減らない**                    | OK（milight 側の `renoteCount` も 0 に戻る）                                              |
| 引用リノート                                           | OK（Misskey で `quote` 通知）                                                           | OK（milight で `quote` 通知。本文に Misskey 由来の `RE: <URL>` が付く）                   |

## 詳細

### 1. Misskey のリアクションが milight でリアクションにならない → 修正済み

Misskey で milight の Note に `🎉` を付けると、milight へは次の `Like` が届く（D1 の `activities.raw_json`）:

```json
{
  "id": "https://misskey.test/likes/…",
  "type": "Like",
  "actor": "https://misskey.test/users/…",
  "object": "https://milight.test/users/…/statuses/…",
  "content": "🎉",
  "_misskey_reaction": "🎉"
}
```

しかし milight の観測結果は:

- `POST /api/notes/show` … `reactionCount: 0`, `reactions: {}`
- `POST /api/notes/reactions` … `[]`
- `POST /api/i/notifications` … `type: "reaction"` だが `reaction: "⭐"`（付けたのは `🎉`）
- milight の `reactions` テーブルには行がなく、`favourites` テーブルに行ができる
- Misskey でリアクションを外すと `Undo{Like}` が届き `favourites` の行は消えるが、リアクションは元々保存されていない

原因: `src/ap/inbox.ts` の旧 `handleLike` が `Like.content` / `_misskey_reaction` を一切見ず、常に favourite として扱っていた。通知に出ていた `⭐` は、旧実装が「リアクション値を仮に固定していた」という意味ではない。`presentNotification` が favourite 通知を Misskey の `reaction` 型で見せるための固定フォールバック（`notification.reaction ?? "⭐"`）を持っており、Misskey の Like リアクションが favourite 扱いに落ちた結果それが表示されていた、というのがコード上の事実。元の実装意図までは断定できないが、**旧状態は「Like のリアクション値は未対応・誤って favourite に変換」であり、リアクション通知の実装として扱うべきではない**。

なお逆方向（milight → Misskey）の Unicode リアクションは `EmojiReact` として送られ、Misskey の `reactions` と通知に正しく反映された。
milight のお気に入りは `Like` として送られ、Misskey では ❤ リアクションになる（Misskey はお気に入りを連合させないため、片方向の非対称は upstream の仕様）。

### 2. Misskey からの返信が milight でスレッドにつながらない → 修正済み

Misskey から milight の Note に返信すると、milight に Note は保存され `reply` 通知も届く。
しかし milight の API では:

- 返信側 Note: `replyId: null`（`in_reply_to_id` カラムが空）
- 親 Note: `repliesCount: 0`
- `POST /api/notes/replies` … `[]`、`POST /api/notes/children` … `[]`
- D1 `posts`: `in_reply_to_uri` は Misskey の Note URI で埋まっているが `in_reply_to_id` は NULL

原因: `src/ap/inbox.ts:467-490` の `handleCreate` が `in_reply_to_uri` だけを INSERT し、親を `findPostByUri` で解決して
`in_reply_to_id` を入れていない。`src/ap/resolve.ts:192` の `persistNote` も同様。通知側の `notifyRemoteNote` は URI を使って
別途解決しているため、通知だけが出てスレッド表示が空になる。逆方向（milight → Misskey）は
`replyId` / `reply` / `repliesCount` / `notes/replies` / `reply` 通知がすべて正しく動いた。

### 3. プロフィール更新が相互に伝わらない

実測（アカウント作成直後）:

- milight が返す Actor 文書には `name` / `summary` はあるが `icon` / `image` / `attachment` / `published` は無い
- milight から見た Misskey ユーザー: `name` / `description` / `avatarUrl` / `followersCount` / `followingCount` などが返る
- Misskey から見た milight ユーザー: `description: null`、`updatedAt: null`、`followersCount` / `followingCount` は反映が非同期（直後は 0、後で 1 になることを確認）

更新の実測:

- **Misskey → milight**: Misskey で `i/update`（name / description）すると `Update(Person)` が milight に届く（D1 `activities` に `type=Update`, `object.type=Person`, `name`, `summary`, `icon` 付きで記録される）。しかし milight の `users/show` も `ap/show` も古い name / description のまま。`src/ap/inbox.ts:665` の `handleUpdate` が `object instanceof Note` 以外を即 return しているため。
- **milight → Misskey**: milight で `i/update` すると `https://milight.test/users/<name>` の Actor 文書の `name` / `summary` は更新される。しかし Misskey の `users/show` も `ap/show` も古い表示のまま。milight はプロフィール更新時に `Update(Person)` をフォロワーへ送っておらず（`src/routes/misskey/users.ts:419` の `i/update` と `src/ap/outbound.ts`）、Misskey もキャッシュを再取得しない。

### 4. Follow は通るが、milight 側の Follow 通知が欠ける → 修正済み

- Misskey → milight の Follow: milight が自動承認し、Misskey 側には `follow` 通知が出る（Misskey の挙動として正しい）。milight 側には受信フォロワーを知らせる `follow` 通知が出ない。
- milight → Misskey の Follow: Misskey は自動承認して milight に `Accept` を返し、Misskey 側には `follow` 通知と、milight からの `Accept` に対応する `followRequestAccepted` 通知が出る。milight 側には `followRequestAccepted` 通知が出ない。
- 原因候補: `src/ap/inbox.ts:144-216` の `handleFollow` は自動承認時に通知を作らず、`src/ap/inbox.ts:258-300` の `handleAccept` も通知を作らない。ロック済みアカウントの `receiveFollowRequest` とローカル API 経由の通知（`src/routes/misskey/social.ts:265` 付近）だけが実装されている。

なおフォロー/フォロワー一覧・関係（`isFollowing` / `isFollowed`）・Undo は双方向で正しく反映された。

### 5. リアクション・リノート・引用のその他

- **純リノート**: 双方向で配送、タイムライン表示、相手側の `renote` 通知、元 Note の `renoteCount` 増加を確認。
- **リノート解除（milight → Misskey）**: `notes/unrenote` 後、Misskey のタイムラインからは約 5 秒で消え、通知は残る（Misskey の通常挙動）。ただし Misskey の元 Note の `renoteCount` は 1 のまま残った（その後引用リノートで 2 になった）。Misskey 側 DB の `note.renoteCount` も同値。milight の `sendUndoAnnounce`（`src/ap/outbound.ts:462`）が埋め込み `Announce` を送る形と、Misskey のカウンタ更新の相性の可能性がある。逆方向は `renoteCount` も 0 に戻り正常。
- **引用リノート**: 双方向で配送・`quote` 通知を確認。Misskey が milight の Note を引用すると、Misskey が本文に `RE: <引用元 URL>` の `quote-inline` を埋め込み、milight はそれをサニタイズして保持する（milight の `text` は `"元テキスト\n\nRE: [URL](URL)"` になる）。milight が Misskey の Note を引用した場合は Misskey 側で通常の引用 Note（`renoteId` 付き）として表示された。
- **メンション**: 双方向で配送・`mention` 通知を確認。
- **followers 限定 Note**: 双方向で配送され、milight 側では非フォロワーの `notes/show` が 404、ホーム/グローバルタイムラインにも出ない。Misskey 側では非フォロワーへの `notes/show` は 200 だが `text: null` で本文は返さず、タイムラインにも出ない（upstream Misskey の挙動）。
- **削除**: 公開 Note の Delete は双方向で相手のタイムラインから消えることを確認済み。

## カスタム絵文字とメディアの詳細（追加検証）

検証のため、lab の milight D1 で `alice` を `is_admin=1` に直接更新して `admin/emoji/*` を呼び出した（milight には現状 admin を作る API/CLI がない）。
また、Misskey のアップロードが `EACCES` で失敗したため、lab の Misskey ボリュームを書き込み可能な bind mount に修正してから検証した。

### 6. カスタム絵文字は Note 内・milight → Misskey のリアクションまで正常、Misskey → milight のリアクションだけ壊れる → 修正済み（不具合 1 と同じ修正）

以下は修正前の観測。修正後は Misskey からの `:mkemo...:` も milight の `reactions` に保存され、`reactionEmojis` に画像 URL が入り、通知も同じ shortcode になる（`lab/e2e/reactions.test.ts` で確認）。

- **登録・配信**: milight で PNG をアップロードして `admin/emoji/add` すると `/api/emojis` に載り、`https://milight.test/files/<id>` が `image/png` で取得できた。Misskey でも同様に `admin/emoji/add` で登録できた。
- **milight の Note に milight の絵文字 `:labelemo...:`**: Misskey 側の Note は `emojis: { "labelemo...": "https://milight.test/files/<id>" }` を持ち、画像 URL も 200 で取得できた。milight の `notes/show` では `emojis` マップが返る（`notes/create` の `createdNote.emojis` だけ空 `{}` だった）。
- **Misskey の Note に Misskey の絵文字 `:mkemo...:`**: milight 側の Note は `text` に `\u200b:mkemo...:\u200b` の形で保存され、`emojis: { "mkemo...": "https://misskey.test/files/<id>" }` が返り、画像 URL も 200 で取得できた。
- **milight → Misskey のカスタム絵文字リアクション**: milight が `notes/reactions/create` に `reaction: ":labelemo...:"` を渡すと、Misskey の Note は
  `reactions: { ":labelemo...@milight.test:": 1 }`、`reactionEmojis: { "labelemo...@milight.test": "https://milight.test/files/<id>" }` になり、通知も `reaction: ":labelemo...@milight.test:"` が届いた。Undo で約 6 秒後に Misskey 側のリアクションが消えることも確認。
- **Misskey → milight のカスタム絵文字リアクション**: Misskey で `:mkemo...:` を付けると、milight に届く Activity は Unicode と同じく `Like` で、`content: ":mkemo...:"`、`_misskey_reaction: ":mkemo...:"`。milight はやはり favourite として処理するため、
  - `notes/show`: `reactions: {}`, `reactionCount: 0`
  - `notes/reactions`: `[]`
  - 通知: `type: "reaction"`, `reaction: "⭐"`（実際は `:mkemo...:`）
  - Misskey 側でリアクションを消しても milight 側に変化なし
  - milight の D1 `reactions` テーブルにも行なし

カスタム絵文字リアクションの milight → Misskey が動くのは、milight が `EmojiReact` を送り、Misskey が送信元のリモート絵文字を解決できるため。Misskey → milight は `Like` の `content` / `_misskey_reaction` を `EmojiReact` と同様に扱う必要がある（不具合 1 と同じ修正対象）。

### 7. Misskey のアバターが milight に表示されない

- milight でアバター画像をアップロードして `i/update { avatarId }` すると、milight の Actor 文書に `icon: { type: "Image", url: "https://milight.test/files/<id>" }` が入り、Misskey 側のリモートユーザー `avatarUrl` は `https://misskey.test/proxy/avatar.webp?url=...&avatar=1` になった。実際にその URL を取得すると `200 image/webp`（プロキシされた画像）が返る。
- Misskey でアバターを設定すると、Misskey の Actor 文書には `icon: { type: "Image", url: "https://misskey.test/files/<id>", sensitive: false, name: null }` が入る。しかし milight 側の `users/show` は `avatarUrl: "https://misskey.test/identicon/<user>%40misskey.test"`（Misskey の identicon フォールバック）のまま。milight の D1 `actors.icon_url` も NULL。
- 原因: `src/ap/parse.ts:76-77` の `parseRemoteActor` が `actor.iconId?.href` / `actor.imageId?.href` を使っている。Fedify の `iconId` は埋め込み `Image` の `id` を返すため、Misskey のように `url` だけを持つ `icon`（`id` なし）では `null` になる。`getIcon()` の `url` を見るか、`icon` オブジェクトの `url` を読む必要がある。バナー（`image`）も同じ経路。
- Misskey → milight のプロフィール更新が反映されない問題（上記 3）と合わせ、Misskey 側のアバター変更も milight には届かない。

### 8. 添付メディアの alt テキストと `files[]` の形が Misskey と噛み合わない

**milight → Misskey**

- milight のアップロードは `name: "ml_photo.png"`、`comment: "alt text from milight"`、`properties: { width: 64, height: 48 }`、`type: "image/png"` を返す。
- それを `fileIds` に指定して Note を作ると、Misskey 側の Note は `files[0]` が
  `{ name: "01MA....png", comment: "ml_photo.png", type: "image/png", properties: { width: 64, height: 48 }, isSensitive: false, size: 0 }` になった。
  Misskey はリモート画像を自分の `https://misskey.test/files/webpublic-...` に取り込み（元画像と同じ 165 bytes、`image/png`）、`thumbnailUrl` は `misskey.test/proxy/static.webp?...` を返す。寸法・型は正しく伝わっている。
- **alt テキストが `comment` に来ず、元のファイル名が alt 扱いになっている**。milight の `buildNoteAttachments`（`src/ap/attachments.ts`）が ActivityPub `attachment.name` に `file.name` を入れており、`file.caption`（アップロード時の `comment`）を送っていないため。ActivityPub の `name` は alt text 相当で、Misskey はそれを `comment` にマップする。
- 参考: milight 側で `sensitive: true` を付けて投稿した画像は、Misskey 側で `files[0].isSensitive: true` になった（Note の `cw` は null）。

**Misskey → milight**

- Misskey のアップロードは `name: "mk_photo.png"`、`comment: "alt text from misskey"`、`properties: { width: 40, height: 30 }` を返す。
- Misskey が送る ActivityPub の `attachment` は
  `{ type: "Document", mediaType: "image/png", url: "https://misskey.test/files/<id>", name: "alt text from misskey", width: 40, height: 30, sensitive: false }`。
- milight 側の Note は `files[0]: { name: "alt text from misskey", comment: null, type: "image/png", properties: { width: 40, height: 30 }, size: 0, url: "https://misskey.test/files/<id>" }` になった。D1 `post_attachments` には `media_type=image/png`, `name="alt text from misskey"`, `width=40`, `height=30` が保存されている。元ファイル URL は直接 200 `image/png`（112 bytes）で取得できた（milight はリモート画像をコピーせず直リンク）。
- 寸法・型・alt テキストの取得自体はできているが、**API の `files[]` では alt テキストが `name` に入り `comment` が null** になる。Misskey クライアントは添付の alt テキストを `comment` として扱うため、公式 Misskey クライアント上では alt が表示されない可能性が高い。milight の `presentAttachment`（`src/api/misskey/present.ts:71-90`）が `comment: null` 固定で、リモート添付の `name` をそのまま `name` に返しているため。
- milight の `notes/create` レスポンスでも、アップロード時に `comment` を付けたファイルの `files[].comment` が null、`size` が 0 になっていた（`presentAttachment` が Note 添付用にメタデータを落としている）。

**メディアプロキシなど**

- milight の `/proxy/:variant?url=...` は Misskey の画像ファイルを取得して `200 image/png` で返し、`http://127.0.0.1/...` のようなプライベート宛先は `400 {"error":"invalid url"}` で拒否した。
- Misskey は milight のアバターを `/proxy/avatar.webp` に、リモート添付のサムネイルを `/proxy/static.webp` に変換して返す。milight は受信した Misskey 添付をコピーせず、リモート URL をそのまま `files[].url` に出す。

## 修正記録（2026-12-20 追記）

不具合 1・2・4 と、1 と同じ原因だったカスタム絵文字リアクション（6）を修正した。

- **1 / 6（Misskey のリアクション受信）**: `src/ap/inbox.ts` の `handleLike` を上流 Misskey と同じ扱いに変更し、**すべての受信 `Like` をリアクションとして処理**するようにした。上流の `ApInboxService.like()` は `reactionService.create(actor, note, activity._misskey_reaction ?? activity.content ?? activity.name)` を呼び、値が無ければ `ReactionService` のフォールバック `\u2764`（❤）になる。`Like` が favourite になることはない（Misskey の favourite はローカル専用で連合しない）。milight では `_misskey_reaction` → `content` → `name` の順で解決し、無ければ `\u2764` を保存する。`handleEmojiReact` と共通の保存・通知処理に統合し、カスタム絵文字の `tag` も取り込む。`src/db/tables/emoji-reactions.ts` に `findReactionByUri` を追加し、`handleUndo` で `Undo{Like}` の URI または埋め込み `Like` からリアクションを削除する（旧実装で favourites に入った行の Undo も従来どおり処理）。なお favourite 通知を `reaction` 型で見せる固定の `⭐` フォールバックは残っているが、これは Like から読み取ったリアクション値ではない。
- **2（受信返信のスレッド）**: `src/ap/inbox.ts` の `handleCreate` と `src/ap/resolve.ts` の `persistNote` で、`inReplyTo` の URI から親 Post を引き `in_reply_to_id` を保存するように変更。
- **4（Follow 通知）**: `handleFollow` の自動承認時にローカルユーザーへ `follow` 通知を作成し、`handleAccept` で pending → accepted に遷移したときだけローカルフォロワーへ `followRequestAccepted` 通知を作成するように変更（重複 Accept では通知しない）。

回帰テスト:

- `test/ap/federation.ap-test.ts` に Like リアクション（Unicode・カスタム絵文字・content なし Like の ❤ フォールバック・Undo）、受信返信の `in_reply_to_id` と通知、Follow / Accept 通知のテストを追加。48 tests passed。
- `lab/e2e/` に `reactions.test.ts`（実際の Misskey からの Unicode / カスタム絵文字リアクションと Undo）と `replies.test.ts`（実際の Misskey からの返信）を追加し、`follow.test.ts` に Follow 通知の確認を追加。ラボ E2E は 6 files / 12 tests passed（約 40 秒）。
- 既存の Workers テスト 28 files / 333 tests passed、型検査・lint も通過。

この追記時点で未修正の主な差分は **3（プロフィール更新の伝播）**、**7（Misskey のアバターが milight で identicon になる）**、**8（添付メディアの alt テキスト / `files[]` の形）**、**5（Misskey 側の `renoteCount` が Undo Announce 後に残る）**。

## 固定値・部分実装の棚卸し（2026-12-20）

「エンドポイントが登録されている」「レスポンスが返る」ことは実装済みの根拠にしない。ソースを確認した結果、以下は固定値・空配列・未追跡値で一部または全部を満たしており、**実装済みとして数えない**（必要なら △ や未実装として扱う）。

| 箇所                                        | 実態                                                                                                                                                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST/GET /api/pinned-users`                | 常に `[]` を返す。ピン留め設定・保存が無く、実質未実装                                                                                                                                                                                 |
| `POST/GET /api/federation/instances`        | following/followers 数・NodeInfo キャッシュ等は実データだが、`isSuspended` / `isSilenced` / `isBlocked` / `isMediaSilenced` は常に false、`suspensionState` は常に `"none"`。`blocked` / `suspended` / `silenced` フィルタは常に空配列 |
| `POST/GET /api/charts/user/notes`           | 日別の note/reply/renote は集計するが `withFile` は常に 0。`span=hour` を渡しても同じ日別系列を返す                                                                                                                                    |
| `POST/GET /api/charts/user/following`       | 増加数は実データだが `dec` は常に 0。`span=hour` も同じ日別系列                                                                                                                                                                        |
| `POST/GET /api/notes/featured`              | featured / ピン留めではなく「最新の公開ローカル Note」を返す。`channelId` 指定は常に `[]`                                                                                                                                              |
| `POST/GET /api/notes/search-by-tag`         | 基本のタグ検索は動くが `poll: true` は常に `[]`                                                                                                                                                                                        |
| `POST /api/notes/state`                     | Favourite 状態は実データ、スレッドミュートは常に `false`                                                                                                                                                                               |
| `POST /api/users/relation`                  | `isRenoteMuted` 等の一部フィールドは固定値                                                                                                                                                                                             |
| `POST /api/i/registry/scopes-with-domain`   | 保存スコープは返すが `domain` は常に `null`                                                                                                                                                                                            |
| `presentNotification` の `reaction ?? "⭐"` | favourite 通知を Misskey の reaction 通知として表示するための固定値。Like から解析した値ではない（今回の修正後も favourite 通知用に残る）                                                                                              |
| `presentDriveFile` / Note の `files[]`      | `md5: ""`、`blurhash: null`、`thumbnailUrl` は元ファイル URL と同じ、Note 添付では `size: 0`・`comment: null` 固定（実ファイルや alt テキストを反映していない）                                                                        |
| `serializeUser`                             | `avatarBlurhash` / `bannerBlurhash: null`、`avatarDecorations: []`、`isSilenced` / `isSuspended: false`、`onlineStatus: "unknown"`、`badgeRoles: []`、`verifiedLinks: []` は固定または未実装                                           |
| `MISSKEY_POLICIES`                          | 全ユーザー共通の固定値（コードにも TODO あり）。ロール・ユーザー単位の実ポリシーではない                                                                                                                                               |
| Mastodon `instance` / `relationships`       | 連絡先・ルール・サムネイル・言語・一部 stats はプレースホルダー。relationships の `showing_reblogs` / `notifying` / `languages` / `domain_blocking` 等は固定値（コードに TODO あり）                                                   |
| ストリーミング                              | Misskey 向けの純リノートは流すが Mastodon の reblog wrapper は未実装で `mastodon: null`。delete / direct / list / hashtag ストリームは未実装（コードに TODO あり）                                                                     |

空配列や `false` が「機能が存在しない場合の正しい既定値」であるものもある。ただしそれはその機能の実装ではないので、実装済みの根拠にはしない。

## 未検証・今回の範囲外

- リアクション受け入れ設定（`reactionAcceptance`）、投票（Question）、動画・音声などの非画像メディア
- `specified` / direct の配送、ブロック・ミュート・通報・Move など（既知の未実装項目を含む）
- プロフィールのバナー、プロフィール項目（fields）、カスタム絵文字を使ったプロフィール表示
- 長期的なキャッシュ更新・再試行・複数人での同時配送

再現手順は [README.md](./README.md) のラボ起動と curl 例を参照。検証で作った使い捨てアカウントや Note を消す場合は `bun run lab:reset` → 再起動 → `bun run lab:bootstrap`。

## 追記（2026-12-20）: 連合配送・参照解決・プロフィール・メディアの修正

上記 3 / 7 / 8 の差分と配送の欠落を修正し、実 Misskey ラボで再検証した。

- **direct / 非フォロワーへの返信・メンション**: `sendPostCreate` が direct を `canAnnounceToFollowers` で落としていた問題を修正し、`visible_actor_ids` の各 Inbox へ個別配送するようにした。公開・home・followers はリモートフォロワーに加え、返信先作者・引用先作者・メンション先へ明示配送し、フォロワーとの重複を除く。Create / Update / Delete すべてに適用し、リモートフォロワー 0 人でも宛先があれば送る。`lab/e2e/delivery.test.ts` で非フォロワーへの reply / mention / direct の通知到達を確認。
- **未取得 Note の参照解決**: 受信 Announce / 引用 / 返信 / Like / EmojiReact の対象が DB に無い場合、`resolveRemote` で取得・保存してから処理する。未知 Note の純リノートと引用が milight に取り込まれ、引用の `renoteId` / 関係・通知も保存されることを確認。
- **受信 direct の宛先**: `to` / `cc` の Actor URI を `visible_actor_ids` に反映し、Mention タグが無い direct でも受信者に見えるようにした。
- **プロフィール更新**: 受信 `Update(Person)` を `actors` に反映（name / summary / icon / image / fields / locked）。Milight の `i/update` / Mastodon プロフィール更新からリモートフォロワーへ `Update(Person)` を送信。Misskey の `icon: { type: "Image", url }` からアバター URL を抽出できるようにした（`getIcons`/`getImages` の `url` を参照）。双方向で name / description / avatar が反映されることをラボ E2E で確認。
- **添付メディア**: 送信時は AP `Image.name` にアップロード filename ではなく alt テキスト（`files.caption`）を入れ、添付ごとの `sensitive` も出力。受信時は `Image.name` を alt として保存し、Misskey API では `files[].name` に URL 由来のファイル名、`files[].comment` に alt、local 添付は実サイズ、remote 添付は `size: 0` を返すようにした。Mastodon の `description` にも alt を出し、`files[].size`/`comment` と alt の双方向伝播をラボで確認。

## 追記（2026-12-20）: リモートカスタム絵文字の表示とプロフィール再取得

- **リモートカスタム絵文字リアクション**: 受信時は `:name:` のまま保存していたため、Misskey クライアントの `reactionEmojis[name@host]` 解決と一致しなかった。`canonicalInboundReaction()` で `:name@actor-host:` に正規化し、`reactionEmojis` を `name@host` キーで返すよう修正（旧形式の保存行もビュー側で解決）。
- **画像が見えない原因**: Misskey.io の絵文字配信 URL は `Content-Type: application/octet-stream` の APNG を返すため、`/proxy/:variant` が `IMAGE_TYPES` 不一致で 404 にしていた。プロキシ側で本文を 10MB 上限付きで読み、`detectImageType` の magic bytes 判定で PNG/JPEG/GIF/WebP/AVIF のみを `image/*` として返すよう修正。加えて `/emoji/name@host.webp` がリモート絵文字を同じプロキシへリダイレクトするようにした（通知アイコン等の `/emoji/` 参照用）。
- **`federation/update-remote-user`**: 既知のリモート Actor を認証付きで再取得するエンドポイントを実装。Fedify の `remoteDocument` KV キャッシュを対象 Actor について無効化してから `resolveRemote` するため、キャッシュ中の古いプロフィールでも更新される。ラボ E2E で再取得・400（ローカルユーザー）・404（未知 ID）を確認。
