// src/services/YouthPolicyService.ts
import axios, { AxiosResponse } from "axios";
import { MongoClient } from "mongodb";

const BASE_URL = "https://www.youthcenter.go.kr/go/ythip/getPlcy";
const AXIOS_TIMEOUT = 10000 as const;
const DEFAULT_DISPLAY_COUNT = 100 as const;

export type Field =
  | "일자리"
  | "주거"
  | "교육"
  | "복지"
  | "창업"
  | "건강"
  | "문화"
  | "교통"
  | "금융"
  | "생활";

interface YouthPolicyItem {
  plcyId?: string;
  plcyNm?: string;
  plcyKywdNm?: string;
  plcyExplnCn?: string;
  sprtSclCnt?: string;
  earnMinAmt?: string;
  earnMaxAmt?: string;
  ptcpPrpTrgtCn?: string;
  addAplyQlfcCndCn?: string;
  zipCd?: string;        // 예: "11,41,44" 혹은 "11000,41000"
  aplyYmd?: string;      // 운영기간
  sprtTrgtMinAge?: string;
  sprtTrgtMaxAge?: string;
  sprtTrgtAgeLmtYn?: string; // Y/N
  // (DB 쪽에 있을 수 있는 필드)
  plcyTitle?: string;
  lclsfNm?: string | number;
  mclsfNm?: string | number;
  [k: string]: any;
}

export interface PolicyCard {
  id?: string;
  title: string;
  summary: string;
  target: string;
  ageRange: string;
  incomeRange: string;
  region: string;
  period: string;
  supportScale: string;
  link: string;
  cta: { label: string; url: string };
  field?: Field;
  keywords?: string[];
}

/** 카테고리 매핑 (대/중분류 이름 ↔ 코드) */
interface CategoryMapping {
  lclsfNm: string;
  lclsfName: string;
  mclsfNm: string;
  mclsfName: string;
}

const CATEGORY_MAPPINGS: CategoryMapping[] = [
  // 일자리 (001)
  { lclsfNm: "001", lclsfName: "일자리", mclsfNm: "001", mclsfName: "취업" },
  { lclsfNm: "001", lclsfName: "일자리", mclsfNm: "002", mclsfName: "재직자" },
  { lclsfNm: "001", lclsfName: "일자리", mclsfNm: "003", mclsfName: "창업" },
  { lclsfNm: "001", lclsfName: "일자리", mclsfNm: "004", mclsfName: "취업/재직자/창업" },

  // 주거 (002)
  { lclsfNm: "002", lclsfName: "주거", mclsfNm: "005", mclsfName: "주택 및 거주자" },
  { lclsfNm: "002", lclsfName: "주거", mclsfNm: "006", mclsfName: "기숙사" },
  { lclsfNm: "002", lclsfName: "주거", mclsfNm: "007", mclsfName: "전월세 및 주거급여지원" },
  { lclsfNm: "002", lclsfName: "주거", mclsfNm: "008", mclsfName: "주택/기숙사/전월세" },

  // 교육 (003)
  { lclsfNm: "003", lclsfName: "교육", mclsfNm: "009", mclsfName: "미래역량강화" },
  { lclsfNm: "003", lclsfName: "교육", mclsfNm: "010", mclsfName: "교육비지원" },
  { lclsfNm: "003", lclsfName: "교육", mclsfNm: "011", mclsfName: "온라인교육" },
  { lclsfNm: "003", lclsfName: "교육", mclsfNm: "012", mclsfName: "미래역량/교육비/온라인" },

  // 복지문화 (004)
  { lclsfNm: "004", lclsfName: "복지문화", mclsfNm: "013", mclsfName: "취약계층 및 금융지원" },
  { lclsfNm: "004", lclsfName: "복지문화", mclsfNm: "014", mclsfName: "건강" },
  { lclsfNm: "004", lclsfName: "복지문화", mclsfNm: "015", mclsfName: "예술인지원" },
  { lclsfNm: "004", lclsfName: "복지문화", mclsfNm: "016", mclsfName: "문화활동" },

  // 참여권리 (005)
  { lclsfNm: "005", lclsfName: "참여권리", mclsfNm: "017", mclsfName: "청년참여" },
  { lclsfNm: "005", lclsfName: "참여권리", mclsfNm: "018", mclsfName: "정책인프라구축" },
  { lclsfNm: "005", lclsfName: "참여권리", mclsfNm: "019", mclsfName: "청년국제교류" },
  { lclsfNm: "005", lclsfName: "참여권리", mclsfNm: "020", mclsfName: "권익보호" },
];

