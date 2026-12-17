# KUgentica — Node.js AIチャットボットサーバー

若者向け政策支援アプリ「청년알리미E」のAI相談・検索サーバーです。FlutterとWebSocketで通信し、自然言語の質問を政策・若者支援センターの検索処理へ振り分け、検索結果を構造化して返します。

[プロジェクト全体の紹介（日本語）](https://github.com/KUgentica/.github/blob/main/profile/README.ja.md) | [デモ動画](https://youtu.be/ITibEvvmX4c)

## 使用技術

- Node.js / TypeScript
- Agentica関連ライブラリ、OpenAI SDK
- WebSocket
- MongoDB Node.js Driver
- Axios（外部API連携）
- dotenv（環境設定）

## 主な機能

- OpenAIのFunction Callingによる質問内容の分類・検索機能の選択
- 地域名・地域コード・キーワードを用いた政策検索
- MongoDBに保存した政策データからの検索・政策カード生成
- 公共APIを利用した政策の詳細情報取得、追加検索
- 若者支援センターの地域別検索、住所・連絡先・リンクの提示
- 過去の検索条件と表示済みIDを利用した追加検索・重複除外

## システム構成

```mermaid
flowchart TD
    U["Flutter チャット画面"] -->|WebSocket| W["index.ts"]
    W --> C["ChatController"]
    C <-->|Function Calling| O["OpenAI API"]
    C --> P["YouthPolicyService"]
    C --> Y["YouthCenterService"]
    P --> M[("MongoDB")]
    Y --> M
    P --> A["外部公共API"]
    P --> C
    Y --> C
    C --> W
    W -->|テキスト・構造化JSON| U
```

## WebSocket通信

現在のサーバーはポート3000で起動し、`target: "chat"`、`method: "send"` のリクエストを処理します。

リクエスト例：

```json
{
  "target": "chat",
  "method": "send",
  "parameters": {
    "message": "ソウルの若者向け住宅支援政策を教えてください"
  }
}
```

応答は `result` を含むJSONです。会話内容に応じてテキストまたはJSON文字列が返され、政策カード（`policy_cards`）、政策詳細（`policy_detail`）、センターカード（`center_cards`）としてクライアントで表示されます。

## 主なソース構成

| ファイル | 役割 |
| --- | --- |
| `src/index.ts` | WebSocketサーバー、受信リクエストの処理 |
| `src/services/ChatController.ts` | 意図分類、検索条件の保持、検索サービス呼び出し、応答生成 |
| `src/services/YouthPolicyService.ts` | MongoDB・外部公共APIによる政策検索 |
| `src/services/YouthCenterService.ts` | 地域別のセンター検索、検索結果の整形 |
| `src/services/SimpleGeocoder.ts` | Kakao APIを利用する住所・座標変換用クラス |
| `src/SGlobal.ts` | 環境設定関連の定義 |

## 工夫した点・課題解決

### MongoDB直接クエリによる政策検索

政策カードの検索では、MongoDBに保存されたデータを直接参照します。地域条件、表示済み政策IDの除外、申請期間の存在を共通条件として設定し、キーワードから推定した大分類・中分類、最後にキーワードの順で検索します。

正規表現の特殊文字をエスケープし、対象候補の件数を制限した上で、申請期間が有効な政策だけを抽出してカード形式に整形します。政策詳細の取得や追加検索には外部公共APIを利用する処理も備えています。

### AIによる検索処理の選択

AIに自由形式の回答だけを生成させるのではなく、Function Callingで政策検索・詳細取得・追加検索・センター検索の各処理へ振り分けます。実際のデータ取得はサービス層が担当し、取得結果をアプリで表示しやすい構造に変換します。

### 追加検索・重複除去

検索コンテキストに条件と表示済みIDを保持し、「もっと見る」といった追加要求に対応します。既に提示した政策やセンターを除外して別の候補を提供する仕組みです。現在の実装では検索コンテキストをChatControllerのインスタンスで保持しており、ユーザー単位のセッション分離は今後の改善点です。

## 起動方法

Node.jsとnpmを準備し、OpenAI API・MongoDB・外部公共APIの接続情報を環境に合わせて設定してください。認証情報は環境変数などで安全に管理してください。

```bash
npm install
npm run build
npm start
```

上記はpackage.jsonに定義されているスクリプトに基づく手順です。環境構築時にはprepareスクリプトが参照する `build/env.ts` など、実行に必要な設定ファイルの有無も確認してください。

## 関連リポジトリ

- [Flutter モバイルアプリ](https://github.com/KUgentica/Flutter)
- [Spring Boot REST API](https://github.com/KUgentica/spring)
