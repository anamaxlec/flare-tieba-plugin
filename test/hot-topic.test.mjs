import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadTiebaPlugin(requestImpl, extras = {}) {
  let plugin;
  const storageBuckets = new Map();
  let storageRev = 1;
  let credValue = extras.credential ?? { cookies: [] };
  let credRev = "rev-1";
  const flareObj = {
    error: (error) => {
      const message = error.message?.fallback ?? error.message?.value ?? error.code;
      return Object.assign(new Error(message), error);
    },
    http: {
      request: requestImpl,
    },
    storage: {
      open(namespace) {
        return {
          async read() {
            const values = Object.fromEntries(storageBuckets.get(namespace) ?? new Map());
            return { values, revision: "srev-" + storageRev };
          },
          async write({ set, remove }) {
            const bucket = storageBuckets.get(namespace) ?? new Map();
            if (set) for (const [k, v] of Object.entries(set)) bucket.set(k, v);
            if (remove) for (const k of remove) bucket.delete(k);
            storageBuckets.set(namespace, bucket);
            storageRev += 1;
            return { revision: "srev-" + storageRev };
          },
        };
      },
    },
    credential: {
      read: async (opts) => (opts?.withRevision ? { value: structuredClone(credValue), revision: credRev } : structuredClone(credValue)),
      replace: async (value, opts) => {
        if (opts?.expectedRevision && opts.expectedRevision !== credRev) return false;
        credValue = structuredClone(value);
        credRev = "rev-" + (Number(credRev.split("-")[1]) + 1);
        return true;
      },
    },
    ...(extras.html ? { html: extras.html } : {}),
  };
  runInNewContext(readFileSync(new URL("../plugin.js", import.meta.url), "utf8"), {
    defineFlareSocialPlugin(value) { plugin = value; },
    flare: flareObj,
  });
  plugin.__flare = flareObj;
  plugin.__getCredential = () => credValue;
  return plugin;
}

test("locales cover manifest and plugin error keys in zh-Hans and en", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const zh = JSON.parse(readFileSync(new URL("../locales/zh-Hans.json", import.meta.url), "utf8"));
  const en = JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8"));
  const src = readFileSync(new URL("../src/plugin.ts", import.meta.url), "utf8");

  const expectedKeys = new Set([
    manifest.name.key,
    manifest.description.key,
    manifest.platform.name.key,
    ...manifest.platform.loginMethods.map((m) => m.title.key),
    ...manifest.platform.timelines.map((t) => t.title.key),
  ]);
  for (const match of src.matchAll(/"(error\.[a-zA-Z0-9_]+|catalog\.[a-zA-Z0-9_]+|contextTab\.[a-zA-Z0-9_]+|contextFilter\.[a-zA-Z0-9_]+)"/g)) {
    expectedKeys.add(match[1]);
  }
  for (const key of expectedKeys) {
    assert.ok(typeof zh[key] === "string" && zh[key].length > 0, `Missing zh-Hans key: ${key}`);
    assert.ok(typeof en[key] === "string" && en[key].length > 0, `Missing en key: ${key}`);
  }
});

test("hot topics open natively and paginate their related threads", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-Hans", credentialAvailable: false };
  const topic = {
    topic_id: 123,
    topic_name: "本周讨论 &amp;lt;tag&amp;gt;",
    topic_desc: "热点简介 &amp; 笔记",
    topic_pic: "https://tiebapic.baidu.com/topic.jpg",
    create_time: 1794723997,
  };
  const featured = {
    card_type: "common_thread",
    data: {
      thread_info: {
        tid: 21,
        title: "精选讨论",
        author: { name: "吧友", portrait_url: "https://tiebapic.baidu.com/avatar.jpg" },
        abstract: [{ type: 0, text: "帖子摘要" }],
        fname: "数码",
        fid: 9,
        reply_num: 7,
        media: [{ type: 3, src_pic: "https://tiebapic.baidu.com/photo.jpg" }],
      },
    },
  };
  const related = (tid) => ({ card_type: "hot-thread", card_data: { tid, title: "相关讨论" } });
  const plugin = loadTiebaPlugin(async ({ url }) => {
    const { pathname, searchParams } = new URL(url);
    let body;
    if (pathname === "/hottopic/browse/topicList") {
      body = { data: { bang_topic: { topic_list: [topic] } } };
    } else if (pathname === "/mo/q/recommend") {
      body = { data: { hot_thread_list: [featured.data.thread_info] } };
    } else if (pathname === "/mo/q/pb") {
      assert.equal(searchParams.get("kz"), "21");
      assert.equal(searchParams.get("pn"), "0");
      return { status: 200, headers: {}, body: `
        <li class="j_post_list_item" data-info='{"pid":21,"floor_num":1}'>
          <div class="post_title_embed">精选讨论</div><div class="content">这是主楼全文</div>
        </li>
        <li class="j_post_list_item" data-info='{"pid":101,"floor_num":2}'>
          <div class="content">二楼回复</div>
        </li>
      ` };
    } else {
      assert.equal(pathname, "/c/f/hottopic/topicDetail");
      assert.equal(searchParams.get("topic_id"), "123");
      assert.equal(searchParams.get("is_share"), "1");
      const secondPage = searchParams.get("pn") === "2";
      assert.equal(searchParams.get("offset"), secondPage ? "15" : "0");
      assert.equal(searchParams.get("last_id"), secondPage ? "22" : "0");
      const topicDetailInfo = secondPage ? undefined : (({ create_time: _omit, ...rest }) => rest)(topic);
      body = {
        error_code: "0",
        topic_info: topicDetailInfo,
        area_card_list: [{ card_data: [featured, related(secondPage ? 23 : 22)] }],
        has_more: Number(!secondPage),
      };
    }
    return { status: 200, headers: {}, body: JSON.stringify(body) };
  });

  const { timeline, post } = plugin.capabilities;
  const refresh = { direction: "refresh", limit: 2, parameters: {} };
  const hot = await timeline.page({ timelineId: "hot", page: refresh, parameters: {} }, context);
  const { target } = hot.items[0].feed;
  assert.match(hot.items[0].feed.source.name, /#1$/);
  assert.equal(hot.items[0].feed.title, "本周讨论 &lt;tag&gt;");
  assert.equal(target.type, "post");
  assert.equal(target.key.id, "hot:123");
  assert.equal(target.key.host, "tieba.baidu.com");

  const detail = await post.detail({ key: target.key }, context);
  assert.equal(detail.post.createdAt, new Date(1794723997 * 1000).toISOString());
  assert.equal(detail.post.content.value, "<b>本周讨论 &amp;lt;tag&amp;gt;</b><br>热点简介 &amp; 笔记");
  assert.equal(detail.post.media[0].url, topic.topic_pic);

  const load = (page) => post.context({ key: target.key, page }, context);
  const loadOlder = (cursor) => load({ ...refresh, direction: "older", cursor });
  const first = await load(refresh);
  assert.deepEqual(Array.from(first.items, ({ post }) => post.key.id), ["hot:123", "feed:21"]);
  const thread = first.items[1].post;
  assert.match(thread.content.value, /帖子摘要/);
  assert.equal(thread.sourceChannel, undefined);
  assert.equal(thread.authorSubtitle, "数码吧");
  assert.equal(thread.repliesCount, 7);
  assert.equal(thread.media[0].url, "https://tiebapic.baidu.com/photo.jpg");

  const remainder = await loadOlder(first.olderCursor);
  assert.deepEqual(Array.from(remainder.items, ({ post }) => post.key.id), ["feed:22"]);
  const second = await loadOlder(remainder.olderCursor);
  assert.deepEqual(Array.from(second.items, ({ post }) => post.key.id), ["feed:23"]);
  assert.equal(second.endReached, true);

  const recommendations = await timeline.page({ timelineId: "recommend", page: refresh, parameters: {} }, context);
  const recommended = recommendations.items[0];
  assert.equal(recommended.type, "post");
  assert.equal(recommended.post.author.avatarUrl, "https://tiebapic.baidu.com/avatar.jpg");
  assert.equal(recommended.post.key.id, "feed:21");
  const recommendedKey = recommended.post.target.key;
  assert.equal(recommendedKey.id, "21");
  const recommendedDetail = await post.detail({ key: recommendedKey }, context);
  assert.equal(recommendedDetail.post.key.id, recommendedKey.id);
  assert.match(recommendedDetail.post.content.value, /这是主楼全文/);
  await plugin.__flare.storage.open("options").write({ set: { blockedKeywords: "精选讨论" } });
  const filtered = await post.contextPage({ key: target.key, tabId: "threads", page: refresh }, context);
  assert.deepEqual(Array.from(filtered.items, i => i.post.key.id), ["feed:22"]);
  const recommendedReplies = await post.contextPage({ key: recommendedKey, tabId: "all", page: refresh }, context);
  assert.deepEqual(Array.from(recommendedReplies.items, ({ post }) => post.key.id), ["p21_101_0"]);
});

