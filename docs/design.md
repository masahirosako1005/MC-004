# 設計書 — 旅の続きパスポート

- 版：1.0（**人間による承認済み**、2026-11-09）
- 改訂履歴：0.1 初版／0.2 初回来訪でも特典を出すこと、デモ用利用者の用意を確定／1.0 承認
- 作成日：2026-11-09
- 対応する要件：[requirements.md](requirements.md) 版 1.2（15 章を追加）

---

## 1. 全体構成

```
[PC ブラウザ（スマホ表示モード）]
        │  HTTP（127.0.0.1:3000）
        ▼
[Node.js サーバー（標準モジュールのみ）]
   ├─ 静的ファイル配信（public/）
   ├─ JSON API（/api/...）
   └─ node:sqlite ── data/app.db（ローカルファイル）
```

| 層 | 技術 | 備考 |
|---|---|---|
| サーバー | Node.js v24、標準モジュール（`http`, `crypto`, `fs`, `path`） | フレームワークは使わない |
| DB | `node:sqlite`（Node.js 内蔵） | 外部インストール不要 |
| フロント | HTML / CSS / JavaScript（フレームワークなし、1 ページ構成） | ビルド不要 |
| QR | jsQR（読み取り）、qrcode-generator（生成） | `public/vendor/` に配置。外部 CDN は使わない |
| テスト | `node:test`（Node.js 内蔵） | 追加ライブラリ不要 |

- 待ち受け：`127.0.0.1:3000`（PC からのみ接続）。
- 外部への通信は一切行わない。

## 2. フォルダ構成

```
server.js              起動処理
src/
  router.js            静的配信、CSRF チェック、API への振り分け
  api.js               各 API の処理と URL の対応表
  db.js                DB 接続・スキーマ作成・初期データ投入
  auth.js              パスワードのハッシュ化、セッション
  logic/
    dates.js           日付の扱い（実効日付、年月）
    levels.js          設定ファイルの読み込み・検証、スタンプ段階・アプリ段階の計算
    progress.js        来訪記録・ボーナス判定・回遊判定
  validate.js          入力値検証
  http-util.js         JSON 応答、エラー応答、本文の読み取り
public/
  index.html
  css/app.css          段階ごとの見た目（data-rank 0〜5）
  js/app.js            利用者画面（ハッシュによる画面切り替え）
  js/business.js       事業者画面
  js/qr.js             QR 読み取り・位置情報
  js/util.js           共通部品（要素生成、API 呼び出し）
  vendor/              jsQR, qrcode-generator
config/levels.json     スタンプ・アプリ段階の設定
data/
  seed.json            初期データ（架空。スポット名のみサンプルデータから）
  app.db               SQLite ファイル（git 管理外）
scripts/make-seed.js   サンプルデータからスポット名を取り込み seed.json を作る
tests/                 自動テスト
docs/                  要件定義書・設計書
```

## 3. 日付の考え方（重要）

- **実効日付** = 利用者のデモ用日付（設定されていれば）／なければ今日（日本時間）。
- 来訪の記録、1 日 1 回の判定、月ごとの季節の楽しみ、回遊の月次判定、「次やりたい」のお知らせは、**すべて実効日付**で行う。
- 実際の日時（`created_at`）も別に記録する。
- 日付は `YYYY-MM-DD`、年月は `YYYY-MM` の文字列で保存する。

## 4. データモデル

```sql
users(
  id INTEGER PK, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  nickname TEXT NOT NULL, demo_date TEXT NULL, created_at TEXT NOT NULL)

sessions(
  token_hash TEXT PK, user_id INTEGER NOT NULL REFERENCES users,
  expires_at TEXT NOT NULL)

businesses(
  id INTEGER PK, name TEXT NOT NULL, description TEXT)

spots(
  id INTEGER PK, name TEXT NOT NULL, business_id INTEGER REFERENCES businesses,
  description TEXT, lat REAL, lng REAL,
  code TEXT UNIQUE NOT NULL,            -- QR・コード入力に使う文字列
  revisit_coupon TEXT NOT NULL)         -- 再訪ボーナスの特典内容

seasonal_items(                         -- 季節の楽しみ
  id INTEGER PK, spot_id INTEGER NOT NULL REFERENCES spots,
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  title TEXT NOT NULL, description TEXT,
  is_limited INTEGER NOT NULL DEFAULT 0, -- 季節限定スポット・体験
  created_at TEXT NOT NULL)

routes(
  id INTEGER PK, name TEXT NOT NULL, description TEXT,
  route_coupon TEXT NOT NULL)           -- 回遊ボーナスの特典内容
route_spots(
  route_id INTEGER REFERENCES routes, spot_id INTEGER REFERENCES spots,
  PRIMARY KEY(route_id, spot_id))

wishes(                                 -- 次やりたい
  id INTEGER PK, user_id INTEGER NOT NULL REFERENCES users,
  seasonal_item_id INTEGER NULL REFERENCES seasonal_items,
  spot_id INTEGER NOT NULL REFERENCES spots,
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  memo TEXT, done_at TEXT NULL, created_at TEXT NOT NULL)

visits(
  id INTEGER PK, user_id INTEGER NOT NULL REFERENCES users,
  spot_id INTEGER NOT NULL REFERENCES spots,
  visit_date TEXT NOT NULL,             -- 実効日付
  lat REAL NULL, lng REAL NULL,         -- NULL = 位置不明
  method TEXT NOT NULL CHECK(method IN ('qr','code','demo')),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, spot_id, visit_date)) -- 1 日 1 回を DB で保証

route_completions(
  id INTEGER PK, user_id INTEGER NOT NULL REFERENCES users,
  route_id INTEGER NOT NULL REFERENCES routes,
  year_month TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(user_id, route_id, year_month)) -- 1 ルート月 1 回を DB で保証

rewards(                                -- 称号・特典
  id INTEGER PK, user_id INTEGER NOT NULL REFERENCES users,
  kind TEXT NOT NULL CHECK(kind IN ('stamp','route')),
  spot_id INTEGER NULL, route_id INTEGER NULL,
  stage INTEGER NULL, year_month TEXT NULL,
  title TEXT NOT NULL, coupon TEXT NOT NULL,
  used_at TEXT NULL,                    -- 使用済みにした日時
  created_at TEXT NOT NULL)
```

