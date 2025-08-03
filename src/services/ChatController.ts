import OpenAI from "openai";
import { BbsArticleService } from "./BbsArticleService";
import { YouthPolicyService } from "./YouthPolicyService";

export class ChatController {
  private openai: OpenAI;
  private bbsService: BbsArticleService;
  private youthPolicyService: YouthPolicyService;

  constructor(apiKey: string) {
    if (!apiKey) throw new Error("OPENAI_API_KEY가 없습니다.");
    this.openai = new OpenAI({ apiKey });
    this.bbsService = new BbsArticleService();
    this.youthPolicyService = new YouthPolicyService();
  }

  public async send(param: { message: string }): Promise<string> {
    console.log("ChatController.send 실행됨:", param.message);

    const completion = await this.openai.chat.completions.create({
      model: "gpt-3.5-turbo-1106",
      messages: [
        {
          role: "system",
          content: `너는 사용자의 요청을 이해해서 적절한 함수를 호출하는 API 어시스턴트다.
          - 게시판 관련 명령은 bbs_* 함수 사용
          - 청년정책 관련 명령은 youth_policy_* 함수 사용`
        },
        { role: "user", content: param.message },
      ],
      functions: [
        {
          name: "bbs_index",
          description: "게시글 목록을 가져온다.",
          parameters: { type: "object", properties: {} }
        },
        {
          name: "bbs_create",
          description: "게시글을 새로 작성한다.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "게시글 제목" },
              body: { type: "string", description: "게시글 내용" }
            },
            required: ["title", "body"]
          }
        },
        {
          name: "youth_policy_search",
          description: "청년 정책을 키워드 또는 지역으로 검색한다.",
          parameters: {
            type: "object",
            properties: {
              keyword: { type: "string", description: "검색 키워드 또는 지역명" }
            },
            required: ["keyword"]
          }
        }
      ],
      function_call: "auto"
    });

    const choice = completion.choices[0];
    const functionCall = choice.message?.function_call;

    if (functionCall) {
      console.log("Function Call 감지:", functionCall);

      if (functionCall.name === "bbs_index") {
        const articles = this.bbsService.index();
        return JSON.stringify(articles, null, 2);
      }

      if (functionCall.name === "bbs_create") {
        const args = JSON.parse(functionCall.arguments || "{}");
        const article = this.bbsService.create({ input: args });
        return `게시글 생성 완료: ${article.title}`;
      }

      if (functionCall.name === "youth_policy_search") {
        const args = JSON.parse(functionCall.arguments || "{}");
        const policies = await this.youthPolicyService.fetchPoliciesByKeyword({
          keyword: args.keyword
        });
        return policies.join("\n");
      }
    }

    return choice.message?.content ?? "명령을 이해하지 못했습니다.";
  }
}
