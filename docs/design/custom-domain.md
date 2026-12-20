# 独自ドメイン対応（全体像）

対象は `INSTANCE_ORIGIN`（canonical origin）、Cloudflare の `domains`、
WebAuthn の RP ID。パスキー / ROR の詳細は [auth.md](./auth.md) を参照。
セキュリティ上の既存課題は [security.md](./security.md) の S-19 / S-24。

## 0. 先に決めること

**canonical origin と RP ID は、最初のアカウント・投稿・アップロード・
パスキー登録より前に確定してください。**

Actor URI、投稿 URI、メディア URL、OAuth の audience は「生成した時点の
origin」で保存されます。あとから `INSTANCE_ORIGIN` を変えると、既存データは
旧ドメイン、新規データは新ドメインを指す split-brain になります。ROR で
移行できるのは同じ RP ID を使う別オリジンだけで、保存済みの URI は移行
できません。

## 1. 運用モード

### A. 所有ドメインを canonical にする（推奨）

```ts
production: {
  origin: "https://milight.example.com",
  domains: ["milight.example.com"],
  workersDev: false,
  passkey: { rpId: "milight.example.com", rpName: "milight" },
}
```

- 配信オリジンは1つ。ROR は不要（RP ID とページオリジンが一致）。
- workers.dev は配信されない。旧 workers.dev の URL・クライアント設定は
  404 になる。
- データ作成前にこの形へ切り替えられるなら、これが最も単純。

### B. workers.dev を canonical にしたまま所有ドメインを alias にする

```ts
production: {
  origin: "https://milight.example.workers.dev",
  domains: ["milight.example.com"],
  workersDev: true,
  passkey: {
    rpId: "milight.example.workers.dev",
    allowedOrigins: ["https://milight.example.com"],
  },
}
```

- 既存の URI / OAuth / メディア URL は workers.dev のまま。
- 所有ドメインは完全な alias として動く（WebFinger / Actor / OAuth は
  canonical の ID を返す。§5 参照）。
- パスキーは workers.dev の RP ID に固定。所有ドメインから使う場合は
  `https://milight.example.workers.dev/.well-known/webauthn` が所有ドメインを
  related origin として返す。
- 長期的には canonical が workers.dev のまま残る。RP ID も workers.dev に
  固定される。

### C. 所有ドメインを canonical、workers.dev を alias にする

```ts
production: {
  origin: "https://milight.example.com",
  domains: ["milight.example.com"],
  workersDev: true,
  passkey: {
    rpId: "milight.example.com",
    allowedOrigins: ["https://milight.example.workers.dev"],
  },
}
```

- 新規データは所有ドメイン。workers.dev は ROR でパスキーも共有できる。
- 既存データが workers.dev で作られている場合は §4 の split-brain が起きる。
  **データ作成前の移行でのみ使う**。

## 2. 設定一覧

| 設定 | 焼き込まれる binding | 用途 |
|---|---|---|
| `origin` | `INSTANCE_ORIGIN` | 正規オリジン。Actor / WebFinger / OAuth issuer / メディア URL |
| `domains` | —（`cf` の `domains`） | 所有ドメインのアタッチ。HTTPS で配信 |
| `workersDev` | —（`cf` の `workersDev`） | workers.dev を残すか。`domains` 設定時の既定は `false` |
| `passkey.rpId` | `PASSKEY_RP_ID` | RP ID。既定は `origin` のホスト名 |
| `passkey.rpName` | `PASSKEY_RP_NAME` | 認証器に表示する名前。既定は `instanceName` |
| `passkey.allowedOrigins` | `PASSKEY_ALLOWED_ORIGINS` | WebAuthn の追加許可オリジン（JSON 配列） |

ビルド時のガード:

- `origin` が workers.dev でもアタッチ済みドメインでもない → 失敗
  （所有ドメインを `origin` にしたのに `domains` へ入れ忘れた場合）
- `domains` があるのに `workersDev: false` で `origin` がアタッチ先でない → 失敗
- `workersDev: false` なのに `domains` が空 → 失敗
- 許可オリジンは https（loopback を除く）かつパスなしのみ

## 3. 実装済み

- Cloudflare `domains` / `workersDev` と上記ガード
- WebAuthn の RP ID / RP Name / Allowed Origins / Related Origins
- `/.well-known/webauthn`（RP ID のホストのみ、カバー済みオリジンは除外）
- ROR 非対応ブラウザでの正規オリジンへの誘導
- OAuth の canonical origin への書き換え（既存実装。alias でも動作確認済み）
- alias での WebFinger / Actor / HTML / NodeInfo / meta の配信（確認済み）

## 4. origin が焼き込まれるデータ