test("tabCatalog assigns unique deterministic fallback ids when forum_id is absent", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "en", credentialAvailable: false };
  const plugin = loadTiebaPlugin(async ({ url }) => {
    const { pathname } = new URL(url);
    assert.equal(pathname, "/mg/o/getForumHome");
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        no: 0,
        data: {
          recomm_forum: [
            { forum_name: "数码 &amp; 硬件", avatar: "http://tiebapic.baidu.com/a.jpg?x=1&amp;y=2" },
            { forum_name: "显卡" },
          ],
        },
      }),
    };
  });

  const result = await plugin.capabilities.tabCatalog.page({ direction: "refresh", limit: 20, parameters: {} }, context);
  const timelines = result.items[0].timelines.items;
  assert.equal(timelines.length, 2);
  assert.notEqual(timelines[0].id, timelines[1].id);
  assert.equal(timelines[0].parameters.kw, "数码 & 硬件");
  assert.equal(timelines[0].iconUrl, "https://tiebapic.baidu.com/a.jpg?x=1&y=2");
  assert.equal(timelines[1].iconUrl, undefined);
  assert.equal(timelines[1].icon, "List");
});

test("C2: followed tabs keep their keys and reuse home icons without per-forum requests", async () => {
  const origin = "https://tieba.baidu.com";
  const calls = [];
  const plugin = loadTiebaPlugin(async ({ url }) => {
    calls.push(new URL(url).pathname);
    const body = calls.length === 1 ? { no: 0, data: {
      like_forum: { list: [{ name: "手机", avatar: "//imgsa.baidu.com/a.jpg" }] },
      recomm_forum: [{ name: "手机" }, { name: "摄影", avatar: "https://user@imgsa.baidu.com/unsafe" }],
    } } : { error_code: 0, like_forum: [
      { name: "手机", id: 8 }, { name: "音乐", id: 9, avatar: "https://tiebapic.baidu.com/b.jpg" },
    ] };
    return { status: 200, headers: {}, body: JSON.stringify(body) };
  }, { credential: { cookies: [{ name: "BDUSS", value: "fixture" }] } });
  const result = await plugin.capabilities.tabCatalog.page({ direction: "refresh", limit: 20, parameters: {} },
    { scope: "account", credentialAvailable: true, origin, accountId: "123" });
  assert.deepEqual(calls, ["/mg/o/getForumHome", "/c/f/forum/forumGuide"]);
  const [liked, recommended] = result.items;
  assert.equal(liked.timelines.items[0].id, "forum-8");
  assert.equal(liked.timelines.items[0].iconUrl, "https://imgsa.baidu.com/a.jpg");
  assert.equal(liked.timelines.items[1].iconUrl, "https://tiebapic.baidu.com/b.jpg");
  assert.equal(recommended.timelines.items.length, 1);
  assert.equal(recommended.timelines.items[0].iconUrl, undefined);
});

