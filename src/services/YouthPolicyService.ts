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
  aplyYmd?: string;      // ""(빈문자) → 상시
  sprtTrgtMinAge?: string;
  sprtTrgtMaxAge?: string;
  sprtTrgtAgeLmtYn?: string; // Y/N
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

  /** aplyYmd 파싱 ("" → 상시) */
  private parseEndDate(aplyYmd?: string): Date | undefined {
    if (!aplyYmd || !this.hasText(aplyYmd)) return; // "" → 상시
    const raw = aplyYmd.toString().trim();
    if (/(상시|수시|연중|연중상시|별도\s*공지)/.test(raw)) return;

    let s = raw
      .replace(/\s+/g, "")
      .replace(/[~∼～﹘﹣–—]/g, "~")
      .replace(/[년.\/]/g, "-")
      .replace(/월/g, "-")
      .replace(/일/g, "");

    s = s.replace(/(\d{4})(\d{2})(\d{2})/g, "$1-$2-$3");
    const tokens = s.match(/\d{4}-\d{2}-\d{2}/g);
    const endStr = tokens?.[tokens.length - 1];
    if (!endStr) return;

    const d = new Date(endStr);
    return isNaN(d.getTime()) ? undefined : d;
  }

  /** 지난 정책 제외. ""(상시)/수시/연중/별도 공지 → 포함 */
  private isStillValid(aplyYmd?: string): boolean {
    if (!aplyYmd || !this.hasText(aplyYmd)) return true; // "" → 상시 → 유효
    const end = this.parseEndDate(aplyYmd);
    if (!end) return true;
    const today = new Date();
    const floor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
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
    const period = !item.aplyYmd || !this.hasText(item.aplyYmd) ? "상시" : this.clean(item.aplyYmd);

    return {
      id: this.pickDetailId(item) || item.plcyId,
      title: this.clean(item.plcyNm),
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

  // ============ 공개 API들 ============

  /** DB 기반 카드 목록 (정확 지역 필터 + 지난 정책 제거) */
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
  
      const andConds: any[] = [];
  
      // 지역 필터(정확 prefix 포함)
      if (regionCodeInput) {
        andConds.push({
          zipCd: { $regex: this.buildStrictZipPrefixRegex(regionCodeInput) },
        });
      }
  
      // 키워드
      if (this.hasText(keyword)) {
        const safe = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        andConds.push({
          $or: [
            { plcyTitle: { $regex: safe, $options: "i" } },
            { plcyKywdNm: { $regex: safe, $options: "i" } },
            { plcyExplnCn: { $regex: safe, $options: "i" } },
          ],
        });
      }
  
      // 제외 ID
      if (excludeIds.length) {
        andConds.push({ plcyId: { $nin: excludeIds } });
      }
  
      const query = andConds.length ? { $and: andConds } : {};
      const results = await collection.find(query).limit(400).toArray();
  
      // 기간 유효
      const valid = results.filter((item: any) => this.isStillValid(item.aplyYmd));
  
      // 셔플 후 limit
      const shuffled = [...valid].sort(() => Math.random() - 0.5);
  
      // ▶ 여기서부터 변경된 반환부
      return shuffled.slice(0, limit).map((item: any) => {
        // DB 문서를 YouthPolicyItem으로 정규화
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
        };
  
        // 공통 카드 포맷으로 변환 (여기서 link/cta.url 자동 생성)
        const card = this.toPolicyCard(normalized);
  
        return {
          id: card.id ?? "정보 없음",
          title: card.title || "정보 없음",
          summary: card.summary || "정보 없음",
          period: card.period,
          region: card.region,
          cta: card.cta,      // url 포함
          link: card.link,    // 상세 URL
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

  /** 외부 API 기반 다양한 검색 — regionCode는 `${code}000`로 전달 */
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

    const regionCodeInput = params.regionCode && /^\d{2}$/.test(params.regionCode) ? params.regionCode : undefined;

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
      if (!this.isStillValid(item.aplyYmd)) return false;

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