## 5. 設定ファイル（config/levels.json）

```json
{
  "stampStages": [
    { "visits": 1,  "name": "芽" },
    { "visits": 2,  "name": "若葉" },
    { "visits": 3,  "name": "つぼみ" },
    { "visits": 5,  "name": "花" },
    { "visits": 10, "name": "実り" }
  ],
  "appRanks": [
    { "completions": 1,  "name": "旅人" },
    { "completions": 2,  "name": "顔なじみ" },
    { "completions": 3,  "name": "常連" },
    { "completions": 5,  "name": "名誉町民" },
    { "completions": 10, "name": "N西の殿堂" }
  ]
}
```
- 回数・名前は変更可能。起動時に読み込み、昇順・正の整数であることを検証する（不正なら起動を止めて理由を表示）。
- 名前は仮案。

## 6. 主要ロジック

### 6.1 来訪記録（POST /api/checkin）
1. `code` からスポットを特定（見つからなければ 404「QR コードが正しくありません」）。
2. 実効日付で `visits` に追加。UNIQUE 違反なら「今日はすでに記録済みです」を返す（409）。
3. そのスポットの来訪回数を数え、スタンプ段階を計算。**段階が上がったら（初回来訪で段階 1 になったときを含む）**再訪ボーナス（称号＝段階名、特典＝スポットの `revisit_coupon`）を `rewards` に追加。
4. そのスポットを含む各ルートについて、**実効日付の年月内**に全スポットを訪問済みか判定。済みで、その年月の完了がなければ `route_completions` と回遊ボーナスを追加。
5. ルート完了の合計からアプリ段階を再計算。段階が上がったら演出用のフラグを返す。
6. 2〜5 は 1 つのトランザクションで実行する。
7. 応答：スタンプ段階、新しく得た報酬、ルート完了、アプリ段階の変化（画面の演出に使う）。

### 6.2 スタンプ段階
- 段階 = 来訪回数が `stampStages[i].visits` 以上となる最大の i+1（0〜5）。

### 6.3 アプリ段階（豪華化）
- 段階 = ルート完了の合計が `appRanks[i].completions` 以上となる最大の i+1（0〜5）。
- `<body data-rank="0〜5">` で見た目を切り替える（色、金の装飾、背景、見出しの飾り）。
- 言葉も段階で変える（例：あいさつ文「ようこそ」→「おかえりなさい」→「N西があなたを待っていました」）。

### 6.4 「次やりたい」のお知らせ
- ホームを開いたとき、実効日付の月と一致し、未達成の「次やりたい」があれば、季節のバナーとポップアップで表示する。
- ポップアップは同じ日・同じ内容で 1 回だけ出す（端末内保存で制御）。

## 7. 画面

| # | 画面 | 主な内容 | 要件 |
|---|---|---|---|
| 1 | ログイン・新規登録 | メールアドレス、パスワード、ニックネーム | F-01 |
| 2 | ホーム | 季節のバナー、アプリ段階、次やりたいのお知らせ、**回遊ルート（横スクロールで選択し、今月の進み具合・制覇回数・制覇ボーナスを表示）**、今月の季節のイベント | F-04, F-08, F-09 |
| 3 | イベント | 季節のイベント。月で絞り込み、季節限定の表示、「次やりたい」に保存 | F-02, F-04 |
| 4 | スポット詳細 | 説明、季節のイベント、自分のスタンプ段階 | F-02, F-06 |
| 5 | 来訪の記録 | 開くとすぐカメラが起動し QR を読み取る。カメラが使えないときは案内を表示。コード入力、デモ用ボタン（スポット選択） | F-05 |
| 6 | 特典 | 獲得した特典（称号つき）。未使用を上に表示し「使用済みにする」ボタン | F-07, F-08, F-10 |
| 7 | マイパスポート | 表紙（段階）、スタンプ一覧、集めた称号の名前一覧、次やりたい、来訪歴 | F-10 |
| 8 | デモ設定 | 実効日付の変更（月ボタン、翌日へ、今日に戻す、日付指定）。月ボタンは今の月より前を選ぶと翌年になる（時間を戻さない） | F-11 |
| 9 | 事業者画面（認証なし） | 事業者を選択、季節の楽しみの登録・削除、スポットの QR 表示・印刷 | F-03 |

