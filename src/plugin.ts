import { md5Ascii } from "./md5";
import {
  replaceTiebaEmojiShortcodes,
  tiebaEmojiNameById,
  tiebaEmojiNameByUrl,
  tiebaEmojiUrlById,
  tiebaEmojiUrlByName,
  upgradeTiebaEmojiUrl,
} from "./tieba-emojis";

const TIEBA_HOST = "tieba.baidu.com";
const TIEBA_ORIGIN = "https://" + TIEBA_HOST;
const WAPPASS_ORIGIN = "https://wappass.baidu.com";
const LOGIN_URL = "https://wappass.baidu.com/passport/?login&tpl=tb&u=https%3A%2F%2Ftieba.baidu.com%2Fmo%2Fq%2Ffrs%3Fkw%3D%25E6%2595%25B0%25E7%25A0%2581";
const ACCOUNT_PATH = "/mo/q/newmoindex?need_user=1";
const CATALOG_PATH = "/mg/o/getForumHome?st=0&pn=0&rn=50&eqid=&refer=";
const FORUM_GUIDE_PATH = "/c/f/forum/forumGuide";
const FOLLOWED_PAGE_SIZE = 100;
const HOT_TOPIC_PAGE_SIZE = 15;
const PC_FORUM_SIGN_SALT = "36770b1f34c9bbf2e7d1a99d2b82fa9e";
const LANGUAGE = ["zh-CN"];
const DEFAULT_USER_AGENT = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const JSON_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh;q=0.9",
  Referer: TIEBA_ORIGIN + "/",
  "User-Agent": DEFAULT_USER_AGENT,
  "X-Requested-With": "XMLHttpRequest",
};
const SESSION_COOKIE_NAMES = new Set([
  "BDUSS",
  "BDUSS_BFESS",
  "BAIDUID",
  "BAIDUID_BFESS",
  "STOKEN",
  "BAIDU_WISE_UID",
  "ab_sr",
]);

// C1: Strictly read-only plugin; compose/v2 is declared only as a disabled stub so Flare renders read-only Reply counts next to Favourite counts.
const READ_ONLY_COMPOSE_CONFIG: ComposeConfigV2 = {
  supportedTypes: ["reply"],
};

const CAPABILITIES = {
  "flare.datasource.account-capabilities/v1": ["negotiate"],
  "flare.datasource.session-challenge/v1": ["complete"],
  "flare.datasource.timeline-page/v1": ["load"],
  "flare.datasource.timeline/v1": ["page"],
  "flare.datasource.tab-catalog/v1": ["page"],
  "flare.datasource.post/v1": ["detail", "context", "contextTabs", "contextPage"],
  "flare.datasource.compose/v2": ["publish"],
  "flare.datasource.search/v1": ["posts", "profiles", "discoverPosts", "discoverProfiles", "discoverHashtags"],
  "flare.datasource.profile/v1": ["byId", "byHandle"],
};

type JsonObject = Record<string, unknown>;
type TiebaCookie = { name: string; value: string };
type TiebaSession = { cookies: TiebaCookie[]; userAgent?: string };
type PluginOptions = {
  hideAds: boolean;
  hidePinned: boolean;
  showLevels: boolean;
  showSignatures: boolean;
  blockedForums: string[];
  blockedUsers: string[];
  forumSort: "reply" | "new" | "featured";
  defaultThreadOrder: "asc" | "desc";
  loadOriginalImages: boolean;
  showSubfloorPreviews: boolean;
  blockedKeywords: string[];
};

const DEFAULT_OPTIONS: PluginOptions = {
  hideAds: true,
  hidePinned: false,
  showLevels: true,
  showSignatures: true,
  blockedForums: [],
  blockedUsers: [],
  forumSort: "reply",
  defaultThreadOrder: "asc",
  loadOriginalImages: true,
  showSubfloorPreviews: true,
  blockedKeywords: [],
};
type ThreadPreview = {
  post: PostV1;
  badge?: string;
  badgeIcon?: HostIconV1;
};
type ReplyPreviewV1 = {
  items: PostV1[];
  target?: NavigationTargetV1;
  totalCount?: number;
};
type PostPresentationWithReplyPreview = PostPresentationV1 & {
  replyPreview?: ReplyPreviewV1;
};
type FloorPage = {
  floors: Floor[];
  nextOffset?: number;
  pageSize?: number;
  totalPage?: number;
  forum?: string;
  repliesCount?: number;
  favouritesCount?: number;
};

type Floor = {
  pid: string;
  index: number;
  author?: ProfileV1;
  title: string;
  content: string;
  time: string;
  media: MediaV1[];
  repliesCount?: number;
  favouritesCount?: number;
  level?: string;
  isLz?: boolean;
  isBawu?: boolean;
  subfloorPreviews?: Floor[];
};

const THREAD_OP_INFO = new Map<string, { authorId?: string; level?: string }>();

function rememberThreadOp(tid: string, authorId?: string, level?: string): void {
  if (!authorId && !level) return;
  if (THREAD_OP_INFO.size >= 200) {
    const oldest = THREAD_OP_INFO.keys().next().value;
    if (oldest !== undefined) THREAD_OP_INFO.delete(oldest);
  }
  THREAD_OP_INFO.set(tid, { authorId, level });
}

function applyThreadOpInfo(tid: string, floors: Floor[]): void {
  const info = THREAD_OP_INFO.get(tid);
  if (!info) return;
  for (const floor of floors) {
    const sameOp = Boolean(info.authorId && floor.author?.key.id === info.authorId);
    if (sameOp) floor.isLz = true;
    if (!floor.level && info.level && (floor.index === 1 || sameOp)) floor.level = info.level;
  }
}

defineFlareSocialPlugin({
  login: {
    browser: {
      begin() {
        return { type: "webCookie", startUrl: LOGIN_URL };
      },
      async check(request, context) {
        const probe = context.origin + ACCOUNT_PATH;
        const cookies = request.cookies.cookies
          .filter((cookie) => cookie.sourceUrl === probe && cookie.value)
          .map(({ name, value }) => ({ name, value }));
        if (!cookies.some(({ name }) => name === "BDUSS" || name === "BDUSS_BFESS")) {
          return { type: "pending" };
        }
        const userAgent = sanitizeUserAgent(request.userAgent);
        const verified = await verifiedAccountWithCookies(context.origin, { cookies, userAgent });
        if (!verified) return { type: "pending" };
        return {
          type: "success",
          value: {
            accountId: verified.profile.key.id,
            origin: context.origin,
            credential: {
              cookies: verified.cookies,
              ...(userAgent ? { userAgent } : {}),
            },
            profile: verified.profile,
            capabilities: CAPABILITIES,
            composeConfig: READ_ONLY_COMPOSE_CONFIG,
          },
        };
      },
    },
  },
  capabilities: {
    accountCapabilities: {
      async negotiate(_request, context) {
        if (context.scope === "account") await readSession(context);
        return {
          capabilities: CAPABILITIES,
          composeConfig: READ_ONLY_COMPOSE_CONFIG,
        };
      },
    },
    compose: {
      async publish() {
        // C1: Never issue write mutations to Tieba.
        fail("Unsupported", "error.readOnly", "Tieba plugin is read-only and does not support replying or posting");
      },
    },
    sessionChallenge: {
      complete: completeSessionChallenge,
    },
    timelinePage: {
      async load(request, context) {
        if (request.pageId === "forum") {
          const forum = text(request.page.parameters.kw).trim();
          if (!forum) fail("NotFound", "error.timelineForumMissing", "No forum matches this timeline");
          return loadForum(forum, request.page, context);
        }
        fail("NotFound", "error.timelinePageUnknown", "Unknown Tieba page");
      },
    },
    timeline: {
      async page(request, context) {
        const { timelineId, page } = request;
        if (timelineId === "hot") return pageRows(await hotTopics(context), page);
        if (timelineId === "recommend") return loadRecommendations(page, context);
        const forum = text(request.parameters.kw || page.parameters.kw || timelineId.match(/^forum:(.+)$/)?.[1]).trim();
        if (!forum) fail("Unsupported", "error.timelineForumMissing", "No forum matches this timeline");
        return loadForum(forum, page, context);
      },
    },
    tabCatalog: { page: loadCatalog },
    search: {
      posts: loadPostSearch,
      async profiles({ query, page }, context) {
        if (!query.trim()) return { items: [], endReached: true };
        const { batch, skip } = pagePosition(page);
        const { users, hasMore } = await searchUsers(query.trim(), batch, context);
        return pageRows(users, page, { batch, skip }, hasMore);
      },
      discoverPosts: ({ page }, context) => loadRecommendations(page, context),
      async discoverProfiles({ page }, context) {
        const { batch, skip } = pagePosition(page);
        const { items, hasMore } = await recommendedPosts(batch, context);
        const profiles = new Map<string, ProfileV1>();
        for (const { post } of items) {
          if (post.author) profiles.set(post.author.key.id, post.author);
        }
        return pageRows([...profiles.values()], page, { batch, skip }, hasMore);
      },
      async discoverHashtags({ page }, context) {
        const topics = await hotTopics(context);
        return pageRows(topics.map(({ feed }) => ({ name: feed.title ?? "", url: feed.url })), page);
      },
    },
    profile: {
      async byId(request, context) {
        const id = request.key.id;
        if (context.accountId === id) {
          const profile = await verifiedAccount(context.origin, await readSession(context));
          if (profile?.key.id === id) return profile;
          fail("AuthenticationRequired", "error.sessionExpired", "Tieba session expired. Please sign in again.");
        }
        return findProfile(id, context, request.entityToken);
      },
      async byHandle({ handle }, context) {
        return findProfile(handle, context);
      },
    },
    post: {
      async detail({ key: { id } }, context) {
        const topicId = hotTopicId(id);
        if (!topicId) return { post: await loadPostDetail(id, context) };
        const data = await fetchHotTopic(topicId, 1, "0", context);
        const firstThreadTime = mapThreads(extractHotTopicThreads(data).threads, undefined, context, true, await readOptions())[0]?.post.createdAt;
        return { post: hotTopicPost(topicId, data.topic_info, firstThreadTime) };
      },
      async contextTabs({ key: { id } }) {
        if (hotTopicId(id)) {
          return {
            tabs: [{ id: "threads", title: { key: "contextTab.threads", fallback: "Related threads" } }],
          };
        }
        const ref = postRef(id);
        if (!ref) fail("NotFound", "error.postNotFound", "Post not found");
        if (ref.parent) return { tabs: [] };
        if (ref.pid) {
          return {
            tabs: [{ id: "replies", title: { key: "contextTab.subfloors", fallback: "Replies" } }],
            replyTabId: "replies",
          };
        }
        const options = await readOptions();
        const orderFilter: PostContextFilterV2 = {
          defaultOptionId: options.defaultThreadOrder,
          options: [
            { id: "asc", title: { key: "contextFilter.asc", fallback: "Oldest first" } },
            { id: "desc", title: { key: "contextFilter.desc", fallback: "Newest first" } },
          ],
        };
        return {
          tabs: [
            { id: "all", title: { key: "contextTab.all", fallback: "All replies" }, filter: orderFilter },
            { id: "lz", title: { key: "contextTab.lz", fallback: "OP only" }, filter: orderFilter },
          ],
          replyTabId: "all",
        };
      },
      async contextPage(request, context) {
        const id = request.key.id;
        const topicId = hotTopicId(id);
        if (topicId) return loadHotTopic(topicId, request.page, context, false);
        const ref = postRef(id);
        if (!ref) fail("NotFound", "error.postNotFound", "Post not found");
        if (ref.parent) return { items: [], endReached: true };
        const page = request.page;
        const options = await readOptions();
        if (ref.pid) {
          const { batch, skip } = pagePosition(page, 0);
          const loaded = await loadSubfloors(ref.tid, ref.pid, batch, context);
          const parent: ParentFloor = { pid: ref.pid, key: id, offset: ref.offset ?? 0 };
          const items: TimelineItemV1[] = loaded.floors.filter(floor => !blockedUser(floor.author, options)).map((floor) => ({
            type: "post" as const,
            post: {
              ...mapFloor(floor, ref.tid, replyKey(ref.tid, floor.pid, batch, parent), parent, undefined, context, options.showLevels),
              replyTo: undefined,
            },
          }));
          return pageRows(items, page, { batch, skip }, loaded.nextOffset !== undefined, loaded.nextOffset);
        }
        const seeLz = request.tabId === "lz";
        const desc = request.filterId === "desc" || (!request.filterId && options.defaultThreadOrder === "desc");
        if (desc) {
          return loadDescendingThreadFloors(ref.tid, page, seeLz, context, options);
        }
        const { batch, skip } = pagePosition(page, 0);
        const loaded = await loadFloors(ref.tid, batch, context, seeLz);
        const items = loaded.floors.filter(floor => floor.index !== 1 && !blockedUser(floor.author, options)).map((floor) =>
          floorItem(floor, ref.tid, replyKey(ref.tid, floor.pid, batch, undefined, seeLz), context, options),
        );
        return pageRows(items, page, { batch, skip }, loaded.nextOffset !== undefined, loaded.nextOffset);
      },
      async context(request, context) {
        const id = request.key.id;
        const topicId = hotTopicId(id);
        if (topicId) return loadHotTopic(topicId, request.page, context);
        const ref = postRef(id);
        if (!ref) fail("NotFound", "error.postNotFound", "Post not found");
        const page = request.page;
        const { batch, skip } = pagePosition(page, 0);
        const refresh = page.direction === "refresh";
        if (ref.parent) {
          const items = refresh ? [{ type: "post" as const, post: await loadPostDetail(id, context) }] : [];
          return { items, endReached: true };
        }
        const options = await readOptions();
        const parent = ref.pid ? { pid: ref.pid, key: id, offset: ref.offset ?? 0 } : undefined;
        const loaded = await (parent ? loadSubfloors(ref.tid, parent.pid, batch, context) : loadFloors(ref.tid, batch, context));
        const items = loaded.floors.filter(floor => (parent || floor.index !== 1) && !blockedUser(floor.author, options)).map((floor) => {
          const floorId = replyKey(ref.tid, floor.pid, batch, parent);
          // The selected floor is already a row in this page.
          return parent
            ? { type: "post" as const, post: { ...mapFloor(floor, ref.tid, floorId, parent, undefined, context, options.showLevels), replyTo: undefined } }
            : floorItem(floor, ref.tid, floorId, context, options);
        });
        const limit = Math.max(1, page.limit);
        const replyLimit = Math.max(0, limit - Number(refresh));
        const result = pageRows(items, { ...page, limit: replyLimit },
          { batch, skip }, loaded.nextOffset !== undefined, loaded.nextOffset);
        if (refresh) {
          // Flare renders context rows directly, including the selected post at the top.
          const post = parent
            ? await loadPostDetail(id, context)
            : await mapMainPost(firstFloor(loaded.floors), ref.tid, id, loaded.forum ?? "", loaded.repliesCount, loaded.favouritesCount, context);
          result.items?.unshift({ type: "post", post });
        }
        return result;
      },
    },
  },
});

