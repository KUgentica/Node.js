import axios, { AxiosResponse } from "axios";

const BASE_URL = "https://www.youthcenter.go.kr/go/ythip/getPlcy";
const AXIOS_TIMEOUT = 10000 as const;
const DEFAULT_DISPLAY_COUNT = 100 as const;

export type Field =
  | "일자리" | "주거" | "교육" | "복지" | "창업" | "건강" | "문화" | "교통" | "금융" | "생활";

interface YouthPolicyItem {
  plcyId?: string;
  plcyNm: string;
  plcyKywdNm: string;
  plcyExplnCn: string;
  sprtSclCnt: string;
  earnMinAmt: string;
  earnMaxAmt: string;
  ptcpPrpTrgtCn: string;
  addAplyQlfcCndCn: string;
  zipCd: string;
  aplyYmd: string;
  sprtTrgtMinAge?: string;
  sprtTrgtMaxAge?: string;
  sprtTrgtAgeLmtYn?: string; // 연령제한여부(Y/N)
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
  private regionMap: Record<string, string> = {
    서울: "11", 부산: "26", 대구: "27", 인천: "28", 광주: "29", 대전: "30", 울산: "31",
    세종: "36", 경기: "41", 강원: "42", 충북: "43", 충남: "44", 전북: "45",
    전남: "46", 경북: "47", 경남: "48", 제주: "50",
  };

  private fieldSynonyms: Record<string, Field> = {
    일자리: "일자리", 취업: "일자리", 고용: "일자리", job: "일자리",
    주거: "주거", housing: "주거",
    교육: "교육", scholarship: "교육", 교육비: "교육",
    복지: "복지", welfare: "복지",
    창업: "창업", startup: "창업", 기업가정신: "창업",
    건강: "건강", health: "건강",
    문화: "문화", culture: "문화",
    교통: "교통", transport: "교통",
    금융: "금융", finance: "금융",
    생활: "생활", life: "생활",
  };

  // ===== 공통 유틸 =====
  private clean = (v?: unknown): string => (v ?? "").toString().replace(/\s+/g, " ").trim();
  private hasText = (v?: unknown): boolean => this.clean(v).length > 0;
  private num = (v?: unknown): number => {
    const s = (v ?? "").toString().replace(/[^0-9]/g, "");
    return s ? Number(s) : 0;
  };

  private normalizeField(input?: string): Field | undefined {
    if (!input) return;
    const key = this.clean(input).toLowerCase();
    return this.fieldSynonyms[key];
  }

  private getRegionCode(regionName?: string): string | undefined {
    if (!regionName) return;
    for (const [name, code] of Object.entries(this.regionMap)) {
      if (regionName.includes(name)) return code;
    }
    return;
  }