| データ | 保存場所 | 生成タイミング | origin 変更時 |
|---|---|---|---|
| ローカル Actor | `actors.uri` / `url` / `inbox_url` / `outbox_url` / `followers_url` / `following_url` / `liked_url` / `featured_url` | アカウント作成時 | 既存行は旧 origin のまま。`ensureLocalActor` は既存行を更新しない |
| ローカル投稿 | `posts.uri` / `url` | 投稿作成時 | 既存投稿は旧 origin のまま |
| メディア | `files.url` | アップロード時（`fileUrl(auth.origin, id)`） | 既存ファイルは旧 origin の絶対 URL のまま |
| Follow / Announce | `follows.uri` / `announces.uri` | アクティビティ作成時 | 既存行は旧 origin のまま |
| OAuth アクセストークン | `OAUTH_KV` | トークン発行時 | audience が `https://<旧 origin>/api` のため **401**。再認可が必要 |
| ログインセッション | D1 + `milight_session` Cookie | ログイン時 | Cookie は host-only。別オリジンでは再ログイン |
| パスキー | `webauthn_credentials` | 登録時 | RP ID が変わると無効。ROR では移行不可 |

補足:

- `files.url` は保存値なので、旧ホストを配信し続けない限り古い URL は切れる。
  所有ドメインを canonical にした直後のアップロードから新 URL になる。
- ローカル Actor の URI は `createLocalActor` で一度だけ書き込まれ、
  `ensureLocalActor` は既存行をそのまま返す。origin を変えても既存ユーザーは
  旧 URI のまま。新規ユーザーだけ新 URI になり、同一インスタンス内に
  2つの Actor 名前空間ができる。
- 既存投稿の `posts.uri` は旧 origin のまま。一方、Actor ドキュメントは
  `INSTANCE_ORIGIN` から `id` を組み立てるため、旧 URI を参照したリモートが
  取得する Actor の `id` は新 origin になる。この不一致は連合側で問題になる。

## 5. 併存時の挙動（確認結果）

`INSTANCE_ORIGIN=https://custom.example`、alias を `https://alias.example` と
した一時統合テストでの確認結果。

| リクエスト | alias での結果 |
|---|---|
| `GET /.well-known/webfinger?resource=acct:alice@custom.example` | 200。`subject` は canonical、`self` も canonical |
| `GET /users/alice`（activity+json） | 200。Actor ドキュメントは canonical の `id` |
| `GET /users/alice`（html） | 200 |
| `GET /.well-known/oauth-authorization-server` | 200。`issuer` / endpoints / resource は canonical |
| `GET /api/v1/instance` | 200。`uri` / `streaming_api` は canonical |
| `GET /api/meta` | 200。`uri` は canonical |
| OAuth 同意 GET / POST | 同意 Cookie は alias の host-only で発行。承認後 `iss` は canonical |
| OAuth トークン交換 | 200。`resource` は canonical |
| OAuth アクセストークンで `/api/i` | alias / canonical とも 200（同じ `INSTANCE_ORIGIN` の間） |
| `INSTANCE_ORIGIN` を別 origin に変更 | 旧トークンは 401 |
| `/files/:id` | どのアタッチ先でも 200（保存 URL はアップロード時の origin） |
| `/.well-known/webauthn` | RP ID のホスト以外は 404 |

つまり alias は API / WebFinger / OAuth について実質的に動く。ただし保存済み
URL と ID は canonical 固定で、alias 側の WebFinger も canonical を返す。
「どちらでも使える」 = 「どちらが正規かが消える」ではない。

## 6. クライアント別の注意

- **ブラウザ**: パスキーは ROR。ページのホストが RP ID にカバーされない場合、
  `getClientCapabilities().relatedOrigins` を見て非対応ブラウザを誘導する。
- **Misskey 公式クライアント**: `signin-with-passkey` は呼び出し元のオリジンで
  WebAuthn を実行する。WebView 経由ならブラウザと同じ ROR の対象。ネイティブの
  WebAuthn API を使う場合は ROR ではなく Digital Asset Links（Android）/
  Associated Domains（iOS）が必要で、現状 `assetlinks.json` /
  `apple-app-site-association` は配信していない。所有ドメインを常用するなら
  アプリ側の関連付けファイル対応が別途必要。
- **Mastodon クライアント**: インスタンス URL を変えると再登録・再認可が
  必要。OAuth discovery の `issuer` は常に canonical なので、alias の URL を
  インスタンスとして登録し、`issuer` の完全一致を検証する厳格なクライアントは
  失敗しうる。クライアントには canonical を渡すのが安全。
- **Misskey フロントエンド**: `frontend/client.json` の `instanceUrl` は空の
  ままにする。固定すると片方のドメインに縛られるため、複数オリジン運用では
  設定しない。