- 画面下部にタブ（ホーム／イベント／**来訪の記録**／特典／パスポート）。中央の「来訪の記録」は大きな丸いボタンで目立たせ、ワンタップでカメラを起動する。
- 以前の URL（`#/seasonal`、`#/routes`）は、それぞれイベント、ホームに切り替える。
- 事業者画面とデモ設定はメニューから開く。

## 8. API

| メソッド | パス | 認証 | 内容 |
|---|---|---|---|
| POST | /api/auth/register | 不要 | 新規登録（登録後ログイン状態） |
| POST | /api/auth/login | 不要 | ログイン |
| POST | /api/auth/logout | 要 | ログアウト |
| GET | /api/me | 要 | 利用者情報、実効日付、アプリ段階 |
| PUT | /api/me/demo-date | 要 | デモ用日付の設定・解除 |
| GET | /api/seasonal?month= | 要 | 季節の楽しみ一覧 |
| GET | /api/spots, /api/spots/:id | 要 | スポット一覧・詳細（自分のスタンプ段階つき） |
| GET | /api/routes | 要 | ルート一覧と今月の進み具合 |
| GET/POST | /api/wishes | 要 | 次やりたいの一覧・追加 |
| PATCH/DELETE | /api/wishes/:id | 要 | 達成にする・削除（本人のもののみ） |
| POST | /api/checkin | 要 | 来訪記録（6.1） |
| GET | /api/checkin/demo-spots | 要 | デモ用チェックインのスポット一覧 |
| GET | /api/passport | 要 | スタンプ、報酬、来訪歴 |
| POST | /api/rewards/:id/use | 要 | 特典を使用済みにする（本人のもののみ） |
| GET | /api/biz/businesses | 不要（デモ） | 事業者一覧 |
| GET/POST | /api/biz/:id/items | 不要（デモ） | 季節の楽しみの一覧・登録 |
| DELETE | /api/biz/:id/items/:itemId | 不要（デモ） | 季節の楽しみの削除 |
| GET | /api/biz/:id/spots | 不要（デモ） | 自店スポットとコード（QR 表示用） |

## 9. 入力値検証

| 項目 | ルール |
|---|---|
| メールアドレス | 形式チェック、254 文字以内、小文字に正規化 |
| パスワード | 8〜72 文字 |
| ニックネーム | 1〜20 文字 |
| 季節の楽しみ | タイトル 1〜50 文字、説明 0〜300 文字、月 1〜12 |
| 次やりたいのメモ | 0〜200 文字 |
| 位置情報 | 緯度 -90〜90、経度 -180〜180、それ以外は「不明」扱い |
| デモ用日付 | `YYYY-MM-DD` の実在する日付、または null |
| ID | 正の整数 |

- サーバー側で必ず検証する（画面側の検証は補助）。

## 10. セキュリティ

| 観点 | 対策 |
|---|---|
| パスワード | `crypto.scrypt` ＋ランダムなソルトでハッシュ化。照合は `timingSafeEqual` |
| セッション | 32 バイトの乱数トークン。DB にはハッシュ値だけ保存。Cookie は HttpOnly・SameSite=Strict。有効期限 7 日 |
| ログイン失敗 | 「メールアドレスまたはパスワードが違います」と共通の文言にする |
| CSRF | SameSite=Strict に加え、変更系 API は `Content-Type: application/json` と Origin の一致を必須にする |
| XSS | 画面への表示は `textContent` を使い、`innerHTML` に利用者の入力を入れない。CSP ヘッダー（`default-src 'self'`） |
| SQL インジェクション | すべてプレースホルダ付きの SQL |
| パストラバーサル | 静的配信は `public/` 配下に限定し、正規化後のパスを検証 |
| 他人のデータ | 次やりたい・特典の更新は `user_id` が本人か必ず確認 |
| エラー情報 | 利用者には一般的な文言だけ返し、詳細はサーバーのログに出す |
| リクエスト本文 | 上限 10KB |
| 事業者画面 | 認証なしのデモ機能であることを画面に明示する |
| 機密情報 | DB ファイル・`Password.txt.txt` は `.gitignore` に入れる |

## 11. 初期データ