test("floors sanitize HTML links, decode entities, parse relative times, and paginate from pn=0", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-Hans", credentialAvailable: false };
  const requestedUrls = [];
  const floorHtml = `
    <script>var ctx = {page: {"req_num":30,"page_size":30,"current_page":1,"total_page":2}, forum_name: "图拉丁 &amp; DIY", threadInfo: {"reply_num":42,"agree_num":18,"author":{"level_id":12}}};</script>
    <ul>
      <li class="j_post_list_item" data-info='{"pid":1001,"floor_num":1,"un":"lz","name_show":"楼主"}'>
        <div class="post_title_embed">测试 &amp; 标题</div>
        <div class="list_item_top"><span class="global_icon bawu_manager"></span></div>
        <div class="content">
          <a href="javascript:alert(1)" onclick="evil()">JS</a>
          <a href=/p/999>Post</a>
          <a href="https://user:pass@evil.example/phish">Cred</a>
          <a href="http://tieba.baidu.com/f?kw=test">Http</a>
          <img src="https://tb2.bdstatic.com/tb/editor/images/face/i_f01.png" alt="滑稽">
          <img src="https://tiebapic.baidu.com/pic1.jpg">
        </div>
        <span class="list_item_time">5分钟前</span>
      </li>
      <li class="j_post_list_item" data-info='{"pid":1002,"floor_num":2,"un":"u2","name_show":"二楼"}'>
        <div class="list_item_top"><span class="level level_8">8</span></div>
        <div class="content">二楼内容<img src="https://tiebapic.baidu.com/floor-photo.jpg"></div>
        <div class="j_floor_panel" data-list-count="3"></div>
        <span class="list_item_time">前天 09:30</span>
      </li>
      <li class="j_post_list_item" data-info='{"pid":1003,"floor_num":3,"un":"lz","name_show":"楼主"}'>
        <div class="list_item_top"><span class="j_floor_lz"></span></div>
        <div class="content">三楼楼主自回复</div>
        <span class="list_item_time">刚刚</span>
      </li>
    </ul>
  `;

  const plugin = loadTiebaPlugin(async ({ url }) => {
    requestedUrls.push(url);
    const { pathname } = new URL(url);
    if (pathname === "/mo/q/pb") {
      return { status: 200, headers: {}, body: floorHtml };
    }
    if (pathname === "/photo/bw/picture/guide") {
      return { status: 200, headers: {}, body: JSON.stringify({ no: 0, data: { pic_list: {} } }) };
    }
    throw new Error("Unexpected URL: " + url);
  });

  const gallery = loadTiebaPlugin(async ({ url }) => ({ status: 200, headers: {}, body: url.includes("/mo/q/pb")
    ? floorHtml.replace('pic1.jpg">', 'pic1.jpg"><img src="https://tiebapic.baidu.com/pic2.jpg">')
    : JSON.stringify({ data: { pic_list: { a: { post_id: 1001, index: 1, img: { original: { url: "https://tiebapic.baidu.com/full/pic1.jpg" } } } } } }) }));
  const galleryDetail = await gallery.capabilities.post.detail({ key: { id: "12345", host: "tieba.baidu.com" } }, context);
  assert.deepEqual(Array.from(galleryDetail.post.media, m => m.url), ["https://tiebapic.baidu.com/full/pic1.jpg", "https://tiebapic.baidu.com/pic2.jpg"]);
  const single = await plugin.capabilities.post.context(
    { key: { id: "12345", host: "tieba.baidu.com" }, page: { direction: "refresh", limit: 1, parameters: {} } },
    context,
  );
  assert.equal(requestedUrls[0], "https://tieba.baidu.com/mo/q/pb?kz=12345&pn=0");
  assert.equal(single.items.length, 1);
  assert.equal(single.olderCursor, "0:0");
  assert.equal(single.endReached, false);

  const mainPost = single.items[0].post;
  const mainContent = mainPost.content.value;
  assert.match(mainContent, /^<b>测试 &amp; 标题<\/b>/);
  assert.ok(!mainContent.includes("javascript:"), "Should strip javascript href");
  assert.ok(!mainContent.includes("onclick"), "Should strip onclick");
  assert.ok(!mainContent.includes("user:pass@"), "Should strip credentialed URL");
  assert.ok(mainContent.includes('href="https://tieba.baidu.com/p/999"'), "Should resolve relative path");
  assert.ok(mainContent.includes('href="https://tieba.baidu.com/f?kw=test"'), "Should upgrade http to https");
  assert.ok(mainContent.includes("/tb/editor/images/face/i_f01.png"), "Should keep editor emoji");
  assert.ok(!mainContent.includes("pic1.jpg"), "Should strip gallery image from HTML");
  assert.equal(mainPost.media.length, 1);
  assert.equal(mainPost.sourceChannel, undefined);
  assert.equal(mainPost.authorSubtitle, "图拉丁 & DIY吧 · 楼主 · 吧务 · Lv.12");
  assert.equal(mainPost.favouritesCount, 18);
  assert.deepEqual(JSON.parse(JSON.stringify(mainPost.actions)), [
    { action: "Reply", enabled: false, count: 42 },
    { action: "Favourite", enabled: false, count: 18 },
  ]);

  const next = await plugin.capabilities.post.context(
    { key: { id: "12345", host: "tieba.baidu.com" }, page: { direction: "older", limit: 2, cursor: single.olderCursor, parameters: {} } },
    context,
  );
  assert.equal(next.items.length, 2);
  assert.equal(next.olderCursor, "30");
  assert.match(next.items[0].post.createdAt, /T09:30:00\+08:00$/);
  assert.equal(next.items[0].post.authorSubtitle, "2楼 · Lv.8");
  assert.deepEqual(JSON.parse(JSON.stringify(next.items[0].post.actions)), [
    { action: "Reply", enabled: false, count: 3 },
  ]);
  assert.equal(next.items[1].post.authorSubtitle, "3楼 · 楼主 · Lv.12");
});

test("rate limit parses Retry-After header and numeric profile lookup uses entityToken", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "en", credentialAvailable: false };

  const rateLimitedPlugin = loadTiebaPlugin(async () => ({
    status: 429,
    headers: { "Retry-After": ["45"] },
    body: "",
  }));

  await assert.rejects(
    () => rateLimitedPlugin.capabilities.timeline.page(
      { timelineId: "recommend", page: { direction: "refresh", limit: 10, parameters: {} }, parameters: {} },
      context,
    ),
    (err) => err.code === "RateLimited" && err.retryAfterSeconds === 45 && err.message.key === "error.rateLimited",
  );

  const profilePlugin = loadTiebaPlugin(async ({ url }) => {
    const { searchParams } = new URL(url);
    const word = searchParams.get("word");
    if (word === "exact_user") {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          no: 0,
          data: {
            exactMatch: { id: 695959472, name: "exact_user", show_nickname: "真实吧友" },
          },
        }),
      };
    }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        no: 0,
        data: {
          fuzzyMatch: [{ id: 111, name: "百度用户#695959472" }],
        },
      }),
    };
  });

  const resolved = await profilePlugin.capabilities.profile.byId(
    { key: { id: "695959472", host: "tieba.baidu.com" }, entityToken: "exact_user" },
    context,
  );
  assert.equal(resolved.handle, "exact_user");
  assert.equal(resolved.displayName, "真实吧友");

  await assert.rejects(
    () => profilePlugin.capabilities.profile.byId(
      { key: { id: "695959472", host: "tieba.baidu.com" } },
      context,
    ),
    (err) => err.code === "NotFound",
  );
});

