import { Globe2 } from "lucide-react";

export type RegionCode =
  | "CN"
  | "HK"
  | "TW"
  | "MO"
  | "JP"
  | "KR"
  | "SG"
  | "MY"
  | "TH"
  | "VN"
  | "ID"
  | "PH"
  | "IN"
  | "AE"
  | "TR"
  | "US"
  | "CA"
  | "BR"
  | "GB"
  | "DE"
  | "FR"
  | "NL"
  | "RU"
  | "CH"
  | "SE"
  | "FI"
  | "NO"
  | "PL"
  | "IT"
  | "ES"
  | "IE"
  | "LU"
  | "AU"
  | "NZ";

export const PRESET_REGIONS: Array<{ code: RegionCode; label: string }> = [
  { code: "HK", label: "中国香港" },
  { code: "JP", label: "日本" },
  { code: "SG", label: "新加坡" },
  { code: "US", label: "美国" },
  { code: "DE", label: "德国" },
  { code: "GB", label: "英国" },
  { code: "CN", label: "中国大陆" },
  { code: "TW", label: "中国台湾" },
  { code: "MO", label: "中国澳门" },
  { code: "KR", label: "韩国" },
  { code: "NL", label: "荷兰" },
  { code: "FR", label: "法国" },
  { code: "CA", label: "加拿大" },
  { code: "AU", label: "澳大利亚" },
  { code: "RU", label: "俄罗斯" },
  { code: "CH", label: "瑞士" },
  { code: "SE", label: "瑞典" },
  { code: "FI", label: "芬兰" },
  { code: "NO", label: "挪威" },
  { code: "PL", label: "波兰" },
  { code: "IT", label: "意大利" },
  { code: "ES", label: "西班牙" },
  { code: "IE", label: "爱尔兰" },
  { code: "LU", label: "卢森堡" },
  { code: "TR", label: "土耳其" },
  { code: "AE", label: "阿联酋" },
  { code: "IN", label: "印度" },
  { code: "MY", label: "马来西亚" },
  { code: "TH", label: "泰国" },
  { code: "VN", label: "越南" },
  { code: "ID", label: "印度尼西亚" },
  { code: "PH", label: "菲律宾" },
  { code: "BR", label: "巴西" },
  { code: "NZ", label: "新西兰" },
];

const SUPPORTED_CODES = new Set<string>([
  "CN",
  "HK",
  "TW",
  "MO",
  "JP",
  "KR",
  "SG",
  "MY",
  "TH",
  "VN",
  "ID",
  "PH",
  "IN",
  "AE",
  "TR",
  "US",
  "CA",
  "BR",
  "GB",
  "DE",
  "FR",
  "NL",
  "RU",
  "CH",
  "SE",
  "FI",
  "NO",
  "PL",
  "IT",
  "ES",
  "IE",
  "LU",
  "AU",
  "NZ",
]);