- `scripts/make-seed.js` で、サンプルデータ「12_スタンプ獲得履歴.csv」の「スポット名」列の値だけを取り込む（重複を除く）。値の件数や分布は分析しない。
- 事業者、説明、座標、コード、特典、ルート（3〜4 スポットずつ）、季節の楽しみ（各月）は**架空**で作る。
- デモ用の利用者を 1 人用意する（架空のメールアドレス。パスワードは `data/seed.json` に記録し、画面には出さない）。
- 初回起動時に DB が空なら投入する。`npm run reset` で DB を作り直せる。

## 12. エラー・異常系

| 状況 | 対応 |
|---|---|
| QR が読めない／不正なコード | 「QR コードが正しくありません」、コード入力へ誘導 |
| 同日の 2 回目 | 「今日はすでに記録済みです。また別の日に！」 |
| カメラの許可がない／カメラがない | コード入力とデモ用ボタンを表示 |
| 位置情報が取れない | 「位置不明」で記録を続ける |
| セッション切れ | ログイン画面へ戻す |
| サーバーエラー | 「時間をおいてもう一度お試しください」 |

## 13. テスト方針

- **自動テスト（node:test）**
  - ロジック：スタンプ段階、アプリ段階、同日 2 回目の拒否、同月内でのルート完了、月 1 回の制限、月をまたいだら完了しないこと、設定ファイルの検証。
  - API：登録・ログイン・ログアウト、未ログインでの拒否、他人のデータを更新できないこと、入力値検証、来訪記録からボーナス付与までの流れ。
  - DB はテストごとにメモリ上に作る。
- **画面の確認**：PC ブラウザのスマホ表示で、要件定義書 7 章のデモシナリオを通しで実施する。
- テストしていないものは「完成」と報告しない。

## 14. 実装の順番（マストから）

1. 基盤：サーバー、静的配信、DB、設定ファイル、初期データ
2. 認証（F-01）
3. 来訪記録（コード入力・デモ用ボタン）、スタンプ成長、再訪ボーナス（F-05〜07）
4. 回遊判定、回遊ボーナス、アプリの豪華化（F-08, F-09）
5. 季節の楽しみ、次やりたい、お知らせ、デモ用日付（F-02, F-04, F-11）
6. マイパスポート、特典の使用済み（F-10）
7. 事業者画面と QR 表示（F-03）
8. カメラでの QR 読み取り（F-05）
9. 見た目の仕上げ、デモシナリオの通し確認
10. （優先度：低）事業者向け簡易画面（F-12）

各段階でテストし、通ったら安定版として保存（コミット）する。

---

## 15. 事業者向けの分析（要件 1.2：F-12・F-13）

### 15.1 データの追加
- `users` に列を追加：`gender`、`age_group`、`region`（NULL = 未登録）、`is_imported`（1 = サンプルデータから取り込んだ過去の利用者）。
  既存の DB には起動時に `ALTER TABLE` で列を追加する（作り直し不要）。
- 新しいテーブル `legacy_rewards(id, user_id, reward_name, prize_name, awarded_at)`：既存アプリの特典獲得履歴。
  事業者との対応がない項目のため、ダッシュボードでは「地域全体（既存アプリ）」の参考値として月別件数を表示する。

### 15.2 サンプルデータの取り込み
- `scripts/import-sample.js` が 12・13・18 の CSV から必要な列の値だけを読み、`data/sample-activity.json` を作る（作業ディレクトリ内に保存し、起動時はこのファイルだけを読む）。
- 起動時、取り込み済みの利用者がいなければ投入する（`npm.cmd run reset` で作り直し可）。
  - 13 → `users`（id はサンプルのユーザーID。メールは `sample-<ID>@example.invalid` を自動作成。パスワードなし＝ログイン不可）
  - 12 → `visits`（スポット名で対応。`visit_date` は獲得日時の日付、`created_at` は獲得日時。同じ人・同じスポット・同じ日は 1 件にまとめる）
  - 18 → `legacy_rewards`
  - 取り込み後、本アプリの定義（同月内に全スポット訪問）で `route_completions` を計算する（特典は発行しない）。
  - 「次やりたい」は架空データを固定の乱数で作る（取り込んだ利用者の一部が季節のイベントを保存し、一部は来訪済み）。

### 15.3 集計の定義
| 指標 | 定義 |
|---|---|
| 来訪数 | 期間内の自店スポットへの来訪の件数 |
| 来訪者数 | 期間内に来訪した人数 |
| 新規来訪者数 | 自店スポットへの初めての来訪が期間内にある人数 |
| 再訪率 | 期間内の来訪者のうち、自店スポットへの通算来訪が 2 回以上の人の割合 |
| 来訪回数ごとの人数 | 来訪者を、自店スポットへの通算来訪回数でスタンプ段階（設定ファイル）に分けた人数 |
| 保存数／訪問数／誘致数 | 要件 F-12 のとおり。発信画面は全期間、ダッシュボードは期間内の来訪で数える |
| 特典 | 自店スポットの再訪ボーナスの発行数（獲得した来訪の年月 `rewards.year_month` で期間判定）・使用数・使用率 |
| 曜日別 | `visit_date` の曜日 |
| 時間帯別 | 来訪の記録時刻（日本時間）の時 |
| 属性 | 期間内の来訪者の性別・年代・居住地域の人数。3 人未満の区分は「その他」に合算。NULL は「未登録」 |
| 回遊 | 自店スポットを含むルートの、期間内（年月）の制覇数 |

