import axios from "axios";

const BASE_URL = "https://www.youthcenter.go.kr/go/ythip/getPlcy";

interface YouthPolicyItem {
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
}

export class YouthPolicyService {
  private keywordMap: Record<string, string> = {
    youth: "청년",
    job: "일자리",
    housing: "주거",
    education: "교육",
    welfare: "복지",
    startup: "창업",
    health: "건강",
    culture: "문화",
    transport: "교통",
  };

  // 시·도별 앞 2자리 코드 매핑
  private regionKeywordMap: Record<string, string> = {
    "서울특별시": "11",
    "부산광역시": "26",
    "대구광역시": "27",
    "인천광역시": "28",
    "광주광역시": "29",
    "대전광역시": "30",
    "울산광역시": "31",
    "세종특별자치시": "36",
    "경기도": "41",
    "강원도": "42",
    "충청북도": "43",
    "충청남도": "44",
    "전라북도": "45",
    "전라남도": "46",
    "경상북도": "47",
    "경상남도": "48",
    "제주특별자치도": "50",
  };

  // 지역명 정규화
  private normalizeRegionName(name: string): string {
    return name.trim().replace(/\s+/g, "");
  }

  private translateKeyword(input?: string): string | undefined {
    if (!input) return undefined;
    const lower = input.toLowerCase();
    return this.keywordMap[lower] || input;
  }

  private getRegionCode(keyword: string): string | undefined {
    const normalized = this.normalizeRegionName(keyword);
    return this.regionKeywordMap[normalized];
  }

  public async fetchPoliciesByKeyword(params: {
    keyword: string;
    pageIndex?: number;
    displayCount?: number;
  }): Promise<string[]> {
    const { keyword, pageIndex = 1, displayCount = 100 } = params;
    const apiKey = process.env.YOUTH_POLICY_API_KEY;

    if (!apiKey)
      throw new Error("YOUTH_POLICY_API_KEY 환경 변수가 설정되지 않았습니다.");

    try {
      const searchKeyword = this.translateKeyword(keyword);
      const regionCode = this.getRegionCode(keyword); // 지역 코드 매핑 시도

      // 잘못된 지역명 입력 시 예외 처리
      if (keyword.includes("시") && !regionCode) {
        return ["정확한 지역명을 입력해주세요. (예: 서울특별시, 부산광역시, 대전광역시 등)"];
      }

      const keywords = (searchKeyword ?? "")
        .split(/\s+/)
        .filter((k) => k.trim());

      const response = await axios.get(BASE_URL, {
        params: {
          apiKeyNm: apiKey,
          pageType: 1,
          rtnType: "json",
          pageIndex,
          displayCount,
          plcyNm: keywords[0] || "",
          zipCd: regionCode || "", // 지역코드 필터 적용
        },
      });

      const rawData = response.data?.result?.youthPolicyList || [];
      if (!Array.isArray(rawData) || rawData.length === 0) {
        return [`'${keyword}'와 관련된 정책을 찾을 수 없습니다.`];
      }

      const filtered: YouthPolicyItem[] = rawData
        .filter((item: any) => {
          const combined = `${item.plcyNm} ${item.plcyKywdNm} ${item.plcyExplnCn}`.toLowerCase();
          return keywords.some((kw) => combined.includes(kw.toLowerCase()));
        })
        .map((item: any) => ({
          plcyNm: item.plcyNm,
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
        }));

      if (filtered.length === 0) {
        return [`'${keyword}'와 관련된 정책을 찾을 수 없습니다.`];
      }

      return filtered.map((item, idx) => {
        const minIncome =
          item.earnMinAmt === "0" ? "제한 없음" : `${item.earnMinAmt}원`;
        const maxIncome =
          item.earnMaxAmt === "0" ? "제한 없음" : `${item.earnMaxAmt}원`;
        const minAge =
          item.sprtTrgtMinAge === "0" ? "제한 없음" : `${item.sprtTrgtMinAge}세`;
        const maxAge =
          item.sprtTrgtMaxAge === "0" ? "제한 없음" : `${item.sprtTrgtMaxAge}세`;
        const supportScale =
          item.sprtSclCnt === "0" ? "제한 없음" : item.sprtSclCnt;

        // zipCd → 지역명 변환
        const regionName =
          Object.keys(this.regionKeywordMap).find(
            (key) => this.regionKeywordMap[key] === item.zipCd?.substring(0, 2)
          ) || "정보 없음";

        return `정책 ${idx + 1}: ${item.plcyNm} - ${item.plcyExplnCn}
참여 대상: ${item.ptcpPrpTrgtCn || "정보 없음"}
연령: ${minAge} ~ ${maxAge}
소득: ${minIncome} ~ ${maxIncome}
신청 기간: ${item.aplyYmd || "정보 없음"}
지원 규모: ${supportScale}
지역: ${regionName}
`;
      });
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        console.error("청년정책 API 호출 오류:", error.response?.data || error.message);
        throw new Error("청년정책 API 호출 중 네트워크 오류가 발생했습니다.");
      } else if (error instanceof Error) {
        console.error("청년정책 API 호출 오류:", error.message);
        throw new Error(`${error.message}`);
      } else {
        console.error("청년정책 API 알 수 없는 오류:", error);
        throw new Error(
          "청년정책 데이터를 가져오는 중 알 수 없는 오류가 발생했습니다."
        );
      }
    }
  }
}
