import { MongoClient, Collection, WithId } from "mongodb";

/** ===== Types ===== */
export interface YouthCenter {
  _id: any;
  cntrSn?: string;
  cntrNm: string;
  cntrAddr?: string;
  cntrDaddr?: string;
  cntrTelno?: string;
  cntrUrlAddr?: string;
  regionCode?: string;     // 없을 수 있음 (두 자리 코드 문자열, 예: "48")
  // 🔥 위치기반 미사용: location 등 좌표 관련 값은 참조하지 않음
}

export type CenterCard = {
  id: string;
  title: string;
  address: string;
  detailAddress?: string;
  tel?: string;
  links: { web?: string; googleMaps?: string }; // ✅ 구글지도만
};

type CenterDoc = WithId<YouthCenter>;

const PROJECTION = {
  cntrNm: 1,
  cntrAddr: 1,
  cntrDaddr: 1,
  cntrTelno: 1,
  cntrUrlAddr: 1,
  regionCode: 1,
} as const;

/** ===== Atlas 연결 (YouthPolicyService와 동일 패턴) ===== */
const ATLAS_URI =
  "mongodb+srv://kugentica:kugentica5432@cluster0.jy2pvwx.mongodb.net/kugentica?retryWrites=true&w=majority&appName=Cluster0";
const DB_NAME = "kugentica";
const COLL_NAME = "youth_center";

/** ===== 지역 그룹(공식명/줄임말/코드) =====
 *  - 어떤 입력(공식명/줄임말/코드)으로 들어와도 동일 그룹 전체를 검색
 *  - 필요시 여기서 항목을 추가/수정
 */
const REGION_GROUPS: Array<{
  code: string;          // 두 자리 코드
  names: string[];       // 검색에 사용할 명칭들(공식명, 줄임말, 변형)
}> = [
  { code: "11", names: ["서울", "서울시", "서울특별시"] },
  { code: "26", names: ["부산", "부산시", "부산광역시"] },
  { code: "27", names: ["대구", "대구시", "대구광역시"] },
  { code: "28", names: ["인천", "인천시", "인천광역시"] },
  { code: "29", names: ["광주", "광주시", "광주광역시"] },
  { code: "30", names: ["대전", "대전시", "대전광역시"] },
  { code: "31", names: ["울산", "울산시", "울산광역시"] },
  { code: "36", names: ["세종", "세종시"] },
  { code: "41", names: ["경기", "경기도"] },
  { code: "42", names: ["강원", "강원도", "강원특별자치도"] },
  { code: "43", names: ["충북", "충청북도"] },
  { code: "44", names: ["충남", "충청남도"] },
  { code: "45", names: ["전북", "전라북도"] },
  { code: "46", names: ["전남", "전라남도"] },
  { code: "47", names: ["경북", "경상북도"] },
  { code: "48", names: ["경남", "경상남도"] },          // ✅ 여기! 경남/경상남도 같은 그룹
  { code: "50", names: ["제주", "제주도", "제주특별자치도"] },
];

/** 빠른 역참조용: 이름/코드 → 그룹 인덱스 */
const NAME_TO_GROUP_INDEX: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  REGION_GROUPS.forEach((g, idx) => {
    map[g.code] = idx;
    g.names.forEach((n) => {
      map[n] = idx;
      map[n.replace(/\s+/g, "")] = idx;
    });
  });
  return map;
})();

/** ===== 유틸 ===== */
function escapeReg(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isNational(input: string) {
  return /전국|전체|all/i.test(input ?? "");
}

/** 입력에서 지역 그룹 후보 찾기
 * - "경남", "경상남도", "48" 등 어떤 토큰이든 잡아 동일 그룹 반환
 * - 문장 안에 포함되어도 OK
 */
function detectRegionGroup(input: string): { code: string; names: string[] } | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  const compact = raw.replace(/\s+/g, "");

  // 1) 코드(두 자리) 직접 명시
  const m = compact.match(/\b(\d{2})\b/);
  if (m && NAME_TO_GROUP_INDEX[m[1]] !== undefined) {
    return REGION_GROUPS[NAME_TO_GROUP_INDEX[m[1]]];
  }

  // 2) 이름/줄임말이 문장에 포함되어 있는지 검사
  //    (길이가 긴 것부터 검사해서 "경상남도"가 "경남"보다 우선 매칭되도록)
  const allNames = Object.keys(NAME_TO_GROUP_INDEX).sort((a, b) => b.length - a.length);
  for (const name of allNames) {
    if (!isNaN(Number(name))) continue; // 숫자코드 키는 skip
    if (compact.includes(name.replace(/\s+/g, ""))) {
      return REGION_GROUPS[NAME_TO_GROUP_INDEX[name]];
    }
  }

  return null;
}

/** 느슨 토큰 추출(백업용). REGION_GROUPS에서 못 찾았을 때만 사용 */
const REGION_TOKENS = [
  "서울", "서울시", "서울특별시",
  "부산", "부산시", "부산광역시",
  "대구", "대구시", "대구광역시",
  "인천", "인천시", "인천광역시",
  "광주", "광주시", "광주광역시",
  "대전", "대전시", "대전광역시",
  "울산", "울산시", "울산광역시",
  "세종", "세종시",
  "경기", "경기도",
  "강원", "강원도", "강원특별자치도",
  "충북", "충청북도",
  "충남", "충청남도",
  "전북", "전라북도",
  "전남", "전라남도",
  "경북", "경상북도",
  "경남", "경상남도",
  "제주", "제주도", "제주특별자치도",
];
function extractRegionTokenFallback(input: string): string | null {
  const s = (input ?? "").replace(/\s+/g, "");
  for (const t of REGION_TOKENS) if (s.includes(t)) return t;
  return null;
}