### 15.4 API
| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/biz/:id/items | 発信中のイベントに `saves`・`done`・`visits`・`attracted` を追加 |
| GET | /api/biz/:id/dashboard?from=YYYY-MM&to=YYYY-MM | ダッシュボードの集計。省略時は直近 12 か月。期間は最大 36 か月、from ≦ to を検証 |

### 15.5 画面
- 事業者画面を 3 つのタブに分ける：**発信**（登録フォーム＋発信中のイベントと実績）／**ダッシュボード**／**QR コード**。
- グラフは CSS で描く 1 系列の棒グラフ（ライブラリは追加しない）。棒にマウスを乗せると値を表示し、各グラフの下に数値の表を開ける。

### 15.6 デモ用の追加の活動データ
- `scripts/make-demo-activity.js` が `data/demo-activity.json` を固定の乱数で生成する（毎回同じ内容）。
  - 期間：2024-12〜2026-11-09（2 年分）。利用が少しずつ伸びる傾向、季節・曜日（週末多め）・時間帯（夜市は夕方〜夜）の重み、季節のイベントがある月はそのスポットの来訪が増える。
  - 架空の利用者 4,000 人（一度きり 40%／ときどき 40%／常連 20%）。一部はルートを同じ月に回り、一部は「次やりたい」を保存してその月に来訪する。
  - サンプルデータの利用者の半数に、登録後の再訪を追加する（登録日より前の来訪は作らない）。
  - 傾向の重みはデモ用に設計した架空の値で、サンプルデータの値の分析によるものではない。
- 起動時に、メールアドレスの先頭（`sample-`／`demo-gen-`）で取り込み済みかを判定して投入する。
- `generateImportedRewards`：取り込んだ利用者の来訪履歴から、再訪ボーナス（段階に達したとき）と回遊ボーナス（制覇のとき）を作り、一部を使用済みにする（使用日は獲得の 1〜20 日後、現在より未来にはしない）。
- 確認用に `DB_FILE` 環境変数で別のデータベースを使える（省略時は `data/app.db`）。

## 16. 誘致を促進するための分析とお知らせ（要件 1.3：F-14・F-15）

### 16.1 集計の定義（`src/logic/insights.js`）
| 指標 | 定義 |
|---|---|
| 予約状況 | 基準＝実際の今月。今月〜5 か月先の各月について、その月の自店イベントを保存中（`done_at IS NULL`）の人数。見込み＝保存中の人数 × そのイベントの全期間の誘致率（保存 5 人未満なら自店全体の誘致率） |
| あと 1 回 | （利用者, 自店スポット）ごとの通算来訪数が、次の段階の回数より 1 少ない人数。段階ごと |
| しばらく来ていない人 | 自店スポットへの通算来訪 2 回以上で、最後の来訪日が今日から 180 日以上前の人数 |
| ファネル | 保存（全期間の保存人数）→ 誘致（期間内にイベントの月に来訪した保存者）→ 特典の使用（誘致した人のうち、そのスポットの特典を使用済みの人）→ 再訪（誘致した人のうち、誘致の月より後にそのスポットへ来訪した人） |
| 前年比 | 各月の来訪と 12 か月前の同月の来訪。期間合計の増減率 |
| 併訪 | 期間内の自店来訪者のうち、同じ年月に他のスポットへも来訪した人数と割合（スポットごと） |
| 保存した人の属性 | イベントごとの保存者の年代・居住地域（3 人未満は「その他」） |
| ヒートマップ | 曜日（0〜6）× 時（0〜23、日本時間）の来訪数 |
| 地域比較 | 再訪率・誘致率（誘致合計 ÷ 保存合計）・特典の使用率を、自店スポットと全スポットで同じ定義で計算 |
| 発信カレンダー | 1〜12 月ごとの自店イベント数と、期間内のその月の平均来訪数 |

### 16.2 気づきと次の一手（決まりごと）
| 条件 | 文章の要旨 | 行動 |
|---|---|---|
| 来月以降に保存中が 10 人以上 | 「○月の△△を□人が保存中。約◇人の来訪見込み」 | お知らせする |
| 保存 10 人以上で誘致率が地域平均より 10 ポイント以上低い | 「保存の割に来訪につながっていない」 | お知らせする |
| 自店イベントがなく、平均来訪が年平均の 8 割未満の月 | 「○月は発信がなく来訪も少なめ」 | その月で発信 |
| あと 1 回の人が 10 人以上 | 「段階アップ間近の人が□人」 | 発信 |
| しばらく来ていない人が 20 人以上 | 「常連が離れかけている」 | 発信 |
| 併訪の割合が 25% 以上のスポット | 「□□との連携企画を」 | 発信 |
| 前年同期比が −10% 以下／+10% 以上 | 減少の注意／増加の確認 | ― |
最大 6 件を重要度順に表示する。