  /** 기간 파싱: 범위면 우변(마감일). 상시/수시/연중/별도 공지는 undefined */
  private parseEndDate(aplyYmd?: string): Date | undefined {
    if (!aplyYmd) return;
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

  /** 마감 지난 항목 제외 (오늘 00:00 기준). 상시/수시/연중/미표기는 포함 */
  private isStillValid(aplyYmd?: string): boolean {
    const end = this.parseEndDate(aplyYmd);
    if (!end) return true;
    const today = new Date();
    const floor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return end >= floor;
  }

  /** 상세 ID/URL */
  private pickDetailId(item: YouthPolicyItem): string | undefined {
    const candidates = [
      item.plcyId, item.srchPolicyId, item.policyId,
      item.plcySn, item.plcySeq, item.plcyNo,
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
      ? `https://www.youthcenter.go.kr/youthPolicy/ythPlcyTotalSearch/ythPlcyDetail/${encodeURIComponent(id)}?isNew=N`
      : `https://www.youthcenter.go.kr/youthPolicy/ythPlcyTotalSearch?query=${encodeURIComponent(this.clean(item.plcyNm))}`;
  }

  /** 소득 범위 포맷 */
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

  /** 설명/자격 텍스트에서 연령 추출 */
  private extractAgeFromText(...texts: Array<string | undefined>): { min?: number; max?: number; label?: string } {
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

  /** 연령 감지(숫자/텍스트 우선, 없으면 명시적 무제한 여부) */
  private detectAge(item: YouthPolicyItem): { min?: number; max?: number; explicitUnlimited: boolean } {
    const minN = this.num(item.sprtTrgtMinAge);
    const maxN = this.num(item.sprtTrgtMaxAge);

    // 1) 구조화 숫자 먼저
    if (minN || maxN) return { min: minN || undefined, max: maxN || undefined, explicitUnlimited: false };

    // 2) 텍스트에서 숫자
    const hit = this.extractAgeFromText(item.ptcpPrpTrgtCn, item.addAplyQlfcCndCn, item.plcyExplnCn);
    if (hit.min || hit.max) return { min: hit.min, max: hit.max, explicitUnlimited: false };

    // 3) 숫자 전혀 없을 때만 '연령 문맥의 제한 없음' 인정
    const s = this.clean(`${item.ptcpPrpTrgtCn || ""} ${item.addAplyQlfcCndCn || ""} ${item.plcyExplnCn || ""}`);
    const hasAnyAgeNumber = /\d{1,2}\s*세/.test(s);
    if (!hasAnyAgeNumber) {
      const apiSaysNoLimit = this.clean(item.sprtTrgtAgeLmtYn).toUpperCase() === "N";
      const textSaysNoLimit = /(연령|나이)\s*(제한\s*없음|무관|무제한|제한X|무)\b/i.test(s);
      if (apiSaysNoLimit || textSaysNoLimit) return { explicitUnlimited: true };
    }

    return { explicitUnlimited: false };
  }

  /** 연령 표기 */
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

  /** 지원규모 텍스트 폴백(명/금액 키워드) */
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

  /** 지원규모 표기(없으면 텍스트 폴백) */
  private formatSupportScaleWithFallback(item: YouthPolicyItem): string {
    const raw = this.clean(item.sprtSclCnt);
    if (this.hasText(raw) && raw !== "0") return raw;
    return this.extractSupportScaleFromText(item.plcyExplnCn, item.ptcpPrpTrgtCn, item.addAplyQlfcCndCn) ?? "정보 없음";
  }

  /** 공통 API 호출 */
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

  /** 카드 매핑 */
  private toPolicyCard(item: YouthPolicyItem, field?: Field): PolicyCard {
    const ageRange = this.formatAgeWithFallback(item);
    const incomeRange = this.formatIncome(item.earnMinAmt, item.earnMaxAmt);
    const supportScale = this.formatSupportScaleWithFallback(item);
    const regionName =
      Object.keys(this.regionMap).find((name) => item.zipCd?.startsWith(this.regionMap[name])) || "전국";
    const link = this.buildDetailUrl(item);
    const target = this.clean(`${item.ptcpPrpTrgtCn || ""} ${item.addAplyQlfcCndCn || ""}`) || "정보 없음";

    return {
      id: this.pickDetailId(item) || item.plcyId,
      title: this.clean(item.plcyNm),
      summary: this.clean(item.plcyExplnCn),
      target,
      ageRange,
      incomeRange,
      region: regionName,
      period: this.hasText(item.aplyYmd) ? this.clean(item.aplyYmd) : "상시",
      supportScale,
      link,
      cta: { label: "자세히 보기/신청하기", url: link },
      field,
      keywords: this.hasText(item.plcyKywdNm) ? this.clean(item.plcyKywdNm).split(/[\s,]+/) : [],
    };
  }

  // ============ 공개 API들 ============

  /** UI 카드(간단 목록) — 정렬 없이, limit 만큼만 요청/반환 */
  public async fetchPolicyCardsForUI(params: {
    keyword?: string;
    field?: string;
    regionHint?: string;
    age?: number;
    gender?: string;
    limit?: number;
  }): Promise<Array<Pick<PolicyCard,
    "id" | "title" | "summary" | "period" | "region" | "cta" | "link" |
    "ageRange" | "incomeRange" | "supportScale">>> {

    const { keyword = "", field, regionHint, age, gender, limit = 3 } = params;

    const fieldNorm = this.normalizeField(field);
    const regionCode = regionHint ? this.getRegionCode(regionHint) : this.getRegionCode(keyword);

    const raw = await this.callApi({
      pageType: 1,
      plcyNm: keyword,
      zipCd: regionCode ? `${regionCode}000` : "",
      displayCount: limit,
    });
    if (!raw.length) return [];

    const filtered = raw.filter((item) => {
      const combined = `${this.clean(item.plcyNm)} ${this.clean(item.plcyKywdNm)} ${this.clean(item.plcyExplnCn)}`.toLowerCase();
      const kwLower = this.clean(keyword).toLowerCase();
      const fieldLower = this.clean(fieldNorm).toLowerCase();

      const kwMatch = kwLower ? combined.includes(kwLower) : true;
      const fieldMatch = fieldNorm ? combined.includes(fieldLower) : true;

      // 연령 판정(숫자/텍스트 우선)
      const d = this.detectAge(item);
      let ageMatch = true;
      if (typeof age === "number") {
        if (d.min || d.max) {
          const min = d.min || 0;
          const max = d.max || 0;
          ageMatch = age >= min && (max === 0 || age <= max);
        } else if (d.explicitUnlimited) {
          ageMatch = true;
        } else {
          ageMatch = true; // 정보 없으면 필터에서 배제하지 않음
        }
      }

      const genderStr = `${this.clean(item.ptcpPrpTrgtCn)} ${this.clean(item.addAplyQlfcCndCn)}`.toLowerCase();
      const genderMatch = gender ? genderStr.includes(this.clean(gender).toLowerCase()) : true;

      return kwMatch && fieldMatch && ageMatch && genderMatch && this.isStillValid(item.aplyYmd);
    });

    return filtered.slice(0, limit).map((it) => {
      const card = this.toPolicyCard(it, fieldNorm);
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

  /** 상세(팝업용) */
  public async fetchPolicyDetail(id: string): Promise<PolicyCard | null> {
    if (!id) return null;

    const isIdLike = /^\d{6,}$/.test(id);
    const params = isIdLike
      ? { pageType: 2, plcyId: id }
      : { pageType: 1, plcyNm: id, displayCount: 1 };

    const raw = await this.callApi(params);
    const item = raw?.[0];
    return item ? this.toPolicyCard(item) : null;
  }

  /** 문자열 포맷(옵션) */
  public async fetchPoliciesByKeyword(params: {
    keyword: string;
    age?: number;
    gender?: string;
    pageIndex?: number;
    displayCount?: number;
  }): Promise<string[]> {
    const { keyword, age, gender, pageIndex = 1, displayCount = DEFAULT_DISPLAY_COUNT } = params;

    const regionCode = this.getRegionCode(keyword);
    const raw = await this.callApi({
      pageType: 1,
      pageIndex,
      displayCount,
      plcyNm: keyword,
      zipCd: regionCode ? `${regionCode}000` : "",
    });

    const filtered = raw.filter((item) => {
      const combined = `${this.clean(item.plcyNm)} ${this.clean(item.plcyKywdNm)} ${this.clean(item.plcyExplnCn)}`.toLowerCase();
      const kwLower = this.clean(keyword).toLowerCase();
      const kwMatch = kwLower ? combined.includes(kwLower) : true;

      const d = this.detectAge(item);
      let ageMatch = true;
      if (typeof age === "number") {
        if (d.min || d.max) {
          const min = d.min || 0;
          const max = d.max || 0;
          ageMatch = age >= min && (max === 0 || age <= max);
        } else if (d.explicitUnlimited) {
          ageMatch = true;
        } else {
          ageMatch = true;
        }
      }

      const genderStr = `${this.clean(item.ptcpPrpTrgtCn)} ${this.clean(item.addAplyQlfcCndCn)}`.toLowerCase();
      const genderMatch = gender ? genderStr.includes(this.clean(gender).toLowerCase()) : true;

      return kwMatch && ageMatch && genderMatch && this.isStillValid(item.aplyYmd);
    });

    if (!filtered.length) return [`'${keyword}'와 관련된 정책을 찾을 수 없습니다.`];

    return filtered.map((item) => {
      const regionName =
        Object.keys(this.regionMap).find((name) => item.zipCd?.startsWith(this.regionMap[name])) || "전국";
      const link = this.buildDetailUrl(item);
      const ageRange = this.formatAgeWithFallback(item);
      const incomeRange = this.formatIncome(item.earnMinAmt, item.earnMaxAmt);
      const supportScale = this.formatSupportScaleWithFallback(item);
      return `
📌 ${this.clean(item.plcyNm)}
────────────────────────────
📝 설명: ${this.clean(item.plcyExplnCn)}
👥 대상: ${this.clean(item.ptcpPrpTrgtCn) || "정보 없음"}
🎯 연령: ${ageRange}
📍 지역: ${regionName}
🗓️ 신청 기간: ${this.clean(item.aplyYmd) || "정보 없음"}
📦 지원 규모: ${supportScale}
🔗 ${link}
────────────────────────────
`.trim();
    });
  }
}
