// src/services/ChatController.ts
import OpenAI from "openai";
import { MongoClient } from "mongodb";
import { YouthPolicyService } from "./YouthPolicyService";
import { YouthCenterService } from "./YouthCenterService";

type SearchContext = {
  keyword?: string;
  field?: string;
  regionHint?: string;  // 사용자의 자연어 지역 표현
  regionCode?: string;  // 두 자리 코드
  age?: number;
  gender?: string;
  lastFunction?: "youth_policy_cards" | "youth_policy_diverse" | "youth_center_cards" | "fallback";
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
  "제주": "50", "제주도": "50",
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
  private youthCenterService: YouthCenterService;

  private mongo: MongoClient;
  private connected = false;
  private dbName: string;

  private searchContext: SearchContext = { excludeIds: [] };

  constructor(
    apiKey: string,
    opts: { mongo?: MongoClient; mongoUri?: string; dbName?: string } = {}
  ) {
    if (!apiKey) throw new Error("OPENAI_API_KEY가 없습니다.");
    this.openai = new OpenAI({ apiKey });

    const mongo =
      opts.mongo ??
      new MongoClient(
        opts.mongoUri ?? process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017"
      );

    this.mongo = mongo;
    this.dbName = opts.dbName ?? process.env.MONGO_DB_NAME ?? "app";

    this.youthPolicyService = new YouthPolicyService();
    this.youthCenterService = new YouthCenterService(this.mongo, this.dbName);
  }

  private async ensureMongoConnected() {
    if (!this.connected) {
      await this.mongo.connect();
      this.connected = true;
    }
  }

  public async send(param: {
    message: string;
    age?: number;
    gender?: string;
    // 🔥 위치기반 제거: lat/lng 삭제
  }): Promise<string> {
    await this.ensureMongoConnected();
    console.log("ChatController.send 실행됨:", {
      message: param.message,
      age: param.age,
      gender: param.gender,
    });

    // 0) "더 보여줘" 컨텍스트 (정책/센터 카드 다양화 공통)
    const isMoreReq = /(더\s*보여줘|다른\s*결과|추가|더\s*많이|다시|또|그\s*다음|다른거)/.test(
      param.message
    );
    if (isMoreReq && (this.searchContext.keyword || this.searchContext.regionCode || this.searchContext.lastFunction === "youth_center_cards")) {
      // excludeIds 길이 제한
      if (this.searchContext.excludeIds.length > 20) {
        this.searchContext.excludeIds = this.searchContext.excludeIds.slice(-20);
      }

      // ── 센터 “더 보여줘” 처리 ──────────────────────────────
      if (this.searchContext.lastFunction === "youth_center_cards") {
        const naturalRegion = this.searchContext.regionHint ?? param.message;
        const regionCode = this.searchContext.regionCode ?? resolveRegionCode(naturalRegion);
        const targetBatch = 12; // 여유치로 가져와서 중복 제거 후 3개 슬라이스
        let pool: any[] = [];

        if (regionCode) {
          const byCode = await this.youthCenterService.findByRegionCodeRandom(regionCode, targetBatch);
          pool = pool.concat(byCode);
          console.log("[Center.more] by code", { regionCode, got: byCode.length });
        }

        if (pool.length < 3) {
          const byName = await this.youthCenterService.findByRegionNameLooseRandom(naturalRegion, targetBatch);
          pool = pool.concat(byName);
          console.log("[Center.more] by region name", { naturalRegion, got: byName.length });
        }

        if (pool.length < 3) {
          const national = await this.youthCenterService.findByRegionNameLooseRandom("전국", targetBatch);
          pool = pool.concat(national);
          console.log("[Center.more] fallback national", { got: national.length });
        }

        // 중복 제거 + exclude 필터
        const seen = new Set<string>();
        const excludes = new Set(this.searchContext.excludeIds);
        const filtered = pool.filter((c) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm; // 가능한 id 후보
          if (!id || excludes.has(id) || seen.has(id)) return false;
          seen.add(id);
          return true;
        });

        const items = filtered.slice(0, 3);
        if (items.length === 0) {
          return `해당 지역에서 더 보여드릴 센터가 없어요.`;
        }

        // excludeIds 업데이트
        items.forEach((c: any) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
          if (id && !this.searchContext.excludeIds.includes(id)) {
            this.searchContext.excludeIds.push(id);
          }
        });

        return JSON.stringify({ type: "center_cards", items });
      }

      // ── 정책 “더 보여줘” 기존 로직 ─────────────────────────
      const cards = await this.youthPolicyService.fetchDiversePolicyCards({
        keyword: this.searchContext.keyword,
        field: this.searchContext.field,
        regionCode: this.searchContext.regionCode,
        regionHint: this.searchContext.regionHint,
        age: this.searchContext.age ?? param.age,
        gender: this.searchContext.gender ?? param.gender,
        limit: 3,
        excludeIds: this.searchContext.excludeIds,
      });

      if (cards.length > 0) {
        cards.forEach((c: any) => {
          if (c.id && !this.searchContext.excludeIds.includes(c.id)) {
            this.searchContext.excludeIds.push(c.id);
          }
        });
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
- "서울 청년센터/경기 센터" 등은 youth_center_cards 사용(항상 3개).
- 함수명을 제외하고 불필요한 자연어 답변은 하지 마라.`,
        },
        { role: "user", content: param.message },
      ],
      functions: [
        // ===== 정책 관련 =====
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
              pageIndex: { type: "number" },
            },
            required: ["keyword"],
          },
        },
        {
          name: "youth_policy_detail",
          description: "정책 상세(팝업용)를 조회한다.",
          parameters: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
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
              excludeIds: { type: "array", items: { type: "string" } },
            },
            required: ["keyword"],
          },
        },
        // ===== 센터(청년센터) 관련 =====
        {
          name: "youth_center_cards",
          description: "지역(자연어/코드)으로 청년센터를 랜덤으로 조회한다.",
          parameters: {
            type: "object",
            properties: {
              regionHint: { type: "string" },
              regionCode: { type: "string" },
              limit: { type: "number" },
            },
          },
        },
        // 🔥 위치기반 함수 제거: youth_center_nearby 삭제
      ],
      function_call: "auto",
    });

    const choice = completion.choices[0];
    const fn = choice.message?.function_call;

    if (fn) {
      const args = JSON.parse(fn.arguments || "{}");

      // A) 정책 카드 미리보기
      if (fn.name === "youth_policy_cards") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const naturalRegion =
          args.regionHint ?? this.searchContext.regionHint ?? param.message;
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
          regionCode,
          regionHint: naturalRegion,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          pageIndex: args.pageIndex ?? 1,
        });

        if (cards.length === 0) {
          return `'${keyword}' 관련 정책을 찾지 못했어요. 다른 키워드나 지역으로 다시 검색해볼까요?`;
        }

        cards.forEach((c: any) => {
          if (c.id && !this.searchContext.excludeIds.includes(c.id)) {
            this.searchContext.excludeIds.push(c.id);
          }
        });
        return JSON.stringify({ type: "policy_cards", items: cards });
      }

      // B) 정책 상세
      if (fn.name === "youth_policy_detail") {
        const detail = await this.youthPolicyService.fetchPolicyDetail(args.id);
        if (!detail) return "상세 정보를 찾을 수 없습니다.";
        return JSON.stringify({ type: "policy_detail", item: detail });
      }

      // C) 정책 다양하게 (추가 페이지)
      if (fn.name === "youth_policy_diverse") {
        const keyword = args.keyword || this.searchContext.keyword || "";
        const naturalRegion =
          args.regionHint ?? this.searchContext.regionHint ?? param.message;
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
          regionCode,
          regionHint: naturalRegion,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          excludeIds: args.excludeIds ?? this.searchContext.excludeIds,
        });

        if (cards.length === 0) {
          return `더 이상 보여드릴 정책을 찾지 못했어요.`;
        }

        cards.forEach((c: any) => {
          if (c.id && !this.searchContext.excludeIds.includes(c.id)) {
            this.searchContext.excludeIds.push(c.id);
          }
        });
        return JSON.stringify({ type: "policy_cards", items: cards });
      }

      // D) 센터: 지역 랜덤 카드 (항상 3개, 코드→이름 fallback)
      if (fn.name === "youth_center_cards") {
        const naturalRegion = args.regionHint ?? param.message;
        const regionCode = args.regionCode ?? resolveRegionCode(naturalRegion);
        const limit = 3; // ✅ 항상 3개

        console.log("[ChatController.center_cards] input", {
          message: param.message,
          naturalRegion,
          regionCode,
          limit,
        });

        let items: any[] = [];

        if (regionCode) {
          items = await this.youthCenterService.findByRegionCodeRandom(
            regionCode,
            10 // 여유치 가져와서 필터링
          );
          console.log("[ChatController.center_cards] by code", {
            regionCode,
            found: items.length,
          });
        }

        if (!items.length) {
          items = await this.youthCenterService.findByRegionNameLooseRandom(
            naturalRegion,
            10
          );
          console.log("[ChatController.center_cards] by region name", {
            naturalRegion,
            found: items.length,
          });
        }

        if (!items.length) {
          items = await this.youthCenterService.findByRegionNameLooseRandom(
            "전국",
            10
          );
          console.log("[ChatController.center_cards] fallback national", {
            found: items.length,
          });
        }

        if (!items.length) return "해당 지역의 청년센터를 찾지 못했어요.";

        // excludeIds 반영 및 3개로 잘라내기
        const excludes = new Set(this.searchContext.excludeIds);
        const uniqSeen = new Set<string>();
        const filtered = items.filter((c) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
          if (!id || excludes.has(id) || uniqSeen.has(id)) return false;
          uniqSeen.add(id);
          return true;
        }).slice(0, limit);

        // 컨텍스트 업데이트
        this.searchContext = {
          ...this.searchContext,
          regionHint: naturalRegion,
          regionCode,
          lastFunction: "youth_center_cards",
          excludeIds: this.searchContext.excludeIds ?? [],
        };

        filtered.forEach((c: any) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
          if (id && !this.searchContext.excludeIds.includes(id)) {
            this.searchContext.excludeIds.push(id);
          }
        });

        return JSON.stringify({ type: "center_cards", items: filtered });
      }
    }

    // 2) 함수콜 없음 → 정책 키워드 폴백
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
          cards.forEach((c: any) => {
            if (c.id && !this.searchContext.excludeIds.includes(c.id)) {
              this.searchContext.excludeIds.push(c.id);
            }
          });
          return JSON.stringify({ type: "policy_cards", items: cards });
        }

        return `'${fallbackKeyword}' 관련 정책을 찾지 못했어요. 다른 키워드로 다시 시도해보세요.`;
      }
    } catch (e) {
      console.error("폴백 카드검색 실패:", e);
    }

    // 3) 마지막 폴백
    return "요청을 이해하지 못했어요.";
  }
}