### 16.3 お知らせ（F-15）
- テーブル `biz_notices(id, business_id, seasonal_item_id, message, created_at)`。
- API：
  - `POST /api/biz/:id/notices`（`itemId`, `message` 1〜100 文字）→ 届く人数を返す
  - `GET /api/biz/:id/notices` → 送ったお知らせ（新しい順 20 件）と、現在届く人数
  - `GET /api/notices`（利用者・要ログイン）→ 自分が保存中のイベントへのお知らせ（90 日以内、新しい順 5 件）
- 利用者のホームに「お店からのお知らせ」として表示する。

### 16.4 画面
- ダッシュボードの先頭に「気づきと次の一手」。続けて 見込み／誘致／来訪／来訪者／回遊・連携／特典 の順に並べ、上部の目次から移動できる。
- 行動のボタンは「発信」タブを開き、月やイベントを選んだ状態にする。
- 発信タブに「保存した人へのお知らせ」の送信欄と送信履歴を追加する。

## 17. 発信機能のブラッシュアップ（要件 1.4：F-16）

### 17.1 データ
- `seasonal_items` に列を追加：`start_date`, `end_date`（YYYY-MM-DD）、`start_time`, `end_time`（HH:MM）、`category`、`event_coupon`、`image`（保存したファイル名）、`partner_spot_id`、`partner_status`（pending／approved／declined）、`updated_at`。
- `rewards`：`kind` に `event` を追加し、`item_id` 列を追加（既存の表は起動時に作り直して移行）。
- `biz_notices`：`seasonal_item_id` を任意にし、`target`（savers／dormant／near）と `send_at`（送信日時）を追加（同じく移行）。
- `biz_notice_recipients(notice_id, user_id)`：常連・段階アップ向けのお知らせは、送信を登録した時点の対象者を記録する。保存した人向けは、表示する時点で保存中の人に届く。

### 17.2 状態の判定（`src/logic/eventStatus.js`）
- 開催日時あり：基準日が開始〜終了（終了なしは開始日のみ）なら「開催中」、開始前なら「あと○日で開始」、それ以外は「季節外」。
- 開催日時なし：基準日の月がイベントの月なら「開催中（今月）」、来月以降 3 か月以内なら「近日」、それ以外は「季節外」。
- 基準日：利用者側は実効日付（デモ用日付）、事業者側は実際の今日。

### 17.3 イベント限定の特典
- 来訪記録の処理（6.1）で、そのスポットの季節のイベントのうち、来訪日がイベントの月（開催日時があればその期間）に当たり、`event_coupon` があるものについて、同じ人・同じイベント・同じ年月で未獲得なら `rewards(kind='event')` を追加する。

### 17.4 写真
- `POST /api/biz/:id/items/:itemId/image`（本文 `{ data: "data:image/...;base64,..." }`、この API だけ本文の上限 1.6MB）。画面側で長辺 1200px の JPEG に縮小してから送る。
- サーバーでファイル先頭の数バイトで JPEG／PNG／WebP を判定し、1MB 以下のみ `data/uploads/item-<id>-<乱数>.<拡張子>` に保存。古い写真は削除。
- `/uploads/<ファイル名>` で配信（ファイル名を正規表現で検証し、フォルダの外は読まない）。イベント削除時に写真も削除。

### 17.5 API（追加・変更）
| メソッド | パス | 内容 |
|---|---|---|
| PUT | /api/biz/:id/items/:itemId | イベントの編集 |
| POST／DELETE | /api/biz/:id/items/:itemId/image | 写真の登録／削除 |
| GET | /api/biz/:id/advice?month=M | 入力しながらのアドバイス |
| GET | /api/biz/:id/notice-targets?itemId= | お知らせの対象ごとの人数 |
| POST | /api/biz/:id/notices | `target`・`itemId`（保存した人向けは必須）・`message`・`schedule`（now／premonth／at）・`sendAt` |
| DELETE | /api/biz/:id/notices/:noticeId | 予約中のお知らせの取り消し |
| GET | /api/biz/:id/partner-spots | 連携先に選べる他の事業者のスポット |
| GET | /api/biz/:id/partner-requests | 自店のスポットを連携先に指定したイベント |
| POST | /api/biz/:id/partner-requests/:itemId | 連携の承認・辞退（`{ approve: true/false }`） |