async function loadDescendingThreadFloors(
  tid: string,
  page: PageRequestV1,
  seeLz: boolean,
  context: PluginInvocationContextV1,
  options: PluginOptions = DEFAULT_OPTIONS,
): Promise<PageV1<TimelineItemV1>> {
  let pbOffset: number;
  let skip = 0;
  let loaded: FloorPage;
  if (page.direction === "refresh") {
    const first = await loadFloors(tid, 0, context, seeLz);
    const totalPage = first.totalPage ?? 1;
    const pageSize = first.pageSize ?? 30;
    pbOffset = Math.max(0, (totalPage - 1) * pageSize);
    loaded = pbOffset === 0 ? first : await loadFloors(tid, pbOffset, context, seeLz);
    while (pbOffset > 0 && loaded.floors.every(({ index }) => index === 1)) {
      pbOffset = Math.max(0, pbOffset - pageSize);
      loaded = pbOffset === 0 ? first : await loadFloors(tid, pbOffset, context, seeLz);
    }
  } else {
    const pos = pagePosition(page, 0);
    pbOffset = pos.batch;
    skip = pos.skip;
    loaded = await loadFloors(tid, pbOffset, context, seeLz);
  }
  const pageSize = loaded.pageSize ?? 30;
  const items: TimelineItemV1[] = [...loaded.floors]
    .reverse()
    .filter(floor => floor.index !== 1 && !blockedUser(floor.author, options))
    .map((floor) => floorItem(floor, tid, replyKey(tid, floor.pid, pbOffset, undefined, seeLz), context, options));
  const hasMore = pbOffset > 0;
  const nextOffset = Math.max(0, pbOffset - pageSize);
  return pageRows(items, page, { batch: pbOffset, skip }, hasMore, nextOffset);
}

async function verifiedAccountWithCookies(
  origin: string,
  session: TiebaSession,
): Promise<{ profile: ProfileV1; cookies: TiebaCookie[] } | undefined> {
  const response = await hostRequest(origin + ACCOUNT_PATH, session);
  if ([401, 403].includes(response.status)) return undefined;
  if (await isBaiduSecurityChallenge(response.body)) return undefined;
  requireStatus(response);
  const mergedCookies = mergeCookieUpdates(session.cookies, parseSetCookieHeaders(response.headers));
  const data = asObject(parseJsonObject(response.body)?.data);
  if (!data) return undefined;
  const user = asObject(data.user) ?? asObject(data.user_info) ?? data;
  if (!isTrue(data.is_login ?? user.is_login)) return undefined;
  const id = numericId(user.uid || user.id || user.user_id || data.uid);
  if (id && id !== "0") {
    const profile = mapUser(user, id);
    return profile ? { profile, cookies: mergedCookies } : undefined;
  }
  const catalog = await hostRequest(origin + CATALOG_PATH, { cookies: mergedCookies, userAgent: session.userAgent });
  if (catalog.status !== 200) return undefined;
  const finalCookies = mergeCookieUpdates(mergedCookies, parseSetCookieHeaders(catalog.headers));
  const profileObj = asObject(asObject(parseJsonObject(catalog.body)?.data)?.user_info);
  const catalogId = numericId(profileObj?.id);
  if (!isTrue(profileObj?.is_login) || !catalogId || catalogId === "0") return undefined;
  const profile = mapUser({ ...user, ...profileObj }, catalogId);
  return profile ? { profile, cookies: finalCookies } : undefined;
}

async function verifiedAccount(origin: string, session: TiebaSession): Promise<ProfileV1 | undefined> {
  return (await verifiedAccountWithCookies(origin, session))?.profile;
}

async function completeSessionChallenge(
  request: SessionChallengeCompleteRequestV1,
  context: PluginInvocationContextV1,
): Promise<SessionChallengeResultV1> {
  const probeUrl = context.origin + ACCOUNT_PATH;
  const snapshot = await readCredentialSnapshot();
  const baseObj = asObject(snapshot.value) ?? {};
  const existingCookies = parseStoredCookies(baseObj.cookies);
  const incomingCookies = request.cookies.cookies
    .filter((cookie) => (cookie.sourceUrl === probeUrl || cookie.sourceUrl.startsWith(context.origin + "/")) && cookie.value)
    .map(({ name, value }) => ({ name, value }));
  const mergedCookies = mergeCookieUpdates(existingCookies, incomingCookies);
  const userAgent = sanitizeUserAgent(request.userAgent) ?? sanitizeUserAgent(text(baseObj.userAgent));
  if (!mergedCookies.some(({ name }) => name === "BDUSS" || name === "BDUSS_BFESS")) {
    return { type: "pending" };
  }
  const response = await hostRequest(probeUrl, { cookies: mergedCookies, userAgent });
  if (response.status === 401) {
    fail("AuthenticationRequired", "error.sessionExpired", "Tieba session expired. Please sign in again.");
  }
  if (response.status === 403 || await isBaiduSecurityChallenge(response.body)) {
    return { type: "pending" };
  }
  if (response.status < 200 || response.status >= 300) {
    return { type: "pending" };
  }
  const data = asObject(parseJsonObject(response.body)?.data);
  const user = asObject(data?.user) ?? asObject(data?.user_info) ?? data;
  if (!data || !isTrue(data.is_login ?? user?.is_login)) {
    fail("AuthenticationRequired", "error.sessionExpired", "Tieba session expired. Please sign in again.");
  }
  let verifiedId = numericId(user?.uid || user?.id || user?.user_id || data.uid);
  let finalCookies = mergeCookieUpdates(mergedCookies, parseSetCookieHeaders(response.headers));
  if (!verifiedId || verifiedId === "0") {
    const catalog = await hostRequest(context.origin + CATALOG_PATH, { cookies: finalCookies, userAgent });
    if (catalog.status !== 200) return { type: "pending" };
    const profile = asObject(asObject(parseJsonObject(catalog.body)?.data)?.user_info);
    if (!isTrue(profile?.is_login)) return { type: "pending" };
    verifiedId = numericId(profile?.id);
    finalCookies = mergeCookieUpdates(finalCookies, parseSetCookieHeaders(catalog.headers));
  }
  if (!verifiedId || verifiedId === "0" || verifiedId !== context.accountId) {
    fail("AuthenticationRequired", "error.accountMismatch", "Verify the original Tieba account");
  }
  const nextCredential: JsonValue = {
    ...baseObj,
    cookies: finalCookies,
    ...(userAgent ? { userAgent } : {}),
  } as JsonValue;
  if (!snapshot.revision || !await flare.credential.replace(nextCredential, { expectedRevision: snapshot.revision })) {
    return { type: "pending" };
  }
  return { type: "completed" };
}

async function loadCatalog(page: PageRequestV1, context: PluginInvocationContextV1): Promise<PageV1<TimelineSectionV1>> {
  const session = await readSession(context);
  if (page.direction === "older") {
    const next = /^followed:(\d+)$/.exec(page.cursor ?? "");
    const batch = positiveInt(next?.[1]);
    if (!batch || !session.cookies.length) fail("Validation", "error.followedCursorInvalid", "Followed forums pagination cursor is invalid");
    const followed = await loadFollowedPage(batch, context, session);
    return forumCatalog(followed.rows, [], followed.next);
  }
  if (page.direction !== "refresh") return { items: [], endReached: true };

  const data = await requestData(CATALOG_PATH, context);
  const recommended = asArray(data.recomm_forum);
  if (!session.cookies.length) return forumCatalog([], recommended);

  const homeFollowed = asArray(asObject(data.like_forum)?.list ?? data.like_forum);
  const guide = await loadForumGuide(context, session).catch(() => undefined);
  const completeGuide = guide && guide.rows.length < 200 && !guide.hasMore && guide.rows.length >= homeFollowed.length;
  if (completeGuide) return forumCatalog(guide.rows, recommended, undefined, homeFollowed);

  const paged = await loadFollowedPage(1, context, session).catch(() => undefined);
  if (paged && (paged.rows.length || paged.next)) return forumCatalog(paged.rows, recommended, paged.next, homeFollowed);
  return forumCatalog(guide?.rows.length ? guide.rows : homeFollowed, recommended, undefined, homeFollowed);
}

async function loadForumGuide(context: PluginInvocationContextV1, session: TiebaSession) {
  const response = await hostRequest(context.origin + FORUM_GUIDE_PATH, session, false, {
    method: "POST",
    headers: { "Subapp-Type": "hybrid" },
    body: { type: "form", values: { sort_type: "3", call_from: "3" } },
  });
  await syncResponseCookies(response.headers, context);
  requireStatus(response, context, context.origin + FORUM_GUIDE_PATH);
  const root = parseJsonObject(response.body);
  if (Number(root?.error_code) !== 0 || !Array.isArray(root?.like_forum)) {
    fail("InvalidResponse", "error.followedListMissing", "Tieba did not return your followed forums");
  }
  return { rows: root.like_forum as unknown[], hasMore: isTrue(root.like_forum_has_more) };
}

