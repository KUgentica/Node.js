// src/services/ChatController.ts
import OpenAI from "openai";
import { MongoClient } from "mongodb";
import { YouthPolicyService } from "./YouthPolicyService";
import { YouthCenterService } from "./YouthCenterService";

type SearchContext = {
  keyword?: string;
  field?: string;
  regionHint?: string; // 사용자의 자연어 지역 표현
  regionCode?: string; // 두 자리 코드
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

// 지역명/코드만 들어온 입력인지 판별
const REGION_NAMES_SET = new Set(
  Object.keys(REGION_NAME_TO_CODE).map((k) => k.replace(/\s+/g, "").toLowerCase())
);
const REGION_CODES_SET = new Set(Object.values(REGION_NAME_TO_CODE));

function isRegionOnlyInput(input?: string): boolean {
  if (!input) return false;
  const n = input.replace(/\s+/g, "").toLowerCase();
  if (REGION_NAMES_SET.has(n)) return true;
  if (/^\d{2}$/.test(n) && REGION_CODES_SET.has(n)) return true;
  return false;
}

// 인사말만 들어온 입력인지 판별
function isGreetingOnly(input?: string): boolean {
  if (!input) return false;
  const s = input.replace(/[^가-힣a-zA-Z]/g, "").toLowerCase(); // 공백/기호 제거
  const greetings = new Set([
    "ㅎㅇ", "하이", "안녕", "안녕하세요", "안뇽",
    "반가워", "반갑습니다", "반갑", "hello", "hi", "hey"
  ]);
  return greetings.has(s);
}

// '정책' 같은 트리비얼 키워드는 비워서 지역 기반 검색만 되도록
function normalizePolicyKeyword(k?: string): string {
  const s = (k ?? "").trim().toLowerCase();
  if (!s) return "";
  const ns = s.replace(/\s+/g, "");
  const trivial = new Set([
    "정책", "청년정책", "정책보여줘", "정책추천", "정책검색", "정책찾아줘",
    "보여줘", "추천", "검색", "찾아줘"
  ]);
  if (trivial.has(ns)) return "";
  if (/^정책(좀|추천해줘|보여줘|찾아줘)?$/.test(s)) return "";
  return k ?? "";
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
        opts.mongoUri ?? process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017"
      );

    this.mongo = mongo;
    this.dbName = opts.dbName ?? process.env.MONGO_DB_NAME ?? "kugentica";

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
  }): Promise<string> {
    await this.ensureMongoConnected();
    console.log("ChatController.send 실행됨:", {
      message: param.message,
      age: param.age,
      gender: param.gender,
    });

    // 👋 인사만 들어오면 고정 멘트로 응답 (요청: 고정 문구)
    if (isGreetingOnly(param.message)) {
      this.searchContext = { excludeIds: [] };
      return "안녕하세요! 청년 정책과 청년 센터 검색을 도와드리는 청년 알림e 챗봇입니다. 무엇을 도와드릴까요?";
    }

    // 지역만 입력한 경우: 안내 문구
    if (isRegionOnlyInput(param.message)) {
      this.searchContext = { excludeIds: [] };
      return "청년 정책과 청년 센터 정보를 제공해 드리고 있어요. 지역명과 함께 정책 또는 센터를 함께 입력해주세요!";
    }

    // 0) "더 보여줘" 컨텍스트 (정책/센터 카드 다양화 공통)
    const isMoreReq = /(더\s*보여줘|다른\s*결과|추가|더\s*많이|다시|또|그\s*다음|다른거)/.test(
      param.message
    );
    if (
      isMoreReq &&
      (this.searchContext.keyword ||
        this.searchContext.regionCode ||
        this.searchContext.lastFunction === "youth_center_cards")
    ) {
      // excludeIds 길이 제한
      if (this.searchContext.excludeIds.length > 20) {
        this.searchContext.excludeIds = this.searchContext.excludeIds.slice(-20);
      }

      // ── 센터 “더 보여줘” 처리 ─────────────────────────
      if (this.searchContext.lastFunction === "youth_center_cards") {
        const naturalRegion = this.searchContext.regionHint ?? param.message;
        const regionCode = this.searchContext.regionCode ?? resolveRegionCode(naturalRegion);

        if (!regionCode && !naturalRegion) {
          return "어느 지역 청년센터를 더 보고 싶으신가요? (예: 서울, 경기)";
        }

        const targetBatch = 12;
        let pool: any[] = [];

        if (regionCode) {
          const byCode = await this.youthCenterService.findByRegionCodeRandom(regionCode, targetBatch);
          pool = pool.concat(byCode);
          console.log("[Center.more] by code", { regionCode, got: byCode.length });
        }

        if (pool.length < 3 && naturalRegion) {
          const byName = await this.youthCenterService.findByRegionNameLooseRandom(naturalRegion, targetBatch);
          pool = pool.concat(byName);
          console.log("[Center.more] by region name", { naturalRegion, got: byName.length });
        }

        if (!pool.length) {
          return `입력하신 지역으로는 청년센터를 찾지 못했어요. 지역명을 정확히 다시 입력해 주세요. (예: 서울, 경기)`;
        }

        const seen = new Set<string>();
        const excludes = new Set(this.searchContext.excludeIds);
        const filtered = pool.filter((c) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
          if (!id || excludes.has(id) || seen.has(id)) return false;
          seen.add(id);
          return true;
        });

        const items = filtered.slice(0, 3);
        if (items.length === 0) {
          return `해당 지역에서 더 보여드릴 센터가 없어요. 다른 지역을 입력해 주세요.`;
        }

        items.forEach((c: any) => {
          const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
          if (id && !this.searchContext.excludeIds.includes(id)) {
            this.searchContext.excludeIds.push(id);
          }
        });

        return JSON.stringify({ type: "center_cards", items });
      }

      // ── 정책 “더 보여줘” ─────────────────────────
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
      ],
      function_call: "auto",
    });

    const choice = completion.choices[0];
    const fn = choice.message?.function_call;

    if (fn) {
      const args = JSON.parse(fn.arguments || "{}");

      // A) 정책 카드 미리보기
      if (fn.name === "youth_policy_cards") {
        const keywordRaw = args.keyword || this.searchContext.keyword || "";
        const keyword = normalizePolicyKeyword(keywordRaw);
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
          regionCode,
          regionHint: naturalRegion,
          age: this.searchContext.age,
          gender: this.searchContext.gender,
          limit: args.limit ?? 3,
          pageIndex: args.pageIndex ?? 1,
        });

        if (cards.length === 0) {
          return `'${keywordRaw}' 관련 정책을 찾지 못했어요. 다른 키워드나 지역으로 다시 검색해주세요.`;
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
        const keywordRaw = args.keyword || this.searchContext.keyword || "";
        const keyword = normalizePolicyKeyword(keywordRaw);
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

      // D) 센터: 지역 랜덤 카드 (항상 3개)
      if (fn.name === "youth_center_cards") {
        const naturalRegion = args.regionHint ?? param.message;
        const regionCode = args.regionCode ?? resolveRegionCode(naturalRegion);
        const limit = 3;

        if (!regionCode && !naturalRegion) {
          return "어느 지역 청년센터를 찾으세요? (예: 서울, 경기)";
        }

        console.log("[ChatController.center_cards] input", {
          message: param.message,
          naturalRegion,
          regionCode,
          limit,
        });

        let items: any[] = [];

        if (regionCode) {
          items = await this.youthCenterService.findByRegionCodeRandom(regionCode, 10);
          console.log("[ChatController.center_cards] by code", {
            regionCode,
            found: items.length,
          });
        }

        if (items.length < limit && naturalRegion) {
          const byName = await this.youthCenterService.findByRegionNameLooseRandom(naturalRegion, 10);
          items = items.concat(byName);
          console.log("[ChatController.center_cards] by region name", {
            naturalRegion,
            found: byName.length,
          });
        }

        if (!items.length) {
          return "입력하신 지역으로는 청년센터를 찾지 못했어요. 지역명을 정확히 다시 입력해 주세요. (예: 서울, 경기도)";
        }

        const excludes = new Set(this.searchContext.excludeIds);
        const uniqSeen = new Set<string>();
        const filtered = items
          .filter((c) => {
            const id = c?.id || c?._id?.toString?.() || c?.cntrSn || c?.cntrNm;
            if (!id || excludes.has(id) || uniqSeen.has(id)) return false;
            uniqSeen.add(id);
            return true;
          })
          .slice(0, limit);

        if (!filtered.length) {
          return "해당 지역에서 더 보여드릴 센터가 없어요. 다른 지역을 입력해 주세요.";
        }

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
      const text = param.message.trim();
      if (text) {
        const regionCode = resolveRegionCode(text);
        const askPolicy = /정책/.test(text);
        const askCenter = /센터/.test(text);

        // 지역 + '정책' 패턴이면 키워드 비우고 지역기반 정책검색
        if (regionCode && askPolicy && !askCenter) {
          this.searchContext = {
            keyword: "",
            field: undefined,
            regionHint: text,
            regionCode,
            age: param.age,
            gender: param.gender,
            lastFunction: "fallback",
            excludeIds: [],
          };

          const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
            keyword: "",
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

          return `해당 지역에서 바로 보여드릴 정책을 찾지 못했어요. 다른 키워드를 함께 입력해 주세요. (예: 서울 일자리, 경기도 취업)`;
        }

        // 일반 폴백: 사용자가 적은 문장을 키워드로 시도
        const fallbackKeyword = normalizePolicyKeyword(text);
        const naturalRegion = text;
        const rc = resolveRegionCode(naturalRegion);

        this.searchContext = {
          keyword: fallbackKeyword,
          field: undefined,
          regionHint: naturalRegion,
          regionCode: rc,
          age: param.age,
          gender: param.gender,
          lastFunction: "fallback",
          excludeIds: [],
        };

        const cards = await this.youthPolicyService.fetchPolicyCardsForUI({
          keyword: fallbackKeyword,
          regionCode: rc,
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

        return `'${text}' 관련 정책을 찾지 못했어요. 다른 키워드로 다시 시도해보세요.`;
      }
    } catch (e) {
      console.error("폴백 카드검색 실패:", e);
    }

    // 3) 마지막 폴백
    return "요청을 이해하지 못했어요.";
  }
}