test("forum timeline shows pinned/featured badges, likes, reply subtitles, and search forum omits 1970 date", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-Hans", credentialAvailable: false };
  const frsThreads = [
    {
      tid: 101,
      title: "吧规与置顶帖",
      abstract: [{ type: 0, text: "请仔细阅读" }],
      is_top: 1,
      is_good: 1,
      agree_num: 99,
      reply_num: 45,
      create_time: 1700000000,
      author: { name: "吧主", name_show: "吧主大人" },
    },
    {
      tid: 102,
      title: "全吧公告",
      is_notice: 1,
      agree_num: 12,
      reply_num: 3,
      create_time: 1700000100,
      author: { name: "mod", name_show: "小吧主" },
    },
    {
      tid: 103,
      title: "普通帖子",
      abstract: "日常水贴",
      agree_num: 0,
      reply_num: 2,
      create_time: 1700000200,
      author: { name: "u3", name_show: "普通吧友" },
    },
  ];
  const plugin = loadTiebaPlugin(async ({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === "/mo/q/frs") {
      return {
        status: 200,
        headers: {},
        body: `<script>var x = {thread_list: ${JSON.stringify(frsThreads)}, page: {"req_num":30,"page_size":30,"offset":0,"total_page":1}};</script>`,
      };
    }
    if (pathname === "/mo/q/search/thread") {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ no: 0, data: { post_list: [frsThreads[2]], has_more: 0 } }),
      };
    }
    if (pathname === "/mo/q/search/forum") {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          no: 0,
          data: {
            exactMatch: {
              forum_name: "显卡",
              intro: "显卡交流",
              concern_num: "28.7W",
              post_num: "72.4W",
            },
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  });

  const forumPage = await plugin.capabilities.timeline.page(
    { timelineId: "forum:显卡", page: { direction: "refresh", limit: 20, parameters: {} }, parameters: { kw: "显卡" } },
    context,
  );
  assert.equal(forumPage.items.length, 3);
  assert.equal(forumPage.items[0].type, "post");
  assert.equal(forumPage.items[0].presentation.message.text, "置顶 · 精品");
  assert.equal(forumPage.items[0].presentation.message.icon, "Featured");
  assert.equal(forumPage.items[0].post.authorSubtitle, "");
  assert.equal(forumPage.items[0].post.sourceChannel, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(forumPage.items[0].post.actions)), [
    { action: "Reply", enabled: false, count: 45 },
    { action: "Favourite", enabled: false, count: 99 },
  ]);

  assert.equal(forumPage.items[1].presentation.message.text, "公告");
  assert.equal(forumPage.items[1].presentation.message.icon, "Info");
  assert.equal(forumPage.items[2].presentation, undefined);

  const search = await plugin.capabilities.search.posts(
    { query: "显卡", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(search.items[0].type, "feed");
  assert.equal(search.items[0].feed.title, "显卡吧");
  assert.match(search.items[0].feed.description.value, /关注 28\.7W · 帖子 72\.4W/);
  assert.equal(Date.parse(search.items[0].feed.createdAt), 0);
  const find = async query => {
    const result = await plugin.capabilities.search.posts(
      { query, page: { direction: "refresh", limit: 20, parameters: {} } }, context,
    );
    return Array.from(result.items, item => item.post.target.key.id);
  };
  assert.deepEqual(await find("吧:显卡 水贴"), ["103"]);
  assert.deepEqual(await find("精品:显卡"), ["101"]);
  await plugin.__flare.storage.open("options").write({
    set: { blockedUsers: "mod", blockedForums: "显卡", hidePinned: true },
  });
  assert.deepEqual(await find("吧:显卡"), ["103"]);
});

test("C2: a forum timeline retries a transient connection failure once", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-Hans", credentialAvailable: false };
  const request = {
    timelineId: "forum:显卡",
    page: { direction: "refresh", limit: 20, parameters: {} },
    parameters: { kw: "显卡" },
  };
  const requests = [];
  let failedAttemptsRemaining = 1;
  const plugin = loadTiebaPlugin(async ({ url }) => {
    requests.push(url);
    if (failedAttemptsRemaining > 0) {
      failedAttemptsRemaining--;
      throw Object.assign(new Error("Connection unavailable"), { code: "host.unavailable" });
    }
    return {
      status: 200,
      headers: {},
      body: '<script>var x = {thread_list: [{"tid":101,"title":"普通帖子"}]};</script>',
    };
  });

  const page = await plugin.capabilities.timeline.page(request, context);
  assert.equal(page.items[0].post.key.id, "forum:101");
  assert.deepEqual(requests, [
    origin + "/mo/q/frs?kw=" + encodeURIComponent("显卡") + "&pn=0",
    origin + "/mo/q/frs?kw=" + encodeURIComponent("显卡") + "&pn=0",
  ]);

  failedAttemptsRemaining = 3;
  requests.length = 0;
  await assert.rejects(() => plugin.capabilities.timeline.page(request, context), (error) => error.code === "Network");
  assert.equal(requests.length, 2);
});