async function loadFollowedPage(batch: number, context: PluginInvocationContextV1, session: TiebaSession) {
  const profile = await verifiedAccount(context.origin, session);
  const portrait = profile?.avatarUrl?.match(/\/([\w.-]+)(?:[?#]|$)/)?.[1];
  if (!profile || profile.key.id !== context.accountId || !portrait) {
    fail("AuthenticationRequired", "error.followedAuthRequired", "Please sign in to Tieba to view your full followed forums list");
  }
  const query = {
    _client_type: "20",
    pn: String(batch),
    portrait,
    rn: String(FOLLOWED_PAGE_SIZE),
    subapp_type: "pc",
  };
  const parts = Object.entries(query).map(([name, value]) => name + "=" + value);
  // Tieba's desktop endpoint uses a legacy MD5 request checksum for these public parameters.
  const sign = md5Ascii(parts.join("") + PC_FORUM_SIGN_SALT);
  const url = context.origin + "/c/f/pc/myForumList?" + parts.join("&") + "&sign=" + sign;
  const response = await hostRequest(url, session);
  await syncResponseCookies(response.headers, context);
  requireStatus(response, context, url);
  const root = parseJsonObject(response.body);
  const data = asObject(root?.data);
  if (Number(root?.error_code) !== 0 || !data || !Array.isArray(data.like)) {
    fail("InvalidResponse", "error.followedPageMissing", "Tieba did not return followed forums pagination data");
  }
  const rows = data.like as unknown[];
  return { rows, next: rows.length && isTrue(data.has_more) ? "followed:" + (batch + 1) : undefined };
}

function forumTimelineId(name: string, forumId?: string): string {
  if (forumId) return "forum-" + forumId;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + code, 0x85ebca6b) >>> 0;
  }
  return "forum-name-" + h1.toString(36) + "-" + h2.toString(36);
}

function forumIcon(forum?: JsonObject): string | undefined {
  for (const value of [forum?.avatar, forum?.avatar_url, forum?.forum_avatar, forum?.avatarUrl]) {
    const url = httpsUrl(text(value));
    if (url && /^https:\/\/(?:[a-z0-9-]+\.)*(?:baidu\.com|bdimg\.com|bdstatic\.com)\//i.test(url)) return url;
  }
}

function forumCatalog(followed: unknown[], recommended: unknown[], cursor?: string, home: unknown[] = []): PageV1<TimelineSectionV1> {
  const icons = new Map<string, string>();
  for (const value of [...recommended, ...home]) {
    const forum = asObject(value);
    const name = decodeEntities(text(forum?.forum_name ?? forum?.name)).trim();
    const url = forumIcon(forum);
    if (name && url) icons.set(name, url);
  }
  const seen = new Set<string>();
  const sections: TimelineSectionV1[] = [];
  for (const [id, title, forums] of [
    ["liked", { key: "catalog.followed", fallback: "Followed forums" }, followed],
    ["recommended", { key: "catalog.recommended", fallback: "Recommended forums" }, recommended],
  ] as const) {
    const items: (TimelineDescriptorV1 & { iconUrl?: string })[] = [];
    for (const value of forums) {
      const forum = asObject(value);
      const name = decodeEntities(text(forum?.forum_name ?? forum?.name)).trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const forumId = numericId(forum?.forum_id ?? forum?.id);
      items.push({
        id: forumTimelineId(name, forumId),
        iconUrl: forumIcon(forum) ?? icons.get(name),
        title: { value: name + "吧" },
        icon: "List",
        parameters: { kw: name },
      });
    }
    if (items.length) sections.push({ id, title, timelines: { items, endReached: true } });
  }
  return { items: sections, olderCursor: cursor, endReached: cursor === undefined };
}

const hotTopicTimes = new Map<string, string>();

function rememberHotTopicTime(id: string, createdAt: string): void {
  if (hotTopicTimes.size >= 200) {
    const oldest = hotTopicTimes.keys().next().value;
    if (oldest !== undefined) hotTopicTimes.delete(oldest);
  }
  hotTopicTimes.set(id, createdAt);
}

async function hotTopics(context: PluginInvocationContextV1): Promise<{ type: "feed"; feed: FeedV1 }[]> {
  const chinese = isChineseLocale(context);
  const options = await readOptions();
  const data = await requestData("/hottopic/browse/topicList", context);
  const entries = asArray(asObject(data.bang_topic)?.topic_list);
  return entries.flatMap((value, index) => {
    const topic = asObject(value);
    const id = numericId(topic?.topic_id);
    const title = decodeEntities(text(topic?.topic_name)).trim();
    if (!topic || !id || !title) return [];
    const url = hotTopicUrl(id, title);
    const picture = httpsUrl(text(topic.topic_pic));
    const summary = decodeEntities(text(topic.topic_desc ?? topic.abstract)).trim();
    if (matchesBlockedKeyword(title + " " + summary, options.blockedKeywords)) return [];
    const parsedTime = isoFromEpoch(topic.create_time ?? topic.update_time);
    const createdAt = parsedTime ?? new Date(0).toISOString();
    if (parsedTime) rememberHotTopicTime(id, parsedTime);
    return [{
      type: "feed",
      feed: {
        url,
        title,
        createdAt,
        source: { name: (chinese ? "热榜 " : "Hot ") + "#" + (index + 1) },
        target: { type: "post", key: key("hot:" + id) },
        description: summary ? { format: "plain", value: summary } : undefined,
        media: picture ? { id: "hot-" + id, type: "image", url: picture } : undefined,
        sourceLanguages: LANGUAGE,
      },
    }];
  });
}

function hotTopicId(id: string): string | undefined {
  return /^hot:(\d+)$/.exec(id)?.[1];
}

function hotTopicUrl(id: string, title: string): string {
  return TIEBA_ORIGIN + "/hottopic/browse/hottopic?topic_id=" + id + "&topic_name=" + encodeURIComponent(title);
}

async function fetchHotTopic(id: string, batch: number, lastId: string, context: PluginInvocationContextV1) {
  const response = await requestSite("/c/f/hottopic/topicDetail?topic_id=" + id + "&is_share=1&is_new=1&pn=" + batch +
    "&rn=" + HOT_TOPIC_PAGE_SIZE + "&offset=" + (batch - 1) * HOT_TOPIC_PAGE_SIZE + "&last_id=" + lastId +
    "&_client_type=wap_smart", context);
  const data = parseJsonObject(response.body);
  if (!data) fail("InvalidResponse", "error.hotTopicUnreadable", "Tieba returned an unreadable hot topic");
  if (Number(data.error_code) !== 0) {
    const message = text(data.error_msg);
    if (/不存在|已删除/.test(message)) {
      failRemoteMessage("NotFound", message, "error.hotTopicNotFound", "Tieba hot topic not found");
    }
    failRemoteMessage("Remote", message, "error.hotTopicUnavailable", "This Tieba hot topic is temporarily unavailable");
  }
  return data;
}

function extractHotTopicThreads(data: JsonObject, existingPinned = "0"): { threads: JsonObject[]; featured: string } {
  const cards = asArray(data.area_card_list).flatMap((area) => asArray(asObject(area)?.card_data));
  let featured = existingPinned;
  const threads = cards.flatMap((value) => {
    const card = asObject(value);
    const thread = asObject(asObject(card?.data)?.thread_info) ??
      (card?.card_type === "hot-thread" ? asObject(card.card_data) : undefined);
    if (!thread) return [];
    if (featured === "0" && card?.card_type === "common_thread") {
      featured = numericId(thread.tid) ?? "0";
    }
    return [thread];
  });
  return { threads, featured };
}

function hotTopicPost(id: string, value: unknown, fallbackCreatedAt?: string): PostV1 {
  const topic = asObject(value);
  const title = decodeEntities(text(topic?.topic_name)).trim();
  if (!topic || numericId(topic.topic_id) !== id || !title) {
    fail("NotFound", "error.hotTopicNotFound", "Tieba hot topic not found");
  }
  const summary = decodeEntities(text(topic.topic_desc)).trim();
  const cover = httpsUrl(text(topic.topic_pic) || text(asObject(asArray(topic.media)[0])?.src_pic));
  const postId = "hot:" + id;
  return {
    key: key(postId),
    createdAt: isoFromEpoch(topic.create_time ?? topic.update_time) ?? hotTopicTimes.get(id) ?? fallbackCreatedAt ?? postTime(),
    content: { format: "html", value: "<b>" + replaceTiebaEmojiShortcodes(escapeHtml(title)) + "</b>" +
      (summary ? "<br>" + replaceTiebaEmojiShortcodes(escapeHtml(summary).replace(/\n/g, "<br>")) : "") },
    url: hotTopicUrl(id, title),
    media: cover ? [{ type: "image", id: postId + "-cover", url: cover }] : undefined,
    sourceLanguages: LANGUAGE,
  };
}

async function loadHotTopic(
  id: string,
  page: PageRequestV1,
  context: PluginInvocationContextV1,
  includeRoot = true,
): Promise<PageV1<TimelineItemV1>> {
  const cursor = /^(\d+):(\d+):(\d+):(\d+)$/.exec(page.direction === "refresh" ? "1:0:0:0" : page.cursor ?? "");
  const batch = Number(cursor?.[1]);
  const skip = Number(cursor?.[2]);
  if (!cursor || page.direction === "newer" || !Number.isSafeInteger(batch) || batch < 1 || !Number.isSafeInteger(skip)) {
    fail("Validation", "error.hotTopicCursorInvalid", "Hot topic pagination cursor is invalid");
  }
  const [, , , lastId, pinnedId] = cursor;
  const data = await fetchHotTopic(id, batch, lastId, context);
  const { threads, featured } = extractHotTopicThreads(data, batch === 1 ? pinnedId : "done");
  const resolvedFeatured = batch === 1 ? featured : pinnedId;
  const related = mapThreads(threads, undefined, context, true, await readOptions());
  const rows: TimelineItemV1[] = related.filter(({ post }) => batch === 1 || post.key.id !== "feed:" + resolvedFeatured).map(threadPost);
  if (includeRoot && batch === 1) rows.unshift({ type: "post", post: hotTopicPost(id, data.topic_info, related[0]?.post.createdAt) });

  const limit = Math.max(1, page.limit);
  const items = rows.slice(skip, skip + limit);
  const end = skip + items.length;
  const nextId = numericId(threads[threads.length - 1]?.tid);
  const olderCursor = end < rows.length
    ? [batch, end, lastId, resolvedFeatured].join(":")
    : isTrue(data.has_more) && nextId && nextId !== lastId
      ? [batch + 1, 0, nextId, resolvedFeatured].join(":")
      : undefined;
  return { items, olderCursor, endReached: olderCursor === undefined };
}

async function recommendedPosts(batch: number, context: PluginInvocationContextV1) {
  const options = await readOptions();
  const data = await requestData("/mo/q/recommend?pn=" + batch, context);
  const rows = [...asArray(data.hot_thread_list), ...asArray(data.video_thread_list)];
  return { items: mapThreads(rows, undefined, context, true, options), hasMore: rows.length > 0 };
}

async function loadRecommendations(
  page: PageRequestV1, context: PluginInvocationContextV1,
): Promise<PageV1<TimelineItemV1>> {
  const position = pagePosition(page);
  const { items, hasMore } = await recommendedPosts(position.batch, context);
  return pageRows(items.map(threadPost), page, position, hasMore);
}

async function loadForum(
  forum: string, page: PageRequestV1, context: PluginInvocationContextV1,
  query = "", sort?: PluginOptions["forumSort"],
): Promise<PageV1<TimelineItemV1>> {
  const options = await readOptions();
  const signatures = options.showSignatures ? await cachedSignatures(context) : undefined;
  const mode = sort ?? options.forumSort;
  const position = pagePosition(page, 0);
  for (let attempt = 0; ; attempt++) {
    const batch = await forumBatch(forum, position.batch, context);
    const rows = batch.list.filter(row => mode !== "featured" || isTrue(asObject(row)?.is_good));
    if (mode === "new") rows.sort((a, b) => {
      const left = asObject(a);
      const right = asObject(b);
      return Number(isTrue(right?.is_top)) - Number(isTrue(left?.is_top)) ||
        (numberOrUndefined(right?.create_time) ?? 0) - (numberOrUndefined(left?.create_time) ?? 0);
    });
    const items = mapThreads(rows, forum, context, false, options, signatures)
      .filter(({ post }) => !query || stripTags(post.content.value).toLowerCase().includes(query.toLowerCase()))
      .map(threadPost);
    const result = pageRows(items, page, position, batch.hasMore, batch.next);
    if (result.items?.length || !batch.hasMore || attempt >= 2) return result;
    position.batch = batch.next;
    position.skip = 0;
  }
}

async function forumBatch(forum: string, batch: number, context: PluginInvocationContextV1) {
  const path = "/mo/q/frs?kw=" + encodeURIComponent(forum) + "&pn=" + batch;
  const response = await requestSite(path, context, true).catch((error: unknown) => {
    if (asObject(error)?.code !== "Network") throw error;
    return requestSite(path, context, true);
  });
  const html = response.body;
  const list = inlineJson(html, /\bthread_list:\s*(?=\[)/);
  if (!Array.isArray(list)) {
    if (/本吧暂不开放|该吧不存在|此吧不存在/.test(html)) {
      fail("NotFound", "error.forumUnavailable", "This Tieba forum is temporarily unavailable");
    }
    fail("InvalidResponse", "error.forumThreadsMissing", "Tieba did not return a thread list");
  }
  const info = asObject(inlineJson(html, /\bpage:\s*(?=\{"req_num":)/));
  const size = positiveInt(info?.page_size) ?? 30;
  const offset = numberOrUndefined(info?.offset) ?? batch;
  const next = offset + size;
  const hasMore = list.length > 0 && next < (positiveInt(info?.total_page) ?? 1) * size && next > batch;
  return { list, hasMore, next };
}

async function loadPostSearch({ query, page }: SearchRequestV1, context: PluginInvocationContextV1): Promise<PageV1<TimelineItemV1>> {
  const word = query.trim();
  const scoped = /^(吧|精品)[:：](\S+)(?:\s+(.+))?$/.exec(word);
  if (scoped) return loadForum(scoped[2], page, context, scoped[3], scoped[1] === "精品" ? "featured" : "reply");
  const jump = /^楼层[:：](?:https?:\/\/tieba\.baidu\.com\/p\/)?(\d+)\s+(\d+)$/.exec(word);
  if (jump) {
    const index = positiveInt(jump[2]);
    if (!index || !Number.isSafeInteger(index)) return { items: [], endReached: true };
    const first = await loadFloors(jump[1], 0, context);
    const size = first.pageSize ?? 30;
    const offset = Math.floor((index - 1) / size) * size;
    const data = offset ? await loadFloors(jump[1], offset, context) : first;
    const floor = data.floors.find(row => row.index === index);
    const options = await readOptions();
    if (!floor || blockedUser(floor.author, options)) return { items: [], endReached: true };
    const id = index === 1 ? jump[1] : replyKey(jump[1], floor.pid, offset);
    return { items: [floorItem(floor, jump[1], id, context, options)], endReached: true };
  }
  if (!word) return { items: [], endReached: true };
  const options = await readOptions();
  const position = pagePosition(page);
  const chinese = isChineseLocale(context);
  const suffix = "?word=" + encodeURIComponent(word) + "&pn=" + position.batch;
  const data = await requestData("/mo/q/search/thread" + suffix, context);
  const posts = mapThreads(asArray(data.post_list), undefined, context, true, options).map(threadPost);
  if (position.batch === 1) {
    // Open matching forums natively in Flare via API v2 timeline-page/v1.
    const forums = await requestData("/mo/q/search/forum" + suffix, context).catch(() => undefined);
    const matchedForums: JsonObject[] = [];
    const seenNames = new Set<string>();
    for (const candidate of [forums?.exactMatch, ...asArray(forums?.fuzzyMatch)]) {
      const forum = asObject(candidate);
      const name = decodeEntities(text(forum?.forum_name)).trim();
      if (!forum || !name || seenNames.has(name)) continue;
      seenNames.add(name);
      matchedForums.push(forum);
      if (matchedForums.length === 3) break;
    }
    const forumCards: TimelineItemV1[] = matchedForums.map((forum) => {
      const name = decodeEntities(text(forum.forum_name)).trim();
      const image = httpsUrl(text(forum.avatar));
      const intro = decodeEntities(text(forum.intro ?? forum.slogan)).trim();
      const concerns = text(forum.concern_num).trim();
      const totalPosts = text(forum.post_num).trim();
      const stats = [
        concerns ? (chinese ? "关注 " + concerns : concerns + " followers") : "",
        totalPosts ? (chinese ? "帖子 " + totalPosts : totalPosts + " posts") : "",
      ].filter(Boolean).join(" · ");
      const descriptionText = [stats, intro].filter(Boolean).join("\n");
      const title = name + "吧";
      return {
        type: "feed",
        feed: {
          url: TIEBA_ORIGIN + "/mo/q/frs?kw=" + encodeURIComponent(name),
          title,
          description: descriptionText ? { format: "plain", value: descriptionText } : undefined,
          createdAt: isoFromEpoch(forum.create_time) ?? new Date(0).toISOString(),
          source: { name: chinese ? "百度贴吧" : "Baidu Tieba" },
          target: {
            type: "timelinePage",
            pageId: "forum",
            title: { value: title },
            parameters: { kw: name },
          },
          media: image ? { id: "forum-" + name, type: "image", url: image } : undefined,
          sourceLanguages: LANGUAGE,
        },
      };
    });
    if (forumCards.length) posts.unshift(...forumCards);
  }
  return pageRows(posts, page, position, isTrue(data.has_more));
}

function signatureText(raw: string): string {
  const line = stripTags(raw).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length > 48 ? chars.slice(0, 47).join("") + "…" : line;
}

async function cachedSignatures(context: PluginInvocationContextV1): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!flare.storage?.open) return result;
  const snapshot = await flare.storage.open("authorIntros").read().catch(() => undefined);
  if (!snapshot) return result;
  const owner = context.accountId ?? "";
  for (const raw of asArray(snapshot.values.recent)) {
    const item = asObject(raw);
    if (item?.owner === owner && Number(item.expires) > Date.now()) {
      result.set(text(item.uid), text(item.intro));
    }
  }
  return result;
}

async function rememberSignatures(
  entries: { profile: ProfileV1; uid?: string }[],
  context: PluginInvocationContextV1,
): Promise<void> {
  if (!flare.storage?.open) return;
  const store = flare.storage.open("authorIntros");
  const owner = context.accountId ?? "";
  const now = Date.now();
  const expires = now + 7 * 86400000;
  const updates = new Map<string, string>();
  for (const { profile, uid } of entries) {
    if (uid && uid !== "0") updates.set(uid, signatureText(profile.description?.value ?? ""));
  }
  if (!updates.size) return;
  const snapshot = await store.read();
  const recent = Array.from(updates, ([uid, intro]) => ({ owner, uid, intro, expires })).filter(item => item.intro);
  for (const raw of asArray(snapshot.values.recent)) {
    const item = asObject(raw);
    if (!item || Number(item.expires) <= now || (item.owner === owner && updates.has(text(item.uid)))) continue;
    recent.push({ owner: text(item.owner), uid: text(item.uid), intro: text(item.intro), expires: Number(item.expires) });
  }
  await store.write({ set: { recent: recent.slice(0, 128) } }, { expectedRevision: snapshot.revision });
}

async function searchUserEntries(query: string, batch: number, context: PluginInvocationContextV1) {
  const data = await requestData("/mo/q/search/user?word=" + encodeURIComponent(query) + "&pn=" + batch, context);
  const unique = new Map<string, { profile: ProfileV1; uid?: string }>();
  for (const value of [data.exactMatch, ...asArray(data.fuzzyMatch)]) {
    const raw = asObject(value);
    const user = mapUser(raw);
    if (user) {
      unique.set(user.key.id, { profile: user, uid: numericId(raw?.id ?? raw?.uid ?? raw?.user_id) });
    }
  }
  const entries = [...unique.values()];
  if (entries.length && (await readOptions()).showSignatures) {
    // C2: An unavailable or concurrently updated cache must not block opening a profile.
    await rememberSignatures(entries, context).catch(() => undefined);
  }
  return { entries, hasMore: isTrue(data.has_more) };
}

async function searchUsers(query: string, batch: number, context: PluginInvocationContextV1) {
  const { entries, hasMore } = await searchUserEntries(query, batch, context);
  return { users: entries.map(({ profile }) => profile), hasMore };
}

async function findProfile(
  identifier: string,
  context: PluginInvocationContextV1,
  token?: string,
): Promise<ProfileV1> {
  if (token && token !== identifier) {
    const { entries } = await searchUserEntries(token, 1, context);
    const matched = entries.find(
      ({ profile, uid }) => uid === identifier || profile.key.id === identifier || profile.handle === token,
    );
    if (matched) return matched.profile;
  }
  const { entries } = await searchUserEntries(identifier, 1, context);
  const matched = entries.find(
    ({ profile, uid }) => uid === identifier || profile.key.id === identifier || profile.handle === identifier,
  );
  if (!matched) fail("NotFound", "error.userNotFound", "Tieba user not found");
  return matched.profile;
}

function readOnlyPostActions(
  favouritesCount: number | undefined,
  repliesCount: number | undefined,
): ActionDescriptorV1[] | undefined {
  // C1: Keep reply and like counts visible as disabled read-only indicators; never expose write actions.
  const actions: ActionDescriptorV1[] = [];
  if (repliesCount !== undefined) actions.push({ action: "Reply", enabled: false, count: repliesCount });
  if (favouritesCount !== undefined) actions.push({ action: "Favourite", enabled: false, count: favouritesCount });
  return actions.length ? actions : undefined;
}

function agreeCountOf(obj: JsonObject | undefined): number | undefined {
  if (!obj) return undefined;
  const agree = asObject(obj.agree);
  const zan = asObject(obj.zan);
  return numberOrUndefined(obj.agree_num ?? agree?.agree_num ?? obj.like_num ?? zan?.num);
}

function isAdThread(thread: JsonObject): boolean {
  if (isTrue(thread.is_ad) || isTrue(thread.is_livepost) || isTrue(thread.is_game)) return true;
  if (positiveInt(thread.ad_type) !== undefined) return true;
  if (asObject(thread.ala_info) || asObject(thread.business_account_info)) return true;
  return false;
}

function mapThreads(
  rows: unknown[],
  forum?: string,
  context?: PluginInvocationContextV1,
  showChannel = true,
  options: PluginOptions = DEFAULT_OPTIONS,
  signatures?: Map<string, string>,
): ThreadPreview[] {
  const chinese = isChineseLocale(context);
  const posts = new Map<string, ThreadPreview>();
  for (const value of rows) {
    const thread = asObject(value);
    const tid = numericId(thread?.tid ?? thread?.id);
    if (!thread || !tid || posts.has(tid)) continue;
    if (options.hideAds && isAdThread(thread)) continue;
    const title = decodeEntities(text(thread.title ?? thread.thread_title)).trim();
    const excerpt = thread.abstract ?? thread.thread_abstract ?? thread.content;
    const summaryData = formatThreadSummary(excerpt);
    if (matchesBlockedKeyword(title + " " + summaryData.plain, options.blockedKeywords)) continue;
    const forumInfo = asObject(thread.forum_info);
    const forumName = decodeEntities(forum ?? text(thread.forum_name ?? thread.fname ?? forumInfo?.name)).trim();
    const user = asObject(thread.author ?? thread.user);
    const author = mapUser(user ?? thread);
    if (blockedUser(author, options)) continue;
    if (options.hidePinned && isTrue(thread.is_top)) continue;
    if (showChannel && forumName && options.blockedForums.some(name =>
      name === forumName.toLowerCase() || name === forumName.toLowerCase() + "吧")) continue;
    const media = threadMedia(thread, tid);
    const parts = [
      title && "<b>" + replaceTiebaEmojiShortcodes(escapeHtml(title)) + "</b>",
      summaryData.plain !== title && summaryData.html,
    ];
    const repliesCount = numberOrUndefined(thread.reply_num ?? thread.post_num);
    const favouritesCount = agreeCountOf(thread);
    const flags = [
      isTrue(thread.is_top) ? (chinese ? "置顶" : "Pinned") : "",
      isTrue(thread.is_good) ? (chinese ? "精品" : "Featured") : "",
      isTrue(thread.is_notice) ? (chinese ? "公告" : "Notice") : "",
    ].filter(Boolean);
    const badge = flags.join(" · ");
    const level = options.showLevels && positiveInt(user?.level_id);
    const uid = numericId(user?.uid ?? user?.id ?? user?.user_id ?? thread.uid);
    const intro = options.showSignatures && (user?.intro != null
      ? signatureText(text(user.intro)) : uid && signatures?.get(uid));
    const views = positiveInt(thread.view_num);
    const viewLabel = views ? (chinese ? views + " 次浏览" : views + (views === 1 ? " view" : " views")) : "";
    const subtitle = showChannel && forumName ? forumName + "吧" : [
      isTrue(user?.is_bawu) && (chinese ? "吧务" : "Mod"),
      level && "Lv." + level,
      intro && intro !== author?.displayName ? intro : viewLabel,
    ].filter(Boolean).join(" · ");
    const badgeIcon: HostIconV1 = isTrue(thread.is_top) || isTrue(thread.is_good) ? "Featured" : "Info";
    const post = {
      key: key((showChannel ? "feed:" : "forum:") + tid),
      target: { type: "post", key: key(tid) },
      mediaClickPolicy: "openMedia",
      author,
      // Missing subtitles fall back to @handle@host in Flare.
      authorSubtitle: subtitle,
      createdAt: postTime(thread.create_time ?? thread.time ?? thread.last_time_int),
      content: { format: "html", value: parts.filter(Boolean).join("<br>") || " " },
      detailType: "post",
      url: threadUrl(tid),
      media,
      repliesCount,
      favouritesCount,
      actions: readOnlyPostActions(favouritesCount, repliesCount),
      sourceLanguages: LANGUAGE,
    } as PostV1;
    posts.set(tid, {
      post,
      badge: badge || undefined,
      badgeIcon: badge ? badgeIcon : undefined,
    });
  }
  return [...posts.values()];
}

function threadPost({ post, badge, badgeIcon }: ThreadPreview): TimelineItemV1 {
  if (!badge) return { type: "post", post };
  return {
    type: "post",
    post,
    presentation: {
      message: {
        key: key("badge:" + post.key.id),
        createdAt: post.createdAt,
        icon: badgeIcon ?? "Info",
        text: badge,
        target: post.target ?? { type: "post", key: post.key },
      },
    },
  };
}

function threadMedia(thread: JsonObject, tid: string): MediaV1[] {
  const media: MediaV1[] = [];
  for (const value of asArray(thread.media)) {
    const item = asObject(value);
    if (!item || !["pic", "3"].includes(text(item.type))) continue;
    const url = httpsUrl(text(item.big_pic || item.src_pic || item.water_pic || item.static_img));
    if (!url || media.some((image) => image.url === url)) continue;
    media.push({
      id: tid + "-m" + media.length,
      type: /\.gif(?:[?#]|$)/i.test(url) ? "gif" : "image",
      url,
      previewUrl: httpsUrl(text(item.water_pic || item.small_pic)),
      width: positiveInt(item.width),
      height: positiveInt(item.height),
    });
  }
  const video = asObject(thread.video_info) ?? asObject(asArray(thread.video_info)[0]);
  const videoUrl = httpsUrl(text(video?.video_url || video?.play_url || thread.video_url));
  if (videoUrl) {
    media.unshift({
      id: tid + "-video",
      type: "video",
      url: videoUrl,
      previewUrl: httpsUrl(text(video?.thumbnail_url || video?.cover_url || thread.pic_url)),
      width: positiveInt(video?.width ?? thread.video_width),
      height: positiveInt(video?.height ?? thread.video_height),
    });
  }
  const picture = httpsUrl(text(thread.pic_url));
  if (!media.length && picture) media.push({ id: tid + "-m0", type: "image", url: picture });
  return media.slice(0, 100);
}

function portraitIdOf(portrait: string): string | undefined {
  const raw = decodeEntities(portrait).trim().split("?")[0];
  if (!raw) return undefined;
  if (/^[\w.-]+$/.test(raw)) return raw;
  const embedded = /[?&]src=([^&]+)/i.exec(portrait)?.[1];
  if (embedded) {
    try {
      const inner = decodeURIComponent(embedded).split("?")[0];
      const match = /\/sys\/portrait\/item\/([\w.-]+?)(?:\.(?:jpg|jpeg|png|webp|gif))?$/i.exec(inner);
      if (match?.[1]) return match[1];
    } catch {
      // Ignore malformed query encoding.
    }
  }
  const match = /\/sys\/portrait\/item\/([\w.-]+?)(?:\.(?:jpg|jpeg|png|webp|gif))?$/i.exec(raw);
  return match?.[1];
}

function mapUser(value: unknown, accountId?: string): ProfileV1 | undefined {
  const user = asObject(value);
  if (!user) return undefined;
  const portraitRaw = text(user.portrait_url || user.portrait).trim();
  const portraitId = portraitIdOf(portraitRaw);
  const name = text(user.user_name ?? user.name ?? user.un).trim();
  const display = decodeEntities(text(user.show_nickname || user.name_show || user.name_nickname || user.user_nickname)).trim();
  const uid = numericId(user.uid ?? user.id ?? user.user_id);
  const id = accountId ?? (name || uid || portraitId || display);
  if (!id) return undefined;
  return {
    key: key(id),
    handle: name || uid || display || id,
    displayName: display || name || uid || id,
    avatarUrl: avatarUrl(portraitRaw || (portraitId ?? "")),
    description: text(user.intro) ? { format: "plain", value: decodeEntities(text(user.intro)).trim() } : undefined,
    followersCount: numberOrUndefined(user.fans_num),
    url: name
      ? TIEBA_ORIGIN + "/home/main?un=" + encodeURIComponent(name)
      : portraitId
        ? TIEBA_ORIGIN + "/home/main?id=" + encodeURIComponent(portraitId)
        : undefined,
    entityToken: accountId && name && accountId !== name ? name : undefined,
  };
}

async function loadPostDetail(id: string, context: PluginInvocationContextV1): Promise<PostV1> {
  const ref = postRef(id);
  if (!ref) fail("NotFound", "error.postNotFound", "Post not found");
  if (ref.pid && ref.parent) {
    const page = await loadSubfloors(ref.tid, ref.parent.pid, ref.offset ?? 0, context);
    const floor = page.floors.find(({ pid }) => pid === ref.pid);
    if (floor) return mapFloor(floor, ref.tid, id, ref.parent, undefined, context, (await readOptions()).showLevels);
    fail("NotFound", "error.subfloorNotFound", "Reply not found");
  }
  let offset = ref.offset ?? 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const page = await loadFloors(ref.tid, offset, context, Boolean(ref.seeLz));
    const floor = ref.pid ? page.floors.find(({ pid }) => pid === ref.pid) : firstFloor(page.floors);
    if (floor) {
      return mapMainPost(
        floor,
        ref.tid,
        id,
        page.forum ?? "",
        ref.pid ? undefined : page.repliesCount,
        ref.pid ? undefined : page.favouritesCount,
        context,
      );
    }
    // Existing reply keys did not carry the offset.
    if (ref.offset !== undefined || page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  fail("NotFound", "error.postOrReplyNotFound", "Post or reply not found");
}

function firstFloor(floors: Floor[]): Floor {
  const floor = floors.find(({ index }) => index === 1);
  if (!floor) fail("NotFound", "error.mainFloorUnavailable", "Original post content is temporarily unavailable");
  return floor;
}

async function mapMainPost(
  floor: Floor,
  tid: string,
  id: string,
  forum: string,
  repliesCount: number | undefined,
  favouritesCount: number | undefined,
  context: PluginInvocationContextV1,
): Promise<PostV1> {
  const options = await readOptions();
  const post = mapFloor(floor, tid, id, undefined, forum, context, options.showLevels);
  const finalReplies = repliesCount ?? floor.repliesCount;
  if (finalReplies !== undefined) post.repliesCount = finalReplies;
  const likes = favouritesCount ?? floor.favouritesCount;
  if (likes !== undefined) post.favouritesCount = likes;
  post.actions = readOnlyPostActions(likes, finalReplies);
  if (options.loadOriginalImages && floor.media.some(({ type }) => type === "image" || type === "gif")) {
    const originals = await loadOriginalImages(tid, floor.pid, context).catch(() => []);
    if (originals.length) post.media = mergeAlbum(floor.media, originals);
  }
  return post;
}

async function loadFloors(
  tid: string,
  offset: number,
  context: PluginInvocationContextV1,
  seeLz = false,
): Promise<FloorPage> {
  const path = "/mo/q/pb?kz=" + tid + "&pn=" + offset + (seeLz ? "&see_lz=1" : "");
  if (offset === 0) {
    const html = (await requestSite(path, context, true)).body;
    const floors = await parseFloorsAsync(html);
    if (!floors.length) {
      fail("NotFound", "error.threadUnavailable", "This thread has been deleted, restricted, or is temporarily unavailable");
    }
    const info = asObject(inlineJson(html, /\bpage:\s*(?=\{"req_num":)/));
    const forum = decodeEntities(text(inlineJson(html, /\bforum_name:\s*(?=")/))).trim();
    const thread = asObject(inlineJson(html, /\bthreadInfo:\s*(?=\{)/));
    const opLevel = positiveInt(asObject(thread?.author)?.level_id);
    const opAuthorId = floors.find(({ index }) => index === 1)?.author?.key.id;
    rememberThreadOp(tid, opAuthorId, opLevel ? String(opLevel) : undefined);
    applyThreadOpInfo(tid, floors);
    return {
      floors,
      nextOffset: nextFloorOffset(info, offset),
      pageSize: positiveInt(info?.page_size) ?? 30,
      totalPage: positiveInt(info?.total_page) ?? 1,
      forum,
      repliesCount: numberOrUndefined(thread?.reply_num),
      favouritesCount: agreeCountOf(thread),
    };
  }
  const data = await requestData(path + "&is_ajax=1", context);
  const info = asObject(data.page);
  const floors = await parseFloorsAsync(text(data.html));
  applyThreadOpInfo(tid, floors);
  return {
    floors,
    nextOffset: nextFloorOffset(info, offset),
    pageSize: positiveInt(info?.page_size) ?? 30,
    totalPage: positiveInt(info?.total_page) ?? 1,
    forum: "",
    repliesCount: undefined,
  };
}

async function loadSubfloors(tid: string, parent: string, offset: number, context: PluginInvocationContextV1): Promise<FloorPage> {
  const data = await requestData("/mo/q/flr?kz=" + tid + "&pid=" + parent + "&pnum=" + (offset || 1), context);
  const info = asObject(data.page);
  const current = positiveInt(info?.current_page) ?? 1;
  const total = positiveInt(info?.total_page) ?? 1;
  const floors = await parseFloorsAsync(text(data.floor_html), true);
  applyThreadOpInfo(tid, floors);
  return {
    floors,
    nextOffset: current < total && current + 1 > offset ? current + 1 : undefined,
  };
}

function mergeAlbum(media: MediaV1[], originals: MediaV1[]): MediaV1[] {
  const name = (url: string) => url.split(/[?#]/)[0].split("/").pop()?.toLowerCase();
  const remaining = new Set(originals);
  const photos = media.filter(item => item.type !== "video");
  const matched = new Map<MediaV1, MediaV1>();
  for (const photo of photos) {
    const match = originals.find(item => remaining.has(item) &&
      (name(photo.url) === name(item.url) || (item.previewUrl && name(photo.url) === name(item.previewUrl))));
    if (match) {
      matched.set(photo, match);
      remaining.delete(match);
    }
  }
  // C2: Partial albums must never displace unrelated photos.
  const ordered = [...remaining];
  const complete = photos.length === originals.length;
  const result = media.map(item => {
    if (item.type === "video") return item;
    const original = matched.get(item) ?? (complete ? ordered.shift() : undefined);
    if (!original) return item;
    remaining.delete(original);
    return { ...original, id: item.id, previewUrl: original.previewUrl ?? item.url, description: item.description };
  });
  if (originals.length >= photos.length) {
    for (const photo of remaining) result.push({ ...photo, id: "album-" + result.length });
  }
  return result.slice(0, 100);
}

async function loadOriginalImages(tid: string, pid: string, context: PluginInvocationContextV1): Promise<MediaV1[]> {
  const data = await requestData("/photo/bw/picture/guide?tid=" + tid, context);
  return Object.values(asObject(data.pic_list) ?? {}).flatMap((value) => {
    const picture = asObject(value);
    if (numericId(picture?.post_id) !== pid) return [];
    const image = asObject(picture?.img);
    const original = asObject(image?.original);
    const url = httpsUrl(text(original?.waterurl || original?.url));
    if (!url) return [];
    return [{
      id: pid + "-m" + text(picture?.index),
      type: /\.gif(?:[?#]|$)/i.test(url) ? "gif" as const : "image" as const,
      url,
      previewUrl: httpsUrl(text(asObject(image?.medium)?.url)),
      width: positiveInt(original?.width),
      height: positiveInt(original?.height),
    }];
  });
}

function nextFloorOffset(page: JsonObject | undefined, requested: number): number | undefined {
  const current = positiveInt(page?.current_page) ?? 1;
  const total = positiveInt(page?.total_page) ?? 1;
  const next = current * (positiveInt(page?.page_size) ?? 30);
  return current < total && next > requested ? next : undefined;
}

async function parseFloorsAsync(html: string, nested = false, allowMissingPid = false): Promise<Floor[]> {
  if (typeof flare?.html?.query === "function" && html.trim()) {
    try {
      const selector = nested ? "li.j_list_item_floor" : "li.j_post_list_item";
      const rows = await flare.html.query({
        html,
        baseUrl: TIEBA_ORIGIN,
        selector,
        limit: 200,
        fields: {
          dataInfo: { extract: "attr", name: "data-info" },
          pidAttr: { extract: "attr", name: "pid" },
          tidAttr: { extract: "attr", name: "tid" },
          fnAttr: { extract: "attr", name: "fn" },
          contentHtml: { selector: nested ? "span.floor_content" : "div.content", extract: "html" },
          title: { selector: "div.post_title_embed", extract: "text" },
          time: { selector: "span.list_item_time", extract: "text" },
          level: { selector: "span.level", extract: "text" },
          hasLzIcon: { selector: ".j_floor_lz, .floor_lz_icon", extract: "exists" },
          isBawu: { selector: ".bawu_manager", extract: "exists" },
          userName: { selector: "a.user_name", extract: "text" },
          userNameHtml: { selector: "a.user_name", extract: "html" },
          userImg: { selector: "img.user_img", extract: "attr", name: "src" },
          panelCount: { selector: "div.j_floor_panel", extract: "attr", name: "data-list-count" },
          panelHtml: { selector: "div.j_floor_panel", extract: "html" },
        },
      });
      if (Array.isArray(rows)) {
        const floors: Floor[] = [];
        for (let index = 0; index < rows.length; index += 1) {
          const row = asObject(rows[index]);
          if (!row) continue;
          const info = parseJsonObject(text(row.dataInfo));
          const pid = numericId(info?.pid ?? text(nested ? row.pidAttr : row.tidAttr)) ??
            (nested && allowMissingPid ? "preview-" + index : undefined);
          if (!pid) continue;
          const content = text(row.contentHtml);
          const media = floorMedia(content, pid);
          const userNameText = text(row.userName).trim().replace(/[:：]$/, "");
          const displayNameRichText = richDisplayName(text(row.userNameHtml));
          const portraitFallback = text(info?.portrait).trim() || portraitIdOf(text(row.userImg)) || text(row.userImg).trim();
          const mappedAuthor = mapUser({
            uid: info?.uid ?? info?.user_id,
            name: text(info?.un).trim() || (nested ? userNameText : undefined),
            name_show: text(info?.name_show).trim() || userNameText || undefined,
            portrait: portraitFallback || undefined,
          }) ?? {
            key: key("tieba-user:" + pid),
            handle: "tieba",
            displayName: isTrue(info?.is_annoy) ? "匿名用户" : "贴吧用户",
          };
          const author: ProfileV1 = displayNameRichText
            ? { ...mappedAuthor, displayNameRichText }
            : mappedAuthor;
          const floorNum = positiveInt(info?.floor_num ?? text(row.fnAttr)) ?? 0;
          const levelDigits = /^\d+$/.exec(text(row.level).trim())?.[0];
          const isLz = (!nested && floorNum === 1) || row.hasLzIcon === true;
          const isBawu = row.isBawu === true;
          const repliesCount = nested ? undefined : numberOrUndefined(text(row.panelCount));
          const panelHtml = !nested && repliesCount && repliesCount > 0 ? text(row.panelHtml) : "";
          const subfloorPreviews = panelHtml
            ? (await parseFloorsAsync(panelHtml, true, true)).slice(0, 2)
            : undefined;
          floors.push({
            pid,
            index: floorNum,
            author,
            title: text(row.title).trim(),
            content: displayFloorContent(content),
            time: text(row.time).trim(),
            media,
            repliesCount,
            favouritesCount: agreeCountOf(info),
            level: levelDigits,
            isLz,
            isBawu,
            subfloorPreviews: subfloorPreviews?.length ? subfloorPreviews : undefined,
          });
        }
        return floors;
      }
    } catch {
      // Fallback to local parser when native ksoup extraction is unavailable or rejects.
    }
  }
  return parseFloors(html, nested, allowMissingPid);
}

function parseFloors(html: string, nested = false, allowMissingPid = false): Floor[] {
  const className = nested ? "j_list_item_floor" : "j_post_list_item";
  const starts = [...html.matchAll(/<li\b[^>]*>/gi)].filter((match) =>
    attribute(match[0], "class").split(/\s+/).includes(className));
  const floors: Floor[] = [];
  for (const [index, start] of starts.entries()) {
    const body = html.slice(start.index + start[0].length, starts[index + 1]?.index);
    const info = parseJsonObject(attribute(start[0], "data-info"));
    const pid = numericId(info?.pid ?? attribute(start[0], nested ? "pid" : "tid")) ??
      (nested && allowMissingPid ? "preview-" + index : undefined);
    if (!pid) continue;
    const content = classContent(body, nested ? "span" : "div", nested ? "floor_content" : "content");
    const headerHtml = nested
      ? body.split(/<span\b[^>]*class=["'][^"']*\bfloor_content\b/i)[0]
      : body.split(/<div\b[^>]*class=["'][^"']*\bcontent\b/i)[0];
    const media = floorMedia(content, pid);
    const userNameHtml = classContent(headerHtml, "a", "user_name");
    const userNameText = stripTags(userNameHtml).trim().replace(/[:：]$/, "");
    const displayNameRichText = richDisplayName(userNameHtml);
    const userImgTag = classTag(headerHtml, "img", "user_img")?.[0] ?? "";
    const userImgSrc = attribute(userImgTag, "src");
    const portraitFallback = text(info?.portrait).trim() || portraitIdOf(userImgSrc) || userImgSrc;
    const mappedAuthor = mapUser({
      uid: info?.uid ?? info?.user_id,
      name: text(info?.un).trim() || (nested ? userNameText : undefined),
      name_show: text(info?.name_show).trim() || userNameText || undefined,
      portrait: portraitFallback || undefined,
    }) ?? {
      key: key("tieba-user:" + pid),
      handle: "tieba",
      displayName: isTrue(info?.is_annoy) ? "匿名用户" : "贴吧用户",
    };
    const author: ProfileV1 = displayNameRichText
      ? { ...mappedAuthor, displayNameRichText }
      : mappedAuthor;
    const floorNum = positiveInt(info?.floor_num ?? attribute(start[0], "fn")) ?? 0;
    const levelMatch = /<span\b[^>]*class=["'][^"']*\blevel\b[^"']*["'][^>]*>\s*(\d+)\s*<\/span>/i.exec(headerHtml);
    const isLz = (!nested && floorNum === 1) || /\b(?:j_floor_lz|floor_lz_icon)\b/i.test(headerHtml);
    const isBawu = /\bbawu_manager\b/i.test(headerHtml);
    const panelTag = nested ? "" : classTag(body, "div", "j_floor_panel")?.[0] ?? "";
    const repliesCount = nested ? undefined : numberOrUndefined(attribute(panelTag, "data-list-count"));
    const panelHtml = !nested && repliesCount && repliesCount > 0 ? classContent(body, "div", "j_floor_panel") : "";
    const subfloorPreviews = panelHtml ? parseFloors(panelHtml, true, true).slice(0, 2) : undefined;
    floors.push({
      pid,
      index: floorNum,
      author,
      title: stripTags(classContent(body, "div", "post_title_embed")).trim(),
      content: displayFloorContent(content),
      time: stripTags(classContent(body, "span", "list_item_time")).trim(),
      media,
      repliesCount,
      favouritesCount: agreeCountOf(info),
      level: levelMatch?.[1],
      isLz,
      isBawu,
      subfloorPreviews: subfloorPreviews?.length ? subfloorPreviews : undefined,
    });
  }
  return floors;
}

function floorItem(
  floor: Floor,
  tid: string,
  id: string,
  context: PluginInvocationContextV1,
  options: PluginOptions,
): TimelineItemV1 {
  const post = { ...mapFloor(floor, tid, id, undefined, undefined, context, options.showLevels), replyTo: undefined };
  const count = floor.repliesCount;
  if (!post.target || !count) return { type: "post", post };

  const chinese = isChineseLocale(context);
  const previewItems: PostV1[] = (options.showSubfloorPreviews ? floor.subfloorPreviews ?? [] : []).filter(sub => !blockedUser(sub.author, options)).slice(0, 2).map((sub, idx) => {
    const fallbackName = chinese ? "贴吧用户" : "Tieba user";
    const author = sub.author ?? {
      key: key("subfloor-author:" + id + ":" + idx),
      handle: "tieba",
      displayName: fallbackName,
    };
    const subtitle = [
      sub.isLz ? (chinese ? "楼主" : "OP") : "",
      sub.isBawu ? (chinese ? "吧务" : "Mod") : "",
    ].filter(Boolean).join(" · ");
    return {
      key: key("subfloor-preview:" + id + ":" + sub.pid + ":" + idx),
      author,
      authorSubtitle: subtitle,
      createdAt: parseTiebaTime(sub.time) ?? post.createdAt,
      content: { format: "html", value: sub.content.trim() || " " },
      media: sub.media.length ? sub.media : undefined,
      detailType: "post",
      target: post.target,
      sourceLanguages: LANGUAGE,
    } as PostV1;
  });
  const presentation: PostPresentationWithReplyPreview = {
    replyPreview: {
      items: previewItems,
      target: post.target,
      totalCount: Math.max(count, previewItems.length),
    },
  };
  return {
    type: "post",
    post,
    presentation,
  } as TimelineItemV1;
}

function mapFloor(
  floor: Floor,
  tid: string,
  id: string,
  parent?: ParentFloor,
  forum?: string,
  context?: PluginInvocationContextV1,
  showLevels = true,
): PostV1 {
  const thread = !postRef(id)?.pid;
  const chinese = isChineseLocale(context);
  const title = thread && floor.title ? "<b>" + replaceTiebaEmojiShortcodes(escapeHtml(floor.title)) + "</b><br>" : "";
  const authorSubtitle = [
    thread && forum ? forum + "吧" : "",
    !parent && floor.index > 1 ? (chinese ? floor.index + "楼" : "#" + floor.index) : "",
    floor.isLz ? (chinese ? "楼主" : "OP") : "",
    floor.isBawu ? (chinese ? "吧务" : "Mod") : "",
    showLevels && floor.level ? "Lv." + floor.level : "",
  ].filter(Boolean).join(" · ");
  const hasThread = !thread && !parent && !id.startsWith("replies:") && floor.repliesCount;
  const target: NavigationTargetV1 | undefined = hasThread
    ? { type: "post", key: key("replies:" + id) }
    : undefined;
  const html = (title + floor.content).trim() || " ";
  return {
    key: key(id),
    author: floor.author,
    authorSubtitle,
    createdAt: parseTiebaTime(floor.time) ?? postTime(),
    content: { format: "html", value: html },
    media: floor.media,
    detailType: "post",
    target,
    url: thread ? threadUrl(tid) : threadUrl(tid) + "?pid=" + (parent?.pid ?? floor.pid) + "#" + floor.pid,
    replyTo: thread ? undefined : key(parent?.key ?? tid),
    repliesCount: floor.repliesCount,
    favouritesCount: floor.favouritesCount,
    actions: readOnlyPostActions(floor.favouritesCount, floor.repliesCount),
    sourceLanguages: LANGUAGE,
  } as PostV1;
}

function isTiebaInlineEmoji(tag: string, url: string): boolean {
  return /\/tb\/(?:editor|cms\/nickemoji)\//i.test(url) ||
    /(?:^|[\s_-])(?:BDE_Smiley|nicknameEmoji|j_emotion|pb_emoticon|emoticon|emoji)(?:$|[\s_-])/i.test(attribute(tag, "class"));
}

function formatThreadSummary(excerpt: unknown): { plain: string; html: string } {
  const rawString = text(excerpt);
  if (rawString) {
    const plain = decodeEntities(rawString).trim();
    if (!plain) return { plain: "", html: "" };
    return {
      plain,
      html: replaceTiebaEmojiShortcodes(escapeHtml(plain).replace(/\n/g, "<br>")),
    };
  }
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  for (const entry of asArray(excerpt)) {
    const part = asObject(entry);
    if (!part) continue;
    const partType = text(part.type);
    const partText = decodeEntities(text(part.text));
    if (partType === "2") {
      const name = decodeEntities(text(part.c)).trim() || tiebaEmojiNameById(partText) || "";
      const url = tiebaEmojiUrlById(partText) ?? (name ? tiebaEmojiUrlByName(name) : undefined);
      const label = name ? "#(" + name + ")" : "";
      if (label) plainParts.push(label);
      if (url) {
        htmlParts.push('<emoji target="' + escapeHtml(url) + '" alt="' + escapeHtml(label) + '" />');
      } else if (label) {
        htmlParts.push(escapeHtml(label));
      }
      continue;
    }
    if (!partText) continue;
    plainParts.push(partText);
    htmlParts.push(replaceTiebaEmojiShortcodes(escapeHtml(partText).replace(/\n/g, "<br>")));
  }
  return {
    plain: plainParts.join("").trim(),
    html: htmlParts.join("").trim(),
  };
}

function richDisplayName(rawHtml: string): RichTextV1 | undefined {
  if (!rawHtml || !/<img\b/i.test(rawHtml) || !/\/tb\/cms\/nickemoji\/|\bnicknameEmoji\b/i.test(rawHtml)) {
    return undefined;
  }
  let output = "";
  let index = 0;
  let hasEmoji = false;
  for (const match of rawHtml.matchAll(/<[^>]*>/g)) {
    const start = match.index ?? 0;
    if (start > index) {
      output += escapeHtml(decodeEntities(rawHtml.slice(index, start)));
    }
    const tag = match[0];
    if (/^<img\b/i.test(tag)) {
      const src = httpsUrl(attribute(tag, "data-original") || attribute(tag, "data-src") || attribute(tag, "src"));
      if (src && isTiebaInlineEmoji(tag, src)) {
        const alt = attribute(tag, "alt").trim();
        output += '<emoji target="' + escapeHtml(src) + '" alt="' + escapeHtml(alt) + '" />';
        hasEmoji = true;
      }
    }
    index = start + tag.length;
  }
  if (index < rawHtml.length) {
    output += escapeHtml(decodeEntities(rawHtml.slice(index)));
  }
  const value = output.replace(/\s+/g, " ").trim().replace(/[:：]$/, "").trim();
  if (!hasEmoji || !value || value.length > 8192) return undefined;
  return { format: "html", value };
}

function floorMedia(html: string, pid: string): MediaV1[] {
  const items: MediaV1[] = [];
  const signedVideo = classTag(html, "span", "net_search_url");
  const videoUrl = httpsUrl(attribute(signedVideo?.[0] ?? "", "data-vhsrc"));
  if (videoUrl) {
    const preview = /<a\b[^>]*\bdata-vhsrc=[^>]*>[\s\S]*?<\/a>/i.exec(html);
    const poster = preview?.[0].match(/<img\b[^>]*>/i)?.[0] ?? "";
    items.push({ id: pid + "-video", type: "video", url: videoUrl, previewUrl: httpsUrl(attribute(poster, "src")) });
    if (preview) html = html.replace(preview[0], "");
  }
  for (const match of html.matchAll(/<(?:img|div|video|source)\b[^>]*>/gi)) {
    const tag = match[0];
    const embedded = attribute(tag, "data-url");
    const url = httpsUrl(attribute(tag, "data-original") || embedded || attribute(tag, "src"));
    if (!url || isTiebaInlineEmoji(tag, url) || items.some((item) => item.url === url)) continue;
    const isVideo = /^<(?:video|source)\b/i.test(tag);
    items.push({
      id: pid + "-m" + items.length,
      type: isVideo ? "video" : /\.gif(?:[?#]|$)/i.test(url) ? "gif" : "image",
      url,
      previewUrl: isVideo ? httpsUrl(attribute(tag, "poster")) : undefined,
      description: attribute(tag, "alt") || undefined,
      width: positiveInt(attribute(tag, "width")),
      height: positiveInt(attribute(tag, "height")),
    });
    if (items.length === 100) break;
  }
  return items;
}

function sanitizeTiebaHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const resolved = trimmed.startsWith("/") && !trimmed.startsWith("//")
    ? TIEBA_ORIGIN + trimmed
    : trimmed;
  return httpsUrl(resolved.replace(/ /g, "%20"));
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "\u2070", "1": "\u00b9", "2": "\u00b2", "3": "\u00b3", "4": "\u2074",
  "5": "\u2075", "6": "\u2076", "7": "\u2077", "8": "\u2078", "9": "\u2079",
  "+": "\u207a", "-": "\u207b", "(": "\u207d", ")": "\u207e",
};
const SUBSCRIPT_MAP: Record<string, string> = {
  "0": "\u2080", "1": "\u2081", "2": "\u2082", "3": "\u2083", "4": "\u2084",
  "5": "\u2085", "6": "\u2086", "7": "\u2087", "8": "\u2088", "9": "\u2089",
  "+": "\u208a", "-": "\u208b", "(": "\u208d", ")": "\u208e",
};

function mapUnicodeScript(raw: string, table: Record<string, string>): string | undefined {
  const value = decodeEntities(raw).trim();
  if (!value) return undefined;
  let result = "";
  for (const ch of value) {
    const mapped = table[ch];
    if (!mapped) return undefined;
    result += mapped;
  }
  return result;
}

function formatCodeBlock(innerHtml: string): string {
  const plain = decodeEntities(
    innerHtml
      .replace(/<br\s*\/?\s*>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/\r\n?/g, "\n")
    .replace(/^\n/, "")
    .replace(/\n$/, "");
  if (!plain.trim()) return "";
  const formatted = plain
    .split("\n")
    .map((line) => escapeHtml(line.replace(/\t/g, "  ")).replace(/^ +/, (spaces) => "&nbsp;".repeat(spaces.length)))
    .join("<br/>");
  return "<blockquote><code>" + formatted + "</code></blockquote>";
}

function convertOrderedLists(html: string): string {
  const innerOl = /<ol\b([^>]*)>((?:(?!<ol\b|<\/ol>)[\s\S])*)<\/ol>/gi;
  let current = html;
  for (let pass = 0; pass < 16; pass += 1) {
    let changed = false;
    current = current.replace(innerOl, (_match, attrs: string, body: string) => {
      changed = true;
      const startAttr = Number.parseInt(attribute(attrs, "start"), 10);
      let index = Number.isInteger(startAttr) && startAttr > 0 ? startAttr : 1;
      const items: string[] = [];
      for (const itemMatch of body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const content = itemMatch[1].trim().replace(/^<p\b[^>]*>([\s\S]*?)<\/p>$/i, "$1").trim();
        if (!content) continue;
        items.push("<p>" + index + ". " + content + "</p>");
        index += 1;
      }
      return items.join("");
    });
    if (!changed) break;
  }
  return current;
}

function convertTables(html: string): string {
  return html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_match, tableBody: string) => {
    const rows: string[] = [];
    for (const rowMatch of tableBody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: { header: boolean; content: string }[] = [];
      for (const cellMatch of rowMatch[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        const content = cellMatch[2]
          .replace(/<\/(?:p|div)>/gi, " ")
          .replace(/<(?:p|div)\b[^>]*>/gi, "")
          .replace(/\s+/g, " ")
          .trim();
        cells.push({ header: cellMatch[1].toLowerCase() === "th", content });
      }
      if (!cells.length || cells.every((cell) => !cell.content)) continue;
      const line = cells.map((cell) => cell.content || "-").join(" | ");
      rows.push(cells.every((cell) => cell.header) ? "<p><b>" + line + "</b></p>" : "<p>" + line + "</p>");
    }
    return rows.length ? "<blockquote>" + rows.join("") + "</blockquote>" : "";
  });
}

function displayFloorContent(html: string): string {
  // Render regular photos in Flare's native media gallery. Keep small inline emoji in the text.
  let output = html
    .replace(/<(script|style|video|noscript|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*\bdata-vhsrc=[^>]*>[\s\S]*?<\/a>/gi, "")
    .replace(/<div\b[^>]*class=["'][^"']*\bj_videoFootDownBtn\b[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<div\b[^>]*class=["'][^"']*\bpb_less_imgs\b[^"']*["'][^>]*>[\s\S]*$/i, "")
    .replace(/<div\b[^>]*class=["'][^"']*\b(?:j_media_thumb_holder|img_placeholder)\b[^"']*["'][^>]*>\s*<\/div>/gi, "")
    .replace(/<span\b[^>]*class=["'][^"']*\bpbimgwapper\b[^"']*["'][^>]*>\s*<\/span>/gi, "");

  const protectedBlocks: string[] = [];
  output = output.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_match, inner: string) => {
    const formatted = formatCodeBlock(inner);
    if (!formatted) return "";
    const token = "\u0000TIEBA_PROTECTED_" + protectedBlocks.length + "\u0000";
    protectedBlocks.push(formatted);
    return token;
  });

  output = output
    .replace(/<div\b[^>]*class=["'][^"']*\bquote\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi, "<blockquote>$1</blockquote>")
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_match, inner: string) => {
      if (!/<[^>]*>/.test(inner)) {
        const unicode = mapUnicodeScript(inner, SUPERSCRIPT_MAP);
        if (unicode) return unicode;
      }
      const trimmed = inner.trim();
      return trimmed ? "<small>" + trimmed + "</small>" : "";
    })
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, (_match, inner: string) => {
      if (!/<[^>]*>/.test(inner)) {
        const unicode = mapUnicodeScript(inner, SUBSCRIPT_MAP);
        if (unicode) return unicode;
      }
      const trimmed = inner.trim();
      return trimmed ? "<small>" + trimmed + "</small>" : "";
    });

  output = convertOrderedLists(output);
  output = convertTables(output);
  output = output
    .replace(/<hr\b[^>]*\/?>/gi, "<center><small>———</small></center>")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = httpsUrl(attribute(tag, "data-original") || attribute(tag, "data-src") || attribute(tag, "src"));
      if (!src || !isTiebaInlineEmoji(tag, src)) return "";
      const rawAlt = attribute(tag, "alt").trim();
      const inferred = !rawAlt ? tiebaEmojiNameByUrl(src) : undefined;
      const alt = rawAlt || (inferred ? "#(" + inferred + ")" : "");
      const target = upgradeTiebaEmojiUrl(src);
      return '<emoji target="' + escapeHtml(target) + '" alt="' + escapeHtml(alt) + '" />';
    })
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/<a\b[^>]*>/gi, (tag) => {
      const safe = sanitizeTiebaHref(attribute(tag, "href"));
      const stripped = tag.replace(/\s+href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
      if (!safe) return stripped;
      return stripped.replace(/>$/, ' href="' + escapeHtml(safe) + '">');
    });

  output = replaceTiebaEmojiShortcodes(output)
    .replace(/(?:<br\s*\/?\s*>\s*){3,}/gi, "<br/><br/>")
    .replace(/^(?:\s|<br\s*\/?\s*>)+|(?:\s|<br\s*\/?\s*>)+$/gi, "")
    .trim();

  for (let index = 0; index < protectedBlocks.length; index += 1) {
    output = output.replace("\u0000TIEBA_PROTECTED_" + index + "\u0000", () => protectedBlocks[index]);
  }
  return output;
}

function classTag(html: string, tag: string, name: string) {
  return [...html.matchAll(new RegExp("<" + tag + "\\b[^>]*>", "gi"))].find((match) =>
    attribute(match[0], "class").split(/\s+/).includes(name));
}

function classContent(html: string, tag: string, name: string): string {
  const start = classTag(html, tag, name);
  if (!start) return "";
  const offset = start.index + start[0].length;
  const tags = new RegExp("<(/?)" + tag + "\\b[^>]*>", "gi");
  tags.lastIndex = offset;
  let depth = 1;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(offset, match.index);
  }
  return "";
}

function attribute(tag: string, name: string): string {
  const value = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i").exec(tag);
  return value ? decodeEntities(value[1] ?? value[2] ?? value[3]) : "";
}

function inlineJson(html: string, marker: RegExp): unknown {
  const match = marker.exec(html);
  if (!match) return undefined;
  const start = match.index + match[0].length;
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|[\[\]{}]/g;
  tokens.lastIndex = start;
  let depth = 0;
  for (let token = tokens.exec(html); token; token = tokens.exec(html)) {
    if (token[0] === "{" || token[0] === "[") depth++;
    if (token[0] === "}" || token[0] === "]") depth--;
    if (depth === 0) {
      try { return JSON.parse(html.slice(start, tokens.lastIndex)); }
      catch { return undefined; }
    }
  }
  return undefined;
}

function pagePosition(page: PageRequestV1, first = 1): { batch: number; skip: number } {
  if (page.direction === "refresh") return { batch: first, skip: 0 };
  const match = /^(\d+)(?::(\d+))?$/.exec(page.cursor ?? "");
  const batch = Number(match?.[1]);
  const skip = Number(match?.[2] ?? 0);
  if (page.direction !== "older" || !Number.isSafeInteger(batch) || !Number.isSafeInteger(skip)) {
    fail("Validation", "error.pageCursorInvalid", "Invalid pagination cursor. Please refresh and try again.");
  }
  return { batch, skip };
}

function pageRows<T>(
  rows: T[],
  page: PageRequestV1,
  position = pagePosition(page),
  hasMore = false,
  nextBatch = position.batch + 1,
): PageV1<T> {
  const limit = Math.max(0, page.limit);
  const items = rows.slice(position.skip, position.skip + limit);
  const end = position.skip + items.length;
  const olderCursor = end < rows.length
    ? position.batch + ":" + end
    : hasMore ? String(nextBatch) : undefined;
  return { items, olderCursor, endReached: olderCursor === undefined };
}

type ParentFloor = { pid: string; key: string; offset: number };

function postRef(id: string): { tid: string; pid?: string; offset?: number; parent?: ParentFloor; seeLz?: boolean } | undefined {
  const thread = /^(?:t|feed:|forum:)?(\d+)$/.exec(id);
  if (thread) return { tid: thread[1] };
  const reply = /^(?:replies:)?p(\d+)_(\d+)(?:_(\d+)(?:_(\d+)_(\d+))?)?(_lz)?$/.exec(id);
  if (!reply) return undefined;
  const [, tid, pid, offset, parent, parentOffset, lz] = reply;
  const parentPage = Number(parentOffset);
  return {
    tid,
    pid,
    offset: numberOrUndefined(offset),
    parent: parent ? { pid: parent, offset: parentPage, key: replyKey(tid, parent, parentPage, undefined, Boolean(lz)) } : undefined,
    seeLz: Boolean(lz),
  };
}

function replyKey(tid: string, pid: string, offset: number, parent?: ParentFloor, seeLz = false): string {
  return "p" + tid + "_" + pid + "_" + offset +
    (parent ? "_" + parent.pid + "_" + parent.offset : "") +
    (seeLz && !parent ? "_lz" : "");
}

function key(id: string): EntityKeyV1 {
  return { id, host: TIEBA_HOST };
}

function threadUrl(tid: string): string {
  return TIEBA_ORIGIN + "/p/" + tid;
}

function httpsUrl(value: string): string | undefined {
  const url = decodeEntities(value).trim()
    .replace(/^\/\//, "https://")
    .replace(/^http:\/\//i, "https://")
    .replace(/^https:\/\/[a-z0-9-]+\.hiphotos\.baidu\.com\//i, "https://imgsrc.baidu.com/")
    .replace(/^https:\/\/tb\.himg\.baidu\.com\//i, "https://himg.bdimg.com/");
  if (/^https:\/\/[^/?#]*@/i.test(url)) return undefined;
  return /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?(?:[/?#]|$)/i.test(url) && !/[\s<>"']/.test(url)
    ? url
    : undefined;
}

function avatarUrl(portrait: string): string | undefined {
  return httpsUrl(portrait) ?? (/^[\w.-]+(?:\?t=\d+)?$/.test(portrait) ? "https://himg.bdimg.com/sys/portrait/item/" + portrait : undefined);
}

async function requestSite(path: string, context: PluginInvocationContextV1, html = false): Promise<HttpResponseV1> {
  const url = context.origin + path;
  const response = await hostRequest(url, await readSession(context), html);
  await syncResponseCookies(response.headers, context);
  requireStatus(response, context, url);
  if (await isBaiduSecurityChallenge(response.body)) {
    throwSecurityChallenge(response, context, url);
  }
  return response;
}

async function requestData(path: string, context: PluginInvocationContextV1): Promise<JsonObject> {
  const response = await requestSite(path, context);
  const root = parseJsonObject(response.body);
  if (!root) fail("InvalidResponse", "error.pageUnreadable", "Tieba returned an unreadable page");
  const code = root.no ?? root.errno;
  if (code !== undefined && Number(code) !== 0) {
    const message = text(root.error || root.errmsg);
    if (/not logined|未登录|没有登录|请登录/i.test(message)) {
      fail("AuthenticationRequired", "error.loginRequired", "Please sign in to Tieba and try again");
    }
    failRemoteMessage("Remote", message, "error.apiUnavailable", "Tieba API is temporarily unavailable");
  }
  const data = asObject(root.data);
  if (!data) fail("InvalidResponse", "error.incompleteData", "Tieba returned incomplete data");
  return data;
}

function sanitizeUserAgent(value: string | undefined): string | undefined {
  const clean = (value ?? "").trim();
  if (!clean || clean.length > 1024 || /[\u0000-\u001f\u007f]/.test(clean)) return undefined;
  return clean;
}

function parseStoredCookies(value: unknown): TiebaCookie[] {
  return asArray(value).flatMap((entry) => {
    const cookie = asObject(entry);
    const name = text(cookie?.name);
    const cookieVal = text(cookie?.value);
    return name && cookieVal ? [{ name, value: cookieVal }] : [];
  });
}

function parseSetCookieHeaders(headers: Record<string, string[]>): TiebaCookie[] {
  const updates: TiebaCookie[] = [];
  for (const [headerName, values] of Object.entries(headers)) {
    if (headerName.toLowerCase() !== "set-cookie") continue;
    for (const raw of values) {
      const pair = raw.split(";", 1)[0];
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!SESSION_COOKIE_NAMES.has(name) || !value) continue;
      updates.push({ name, value });
    }
  }
  return updates;
}

function mergeCookieUpdates(existing: TiebaCookie[], updates: TiebaCookie[]): TiebaCookie[] {
  if (!updates.length) return existing;
  const map = new Map<string, string>();
  for (const cookie of existing) map.set(cookie.name, cookie.value);
  for (const cookie of updates) map.set(cookie.name, cookie.value);
  return [...map.entries()].map(([name, value]) => ({ name, value }));
}

async function readCredentialSnapshot(): Promise<{ value: JsonValue; revision?: string }> {
  try {
    const snapshot = await flare.credential.read({ withRevision: true });
    if (snapshot && typeof snapshot === "object" && "value" in snapshot && typeof snapshot.revision === "string") {
      return snapshot;
    }
    return { value: snapshot as unknown as JsonValue };
  } catch {
    return { value: await flare.credential.read() };
  }
}

async function syncResponseCookies(
  headers: Record<string, string[]>,
  context: PluginInvocationContextV1,
): Promise<void> {
  if (context.scope !== "account" || !context.credentialAvailable) return;
  const updates = parseSetCookieHeaders(headers);
  if (!updates.length) return;
  try {
    const snapshot = await readCredentialSnapshot();
    const stored = asObject(snapshot.value);
    if (!stored) return;
    const existing = parseStoredCookies(stored.cookies);
    const existingMap = new Map(existing.map((c) => [c.name, c.value]));
    const changed = updates.some((u) => existingMap.get(u.name) !== u.value);
    if (!changed) return;
    const next: JsonValue = {
      ...stored,
      cookies: mergeCookieUpdates(existing, updates),
    } as JsonValue;
    if (snapshot.revision) {
      await flare.credential.replace(next, { expectedRevision: snapshot.revision });
    } else {
      await flare.credential.replace(next);
    }
  } catch {
    // Best-effort cookie sync should never fail a completed read.
  }
}

async function readSession(context: PluginInvocationContextV1): Promise<TiebaSession> {
  if (context.scope !== "account" || !context.credentialAvailable) return { cookies: [] };
  const credential = asObject(await flare.credential.read());
  return {
    cookies: parseStoredCookies(credential?.cookies),
    userAgent: sanitizeUserAgent(text(credential?.userAgent)),
  };
}

async function readOptions(): Promise<PluginOptions> {
  if (typeof flare?.storage?.open !== "function") return DEFAULT_OPTIONS;
  try {
    const snapshot = await flare.storage.open("options").read();
    const values = asObject(snapshot?.values) ?? {};
    const blockedKeywords = splitBlockList(values.blockedKeywords);
    return {
      hidePinned: values.hidePinned === true,
      showLevels: values.showLevels !== false,
      showSignatures: values.showSignatures !== false,
      blockedForums: splitBlockList(values.blockedForums),
      blockedUsers: splitBlockList(values.blockedUsers),
      forumSort: values.forumSort === "new" || values.forumSort === "featured" ? values.forumSort : "reply",
      hideAds: typeof values.hideAds === "boolean" ? values.hideAds : DEFAULT_OPTIONS.hideAds,
      defaultThreadOrder: values.defaultThreadOrder === "desc" ? "desc" : "asc",
      loadOriginalImages: typeof values.loadOriginalImages === "boolean"
        ? values.loadOriginalImages
        : DEFAULT_OPTIONS.loadOriginalImages,
      showSubfloorPreviews: typeof values.showSubfloorPreviews === "boolean"
        ? values.showSubfloorPreviews
        : DEFAULT_OPTIONS.showSubfloorPreviews,
      blockedKeywords,
    };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

function splitBlockList(raw: unknown): string[] {
  return text(raw).split(/[\r\n,，]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
}

function blockedUser(author: ProfileV1 | undefined, options: PluginOptions): boolean {
  return Boolean(author && [author.key.id, author.handle, author.displayName].some(
    value => value && options.blockedUsers.includes(value.toLowerCase()),
  ));
}

function matchesBlockedKeyword(source: string, keywords: string[]): boolean {
  if (!keywords.length) return false;
  const lowered = source.toLowerCase();
  return keywords.some((keyword) => lowered.includes(keyword));
}

async function isBaiduSecurityChallenge(body: string): Promise<boolean> {
  if (!body || !body.includes("<")) return false;
  if (/百度安全验证|wappass\.baidu\.com\/static\/captcha|seccaptcha/i.test(body)) {
    return true;
  }
  if (typeof flare?.html?.extract === "function" && /<title\b/i.test(body)) {
    try {
      const extracted = await flare.html.extract({
        html: body.slice(0, 8192),
        spec: { title: { selector: "title", extract: "text" } },
      });
      if (/安全验证|captcha/i.test(text(extracted?.title))) return true;
    } catch {
      // Ignore native HTML extract errors during challenge sniffing.
    }
  }
  return false;
}

function approvedChallengeUrl(raw: string | undefined, origin: string): string {
  const trimmed = (raw ?? "").trim().split("#")[0];
  if (
    trimmed &&
    !/[\s\u0000-\u001f\u007f]/.test(trimmed) &&
    (trimmed === origin ||
      trimmed.startsWith(origin + "/") ||
      trimmed === WAPPASS_ORIGIN ||
      trimmed.startsWith(WAPPASS_ORIGIN + "/"))
  ) {
    return trimmed;
  }
  return origin + ACCOUNT_PATH;
}

function throwSecurityChallenge(
  response: HttpResponseV1,
  context?: PluginInvocationContextV1,
  requestUrl?: string,
): never {
  if (context?.scope === "account") {
    const challengeUrl = approvedChallengeUrl(response.redirectUrl || response.url || requestUrl, context.origin);
    throw flare.error({
      code: "ChallengeRequired",
      message: { key: "error.challengeRequired", fallback: "Complete Baidu security verification to continue reading Tieba" },
      challenge: { url: challengeUrl },
    });
  }
  fail("Remote", "error.securityVerification", "Request blocked by Baidu security verification. Please try again later.");
}

async function hostRequest(url: string, session: TiebaSession, html = false,
  options?: Pick<HttpRequestV1, "method" | "headers" | "body">): Promise<HttpResponseV1> {
  try {
    return await flare.http.request({
      ...options,
      url,
      cookies: session.cookies,
      headers: {
        ...JSON_HEADERS,
        "User-Agent": session.userAgent || DEFAULT_USER_AGENT,
        ...(html ? { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } : {}),
        ...options?.headers,
      },
    });
  } catch (error) {
    if (asObject(error)?.code === "host.unavailable") {
      fail("Network", "error.networkUnavailable", "Temporarily unable to connect to Tieba");
    }
    throw error;
  }
}

function retryAfterSecondsFromHeaders(headers: Record<string, string[] | string>): number | undefined {
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after");
  const value = entry?.[1];
  const raw = (Array.isArray(value) ? value[0] : value)?.trim();
  if (!raw) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Math.ceil(Number(raw));
    return seconds > 0 ? Math.min(seconds, 3600) : undefined;
  }
  const targetMs = Date.parse(raw);
  if (!Number.isFinite(targetMs)) return undefined;
  const delta = Math.ceil((targetMs - Date.now()) / 1000);
  return delta > 0 ? Math.min(delta, 3600) : undefined;
}

function requireStatus(response: HttpResponseV1, context?: PluginInvocationContextV1, requestUrl?: string) {
  if (response.status === 401) {
    fail("AuthenticationRequired", "error.reloginRequired", "Please sign in to Tieba again");
  }
  if (response.status === 403) {
    throwSecurityChallenge(response, context, requestUrl);
  }
  if (response.status === 404) {
    fail("NotFound", "error.pageNotFound", "Tieba page not found");
  }
  if (response.status === 429) {
    const retryAfterSeconds = retryAfterSecondsFromHeaders(response.headers);
    throw flare.error({
      code: "RateLimited",
      message: { key: "error.rateLimited", fallback: "Too many requests to Tieba. Please try again later." },
      retryAfterSeconds,
    });
  }
  if (response.status < 200 || response.status >= 300) {
    fail("Remote", "error.serverUnavailable", "Tieba is temporarily unable to return data");
  }
}

function parseJsonObject(body: string): JsonObject | undefined {
  try { return asObject(JSON.parse(body)); }
  catch { return undefined; }
}

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" ? String(value) : "";
}

function numericId(value: unknown): string | undefined {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return undefined;
  const id = text(value);
  return /^\d+$/.test(id) ? id : undefined;
}

function positiveInt(value: unknown): number | undefined {
  const number = numberOrUndefined(value);
  return number && number > 0 ? number : undefined;
}

function isTrue(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function isChineseLocale(context?: PluginInvocationContextV1): boolean {
  return context?.locale ? context.locale.toLowerCase().startsWith("zh") : true;
}

function postTime(value?: unknown): string {
  return isoFromEpoch(value) ?? "-100001-12-31T23:59:59.999999999Z";
}
function numberOrUndefined(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
}

function isoFromEpoch(value: unknown): string | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  const date = new Date(parsed > 1e12 ? parsed : parsed * 1000);
  return parsed > 0 && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function parseTiebaTime(value: string, nowMs = Date.now()): string | undefined {
  const source = value.trim();
  if (!source) return undefined;
  if (source === "刚刚") return new Date(nowMs).toISOString();
  let match = /^(\d+)\s*秒前$/.exec(source);
  if (match) return new Date(nowMs - Number(match[1]) * 1000).toISOString();
  match = /^(\d+)\s*分钟前$/.exec(source);
  if (match) return new Date(nowMs - Number(match[1]) * 60 * 1000).toISOString();
  match = /^(\d+)\s*小时前$/.exec(source);
  if (match) return new Date(nowMs - Number(match[1]) * 3600 * 1000).toISOString();
  match = /^(\d+)\s*天前$/.exec(source);
  if (match) return new Date(nowMs - Number(match[1]) * 86400 * 1000).toISOString();

  const shanghaiNow = new Date(nowMs + 8 * 60 * 60 * 1000);
  const year = shanghaiNow.getUTCFullYear();
  const month = shanghaiNow.getUTCMonth() + 1;
  const day = shanghaiNow.getUTCDate();
  match = /^今天\s*(\d{1,2}):(\d{2})$/.exec(source);
  if (match) {
    return isoShanghai(year, month, day, Number(match[1]), Number(match[2]));
  }
  match = /^(昨天|前天)\s*(\d{1,2}):(\d{2})$/.exec(source);
  if (match) {
    const previous = new Date(Date.UTC(year, month - 1, day));
    previous.setUTCDate(previous.getUTCDate() - (match[1] === "前天" ? 2 : 1));
    return isoShanghai(
      previous.getUTCFullYear(),
      previous.getUTCMonth() + 1,
      previous.getUTCDate(),
      Number(match[2]),
      Number(match[3]),
    );
  }
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(source);
  if (match) {
    return isoShanghai(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4] ?? 0),
      Number(match[5] ?? 0),
    );
  }
  match = /^(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(source);
  if (match) {
    const m = Number(match[1]);
    const d = Number(match[2]);
    const h = Number(match[3] ?? 0);
    const min = Number(match[4] ?? 0);
    let candidate = isoShanghai(year, m, d, h, min);
    const parsedMs = candidate ? Date.parse(candidate) : NaN;
    if (Number.isFinite(parsedMs) && parsedMs - nowMs > 86400 * 1000) {
      candidate = isoShanghai(year - 1, m, d, h, min);
    }
    return candidate;
  }
  return undefined;
}

function isoShanghai(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return undefined;
  }
  return (
    String(year) +
    "-" +
    pad2(month) +
    "-" +
    pad2(day) +
    "T" +
    pad2(hour) +
    ":" +
    pad2(minute) +
    ":00+08:00"
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|quot|apos|amp|lt|gt|nbsp|mdash|ndash|hellip|ldquo|rdquo|lsquo|rsquo|middot);/g,
    (entity, token: string) => {
      if (token[0] === "#") {
        const code = token[1] === "x" || token[1] === "X"
          ? parseInt(token.slice(2), 16)
          : parseInt(token.slice(1), 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return entity;
        }
        return String.fromCodePoint(code);
      }
      switch (token) {
        case "quot": return '"';
        case "apos": return "'";
        case "amp": return "&";
        case "lt": return "<";
        case "gt": return ">";
        case "nbsp": return " ";
        case "mdash": return "—";
        case "ndash": return "–";
        case "hellip": return "…";
        case "ldquo": return "“";
        case "rdquo": return "”";
        case "lsquo": return "‘";
        case "rsquo": return "’";
        case "middot": return "·";
        default: return entity;
      }
    },
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripTags(value: string): string {
  return decodeEntities(
    value
      .replace(/<emoji\b[^>]*>/gi, (tag) => attribute(tag, "alt"))
      .replace(/<[^>]*>/g, ""),
  );
}

function fail(
  code: PluginErrorCodeV1,
  key: string,
  fallback: string,
  args?: Record<string, string>,
): never {
  throw flare.error({ code, message: args ? { key, fallback, args } : { key, fallback } });
}

function failRemoteMessage(
  code: PluginErrorCodeV1,
  remoteMessage: string,
  fallbackKey: string,
  fallbackMessage: string,
): never {
  const clean = remoteMessage.trim();
  if (clean) {
    fail(code, "error.remoteDetail", clean, { message: clean });
  }
  fail(code, fallbackKey, fallbackMessage);
}