const ALIAS_RULES: Array<[RegExp, RegionCode]> = [
  [/\bUK\b|united\s*kingdom|britain|london|manchester|英国|伦敦/i, "GB"],
  [/hong\s*kong|hongkong|香港/i, "HK"],
  [/taiwan|taipei|kaohsiung|台湾|台北/i, "TW"],
  [/macau|macao|澳门/i, "MO"],
  [/japan|tokyo|osaka|nagoya|fukuoka|日本|东京|大阪/i, "JP"],
  [/korea|seoul|busan|韩国|首尔/i, "KR"],
  [/singapore|新加坡|狮城/i, "SG"],
  [/malaysia|kuala\s*lumpur|johor|马来西亚|吉隆坡/i, "MY"],
  [/thailand|bangkok|泰国|曼谷/i, "TH"],
  [/vietnam|hanoi|ho\s*chi\s*minh|越南|河内|胡志明/i, "VN"],
  [/indonesia|jakarta|印尼|印度尼西亚|雅加达/i, "ID"],
  [/philippines|manila|菲律宾|马尼拉/i, "PH"],
  [/india|mumbai|delhi|bangalore|chennai|印度|孟买/i, "IN"],
  [/uae|dubai|abu\s*dhabi|阿联酋|迪拜/i, "AE"],
  [/turkey|istanbul|ankara|土耳其|伊斯坦布尔/i, "TR"],
  [
    /united\s*states|\bUSA\b|los\s*angeles|san\s*jose|sanjose|silicon\s*valley|new\s*york|seattle|dallas|chicago|miami|ashburn|fremont|phoenix|美国|洛杉矶|圣何塞|纽约|西雅图|达拉斯/i,
    "US",
  ],
  [/canada|toronto|vancouver|montreal|加拿大|多伦多|温哥华/i, "CA"],
  [/brazil|sao\s*paulo|巴西|圣保罗/i, "BR"],
  [/germany|frankfurt|berlin|munich|nuremberg|falkenstein|德国|法兰克福|柏林/i, "DE"],
  [/france|paris|marseille|roubaix|strasbourg|法国|巴黎/i, "FR"],
  [/netherlands|holland|amsterdam|rotterdam|荷兰|阿姆斯特丹/i, "NL"],
  [/russia|moscow|st\.?\s*petersburg|novosibirsk|俄罗斯|莫斯科/i, "RU"],
  [/switzerland|zurich|geneva|瑞士|苏黎世/i, "CH"],
  [/sweden|stockholm|瑞典|斯德哥尔摩/i, "SE"],
  [/finland|helsinki|芬兰|赫尔辛基/i, "FI"],
  [/norway|oslo|挪威|奥斯陆/i, "NO"],
  [/poland|warsaw|波兰|华沙/i, "PL"],
  [/italy|milan|rome|意大利|米兰/i, "IT"],
  [/spain|madrid|barcelona|西班牙|马德里/i, "ES"],
  [/ireland|dublin|爱尔兰|都柏林/i, "IE"],
  [/luxembourg|卢森堡/i, "LU"],
  [/australia|sydney|melbourne|perth|澳大利亚|澳洲|悉尼|墨尔本/i, "AU"],
  [/new\s*zealand|auckland|新西兰|奥克兰/i, "NZ"],
  [/china|beijing|shanghai|guangzhou|shenzhen|hangzhou|chengdu|ningbo|中国|北京|上海|广州|深圳|杭州|成都/i, "CN"],
];

export function resolveRegionCode(region?: string | null): RegionCode | null {
  if (!region) return null;
  const raw = region.trim();
  if (!raw || /^(local|default|默认区|未知地域|--)$/i.test(raw)) return null;

  const upper = raw.toUpperCase();
  if (upper === "UK") return "GB";
  if (SUPPORTED_CODES.has(upper)) return upper as RegionCode;

  for (const [re, code] of ALIAS_RULES) {
    if (re.test(raw)) return code;
  }

  const tokens = upper.split(/[^A-Z]+/).filter((t) => t.length === 2);
  for (const t of tokens) {
    if (t === "UK") return "GB";
    if (SUPPORTED_CODES.has(t)) return t as RegionCode;
  }

  return null;
}