export class YouthCenterService {
  // ChatController에서 mongo/dbName을 넘겨줘도 타입 호환만 하고 내부 연결은 Atlas 고정
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(_mongo?: MongoClient, _dbName?: string) {}

  /** 공용: 콜렉션 핸들 얻기 */
  private async getCollection(): Promise<{ client: MongoClient; col: Collection<YouthCenter> }> {
    const client = new MongoClient(ATLAS_URI);
    await client.connect();
    const col = client.db(DB_NAME).collection<YouthCenter>(COLL_NAME);
    return { client, col };
  }

  private buildMapLinks(c: YouthCenter) {
    const q = encodeURIComponent(c.cntrAddr ?? c.cntrNm);
    return {
      googleMaps: `https://www.google.com/maps/search/?api=1&query=${q}`, // ✅ 주소/이름 검색
    };
  }

  private toCard(c: CenterDoc): CenterCard {
    const links = this.buildMapLinks(c);
    return {
      id: String(c._id),
      title: c.cntrNm,
      address: c.cntrAddr ?? "",
      detailAddress: c.cntrDaddr,
      tel: c.cntrTelno,
      links: { web: c.cntrUrlAddr, ...links }, // ✅ 구글지도만 포함
    };
  }

  /** 지역 코드 기반 랜덤 (문서에 regionCode가 있을 때) */
  async findByRegionCodeRandom(regionCode: string, limit = 3): Promise<CenterCard[]> {
    const { client, col } = await this.getCollection();
    try {
      const docs = await col
        .aggregate<CenterDoc>([
          { $match: { regionCode } },
          { $project: PROJECTION },
          { $sample: { size: limit } },
        ])
        .toArray();

      console.log("[YouthCenterService.findByRegionCodeRandom]", {
        regionCode,
        limit,
        found: docs.length,
      });

      return docs.map((d) => this.toCard(d));
    } finally {
      await client.close();
    }
  }

  /** 지역명 느슨검색(주소/센터명에 지역 토큰 포함)
   * - "경남" 입력 시 "경상남도"까지 함께 매칭
   * - "48" 코드가 들어와도 같은 그룹으로 매칭
   * - 전국은 명시적으로만 허용(isNational)
   */
  async findByRegionNameLooseRandom(regionName: string, limit = 3): Promise<CenterCard[]> {
    const { client, col } = await this.getCollection();
    try {
      // 명시적으로 '전국/전체' 요청일 때만 전체에서 샘플
      if (isNational(regionName)) {
        const docs = await col
          .aggregate<CenterDoc>([{ $project: PROJECTION }, { $sample: { size: limit } }])
          .toArray();

        console.log("[YouthCenterService.findByRegionNameLooseRandom] national", {
          regionName,
          limit,
          found: docs.length,
        });

        return docs.map((d) => this.toCard(d));
      }

      // 1) REGION_GROUPS에서 그룹 찾기 (권장 경로)
      const group = detectRegionGroup(regionName);

      // 2) 그룹을 못 찾으면 기존 fallback 토큰 추출 + 단일 정규식 검색
      if (!group) {
        const token = extractRegionTokenFallback(regionName) ?? regionName.trim();
        if (!token) {
          console.log("[YouthCenterService.findByRegionNameLooseRandom] token not found", { regionName });
          return [];
        }

        const re = new RegExp(escapeReg(token), "i");
        const docs = await col
          .aggregate<CenterDoc>([
            { $match: { $or: [{ cntrAddr: re }, { cntrNm: re }] } },
            { $project: PROJECTION },
            { $sample: { size: limit } },
          ])
          .toArray();

        console.log("[YouthCenterService.findByRegionNameLooseRandom:FALLBACK]", {
          regionName,
          token,
          limit,
          found: docs.length,
        });

        return docs.map((d) => this.toCard(d));
      }

      // ✅ 그룹을 찾았으면: 같은 그룹의 모든 명칭 + 코드까지 함께 매칭
      const regexList = group.names.map((n) => new RegExp(escapeReg(n), "i"));
      const code = group.code;

      const docs = await col
        .aggregate<CenterDoc>([
          {
            $match: {
              $or: [
                { regionCode: code },                           // 코드로 직접 매칭
                { cntrAddr: { $in: regexList } },               // 주소에 명칭 포함
                { cntrNm: { $in: regexList } },                 // 센터명에 명칭 포함
              ],
            },
          },
          { $project: PROJECTION },
          { $sample: { size: limit } },
        ])
        .toArray();

      console.log("[YouthCenterService.findByRegionNameLooseRandom:GROUP]", {
        regionName,
        groupCode: code,
        groupNames: group.names,
        limit,
        found: docs.length,
      });

      return docs.map((d) => this.toCard(d));
    } finally {
      await client.close();
    }
  }
}