### 17.6 画面
- 発信タブ：発信フォーム（新規／編集を兼ねる）、アドバイス、チェックリスト、プレビュー、写真、特典、連携先、カテゴリ、開催日時。一覧は状態・月で絞り込み、各イベントに 編集／複製／お知らせ／削除。連携の依頼（承認・辞退）と、承認した連携イベントの一覧。
- お知らせ：対象（保存した人／しばらく来ていない常連／あと 1 回の人）と送るタイミング（今すぐ／開催の前月 1 日／日時指定）を選ぶ。予約中は取り消しボタン。
- 利用者側：イベントのカードに写真・カテゴリ・開催日時・状態・連携先・イベント特典を表示し、カテゴリで絞り込める。特典タブに「イベント特典」を表示する。

## 18. 利用者側のブラッシュアップ（要件 1.5：F-17）

### 18.1 データ
| テーブル・列 | 内容 |
|---|---|
| `follows(user_id, spot_id, created_at)` | お気に入りスポット |
| `feedback(id, user_id, spot_id, visit_id UNIQUE, rating 1〜5, comment, created_at)` | 「また来ます」のひとこと（来訪ごとに 1 件。送り直しは上書き） |
| `visit_memories(visit_id PK, user_id, memo, image, updated_at)` | 思い出アルバム。写真は `uploads` に `visit-<id>-<乱数>.jpg` で保存し、本人だけが API 経由で見られる |
| `notice_reads(user_id, notice_id, read_at)` | お知らせの既読 |
| `rewards.kind` に `season` を追加 | 四季コンプリート（表を作り直して移行） |
| `biz_notices.target` に `followers` を追加 | フォロー中の人へのお知らせ（表を作り直して移行） |

### 18.2 判定の決まりごと
- 季節：3〜5 月＝春、6〜8 月＝夏、9〜11 月＝秋、12〜2 月＝冬。同じスポットで 4 季節そろった来訪のときに `season` の特典を 1 回だけ付与する。
- 特典の有効期限：獲得した年月（`year_month`、なければ獲得日時の年月）の 3 か月後の月末。利用者の実効日付で判定し、期限切れは使用できない（409）。
- 次の一歩（最大 5 件、重要度順）：①期限 14 日以内の特典 ②保存したイベントが開催中／14 日以内に開始 ③今月あと 1 か所でルート制覇 ④あと 1 回で段階アップ（2 回目以上。最も上の段階に近い 1 件） ⑤四季コンプリートまであと 1 季節 ⑥フォロー中スポットの新着イベント（フォロー後に発信され、30 日以内のもの）。
- 確認番号：特典 ID から作る 6 文字（同じ特典はいつも同じ番号）。

### 18.3 API（追加）
| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/next-steps | 次の一歩 |
| GET | /api/map | マップ用のスポットの位置（架空）・ルート・訪問状況 |
| GET | /api/review?year= | 年間ふりかえり |
| GET | /api/story | 思い出アルバム（来訪とメモ・写真の有無・ひとこと） |
| PUT | /api/visits/:id/memory | メモの保存 |
| POST／DELETE／GET | /api/visits/:id/photo | 写真の登録／削除／表示（本人のみ） |
| PUT | /api/visits/:id/feedback | また来たい度とひとこと |
| POST／DELETE | /api/spots/:id/follow | フォロー／解除 |
| GET | /api/notices/all | お知らせの一覧（既読つき）、`POST /api/notices/read` で既読にする |
| GET | /api/biz/:id/dashboard | `feedback`（件数・平均・分布・最近の感想 5 件）と `followers`、`seasonComplete` を追加 |

### 18.4 画面
- ホーム：次の一歩 → お知らせ → 季節バナー → 回遊ルート（マップ切り替え）→ 段階 → 今月のイベント。
- 来訪の記録の結果：「思い出を残す」「ひとこと」へのボタン。
- パスポート：タブ（スタンプ／物語／称号／次やりたい）。旅カレンダー・年間ふりかえりへのリンク。
- 特典：全画面の提示表示、有効期限、期限切れの区分。
- ヘッダー：お知らせのベルと未読数 → お知らせ一覧。

### 18.5 デモ用の追加データ（`data/demo-extras.json`・`src/demoExtras.js`）
- すべて架空のデータ。サンプルデータの値の分析によるものではない。起動時に一度だけ投入し、`meta` テーブルに記録する。
- 季節のイベント：カテゴリ・開催日時・イベント特典・写真（`src/logic/illustration.js` が標準の zlib だけで作るイラスト風の PNG）・連携（承認済み 1 件・承認待ち 1 件）。初期データのイベントの発信日時は過去にし、最近発信したイベントを 1 件追加。
- 過去の利用者：同じスポットに 3 回以上来た人の半数がフォロー、来訪の約 2 割にひとこと（また来たい度は高めに分布）、4 季節そろった人に四季コンプリートの称号と特典。
- デモ利用者：2 年分の来訪（来訪記録の処理をそのまま使用。回遊 3 周＝常連、四季コンプリート 1 か所、今月あと 1 か所で制覇のルート）、思い出（写真 4 枚）・ひとこと・次やりたい・フォロー。2026 年 8 月より前の特典は使用済み。
- 事業者のお知らせ：送信済み 4 件（保存した人・フォロー中の人・しばらく来ていない常連）と予約 1 件。