export class YouthPolicyService {
  // 표시용 지역명(첫 prefix 기준). 11=서울
  private static readonly CODE_TO_REGION: Record<string, string> = {
    "11": "서울",
    "26": "부산",
    "27": "대구",
    "28": "인천",
    "29": "광주",
    "30": "대전",
    "31": "울산",
    "36": "세종",
    "41": "경기",
    "42": "강원",
    "43": "충북",
    "44": "충남",
    "45": "전북",
    "46": "전남",
    "47": "경북",
    "48": "경남",
    "50": "제주",
  };

  private fieldSynonyms: Record<string, Field> = {
    일자리: "일자리",
    취업: "일자리",
    고용: "일자리",
    job: "일자리",
    주거: "주거",
    housing: "주거",
    교육: "교육",
    scholarship: "교육",
    교육비: "교육",
    복지: "복지",
    welfare: "복지",
    창업: "창업",
    startup: "창업",
    기업가정신: "창업",
    건강: "건강",
    health: "건강",
    문화: "문화",
    culture: "문화",
    교통: "교통",
    transport: "교통",
    금융: "금융",
    finance: "금융",
    생활: "생활",
    life: "생활",
  };

  // ===== 유틸 =====
  private clean = (v?: unknown): string => (v ?? "").toString().replace(/\s+/g, " ").trim();
  private hasText = (v?: unknown): boolean => this.clean(v).length > 0;
  private num = (v?: unknown): number => {
    const s = (v ?? "").toString().replace(/[^0-9]/g, "");
    return s ? Number(s) : 0;
  };

  private zipPrefixes(zipCd?: string): string[] {
    if (!zipCd) return [];
    return Array.from(
      new Set(
        zipCd
          .split(",")
          .map((t) => this.clean(t).substring(0, 2))
          .filter((p) => /^\d{2}$/.test(p))
      )
    );
  }

  /** 여러 prefix가 있으면 전국 취급(표시용). */
  private isNationwide(zipCd?: string): boolean {
    const prefixes = this.zipPrefixes(zipCd);
    return prefixes.length >= 2;
  }

  /** 표시용 지역명: 전국이면 '전국', 아니면 첫 prefix */
  private zipCdToRegion(zipCd?: string): string {
    if (!zipCd) return "정보 없음";
    if (this.isNationwide(zipCd)) return "전국";
    const firstPrefix = this.clean(zipCd).split(",")[0].trim().substring(0, 2);
    return YouthPolicyService.CODE_TO_REGION[firstPrefix] ?? "기타";
  }

