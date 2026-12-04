import { connectSettings } from "./sdk.mjs";

const DEFAULTS = {
  hideAds: true,
  defaultThreadOrder: "asc",
  loadOriginalImages: true,
  showSubfloorPreviews: true,
  blockedKeywords: "",
  settingsTheme: "light",
};

const COPY = {
  zh: {
    title: "贴吧",
    readonlyBadge: "只读模式",
    subtitle: "不含点赞、关注、回帖与发帖，降低账号风控风险",
    sectionFeed: "列表过滤",
    hideAdsLabel: "过滤推广与广告帖",
    hideAdsHint: "跳过推荐与吧内列表中的推广、商业广告和直播卡片",
    keywordsLabel: "关键词屏蔽",
    keywordsPlaceholder: "例如：广告, 推广",
    keywordsHint: "标题或摘要包含任意关键词时自动隐藏，支持换行或逗号分隔",
    applyKeywords: "应用屏蔽词",
    sectionDetail: "看帖体验",
    orderLabel: "帖子回复默认排序",
    orderHint: "进入帖子详情时优先选中的楼层顺序",
    orderAsc: "正序",
    orderDesc: "倒序",
    originalsLabel: "自动拉取相册原图",
    originalsHint: "关闭可少发一次相册接口请求，提速并减少触发百度验证",
    subfloorLabel: "显示楼中楼预览",
    subfloorHint: "在楼层下方附带最多两条楼中楼回复预览和跳转入口",
    reset: "恢复默认设置",
    saved: "设置已保存",
    resetDone: "已恢复默认设置",
    conflict: "设置已在别处更改，已同步最新值",
    themeToDark: "深色",
    themeToLight: "浅色",
    unavailable: "无法连接 Flare 设置桥接：",
  },
  en: {
    title: "Tieba",
    readonlyBadge: "Read-only",
    subtitle: "No likes, follows, replies, or posting to keep accounts safe",
    sectionFeed: "Feed Filtering",
    hideAdsLabel: "Filter promoted / ad threads",
    hideAdsHint: "Skip commercial ads and live-stream cards in lists",
    keywordsLabel: "Blocked keywords",
    keywordsPlaceholder: "e.g. promo, spam",
    keywordsHint: "Hide threads matching any keyword (comma or newline separated)",
    applyKeywords: "Apply",
    sectionDetail: "Reading",
    orderLabel: "Default reply order",
    orderHint: "Initial floor order when opening a thread",
    orderAsc: "Oldest first",
    orderDesc: "Newest first",
    originalsLabel: "Load full-resolution album photos",
    originalsHint: "Disable to skip the extra album request and reduce anti-bot triggers",
    subfloorLabel: "Show subfloor reply previews",
    subfloorHint: "Display up to two nested replies under each floor",
    reset: "Reset defaults",
    saved: "Settings saved",
    resetDone: "Defaults restored",
    conflict: "Settings changed elsewhere; reloaded latest values",
    themeToDark: "Dark",
    themeToLight: "Light",
    unavailable: "Unable to connect to Flare settings bridge: ",
  },
};

const isZh = (navigator.language || "").toLowerCase().startsWith("zh");
const copy = isZh ? COPY.zh : COPY.en;
document.documentElement.lang = isZh ? "zh-Hans" : "en";
document.title = copy.title;

for (const node of document.querySelectorAll("[data-i18n]")) {
  const key = node.getAttribute("data-i18n");
  if (key && key in copy) node.textContent = copy[key];
}

const snackbar = document.querySelector("#snackbar");
const themeToggle = document.querySelector("#themeToggle");
const saveKeywordsBtn = document.querySelector("#saveKeywords");
const resetBtn = document.querySelector("#reset");
const keywordChips = document.querySelector("#keywordChips");
const inputs = {
  hideAds: document.querySelector("#hideAds"),
  loadOriginalImages: document.querySelector("#loadOriginalImages"),
  showSubfloorPreviews: document.querySelector("#showSubfloorPreviews"),
  blockedKeywords: document.querySelector("#blockedKeywords"),
};
inputs.blockedKeywords.placeholder = copy.keywordsPlaceholder;

let current = { ...DEFAULTS };
let store;
let revision;
let snackTimer;

function showSnack(message) {
  snackbar.textContent = message;
  snackbar.classList.add("visible");
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => snackbar.classList.remove("visible"), 2200);
}

