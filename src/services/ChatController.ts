// src/services/ChatController.ts
import OpenAI from "openai";
import { YouthPolicyService } from "./YouthPolicyService";

type SearchContext = {
  keyword?: string;
  field?: string;
  regionHint?: string;
  age?: number;
  gender?: string;
  lastFunction?: "youth_policy_cards" | "youth_policy_diverse" | "fallback";
  excludeIds: string[];
};

export class ChatController {
  private openai: OpenAI;
  private youthPolicyService: YouthPolicyService;
  private searchContext: SearchContext = { excludeIds: [] };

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

    // 0) "더 보여줘"류 요청 처리(기존 검색 컨텍스트 재사용)
    const isMoreReq = /(더\s*보여줘|다른\s*결과|추가|더\s*많이|다시|또|그\s*다음|다른거)/.test(param.message);
    if (isMoreReq && this.searchContext.keyword) {
      // 제외 ID 개수 관리
      if (this.searchContext.excludeIds.length > 20) {
        this.searchContext.excludeIds = this.searchContext.excludeIds.slice(-20);
      }

      const cards = await this.youthPolicyService.fetchDiversePolicyCards({
        keyword: this.searchContext.keyword,
        field: this.searchContext.field,
        regionHint: this.searchContext.regionHint,
        age: this.searchContext.age ?? param.age,
        gender: this.searchContext.gender ?? param.gender,
        limit: 5,
        excludeIds: this.searchContext.excludeIds,
      });

      if (cards.length > 0) {
        // 새로 본 결과 ID를 제외목록에 반영
        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });

        // 카드 JSON을 문자열로 반환
        return JSON.stringify({ type: "policy_cards", items: cards });
      }

      // ⚠️ 결과가 더 이상 없을 때: 일반 텍스트로 응답
      const msg =
        `조회 가능한 정책을 더 찾지 못했어요.`
      return msg;
    }

    // 1) LLM에게 라우팅 맡기기 (function calling)
    const completion = await this.openai.chat.completions.create({
      model: "gpt-3.5-turbo-1106",
      messages: [
        {
          role: "system",
          content: `너는 사용자의 요구를 분석해 적절한 함수를 호출하는 라우터다.
- 정책 카드 미리보기는 youth_policy_cards 사용(2~3개).
- 특정 정책의 상세가 필요하면 youth_policy_detail 사용.
- 사용자가 "다른 결과" 또는 "더 보여줘"라고 하면 youth_policy_diverse 사용하여 중복 제거된 다양한 결과 제공.
- 지역과 키워드를 분리하여 처리: "서울 창업" → keyword: "창업", regionHint: "서울"
- "더 보여줘" 요청 시에도 이전 검색의 키워드와 지역 정보를 유지한다.
- 정책 검색 시 사용자 나이(age)와 성별(gender)을 고려할 수 있다.
- 중복 제거는 자동으로 처리된다.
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
              keyword: { type: "string" },
              field: { type: "string" },
              regionHint: { type: "string" },
              age: { type: "number" },
              gender: { type: "string" },
              limit: { type: "number" },
              pageIndex: { type: "number" }
            },
            required: ["keyword"]
          }
        },
        {
          name: "youth_policy_detail",
          description: "정책 상세(팝업용)를 조회한다.",
          parameters: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"]
          }
        },
        {
          name: "youth_policy_diverse",
          description: "여러 페이지에서 다양한 정책 카드를 검색하여 중복을 제거하고 제공한다.",
          parameters: {
            type: "object",
            properties: {
              keyword: { type: "string" },
              field: { type: "string" },
              regionHint: { type: "string" },
              age: { type: "number" },
              gender: { type: "string" },
              limit: { type: "number" },
              excludeIds: { type: "array", items: { type: "string" } }
            },
            required: ["keyword"]
          }
        }
      ],
      function_call: "auto"
    });

    const choice = completion.choices[0];
    const fn = choice.message?.function_call;

    if (fn) {
      const args = JSON.parse(fn.arguments || "{}");

      // -------------------------------------------------------------------
      // A) 카드 미리보기
      // -------------------------------------------------------------------
      if (fn.name === "youth_policy_cards") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const regionHint = args.regionHint ?? this.searchContext.regionHint ?? keyword;

        // 컨텍스트 저장(새 검색이므로 excludeIds 리셋)
        this.searchContext = {
          keyword,
          field: args.field,
          regionHint,
          age: args.age ?? param.age,
          gender: args.gender ?? param.gender,
          lastFunction: "youth_policy_cards",
          excludeIds: [],
        };

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword,
          field: args.field,
          regionHint,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          pageIndex: args.pageIndex ?? 1,
        });

        if (cards.length === 0) {
          // ⚠️ 결과 없음 → 일반 텍스트로 응답
          return `'${keyword}' 관련 정책을 찾지 못했어요. 다른 키워드나 지역으로 다시 검색해볼까요?`;
        }

        // 제외목록 갱신
        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });

        // 카드 JSON 문자열 반환
        return JSON.stringify({ type: "policy_cards", items: cards });
      }

      // -------------------------------------------------------------------
      // B) 상세
      // -------------------------------------------------------------------
      if (fn.name === "youth_policy_detail") {
        const detail = await this.youthPolicyService.fetchPolicyDetail(args.id);
        if (!detail) {
          // ⚠️ 상세 없음 → 일반 텍스트
          return "상세 정보를 찾을 수 없습니다.";
        }
        return JSON.stringify({ type: "policy_detail", item: detail });
      }

      // -------------------------------------------------------------------
      // C) 다양한 정책(중복 제거/페이지 확장)
      // -------------------------------------------------------------------
      if (fn.name === "youth_policy_diverse") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const regionHint = args.regionHint ?? this.searchContext.regionHint ?? keyword;

        // 컨텍스트 이어받기
        this.searchContext = {
          keyword,
          field: args.field,
          regionHint,
          age: args.age ?? param.age,
          gender: args.gender ?? param.gender,
          lastFunction: "youth_policy_diverse",
          excludeIds: this.searchContext.excludeIds,
        };

        const cards = await this.youthPolicyService.fetchDiversePolicyCards({
          keyword,
          field: args.field,
          regionHint,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          excludeIds: args.excludeIds ?? this.searchContext.excludeIds,
        });

        if (cards.length === 0) {
          // ⚠️ 추가 결과 없음 → 일반 텍스트
          const msg =
            `더 이상 보여드릴 정책을 찾지 못했어요.`

          return msg;
        }

        // 제외목록 갱신
        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });

        return JSON.stringify({ type: "policy_cards", items: cards });
      }
    }

    // 2) 함수콜이 아예 없을 때: 간단 폴백(카드 시도 → 없으면 일반 텍스트)
    try {
      const fallbackKeyword = param.message.trim();
      if (fallbackKeyword) {
        this.searchContext = {
          keyword: fallbackKeyword,
          field: undefined,
          regionHint: fallbackKeyword,
          age: param.age,
          gender: param.gender,
          lastFunction: "fallback",
          excludeIds: [],
        };

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword: fallbackKeyword,
          age: param.age,
          gender: param.gender,
          limit: 3,
          pageIndex: 1,
        });

        if (cards.length > 0) {
          cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });
          return JSON.stringify({ type: "policy_cards", items: cards });
        }

        // ⚠️ 폴백도 결과 없음 → 일반 텍스트
        return `'${fallbackKeyword}' 관련 정책을 찾지 못했어요. 다른 키워드로 다시 시도해보세요.`;
      }
    } catch (e) {
      console.error("폴백 카드검색 실패:", e);
    }

    // 3) 마지막: 모델의 일반 답변(텍스트)
    return choice.message?.content ?? "요청을 이해하지 못했어요.";
  }
}
