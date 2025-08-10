import OpenAI from "openai";
import { YouthPolicyService } from "./YouthPolicyService";

export class ChatController {
  private openai: OpenAI;
  private youthPolicyService: YouthPolicyService;

  constructor(apiKey: string) {
    if (!apiKey) throw new Error("OPENAI_API_KEY가 없습니다.");
    this.openai = new OpenAI({ apiKey });
    this.youthPolicyService = new YouthPolicyService();
  }

  public async send(param: {
    message: string;
    age?: number;
    gender?: string;
  }): Promise<string> {
    console.log("ChatController.send 실행됨:", param.message, param.age, param.gender);

    const completion = await this.openai.chat.completions.create({
      model: "gpt-3.5-turbo-1106",
      messages: [
        {
          role: "system",
          content: `너는 사용자의 요구를 분석해 적절한 함수를 호출하는 라우터다.
- 정책 카드 미리보기는 youth_policy_cards 사용(2~3개).
- 특정 정책의 상세가 필요하면 youth_policy_detail 사용.
- 정책 검색 시 사용자 나이(age)와 성별(gender)을 고려할 수 있다.
- 함수명을 제외하고 불필요한 자연어 답변은 하지 마라.`
        },
        { role: "user", content: param.message },
      ],
      functions: [
        {
          name: "youth_policy_cards",
          description: "정책 카드(요약) 2~3개를 검색한다.",
          parameters: {
            type: "object",
            properties: {
              keyword: { type: "string", description: "검색 키워드 또는 지역명" },
              field: { type: "string", description: "분야 힌트(일자리/주거/교육...)" },
              regionHint: { type: "string", description: "지역 힌트(서울/부산 등)" },
              age: { type: "number", description: "사용자 나이" },
              gender: { type: "string", description: "사용자 성별 (남, 여)" },
              limit: { type: "number", description: "가져올 카드 수(기본 3)" }
            },
            required: ["keyword"]
          }
        },
        {
          name: "youth_policy_detail",
          description: "정책 상세(팝업용)를 조회한다.",
          parameters: {
            type: "object",
            properties: {
              id: { type: "string", description: "정책 ID(20자리 등)" }
            },
            required: ["id"]
          }
        }
      ],
      function_call: "auto"
    });

    const choice = completion.choices[0];
    const functionCall = choice.message?.function_call;

    if (functionCall) {
      console.log("📌 Function Call 감지:", functionCall);

      // ✅ 정책 카드 미리보기 (2~3개)
      if (functionCall.name === "youth_policy_cards") {
        const args = JSON.parse(functionCall.arguments || "{}");

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword: args.keyword,
          field: args.field,
          regionHint: args.regionHint ?? args.keyword, // 키워드에 지역이 섞여 있으면 자동 추출
          age: args.age ?? param.age,
          gender: args.gender ?? param.gender,
          limit: args.limit ?? 3,
        });

        // Flutter가 카드로 렌더하도록 JSON으로 반환
        return JSON.stringify({
          type: "policy_cards",
          items: cards,
        });
      }

      // ✅ 정책 상세 팝업
      if (functionCall.name === "youth_policy_detail") {
        const args = JSON.parse(functionCall.arguments || "{}");
        const detail = await this.youthPolicyService.fetchPolicyDetail(args.id);

        if (!detail) {
          return "상세 정보를 찾을 수 없습니다.";
        }

        return JSON.stringify({
          type: "policy_detail",
          item: detail,
        });
      }
    }

    // 🔁 모델이 함수콜을 안 줄 때: 키워드를 카드검색으로 폴백
    try {
      const fallbackKeyword = param.message.trim();
      if (fallbackKeyword) {
        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword: fallbackKeyword,
          age: param.age,
          gender: param.gender,
          limit: 3,
        });

        if (cards.length > 0) {
          return JSON.stringify({ type: "policy_cards", items: cards });
        }
      }
    } catch (e) {
      console.error("폴백 카드검색 실패:", e);
    }

    // 그래도 없으면 모델의 일반 답변(텍스트) 반환
    return choice.message?.content ?? "요청을 이해하지 못했어요.";
  }
}