function renderChips(raw) {
  keywordChips.textContent = "";
  const list = raw.split(/[\r\n,，]+/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
  for (const kw of list) {
    const chip = document.createElement("span");
    chip.className = "kw-chip";
    chip.textContent = kw;
    keywordChips.appendChild(chip);
  }
}

function applyTheme(theme) {
  const resolved = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = resolved;
  themeToggle.textContent = resolved === "dark" ? "☀ " + copy.themeToLight : "☾ " + copy.themeToDark;
}

function applySegmented(groupName, value) {
  const container = document.querySelector(`[data-group="${groupName}"]`);
  if (!container) return;
  for (const btn of container.querySelectorAll(".m3-seg-btn")) {
    btn.setAttribute("aria-checked", String(btn.dataset.value === value));
  }
}

function applyValues(values) {
  current = {
    hideAds: typeof values.hideAds === "boolean" ? values.hideAds : DEFAULTS.hideAds,
    defaultThreadOrder: values.defaultThreadOrder === "desc" ? "desc" : "asc",
    loadOriginalImages: typeof values.loadOriginalImages === "boolean"
      ? values.loadOriginalImages
      : DEFAULTS.loadOriginalImages,
    showSubfloorPreviews: typeof values.showSubfloorPreviews === "boolean"
      ? values.showSubfloorPreviews
      : DEFAULTS.showSubfloorPreviews,
    blockedKeywords: typeof values.blockedKeywords === "string"
      ? values.blockedKeywords
      : DEFAULTS.blockedKeywords,
    settingsTheme: values.settingsTheme === "dark" ? "dark" : "light",
  };
  inputs.hideAds.checked = current.hideAds;
  inputs.loadOriginalImages.checked = current.loadOriginalImages;
  inputs.showSubfloorPreviews.checked = current.showSubfloorPreviews;
  inputs.blockedKeywords.value = current.blockedKeywords;
  renderChips(current.blockedKeywords);
  applySegmented("defaultThreadOrder", current.defaultThreadOrder);
  applyTheme(current.settingsTheme);
}

async function reload() {
  const snapshot = await store.read();
  revision = snapshot.revision;
  applyValues(snapshot.values || {});
}

async function savePatch(patch, toast = copy.saved) {
  const next = { ...current, ...patch };
  try {
    const result = await store.write({ set: next }, { expectedRevision: revision });
    revision = result.revision;
    current = next;
    showSnack(toast);
  } catch (error) {
    if (error && error.code === "storage.conflict") {
      await reload();
      showSnack(copy.conflict);
    } else {
      showSnack(error && error.message ? error.message : String(error));
    }
  }
}

try {
  const sdk = await connectSettings();
  store = sdk.storage.open("options");
  await reload();

  inputs.hideAds.addEventListener("change", () => savePatch({ hideAds: inputs.hideAds.checked }));
  inputs.loadOriginalImages.addEventListener("change", () => savePatch({ loadOriginalImages: inputs.loadOriginalImages.checked }));
  inputs.showSubfloorPreviews.addEventListener("change", () => savePatch({ showSubfloorPreviews: inputs.showSubfloorPreviews.checked }));

  for (const btn of document.querySelectorAll('[data-group="defaultThreadOrder"] .m3-seg-btn')) {
    btn.addEventListener("click", () => {
      const value = btn.dataset.value === "desc" ? "desc" : "asc";
      applySegmented("defaultThreadOrder", value);
      savePatch({ defaultThreadOrder: value });
    });
  }

  inputs.blockedKeywords.addEventListener("input", () => renderChips(inputs.blockedKeywords.value));
  saveKeywordsBtn.addEventListener("click", () => {
    const trimmed = inputs.blockedKeywords.value.trim();
    inputs.blockedKeywords.value = trimmed;
    renderChips(trimmed);
    savePatch({ blockedKeywords: trimmed });
  });

  themeToggle.addEventListener("click", () => {
    const nextTheme = current.settingsTheme === "dark" ? "light" : "dark";
    applyTheme(nextTheme);
    savePatch({ settingsTheme: nextTheme });
  });

  resetBtn.addEventListener("click", async () => {
    const preservedTheme = current.settingsTheme;
    const defaults = { ...DEFAULTS, settingsTheme: preservedTheme };
    applyValues(defaults);
    await savePatch(defaults, copy.resetDone);
  });
} catch (error) {
  saveKeywordsBtn.disabled = true;
  resetBtn.disabled = true;
  showSnack(copy.unavailable + (error && error.message ? error.message : String(error)));
}