## 19. デザインのブラッシュアップ
- 事務局から提供された既存アプリの画面を見た目の参考にする（CLAUDE.md 1.8。画像そのものは取り込まない）。
- `public/css/design.css`：基本の色を青（#0A6EBD）・白・薄いグレーにし、線画アイコン、角丸の大きなボタン、色分けしたタグにそろえる。段階ごとの豪華化は背景や飾りで表現し、最上位は特別なテーマのまま。
- ヘッダー：左に ☰（ホーム・季節のイベント・旅カレンダー・年間ふりかえり・デモ用の日付・事業者画面・ログアウト）、中央に画面名、右にデモの日付とお知らせのベル。
- 下部のタブ：ホーム／イベント／GET（来訪の記録。中央の青い丸ボタン）／特典／パスポート。「イベント」タブの中に「マップ／リスト／イベント」の下線タブがあり、スポットの一覧・マップもここから開く。
- ホーム：キービジュアルのスライド（4 枚・5 秒ごと・点で切り替え。動きを減らす設定では自動で送らない）→ 日付の枠 → 概要・遊び方・カレンダー → 「来訪を記録する」の大きなボタン → 次の一歩以下。
- スポット：「マップ／リスト／イベント」の下線タブ、「すべてのコース ▼」で絞り込み、角丸のサムネイル・タイトル・タグ・› の一覧。スポットの詳細の上部にも写真。
- 画像：`scripts/make-visuals.js` が `public/img` にキービジュアルとスポットのサムネイルを作る（`src/logic/illustration.js`、外部の画像は使わない）。

## 20. セキュリティ対策と再訪施策（点検結果への対応）

### 20.1 セキュリティ・競技ルール
| # | 対策 | 実装 |
|---|---|---|
| S1 | ログインの総当たり対策 | `src/loginLimit.js`。接続元 IP とメールアドレスの組ごとに、10 分で 10 回失敗したら 429。成功で解除。設定は `config/app.json` の `loginLimit` |
| S2 | デモ機能の切り替え | `config/app.json` の `demoMode`。オフのとき、デモ用チェックイン（`method: 'demo'`）・デモ日付・デモ用スポット一覧・事業者コードのヒントを無効にし、画面のデモ用の部品も隠す |
| S3 | 事業者コード | 事業者ごとの 6 桁コード（`seed.json` の `accessCode` → `businesses.access_code`）。事業者 API（一覧以外）は `X-Biz-Code` ヘッダーの一致が必要（固定時間比較）。画面は入力画面を出し、セッション中だけ端末に保持。デモモードでは一覧がコードのヒントを返す |
| S4 | デモ利用者のパスワード | `seed.json` から削除。DB を作り直すときに生成し、`data/demo-login.txt`（git 管理外）に書き出す |
| S5 | セッション数の上限 | 1 人あたり 5 件（`maxSessionsPerUser`）。超えた分は古いものから削除 |
| S6 | 不要ファイル | 旧 `index.html` は削除対象（人間が削除）。`Password.txt.txt` は git 管理外のまま、提出前の削除を推奨 |
| S7 | Cookie の `Secure` | ローカルの HTTP で動かす仕様のため付けない（HTTPS 配下に置く場合は付けること） |

### 20.2 再訪施策
| # | 施策 | 実装 |
|---|---|---|
| R1 | 来訪予定日 | `wishes.planned_date`。保存・変更は `POST/PATCH /api/wishes`。次の一歩の最上位に「N西まで、あと○日」（過ぎても 7 日以内なら表示） |
| R3 | 早期予約特典 | `seasonal_items.early_coupon`。来訪より前に「次やりたい」に保存していたイベントの対象期間に来訪したら `rewards(kind='early')` を年月ごと 1 回。保存していた次やりたいは達成にする |
| R5 | 近くの次の一歩 | 来訪記録の結果に `nextNearby`（このスポットを含むルートで、今月の残りが 2 か所以内のもの）。結果画面に表示 |
| R8 | 1 年前の今日 | `GET /api/anniversary`：1 年前・2 年前の同じ日の前後 3 日の来訪（思い出のメモ・写真つき）。ホームに表示 |
| R10 | おかえり特典 | `businesses.welcome_back_coupon`（事業者が設定）。その事業者のスポットに 2 回以上来ていて、前回から `welcomeBackDays`（180）日以上空いた来訪で `rewards(kind='welcome')` を年月ごと 1 回 |
| R13 | お知らせの効果 | `GET /api/biz/:id/notices` に `visitedAfter`：対象者のうち、送信日から 60 日以内（来訪日で判定）に自店スポットへ来訪した人数 |
