import axios from "axios";

export type LatLng = { lat: number; lng: number } | null;

/**
 * Kakao Local API 기반 아주 단순한 지오코더
 * - 환경변수 KAKAO_REST_API_KEY 필요
 * - 실패 시 null 반환 (서비스 로직에서 캐치)
 */
export class SimpleGeocoder {
  private apiKey: string;

  constructor(apiKey = process.env.KAKAO_REST_API_KEY) {
    if (!apiKey) throw new Error("KAKAO_REST_API_KEY가 없습니다.");
    this.apiKey = apiKey;
  }

  /** 전체 주소(예: '서울특별시 관악구 신림로 99') → {lat,lng} */
  public async geocode(address: string): Promise<LatLng> {
    if (!address?.trim()) return null;
    try {
      const url = "https://dapi.kakao.com/v2/local/search/address.json";
      const res = await axios.get(url, {
        headers: { Authorization: `KakaoAK ${this.apiKey}` },
        params: { query: address, size: 1 },
        timeout: 8000,
      });
      const doc = res.data?.documents?.[0];
      if (!doc) return null;

      // Kakao: x=lng, y=lat
      const lat = parseFloat(doc?.y);
      const lng = parseFloat(doc?.x);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
      return null;
    } catch {
      return null;
    }
  }
}