- **旧 workers.dev を登録済みのクライアント**: `workersDev: false` にすると
  接続先が 404 になり、自動移行はない。移行期間は `workersDev: true` にして
  alias として残すか、利用者に URL 変更を周知する。

## 7. Cloudflare / DNS / TLS チェックリスト

- [ ] ゾーンが同じ Cloudflare アカウントにある（`domains` の前提）
- [ ] `domains` に apex / サブドメインを追加し、`cf deploy` で反映
- [ ] DNS レコードと証明書が自動作成されたことを確認
- [ ] Always Use HTTPS を有効化（任意で HSTS）
- [ ] `workersDev` の最終状態を決める（`false` なら旧 URL は 404）
- [ ] `previewUrls: false` のまま（既存設定）
- [ ] ワイルドカードが必要なら `domains` では不可。routes 方式の追加実装が必要
- [ ] キャッシュ: ROR は 1 時間、well-known / NodeInfo もエッジキャッシュ
      される。切替直後は旧ドキュメントが残りうる

## 8. セキュリティ

- `passkey.allowedOrigins` は RP ID のパスキーを使えるオリジンそのもの。
  設定ミスはフィッシング面に直結する。自インスタンスの配信オリジンだけを書く。
- `milight_session` は host-only。複数オリジンでログイン状態は共有されない。
  共有したければ親ドメイン Cookie が必要だが、workers.dev とは registrable
  domain が違うため不可能。`__Host-` 化は未対応（S-24）。
- OAuth の同意 Cookie は `__Host-` で host-only。alias でも動作する（確認済み）。
- CORS は `/api/*` などで `*`、Cookie 認証は使わない。CSRF は同一オリジンの
  フォームのみを対象にしている。
- `INSTANCE_ORIGIN` 未設定時はリクエストの Host にフォールバックする（S-19）。
  本番では必ず設定する。Queue は Host がないため localhost に落ちる。

## 9. 移行手順

### 新規構築

1. ゾーンとドメインを用意する。
2. `config.ts` の `origin` / `domains` / `workersDev` / `passkey` を確定する。
3. `cf deploy` で DNS・証明書・Worker を反映する。
4. 所有ドメインで `/health`、`/.well-known/nodeinfo`、
   `/.well-known/oauth-authorization-server` を確認する。
5. 最初のアカウントとパスキーを登録する（この時点で RP ID が固定される）。

### 既存インスタンスの origin 変更

データがある場合、単に `origin` を変えると §4 の split-brain になる。選択肢は:

1. **旧 origin を残す**: `workersDev: true` のまま所有ドメインを alias にし、
   canonical は変えない（モード B）。既存データはそのまま。パスキーは
   `passkey.rpId` を旧ホストに固定し、所有ドメインを `allowedOrigins` に入れる。
2. **移行する**: 旧ドメインを配信し続けたうえで、`actors` / `posts` / `files` /
   `follows` / `announces` の origin を含む列を一括更新し、リモートには
   `Move` / `alsoKnownAs` を送る。ただしリモートのキャッシュは残る。
   現状 `Move` の送信実装はない。
3. **新規インスタンス扱い**: 旧データを捨てる。非 production の現状では
   これが最も単純。

canonical を変える場合は OAuth の再認可が必要（アクセストークンの audience が
変わる）。旧ホストを残すモード B では canonical を変えないので、既存トークンは
そのまま使える。メディアは旧ホストを残す限り旧 URL で取得できる。

## 10. 未対応 / TODO

- [ ] workers.dev → canonical への 301 / リダイレクトは未実装
- [ ] origin 変更時のデータ移行 SQL / 管理手段は未実装（管理 API / CLI は
      作らない方針）
- [ ] ActivityPub の `Move` / `alsoKnownAs` 送信は未実装
- [ ] ネイティブパスキー向け `assetlinks.json` /
      `apple-app-site-association` は未実装
- [ ] alias ごとの OAuth issuer は持たない（canonical 固定）
- [ ] `INSTANCE_ORIGIN` の本番必須化（起動時 fail）は未実装（S-19）
- [ ] `files.url` は保存値。表示時に origin から組み立てる方式ではない
- [ ] 独自ドメインの E2E（Playwright / cf）は未整備

## 11. 参考

- [WebAuthn Level 3 §5.11 Related Origin Requests](https://www.w3.org/TR/webauthn-3/#sctn-related-origins)
- [passkeys.dev — Related Origin Requests](https://passkeys.dev/docs/advanced/related-origins/)
- [Cloudflare Workers — Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- [auth.md](./auth.md) — パスキー / ROR の実装
- [security.md](./security.md) — S-19 / S-24