function FlagSvg({ code }: { code: RegionCode }) {
  switch (code) {
    case "CN":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#DE2910" />
          <polygon
            points="5,2.4 5.7,4.5 7.9,4.5 6.1,5.8 6.8,7.9 5,6.6 3.2,7.9 3.9,5.8 2.1,4.5 4.3,4.5"
            fill="#FFDE00"
          />
          <circle cx="9.6" cy="2.6" r="0.7" fill="#FFDE00" />
          <circle cx="11" cy="4.4" r="0.7" fill="#FFDE00" />
          <circle cx="11" cy="6.8" r="0.7" fill="#FFDE00" />
          <circle cx="9.6" cy="8.5" r="0.7" fill="#FFDE00" />
        </svg>
      );
    case "HK":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#DE2910" />
          <g transform="translate(12,9)" fill="#FFFFFF">
            <ellipse cx="0" cy="-3.4" rx="1.4" ry="2.6" />
            <ellipse cx="0" cy="-3.4" rx="1.4" ry="2.6" transform="rotate(72)" />
            <ellipse cx="0" cy="-3.4" rx="1.4" ry="2.6" transform="rotate(144)" />
            <ellipse cx="0" cy="-3.4" rx="1.4" ry="2.6" transform="rotate(216)" />
            <ellipse cx="0" cy="-3.4" rx="1.4" ry="2.6" transform="rotate(288)" />
            <circle cx="0" cy="0" r="1.2" fill="#DE2910" />
          </g>
        </svg>
      );
    case "TW":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FE0000" />
          <rect width="12" height="9" fill="#000095" />
          <circle cx="6" cy="4.5" r="2.3" fill="#FFFFFF" />
          <circle cx="6" cy="4.5" r="1.5" fill="#000095" />
          <circle cx="6" cy="4.5" r="1.1" fill="#FFFFFF" />
        </svg>
      );
    case "MO":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#00785E" />
          <path d="M8,11.5 C9.5,8.5 14.5,8.5 16,11.5 Z" fill="#FFFFFF" />
          <ellipse cx="12" cy="8.5" rx="2" ry="3.2" fill="#FFFFFF" />
          <circle cx="12" cy="3.6" r="0.9" fill="#FFDE00" />
          <circle cx="9.2" cy="4.8" r="0.65" fill="#FFDE00" />
          <circle cx="14.8" cy="4.8" r="0.65" fill="#FFDE00" />
        </svg>
      );
    case "JP":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="5" fill="#BC002D" />
        </svg>
      );
    case "KR":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="4.2" fill="#CD2E3A" />
          <path d="M7.8,9 A4.2,4.2 0 0,0 16.2,9 A2.1,2.1 0 0,0 12,9 A2.1,2.1 0 0,1 7.8,9 Z" fill="#0047A0" />
          <path d="M4,4.5 L6.5,2.5 M17.5,2.5 L20,4.5 M4,13.5 L6.5,15.5 M17.5,15.5 L20,13.5" stroke="#111111" strokeWidth="1.2" />
        </svg>
      );
    case "SG":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="9" fill="#EF3340" />
          <rect y="9" width="24" height="9" fill="#FFFFFF" />
          <circle cx="5.6" cy="4.5" r="2.7" fill="#FFFFFF" />
          <circle cx="6.7" cy="4.5" r="2.3" fill="#EF3340" />
          <circle cx="7.8" cy="3.2" r="0.45" fill="#FFFFFF" />
          <circle cx="9.2" cy="4.2" r="0.45" fill="#FFFFFF" />
          <circle cx="8.6" cy="5.8" r="0.45" fill="#FFFFFF" />
          <circle cx="7.0" cy="5.8" r="0.45" fill="#FFFFFF" />
          <circle cx="6.4" cy="4.2" r="0.45" fill="#FFFFFF" />
        </svg>
      );
    case "MY":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          {[0, 2, 4, 6, 8, 10, 12, 14, 16].map((y) => (
            <rect key={y} y={y} width="24" height="1.3" fill="#CC0001" />
          ))}
          <rect width="12" height="9.5" fill="#010066" />
          <circle cx="5.5" cy="4.75" r="2.7" fill="#FFCC00" />
          <circle cx="6.4" cy="4.75" r="2.2" fill="#010066" />
          <circle cx="8.2" cy="4.75" r="1.2" fill="#FFCC00" />
        </svg>
      );
    case "TH":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#A51931" />
          <rect y="3" width="24" height="12" fill="#F4F5F8" />
          <rect y="6" width="24" height="6" fill="#2D2A4A" />
        </svg>
      );
    case "VN":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#DA251D" />
          <polygon
            points="12,3.5 13.4,7.6 17.7,7.6 14.2,10.1 15.5,14.2 12,11.7 8.5,14.2 9.8,10.1 6.3,7.6 10.6,7.6"
            fill="#FFFF00"
          />
        </svg>
      );
    case "ID":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="9" fill="#CE1126" />
          <rect y="9" width="24" height="9" fill="#FFFFFF" />
        </svg>
      );
    case "PH":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="9" fill="#0038A8" />
          <rect y="9" width="24" height="9" fill="#CE1126" />
          <polygon points="0,0 10.5,9 0,18" fill="#FFFFFF" />
          <circle cx="4" cy="9" r="1.8" fill="#FCD116" />
        </svg>
      );
    case "IN":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="6" fill="#FF9933" />
          <rect y="6" width="24" height="6" fill="#FFFFFF" />
          <rect y="12" width="24" height="6" fill="#138808" />
          <circle cx="12" cy="9" r="2.2" fill="none" stroke="#000080" strokeWidth="0.9" />
          <circle cx="12" cy="9" r="0.6" fill="#000080" />
        </svg>
      );
    case "AE":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect x="6" width="18" height="6" fill="#00732F" />
          <rect x="6" y="6" width="18" height="6" fill="#FFFFFF" />
          <rect x="6" y="12" width="18" height="6" fill="#000000" />
          <rect width="6" height="18" fill="#FF0000" />
        </svg>
      );
    case "TR":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#E30A17" />
          <circle cx="10" cy="9" r="4" fill="#FFFFFF" />
          <circle cx="11.2" cy="9" r="3.2" fill="#E30A17" />
          <polygon
            points="14.8,9 16.4,9.5 15.4,8.2 15.4,9.8 16.4,8.5"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "US":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          {[0, 2.77, 5.54, 8.31, 11.08, 13.85, 16.62].map((y) => (
            <rect key={y} y={y} width="24" height="1.38" fill="#B22234" />
          ))}
          <rect width="11" height="9.7" fill="#3C3B6E" />
          <circle cx="2.5" cy="2.4" r="0.55" fill="#FFFFFF" />
          <circle cx="5.5" cy="2.4" r="0.55" fill="#FFFFFF" />
          <circle cx="8.5" cy="2.4" r="0.55" fill="#FFFFFF" />
          <circle cx="4" cy="4.8" r="0.55" fill="#FFFFFF" />
          <circle cx="7" cy="4.8" r="0.55" fill="#FFFFFF" />
          <circle cx="2.5" cy="7.2" r="0.55" fill="#FFFFFF" />
          <circle cx="5.5" cy="7.2" r="0.55" fill="#FFFFFF" />
          <circle cx="8.5" cy="7.2" r="0.55" fill="#FFFFFF" />
        </svg>
      );
    case "CA":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="6" height="18" fill="#FF0000" />
          <rect x="6" width="12" height="18" fill="#FFFFFF" />
          <rect x="18" width="6" height="18" fill="#FF0000" />
          <polygon
            points="12,3.5 13,6.5 15.8,6 14.2,8.5 16,10 13,10.5 12.6,13.5 11.4,13.5 11,10.5 8,10 9.8,8.5 8.2,6 11,6.5"
            fill="#FF0000"
          />
        </svg>
      );
    case "BR":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#009B3A" />
          <polygon points="12,2.4 21,9 12,15.6 3,9" fill="#FEDF00" />
          <circle cx="12" cy="9" r="3.4" fill="#002776" />
          <path d="M8.8,8.4 Q12,7.2 15.2,9.4" fill="none" stroke="#FFFFFF" strokeWidth="0.9" />
        </svg>
      );
    case "GB":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#012169" />
          <path d="M0,0 L24,18 M24,0 L0,18" stroke="#FFFFFF" strokeWidth="3" />
          <path d="M0,0 L24,18 M24,0 L0,18" stroke="#C8102E" strokeWidth="1.4" />
          <path d="M12,0 V18 M0,9 H24" stroke="#FFFFFF" strokeWidth="5" />
          <path d="M12,0 V18 M0,9 H24" stroke="#C8102E" strokeWidth="3" />
        </svg>
      );
    case "DE":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="6" fill="#000000" />
          <rect y="6" width="24" height="6" fill="#DD0000" />
          <rect y="12" width="24" height="6" fill="#FFCE00" />
        </svg>
      );
    case "FR":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="8" height="18" fill="#0055A4" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#EF4135" />
        </svg>
      );
    case "NL":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="6" fill="#AE1C28" />
          <rect y="6" width="24" height="6" fill="#FFFFFF" />
          <rect y="12" width="24" height="6" fill="#21468B" />
        </svg>
      );
    case "RU":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="6" fill="#FFFFFF" />
          <rect y="6" width="24" height="6" fill="#0039A6" />
          <rect y="12" width="24" height="6" fill="#D52B1E" />
        </svg>
      );
    case "CH":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#D52B1E" />
          <rect x="10.2" y="4" width="3.6" height="10" fill="#FFFFFF" />
          <rect x="7" y="7.2" width="10" height="3.6" fill="#FFFFFF" />
        </svg>
      );
    case "SE":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#006AA7" />
          <rect x="7" width="3.2" height="18" fill="#FECC00" />
          <rect y="7.4" width="24" height="3.2" fill="#FECC00" />
        </svg>
      );
    case "FI":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          <rect x="7" width="3.4" height="18" fill="#003580" />
          <rect y="7.3" width="24" height="3.4" fill="#003580" />
        </svg>
      );
    case "NO":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#BA0C2F" />
          <rect x="6.5" width="4" height="18" fill="#FFFFFF" />
          <rect y="7" width="24" height="4" fill="#FFFFFF" />
          <rect x="7.5" width="2" height="18" fill="#00205B" />
          <rect y="8" width="24" height="2" fill="#00205B" />
        </svg>
      );
    case "PL":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="9" fill="#FFFFFF" />
          <rect y="9" width="24" height="9" fill="#DC143C" />
        </svg>
      );
    case "IT":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="8" height="18" fill="#009246" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#CE2B37" />
        </svg>
      );
    case "ES":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="4.5" fill="#AA151B" />
          <rect y="4.5" width="24" height="9" fill="#F1BF00" />
          <rect y="13.5" width="24" height="4.5" fill="#AA151B" />
          <rect x="5" y="6.5" width="3" height="4.5" rx="0.8" fill="#AA151B" />
        </svg>
      );
    case "IE":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="8" height="18" fill="#169B62" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#FF883E" />
        </svg>
      );
    case "LU":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="6" fill="#ED2939" />
          <rect y="6" width="24" height="6" fill="#FFFFFF" />
          <rect y="12" width="24" height="6" fill="#00A1DE" />
        </svg>
      );
    case "AU":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#00008B" />
          <rect width="11" height="8.5" fill="#012169" />
          <path d="M0,0 L11,8.5 M11,0 L0,8.5" stroke="#FFFFFF" strokeWidth="1.6" />
          <path d="M5.5,0 V8.5 M0,4.25 H11" stroke="#FFFFFF" strokeWidth="2.6" />
          <path d="M5.5,0 V8.5 M0,4.25 H11" stroke="#C8102E" strokeWidth="1.4" />
          <circle cx="5.5" cy="13.2" r="1.4" fill="#FFFFFF" />
          <circle cx="17.5" cy="4.2" r="0.8" fill="#FFFFFF" />
          <circle cx="20.5" cy="7.5" r="0.8" fill="#FFFFFF" />
          <circle cx="17.8" cy="13.5" r="0.9" fill="#FFFFFF" />
        </svg>
      );
    case "NZ":
      return (
        <svg viewBox="0 0 24 18" className="block size-full" aria-hidden="true">
          <rect width="24" height="18" fill="#00247D" />
          <rect width="11" height="8.5" fill="#012169" />
          <path d="M0,0 L11,8.5 M11,0 L0,8.5" stroke="#FFFFFF" strokeWidth="1.6" />
          <path d="M5.5,0 V8.5 M0,4.25 H11" stroke="#FFFFFF" strokeWidth="2.6" />
          <path d="M5.5,0 V8.5 M0,4.25 H11" stroke="#C8102E" strokeWidth="1.4" />
          <circle cx="17.5" cy="4.2" r="0.85" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.35" />
          <circle cx="20.2" cy="7.5" r="0.85" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.35" />
          <circle cx="17.5" cy="13.2" r="0.95" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.35" />
        </svg>
      );
  }
}

interface RegionFlagProps {
  region?: string | null;
  size?: "xs" | "sm" | "md";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<RegionFlagProps["size"]>, string> = {
  xs: "h-3 w-4 rounded-[2px]",
  sm: "h-3.5 w-[18px] rounded-[3px]",
  md: "h-4 w-[22px] rounded-[3px]",
};

export function RegionFlag({ region, size = "sm", className = "" }: RegionFlagProps) {
  const code = resolveRegionCode(region);
  if (!code) {
    return (
      <Globe2
        className={`shrink-0 text-muted-foreground ${
          size === "xs" ? "size-3" : size === "md" ? "size-4" : "size-3.5"
        } ${className}`}
        aria-hidden="true"
      />
    );
  }

  return (
    <span
      title={region ? `${region} (${code})` : code}
      className={`inline-flex shrink-0 overflow-hidden ring-1 ring-black/10 dark:ring-white/15 ${SIZE_CLASSES[size]} ${className}`}
    >
      <FlagSvg code={code} />
    </span>
  );
}
