// src/services/ChatController.ts
import OpenAI from "openai";
import { YouthPolicyService } from "./YouthPolicyService";

type SearchContext = {
  keyword?: string;
  field?: string;
  regionHint?: string;  // 사용자의 자연어 지역 표현
  regionCode?: string;  // 두 자리 코드
  age?: number;
  gender?: string;
  lastFunction?: "youth_policy_cards" | "youth_policy_diverse" | "fallback";
  excludeIds: string[];
};

// 지역명 → 코드(두 자리)
const REGION_NAME_TO_CODE: Record<string, string> = {
  "서울": "11", "서울시": "11", "서울특별시": "11",
  "부산": "26", "부산시": "26", "부산광역시": "26",
  "대구": "27", "대구시": "27", "대구광역시": "27",
  "인천": "28", "인천시": "28", "인천광역시": "28",
  "광주": "29", "광주시": "29", "광주광역시": "29",
  "대전": "30", "대전시": "30", "대전광역시": "30",
  "울산": "31", "울산시": "31", "울산광역시": "31",
  "세종": "36", "세종시": "36",
  "경기": "41", "경기도": "41",
  "강원": "42", "강원도": "42",
  "충북": "43", "충청북도": "43",
  "충남": "44", "충청남도": "44",
  "전북": "45", "전라북도": "45",
  "전남": "46", "전라남도": "46",
  "경북": "47", "경상북도": "47",
  "경남": "48", "경상남도": "48",
  "제주": "50", "제주도": "50"
};

function resolveRegionCode(input?: string): string | undefined {
  if (!input) return;
  const s = input.replace(/\s+/g, "").toLowerCase();

  for (const [name, code] of Object.entries(REGION_NAME_TO_CODE)) {
    const n = name.toLowerCase();
    if (s.includes(n)) return code;
  }
  const m = input.match(/\b(\d{2})\b/);
  if (m) return m[1];
  return;
}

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

    // 0) "더 보여줘" 컨텍스트
    const isMoreReq = /(더\s*보여줘|다른\s*결과|추가|더\s*많이|다시|또|그\s*다음|다른거)/.test(param.message);
    if (isMoreReq && (this.searchContext.keyword || this.searchContext.regionCode)) {
      if (this.searchContext.excludeIds.length > 20) {
        this.searchContext.excludeIds = this.searchContext.excludeIds.slice(-20);
      }

      const cards = await this.youthPolicyService.fetchDiversePolicyCards({
        keyword: this.searchContext.keyword,
        field: this.searchContext.field,
        regionCode: this.searchContext.regionCode,
        regionHint: this.searchContext.regionHint,
        age: this.searchContext.age ?? param.age,
        gender: this.searchContext.gender ?? param.gender,
        limit: 5,
        excludeIds: this.searchContext.excludeIds,
      });

      if (cards.length > 0) {
        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });
        return JSON.stringify({ type: "policy_cards", items: cards });
      }
      return `조회 가능한 정책을 더 찾지 못했어요.`;
    }

    // 1) LLM 라우팅
    const completion = await this.openai.chat.completions.create({
      model: "gpt-3.5-turbo-1106",
      messages: [
        {
          role: "system",
          content: `너는 사용자의 요구를 분석해 적절한 함수를 호출하는 라우터다.
- 정책 카드 미리보기는 youth_policy_cards 사용(2~3개).
- 특정 정책의 상세가 필요하면 youth_policy_detail 사용.
- 사용자가 "다른 결과/더 보여줘"라고 하면 youth_policy_diverse 사용.
- 지역과 키워드를 분리: "서울 창업" → keyword:"창업", regionHint:"서울".
- 항상 지역이 언급되면 regionHint에서 지역명을 뽑아 전달하라.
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
          description: "여러 페이지에서 다양한 정책 카드를 검색(중복 제거).",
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

      // A) 카드 미리보기
      if (fn.name === "youth_policy_cards") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const naturalRegion = args.regionHint ?? this.searchContext.regionHint ?? param.message;
        const regionCode = resolveRegionCode(naturalRegion);

        this.searchContext = {
          keyword,
          field: args.field,
          regionHint: naturalRegion,
          regionCode,
          age: args.age ?? param.age,
          gender: args.gender ?? param.gender,
          lastFunction: "youth_policy_cards",
          excludeIds: [],
        };

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword,
          field: args.field,
          regionCode,                 // ✅ 코드로 명확 전달
          regionHint: naturalRegion,  // (호환)
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          pageIndex: args.pageIndex ?? 1,
        });

        if (cards.length === 0) {
          return `'${keyword}' 관련 정책을 찾지 못했어요. 다른 키워드나 지역으로 다시 검색해볼까요?`;
        }

        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });
        return JSON.stringify({ type: "policy_cards", items: cards });
      }

      // B) 상세
      if (fn.name === "youth_policy_detail") {
        const detail = await this.youthPolicyService.fetchPolicyDetail(args.id);
        if (!detail) return "상세 정보를 찾을 수 없습니다.";
        return JSON.stringify({ type: "policy_detail", item: detail });
      }

      // C) 다양한 정책
      if (fn.name === "youth_policy_diverse") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const naturalRegion = args.regionHint ?? this.searchContext.regionHint ?? param.message;
        const regionCode = resolveRegionCode(naturalRegion);

        this.searchContext = {
          keyword,
          field: args.field,
          regionHint: naturalRegion,
          regionCode,
          age: args.age ?? param.age,
          gender: args.gender ?? param.gender,
          lastFunction: "youth_policy_diverse",
          excludeIds: this.searchContext.excludeIds,
        };

        const cards = await this.youthPolicyService.fetchDiversePolicyCards({
          keyword,
          field: args.field,
          regionCode,                 // ✅ 외부 API에도 코드 사용
          regionHint: naturalRegion,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          excludeIds: args.excludeIds ?? this.searchContext.excludeIds,
        });

        if (cards.length === 0) {
          return `더 이상 보여드릴 정책을 찾지 못했어요.`;
        }

        cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });
        return JSON.stringify({ type: "policy_cards", items: cards });
      }
    }

    // 2) 함수콜 없음 → 폴백 시도
    try {
      const fallbackKeyword = param.message.trim();
      if (fallbackKeyword) {
        const naturalRegion = fallbackKeyword;
        const regionCode = resolveRegionCode(naturalRegion);

        this.searchContext = {
          keyword: fallbackKeyword,
          field: undefined,
          regionHint: naturalRegion,
          regionCode,
          age: param.age,
          gender: param.gender,
          lastFunction: "fallback",
          excludeIds: [],
        };

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword: fallbackKeyword,
          regionCode,
          age: param.age,
          gender: param.gender,
          limit: 3,
          pageIndex: 1,
        });

        if (cards.length > 0) {
          cards.forEach(c => { if (c.id && !this.searchContext.excludeIds.includes(c.id)) this.searchContext.excludeIds.push(c.id); });
          return JSON.stringify({ type: "policy_cards", items: cards });
        }

        return `'${fallbackKeyword}' 관련 정책을 찾지 못했어요. 다른 키워드로 다시 시도해보세요.`;
      }
    } catch (e) {
      console.error("폴백 카드검색 실패:", e);
    }

    // 3) 마지막 폴백
    return choice.message?.content ?? "요청을 이해하지 못했어요.";
  }
}