test("post contextTabs and contextPage support OP-only, descending order, inline subfloor previews, and楼中楼", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-Hans", credentialAvailable: false };
  const requestedUrls = [];

  const page0All = `
    <script>var ctx = {page: {"req_num":30,"page_size":30,"current_page":1,"total_page":2}, forum_name: "数码", threadInfo: {"reply_num":35,"agree_num":10,"author":{"level_id":11}}};</script>
    <ul>
      <li class="j_post_list_item" data-info='{"pid":1001,"floor_num":1,"un":"lz_user","name_show":"楼主"}'>
        <div class="post_title_embed">主题标题</div>
        <div class="content">一楼正文</div>
        <span class="list_item_time">10:00</span>
      </li>
      <li class="j_post_list_item" data-info='{"pid":1002,"floor_num":2,"un":"u2","name_show":"二楼"}'>
        <div class="content">二楼内容<img src="https://tiebapic.baidu.com/floor-photo.jpg"></div>
        <div class="j_floor_panel" data-list-count="3">
          <ul class="flist">
            <li class="list_item_floor j_list_item_floor" pid="2001">
              <a class="user_name">甲:</a>
              <span class="floor_content">第一条楼中楼</span>
            </li>
            <li class="list_item_floor j_list_item_floor" pid="2002">
              <a class="user_name">楼主:</a>
              <span class="floor_content">第二条楼中楼</span>
            </li>
          </ul>
        </div>
        <span class="list_item_time">10:05</span>
      </li>
    </ul>
  `;
  const page30All = `
    <ul>
      <li class="j_post_list_item" data-info='{"pid":1031,"floor_num":31,"un":"u31","name_show":"三十一楼"}'>
        <div class="content">三十一楼内容</div>
        <span class="list_item_time">10:30</span>
      </li>
      <li class="j_post_list_item" data-info='{"pid":1032,"floor_num":32,"un":"lz_user","name_show":"楼主"}'>
        <div class="content">三十二楼补充</div>
        <span class="list_item_time">10:35</span>
      </li>
    </ul>
  `;
  const page0Lz = `
    <script>var ctx = {page: {"req_num":30,"page_size":30,"current_page":1,"total_page":1}, forum_name: "数码", threadInfo: {"reply_num":35,"agree_num":10,"author":{"level_id":11}}};</script>
    <ul>
      <li class="j_post_list_item" data-info='{"pid":1001,"floor_num":1,"un":"lz_user","name_show":"楼主"}'>
        <div class="post_title_embed">主题标题</div>
        <div class="content">一楼正文</div>
        <span class="list_item_time">10:00</span>
      </li>
      <li class="j_post_list_item" data-info='{"pid":1032,"floor_num":32,"un":"lz_user","name_show":"楼主"}'>
        <div class="content">三十二楼补充</div>
        <span class="list_item_time">10:35</span>
      </li>
    </ul>
  `;
  const flrHtml = `
    <ul class="flist">
      <li class="list_item_floor j_list_item_floor" data-info='{"pid":2001,"un":"u_sub1","name_show":"甲"}'>
        <span class="floor_content">第一条楼中楼</span>
      </li>
      <li class="list_item_floor j_list_item_floor" data-info='{"pid":2002,"un":"lz_user","name_show":"楼主"}'>
        <span class="floor_content">楼主在楼中楼回复</span>
      </li>
    </ul>
  `;

  const plugin = loadTiebaPlugin(async ({ url }) => {
    requestedUrls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/mo/q/pb") {
      const pn = parsed.searchParams.get("pn");
      const seeLz = parsed.searchParams.get("see_lz") === "1";
      if (seeLz) {
        if (pn === "0") return { status: 200, headers: {}, body: page0Lz };
      } else {
        if (pn === "0") return { status: 200, headers: {}, body: page0All };
        if (pn === "30") {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              no: 0,
              data: { html: page30All, page: { req_num: 30, page_size: 30, current_page: 2, total_page: 2 } },
            }),
          };
        }
      }
    }
    if (parsed.pathname === "/mo/q/flr") {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ no: 0, data: { floor_html: flrHtml, page: { current_page: 1, total_page: 1 } } }),
      };
    }
    if (parsed.pathname === "/photo/bw/picture/guide") {
      return { status: 200, headers: {}, body: JSON.stringify({ no: 0, data: { pic_list: {} } }) };
    }
    throw new Error("Unexpected URL: " + url);
  });

  const { accountCapabilities, post } = plugin.capabilities;
  const negotiated = await accountCapabilities.negotiate({ currentCapabilities: {} }, context);
  assert.ok(negotiated.capabilities["flare.datasource.post/v1"].includes("contextTabs"));
  assert.ok(negotiated.capabilities["flare.datasource.post/v1"].includes("contextPage"));

  const tabsResult = await post.contextTabs({ key: { id: "999", host: "tieba.baidu.com" } }, context);
  assert.deepEqual(Array.from(tabsResult.tabs, (t) => t.id), ["all", "lz"]);
  assert.equal(tabsResult.replyTabId, "all");
  assert.equal(tabsResult.tabs[0].filter.defaultOptionId, "asc");
  assert.deepEqual(Array.from(tabsResult.tabs[0].filter.options, (o) => o.id), ["asc", "desc"]);

  // Ascending all replies excludes floor 1 and attaches a subfloor card.
  const ascAll = await post.contextPage(
    { key: { id: "999", host: "tieba.baidu.com" }, tabId: "all", filterId: "asc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(ascAll.items.length, 1);
  assert.equal(ascAll.items[0].post.key.id, "p999_1002_0");
  const floorItem = ascAll.items[0];
  assert.equal(floorItem.post.media[0].url, "https://tiebapic.baidu.com/floor-photo.jpg");
  assert.doesNotMatch(floorItem.post.content.value, /floor-photo/);
  assert.equal(floorItem.presentation.message, undefined);
  assert.equal(floorItem.presentation.quotes, undefined);
  assert.doesNotMatch(floorItem.post.content.value, /<blockquote>/);
  assert.equal(floorItem.post.authorSubtitle, "2楼");
  assert.deepEqual(JSON.parse(JSON.stringify(floorItem.post.actions)), [
    { action: "Reply", enabled: false, count: 3 },
  ]);
  const replyPreview = floorItem.presentation.replyPreview;
  const threadTarget = replyPreview.target;
  assert.equal(threadTarget.type, "post");
  assert.equal(threadTarget.key.id, "replies:p999_1002_0");
  assert.equal(floorItem.post.target.key.id, threadTarget.key.id);
  assert.equal(replyPreview.totalCount, 3);
  assert.equal(replyPreview.items.length, 2);
  assert.equal(replyPreview.items[0].author.displayName, "甲");
  assert.equal(replyPreview.items[0].content.value, "第一条楼中楼");
  assert.equal(replyPreview.items[1].author.displayName, "楼主");
  assert.equal(replyPreview.items[1].content.value, "第二条楼中楼");

  // Descending all replies fetches page 2 first in reverse order, then paginates to page 1.
  const descAll = await post.contextPage(
    { key: { id: "999", host: "tieba.baidu.com" }, tabId: "all", filterId: "desc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.deepEqual(Array.from(descAll.items, (i) => i.post.key.id), ["p999_1032_30", "p999_1031_30"]);
  assert.equal(descAll.items[0].post.authorSubtitle, "32楼 · 楼主 · Lv.11");
  assert.equal(descAll.olderCursor, "0");
  const descOlder = await post.contextPage(
    { key: { id: "999", host: "tieba.baidu.com" }, tabId: "all", filterId: "desc", page: { direction: "older", limit: 20, cursor: descAll.olderCursor, parameters: {} } },
    context,
  );
  assert.deepEqual(Array.from(descOlder.items, (i) => i.post.key.id), ["p999_1002_0"]);
  assert.equal(descOlder.endReached, true);

  // OP-only tab requests see_lz=1 and emits _lz reply keys that loadPostDetail can open.
  const lzPage = await post.contextPage(
    { key: { id: "999", host: "tieba.baidu.com" }, tabId: "lz", filterId: "asc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(lzPage.items.length, 1);
  assert.equal(lzPage.items[0].post.key.id, "p999_1032_0_lz");
  assert.ok(requestedUrls.some((u) => u.includes("/mo/q/pb?kz=999&pn=0&see_lz=1")));

  const lzFloorDetail = await post.detail({ key: { id: "p999_1032_0_lz", host: "tieba.baidu.com" } }, context);
  assert.equal(lzFloorDetail.post.authorSubtitle, "32楼 · 楼主 · Lv.11");

  // The thread view has its own cache key and shows the full subfloor list.
  const floor2Detail = await post.detail({ key: threadTarget.key }, context);
  assert.equal(floor2Detail.post.key.id, threadTarget.key.id);
  assert.ok(!floor2Detail.post.content.value.includes("<blockquote>"));
  assert.equal(floor2Detail.post.media[0].url, "https://tiebapic.baidu.com/floor-photo.jpg");
  const subTabs = await post.contextTabs({ key: threadTarget.key }, context);
  assert.deepEqual(Array.from(subTabs.tabs, (t) => t.id), ["replies"]);
  const subPage = await post.contextPage(
    { key: threadTarget.key, tabId: "replies", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  const afterReturn = await post.contextPage(
    { key: { id: "999", host: "tieba.baidu.com" }, tabId: "all", filterId: "asc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(afterReturn.items[0].presentation.replyPreview.totalCount, replyPreview.totalCount);
  assert.equal(afterReturn.items[0].presentation.replyPreview.items[0].key.id, replyPreview.items[0].key.id);
  assert.equal(afterReturn.items[0].presentation.replyPreview.items[0].content.value, replyPreview.items[0].content.value);
  const reopened = await post.detail({ key: threadTarget.key }, context);
  assert.equal(reopened.post.key.id, threadTarget.key.id);
  assert.equal(subPage.items.length, 2);
  assert.equal(subPage.items[1].post.authorSubtitle, "楼主 · Lv.11");

  const leafTabs = await post.contextTabs({ key: { id: subPage.items[0].post.key.id, host: "tieba.baidu.com" } }, context);
  assert.deepEqual(Array.from(leafTabs.tabs), []);

  // Hot topic contextPage excludes root topic post (already shown via post.detail).
  await plugin.__flare.storage.open("options").write({ set: { showLevels: false } });
  const jump = await plugin.capabilities.search.posts({
    query: "楼层:999 32", page: { direction: "refresh", limit: 20, parameters: {} },
  }, context);
  assert.equal(jump.items[0].post.key.id, "p999_1032_30");
  assert.equal(jump.items[0].post.authorSubtitle, "32楼 · 楼主");
  const hotTabs = await post.contextTabs({ key: { id: "hot:123", host: "tieba.baidu.com" } }, context);
  assert.deepEqual(Array.from(hotTabs.tabs, (t) => t.id), ["threads"]);
});

test("v2 read-only manifest, timelinePage forum browsing, sessionChallenge, UA/Set-Cookie sync, and settings", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  // C1: Strictly read-only manifest (compose/v2 publish stub rejects all writes, used only for disabled Reply counters)
  assert.equal(manifest.platform.capabilities["flare.datasource.compose/v1"], undefined);
  assert.deepEqual(manifest.platform.composeDefaults, { supportedTypes: ["reply"] });
  assert.equal(manifest.platform.capabilities["flare.datasource.relation/v1"], undefined);
  assert.equal(manifest.platform.capabilities["flare.datasource.post/v1"].operations.mutate, undefined);
  assert.equal(manifest.platform.allowCustomOrigin, false);
  assert.equal(manifest.platform.recommendedOrigins[0].origin, "https://tieba.baidu.com");
  assert.equal(manifest.platform.guest.origin, "https://tieba.baidu.com");
  assert.equal(manifest.settings.entry, "settings/index.html");

  const origin = "https://tieba.baidu.com";
  const accountContext = { scope: "account", origin, accountId: "12345", locale: "zh-Hans", credentialAvailable: true };
  let blocked = true;
  let seenUa = "";
  let albumRequests = 0;

  const frsThreads = [
    { tid: 501, title: "推广广告贴", is_ad: 1, reply_num: 1, create_time: 1700000000 },
    { tid: 502, title: "包含屏蔽词的帖子", reply_num: 2, create_time: 1700000010 },
    { tid: 503, title: "正常数码讨论", reply_num: 10, create_time: 1700000020 },
  ];

  const plugin = loadTiebaPlugin(
    async (req) => {
      seenUa = req.headers["User-Agent"] || "";
      const { pathname } = new URL(req.url);
      if (pathname === "/mo/q/search/thread") {
        return {
          status: 200,
          headers: { "set-cookie": ["STOKEN=rotated-stoken; Path=/"] },
          body: JSON.stringify({ no: 0, data: { post_list: [], has_more: 0 } }),
        };
      }
      if (pathname === "/mo/q/search/forum") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            no: 0,
            data: {
              exactMatch: { forum_name: "数码", intro: "数码讨论" },
              fuzzyMatch: [{ forum_name: "图拉丁", intro: "硬件" }],
            },
          }),
        };
      }
      if (pathname === "/mo/q/frs") {
        if (blocked) {
          return {
            status: 200,
            url: req.url,
            headers: {},
            body: "<!DOCTYPE html><html><head><title>百度安全验证</title></head><body>请完成验证</body></html>",
          };
        }
        return {
          status: 200,
          headers: {},
          body: `<script>var x = {thread_list: ${JSON.stringify(frsThreads)}, page: {"req_num":30,"page_size":30,"offset":0,"total_page":1}};</script>`,
        };
      }
      if (pathname === "/mo/q/newmoindex") {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ no: 0, data: { is_login: 1, uid: 12345, user_name: "tester" } }),
        };
      }
      if (pathname === "/mo/q/pb") {
        return {
          status: 200,
          headers: {},
          body: `<li class="j_post_list_item" data-info='{"pid":8001,"floor_num":1}'><div class="content">主楼<img src="https://tiebapic.baidu.com/a.jpg"></div></li>`,
        };
      }
      if (pathname === "/photo/bw/picture/guide") {
        albumRequests += 1;
        return { status: 200, headers: {}, body: JSON.stringify({ no: 0, data: { pic_list: {} } }) };
      }
      throw new Error("Unexpected URL: " + req.url);
    },
    {
      credential: {
        cookies: [{ name: "BDUSS", value: "bduss-val" }],
        userAgent: "Mozilla/5.0 StoredWebViewUA",
      },
      html: {
        extract: async ({ html }) => ({ title: html.includes("百度安全验证") ? "百度安全验证" : "" }),
        query: async () => ([{
          dataInfo: JSON.stringify({ pid: 8001, floor_num: 1, un: "op", name_show: "楼主" }),
          pidAttr: "",
          tidAttr: "",
          fnAttr: "",
          contentHtml: '主楼<img src="https://tiebapic.baidu.com/a.jpg">',
          title: "原生解析标题",
          time: "刚刚",
          level: "9",
          hasLzIcon: true,
          isBawu: false,
          userName: "",
          panelCount: "",
          panelHtml: "",
        }]),
      },
    },
  );

  // Search returns forum cards with in-app timelinePage targets
  const search = await plugin.capabilities.search.posts(
    { query: "数码", page: { direction: "refresh", limit: 10, parameters: {} } },
    accountContext,
  );
  assert.equal(seenUa, "Mozilla/5.0 StoredWebViewUA");
  assert.ok(plugin.__getCredential().cookies.some((c) => c.name === "STOKEN" && c.value === "rotated-stoken"));
  assert.equal(search.items.length, 2);
  assert.equal(search.items[0].feed.target.type, "timelinePage");
  assert.equal(search.items[0].feed.target.pageId, "forum");
  assert.equal(search.items[0].feed.target.parameters.kw, "数码");
  assert.equal(search.items[1].feed.target.parameters.kw, "图拉丁");

  // Baidu security verification page triggers ChallengeRequired in account scope
  await assert.rejects(
    () => plugin.capabilities.timelinePage.load(
      { pageId: "forum", page: { direction: "refresh", limit: 20, parameters: { kw: "数码" } } },
      accountContext,
    ),
    (err) => err.code === "ChallengeRequired" && err.challenge?.url.startsWith("https://tieba.baidu.com/"),
  );

  // Completing challenge merges cookies + UA and restores access
  blocked = false;
  const mismatch = loadTiebaPlugin(async () => ({ status: 200, headers: {}, body: JSON.stringify({ data: { is_login: 1, uid: 999 } }) }));
  await assert.rejects(mismatch.capabilities.sessionChallenge.complete({
    cookies: { cookies: [{ name: "BDUSS", value: "mock", sourceUrl: origin + "/" }] }
  }, accountContext), { code: "AuthenticationRequired" });
  assert.equal(mismatch.__getCredential().cookies.length, 0);
  const completed = await plugin.capabilities.sessionChallenge.complete(
    {
      challengeUrl: "https://tieba.baidu.com/mo/q/frs?kw=%E6%95%B0%E7%A0%81",
      userAgent: "Mozilla/5.0 VerifiedWebViewUA",
      cookies: {
        cookies: [
          { name: "BDUSS", value: "bduss-val", sourceUrl: "https://tieba.baidu.com/mo/q/newmoindex?need_user=1" },
          { name: "ab_sr", value: "fresh-absr", sourceUrl: "https://tieba.baidu.com/mo/q/newmoindex?need_user=1" },
        ],
      },
    },
    accountContext,
  );
  assert.equal(completed.type, "completed");
  assert.equal(plugin.__getCredential().userAgent, "Mozilla/5.0 VerifiedWebViewUA");
  assert.ok(plugin.__getCredential().cookies.some((c) => c.name === "ab_sr" && c.value === "fresh-absr"));

  // Storage options filter ads, blockedKeywords, defaultThreadOrder, and skip album original fetch
  await plugin.__flare.storage.open("options").write({
    set: {
      hideAds: true,
      defaultThreadOrder: "desc",
      loadOriginalImages: false,
      showSubfloorPreviews: false,
      blockedKeywords: "屏蔽词",
    },
  });
  const forumList = await plugin.capabilities.timelinePage.load(
    { pageId: "forum", page: { direction: "refresh", limit: 20, parameters: { kw: "数码" } } },
    accountContext,
  );
  assert.equal(forumList.items.length, 1);
  assert.equal(forumList.items[0].post.key.id, "forum:503");

  const tabs = await plugin.capabilities.post.contextTabs({ key: { id: "503", host: "tieba.baidu.com" } }, accountContext);
  assert.equal(tabs.tabs[0].filter.defaultOptionId, "desc");

  // Native flare.html.query parses floor and loadOriginalImages:false skips /photo/bw/picture/guide
  const detail = await plugin.capabilities.post.detail({ key: { id: "503", host: "tieba.baidu.com" } }, accountContext);
  assert.match(detail.post.content.value, /^<b>原生解析标题<\/b>/);
  assert.equal(albumRequests, 0);
});