  /** 운영기간 파싱: 다양한 포맷 & 오픈엔드 인식 */
  private parseEndDate(aplyYmd?: string): Date | undefined {
    const raw = (aplyYmd ?? "").trim();
    if (!raw) return; // 빈 값은 여기서 판단하지 않음(유효성은 isStillValid에서 처리)

    // 오픈엔드(=상시 취급) 키워드: 별도 공지/연중/수시/예산 소진/선착순 등
    if (/(상시|수시|연중|연중상시|별도\s*공지|예산\s*소진\s*시|예산소진시|소진\s*시|선착순)/.test(raw)) {
      return;
    }

    // 정규화
    let s = raw
      .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)) // 전각 → 반각
      .replace(/\s+/g, "")
      .replace(/[~∼～﹘﹣–—]/g, "~")
      .replace(/[.\/년]/g, "-")
      .replace(/월/g, "-")
      .replace(/일/g, "")
      .replace(/[()（）\[\]【】가-힣a-zA-Z]+/g, ""); // 요일/괄호 등 제거

    // YYYY-M-D 추출
    const tokens: string[] = [];
    const reLoose = /(\d{4})-(\d{1,2})-(\d{1,2})/g;
    let m: RegExpExecArray | null;
    while ((m = reLoose.exec(s))) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (y >= 1900 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        tokens.push(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
      }
    }

    // YYYYMMDD 보정
    const reCompact = /(\d{4})(\d{2})(\d{2})/g;
    while ((m = reCompact.exec(s))) {
      tokens.push(`${m[1]}-${m[2]}-${m[3]}`);
    }

    // 2자리 연도 YY-M-D → 20YY 가정
    const reYY = /(\d{2})-(\d{1,2})-(\d{1,2})/g;
    while ((m = reYY.exec(s))) {
      const yy = parseInt(m[1], 10);
      const y = 2000 + yy;
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        tokens.push(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
      }
    }

    const endStr = tokens.length ? tokens[tokens.length - 1] : undefined;
    if (!endStr) return;

    // 타임존 안전: 숫자 생성자(로컬) + 그 날 23:59:59까지 유효
    const [yy, mm, dd] = endStr.split("-").map((n) => parseInt(n, 10));
    const dEnd = new Date(yy, mm - 1, dd, 23, 59, 59, 999);
    return isNaN(dEnd.getTime()) ? undefined : dEnd;
  }

  /** 지난 정책 제외 규칙:
   *  - aplyYmd가 비어있으면 "마감"으로 간주 → false
   *  - 오픈엔드(상시/연중/별도공지/예산소진 등) → true
   *  - 날짜 파싱 성공 시 오늘 자정 이후면 true
   */
  private isStillValid(aplyYmd?: string, idLike?: any): boolean {
    // ✅ 요구사항: 빈 필드는 마감으로 간주(제외)
    if (!this.hasText(aplyYmd)) {
      const idStr = (idLike ?? "").toString();
      return idStr.startsWith("2025");
    }
  
    // ② 정상 파싱 & 오픈엔드 처리
    const end = this.parseEndDate(aplyYmd);
    if (!end) return true; // 상시/연중/예산소진/선착순 등
  
    const now = new Date();
    const floor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return end >= floor;
  }

  /** 두 자리 지역코드를 zipCd의 개별 토큰에서 정확히 매칭 */
  private buildStrictZipPrefixRegex(code2: string): RegExp {
    // 토큰은 "11" 또는 "11000"처럼 올 수 있음. 콤마로 구분됨.
    // (^|,)11(\d{3})?(,|$)
    return new RegExp(`(?:^|,)${code2}\\d{0,3}(?:,|$)`);
  }

  private pickDetailId(item: YouthPolicyItem): string | undefined {
    const candidates = [
      item.plcyId,
      item.srchPolicyId,
      item.policyId,
      item.plcySn,
      item.plcySeq,
      item.plcyNo,
    ];
    for (const v of candidates) {
      if (!v) continue;
      const s = String(v).trim();
      if (/^\d{20}$/.test(s)) return s;
      if (s.length) return s;
    }
    return;
  }

  private buildDetailUrl(item: YouthPolicyItem): string {
    const id = this.pickDetailId(item);
    return id
      ? `https://www.youthcenter.go.kr/youthPolicy/ythPlcyTotalSearch/ythPlcyDetail/${encodeURIComponent(
          id
        )}?isNew=N`
      : `https://www.youthcenter.go.kr/youthPolicy/ythPlcyTotalSearch?query=${encodeURIComponent(
          this.clean(item.plcyNm)
        )}`;
  }

  private formatIncome(minStr?: string, maxStr?: string): string {
    const min = this.num(minStr);
    const max = this.num(maxStr);
    if (!min && !max) return "제한 없음";
    if (!min) return `${max.toLocaleString("ko-KR")}원 이하`;
    if (!max) return `${min.toLocaleString("ko-KR")}원 이상`;
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return `${lo.toLocaleString("ko-KR")}원 ~ ${hi.toLocaleString("ko-KR")}원`;
  }

  private extractAgeFromText(
    ...texts: Array<string | undefined>
  ): { min?: number; max?: number; label?: string } {
    const s = this.clean(texts.filter(Boolean).join(" "));
    if (!s) return {};
    let m = s.match(/만?\s*(\d{1,2})\s*세\s*[~\-–]\s*만?\s*(\d{1,2})\s*세/);
    if (m) return { min: +m[1], max: +m[2], label: `${m[1]}세 ~ ${m[2]}세` };
    m = s.match(/(\d{1,2})\s*[~\-–]\s*(\d{1,2})\s*세/);
    if (m) return { min: +m[1], max: +m[2], label: `${m[1]}세 ~ ${m[2]}세` };
    m = s.match(/만?\s*(\d{1,2})\s*세\s*이상/);
    if (m) return { min: +m[1], label: `${m[1]}세 이상` };
    m = s.match(/만?\s*(\d{1,2})\s*세\s*이하/);
    if (m) return { max: +m[1], label: `${m[1]}세 이하` };
    return {};
  }

  private detectAge(item: YouthPolicyItem): {
    min?: number;
    max?: number;
    explicitUnlimited: boolean;
  } {
    const minN = this.num(item.sprtTrgtMinAge);
    const maxN = this.num(item.sprtTrgtMaxAge);

    if (minN || maxN) return { min: minN || undefined, max: maxN || undefined, explicitUnlimited: false };

    const hit = this.extractAgeFromText(item.ptcpPrpTrgtCn, item.addAplyQlfcCndCn, item.plcyExplnCn);
    if (hit.min || hit.max) return { min: hit.min, max: hit.max, explicitUnlimited: false };

    const s = this.clean(
      `${item.ptcpPrpTrgtCn || ""} ${item.addAplyQlfcCndCn || ""} ${item.plcyExplnCn || ""}`
    );
    const hasAnyAgeNumber = /\d{1,2}\s*세/.test(s);
    if (!hasAnyAgeNumber) {
      const apiSaysNoLimit = this.clean(item.sprtTrgtAgeLmtYn).toUpperCase() === "N";
      const textSaysNoLimit = /(연령|나이)\s*(제한\s*없음|무관|무제한|제한X|무)\b/i.test(s);
      if (apiSaysNoLimit || textSaysNoLimit) return { explicitUnlimited: true };
    }
    return { explicitUnlimited: false };
  }

  private formatAgeWithFallback(item: YouthPolicyItem): string {
    const d = this.detectAge(item);
    if (d.min || d.max) {
      if (d.min && d.max) return `${d.min}세 ~ ${d.max}세`;
      if (d.min) return `${d.min}세 이상`;
      if (d.max) return `${d.max}세 이하`;
    }
    if (d.explicitUnlimited) return "제한 없음";
    return "제한 없음";
  }

  private extractSupportScaleFromText(...texts: Array<string | undefined>): string | undefined {
    const s = this.clean(texts.filter(Boolean).join(" "));
    if (!s) return;
    const mCnt = s.match(/(\d{1,3}(?:,\d{3})*)\s*명/);
    if (mCnt) return `${mCnt[1]}명`;
    const patterns = [
      /\b(최대|연|월)?\s*\d{1,3}(?:,\d{3})*\s*(원|만원|억원|천원)\b/g,
      /\b바우처\s*\d{1,3}(?:,\d{3})*\s*(원|만원)\b/g,
      /\b한도\s*\d{1,3}(?:,\d{3})*\s*(원|만원|억원)\b/g,
      /\b지원금\s*\d{1,3}(?:,\d{3})*\s*(원|만원|억원)\b/g,
    ];
    for (const p of patterns) {
      const found = s.match(p);
      if (found?.length) return Array.from(new Set(found)).slice(0, 2).join(" / ");
    }
    return;
  }

  private formatSupportScaleWithFallback(item: YouthPolicyItem): string {
    const raw = this.clean(item.sprtSclCnt);
    if (this.hasText(raw) && raw !== "0") return raw;
    return (
      this.extractSupportScaleFromText(item.plcyExplnCn, item.ptcpPrpTrgtCn, item.addAplyQlfcCndCn) ?? "정보 없음"
    );
  }

  private formatPeriodForDisplay(raw?: string): string {
    const s = this.clean(raw);
    if (!s) return "상시";

    if (/(상시|수시|연중|연중상시|별도\s*공지|예산\s*소진\s*시|예산소진시|소진\s*시|선착순)/.test(s)) {
      return s;
    }

    // 다양한 틸드/대시를 통일
    let out = s.replace(/[~∼～﹘﹣–—-]+/g, " ~ ");

    // 8자리 날짜를 YYYY.MM.DD로 변환
    out = out.replace(/\b(\d{4})(\d{2})(\d{2})\b/g, (_m, y, mo, d) => `${y}.${mo}.${d}`);

  return out;
    
  }

  // 외부 API (다양 검색/상세용)
  private async callApi(params: Record<string, string | number | undefined>): Promise<YouthPolicyItem[]> {
    const apiKey = process.env.YOUTH_POLICY_API_KEY;
    if (!apiKey) throw new Error("YOUTH_POLICY_API_KEY 환경 변수가 설정되지 않았습니다.");

    const query = {
      apiKeyNm: apiKey,
      rtnType: "json",
      pageIndex: 1,
      displayCount: DEFAULT_DISPLAY_COUNT,
      ...params,
    };

    const res: AxiosResponse<any> = await axios.get(BASE_URL, { params: query, timeout: AXIOS_TIMEOUT });
    return res.data?.result?.youthPolicyList ?? [];
  }

  private toPolicyCard(item: YouthPolicyItem, field?: Field): PolicyCard {
    const ageRange = this.formatAgeWithFallback(item);
    const incomeRange = this.formatIncome(item.earnMinAmt, item.earnMaxAmt);
    const supportScale = this.formatSupportScaleWithFallback(item);

    const regionName = this.zipCdToRegion(item.zipCd);
    const link = this.buildDetailUrl(item);
    const target = this.clean(`${item.ptcpPrpTrgtCn || ""} ${item.addAplyQlfcCndCn || ""}`) || "정보 없음";
    // period는 빈 값이 넘어오지 않도록 상위 isStillValid/DB쿼리에서 걸러짐(안전상 fallback 유지)
    const period = this.hasText(item.aplyYmd)
  ? this.formatPeriodForDisplay(item.aplyYmd)
  : "상시";
    return {
      id: this.pickDetailId(item) || item.plcyId,
      title: this.clean(item.plcyNm || item.plcyTitle),
      summary: this.clean(item.plcyExplnCn),
      target,
      ageRange,
      incomeRange,
      region: regionName,
      period,
      supportScale,
      link,
      cta: { label: "자세히 보기/신청하기", url: link },
      field,
      keywords: this.hasText(item.plcyKywdNm) ? this.clean(item.plcyKywdNm).split(/[\s,]+/) : [],
    };
  }

  // ===== 카테고리 문자열 → 코드 유틸 (문자열 포함 매칭) =====
  private inferCategoryCodesFromKeyword(keyword: string): {
    lclsfCodes: string[];
    mclsfCodes: string[];
  } {
    const kw = this.clean(keyword).toLowerCase();
    const lclsfSet = new Set<string>();
    const mclsfSet = new Set<string>();

    // 1) 대분류 이름 포함 검사
    CATEGORY_MAPPINGS.forEach((m) => {
      if (m.lclsfName.toLowerCase().includes(kw)) {
        lclsfSet.add(m.lclsfNm);
      }
    });

    // 2) 중분류 이름 포함 검사
    CATEGORY_MAPPINGS.forEach((m) => {
      if (m.mclsfName.toLowerCase().includes(kw)) {
        mclsfSet.add(m.mclsfNm);
      }
    });

    return {
      lclsfCodes: Array.from(lclsfSet),
      mclsfCodes: Array.from(mclsfSet),
    };
  }

  /** "001" → ["001", 1] 처럼 문자열/숫자 혼합으로 $in 대응 */
  private toMixedCodeArray(codes: string[]): Array<string | number> {
    const out = new Set<string | number>();
    codes.forEach((c) => {
      const s = (c || "").trim();
      if (!s) return;
      out.add(s); // "001"
      const num = Number(s.replace(/^0+/, "") || "0");
      if (!Number.isNaN(num)) out.add(num); // 1
    });
    return Array.from(out);
  }

  // ============ 공개 API들 ============

  /** DB 기반 카드 목록 (정확 지역 필터 + 지난 정책 제거 + 키워드 필터링 + 운영기간 빈 값 제외) */
  public async fetchPolicyCardsForUI(params: {
    keyword?: string;
    regionCode?: string; // 두 자리
    limit?: number;
    excludeIds?: string[];
    field?: string;
    regionHint?: string;
    age?: number;
    gender?: string;
    pageIndex?: number;
  }): Promise<
    Array<
      Pick<
        PolicyCard,
        | "id"
        | "title"
        | "summary"
        | "period"
        | "region"
        | "cta"
        | "link"
        | "ageRange"
        | "incomeRange"
        | "supportScale"
      >
    >
  > {
    const { keyword = "", limit = 3, excludeIds = [] } = params;
    const regionCodeInput =
      params.regionCode && /^\d{2}$/.test(params.regionCode) ? params.regionCode : undefined;

    const uri =
      "mongodb+srv://kugentica:kugentica5432@cluster0.jy2pvwx.mongodb.net/kugentica?retryWrites=true&w=majority&appName=Cluster0";
    const client = new MongoClient(uri);

    try {
      await client.connect();
      const db = client.db("kugentica");
      const collection = db.collection("youth_policy");

      // 공통 AND 조건 (지역, 제외ID, 운영기간 존재)
      const baseAnd: any[] = [];
      if (regionCodeInput) {
        baseAnd.push({
          zipCd: { $regex: this.buildStrictZipPrefixRegex(regionCodeInput) },
        });
      }
      if (excludeIds.length) {
        baseAnd.push({ plcyId: { $nin: excludeIds } });
      }
      // ✅ 운영기간 필드 비어있는 문서 제외
      baseAnd.push({ aplyYmd: { $exists: true, $ne: "" } });

      let results: any[] = [];

      // 🔥 키워드 → (1) 대분류 포함 → (2) 중분류 포함 → (3) plcyKywdNm 포함
      if (this.hasText(keyword)) {
        const { lclsfCodes, mclsfCodes } = this.inferCategoryCodesFromKeyword(keyword);

        if (lclsfCodes.length) {
          const mixed = this.toMixedCodeArray(lclsfCodes);
          results = await collection
            .find({ $and: [...baseAnd, { lclsfNm: { $in: mixed } }] })
            .limit(400)
            .toArray();
        }

        if (!results.length && mclsfCodes.length) {
          const mixed = this.toMixedCodeArray(mclsfCodes);
          results = await collection
            .find({ $and: [...baseAnd, { mclsfNm: { $in: mixed } }] })
            .limit(400)
            .toArray();
        }

        if (!results.length) {
          const safe = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          results = await collection
            .find({
              $and: [...baseAnd, { plcyKywdNm: { $regex: safe, $options: "i" } }],
            })
            .limit(400)
            .toArray();
        }
      } else {
        results = await collection.find({ $and: baseAnd }).limit(400).toArray();
      }

      // 기간 유효(여기서도 한 번 더 보수적으로 거르기)
      const valid = results.filter((item: any) =>
        this.isStillValid(item.aplyYmd, item.plcyId ?? item._id ?? item.id)
      );
      
      // 랜덤 셔플 후 limit
      const shuffled = [...valid].sort(() => Math.random() - 0.5).slice(0, limit);

      return shuffled.map((item: any) => {
        const normalized: YouthPolicyItem = {
          plcyId: item.plcyId ?? item._id ?? item.id,
          plcyNm: item.plcyTitle ?? item.plcyNm ?? "",
          plcyKywdNm: item.plcyKywdNm,
          plcyExplnCn: item.plcyExplnCn,
          sprtSclCnt: item.sprtSclCnt,
          earnMinAmt: item.earnMinAmt,
          earnMaxAmt: item.earnMaxAmt,
          ptcpPrpTrgtCn: item.ptcpPrpTrgtCn,
          addAplyQlfcCndCn: item.addAplyQlfcCndCn,
          zipCd: item.zipCd,
          aplyYmd: item.aplyYmd,
          sprtTrgtMinAge: item.sprtTrgtMinAge,
          sprtTrgtMaxAge: item.sprtTrgtMaxAge,
          sprtTrgtAgeLmtYn: item.sprtTrgtAgeLmtYn,
          lclsfNm: item.lclsfNm,
          mclsfNm: item.mclsfNm,
        };
        const card = this.toPolicyCard(normalized);
        return {
          id: card.id ?? "정보 없음",
          title: card.title || "정보 없음",
          summary: card.summary || "정보 없음",
          period: card.period,
          region: card.region,
          cta: card.cta,
          link: card.link,
          ageRange: card.ageRange,
          incomeRange: card.incomeRange,
          supportScale: card.supportScale,
        };
      });
    } finally {
      await client.close();
    }
  }

  /** 상세(팝업) — 외부 API. 지난 정책은 제외 */
  public async fetchPolicyDetail(id: string): Promise<PolicyCard | null> {
    if (!id) return null;
    const isIdLike = /^\d{6,}$/.test(id);
    const params = isIdLike ? { pageType: 2, plcyId: id } : { pageType: 1, plcyNm: id, displayCount: 1 };

    const raw = await this.callApi(params);
    const item = raw?.[0];
    if (!item) return null;
    if (!this.isStillValid(item.aplyYmd)) return null;

    return this.toPolicyCard(item);
  }

  /** 외부 API 기반 다양한 검색 — regionCode는 `${code}000`로 전달 (기존 유지) */
  public async fetchDiversePolicyCards(params: {
    keyword?: string;
    field?: string;
    regionCode?: string; // 두 자리
    regionHint?: string; // 호환
    age?: number;
    gender?: string;
    limit?: number;
    excludeIds?: string[];
  }): Promise<
    Array<
      Pick<
        PolicyCard,
        "id" | "title" | "summary" | "period" | "region" | "cta" | "link" | "ageRange" | "incomeRange" | "supportScale"
      >
    >
  > {
    const { keyword = "", field, age, gender, limit = 3, excludeIds = [] } = params;

    const regionCodeInput =
      params.regionCode && /^\d{2}$/.test(params.regionCode) ? params.regionCode : undefined;

    const allResults: YouthPolicyItem[] = [];
    const maxPages = 8;
    const pageSize = 100;

    const apiZipParam = regionCodeInput ? `${regionCodeInput}000` : "";

    for (let page = 1; page <= maxPages && allResults.length < limit * 8; page++) {
      try {
        const pageResults = await this.callApi({
          pageType: 1,
          plcyNm: keyword,
          zipCd: apiZipParam,
          displayCount: pageSize,
          pageIndex: page,
        });
        if (!pageResults.length) break;
        allResults.push(...pageResults);
      } catch {
        break;
      }
    }

    if (allResults.length === 0) return [];

    const uniqueItems = allResults.filter((item, index, self) => {
      const id = this.pickDetailId(item) || item.plcyId;
      if (!id || excludeIds.includes(id)) return false;
      return self.findIndex((x) => (this.pickDetailId(x) || x.plcyId) === id) === index;
    });

    let filtered = uniqueItems.filter((item) => {
      // ✅ 비어있는 운영기간 제외 + 마감 제외
      if (!this.isStillValid(item.aplyYmd, this.pickDetailId(item) || item.plcyId)) return false;
      const combined = `${this.clean(item.plcyNm)} ${this.clean(item.plcyKywdNm)} ${this.clean(
        item.plcyExplnCn
      )}`.toLowerCase();
      const kwLower = this.clean(keyword).toLowerCase();
      const fieldLower = this.clean(field).toLowerCase();

      const kwMatch = kwLower
        ? combined.includes(kwLower) ||
          this.clean(item.plcyNm).toLowerCase().includes(kwLower) ||
          this.clean(item.plcyKywdNm).toLowerCase().includes(kwLower)
        : true;

      const fieldMatch = field
        ? combined.includes(fieldLower) ||
          this.clean(item.plcyNm).toLowerCase().includes(fieldLower) ||
          this.clean(item.plcyKywdNm).toLowerCase().includes(fieldLower)
        : true;

      const d = this.detectAge(item);
      let ageMatch = true;
      if (typeof age === "number") {
        if (d.min || d.max) {
          const min = d.min || 0;
          const max = d.max || 0;
          ageMatch = age >= min && (max === 0 || age <= max);
        }
      }

      const genderStr = `${this.clean(item.ptcpPrpTrgtCn)} ${this.clean(item.addAplyQlfcCndCn)}`.toLowerCase();
      const genderMatch = gender ? genderStr.includes(this.clean(gender).toLowerCase()) : true;

      return kwMatch && fieldMatch && ageMatch && genderMatch;
    });

    if (filtered.length < limit) {
      const keywordOnly = uniqueItems.filter(
        (item) =>
          this.isStillValid(item.aplyYmd) &&
          (keyword
            ? this.clean(item.plcyNm).toLowerCase().includes(this.clean(keyword).toLowerCase()) ||
              this.clean(item.plcyKywdNm).toLowerCase().includes(this.clean(keyword).toLowerCase())
            : true)
      );

      const additional = keywordOnly.filter(
        (item) =>
          !filtered.some(
            (existing) =>
              (this.pickDetailId(existing) || existing.plcyId) === (this.pickDetailId(item) || item.plcyId)
          )
      );
      filtered.push(...additional);
    }

    const finalResults = filtered.slice(0, limit);

    return finalResults.map((it) => {
      const card = this.toPolicyCard(it, field as Field);
      return {
        id: card.id,
        title: card.title,
        summary: card.summary,
        period: card.period,
        region: card.region,
        cta: card.cta,
        link: card.link,
        ageRange: card.ageRange,
        incomeRange: card.incomeRange,
        supportScale: card.supportScale,
      };
    });
  }
}
