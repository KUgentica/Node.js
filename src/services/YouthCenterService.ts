// src/services/YouthCenterService.ts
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
  regionCode?: string;     // 없을 수 있음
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

/** ===== 지역 토큰 (느슨검색) ===== */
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
  "강원", "강원도",
  "충북", "충청북도",
  "충남", "충청남도",
  "전북", "전라북도",
  "전남", "전라남도",
  "경북", "경상북도",
  "경남", "경상남도",
  "제주", "제주도",
];

function extractRegionToken(input: string): string | null {
  const s = (input ?? "").replace(/\s+/g, "");
  for (const t of REGION_TOKENS) if (s.includes(t)) return t;
  return null;
}
function escapeReg(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function isNational(input: string) {
  return /전국|전체|all/i.test(input ?? "");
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

  /** 지역명 느슨검색(주소/센터명에 지역 토큰 포함) */
  async findByRegionNameLooseRandom(regionName: string, limit = 3): Promise<CenterCard[]> {
    const { client, col } = await this.getCollection();
    try {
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

      const token = extractRegionToken(regionName) ?? regionName.trim();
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

      console.log("[YouthCenterService.findByRegionNameLooseRandom]", {
        regionName,
        token,
        limit,
        found: docs.length,
      });

      return docs.map((d) => this.toCard(d));
    } finally {
      await client.close();
    }
  }

}