test("floors with empty un (phone-registered or anonymous Tieba users) preserve avatar, name, and floor header", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-CN", credentialAvailable: false };
  const html = `
    <script>var ctx = {page: {"req_num":30,"page_size":30,"current_page":1,"total_page":1}, forum_name: "显卡", threadInfo: {"reply_num":3,"author":{"level_id":10}}};</script>
    <li tid="2001" fn="1" data-info='{"un":"lz_user","pid":2001,"floor_num":1,"name_show":"楼主A","portrait":"tb.1.aaa.111"}' class="j_post_list_item">
      <div class="post_title_embed">显卡行情</div>
      <div class="content">主楼正文</div>
      <span class="list_item_time">1小时前</span>
    </li>
    <li tid="2002" fn="12" data-info='{"un":"","is_annoy":0,"pid":2002,"floor_num":12,"name_show":"贴吧用户_773R77M","portrait":"tb.1.eed7159.cduhXxzXm49QFGrLqzontA?t=1700846500"}' class="j_post_list_item">
      <div class="list_item_top_avatar"><img src="http://gss3.bdstatic.com/timg?src=http%3A%2F%2Ftb.himg.baidu.com%2Fsys%2Fportrait%2Fitem%2Ftb.1.eed7159.cduhXxzXm49QFGrLqzontA.jpg" class="user_img"></div>
      <span class="user_name"><a class="user_name">贴吧用户_773R77M</a></span>
      <span class="level">12</span>
      <div class="content">虚拟币已经暴跌了</div>
      <span class="list_item_time">1小时前</span>
    </li>
    <li tid="2003" fn="13" data-info='{"un":"","is_annoy":1,"pid":2003,"floor_num":13,"name_show":"","portrait":""}' class="j_post_list_item">
      <div class="content">匿名发言</div>
      <span class="list_item_time">1小时前</span>
    </li>
  `;
  const plugin = loadTiebaPlugin(async (request) => {
    if (request.url.includes("/mo/q/pb?kz=77777&pn=0")) {
      return { status: 200, headers: {}, body: html };
    }
    throw new Error("Unexpected URL: " + request.url);
  });

  const page = await plugin.capabilities.post.contextPage(
    { key: { id: "77777", host: "tieba.baidu.com" }, tabId: "all", filterId: "asc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(page.items.length, 2);
  const phoneUserFloor = page.items[0].post;
  assert.equal(phoneUserFloor.author.displayName, "贴吧用户_773R77M");
  assert.equal(phoneUserFloor.author.key.id, "tb.1.eed7159.cduhXxzXm49QFGrLqzontA");
  assert.equal(
    phoneUserFloor.author.avatarUrl,
    "https://himg.bdimg.com/sys/portrait/item/tb.1.eed7159.cduhXxzXm49QFGrLqzontA?t=1700846500",
  );
  assert.equal(phoneUserFloor.authorSubtitle, "12楼 · Lv.12");

  const anonFloor = page.items[1].post;
  assert.equal(anonFloor.author.displayName, "匿名用户");
  assert.equal(anonFloor.authorSubtitle, "13楼");
});

test("floors, subfloors, nicknames, and thread summaries render Tieba emojis and clean rich typography", async () => {
  const origin = "https://tieba.baidu.com";
  const context = { scope: "guest", origin, locale: "zh-CN", credentialAvailable: false };
  const frsHtml = `
    <script>
      var pageData = {
        thread_list: ${JSON.stringify([{
          tid: 88888,
          title: "真不错#(滑稽)",
          abstract: [
            { type: "0", text: "看这个(#阴险)" },
            { type: "2", text: "image_emoticon25", c: "滑稽" },
            { type: "2", text: "image_emoticon66" },
          ],
          reply_num: 5,
          create_time: 1700000000,
          author: { id: 1, name: "u1", name_show: "吧友1" },
        }])},
        page: {"req_num":30,"page_size":30,"current_page":1,"total_page":1}
      };
    </script>
  `;
  const pbHtml = `
    <script>var ctx = {page: {"req_num":30,"page_size":30,"current_page":1,"total_page":1}, forum_name: "数码", threadInfo: {"reply_num":5,"author":{"level_id":9}}};</script>
    <li tid="3001" fn="1" data-info='{"un":"lz","pid":3001,"floor_num":1,"name_show":"鹿目圆"}' class="j_post_list_item">
      <a class="user_name"><img src="//tb1.bdstatic.com/tb/cms/nickemoji/4-1.png" class="nicknameEmoji"/>鹿目圆</a>
      <div class="post_title_embed">测试主楼#(噗)</div>
      <div class="content">
        <br/><br/>
        正文含无alt表情<img src="https://tb2.bdstatic.com/tb/editor/images/client/image_emoticon25.png"/>
        和短代码#(滑稽)(#阴险)#(不存在)#(toString)
        和贴吧小图<img class="BDE_Smiley" data-src="//tb2.bdstatic.com/tb/editor/images/client/image_emoticon66.png"/>
        <br/><br/><br/><br/>
        <span class="wrap pbimgwapper"><div class="j_media_thumb_holder img_placeholder" data-url="http://imgsrc.baidu.com/forum/pic/item/photo.jpg"></div></span>
        <div class="quote">引用内容</div>
        <p>化学公式 H<sub>2</sub>O、m<sup>2</sup>、10<sup>-3</sup>、x<sup>n</sup></p>
        <hr/>
        <ol start="2"><li><p>第二步</p></li><li>第三步</li></ol>
        <pre><code>const s = "#(滑稽)";\n  return s;</code></pre>
        <table><tr><th>列A</th><th>列B</th></tr><tr><td>1</td><td>2</td></tr></table>
        <br/><br/>
      </div>
      <span class="list_item_time">刚刚</span>
    </li>
    <li tid="3002" fn="2" data-info='{"un":"u2","pid":3002,"floor_num":2,"name_show":"二楼"}' class="j_post_list_item">
      <div class="content">回复 <a href="/home/main?un= du七弟"> du七弟<img src="//tb1.bdstatic.com/tb/cms/nickemoji/1-25.png" class="nicknameEmoji"/></a> :<img src="https://tb2.bdstatic.com/tb/editor/images/client/image_emoticon3.png"/><img src="https://tb2.bdstatic.com/tb/editor/images/client/image_emoticon125.png"/></div>
      <span class="list_item_time">刚刚</span>
    </li>
  `;

  const plugin = loadTiebaPlugin(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/mo/q/frs") return { status: 200, headers: {}, body: frsHtml };
    if (pathname === "/mo/q/pb") return { status: 200, headers: {}, body: pbHtml };
    if (pathname === "/photo/bw/picture/guide") return { status: 200, headers: {}, body: JSON.stringify({ no: 0, data: { pic_list: {} } }) };
    throw new Error("Unexpected URL: " + request.url);
  });

  const forumPage = await plugin.capabilities.timeline.page(
    { timelineId: "forum:数码", parameters: { kw: "数码" }, page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  const hdBase = "https://cdn.jsdelivr.net/gh/microlong666/tieba_mobile_emotions@3492cf674c7596773d572708e5681603839c4b9b/";
  const cardHtml = forumPage.items[0].post.content.value;
  assert.ok(cardHtml.includes(`<emoji target="${hdBase}image_emoticon25.png" alt="#(滑稽)" />`));
  assert.ok(cardHtml.includes(`<emoji target="${hdBase}image_emoticon16.png" alt="#(阴险)" />`));
  assert.ok(cardHtml.includes(`<emoji target="${hdBase}image_emoticon66.png" alt="" />`));
  assert.ok(!cardHtml.includes("image_emoticon25<"), "does not leak raw emoticon ID text");

  const detail = await plugin.capabilities.post.detail({ key: { id: "88888", host: "tieba.baidu.com" } }, context);
  const main = detail.post;
  assert.equal(main.author.displayName, "鹿目圆");
  assert.equal(
    main.author.displayNameRichText?.value,
    '<emoji target="https://tb1.bdstatic.com/tb/cms/nickemoji/4-1.png" alt="" />鹿目圆',
  );
  const html = main.content.value;
  assert.ok(html.includes(`<emoji target="${hdBase}image_emoticon89.png" alt="#(噗)" />`));
  assert.ok(html.includes(`<emoji target="${hdBase}image_emoticon25.png" alt="#(滑稽)" />`));
  assert.ok(html.includes(`<emoji target="${hdBase}image_emoticon16.png" alt="#(阴险)" />`));
  assert.ok(html.includes(`<emoji target="${hdBase}image_emoticon66.png" alt="" />`));
  assert.ok(html.includes("#(不存在)#(toString)"));
  assert.ok(!html.includes("pbimgwapper") && !html.includes("img_placeholder"));
  assert.ok(!html.includes("<br/><br/><br/>") && !html.endsWith("<br/>"));
  assert.ok(html.includes("<blockquote>引用内容</blockquote>"));
  assert.ok(html.includes("H₂O、m²、10⁻³、x<small>n</small>"));
  assert.ok(html.includes("<center><small>———</small></center>"));
  assert.ok(html.includes("<p>2. 第二步</p><p>3. 第三步</p>"));
  assert.ok(html.includes("<blockquote><code>const s = &quot;#(滑稽)&quot;;<br/>&nbsp;&nbsp;return s;</code></blockquote>"));
  assert.ok(html.includes("<blockquote><p><b>列A | 列B</b></p><p>1 | 2</p></blockquote>"));
  assert.equal(main.media.length, 1);
  assert.equal(main.media[0].url, "https://imgsrc.baidu.com/forum/pic/item/photo.jpg");

  const replies = await plugin.capabilities.post.contextPage(
    { key: { id: "88888", host: "tieba.baidu.com" }, tabId: "all", filterId: "asc", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  const replyHtml = replies.items[0].post.content.value;
  assert.ok(replyHtml.includes('href="https://tieba.baidu.com/home/main?un=%20du七弟"'));
  assert.ok(replyHtml.includes('<emoji target="https://tb1.bdstatic.com/tb/cms/nickemoji/1-25.png" alt="" />'));
  assert.ok(replyHtml.includes(`<emoji target="${hdBase}image_emoticon3.png" alt="#(吐舌)" />`));
  assert.ok(replyHtml.includes('<emoji target="https://tb3.bdstatic.com/emoji/image_emoticon125@2x.png" alt="" />'));
});

test("C2: forum subtitles use known bios by UID, preserve views and avoid extra profile requests", async () => {
  const context = { scope: "guest", origin: "https://tieba.baidu.com", locale: "zh-Hans", credentialAvailable: false };
  const page = { direction: "refresh", limit: 20, parameters: {} };
  const user = { name: "test_user", name_show: "吧友", id: 567, level_id: 8 };
  const rows = [
    { tid: 1, title: "同一标题#(滑稽)", abstract: "同一标题#(滑稽)", author: user, view_num: 432 },
    { tid: 2, title: "同名用户", author: { name_show: "吧友", id: 568 }, view_num: "177" },
    { tid: 3, title: "带签名", author: { id: 569, name_show: "吧友", intro: "来自列表" }, view_num: 49 },
  ];
  let queries = 0;
  const plugin = loadTiebaPlugin(async ({ url }) => {
    const path = new URL(url).pathname;
    if (path === "/mo/q/frs") {
      return { status: 200, headers: {}, body: 'thread_list: ' + JSON.stringify(rows) + ', page: {"req_num":30,"total_page":1}' };
    }
    assert.equal(path, "/mo/q/search/user");
    queries++;
    return { status: 200, headers: {}, body: JSON.stringify({
      no: 0, data: { exactMatch: { ...user, intro: "喜欢摄影\n &amp; 旅行" } },
    }) };
  });
  const load = async (scope = context) => (await plugin.capabilities.timeline.page({
    timelineId: "forum:摄影", parameters: { kw: "摄影" }, page,
  }, scope)).items.map(item => item.post);
  const initial = await load();
  assert.equal(initial[0].authorSubtitle, "Lv.8 · 432 次浏览");
  assert.equal(initial[0].sourceChannel, undefined);
  assert.equal(initial[0].content.value.match(/<emoji /g).length, 1);
  assert.equal(initial[2].authorSubtitle, "来自列表");
  assert.equal(queries, 0);
  await plugin.capabilities.profile.byHandle({ handle: user.name }, context);
  const next = await load();
  assert.equal(next[0].authorSubtitle, "Lv.8 · 喜欢摄影 & 旅行");
  assert.equal(next[1].authorSubtitle, "177 次浏览");
  assert.equal((await load({ ...context, accountId: "different" }))[0].authorSubtitle, "Lv.8 · 432 次浏览");
  await plugin.__flare.storage.open("options").write({ set: { showSignatures: false, showLevels: false } });
  assert.equal((await load())[0].authorSubtitle, "432 次浏览");
  assert.equal(queries, 1);
});
