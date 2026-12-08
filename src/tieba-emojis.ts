// Official Baidu Tieba built-in emoticons.
// Baidu's legacy web CDN serves 30x30 PNGs, which render smaller than 1em on high-DPI Android screens.
// Use pinned 90x90 official mobile app assets for IDs 1..50 / 61..124 and Baidu tb3 @2x assets for 125..137.
const TIEBA_EMOTICON_HD_CDN =
  "https://cdn.jsdelivr.net/gh/microlong666/tieba_mobile_emotions@3492cf674c7596773d572708e5681603839c4b9b/";
const TIEBA_EMOTICON_TB3_CDN = "https://tb3.bdstatic.com/emoji/";
const TIEBA_EMOTICON_FALLBACK_CDN = "https://tb2.bdstatic.com/tb/editor/images/client/";

export const TIEBA_EMOTICON_NAME_TO_ID: Readonly<Record<string, string>> = {
  "呵呵": "image_emoticon1",
  "哈哈": "image_emoticon2",
  "吐舌": "image_emoticon3",
  "啊": "image_emoticon4",
  "酷": "image_emoticon5",
  "怒": "image_emoticon6",
  "开心": "image_emoticon7",
  "汗": "image_emoticon8",
  "泪": "image_emoticon9",
  "黑线": "image_emoticon10",
  "鄙视": "image_emoticon11",
  "不高兴": "image_emoticon12",
  "真棒": "image_emoticon13",
  "钱": "image_emoticon14",
  "疑问": "image_emoticon15",
  "阴险": "image_emoticon16",
  "吐": "image_emoticon17",
  "咦": "image_emoticon18",
  "委屈": "image_emoticon19",
  "花心": "image_emoticon20",
  "呼~": "image_emoticon21",
  "笑眼": "image_emoticon22",
  "冷": "image_emoticon23",
  "太开心": "image_emoticon24",
  "滑稽": "image_emoticon25",
  "勉强": "image_emoticon26",
  "狂汗": "image_emoticon27",
  "乖": "image_emoticon28",
  "睡觉": "image_emoticon29",
  "惊哭": "image_emoticon30",
  "生气": "image_emoticon31",
  "惊讶": "image_emoticon32",
  "喷": "image_emoticon33",
  "爱心": "image_emoticon34",
  "心碎": "image_emoticon35",
  "玫瑰": "image_emoticon36",
  "礼物": "image_emoticon37",
  "彩虹": "image_emoticon38",
  "星星月亮": "image_emoticon39",
  "太阳": "image_emoticon40",
  "钱币": "image_emoticon41",
  "灯泡": "image_emoticon42",
  "茶杯": "image_emoticon43",
  "蛋糕": "image_emoticon44",
  "音乐": "image_emoticon45",
  "haha": "image_emoticon46",
  "胜利": "image_emoticon47",
  "大拇指": "image_emoticon48",
  "弱": "image_emoticon49",
  "OK": "image_emoticon50",
  "沙发": "image_emoticon77",
  "手纸": "image_emoticon78",
  "香蕉": "image_emoticon79",
  "便便": "image_emoticon80",
  "药丸": "image_emoticon81",
  "红领巾": "image_emoticon82",
  "蜡烛": "image_emoticon83",
  "三道杠": "image_emoticon84",
  "噗": "image_emoticon89",
};

const NAME_TO_ID_MAP = new Map<string, string>(Object.entries(TIEBA_EMOTICON_NAME_TO_ID));
const ID_TO_NAME_MAP = new Map<string, string>(
  Object.entries(TIEBA_EMOTICON_NAME_TO_ID).map(([name, id]) => [id, name]),
);
// Tieba uses image_emoticon61 as an alternate ID for "生气" on mobile.
ID_TO_NAME_MAP.set("image_emoticon61", "生气");

const SHORTCODE_PATTERN = /#\(([^()\s<>]{1,12})\)|\(#([^()\s<>]{1,12})\)/g;

export function tiebaEmojiUrlById(rawId: string): string | undefined {
  const clean = rawId.trim().replace(/\.png$/i, "");
  if (clean === "image_emoticon" || clean === "image_emoticon1") {
    return TIEBA_EMOTICON_HD_CDN + "image_emoticon.png";
  }
  const match = /^image_emoticon(\d{1,3})$/.exec(clean);
  if (!match) return undefined;
  const num = Number.parseInt(match[1], 10);
  if (num === 61) return TIEBA_EMOTICON_HD_CDN + "image_emoticon31.png";
  if ((num >= 2 && num <= 50) || (num >= 62 && num <= 124)) {
    return TIEBA_EMOTICON_HD_CDN + "image_emoticon" + num + ".png";
  }
  if (num >= 125 && num <= 137) {
    return TIEBA_EMOTICON_TB3_CDN + "image_emoticon" + num + "@2x.png";
  }
  return TIEBA_EMOTICON_FALLBACK_CDN + clean + ".png";
}

export function tiebaEmojiUrlByName(name: string): string | undefined {
  const id = NAME_TO_ID_MAP.get(name.trim());
  return id ? tiebaEmojiUrlById(id) : undefined;
}

export function upgradeTiebaEmojiUrl(url: string): string {
  const match = /\/tb\/editor\/images\/client\/(image_emoticon\d*)\.png(?:[?#]|$)/i.exec(url);
  if (!match) return url;
  return tiebaEmojiUrlById(match[1]) ?? url;
}

export function tiebaEmojiNameById(rawId: string): string | undefined {
  const clean = rawId.trim().replace(/\.png$/i, "");
  const normalized = clean === "image_emoticon" ? "image_emoticon1" : clean;
  return ID_TO_NAME_MAP.get(normalized);
}

export function tiebaEmojiNameByUrl(url: string): string | undefined {
  const match = /\/(image_emoticon\d*)\.png(?:[?#]|$)/i.exec(url);
  return match ? tiebaEmojiNameById(match[1]) : undefined;
}

export function replaceTiebaEmojiShortcodes(html: string): string {
  if (!html.includes("#(") && !html.includes("(#")) return html;
  let output = "";
  let index = 0;
  let codeDepth = 0;
  const tagPattern = /<[^>]*>/g;
  for (const match of html.matchAll(tagPattern)) {
    const start = match.index ?? 0;
    if (start > index) {
      const chunk = html.slice(index, start);
      output += codeDepth === 0 ? replaceShortcodesInText(chunk) : chunk;
    }
    const tag = match[0];
    if (/^<(?:code|pre)\b/i.test(tag) && !/\/>$/.test(tag)) {
      codeDepth += 1;
    } else if (/^<\/(?:code|pre)\b/i.test(tag)) {
      codeDepth = Math.max(0, codeDepth - 1);
    }
    output += tag;
    index = start + tag.length;
  }
  if (index < html.length) {
    const tail = html.slice(index);
    output += codeDepth === 0 ? replaceShortcodesInText(tail) : tail;
  }
  return output;
}

function replaceShortcodesInText(text: string): string {
  if (!text.includes("#(") && !text.includes("(#")) return text;
  return text.replace(SHORTCODE_PATTERN, (token, first?: string, second?: string) => {
    const name = first ?? second ?? "";
    const url = tiebaEmojiUrlByName(name);
    if (!url) return token;
    return `<emoji target="${url}" alt="#(${name})" />`;
  });
}
