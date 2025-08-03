import WebSocket, { Server } from "ws";
import "dotenv/config";
import { ChatController } from "./services/ChatController";
import { BbsArticleService } from "./services/BbsArticleService";

const bbsService = new BbsArticleService();
const chatController = new ChatController(process.env.OPENAI_API_KEY!);

const wss = new Server({ port: 3000 });
console.log("WebSocket 서버 실행 (포트 3000)");

wss.on("connection", (ws: WebSocket) => {
  console.log("Flutter 연결됨");

  ws.on("message", async (message: Buffer) => {
    try {
      const data = JSON.parse(message.toString());
      console.log("Flutter로부터:", data);

      if (data.target === "chat" && data.method === "send") {
        const result = await chatController.send(data.parameters);
        ws.send(JSON.stringify({ result }));
      } else {
        ws.send(JSON.stringify({ error: "Unknown method" }));
      }
    } catch (err) {
      console.error("메시지 처리 오류:", err);
      ws.send(JSON.stringify({ error: "Invalid request" }));
    }
  });

  ws.on("close", () => console.log("⚠️ Flutter 연결 종료"));
});
