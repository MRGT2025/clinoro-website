import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { filterBlogPosts, normalizeBlogSearch, suggestBlogSearch } from "../lib/blog-search.mjs";
import { prepareBlogReferences } from "../lib/blog-references.mjs";
import { inspectDailyPost, marketForDate, tehranDate, verifyLive } from "../scripts/verify-daily-blog.mjs";
import { formatPersianDate } from "../lib/persian-format.ts";

test("public dates follow Tehran midnight independently of server timezone", () => {
  assert.equal(formatPersianDate("2026-11-18T20:29:59Z"), formatPersianDate("2026-11-18T00:00:00+03:30"));
  assert.equal(formatPersianDate("2026-11-18T20:30:00Z"), formatPersianDate("2026-11-19T00:00:00+03:30"));
  assert.notEqual(formatPersianDate("2026-11-18T20:29:59Z"), formatPersianDate("2026-11-18T20:30:00Z"));
});

test("daily publication uses Tehran midnight and calendar parity even after a missed run", () => {
  assert.equal(tehranDate(new Date("2026-10-25T20:29:59Z")), "2026-10-25");
  assert.equal(tehranDate(new Date("2026-10-25T20:30:00Z")), "2026-10-26");
  assert.equal(marketForDate("2026-08-14"), "iran");
  assert.equal(marketForDate("2026-10-26"), "global");
  assert.equal(marketForDate("2026-10-27"), "iran");
  assert.throws(() => marketForDate("2026-02-30"));
});

test("a missed day or invalid daily source cannot be mistaken for publication", async () => {
  const source = await readFile(new URL("../lib/daily-blog-posts-2026-10-26.ts", import.meta.url), "utf8");
  assert.equal(inspectDailyPost(undefined, "2026-10-26").status, "needs_publication");
  assert.equal(inspectDailyPost(source, "2026-10-26").status, "source_ready");
  assert.equal(inspectDailyPost(source, "2026-10-27").status, "source_invalid");
  assert.equal(inspectDailyPost(source + source, "2026-10-26").status, "source_invalid");
  assert.equal(inspectDailyPost(source.replace("+03:30", "Z"), "2026-10-26").status, "source_invalid");
  assert.equal(inspectDailyPost(source.replace("جهانی؛", "ایران؛"), "2026-10-26").status, "source_invalid");
});

test("daily recovery requires the current article, all discovery routes, image and metadata", async () => {
  const source = await readFile(new URL("../lib/daily-blog-posts-2026-10-26.ts", import.meta.url), "utf8");
  const post = inspectDailyPost(source, "2026-10-26");
  const url = `https://clinoromedical.com/blog/${post.slug}`;
  const article = `${post.title} ${post.publishedTime}<link rel="canonical" href="${url}"/><meta property="og:url" content="${url}"/><script>{"@type":"Article","datePublished":"${post.publishedTime}"}</script><div class="blog-article-body">مقاله</div><section class="blog-references"><p><a href="https://example.org/a">A</a><a href="https://example.org/b">B</a></p></section>`;
  const pages = new Map([[`/blog/${post.slug}`, article], ["/blog", `/blog/${post.slug}`], ["/", `/blog/${post.slug}`], ["/sitemap.xml", `<loc>${url}</loc>`]]);
  const fetcher = async target => {
    const path = new URL(target).pathname;
    return path === post.image ? new Response(new Uint8Array([1]), { headers: { "content-type": "image/webp" } }) : new Response(pages.get(path) ?? "missing");
  };
  assert.equal((await verifyLive(post, { fetcher })).status, "verified");
  pages.set("/sitemap.xml", `<loc>${url}</loc><loc>${url}</loc>`);
  assert.equal((await verifyLive(post, { fetcher })).status, "pending_deployment");
  pages.set("/sitemap.xml", `<loc>${url}</loc>`);
  assert.equal((await verifyLive(post, { fetcher: async target => target.endsWith(post.image) ? new Response("missing", { status: 404 }) : fetcher(target) })).status, "pending_deployment");
  assert.equal((await verifyLive({ status: "needs_publication" }, { fetcher: () => { throw new Error("must not fetch"); } })).status, "needs_publication");
});

test("article references move external links to the bibliography while keeping prose and internal CTAs",()=>{
  const result=prepareBlogReferences("بر اساس [راهنمای WHO](https://www.who.int/guide)، تجهیز را بررسی کنید.\n\n[مشاوره Clinoro](/contact)",[{title:"WHO — راهنمای اصلی",url:"https://www.who.int/guide"}]);
  assert.equal(result.content,"بر اساس راهنمای WHO، تجهیز را بررسی کنید.\n\n[مشاوره Clinoro](/contact)");
  assert.deepEqual(result.sources,[{title:"WHO — راهنمای اصلی",url:"https://www.who.int/guide"}]);
});

test("reference extraction preserves query strings, balanced parentheses and all evidence without duplicates",()=>{
  const result=prepareBlogReferences("[ISO](https://example.org/standard(v2)) و [بخش دوم](https://example.org/standard(v2)#section). https://fda.gov/device?id=FYD&view=full،",[{title:"استاندارد",url:"https://example.org/standard(v2)"}]);
  assert.match(result.content,/ISO و بخش دوم/);
  assert.doesNotMatch(result.content,/https?:\/\//);
  assert.deepEqual(result.sources.map(source=>source.url),["https://example.org/standard(v2)","https://fda.gov/device?id=FYD&view=full"]);
});

test("future pasted HTML, autolinks and reference-style links share the same final bibliography",()=>{
  const result=prepareBlogReferences('<a href="https://example.org/a">راهنمای اصلی</a> و [راهنمای دوم][ref].\n\n[ref]: https://example.org/b\n\n<https://example.org/c>\n\nپایان', [{title:"نامعتبر",url:"javascript:alert(1)"}]);
  assert.doesNotMatch(result.content,/https?:|<a |\[ref\]/);
  assert.match(result.content,/راهنمای اصلی و راهنمای دوم/);
  assert.equal(result.sources.length,3);
  assert.equal(result.sources.find(source=>source.url.endsWith('/b')).title,'راهنمای دوم');
});

test("named references without a URL remain plain citations and empty placeholders disappear",()=>{
  const result=prepareBlogReferences("متن مقاله",[{title:"مرجع چاپی",url:""},{title:"مرجع چاپی",url:""},{title:"",url:""}]);
  assert.equal(result.content,"متن مقاله");
  assert.deepEqual(result.sources,[{title:"مرجع چاپی",url:""}]);
});

const searchExamples = [
  {slug:"mri",title:"خرید MRI؛ آزمون تصویربرداری",category:"جهانی؛ تصویربرداری",excerpt:"پذیرش دستگاه و خدمات"},
  {slug:"lab",title:"خرید آنالایزر آزمایشگاهی ۲۰۲۶",category:"آزمایشگاه",excerpt:"کالیبراسیون و کیفیت"},
  {slug:"chair",title:"خرید صندلی دندان‌پزشکی",category:"یونیت دندان‌پزشکی",excerpt:"صندلی برقی و نگهداری"},
];

test("blog search normalizes Persian variants, digits, casing and half-spaces",()=>{
  assert.equal(normalizeBlogSearch("پزشكي ٢٠٢٦"),normalizeBlogSearch("پزشکی ۲۰۲۶"));
  assert.deepEqual(filterBlogPosts(searchExamples,"mRi").map(post=>post.slug),["mri"]);
  assert.deepEqual(filterBlogPosts(searchExamples,"دندانپزشكي").map(post=>post.slug),["chair"]);
  assert.deepEqual(filterBlogPosts(searchExamples,"آزمایشگاهی 2026").map(post=>post.slug),["lab"]);
});

test("blog search combines topic with all query words and supports an empty result",()=>{
  assert.equal(filterBlogPosts(searchExamples,"","all").length,3);
  assert.deepEqual(filterBlogPosts(searchExamples,"خرید","lab").map(post=>post.slug),["lab"]);
  assert.deepEqual(filterBlogPosts(searchExamples,"MRI","lab"),[]);
  assert.deepEqual(filterBlogPosts(searchExamples,"MRI گارانتی"),[]);
});

test("blog autocomplete stays bounded and suggests only matching existing articles and words",()=>{
  assert.deepEqual(suggestBlogSearch(searchExamples,""),[]);
  const suggestions=suggestBlogSearch(searchExamples,"ازما","lab");
  assert.ok(suggestions.length>0&&suggestions.length<=6);
  assert.ok(suggestions.some(item=>item.kind==="article"&&item.id==="lab"));
  assert.ok(suggestions.some(item=>item.kind==="keyword"&&item.value.startsWith("آزمایش")));
  assert.ok(suggestions.every(item=>item.kind!=="article"||item.id==="lab"));
  assert.deepEqual(suggestBlogSearch(searchExamples,"zzzz"),[]);
});

const workerUrl = new URL("../dist/server/index.js", import.meta.url);
workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
const { default: worker } = await import(workerUrl.href);
const env = {
  ASSETS: {
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const assetFiles = {
        "/assets/patient-monitor.webp": "../public/assets/patient-monitor.webp",
        "/assets/clinoro-logo-primary.webp": "../public/assets/clinoro-logo-primary.webp",
      };
      const file = assetFiles[path];
      if (!file) return new Response("Not found", { status: 404 });
      return new Response(await readFile(new URL(file, import.meta.url)), {
        headers: { "content-type": "image/webp" },
      });
    },
  },
};
const context = { waitUntil() {}, passThroughOnException() {} };
const request = (path) =>
  worker.fetch(
    new Request(`http://localhost${path}`, {
      headers: { accept: "text/html" },
    }),
    env,
    context,
  );



test("Iranian domain permanently redirects to the canonical host", async () => {
  for (const hostname of ["clinoromedical.ir", "www.clinoromedical.ir"]) {
    const response = await worker.fetch(
      new Request(
        `https://${hostname}/blog/iran-patient-monitor-procurement-acceptance?ref=ir`,
      ),
      env,
      context,
    );
    assert.equal(response.status, 308);
    assert.equal(
      response.headers.get("location"),
      "https://clinoromedical.com/blog/iran-patient-monitor-procurement-acceptance?ref=ir",
    );
  }
});

test("RFQ endpoint validates and stores a real submission", async () => {
  const inserts = [];
  const db = {
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          return sql.startsWith("SELECT COUNT") ? { total: 0 } : null;
        },
        async run() {
          if (sql.startsWith("INSERT INTO rfq_submissions"))
            inserts.push({ sql, args: this.args });
          return { meta: { changes: 1 } };
        },
        async all() {
          return { results: [] };
        },
      };
      return statement;
    },
    async batch() {
      return [];
    },
  };
  const response = await worker.fetch(
    new Request("http://localhost/api/rfq", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({
        name: "کاربر آزمایشی",
        organization: "مرکز تست",
        phone: "+98 913 000 0000",
        email: "test@example.com",
        topic: "استعلام محصول",
        productSlug: "icu-patient-monitor",
        city: "اصفهان",
        quantity: "2",
        timeline: "۱ تا ۳ ماه",
        message: "درخواست آزمایشی معتبر برای بررسی فنی محصول",
        consent: true,
        website: "",
        sourceUrl: "http://localhost/contact",
      }),
    }),
    { ...env, DB: db },
    context,
  );
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.match(result.reference, /^CLN-\d{6}-[A-F0-9]{6}$/);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].args[4], "کاربر آزمایشی");
});

test("home exposes production SEO and security metadata", async () => {
  const response = await request("/");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'self'/,
  );
  assert.doesNotMatch(html, /codex-preview/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /Organization/);
  assert.match(html, /WebSite/);
  assert.match(html, /SearchAction/);
  assert.match(html, /clinoro-global-96-20260814/);
  assert.match(html, /rel="canonical" href="https:\/\/clinoromedical\.com\/"/);
  assert.match(html, /clinoro-hero-prism\.webp/);
  assert.match(html, /clinoro-logo-primary\.png/);
  assert.match(html, /clinoro-mark-primary\.png/);
  assert.match(html, /لوگوی Clinoro با نشانه پالس پزشکی و درگاه تجارت/);
  assert.doesNotMatch(html, /class="brand-intro"/);
  assert.doesNotMatch(html, /clinoro-logo-minimal-grey\.png/);
});

test("manifest and document icons use the final Clinoro app mark", async () => {
  const response = await request("/manifest.webmanifest");
  const manifest = await response.json();
  assert.equal(response.status, 200);
  assert.equal(manifest.theme_color, "#081f3a");
  assert.equal(manifest.icons[0].src, "/assets/clinoro-app-icon.png");
  assert.match(manifest.icons[0].purpose, /maskable/);
});

test("catalog links to real product detail pages", async () => {
  const response = await request("/products");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /\/products\/icu-patient-monitor/);
  assert.match(html, /patient-monitor\.webp/);
  assert.match(html, /تصویر مرجع/);
  assert.match(html, /مقایسه برای تصمیم خرید/);
  assert.match(html, /تا سه تجهیز را کنار هم بگذارید/);
  assert.match(html, /product-card-actions/);
  assert.match(html, /BUYER DECISION PROFILE/);
  assert.match(html, /کاتالوگ را بر اساس تصمیم خرید خودتان ببینید/);
  assert.match(html, /"@type":"ItemList"/);
  assert.match(html, /پوشش اطلاعات/);
});

test("design studio and responsive block canvas are wired to the shared content model", async () => {
  const [editor, contentModel, renderer, css] = await Promise.all([
    readFile(new URL("../app/admin/admin-editor.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/site-content.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/custom-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(editor, /طراحی سایت/);
  assert.match(editor, /پیش‌نمایش زنده ادیت/);
  assert.match(editor, /onDragStart/);
  assert.match(editor, /پنهان در موبایل/);
  assert.match(editor, /Undo · Ctrl\/⌘ \+ Z/);
  assert.match(editor, /شدت موشن/);
  assert.match(editor, /تنظیم مستقل موبایل و تبلت/);
  assert.match(editor, /کتابخانه تم‌های خودتان/);
  assert.match(editor, /نسخه بین‌المللی/);
  assert.match(editor, /نسخه‌ها و انتشار/);
  assert.match(editor, /ذخیره پیش‌نویس/);
  assert.match(editor, /انتشار سایت/);
  assert.match(editor, /پیش‌نویس منتشرنشده/);
  assert.match(editor, /preview-inline-edit/);
  assert.match(contentModel, /schemaVersion:\s*19/);
  assert.match(contentModel, /ProductInternational/);
  assert.match(contentModel, /ProductInternationalProcurement/);
  assert.match(contentModel, /ProductProcurement/);
  assert.match(contentModel, /saveDraftSiteContent/);
  assert.match(contentModel, /stripCodeInjections/);
  assert.match(contentModel, /faFont:/);
  assert.match(contentModel, /mediaAspect:/);
  assert.match(contentModel, /mobileTitleSize:/);
  assert.match(contentModel, /backgroundStyle:/);
  assert.match(contentModel, /designLibrary:/);
  assert.match(renderer, /cms-hide-mobile/);
  assert.match(renderer, /cms-layout-/);
  assert.match(renderer, /block-mobile-title-size/);
  assert.match(css, /data-card-style="outline"/);
  assert.match(css, /\.compare-dialog/);
  assert.match(css, /\.decision-studio/);
  assert.match(css, /\.trust-protocol/);
  assert.match(css, /\.decision-pack-workspace/);
  assert.match(css, /\.global-hero/);
  assert.match(css, /\.revision-list/);
});

test("admin publishing workflow persists drafts and recoverable revisions", async () => {
  const [contentRoute, revisionRoute, revisionStore, migration] = await Promise.all([
    readFile(new URL("../app/api/admin/content/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/admin/revisions/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/content-revisions.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0004_brainy_puma.sql", import.meta.url), "utf8"),
  ]);
  assert.match(contentRoute, /mode===\"draft\"/);
  assert.match(contentRoute, /publishContentRevision/);
  assert.match(contentRoute, /normalizeSiteContent/);
  assert.match(revisionStore, /db\.prepare\(upsert\)\.bind\("primary"/);
  assert.match(revisionStore, /db\.prepare\(upsert\)\.bind\("draft"/);
  assert.match(revisionRoute, /getContentRevision/);
  assert.match(revisionRoute, /stripCodeInjections/);
  assert.match(revisionStore, /LIMIT 40/);
  assert.match(migration, /CREATE TABLE `content_revisions`/);
  assert.match(migration, /content_revisions_created_at_idx/);
});

test("home renders the interactive decision and documented trust layers", async () => {
  const response = await request("/");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /CLINORO DECISION STUDIO/);
  assert.match(html, /قبل از دیدن کاتالوگ، مسیر خرید را روشن کنید/);
  assert.match(html, /VERIFIED PROCUREMENT PROTOCOL/);
  assert.match(html, /اعتماد، یک ادعا نیست؛ یک زنجیره قابل پیگیری است/);
  assert.match(html, /مرکز اسناد و اعتماد/);
});

test("document titles carry the Clinoro brand exactly once", async () => {
  const paths = [
    "/products/icu-patient-monitor",
    "/credentials",
    "/blog/qmsr-supplier-quality-2026",
    "/privacy",
    "/terms",
  ];
  for (const path of paths) {
    const response = await request(path);
    const html = await response.text();
    assert.equal(response.status, 200, path);
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? "";
    assert.match(title, /Clinoro/, path);
    assert.doesNotMatch(title, /Clinoro\s*\|\s*Clinoro/i, path);
    assert.equal((title.match(/Clinoro/gi) ?? []).length, 1, path);
  }
});

test("blog posts are present in initial HTML without client-side filtering", async () => {
  const response = await request("/blog");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.equal((html.match(/<article class="blog-card/g) ?? []).length, 128);
  assert.match(html, /هر شات باید قابل‌دفاع باشد؛ ۱۰ شرط خرید رادیوگرافی داخل‌دهانی در ایران/);
  assert.match(html, /باتری روشن، انتقال ایمن نیست؛ ۱۰ شرط خرید ونتیلاتور ترانسپورت/);
  assert.match(html, /تصویر خوب، دز درست نیست؛ ۱۰ شرط خرید رادیوگرافی دیجیتال سیار در ایران/);
  assert.match(html, /فرمول بیشتر، لنز دقیق‌تر نیست؛ ۱۰ شرط خرید بیومتر اپتیکال چشم‌پزشکی/);
  assert.match(html, /پرینت یک‌خطی کافی نیست؛ ۱۰ شرط خرید اتورفراکتومتر–کراتومتر در ایران/);
  assert.match(html, /تصویر دمو، کیفیت بالینی نیست؛ ۱۰ شرط خرید و تحویل دستگاه سونوگرافی در ایران/);
  assert.match(html, /سامانه PCR را با تعداد چاهک نخرید؛ ۱۰ شرط خرید جهانی تشخیص مولکولی/);
  assert.match(html, /دمای خروجی، دمای بیمار نیست؛ هشت شرط خرید گرم‌کنندهٔ بیمار/);
  assert.match(html, /تعداد کانال، درمان بهتر نیست؛ ۱۲ آزمون خرید دستگاه الکتروتراپی در ایران/);
  assert.match(html, /فشار روی نمایشگر کافی نیست؛ ۱۲ آزمون خرید CPAP و APAP برای درمان آپنه خواب/);
  assert.match(html, /اسکن سریع، OCT بهتر نیست؛ ۱۲ آزمون خرید و پذیرش OCT چشم‌پزشکی در ایران/);
  assert.match(html, /فلگ بیشتر، CBC بهتر نیست؛ ۱۲ آزمون خرید سل‌کانتر در ایران/);
  assert.match(html, /مکش روی کاتالوگ کافی نیست؛ ۱۲ آزمون خرید دودگیر جراحی/);
  assert.match(html, /دمای درست کافی نیست؛ ۱۲ آزمون خرید Heater‑Cooler جراحی قلب/);
  assert.match(html, /ظاهر براق کافی نیست؛ ۱۲ آزمون خرید یونیت دندان‌پزشکی در ایران/);
  assert.match(html, /یک PDF کافی نیست؛ ۱۲ آزمون اطلاعات سازنده پس از ISO 20417:2026/);
  assert.match(html, /دو بازو کافی نیست؛ ۱۲ آزمون خرید پندنت پزشکی در ایران پیش از ویرایش ۲۰۲۶/);
  assert.match(html, /فقط RPM و دبی نخرید؛ ۱۲ آزمون خرید و آمادگی ECMO در ایران/);
  assert.match(html, /بزرگ‌نمایی بیشتر، دید بهتر نیست؛ ۱۲ آزمون خرید میکروسکوپ جراحی/);
  assert.match(html, /فقط نرخ خلأ نخرید؛ ۱۲ آزمون خرید دستگاه فیکو و ویترکتومی در ایران/);
  assert.match(html, /مگاولتاژ بیشتر، درمان بهتر نیست؛ ۱۲ آزمون خرید Linac و IGRT/);
  assert.match(html, /وُکسل کوچک، تصویر بهتر نیست؛ ۱۲ آزمون خرید CBCT دندان‌پزشکی در ایران/);
  assert.match(html, /عدد T‑score کافی نیست؛ ۱۲ آزمون خرید و پذیرش دستگاه DXA/);
  assert.match(html, /عدد پیکسل کافی نیست؛ ۱۲ آزمون خرید C‑arm سیار در ایران/);
  assert.match(html, /عدد لیتر‌بر‌دقیقه کافی نیست؛ ۱۲ آزمون خرید اکسیژن‌ساز پس از استاندارد ۲۰۲۶/);
  assert.match(html, /موج تمیز در دمو کافی نیست؛ ۱۲ آزمون خرید EMG\/NCS در ایران/);
  assert.match(html, /مدت ثبت، مدت دادهٔ قابل‌تفسیر نیست؛ ۱۲ آزمون خرید هولتر ECG و Patch/);
  assert.match(html, /عدد سرعت هوا کافی نیست؛ ۱۲ آزمون خرید کابینت ایمنی زیستی Class II در ایران/);
  assert.match(html, /چرخه کامل، ابزار تمیز نیست؛ ۱۲ آزمون خرید واشر-دیس‌اینفکتور CSSD/);
  assert.match(html, /تعداد کانال بیشتر، EEG بهتر نیست؛ ۱۲ آزمون خرید الکتروانسفالوگراف در ایران/);
  assert.match(html, /کارتریج ارزان، نتیجه ارزان نیست؛ ۱۲ آزمون خرید آنالایزر گاز خون/);
  assert.match(html, /تعداد لید کافی نیست؛ ۱۲ آزمون خرید دستگاه ECG دوازده‌لید در ایران/);
  assert.match(html, /یک عدد EtCO₂ کافی نیست؛ ۱۲ آزمون خرید و پذیرش کاپنوگراف/);
  assert.match(html, /عدد میکرووات کافی نیست؛ ۱۲ آزمون خرید فتوتراپی نوزاد در ایران/);
  assert.match(html, /عدد SUV روی بروشور کافی نیست؛ ۱۲ آزمون خرید و پذیرش PET\/CT/);
  assert.match(html, /لوکس بیشتر، دید بهتر نیست؛ ۱۲ آزمون خرید چراغ جراحی/);
  assert.match(html, /تحمل وزن روی کاتالوگ کافی نیست؛ ۱۲ آزمون خرید تخت جراحی در ایران/);
  assert.match(html, /دمای نمایشگر کافی نیست؛ ۱۲ آزمون خرید یخچال و فریزر پزشکی/);
  assert.match(html, /فقط تصویر 4K نخرید؛ ۱۲ آزمون خرید برج آندوسکوپی/);
  assert.match(html, /عدد ۹۹٪ روی نمایشگر مدرک نیست/);
  assert.match(html, /RPM بالاتر، سانتریفیوژ بهتر نیست/);
  assert.match(html, /فقط وات و طول موج نخرید؛ ۱۲ آزمون خرید لیزر پزشکی/);
  assert.match(html, /توموسنتز روی بروشور کافی نیست/);
  assert.match(html, /وات روی نمایشگر کافی نیست؛ ۱۲ آزمون خرید الکتروکوتر در ایران/);
  assert.match(html, /تعداد پروب بیشتر یعنی خرید بهتر نیست؛ ۱۲ آزمون سونوگرافی پیش از تحویل/);
  assert.match(html, /عدد ژول کافی نیست؛ ۱۲ آزمون خرید دفیبریلاتور و AED در ایران/);
  assert.match(html, /قابلیتی نخرید که فردا خاموش شود؛ ۱۲ بند لایسنس و خروج تجهیزات پزشکی/);
  assert.match(html, /فقط دستگاه بیهوشی نخرید؛ ۱۲ آزمون ورک‌استیشن پیش از اولین عمل در ایران/);
  assert.match(html, /مانیتور ICU را با تعداد پارامتر نخرید؛ ۱۲ آزمون خرید و تحویل در ایران/);
  assert.match(html, /قیمت مگنت، قیمت پروژه نیست؛ ۱۲ کنترل خرید MRI پیش از اولین اسکن/);
  assert.match(html, /مود بیشتر، ونتیلاتور بهتر نیست؛ ۱۲ آزمون خرید و تحویل در ایران/);
  assert.match(html, /ربات جراحی خودش جراحی نمی‌کند؛ ۱۲ کنترل خرید پیش از اولین عمل/);
  assert.match(html, /آبِ خوب، آپشن نیست؛ ۱۲ کنترل خرید دستگاه دیالیز و RO در ایران/);
  assert.match(html, /دستگاه رایگان نیست؛ ۱۲ بند قرارداد Reagent Rental برای آزمایشگاه/);
  assert.match(html, /فقط اتوکلاو نخرید؛ ۱۲ کنترل خرید استریلایزر بخار و CSSD در ایران/);
  assert.match(html, /AI Act عقب افتاد، ریسک خرید نه؛ ۱۲ مدرک/);
  assert.match(html, /اول اتاق، بعد دستگاه؛ ۱۲ کنترل خرید CT و رادیولوژی در ایران/);
  assert.match(html, /استوک، دست‌دوم یا Refurbished؟ ۱۲ کنترل/);
  assert.match(html, /تجهیز بیمارستانی را به خانه نبرید؛ ۱۲ کنترل خرید/);
  assert.match(html, /HL7\/FHIR روی بروشور کافی نیست؛ ۱۲ آزمون اتصال/);
  assert.match(html, /برق، ارت و UPS تجهیزات پزشکی در ایران؛ ۱۲ آزمون/);
  assert.match(html, /eIFU تجهیزات پزشکی در اروپا؛ ۱۰ کنترل خرید/);
  assert.match(html, /خدمات پس از فروش تجهیزات پزشکی در ایران؛ ۱۲ بند قرارداد/);
  assert.match(html, /انبار تجهیزات پزشکی در ایران؛ ۱۲ کنترل/);
  assert.match(html, /هر صدایی هشدار حیاتی نیست؛ ۱۰ کنترل/);
  assert.match(html, /اکسیژن‌ساز بیمارستانی در ایران؛ ۱۲ کنترل/);
  assert.match(html, /تجهیز پزشکی امانی وارد اتاق عمل می‌شود/);
  assert.match(html, /کالیبراسیون تجهیزات پزشکی در ایران؛ ۹ کنترل/);
  assert.match(html, /تجهیز پزشکی را چه زمانی از رده خارج کنیم؟/);
  assert.match(html, /خرید تجهیزات پزشکی در ایران؛ ۱۰ مدرک/);
  assert.match(html, /دستگاه پزشکی مبتنی بر AI بعداً تغییر می‌کند/);
  assert.match(html, /تعمیر یا بازساخت؟ ۱۱ بند حیاتی/);
  assert.match(html, /خرابی تجهیز را فقط تعمیر نکنید/);
  assert.match(html, /EUDAMED از مه ۲۰۲۶ اجباری شد/);
  assert.match(html, /آنالایزر آزمایشگاهی را تحویل گرفتید/);
  assert.match(html, /کمبود تجهیزات پزشکی در ۲۰۲۶/);
  assert.match(html, /خرید تجهیز چندبارمصرف بدون برنامه بازفرآوری/);
  assert.match(html, /QMSR از ۲۰۲۶ اجرایی شد/);
  assert.match(html, /از اکسل تا CMMS/);
  assert.match(html, /ثبت تجهیزات پزشکی در بریتانیای کبیر/);
  assert.match(html, /WHO Listed Authorities برای تجهیزات پزشکی/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-label="جست‌وجو در مقاله‌ها"/);
  assert.match(html, /aria-label="فیلتر موضوع مقاله‌ها"/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /class="blog-filter-chip/);
  assert.doesNotMatch(html, /هنوز مطلبی منتشر نشده است/);
});

test("shared client search index excludes full blog payload while retaining published titles", async () => {
  const response = await request("/services");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /فقط تصویر 4K نخرید؛ ۱۲ آزمون خرید برج آندوسکوپی/);
  assert.match(html, /مکش روی کاتالوگ کافی نیست؛ ۱۲ آزمون خرید دودگیر جراحی/);
  assert.doesNotMatch(
    html,
    /برج آندوسکوپی بدون اسکوپ سازگار، شست‌وشوی اعتبارسنجی‌شده/,
  );
  assert.doesNotMatch(html, /ISO\/DIS 15883-4/);
});

test("all reveal content stays visible without JavaScript or an observer", async () => {
  const css = await readFile(
    new URL("../app/globals.css", import.meta.url),
    "utf8",
  );
  const experience = await readFile(
    new URL("../app/experience.tsx", import.meta.url),
    "utf8",
  );
  const intro = await readFile(
    new URL("../app/brand-intro.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /\.motion-ready \.motion-section,\.motion-ready \[data-reveal\]\{opacity:1;visibility:visible;transform:none;filter:none;scale:1/,
  );
  assert.doesNotMatch(
    css,
    /\.motion-ready \.motion-section,\.motion-ready \[data-reveal\]\{[^}]*opacity:0/,
  );
  assert.doesNotMatch(experience, /IntersectionObserver/);
  assert.match(intro, /sessionStorage\.setItem\(INTRO_KEY,"seen"\)/);
  assert.match(intro, /prefers-reduced-motion: reduce/);
});

test("new Clinoro V35 article renders complete server HTML", async () => {
  const response = await request("/blog/mhra-device-registration-2026");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /تفاوت «عرضه به بازار» و «به‌خدمت‌گیری»/);
  assert.match(html, /چک‌لیست عملی برای پرونده تأمین/);
  assert.match(html, /راهنمای ثبت تجهیزات پزشکی MHRA/);
});

test("daily QMSR article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/qmsr-supplier-quality-2026");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ مدرکی که باید در ارزیابی بررسی شوند/);
  assert.match(html, /توافق کیفیت را از قرارداد تجاری جدا نکنید/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /qmsr-quality-system-2026\.jpg/);
  assert.match(html, /CC BY 2\.0/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-27T08:05:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/qmsr-supplier-quality-2026"/,
  );
});

test("daily WHO CMMS article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/medical-device-cmms-who-2025");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /شناسنامه حداقلی هر تجهیز/);
  assert.match(html, /برنامه عملی برای شروع/);
  assert.match(
    html,
    /href="\/blog\/medical-equipment-total-cost-of-ownership"/,
  );
  assert.match(html, /medical-device-cmms-who-2025\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-cmms-who-2025"/,
  );
});

test("daily supply resilience article includes complete SSR content, current sources and local image", async () => {
  const response = await request(
    "/blog/medical-device-shortage-continuity-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /هشت داده‌ای که هر قلم بحرانی باید داشته باشد/);
  assert.match(html, /سناریوی ۳۰، ۶۰ و ۹۰ روزه/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /medical-device-supply-resilience-2026\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-28T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-shortage-continuity-2026"/,
  );
});

test("daily reusable-device article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/reusable-device-reprocessing");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۴ سؤال پیش از امضای قرارداد/);
  assert.match(html, /ظرفیت واقعی CSSD را محاسبه کنید/);
  assert.match(html, /href="\/products\/medical-autoclave"/);
  assert.match(html, /reusable-device-reprocessing\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-28T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/reusable-device-reprocessing"/,
  );
});

test("daily EUDAMED article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/eudamed-procurement-2026");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۰ کنترل پیش از قرارداد/);
  assert.match(html, /یک ماتریس ساده برای پرونده تأمین/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /eudamed-procurement-2026\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-29T07:59:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/eudamed-procurement-2026"/,
  );
});

test("daily laboratory acceptance article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/lab-analyzer-acceptance");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ آزمون و کنترل پیش از Go-Live/);
  assert.match(html, /معیار قبولی را قبل از نتیجه بنویسید/);
  assert.match(html, /href="\/products\/hematology-analyzer"/);
  assert.match(html, /lab-analyzer-acceptance\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-29T07:59:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/lab-analyzer-acceptance"/,
  );
});

test("daily servicing article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/servicing-vs-remanufacturing");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۱ بند حیاتی در قرارداد سرویس/);
  assert.match(html, /آزمون شش‌سؤالی پیش از صدور سفارش کار/);
  assert.match(
    html,
    /href="\/blog\/connected-medical-device-cybersecurity-checklist-2026"/,
  );
  assert.match(html, /servicing-vs-remanufacturing\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-30T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/servicing-vs-remanufacturing"/,
  );
});

test("daily adverse-event article includes complete SSR content, SEO and licensed local image", async () => {
  const response = await request("/blog/medical-device-adverse-event-file");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ داده‌ای که پرونده باید داشته باشد/);
  assert.match(html, /یک گردش‌کار پنج‌مرحله‌ای/);
  assert.match(html, /href="\/blog\/medical-device-cmms-who-2025"/);
  assert.match(html, /medical-device-adverse-event-file\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /\"@type\":\"Article\"/);
  assert.match(html, /2026-07-30T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-adverse-event-file"/,
  );
});

test("daily Iran procurement article includes complete SSR content, Iranian primary sources and licensed local image", async () => {
  const response = await request("/blog/iran-medical-device-procurement");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۰ مدرک پیش از پرداخت و تحویل/);
  assert.match(html, /سه نقطه توقف در فرآیند خرید/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /fdo\.tums\.ac\.ir/);
  assert.match(html, /iran-medical-device-procurement\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-07-31T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-device-procurement"/,
  );
});

test("daily AI PCCP article includes complete SSR content, international primary sources and licensed local image", async () => {
  const response = await request("/blog/ai-device-pccp-procurement");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۹ سؤال پیش از امضای قرارداد/);
  assert.match(html, /پیوست تغییر نرم‌افزار در قرارداد/);
  assert.match(html, /href="\/blog\/ai-medical-imaging-procurement-checklist"/);
  assert.match(
    html,
    /predetermined-change-control-plan-artificial-intelligence/,
  );
  assert.match(html, /ai-device-pccp-procurement\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-07-31T08:01:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/ai-device-pccp-procurement"/,
  );
});

test("daily Iran calibration article includes complete SSR content, Iranian official sources and licensed local image", async () => {
  const response = await request("/blog/iran-medical-device-calibration");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۹ کنترل برای یک برنامه قابل‌دفاع/);
  assert.match(html, /حداقل اقلام گزارش تحویلی/);
  assert.match(html, /href="\/blog\/medical-device-cmms-who-2025"/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /sthn\.tums\.ac\.ir/);
  assert.match(html, /vc-food-drug\.kums\.ac\.ir/);
  assert.match(html, /iran-medical-device-calibration\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-01T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-device-calibration"/,
  );
});

test("daily decommissioning article includes complete SSR content, international primary sources and licensed local image", async () => {
  const response = await request("/blog/medical-device-decommissioning");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۰ گام برای خروج ایمن و قابل‌پیگیری/);
  assert.match(html, /چهار خط قرمز/);
  assert.match(
    html,
    /href="\/blog\/connected-medical-device-cybersecurity-checklist-2026"/,
  );
  assert.match(html, /who\.int\/publications\/i\/item\/9789241517041/);
  assert.match(html, /Managing_medical_devices\.pdf/);
  assert.match(html, /medical-device-decommissioning\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-01T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-decommissioning"/,
  );
});

test("daily Iran oxygen-concentrator article includes complete SSR content, Iranian official sources and licensed local image", async () => {
  const response = await request("/blog/iran-hospital-oxygen-concentrator");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ کنترل برای بهره‌برداری قابل‌دفاع/);
  assert.match(html, /سه سطح اقدام برای نتیجه نامطلوب/);
  assert.match(html, /href="\/blog\/medical-device-cmms-who-2025"/);
  assert.match(html, /ta\.mui\.ac\.ir/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /iran-hospital-oxygen-concentrator\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-02T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-hospital-oxygen-concentrator"/,
  );
});

test("daily loan-medical-device article includes complete SSR content, current international sources and licensed local image", async () => {
  const response = await request("/blog/loan-medical-device-control");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ کنترل پیش از ورود به چرخه بالینی/);
  assert.match(html, /چه زمانی دستگاه امانی را نپذیریم؟/);
  assert.match(
    html,
    /href="\/blog\/medical-equipment-total-cost-of-ownership"/,
  );
  assert.match(html, /shtm-01-08-v1-sept-2025\.pdf/);
  assert.match(html, /Managing_medical_devices\.pdf/);
  assert.match(html, /loan-medical-device-control\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-02T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/loan-medical-device-control"/,
  );
});

test("daily Iran warehouse article includes complete SSR content, Iranian official sources and licensed local image", async () => {
  const response = await request("/blog/iran-medical-device-warehouse");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ کنترل برای یک انبار قابل‌دفاع/);
  assert.match(html, /پنج شاخص برای جلسه ماهانه/);
  assert.match(html, /href="\/blog\/medical-device-recall-readiness"/);
  assert.match(html, /fdo\.mui\.ac\.ir/);
  assert.match(html, /fdo\.tums\.ac\.ir/);
  assert.match(html, /md\.bpums\.ac\.ir/);
  assert.match(html, /iran-medical-device-warehouse\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-03T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-device-warehouse"/,
  );
});

test("daily Iran after-sales contract article includes complete SSR, Tehran timestamp and SEO metadata", async () => {
  const response = await request(
    "/blog/iran-medical-device-after-sales-service-contract",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ بند حیاتی قرارداد خدمات پس از فروش/);
  assert.match(html, /ماتریس امتیازدهی که قیمت را از تصمیم جدا نمی‌کند/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /dotic\.ir\/news\/2293/);
  assert.match(html, /iran-medical-device-after-sales-service-contract\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /"articleSection":"ایران؛ خرید و خدمات"/);
  assert.match(
    html,
    /<meta name="keywords" content="خدمات پس از فروش تجهیزات پزشکی,قرارداد تجهیزات پزشکی/,
  );
  assert.match(html, /خدمات پس از فروش تجهیزات پزشکی, قرارداد تجهیزات پزشکی/);
  assert.match(html, /2026-08-14T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-device-after-sales-service-contract"/,
  );
});

test("daily EU eIFU article includes complete SSR, primary sources and buyer controls", async () => {
  const response = await request(
    "/blog/eu-medical-device-eifu-procurement-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۰ کنترل خریدار پیش از قرارداد/);
  assert.match(html, /آزمون ۳۰ دقیقه‌ای هنگام تحویل/);
  assert.match(html, /حداکثر ظرف هفت روز تقویمی/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /eur-lex\.europa\.eu\/legal-content\/EN\/TXT\/HTML/);
  assert.match(html, /health\.ec\.europa\.eu\/latest-updates/);
  assert.match(html, /eu-medical-device-eifu-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /"articleSection":"جهانی؛ مقررات و بهره‌برداری"/);
  assert.match(
    html,
    /<meta name="keywords" content="eIFU تجهیزات پزشکی,راهنمای الکترونیکی تجهیزات پزشکی/,
  );
  assert.match(html, /2026-08-15T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/eu-medical-device-eifu-procurement-2026"/,
  );
});

test("daily Iran electrical site-readiness article includes SSR, primary sources, Tehran timestamp and buyer controls", async () => {
  const response = await request(
    "/blog/iran-medical-equipment-electrical-site-readiness",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ آزمون و مدرک پیش از تحویل/);
  assert.match(html, /پنج خط قرمز برای توقف تحویل/);
  assert.match(html, /Site Readiness Sheet/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /fdo\.tums\.ac\.ir\/uploads\/282\/2024\/May\/12\/stnbook2\.pdf/);
  assert.match(html, /standard\.ac\.ir\/fa\/introduction\/researchinstitutes/);
  assert.match(html, /iec\.ch\/government-regulators\/medical-devices/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241501378/);
  assert.match(html, /iran-medical-equipment-electrical-site-readiness\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /"articleSection":"ایران؛ زیرساخت، ایمنی و خرید"/);
  assert.match(
    html,
    /<meta name="keywords" content="برق تجهیزات پزشکی,UPS تجهیزات پزشکی,ارت تجهیزات پزشکی/,
  );
  assert.match(html, /2026-08-16T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-equipment-electrical-site-readiness"/,
  );
});

test("daily medical-device interoperability article includes SSR, current primary sources, Tehran timestamp and buyer acceptance controls", async () => {
  const response = await request(
    "/blog/medical-device-interoperability-acceptance-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ آزمون اتصال پیش از Go-Live/);
  assert.match(html, /پنج خط قرمز برای توقف Go-Live/);
  assert.match(html, /Reconciliation عددی/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /fda\.gov\/media\/95636\/download/);
  assert.match(html, /hl7\.org\/fhir/);
  assert.match(html, /profiles\.ihe\.net\/DEV\/SDPi/);
  assert.match(html, /nccoe\.nist\.gov\/publication\/1800-24/);
  assert.match(html, /medical-device-interoperability-acceptance-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ سلامت دیجیتال و یکپارچه‌سازی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="اتصال تجهیزات پزشکی به HIS,HL7 تجهیزات پزشکی,FHIR تجهیزات پزشکی/,
  );
  assert.match(html, /2026-08-17T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-interoperability-acceptance-2026"/,
  );
});

test("daily home-healthcare procurement article includes SSR, primary sources, Tehran metadata and home acceptance controls", async () => {
  const response = await request(
    "/blog/home-healthcare-medical-device-procurement-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ کنترل خرید تجهیزات مراقبت خانگی/);
  assert.match(html, /آزمون پذیرش در خانه؛ نه در نمایشگاه/);
  assert.match(html, /شش خط قرمز پیش از سفارش/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /fda\.gov\/medical-devices\/home-health-care-hub\/fda-readi-home/);
  assert.match(html, /fda\.gov\/medical-devices\/home-health-care-hub\/idea-lab/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67384/);
  assert.match(html, /csrc\.nist\.gov\/pubs\/sp\/1800\/30\/final/);
  assert.match(html, /home-healthcare-medical-device-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /"articleSection":"جهانی؛ مراقبت خانگی و ایمنی"/);
  assert.match(
    html,
    /<meta name="keywords" content="خرید تجهیزات پزشکی خانگی,تجهیزات مراقبت در منزل,استاندارد تجهیزات پزشکی خانگی/,
  );
  assert.match(html, /2026-08-21T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/home-healthcare-medical-device-procurement-2026"/,
  );
});

test("daily Iran used and refurbished device article includes SSR, primary sources, legal nuance and buyer controls", async () => {
  const response = await request(
    "/blog/iran-used-refurbished-medical-device-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /استوک، دست‌دوم یا Refurbished؟/);
  assert.match(html, /ماده ۵۶/);
  assert.match(html, /ماده ۵۷/);
  assert.match(html, /هر معامله داخلی/);
  assert.match(html, /۱۲ کنترل پیش از سفارش/);
  assert.match(html, /سه دروازه تصمیم/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /fdo\.mui\.ac\.ir/);
  assert.match(html, /who\.int\/publications/);
  assert.match(html, /fda\.gov\/medical-devices/);
  assert.match(html, /iran-used-refurbished-medical-device-procurement\.webp/);
  assert.match(html, /2026-08-22T08:00:00\+03:30/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-used-refurbished-medical-device-procurement"/,
  );
  assert.match(html, /"@type":"Article"/);
});

test("daily EU MDR legacy-device article includes SSR, current primary sources, transition evidence and buyer controls", async () => {
  const response = await request(
    "/blog/eu-mdr-legacy-device-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /CE قدیمی هنوز معتبر است؟/);
  assert.match(html, /۱۲ مدرک قبل از سفارش/);
  assert.match(html, /۳۱ دسامبر ۲۰۲۷/);
  assert.match(html, /۳۱ دسامبر ۲۰۲۸/);
  assert.match(html, /۲۶ سپتامبر ۲۰۲۴/);
  assert.match(html, /تغییر مهم/);
  assert.match(html, /ماده 10a/);
  assert.match(html, /eur-lex\.europa\.eu\/eli\/reg\/2023\/607/);
  assert.match(html, /mdcg_2020-3_en_1\.pdf/);
  assert.match(html, /md_mdcg_2021_25_en\.pdf/);
  assert.match(html, /mdr_qna-article10a_mdr-ivdr_en\.pdf/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /eu-mdr-legacy-device-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-23T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ مقررات اروپا و انطباق خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="تجهیزات پزشکی Legacy اروپا,MDR 2027 2028,اعتبار گواهی CE تجهیزات پزشکی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/eu-mdr-legacy-device-procurement-2026"/,
  );
});

test("daily Iran CT and X-ray procurement article includes SSR, legal sources, Tehran metadata and site-readiness controls", async () => {
  const response = await request(
    "/blog/iran-ct-xray-site-readiness-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /اول اتاق، بعد دستگاه/);
  assert.match(html, /۱۲ کنترل پیش از امضای سفارش/);
  assert.match(html, /ضخامت ثابت سرب/);
  assert.match(html, /Acceptance، Commissioning و Baseline QC/);
  assert.match(html, /هشت علامت توقف فوری/);
  assert.match(html, /nezamat\.ir\/post-16541/);
  assert.match(html, /nezamat\.ir\/post-16542/);
  assert.match(html, /iaea\.org\/publications\/11102/);
  assert.match(html, /WHO-IAEA-COVID19-tech-specs-for-imaging/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-ct-xray-site-readiness-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-24T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ تصویربرداری، ایمنی پرتوی و خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه CT در ایران,خرید دستگاه رادیولوژی,آمادگی سایت سی تی اسکن/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-ct-xray-site-readiness-procurement"/,
  );
});

test("daily EU AI Act medical-device procurement article includes SSR, current Omnibus timeline and buyer controls", async () => {
  const response = await request(
    "/blog/eu-ai-act-medical-device-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /AI Act عقب افتاد، ریسک خرید نه/);
  assert.match(html, /۲ اوت ۲۰۲۸/);
  assert.match(html, /۲۷ ژوئیه ۲۰۲۶/);
  assert.match(html, /۱۲ مدرک پیش از سفارش و Go-Live/);
  assert.match(html, /هشت علامت توقف فوری/);
  assert.match(html, /AI Omnibus enters into force/);
  assert.match(html, /02024R1689-20260727/);
  assert.match(html, /b78a17d7-e3cd-4943-851d-e02a2f22bbb4_en/);
  assert.match(html, /ai-literacy-questions-answers/);
  assert.match(html, /ai-act\/article-26/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /href="\/blog\/ai-medical-imaging-procurement-checklist"/);
  assert.match(html, /eu-ai-act-medical-device-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-25T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ هوش مصنوعی، مقررات اروپا و خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="AI Act تجهیزات پزشکی,خرید تجهیزات پزشکی هوشمند,تجهیزات پزشکی AI اروپا/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/eu-ai-act-medical-device-procurement-2026"/,
  );
});

test("daily Iran CSSD steam-sterilizer procurement article includes SSR, primary guidance, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-cssd-steam-sterilizer-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط اتوکلاو نخرید/);
  assert.match(html, /۱۲ کنترل پیش از سفارش و تحویل/);
  assert.match(html, /کالیبراسیون، اعتبارسنجی و پایش روتین/);
  assert.match(html, /پایش مکانیکی، شیمیایی و زیستی/);
  assert.match(html, /هشت علامت توقف فوری/);
  assert.match(html, /iso\.org\/standard\/80271/);
  assert.match(html, /WHO-UHL-IHS-IPC-2022\.4/);
  assert.match(html, /cdc\.gov\/infection-control\/hcp\/disinfection-sterilization\/steam-sterilization/);
  assert.match(html, /treatment\.sbmu\.ac\.ir\/Accreditation-guidelines/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/blog\/reusable-device-reprocessing"/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-cssd-steam-sterilizer-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-26T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ CSSD، استریلیزاسیون و خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید اتوکلاو بیمارستانی,استریلایزر بخار CSSD,تجهیز CSSD در ایران/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-cssd-steam-sterilizer-procurement"/,
  );
});

test("daily global laboratory reagent-rental article includes SSR, authoritative sources, Tehran metadata and contract controls", async () => {
  const response = await request(
    "/blog/laboratory-reagent-rental-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /دستگاه رایگان نیست/);
  assert.match(html, /۱۲ بند پیش از امضای قرارداد/);
  assert.match(html, /هزینه هر نتیجه قابل‌گزارش/);
  assert.match(html, /هشت علامت توقف فوری/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241512558/);
  assert.match(html, /finddx\.org\/20250516_cfp_poc_reader_pvserordt_fv_en/);
  assert.match(html, /fda\.gov\/medical-devices\/device-labeling\/quality-system-regulation-labeling-requirements/);
  assert.match(html, /href="\/blog\/lab-analyzer-acceptance"/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /laboratory-reagent-rental-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-27T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ آزمایشگاه، IVD و قرارداد خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="قرارداد Reagent Rental,خرید آنالایزر آزمایشگاهی,هزینه هر تست آزمایشگاهی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/laboratory-reagent-rental-procurement-2026"/,
  );
});

test("daily Iran hemodialysis and RO article includes SSR, primary sources, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-hemodialysis-ro-water-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /آبِ خوب، آپشن نیست/);
  assert.match(html, /۱۲ کنترل پیش از سفارش و Go-Live/);
  assert.match(html, /هفت علامت توقف خرید/);
  assert.match(html, /هزینه چرخه عمر را برای هر جلسه دیالیز/);
  assert.match(html, /goums\.ac\.ir\/content\/66891/);
  assert.match(html, /hkc\.iums\.ac\.ir\/uploads\/283/);
  assert.match(html, /iso\.org\/standard\/84368\.html/);
  assert.match(html, /iso\.org\/standard\/84370\.html/);
  assert.match(html, /cdc\.gov\/dialysis-safety\/hcp\/recommendations-resources\/water-use-in-dialysis/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-hemodialysis-ro-water-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-28T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ همودیالیز، آب پزشکی و خرید"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه دیالیز,RO دیالیز پزشکی,تصفیه آب همودیالیز/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-hemodialysis-ro-water-procurement"/,
  );
});

test("daily global robot-assisted surgery article includes SSR, current primary sources, Tehran metadata and procurement controls", async () => {
  const response = await request(
    "/blog/robot-assisted-surgery-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /ربات جراحی خودش جراحی نمی‌کند/);
  assert.match(html, /۱۲ کنترل پیش از قرارداد/);
  assert.match(html, /هشت علامت توقف/);
  assert.match(html, /هزینه هر کیس را محاسبه کنید/);
  assert.match(html, /fda\.gov\/medical-devices\/surgery-devices\/computer-assisted-surgical-systems/);
  assert.match(html, /nice\.org\.uk\/guidance\/htg742\/chapter\/1-Recommendations/);
  assert.match(html, /england\.nhs\.uk\/long-read\/board-committee-updates/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789240110878/);
  assert.match(html, /surgical-stapler-reload-recall/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /robot-assisted-surgery-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-29T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ جراحی رباتیک و خرید فناوری"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید ربات جراحی,جراحی رباتیک,Robot-assisted surgery/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/robot-assisted-surgery-procurement-2026"/,
  );
});

test("daily Iran ICU ventilator article includes SSR, primary sources, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-icu-ventilator-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /مود بیشتر، ونتیلاتور بهتر نیست/);
  assert.match(html, /۱۲ آزمون پیش از سفارش و Go-Live/);
  assert.match(html, /هشت علامت توقف خرید/);
  assert.match(html, /هزینه هر روز ونتیلاتور آماده/);
  assert.match(html, /iso\.org\/standard\/82707\.html/);
  assert.match(html, /iso\.org\/standard\/87151\.html/);
  assert.match(html, /tech-specs-ventilators-v2-11august20\.docx/);
  assert.match(html, /care-cleaning-and-disinfection-of-respiratory-equipment/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/31124/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-icu-ventilator-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-30T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ونتیلاتور ICU و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید ونتیلاتور ICU,ونتیلاتور بیمارستانی ایران,آزمون پذیرش ونتیلاتور/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-icu-ventilator-procurement-acceptance"/,
  );
});

test("daily global MRI procurement article includes SSR, current primary guidance, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/mri-system-procurement-acceptance-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /قیمت مگنت، قیمت پروژه نیست/);
  assert.match(html, /۱۲ کنترل پیش از قرارداد و Go-Live/);
  assert.match(html, /هشت علامت توقف خرید/);
  assert.match(html, /هزینه هر اسکن قابل گزارش/);
  assert.match(html, /MHRA_MRI_Guidance_v5-0-02\.pdf/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67211/);
  assert.match(html, /acr\.org\/Clinical-Resources\/Clinical-Tools-and-Reference\/radiology-safety\/mr-safety/);
  assert.match(html, /Changes-to-ACR-Manual-on-MR-Safety\.pdf/);
  assert.match(html, /fda\.gov\/radiation-emitting-products\/mri-magnetic-resonance-imaging\/benefits-and-risks/);
  assert.match(html, /technical-guidelines-for-mri-for-the-surveillance/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /mri-system-procurement-acceptance-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-08-31T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ MRI، ایمنی و خرید تجهیزات تصویربرداری"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه MRI,آزمون پذیرش MRI,هزینه پروژه MRI/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/mri-system-procurement-acceptance-2026"/,
  );
});

test("daily Iran infusion pump procurement article includes SSR, primary sources, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-infusion-syringe-pump-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /پمپ روشن شد، یعنی دقیق نیست/);
  assert.match(html, /۱۲ آزمون پیش از سفارش و Go-Live/);
  assert.match(html, /هشت علامت توقف خرید/);
  assert.match(html, /هزینه هر تزریق آماده و قابل‌اعتماد/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2635/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /treatment\.sbmu\.ac\.ir\/Accreditation-guidelines/);
  assert.match(html, /trs-1067---annex-8\.pdf/);
  assert.match(html, /infusion-pumps-correction-baxter/);
  assert.match(html, /examples-reported-infusion-pump-problems/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-infusion-syringe-pump-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-01T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ پمپ‌های تزریق و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید پمپ سرنگ,خرید پمپ انفیوژن,آزمون پذیرش پمپ تزریق/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-infusion-syringe-pump-procurement"/,
  );
});

test("daily global spectral CT procurement article includes SSR, current primary sources, Tehran metadata and task-specific controls", async () => {
  const response = await request(
    "/blog/spectral-photon-counting-ct-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /برچسب Spectral کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد و اولین گزارش بالینی/);
  assert.match(html, /هشت علامت توقف خرید/);
  assert.match(html, /هزینه هر مطالعه طیفی قابل‌گزارش/);
  assert.match(html, /aapm\.org\/pubs\/reports\/detail\.asp\?docid=288/);
  assert.match(html, /aapm\.org\/pubs\/reports\/detail\.asp\?docid=201/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2661/);
  assert.match(html, /standard__identification_no=40109/);
  assert.match(html, /cdrh-rst\.fda\.gov\/method-and-phantom-design/);
  assert.match(html, /cdrh_docs\/pdf25\/K252249\.pdf/);
  assert.match(html, /iaea-led-study-finds-5-star-rating-system/);
  assert.match(html, /new-iaea-video-tutorials-on-computed-tomography/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /spectral-photon-counting-ct-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-02T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ CT طیفی، Photon‑Counting و خرید تصویربرداری"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید CT طیفی,Photon Counting CT,Dual Energy CT/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/spectral-photon-counting-ct-procurement-2026"/,
  );
});

test("daily Iran patient-monitor procurement article includes SSR, current standards, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-patient-monitor-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /مانیتور ICU را با تعداد پارامتر نخرید/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد و تحویل نهایی/);
  assert.match(html, /پرونده‌ای که پیش از اولین بیمار باید کامل باشد/);
  assert.match(html, /هزینه سالانه هر تخت قابل پایش/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText\/\?IDS=9198362936967421494/);
  assert.match(html, /treatment\.sbmu\.ac\.ir\/Accreditation-guidelines/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/100456/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2638/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/29812/);
  assert.match(html, /iso\.org\/standard\/84595\.html/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789240002654/);
  assert.match(html, /pulse-oximeters-medical-purposes-non-clinical/);
  assert.match(html, /cfres\/res\.cfm\?id=220241/);
  assert.match(html, /cfres\/res\.cfm\?id=217179/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-patient-monitor-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-03T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ مانیتور علائم حیاتی، پذیرش فنی و ICU"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید مانیتور علائم حیاتی,مانیتور بیمار ICU,آزمون پذیرش مانیتور بیمار/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-patient-monitor-procurement-acceptance"/,
  );
});

test("daily Iran anaesthesia-workstation article includes SSR, current amendment, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-anaesthesia-workstation-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط دستگاه بیهوشی نخرید/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد و اولین عمل/);
  assert.match(html, /اصلاحیه اوت ۲۰۲۶/);
  assert.match(html, /هزینه هر ساعت بیهوشی آماده‌به‌کار/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText\/\?IDS=9198362936967421494/);
  assert.match(html, /iso\.org\/standard\/76679\.html/);
  assert.match(html, /iso\.org\/standard\/89177\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/63857/);
  assert.match(html, /iso\.org\/standard\/67241\.html/);
  assert.match(html, /standard__identification_no=44735/);
  assert.match(html, /9789241598590-eng-checklist\.pdf/);
  assert.match(html, /anesthesia-machine-correction-draeger/);
  assert.match(html, /anesthesia-delivery-systems-recall-ge-healthcare/);
  assert.match(html, /anesthetic-vaporizer-recall-draeger/);
  assert.match(html, /anesthesia-kit-recall-medline/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(
    html,
    /iran-anaesthesia-workstation-procurement-acceptance\.webp/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-05T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ورک‌استیشن بیهوشی، اتاق عمل و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه بیهوشی,ورک استیشن بیهوشی,آزمون پذیرش دستگاه بیهوشی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-anaesthesia-workstation-procurement-acceptance"/,
  );
});

test("daily global software-license article includes SSR, 2026 FDA guidance, buyer exit terms and Tehran metadata", async () => {
  const response = await request(
    "/blog/medical-device-software-license-vendor-lock-in-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /قابلیتی نخرید که فردا خاموش شود/);
  assert.match(html, /۱۲ بند قراردادی پیش از سفارش/);
  assert.match(html, /۳ فوریه ۲۰۲۶/);
  assert.match(html, /TCO نرم‌افزار/);
  assert.match(html, /media\/119933\/download/);
  assert.match(html, /imdrf\.org\/sites\/default\/files\/2023-04/);
  assert.match(html, /principles-and-practices-cybersecurity-legacy-medical-devices/);
  assert.match(html, /b23b362f-8a56-434c-922a-5b3ca4d0a7a1_en/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(
    html,
    /medical-device-software-license-vendor-lock-in-2026\.webp/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-06T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ نرم‌افزار تجهیزات پزشکی، لایسنس و تداوم خدمت"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="لایسنس تجهیزات پزشکی,نرم افزار تجهیزات پزشکی,خروج از قفل فروشنده/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-software-license-vendor-lock-in-2026"/,
  );
});

test("daily Iran defibrillator article includes SSR, current recalls, acceptance tests and Tehran metadata", async () => {
  const response = await request(
    "/blog/iran-defibrillator-aed-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد ژول کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /هزینه هر نقطه واقعاً پوشش‌داده‌شده/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText\/\?IDS=9198362936967421494/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/62752/);
  assert.match(html, /standard__identification_no=41489/);
  assert.match(html, /automated-external-defibrillators-aeds/);
  assert.match(html, /cfres\/res\.cfm\?id=218033/);
  assert.match(html, /cfres\/res\.cfm\?id=216250/);
  assert.match(html, /45cf9e45-09a9-431c-b1d7-53fddb749d2f/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-defibrillator-aed-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-07T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ دفیبریلاتور، AED و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دفیبریلاتور در ایران,خرید AED,آزمون پذیرش دفیبریلاتور/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-defibrillator-aed-procurement-acceptance"/,
  );
});

test("daily global ultrasound probe article includes lifecycle acceptance, current standards and Tehran metadata", async () => {
  const response = await request(
    "/blog/ultrasound-probe-lifecycle-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /تعداد پروب بیشتر یعنی خرید بهتر نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /هزینه هر ساعت پروب قابل‌استفاده/);
  assert.match(html, /marketing-clearance-diagnostic-ultrasound-systems-and-transducers/);
  assert.match(html, /standard__identification_no=46148/);
  assert.match(html, /ultrasound-imaging/);
  assert.match(html, /guidelines-for-cleaning-and-preparing-external--and-internal-use/);
  assert.match(html, /disinfection-sterilization\/healthcare-equipment/);
  assert.match(html, /Guidelines-for-Reprocessing-Ultrasound-Transducers-2026\.pdf/);
  assert.match(html, /dicomstandard\.org\/about/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /ultrasound-probe-lifecycle-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-08T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ سونوگرافی، پروب و چرخه‌عمر"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه سونوگرافی,خرید پروب سونوگرافی,آزمون پذیرش سونوگرافی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/ultrasound-probe-lifecycle-procurement-2026"/,
  );
});

test("daily Iran electrosurgical-unit article includes output, return-electrode, smoke and Tehran acceptance controls", async () => {
  const response = await request(
    "/blog/iran-electrosurgical-unit-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /وات روی نمایشگر کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /خروجی واقعی را زیر بارهای نماینده/);
  assert.match(html, /Contact Quality Monitoring/);
  assert.match(html, /تخلیه دود را هم‌زمان با ژنراتور/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68382/);
  assert.match(html, /standard__identification_no=47239/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /cdc\.gov\/niosh\/bulletin\/2020\/surgical-smoke/);
  assert.match(html, /electrode-pad-correction-megadyne/);
  assert.match(html, /safe-use-megadyne-mega-2000/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-electrosurgical-unit-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-09T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ الکتروسرجری، اتاق عمل و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید الکتروکوتر در ایران,خرید دستگاه الکتروسرجری,آزمون پذیرش الکتروکوتر/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-electrosurgical-unit-procurement-acceptance"/,
  );
});

test("daily global digital mammography article includes phantom, dose, DBT, records and Tehran acceptance controls", async () => {
  const response = await request(
    "/blog/digital-mammography-tomosynthesis-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /توموسنتز روی بروشور کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /کیفیت تصویر را با فانتوم/);
  assert.match(html, /AEC و دز را در ضخامت‌ها/);
  assert.match(html, /DBT و Synthetic 2D را مستقل/);
  assert.match(html, /هزینه هر مطالعه پذیرفته‌شده/);
  assert.match(html, /mammography-quality-standards-act-mqsa-and-mqsa-program/);
  assert.match(html, /mammography-problems-mammography-center-monterey/);
  assert.match(html, /2023-04550\/mammography-quality-standards-act/);
  assert.match(html, /publications\/8560\/quality-assurance-programme-for-digital-mammography/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /digital-mammography-tomosynthesis-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-10T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ ماموگرافی، توموسنتز و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه ماموگرافی دیجیتال,خرید توموسنتز پستان,آزمون پذیرش ماموگرافی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/digital-mammography-tomosynthesis-procurement-2026"/,
  );
});

test("daily Iran neonatal incubator and radiant-warmer article includes thermal, servo, recall and Tehran acceptance controls", async () => {
  const response = await request(
    "/blog/iran-neonatal-incubator-radiant-warmer-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد دما کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /دمای هوا را در چند نقطه/);
  assert.match(html, /کنترل پوستی و خرابی پروب/);
  assert.match(html, /هزینه هر ساعت تختِ آماده کنترل حرارتی/);
  assert.match(html, /section-880\.5400/);
  assert.match(html, /section-880\.5130/);
  assert.match(html, /cfRES\/res\.cfm\?id=220362/);
  assert.match(html, /update-evaluation-airborne-chemicals-neonatal-incubators/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789240058262/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-neonatal-incubator-radiant-warmer-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-11T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ انکوباتور نوزاد، رادیانت‌وارمر و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید انکوباتور نوزاد در ایران,خرید رادیانت وارمر,آزمون پذیرش انکوباتور نوزاد/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-neonatal-incubator-radiant-warmer-procurement"/,
  );
});

test("daily global adult medical-bed article includes the 2026 standard, entrapment, recall and Tehran acceptance controls", async () => {
  const response = await request(
    "/blog/adult-medical-bed-procurement-iec-80601-2-52-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /چهار موتور، تخت بهتر نمی‌سازد/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /فاصله‌های گیر‌افتادگی را در بدترین وضعیت/);
  assert.match(html, /Safe working load را از وزن بیمار جدا کنید/);
  assert.match(html, /هزینه هر ساعت تختِ آماده/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/66296/);
  assert.match(html, /iso\.org\/standard\/78472\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/114341/);
  assert.match(html, /cfres\/res\.cfm\?id=217825/i);
  assert.match(html, /hbswfda-frequently-asked-questions-faq-entrapment-issues/);
  assert.match(html, /bed-rails-management-and-safe-use/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241501378/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /adult-medical-bed-procurement-iec-80601-2-52-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-12T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ تخت پزشکی، ایمنی بیمار و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید تخت بیمارستانی,خرید تخت ICU,آزمون پذیرش تخت بیمارستانی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/adult-medical-bed-procurement-iec-80601-2-52-2026"/,
  );
});

test("daily Iran medical-suction article includes water-ingress amendment, system tests and Tehran procurement controls", async () => {
  const response = await request(
    "/blog/iran-medical-suction-pump-procurement-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط خلأ نخرید/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /اصلاحیه نفوذ آب را به آزمون تمیزکاری وصل کنید/);
  assert.match(html, /خلأ و دبی را با یک نمودار کاری تحویل بگیرید/);
  assert.match(html, /هزینه هر ساعت ساکشن آماده/);
  assert.match(html, /evs-en-iso-10079-1-2022-a1-2026/);
  assert.match(html, /evs-en-iso-10079-4-2021/);
  assert.match(html, /evs-en-iso-10079-2-2022/);
  assert.match(html, /evs-en-iso-10079-3-2022/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /fdo\.sbmu\.ac\.ir\/uploads/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241501378/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-medical-suction-pump-procurement-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-13T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ساکشن پزشکی، ایمنی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید ساکشن پزشکی در ایران,خرید دستگاه ساکشن بیمارستانی,آزمون پذیرش ساکشن پزشکی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-suction-pump-procurement-2026"/,
  );
});

test("daily global medical-laser article includes the 2026 IEC amendment, safety chain and procurement controls", async () => {
  const response = await request(
    "/blog/medical-laser-procurement-iec-60601-2-22-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط وات و طول موج نخرید/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /خروجی واقعی را در چند نقطه کاری اندازه بگیرید/);
  assert.match(html, /اینترلاک اتاق و کنترل دسترسی/);
  assert.match(html, /دود لیزر را بخشی از خرید بدانید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/113384/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/106555/);
  assert.match(html, /getting-radiation-emitting-product-market-frequently-asked-questions/);
  assert.match(html, /part-1040\/section-1040\.11/);
  assert.match(html, /cdc\.gov\/niosh\/engcontrols\/ecd\/detail193/);
  assert.match(html, /osha\.gov\/etools\/hospitals\/surgical-suite\/laser-hazards/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /medical-laser-procurement-iec-60601-2-22-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-14T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ لیزر پزشکی، ایمنی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید لیزر پزشکی,خرید لیزر جراحی,آزمون پذیرش لیزر پزشکی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-laser-procurement-iec-60601-2-22-2026"/,
  );
});

test("daily Iran laboratory-centrifuge article includes the 2026 IEC edition, rotor safety and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-laboratory-centrifuge-procurement-iec-61010-2-020-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /RPM بالاتر، سانتریفیوژ بهتر نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /RPM را به RCF و شعاع مؤثر تبدیل کنید/);
  assert.match(html, /تشخیص عدم‌تعادل و رفتار توقف را ایمن آزمون کنید/);
  assert.match(html, /عمر روتور، خوردگی و مهار شکست را مدیریت کنید/);
  assert.match(html, /مهار آئروسل و بازکردن ایمن را بخشی از پیکربندی کنید/);
  assert.match(html, /دمای نمونه را زیر بار واقعی اندازه بگیرید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/90934/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/116522/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789240011311/);
  assert.match(html, /cdc\.gov\/labs\/bmbl/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241501378/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(
    html,
    /iran-laboratory-centrifuge-procurement-iec-61010-2-020-2026\.webp/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-15T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ سانتریفیوژ آزمایشگاهی، ایمنی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید سانتریفیوژ آزمایشگاهی در ایران,آزمون پذیرش سانتریفیوژ آزمایشگاهی,IEC 61010-2-020:2026/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-laboratory-centrifuge-procurement-iec-61010-2-020-2026"/,
  );
});

test("daily global pulse-oximeter article includes the 2026 ISO edition, skin-tone evidence and system acceptance controls", async () => {
  const response = await request(
    "/blog/pulse-oximeter-procurement-iso-80601-2-61-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد ۹۹٪ روی نمایشگر مدرک نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /دقت را در طیف رنگ پوست به «داده» تبدیل کنید/);
  assert.match(html, /حرکت و پرفیوژن پایین را جداگانه ارزیابی کنید/);
  assert.match(html, /مانیتور، پروب و کابل را یک سامانه و یک BOM ببینید/);
  assert.match(html, /زمان پاسخ، Averaging و Dropout را قابل‌مشاهده کنید/);
  assert.match(html, /آلارم و وضعیت فنی را زیر بار واقعی آزمون کنید/);
  assert.match(html, /iso\.org\/standard\/84595/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/74527/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/113687/);
  assert.match(html, /fda\.gov\/medical-devices\/products-and-medical-procedures\/pulse-oximeters/);
  assert.match(html, /pulse-oximeters-medical-purposes-non-clinical-and-clinical-performance-testing/);
  assert.match(html, /part-870\/subpart-C\/section-870\.2700/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /pulse-oximeter-procurement-iso-80601-2-61-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-16T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ پالس‌اکسی‌متر، دقت و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید پالس اکسی متر,آزمون پذیرش پالس اکسی متر,ISO 80601-2-61:2026/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/pulse-oximeter-procurement-iso-80601-2-61-2026"/,
  );
});

test("daily Iran endoscopy article covers the complete tower and validated reprocessing chain", async () => {
  const response = await request(
    "/blog/iran-endoscopy-tower-reprocessing-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط تصویر 4K نخرید/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /اسکوپ و AER را یک Compatibility claim مشترک ببینید/);
  assert.match(html, /IQ\/OQ\/PQ و کنترل روتین را تحویل قراردادی کنید/);
  assert.match(html, /ISO\/DIS 15883-4/);
  assert.match(html, /iso\.org\/standard\/63696/);
  assert.match(html, /iso\.org\/standard\/90090/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2621/);
  assert.match(html, /infections-associated-reprocessed-duodenoscopes/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-endoscopy-tower-reprocessing-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-17T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ آندوسکوپی، بازفرآوری و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید برج آندوسکوپی در ایران,آزمون پذیرش آندوسکوپی,بازفرآوری آندوسکوپ/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-endoscopy-tower-reprocessing-procurement"/,
  );
});

test("daily global medical refrigeration article validates the complete cold chain", async () => {
  const response = await request(
    "/blog/medical-refrigerator-freezer-cold-chain-procurement",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /دمای نمایشگر کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /یکنواختی و نقاط گرم و سرد را نقشه‌برداری کنید/);
  assert.match(html, /Holdover و قطع برق را از شعار به منحنی تبدیل کنید/);
  assert.match(html, /IQ\/OQ\/PQ و پرونده Excursion را قبل از Go-live ببندید/);
  assert.match(html, /prequal\/immunization-devices\/e003-refrigerators-and-freezers/);
  assert.match(html, /storage-handling-toolkit\.pdf/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/62079/);
  assert.match(html, /unicef\.org\/supply\/documents\/e003-solar-direct-drive/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /medical-refrigerator-freezer-cold-chain-procurement\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-18T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ زنجیره سرد، نگهداری و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید یخچال پزشکی,خرید فریزر آزمایشگاهی,یخچال واکسن/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-refrigerator-freezer-cold-chain-procurement"/,
  );
});

test("daily Iran operating-table article validates configurations, safety and lifecycle support", async () => {
  const response = await request(
    "/blog/iran-operating-table-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /تحمل وزن روی کاتالوگ کافی نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /بار ایمن را در «همان وضعیت» اثبات کنید/);
  assert.match(html, /پایداری، پایه و ترمز را روی کف واقعی بسنجید/);
  assert.match(html, /سازگاری با C-arm و تصویربرداری را با شات واقعی ثابت کنید/);
  assert.match(html, /SAT، نگهداری، SLA و TCO را به پرداخت متصل کنید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68385/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /ecfr\.gov\/current\/title-21/);
  assert.match(html, /accessdata\.fda\.gov\/scripts\/cdrh\/cfdocs\/cfpcd/);
  assert.match(html, /pubmed\.ncbi\.nlm\.nih\.gov\/38186052/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-operating-table-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-19T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ تخت جراحی، ایمنی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید تخت جراحی در ایران,آزمون پذیرش تخت جراحی,IEC 60601-2-46:2023/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-operating-table-procurement-acceptance"/,
  );
});

test("daily global surgical-light article validates optical, mechanical and lifecycle performance", async () => {
  const response = await request(
    "/blog/surgical-light-procurement-iec-60601-2-41",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /لوکس بیشتر، دید بهتر نیست/);
  assert.match(html, /۱۲ آزمون پیش از قرارداد، تحویل و تسویه/);
  assert.match(html, /روشنایی مرکزی را در فاصله مرجع واقعی اندازه بگیرید/);
  assert.match(html, /Shadow dilution را با انسداد واقعی بسنجید/);
  assert.match(html, /گرما، Irradiance و خطر فوتوبیولوژیک را جدا کنید/);
  assert.match(html, /نصب، SAT، سرویس و TCO را یک قرارداد کنید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/62677/);
  assert.match(html, /ecfr\.gov\/current\/title-21/);
  assert.match(html, /accessdata\.fda\.gov\/scripts\/cdrh\/cfdocs\/cfpcd/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789241501378/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /surgical-light-procurement-iec-60601-2-41\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-20T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ چراغ جراحی، نور و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید چراغ جراحی,آزمون پذیرش چراغ جراحی,IEC 60601-2-41:2021/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/surgical-light-procurement-iec-60601-2-41"/,
  );
});

test("daily Iran medical-gas pipeline article validates identity, continuity and commissioning", async () => {
  const response = await request(
    "/blog/iran-medical-gas-pipeline-commissioning-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /فقط فشار مانومتر کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید و تحویل/);
  assert.match(html, /هویت گاز و نبود Cross-connection را در هر ترمینال ثابت کنید/);
  assert.match(html, /فشار، دبی و افت شبکه را در بدترین بار هم‌زمان بسنجید/);
  assert.match(html, /آلارم را به‌عنوان زنجیره اطلاع‌رسانی بیازمایید/);
  assert.match(html, /Commissioning dossier، آموزش و برنامه عمر را شرط تحویل کنید/);
  assert.match(html, /iso\.org\/standard\/60061\.html/);
  assert.match(html, /iso\.org\/standard\/87169\.html/);
  assert.match(html, /who\.int\/publications\/i\/item\/9789240101616/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-medical-gas-pipeline-commissioning-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-21T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ گازهای طبی، زیرساخت و تحویل فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="تحویل شبکه گازهای طبی در ایران,آزمون پذیرش گازهای طبی,ISO 7396-1:2016/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-gas-pipeline-commissioning-2026"/,
  );
});

test("daily global PET-CT article validates quantitative performance, integration and lifecycle", async () => {
  const response = await request(
    "/blog/pet-ct-procurement-acceptance-iec-61675-1",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد SUV روی بروشور کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید و پذیرش PET\/CT/);
  assert.match(html, /تفکیک مکانی را با روش و هندسه یکسان بسنجید/);
  assert.match(html, /زنجیره SUV و کالیبراسیون متقابل را تحویل بگیرید/);
  assert.match(html, /DICOM و جریان داده را با نمونه واقعی آزمون کنید/);
  assert.match(html, /Baseline، QC و معیار اقدام را قبل از Go-live بسازید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67292/);
  assert.match(html, /iaea\.org\/publications\/8002/);
  assert.match(html, /aapm\.org\/pubs\/reports\/detail\.asp\?docid=193/);
  assert.match(html, /dicom\.nema\.org/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /pet-ct-procurement-acceptance-iec-61675-1\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-24T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ PET\/CT، پزشکی هسته‌ای و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید PET\/CT,آزمون پذیرش PET\/CT,IEC 61675-1:2022/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/pet-ct-procurement-acceptance-iec-61675-1"/,
  );
});

test("daily Iran neonatal phototherapy article includes SSR, current standards, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-neonatal-phototherapy-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد میکرووات کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید و تحویل فتوتراپی نوزاد/);
  assert.match(html, /به‌جای یک نقطه، نقشه تابش بسازید/);
  assert.match(html, /ده علامت توقف خرید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/64029/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68374/);
  assert.match(html, /ecfr\.gov\/current\/title-21\/chapter-I\/subchapter-H\/part-880\/subpart-F\/section-880\.5700/);
  assert.match(html, /publications\.aap\.org\/pediatrics\/article\/150\/3\/e2022058859/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-neonatal-phototherapy-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-25T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ فتوتراپی نوزاد، ایمنی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید فتوتراپی نوزاد,فتوتراپی نوزاد در ایران,آزمون پذیرش فتوتراپی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-neonatal-phototherapy-procurement-acceptance"/,
  );
});

test("daily global capnography article includes SSR, current standards, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/capnography-etco2-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /یک عدد EtCO₂ کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید و پذیرش کاپنوگراف/);
  assert.match(html, /Mainstream یا Sidestream/);
  assert.match(html, /ده علامت توقف خرید/);
  assert.match(html, /iso\.org\/standard\/67241\.html/);
  assert.match(html, /iso\.org\/standard\/83477\.html/);
  assert.match(html, /standard__identification_no=45633/);
  assert.match(html, /classification\.cfm\?ID=CCK/);
  assert.match(html, /section-868\.1400/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67388/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /capnography-etco2-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-26T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ کاپنوگرافی، پایش تنفسی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید کاپنوگراف,آزمون پذیرش کاپنوگراف,مانیتور EtCO2/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/capnography-etco2-procurement-acceptance"/,
  );
});

test("daily Iran 12-lead ECG article includes SSR, primary standards, Tehran metadata and acceptance controls", async () => {
  const response = await request(
    "/blog/iran-12-lead-ecg-electrocardiograph-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /تعداد لید کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید دستگاه ECG دوازده‌لید در ایران/);
  assert.match(html, /زنجیره ده الکترود و کابل بیمار/);
  assert.match(html, /ده علامت توقف خرید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2636/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67346/);
  assert.match(html, /standard__identification_no=44849/);
  assert.match(html, /section-870\.2340/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2638/);
  assert.match(html, /dicom\.nema\.org\/medical\/dicom\/current\/output\/chtml\/part04\/sect_b\.5\.html/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-12-lead-ecg-electrocardiograph-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-27T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ECG دوازده‌لید، تشخیص قلب و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه ECG در ایران,خرید الکتروکاردیوگراف دوازده لید,آزمون پذیرش ECG/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-12-lead-ecg-electrocardiograph-procurement-acceptance"/,
  );
});

test("daily global point-of-care blood gas article includes current standards, end-to-end controls and Tehran metadata", async () => {
  const response = await request(
    "/blog/point-of-care-blood-gas-analyzer-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /کارتریج ارزان، نتیجه ارزان نیست/);
  assert.match(html, /۱۲ آزمون خرید آنالایزر گاز خون/);
  assert.match(html, /زنجیره نمونه را پیش از روشن‌کردن دستگاه/);
  assert.match(html, /هزینه هر نتیجه قابل‌گزارش/);
  assert.match(html, /ده علامت توقف خرید/);
  assert.match(html, /iso\.org\/standard\/76677\.html/);
  assert.match(html, /iso\.org\/standard\/71119\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/60197/);
  assert.match(html, /section-862\.1120/);
  assert.match(html, /classification\.cfm\?ID=CHL/);
  assert.match(html, /K223857\.pdf/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /point-of-care-blood-gas-analyzer-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-28T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ گاز خون، آزمایش در محل و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید آنالایزر گاز خون,آزمون پذیرش گاز خون,Point of Care blood gas analyzer/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/point-of-care-blood-gas-analyzer-procurement-acceptance"/,
  );
});

test("daily Iran EEG article includes current amendment, signal-chain acceptance and Tehran metadata", async () => {
  const response = await request(
    "/blog/iran-eeg-electroencephalograph-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /تعداد کانال بیشتر، EEG بهتر نیست/);
  assert.match(html, /۱۲ آزمون خرید الکتروانسفالوگراف در ایران/);
  assert.match(html, /ورودی و کالیبراسیون را با شبیه‌ساز قابل‌ردیابی/);
  assert.match(html, /ویدئو، صدا و Event marker/);
  assert.match(html, /ده علامت توقف خرید/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/26376/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68608/);
  assert.match(html, /section-882\.1400/);
  assert.match(html, /regulationnumber=882\.1400/);
  assert.match(html, /dicom\.nema\.org\/medical\/dicom\/current/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-eeg-electroencephalograph-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-29T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ EEG، نوروفیزیولوژی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه EEG در ایران,خرید الکتروانسفالوگراف,آزمون پذیرش EEG/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-eeg-electroencephalograph-procurement-acceptance"/,
  );
});

test("daily global CSSD washer-disinfector article separates cleaning from disinfection and includes current ISO metadata", async () => {
  const response = await request(
    "/blog/cssd-washer-disinfector-procurement-iso-15883-2024",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /چرخه کامل، ابزار تمیز نیست/);
  assert.match(html, /۱۲ آزمون خرید واشر-دیس‌اینفکتور CSSD/);
  assert.match(html, /Cleaning efficacy را مستقل از دما اثبات کنید/);
  assert.match(html, /A0 یک شاخص مواجهه حرارتی/);
  assert.match(html, /IQ\/OQ\/PQ، Baseline، SLA و پرداخت/);
  assert.match(html, /iso\.org\/standard\/81249\.html/);
  assert.match(html, /iso\.org\/standard\/84377\.html/);
  assert.match(html, /iso\.org\/standard\/68297\.html/);
  assert.match(html, /medical-washers-and-medical-washer-disinfectors/);
  assert.match(html, /cdc\.gov\/infection-control\/hcp\/disinfection-sterilization\/cleaning\.html/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /cssd-washer-disinfector-procurement-iso-15883-2024\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-09-30T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ CSSD، شست‌وشو و ضدعفونی ابزار"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید واشر دیس اینفکتور CSSD,آزمون پذیرش washer disinfector,ISO 15883-1:2024/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/cssd-washer-disinfector-procurement-iso-15883-2024"/,
  );
});

test("daily Iran Class II biosafety-cabinet article proves installed containment and includes NSF 49:2026 metadata", async () => {
  const response = await request(
    "/blog/iran-class-ii-biological-safety-cabinet-procurement-certification",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد سرعت هوا کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید کابینت ایمنی زیستی Class II در ایران/);
  assert.match(html, /Biological safety cabinet، Clean bench و Chemical fume hood یک چیز نیستند/);
  assert.match(html, /Inflow و Downflow را با ابزار کالیبره اندازه بگیرید/);
  assert.match(html, /چهار الگوی Smoke را ببینید/);
  assert.match(html, /نشتی HEPA را روی Media، Gasket و Penetration اسکن کنید/);
  assert.match(html, /Field certification، Baseline، آموزش و پرداخت/);
  assert.match(html, /standards\.nsf\.org\/discussion\/nsfansi-49-2026/);
  assert.match(html, /nsf\.org\/knowledge-library\/improving-lab-safety/);
  assert.match(html, /iris\.who\.int\/bitstream\/handle\/10665\/337957/);
  assert.match(html, /biosafety-in-microbiological-and-biomedical-laboratories\.PDF/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-class-ii-biological-safety-cabinet-procurement-certification\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-01T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ایمنی زیستی، آزمایشگاه و گواهی میدانی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید کابینت ایمنی زیستی در ایران,کابینت ایمنی زیستی Class II,NSF ANSI 49-2026/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-class-ii-biological-safety-cabinet-procurement-certification"/,
  );
});

test("daily global Holter ECG article validates signal, analysis and lifecycle with current primary sources", async () => {
  const response = await request(
    "/blog/ambulatory-holter-ecg-patch-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /مدت ثبت، مدت دادهٔ قابل‌تفسیر نیست/);
  assert.match(html, /۱۲ آزمون خرید هولتر ECG و Patch/);
  assert.match(html, /Holter کلاسیک، Patch recorder، Event recorder، Mobile cardiac telemetry/);
  assert.match(html, /زنجیره سیگنال را با Simulator کالیبره بسنجید/);
  assert.match(html, /Artifact و Motion را از «روز قابل‌تفسیر» جدا نکنید/);
  assert.match(html, /الگوریتم را با Intended use و Raw data قابل‌بازبینی بخرید/);
  assert.match(html, /Pilot، Baseline، SLA و پرداخت/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2666/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67471/);
  assert.match(html, /K253562\.pdf/);
  assert.match(html, /K261569\.pdf/);
  assert.match(html, /K252859\.pdf/);
  assert.match(html, /iso\.org\/standard\/84664\.html/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /ambulatory-holter-ecg-patch-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-02T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ هولتر ECG، پوشیدنی و پایش قلب"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید هولتر ECG,هولتر قلب و ECG Patch,آزمون پذیرش هولتر,IEC 60601-2-47:2012/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/ambulatory-holter-ecg-patch-procurement-acceptance"/,
  );
});

test("daily Iran EMG NCS article validates signal, stimulation and lifecycle with current primary sources", async () => {
  const response = await request(
    "/blog/iran-emg-ncs-electromyograph-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /موج تمیز در دمو کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید EMG\/NCS در ایران/);
  assert.match(html, /کف نویز و حذف Common-mode را در اتاق واقعی بسنجید/);
  assert.match(html, /Stimulator را روی Load، نه روی بدن، آزمون کنید/);
  assert.match(html, /Temperature را اندازه بگیرید و همراه مطالعه نگه دارید/);
  assert.match(html, /ایمنی بیمار دارای Implant را وارد Workflow کنید/);
  assert.match(html, /Pilot، SAT، SLA و پرداخت/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68373/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/107546/);
  assert.match(html, /classification\.cfm\?id=IKN/);
  assert.match(html, /classification\.cfm\?id=IKT/);
  assert.match(html, /patient-safety--considerations-when-performing-an-emg-ncs/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-emg-ncs-electromyograph-procurement-acceptance\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-03T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ EMG\/NCS، الکترودیاگنوز و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه EMG در ایران,خرید EMG NCS,آزمون پذیرش الکترومیوگراف,IEC 60601-2-40:2024/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-emg-ncs-electromyograph-procurement-acceptance"/,
  );
});

test("daily Iran ECMO article validates circuit readiness, alarms, supply and lifecycle", async () => {
  const response = await request(
    "/blog/iran-ecmo-system-procurement-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /فقط RPM و دبی نخرید/);
  assert.match(html, /۱۲ آزمون خرید و آمادگی ECMO در ایران/);
  assert.match(html, /پمپ و Flow را روی Test loop، نه روی نمایشگر، بسنجید/);
  assert.match(html, /اکسیژناتور و مدار را به‌عنوان یک زنجیره آزمون کنید/);
  assert.match(html, /Alarm و Fail-safe را با تزریق خطا تحویل بگیرید/);
  assert.match(html, /باتری، قطع برق و انتقال را زیر بار واقعی/);
  assert.match(html, /مصرفی را از «اقلام همراه» به برنامه تداوم خدمت/);
  assert.match(html, /آموزش را با شبیه‌سازی و Competency/);
  assert.match(html, /Consumable coverage days/);
  assert.match(html, /iso\.org\/standard\/83184\.html/);
  assert.match(html, /classification\.cfm\?ID=QJZ/);
  assert.match(html, /classification\.cfm\?ID=QNR/);
  assert.match(html, /classification\.cfm\?ID=BYS/);
  assert.match(html, /classification\.cfm\?ID=QWF/);
  assert.match(html, /elso-ecmo-guidelines\.aspx/);
  assert.match(html, /elso_2025_narrative_guideline_on_ecmo_training_and\.pdf/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67554/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/6913/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-ecmo-system-procurement-acceptance\.webp/);
  assert.match(
    html,
    /سامانه ECMO همراه پمپ، اکسیژناتور و ابزارهای آزمون جریان و فشار برای پذیرش فنی در بخش مراقبت ویژه/,
  );
  assert.match(html, /2026-10-11T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ ECMO، پشتیبانی قلبی‌ریوی و آمادگی عملیاتی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید ECMO در ایران,دستگاه اکمو,آزمون پذیرش ECMO/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-ecmo-system-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-ecmo-system-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-ecmo-system-procurement-acceptance\.webp"/,
  );
});

test("daily Iran dental unit article validates chair, utilities, waterline and lifecycle", async () => {
  const response = await request(
    "/blog/iran-dental-unit-chair-procurement-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /ظاهر براق کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید یونیت دندان‌پزشکی در ایران/);
  assert.match(html, /Site survey و مرز مسئولیت زیرساخت/);
  assert.match(html, /حرکت صندلی، بار، پایداری و توقف اضطراری/);
  assert.match(html, /ایمنی الکتریکی را روی سیستم نصب‌شده/);
  assert.match(html, /Waterline را با برنامه درمان، پایش و اقدام اصلاحی/);
  assert.match(html, /آب، هوا، ساکشن و فاضلاب را هم‌زمان/);
  assert.match(html, /Handpiece، Hose و Foot control/);
  assert.match(html, /Cost per ready treatment hour/);
  assert.match(html, /iso\.org\/standard\/69100\.html/);
  assert.match(html, /iso\.org\/standard\/74497\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/27876/);
  assert.match(html, /dental-unit-water-quality\.html/);
  assert.match(html, /iso\.org\/standard\/58009\.html/);
  assert.match(html, /iso\.org\/standard\/68461\.html/);
  assert.match(html, /iso\.org\/standard\/72421\.html/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-dental-unit-chair-procurement-acceptance\.webp/);
  assert.match(
    html,
    /یونیت و صندلی دندان‌پزشکی همراه چراغ، اینسترومنت، ابزار آزمون برق، فشار، ساکشن و نمونه‌های آب برای پذیرش فنی/,
  );
  assert.match(html, /2026-10-15T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ یونیت دندان‌پزشکی، زیرساخت و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید یونیت دندان‌پزشکی در ایران,آزمون پذیرش یونیت دندان‌پزشکی,صندلی دندان‌پزشکی,ISO 7494-1,ISO 7494-2/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-dental-unit-chair-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-dental-unit-chair-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-dental-unit-chair-procurement-acceptance\.webp"/,
  );
});

test("daily global manufacturer information article validates identity, access and document control", async () => {
  const response = await request(
    "/blog/medical-device-manufacturer-information-procurement-iso-20417-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /یک PDF کافی نیست/);
  assert.match(html, /۱۲ آزمون اطلاعات سازنده پس از ISO 20417:2026/);
  assert.match(html, /ماتریس اطلاعات قابل‌اعمال/);
  assert.match(html, /U DI|UDI/);
  assert.match(html, /برچسب را در شرایط استفاده واقعی بخوانید/);
  assert.match(html, /معنی نمادها را با ISO 15223-1/);
  assert.match(html, /زبان، قالب و دسترسی را برای روز قطع اینترنت/);
  assert.match(html, /Revision، تغییر و آرشیو را به Gate پرداخت/);
  assert.match(html, /Identifier reconciliation rate/);
  assert.match(html, /Point-of-use retrieval success/);
  assert.match(html, /iso\.org\/standard\/20417/);
  assert.match(html, /iso\.org\/standard\/77326\.html/);
  assert.match(html, /unique-device-identification-system-udi-system\/udi-basics/);
  assert.match(html, /celex%3A32017R0745/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /medical-device-manufacturer-information-procurement-iso-20417-2026\.webp/);
  assert.match(
    html,
    /میز پذیرش فنی تجهیزات پزشکی با مانیتور، پمپ، بسته‌بندی، اسکنر UDI، دیتالاگر حمل و پرونده اسناد سازنده/,
  );
  assert.match(html, /2026-10-14T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ اطلاعات سازنده، برچسب‌گذاری و پرونده تحویل"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="ISO 20417:2026,اطلاعات سازنده تجهیزات پزشکی,برچسب تجهیزات پزشکی,IFU تجهیزات پزشکی,UDI تجهیزات پزشکی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-manufacturer-information-procurement-iso-20417-2026"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/medical-device-manufacturer-information-procurement-iso-20417-2026"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/medical-device-manufacturer-information-procurement-iso-20417-2026\.webp"/,
  );
});

test("daily global heater-cooler article validates thermal performance, contamination controls and lifecycle", async () => {
  const response = await request(
    "/blog/heater-cooler-procurement-cardiac-surgery-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /دمای درست کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید Heater‑Cooler/);
  assert.match(html, /عملکرد گرمایش و سرمایش را با حسگر مستقل/);
  assert.match(html, /آلارم و رفتار خطا را با تزریق کنترل‌شده/);
  assert.match(html, /کیفیت آب، Fill\/Drain و خوردگی/);
  assert.match(html, /پاک‌سازی و ضدعفونی را از ادعا/);
  assert.match(html, /جهت خروجی هوا و جای دستگاه/);
  assert.match(html, /Cost per ready case/);
  assert.match(html, /what-heater-cooler-device/);
  assert.match(html, /recommendations-use-water-based-heater-cooler-devices/);
  assert.match(html, /fdas-ongoing-evaluation-and-continued-monitoring/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/90577/);
  assert.match(html, /mmwr\/volumes\/65\/wr\/mm6540a6\.htm/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /heater-cooler-procurement-cardiac-surgery-acceptance\.webp/);
  assert.match(
    html,
    /دستگاه Heater-Cooler متحرک با مدار آب بسته، مبدل حرارتی و ابزارهای پذیرش فنی در اتاق عمل قلب خالی/,
  );
  assert.match(html, /2026-10-16T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ Heater-Cooler، جراحی قلب و کنترل آلودگی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید Heater-Cooler,دستگاه Heater-Cooler جراحی قلب,Heater-Cooler device procurement/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/heater-cooler-procurement-cardiac-surgery-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/heater-cooler-procurement-cardiac-surgery-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/heater-cooler-procurement-cardiac-surgery-acceptance\.webp"/,
  );
});

test("daily global surgical plume evacuation article covers the 2026 ISO amendment and acceptance controls", async () => {
  const response = await request(
    "/blog/surgical-smoke-evacuation-system-procurement-iso-16571-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /مکش روی کاتالوگ کافی نیست؛ ۱۲ آزمون خرید دودگیر جراحی/);
  assert.match(html, /ISO 16571:2024\/Amd 1:2026/);
  assert.match(html, /فاصله نازل از محل تولید/);
  assert.match(html, /فیلتر ذره را از کنترل گاز و بخار جدا کنید/);
  assert.match(html, /آلارم و وضعیت فیلتر را آزمون‌پذیر کنید/);
  assert.match(html, /هزینه دودگیری هر عمل/);
  assert.match(html, /iso\.org\/standard\/83065\.html/);
  assert.match(html, /iso\.org\/standard\/91604\.html/);
  assert.match(html, /cfStandards\/detail/);
  assert.match(html, /cdc\.gov\/niosh\/engcontrols\/ecd\/detail193\.html/);
  assert.match(html, /osha\.gov\/laser-electrosurgery-plume/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(
    html,
    /surgical-smoke-evacuation-system-procurement-iso-16571-2026\.webp/,
  );
  assert.match(
    html,
    /دودگیر جراحی متحرک با فیلتر و شیلنگ جذب متصل به قلم الکتروسرجری روی میز ابزار در اتاق عمل خالی/,
  );
  assert.match(html, /2026-10-18T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ دودگیر جراحی، کنترل plume و ISO 16571:2026"/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/surgical-smoke-evacuation-system-procurement-iso-16571-2026"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/surgical-smoke-evacuation-system-procurement-iso-16571-2026"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/surgical-smoke-evacuation-system-procurement-iso-16571-2026\.webp"/,
  );
});

test("daily Iran medical ceiling pendant article validates structure, services and room acceptance", async () => {
  const response = await request(
    "/blog/iran-medical-ceiling-pendant-procurement-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /دو بازو کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید پندنت پزشکی در ایران پیش از ویرایش ۲۰۲۶/);
  assert.match(html, /ویرایش پنجم ISO 11197/);
  assert.match(html, /در حال انتشار/);
  assert.match(html, /سازه سقف را پیش از سفارش تأیید کنید/);
  assert.match(html, /بار ایمن را با توزیع واقعی بسنجید/);
  assert.match(html, /Reach، حرکت، ترمز و Drift را زیر بار/);
  assert.match(html, /ترمینال‌های گاز و وکیوم را مستقل از ظاهر/);
  assert.match(html, /برق عادی، اضطراری و هم‌بندی/);
  assert.match(html, /Room SAT pass rate/);
  assert.match(html, /iso\.org\/standard\/74384\.html/);
  assert.match(html, /iso\.org\/standard\/85403\.html/);
  assert.match(html, /iso\.org\/standard\/67451\.html/);
  assert.match(html, /iso\.org\/standard\/60061\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/2606/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/6913/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-medical-ceiling-pendant-procurement-acceptance\.webp/);
  assert.match(
    html,
    /پندنت سقفی پزشکی دو بازو همراه ترمینال‌های گاز و برق و وزنه‌های آزمون برای پذیرش فنی اتاق عمل/,
  );
  assert.match(html, /2026-10-13T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ پندنت پزشکی، زیرساخت اتاق و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید پندنت پزشکی در ایران,پندنت اتاق عمل,پندنت ICU,Medical supply unit,ISO 11197/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-medical-ceiling-pendant-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-medical-ceiling-pendant-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-medical-ceiling-pendant-procurement-acceptance\.webp"/,
  );
});

test("daily global surgical microscope article validates optics, light, motion and lifecycle", async () => {
  const response = await request(
    "/blog/surgical-operation-microscope-procurement-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /بزرگ‌نمایی بیشتر، دید بهتر نیست/);
  assert.match(html, /۱۲ آزمون خرید میکروسکوپ جراحی/);
  assert.match(html, /کیفیت اپتیک را در چند بزرگ‌نمایی و فاصله کاری بسنجید/);
  assert.match(html, /روشنایی، یکنواختی و خطر نوری را از هم جدا کنید/);
  assert.match(html, /تعادل، حرکت، ترمز و Drift را با پیکربندی کامل/);
  assert.match(html, /ویدئو، 3D و ضبط را با Latency و داده واقعی/);
  assert.match(html, /Fluorescence، Navigation و Overlay را قابلیت مستقل/);
  assert.match(html, /Cost per usable operating hour/);
  assert.match(html, /iso\.org\/standard\/69819\.html/);
  assert.match(html, /iso\.org\/standard\/44537\.html/);
  assert.match(html, /iso\.org\/standard\/79919\.html/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67554/);
  assert.match(html, /section-878\.4700/);
  assert.match(html, /classification\.cfm\?ID=FSO/);
  assert.match(html, /classification\.cfm\?ID=HRM/);
  assert.match(html, /DEN180024\.pdf/);
  assert.match(html, /iso\.org\/standard\/81720\.html/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /surgical-operation-microscope-procurement-acceptance\.webp/);
  assert.match(
    html,
    /میکروسکوپ جراحی چرخ‌دار همراه دوربین، چشمی دستیار و ابزارهای آزمون اپتیک و روشنایی در اتاق عمل/,
  );
  assert.match(html, /2026-10-10T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ میکروسکوپ جراحی، اپتیک و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید میکروسکوپ جراحی,آزمون پذیرش میکروسکوپ جراحی,ISO 10936-1/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/surgical-operation-microscope-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/surgical-operation-microscope-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/surgical-operation-microscope-procurement-acceptance\.webp"/,
  );
});

test("daily Iran phaco vitrectomy article validates fluidics, reprocessing and lifecycle", async () => {
  const response = await request(
    "/blog/iran-phacoemulsification-vitrectomy-system-procurement-acceptance",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /فقط نرخ خلأ نخرید/);
  assert.match(html, /۱۲ آزمون خرید دستگاه فیکو و ویترکتومی در ایران/);
  assert.match(html, /Fluidics را با Occlusion و شکست Occlusion بسنجید/);
  assert.match(html, /خروجی فیکو، Tuning و هندپیس/);
  assert.match(html, /ویترکتور را با Gauge و بار واقعی/);
  assert.match(html, /ذرات، بسته‌بندی، محلول و مصرفی/);
  assert.match(html, /بازفرآوری هندپیس و Tray/);
  assert.match(html, /Cost per completed case/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68607/);
  assert.match(html, /standard__identification_no=45449/);
  assert.match(html, /classification\.cfm\?ID=MUS/);
  assert.match(html, /standard\/83634\.html/);
  assert.match(html, /endotoxin-testing-recommendations/);
  assert.match(html, /reprocessing-reusable-medical-devices/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(
    html,
    /iran-phacoemulsification-vitrectomy-system-procurement-acceptance\.webp/,
  );
  assert.match(
    html,
    /دستگاه فیکو و ویترکتومی چشم‌پزشکی همراه هندپیس، پدال و تجهیزات آزمون فشار و جریان برای پذیرش فنی/,
  );
  assert.match(html, /2026-10-09T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ فیکو، ویترکتومی و پذیرش فنی تجهیزات چشم‌پزشکی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه فیکو در ایران,خرید دستگاه ویترکتومی,آزمون پذیرش فیکو,IEC 80601-2-58:2024/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-phacoemulsification-vitrectomy-system-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-phacoemulsification-vitrectomy-system-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-phacoemulsification-vitrectomy-system-procurement-acceptance\.webp"/,
  );
});

test("daily global radiotherapy Linac article validates beam, IGRT, commissioning and lifecycle", async () => {
  const response = await request(
    "/blog/radiotherapy-linac-igrt-procurement-acceptance-2026",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۲ آزمون خرید Linac و IGRT/);
  assert.match(html, /Clinical scope و ظرفیت/);
  assert.match(html, /Bunker و زیرساخت/);
  assert.match(html, /Beam data و دزیمتری/);
  assert.match(html, /MLC، میدان کوچک/);
  assert.match(html, /IGRT را به‌عنوان حلقه هندسی کامل/);
  assert.match(html, /TPS و Commissioning/);
  assert.match(html, /OIS، Record &amp; Verify و DICOM‑RT/);
  assert.match(html, /هزینه هر فراکشن/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/31388/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/67429/);
  assert.match(html, /standard__identification_no=46150/);
  assert.match(html, /publications\/15048\/absorbed-dose-determination/);
  assert.match(html, /TRS430_web\.pdf/);
  assert.match(html, /sect_7\.14\.5\.html/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /radiotherapy-linac-igrt-procurement-acceptance-2026\.webp/);
  assert.match(
    html,
    /شتاب‌دهنده خطی رادیوتراپی همراه فانتوم آب و تجهیزات دزیمتری برای آزمون پذیرش و Commissioning در اتاق درمان/,
  );
  assert.match(html, /2026-10-08T08:00:00\+03:30/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ رادیوتراپی، Linac، IGRT و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید شتاب‌دهنده خطی رادیوتراپی,آزمون پذیرش Linac,خرید IGRT,Commissioning شتاب‌دهنده خطی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/radiotherapy-linac-igrt-procurement-acceptance-2026"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/radiotherapy-linac-igrt-procurement-acceptance-2026"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/radiotherapy-linac-igrt-procurement-acceptance-2026\.webp"/,
  );
});

test("daily Iran dental CBCT article validates FOV, dose, image quality, DICOM and lifecycle", async () => {
  const response = await request(
    "/blog/iran-dental-cbct-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /وُکسل کوچک، تصویر بهتر نیست/);
  assert.match(html, /۱۲ آزمون خرید CBCT دندان‌پزشکی در ایران/);
  assert.match(html, /سؤال بالینی را به FOV تبدیل کنید/);
  assert.match(html, /Positioning، Alignment و Collimation/);
  assert.match(html, /کیفیت تصویر را با فانتوم و داده عددی Baseline کنید/);
  assert.match(html, /وُکسل، Resolution و آرتیفکت را جداگانه بسنجید/);
  assert.match(html, /DICOM، PACS، Worklist و گزارش دز/);
  assert.match(html, /SAT، QC، آموزش، SLA و TCO/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/68977/);
  assert.match(html, /standard__identification_no=43271/);
  assert.match(html, /aapm\.org\/pubs\/reports\/detail\.asp\?docid=279/);
  assert.match(html, /dental-cone-beam-computed-tomography/);
  assert.match(html, /section-892\.1750/);
  assert.match(html, /sect_uuuu\.3\.2\.6\.5\.html/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-dental-cbct-procurement-acceptance\.webp/);
  assert.match(
    html,
    /دستگاه CBCT دندان‌پزشکی همراه فانتوم سر و دزیمتر برای آزمون پذیرش و کنترل کیفیت در اتاق تصویربرداری/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-07T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ CBCT دندان‌پزشکی، حفاظت پرتویی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید CBCT دندانپزشکی در ایران,آزمون پذیرش CBCT,کنترل کیفیت CBCT دندانپزشکی,فانتوم CBCT/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-dental-cbct-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-dental-cbct-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-dental-cbct-procurement-acceptance\.webp"/,
  );
});

test("daily global DXA article validates calibration, cross-calibration, data and lifecycle", async () => {
  const response = await request(
    "/blog/dxa-bone-densitometer-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد T‑score کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید و پذیرش دستگاه DXA/);
  assert.match(html, /کالیبراسیون و Baseline فانتوم را از روز اول بسازید/);
  assert.match(html, /Precision، Repeatability و LSC را با هم اشتباه نگیرید/);
  assert.match(html, /Accuracy، پایداری و Cross-calibration/);
  assert.match(html, /DICOM، Export، Backup و Reanalysis را واقعی آزمایش کنید/);
  assert.match(html, /Pilot، SAT، Baseline، SLA و TCO/);
  assert.match(html, /section-892\.1170/);
  assert.match(html, /classification\.cfm\?id=KGI/);
  assert.match(html, /iscd\.org\/official-positions-2023/);
  assert.match(html, /Publications\/PDF\/Pub1479_web\.pdf/);
  assert.match(html, /GetDocumentView\?docId=48/);
  assert.match(html, /dicom\.nema\.org/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /dxa-bone-densitometer-procurement-acceptance\.webp/);
  assert.match(
    html,
    /دستگاه DXA سنجش تراکم استخوان همراه فانتوم ستون فقرات و ابزار کنترل کیفیت برای آزمون پذیرش/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-06T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ DXA، سنجش تراکم استخوان و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه DXA,دستگاه سنجش تراکم استخوان,آزمون پذیرش DXA,کنترل کیفیت DXA/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/dxa-bone-densitometer-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/dxa-bone-densitometer-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/dxa-bone-densitometer-procurement-acceptance\.webp"/,
  );
});

test("daily Iran mobile C-arm article validates image quality, dose, integration and lifecycle", async () => {
  const response = await request(
    "/blog/iran-mobile-c-arm-fluoroscopy-procurement-acceptance",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد پیکسل کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید C‑arm سیار در ایران/);
  assert.match(html, /کیفیت تصویر را با Phantom و در همه Modeهای قراردادی اندازه بگیرید/);
  assert.match(html, /کیفیت تصویر و دز را هم‌زمان روی منحنی مقایسه کنید/);
  assert.match(html, /Pulse، Last Image Hold، Timer و هشدارهای دز/);
  assert.match(html, /DICOM، PACS و RDSR را انتها‌به‌انتها آزمایش کنید/);
  assert.match(html, /Pilot، SAT، Baseline، SLA و TCO/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/69988/);
  assert.match(html, /webstore\.iec\.ch\/en\/publication\/64680/);
  assert.match(html, /section-1020\.32/);
  assert.match(html, /publications\/14890\/handbook-of-basic-quality-control-tests/);
  assert.match(html, /sect_UUUU\.4\.html/);
  assert.match(html, /qavanin\.ir\/Law\/TreeText/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /iran-mobile-c-arm-fluoroscopy-procurement-acceptance\.webp/);
  assert.match(
    html,
    /دستگاه C-arm سیار کنار تخت رادیولوسنت همراه فانتوم کیفیت تصویر و دزیمتر برای آزمون پذیرش فنی/,
  );
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-05T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"ایران؛ C‑arm سیار، فلوروسکوپی و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید دستگاه C-arm در ایران,سی آرم اتاق عمل,تست پذیرش C-arm,کنترل کیفیت فلوروسکوپی/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-mobile-c-arm-fluoroscopy-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta property="og:url" content="https:\/\/clinoromedical\.com\/blog\/iran-mobile-c-arm-fluoroscopy-procurement-acceptance"/,
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/clinoromedical\.com\/assets\/blog\/iran-mobile-c-arm-fluoroscopy-procurement-acceptance\.webp"/,
  );
});

test("daily global oxygen concentrator article validates output, alarms and lifecycle against the 2026 standard", async () => {
  const response = await request(
    "/blog/medical-oxygen-concentrator-procurement-iso-80601-2-69-2026",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /عدد لیتر‌بر‌دقیقه کافی نیست/);
  assert.match(html, /۱۲ آزمون خرید اکسیژن‌ساز پس از استاندارد ۲۰۲۶/);
  assert.match(html, /خلوص را در تمام دبی‌ها اندازه بگیرید/);
  assert.match(html, /Flow، Pressure و Overdraw را جدا آزمایش کنید/);
  assert.match(html, /Alarm و Oxygen sensor را با Fault واقعی تحریک کنید/);
  assert.match(html, /Filter، Compressor و Sieve bed را از پشت پنل ببینید/);
  assert.match(html, /Pilot، SAT، Backup و SLA/);
  assert.match(html, /iso\.org\/standard\/87164\.html/);
  assert.match(html, /cfStandards\/results\.cfm/);
  assert.match(html, /section-868\.5440/);
  assert.match(html, /9789241516914/);
  assert.match(html, /TPP-for-Oxygen-Concentrator-April-2022\.pdf/);
  assert.match(html, /9789240101616/);
  assert.match(html, /href="\/procurement"/);
  assert.match(html, /href="\/contact"/);
  assert.match(html, /medical-oxygen-concentrator-procurement-iso-80601-2-69-2026\.webp/);
  assert.match(html, /تصویر تولیدشده برای Clinoro/);
  assert.match(html, /2026-10-04T08:00:00\+03:30/);
  assert.match(html, /"@type":"Article"/);
  assert.match(
    html,
    /"articleSection":"جهانی؛ اکسیژن‌درمانی، استاندارد ۲۰۲۶ و پذیرش فنی"/,
  );
  assert.match(
    html,
    /<meta name="keywords" content="خرید اکسیژن ساز پزشکی,آزمون پذیرش اکسیژن ساز,ISO 80601-2-69:2026/,
  );
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-oxygen-concentrator-procurement-iso-80601-2-69-2026"/,
  );
});

test("daily alarm-management article includes complete SSR content, international primary sources and licensed local image", async () => {
  const response = await request("/blog/medical-device-alarm-management");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /۱۰ کنترل برای برنامه Alarm Safety/);
  assert.match(html, /چهار خط قرمز/);
  assert.match(html, /href="\/blog\/medical-device-adverse-event-file"/);
  assert.match(html, /psnet\.ahrq\.gov/);
  assert.match(html, /fda\.gov\/files\/medical/);
  assert.match(html, /Managing_medical_devices\.pdf/);
  assert.match(html, /medical-device-alarm-management\.jpg/);
  assert.match(html, /Public Domain/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /2026-08-03T08:00:00\+04:00/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/medical-device-alarm-management"/,
  );
});

test("product detail renders structured data and technical content", async () => {
  const response = await request("/products/ultrasound-imaging-system");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /\"@type\":\"WebPage\"/);
  assert.doesNotMatch(html, /\"@type\":\"Product\"/);
  assert.match(html, /مشخصات قابل انتخاب/);
  assert.match(html, /PROCUREMENT DECISION PACK/);
  assert.match(html, /بسته تصمیم خرید این گروه محصول/);
  assert.match(html, /PRODUCT INTELLIGENCE/);
  assert.match(html, /سطح شواهد فعلی/);
  assert.match(html, /"@type":"FAQPage"/);
  assert.match(html, /"mainEntity":\{"@type":"Thing"/);
  assert.match(html, /درخواست پیشنهاد و دیتاشیت/);
  assert.match(html, /CC BY 4\.0/);
});

test("catalog exposes the buyer Decision Pack and lifecycle cost workspace", async () => {
  const [response, browser, pack] = await Promise.all([
    request("/products"),
    readFile(new URL("../app/products/product-browser.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/products/decision-pack.tsx", import.meta.url), "utf8"),
  ]);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /مقایسه برای تصمیم خرید/);
  assert.match(browser, /Decision Pack/);
  assert.match(browser, /DecisionPackWorkspace/);
  assert.match(pack, /TOTAL COST OF OWNERSHIP/);
  assert.match(pack, /برآورد برنامه‌ریزی هزینه چرخه عمر/);
  assert.match(pack, /اطلاعات گروه محصول/);
  assert.match(pack, /این محاسبه فقط ابزار برنامه‌ریزی است/);
});

test("English buyer journey renders complete localized server HTML", async () => {
  const localeControl = await readFile(
    new URL("../app/en/document-locale.tsx", import.meta.url),
    "utf8",
  );
  assert.match(localeControl, /root\.lang = "en"/);
  assert.match(localeControl, /root\.dir = "ltr"/);
  const routes = [
    ["/en", /BUYER DECISION SYSTEM/],
    ["/en/products", /Equipment decisions with lifecycle context/],
    ["/en/products/icu-patient-monitor", /PROCUREMENT INTELLIGENCE/],
    ["/en/credentials", /Trust is documented, not implied/],
    ["/en/contact", /Start with the project, not the catalogue/],
    ["/en/privacy", /Information we collect/],
    ["/en/terms", /Equipment information/],
  ];
  for (const [path, expected] of routes) {
    const response = await request(path);
    const html = await response.text();
    assert.equal(response.status, 200, path);
    assert.match(html, expected, path);
    assert.match(html, /lang="en" dir="ltr"/, path);
    assert.match(html, /PRECISION · TRUST · INNOVATION · COMMERCE/, path);
  }
  const response = await request("/en/products/icu-patient-monitor");
  const html = await response.text();
  assert.match(html, /rel="alternate" hrefLang="fa-IR"/);
  assert.match(html, /rel="canonical" href="https:\/\/clinoromedical\.com\/en\/products\/icu-patient-monitor"/);
  assert.match(html, /"inLanguage":"en"/);
  assert.match(html, /Protected and backup power/);
  assert.match(html, /<meta property="og:locale" content="en_US"/);
  assert.match(html, /<meta name="twitter:title" content="ICU Patient Monitor \| Clinoro"/);
  const contactResponse = await request("/en/contact");
  assert.match(await contactResponse.text(), /href="\/en\/privacy"/);
});

test("discovery files expose public routes and protect admin paths", async () => {
  const sitemapResponse = await request("/sitemap.xml");
  const sitemap = await sitemapResponse.text();
  assert.equal(sitemapResponse.status, 200);
  assert.doesNotMatch(sitemap, /<lastmod>(?:09|16):00<\/lastmod>/);
  assert.doesNotMatch(sitemap, /Invalid Date/);
  const blogUrls = [
    ...sitemap.matchAll(
      /<loc>(https:\/\/clinoromedical\.com\/blog\/[^<]+)<\/loc>/g,
    ),
  ].map((match) => match[1]);
  assert.equal(blogUrls.length, 128);
  assert.equal(new Set(blogUrls).size, blogUrls.length);
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/heater-cooler-procurement-cardiac-surgery-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-dental-unit-chair-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-manufacturer-information-procurement-iso-20417-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-ceiling-pendant-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-ecmo-system-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/surgical-operation-microscope-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-phacoemulsification-vitrectomy-system-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/radiotherapy-linac-igrt-procurement-acceptance-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-dental-cbct-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/dxa-bone-densitometer-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-mobile-c-arm-fluoroscopy-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-oxygen-concentrator-procurement-iso-80601-2-69-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-emg-ncs-electromyograph-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/ambulatory-holter-ecg-patch-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-class-ii-biological-safety-cabinet-procurement-certification/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/cssd-washer-disinfector-procurement-iso-15883-2024/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-eeg-electroencephalograph-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/point-of-care-blood-gas-analyzer-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-12-lead-ecg-electrocardiograph-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/capnography-etco2-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-neonatal-phototherapy-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/pet-ct-procurement-acceptance-iec-61675-1/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-gas-pipeline-commissioning-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/surgical-light-procurement-iec-60601-2-41/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-operating-table-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-refrigerator-freezer-cold-chain-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-endoscopy-tower-reprocessing-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/pulse-oximeter-procurement-iso-80601-2-61-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-laboratory-centrifuge-procurement-iec-61010-2-020-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-laser-procurement-iec-60601-2-22-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-suction-pump-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/adult-medical-bed-procurement-iec-80601-2-52-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-neonatal-incubator-radiant-warmer-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/digital-mammography-tomosynthesis-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-electrosurgical-unit-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/ultrasound-probe-lifecycle-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-defibrillator-aed-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-software-license-vendor-lock-in-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/eu-medical-device-eifu-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-equipment-electrical-site-readiness/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/surgical-smoke-evacuation-system-procurement-iso-16571-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-interoperability-acceptance-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/home-healthcare-medical-device-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-used-refurbished-medical-device-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/eu-mdr-legacy-device-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-ct-xray-site-readiness-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/eu-ai-act-medical-device-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-cssd-steam-sterilizer-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/laboratory-reagent-rental-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-hemodialysis-ro-water-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/robot-assisted-surgery-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-icu-ventilator-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/mri-system-procurement-acceptance-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-infusion-syringe-pump-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/spectral-photon-counting-ct-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-patient-monitor-procurement-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/products\/icu-patient-monitor/,
  );
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/credentials/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en<\/loc>/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/products<\/loc>/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/products\/icu-patient-monitor/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/credentials/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/contact/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/privacy/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/en\/terms/);
  assert.match(sitemap, /https:\/\/clinoromedical\.com\/terms/);
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/qmsr-supplier-quality-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-cmms-who-2025/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-shortage-continuity-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/reusable-device-reprocessing/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/eudamed-procurement-2026/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/lab-analyzer-acceptance/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/servicing-vs-remanufacturing/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-adverse-event-file/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-device-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/ai-device-pccp-procurement/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-device-calibration/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-decommissioning/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-hospital-oxygen-concentrator/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/loan-medical-device-control/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-device-warehouse/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/medical-device-alarm-management/,
  );
  assert.match(
    sitemap,
    /https:\/\/clinoromedical\.com\/blog\/iran-medical-device-after-sales-service-contract/,
  );
  const robotsResponse = await request("/robots.txt");
  const robots = await robotsResponse.text();
  assert.equal(robotsResponse.status, 200);
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Sitemap: https:\/\/clinoromedical\.com\/sitemap\.xml/);
});

test("blog timestamp, canonical, Open Graph and Article JSON-LD share one valid value", async () => {
  const response = await request(
    "/blog/iran-skincare-product-authenticity-check",
  );
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/blog\/iran-skincare-product-authenticity-check"/,
  );
  assert.equal(
    (html.match(/2026-08-04T09:00:00\+04:00/g) ?? []).length >= 2,
    true,
  );
  assert.match(html, /"datePublished":"2026-08-04T09:00:00\+04:00"/);
});

test("terms page is public and canonical", async () => {
  const response = await request("/terms");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /شرایط استفاده/);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/clinoromedical\.com\/terms"/,
  );
});

test("every published article has clean prose and at most one deduplicated paragraph bibliography",async()=>{
  const sitemap=await (await request('/sitemap.xml')).text();
  const paths=[...sitemap.matchAll(/<loc>https:\/\/clinoromedical\.com(\/blog\/[^<]+)<\/loc>/g)].map(match=>match[1]);
  assert.ok(paths.length>=94);
  for(const path of paths){
    const response=await request(path);
    const html=await response.text();
    assert.equal(response.status,200,path);
    const body=html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(body,path);
    assert.doesNotMatch(body,/https?:\/\/|\]\((?:https?:)?\/\//,path);
    assert.doesNotMatch(html,/class="source-card/);
    const bibliographies=[...html.matchAll(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/g)];
    assert.ok(bibliographies.length<=1,path);
    if(bibliographies.length){
      const references=bibliographies[0][1];
      assert.equal((references.match(/<p>/g)||[]).length,1,path);
      const urls=[...references.matchAll(/href="([^"]+)"/g)].map(match=>match[1]);
      assert.equal(urls.length,new Set(urls).size,path);
      assert.ok(html.indexOf(bibliographies[0][0])>html.indexOf('blog-article-body'),path);
    }
  }
});

test("article rendering reads content once per request and observes the next saved document",async()=>{
  let footerText="REQUEST-CONTENT-FIRST";
  let reads=0;
  const db={prepare(sql){const statement={bind(){return statement;},async first(){if(sql.includes("site_content")){reads++;return {document:JSON.stringify({general:{footerText}})};}return null;},async all(){return {results:[]};},async run(){return {meta:{changes:0}};}};return statement;},async batch(){return [];}};
  for(const marker of ["REQUEST-CONTENT-FIRST","REQUEST-CONTENT-SECOND"]){
    footerText=marker;reads=0;
    const response=await worker.fetch(new Request("https://clinoromedical.com/blog/iran-neonatal-phototherapy-procurement-acceptance"),{...env,DB:db},context);
    const html=await response.text();
    assert.equal(response.status,200);
    assert.match(html,new RegExp(marker));
    assert.equal(reads,1,"layout, metadata and article must share the request's content read");
  }
});


test("Iran hematology analyzer guide proves workflow, method performance and grouped sources", async () => {
  const slug = "iran-hematology-analyzer-cell-counter-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /فلگ بیشتر، CBC بهتر نیست/);
  assert.match(html, /۲۹ آوریل ۲۰۲۶/);
  assert.match(html, /CLSI H20/);
  assert.match(html, /CLSI H26/);
  assert.match(html, /CBC قابل‌گزارش در ساعت/);
  assert.match(html, /هزینه پیشنهادی هر CBC قابل‌گزارش/);
  assert.match(html, /مجوز عرضه در ایران نیست/);
  assert.match(html, /2026-10-21T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /آنالایزر هماتولوژی پنج‌بخشی بدون برند/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
  const post = {slug, title: "فلگ بیشتر، CBC بهتر نیست", excerpt: "سل‌کانتر", category: "ایران؛ هماتولوژی"};
  assert.equal(filterBlogPosts([post], "سل کانتر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "همات")[0]?.id, slug);
});

test("Iran tourniquet guide verifies configuration, pressure, legal evidence and discovery", async () => {
  const slug = "iran-surgical-pneumatic-tourniquet-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["تورنیکه جراحی را با کاف بخرید", "مصوب ۱ دی ۱۳۹۷", "ماده ۱۲", "K202919", "۲۰ مه ۲۰۲۱", "IEC 60601‑1:2005+A1:2012+A2:2020", "این متن تجویز فشار", "هزینه پیشنهادی هر عمل قابل‌پشتیبانی", "2026-10-29T08:05:00+03:30"]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /کنترلر تورنیکه پنوماتیک بدون برند/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید تورنیکه پنوماتیک جراحی", excerpt: "کاف و LOP", category: "ایران؛ اتاق عمل"};
  assert.equal(filterBlogPosts([post], "تورنیکه")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "تورن")[0]?.id, slug);
});

test("global patient warming guide separates patient temperature, system output and safety evidence", async () => {
  const slug = "patient-warming-system-procurement-iec-60601-2-35";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /دمای خروجی، دمای بیمار نیست/);
  assert.match(html, /IEC 60601‑2‑35:2020\+A1:2023/);
  assert.match(html, /TRF 60601‑2‑35E:2024/);
  assert.match(html, /Product Code DWJ/);
  assert.match(html, /۷ آوریل ۲۰۲۶/);
  assert.match(html, /این متن تجویز دمای درمان/);
  assert.match(html, /هزینه پیشنهادی هر عمل قابل‌پشتیبانی/);
  assert.match(html, /2026-10-26T10:45:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.doesNotMatch(body, /\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  for (const route of ["/blog", "/sitemap.xml"]) {
    assert.ok((await (await request(route)).text()).includes(`/blog/${slug}`), route);
  }
  const post = {slug, title: "خرید گرم‌کننده بیمار", excerpt: "Forced-air warming", category: "جهانی؛ اتاق عمل"};
  assert.equal(filterBlogPosts([post], "گرم کننده")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "Forced")[0]?.id, slug);
});

test("Iran electrotherapy guide verifies real output, combination-device boundaries and grouped primary sources", async () => {
  const slug = "iran-electrotherapy-tens-nmes-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /تعداد کانال، درمان بهتر نیست/);
  assert.match(html, /IEC 60601‑2‑10:2012\+A1:2016\+A2:2023/);
  assert.match(html, /Product Code GZJ/);
  assert.match(html, /IEC 61689:2022/);
  assert.match(html, /هزینه پیشنهادی هر جلسه قابل‌تحویل/);
  assert.match(html, /این مقاله پروتکل درمان یا تجویز TENS/);
  assert.match(html, /مجوز عرضه در ایران محسوب نمی‌شود/);
  assert.match(html, /2026-10-25T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /دستگاه الکتروتراپی بدون برند با چهار کانال، کابل‌ها، الکترودها/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
  const post = {slug, title: "تعداد کانال، درمان بهتر نیست؛ ۱۲ آزمون خرید دستگاه الکتروتراپی", excerpt: "TENS و NMES", category: "ایران؛ فیزیوتراپی و الکتروتراپی"};
  assert.equal(filterBlogPosts([post], "الکتروتراپی")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "TENS")[0]?.id, slug);
});

test("global CPAP and APAP guide verifies the complete therapy system and groups primary sources", async () => {
  const slug = "cpap-apap-sleep-apnea-procurement-iso-80601-2-70-2025";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /فشار روی نمایشگر کافی نیست/);
  assert.match(html, /ISO 80601‑2‑70:2025/);
  assert.match(html, /ISO 17510:2025/);
  assert.match(html, /ISO 80601‑2‑74:2026/);
  assert.match(html, /Product Code QBY/);
  assert.match(html, /۱۲ سپتامبر ۲۰۲۵/);
  assert.match(html, /هزینه پیشنهادی هر شب قابل‌استفاده/);
  assert.match(html, /این مقاله تجویز CPAP/);
  assert.match(html, /2026-10-24T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /دستگاه CPAP بدون برند با Humidifier، دو ماسک تنفسی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
  const post = {slug, title: "فشار روی نمایشگر کافی نیست؛ ۱۲ آزمون خرید CPAP و APAP", excerpt: "درمان آپنه خواب", category: "جهانی؛ درمان آپنه خواب، CPAP و مراقبت خانگی"};
  assert.equal(filterBlogPosts([post], "آپنه خواب")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "CPAP")[0]?.id, slug);
});

test("Iran ophthalmic OCT guide verifies image performance, interoperability and grouped primary sources", async () => {
  const slug = "iran-ophthalmic-oct-procurement-acceptance-iso-16971-1";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /اسکن سریع، OCT بهتر نیست/);
  assert.match(html, /ISO 16971‑1:2024/);
  assert.match(html, /ISO 15004‑2:2024/);
  assert.match(html, /۶ اوت ۲۰۲۶/);
  assert.match(html, /Product Code OBO/);
  assert.match(html, /هزینه پیشنهادی هر مطالعه قابل‌تفسیر/);
  assert.match(html, /مجوز عرضه در ایران محسوب نمی‌شود/);
  assert.match(html, /2026-10-23T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /دستگاه OCT چشم‌پزشکی بدون برند کنار فانتوم کالیبراسیون چشم/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
  const post = {slug, title: "اسکن سریع، OCT بهتر نیست", excerpt: "تصویربرداری شبکیه", category: "ایران؛ چشم‌پزشکی"};
  assert.equal(filterBlogPosts([post], "OCT")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "چشم پزشکی")[0]?.id, slug);
});

test("global spirometer guide distinguishes draft standards, verification and program-specific data rules", async () => {
  const slug = "spirometer-procurement-calibration-data-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /اسپیرومتر را با گزارش دمو نخرید/);
  assert.match(html, /۵ اکتبر ۲۰۲۶/);
  assert.match(html, /هنوز استاندارد نهایی منتشرشده نیست/);
  assert.match(html, /ISO 26782:2009/);
  assert.match(html, /±۲٫۵٪/);
  assert.match(html, /±۳٪/);
  assert.match(html, /مجوز عمومی جهانی یا الزام خودکار همه کلینیک‌ها نیستند/);
  assert.match(html, /GLI Global/);
  assert.match(html, /2026-10-20T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /حسگر اسپیرومتر با فیلتر و دهانی روی میز/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
  const post = {slug, title: "اسپیرومتر را با گزارش دمو نخرید", excerpt: "", category: "جهانی؛ اسپیرومتری"};
  assert.equal(filterBlogPosts([post], "اسپیرومتر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "اسپیر")[0]?.id, slug);
});

test("Iran audiometer procurement article exposes calibrated system guidance and grouped sources", async () => {
  const slug = "iran-audiometer-audiometric-booth-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /اتاق ساکت کافی نیست/);
  assert.match(html, /ISO 8253-1:2010/);
  assert.match(html, /IEC 60645-1:2017/);
  assert.match(html, /۶ ژوئیه ۲۰۲۶/);
  assert.match(html, /به‌خودی‌خود دوره قانونی کالیبراسیون در ایران نیست/);
  assert.match(html, /2026-10-19T08:00:00\+03:30/);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /ادیومتر رومیزی با هدفون قرمز و آبی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  const blog = await (await request("/blog")).text();
  const sitemap = await (await request("/sitemap.xml")).text();
  assert.ok(blog.includes(`/blog/${slug}`));
  assert.equal((sitemap.match(new RegExp(`<loc>https://clinoromedical.com/blog/${slug}</loc>`, "g")) || []).length, 1);
});


test("global tympanometer guide verifies middle-ear system evidence and discovery", async () => {
  const slug = "tympanometer-acoustic-reflex-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["منحنی تمیز کافی نیست", "IEC 60645‑5:2004", "مارس ۲۰۲۶", "874.1090", "کالیبراسیون کامل", "هزینه پیشنهادی هر آزمون قابل‌گزارش", "2026-10-30T08:02:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /تمپانومتر رومیزی بدون برند با نمایشگر خاموش/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید تمپانومتر", excerpt: "رفلکس آکوستیک", category: "جهانی؛ شنوایی"};
  assert.equal(filterBlogPosts([post], "تمپانومتر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "تمپان")[0]?.id, slug);
});

test("Iran ABPM guide separates clinical validation from calibration and verifies daily discovery", async () => {
  const slug = "iran-abpm-ambulatory-blood-pressure-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["هولتر فشارخون را با کاف و داده بخرید", "ISO 81060‑2:2018", "Amd 2:2024", "ماده ۱۲", "اعتبارسنجی بالینی", "حداقل ۱۴", "قانونی ایران نیست", "پشتیبان‌گیری و بازیابی", "2026-10-31T08:05:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /رکوردر کوچک هولتر فشارخون بدون برند با نمایشگر خاموش/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید هولتر فشارخون", excerpt: "ABPM", category: "ایران؛ فشارخون"};
  assert.equal(filterBlogPosts([post], "هولتر فشارخون")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "ABPM")[0]?.id, slug);
});

test("global ESWL guide separates acoustic field, safety and market requirements", async () => {
  const slug = "eswl-lithotripter-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["تعداد شوک، معیار خرید نیست", "IEC 61846:2025", "IEC 60601‑2‑36:2014", "IEC 61846:1998", "نه مجوز جهانی", "کوپلینگ", "هزینه هر جلسه قابل‌ارائه", "2026-11-01T08:05:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /سامانه سنگ‌شکن برون‌اندامی بدون برند با هد درمان/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید سنگ‌شکن ESWL", excerpt: "سنگ شکن برون اندامی", category: "جهانی؛ اورولوژی"};
  assert.equal(filterBlogPosts([post], "ESWL")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "سنگ شکن")[0]?.id, slug);
});

test("global patient hoist guide separates compatibility, acceptance and jurisdiction-specific examination", async () => {
  const slug = "patient-hoist-sling-procurement-safety-2026";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["بالابر بیمار را بدون اسلینگ سازگار نخرید", "ISO 10535:2021", "اوت ۲۰۲۳", "NatPSA/2026/005/MHRA", "۱۶ سپتامبر ۲۰۲۷", "قاعده شش‌ماهه جهانی نیست", "آزمون ابتکاری", "2026-11-03T08:10:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /بالابر متحرک برقی بیمار بدون برند با پایه چرخ‌دار/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید بالابر بیمار", excerpt: "اسلینگ سازگار", category: "جهانی؛ بالابر"};
  assert.equal(filterBlogPosts([post], "بالابر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "اسلینگ")[0]?.id, slug);
});

test("Iran urodynamics guide verifies measurement-chain acceptance and grouped primary sources", async () => {
  const slug = "iran-urodynamics-uroflowmetry-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["اورودینامیک را با زنجیرهٔ اندازه‌گیری بخرید", "Good Urodynamic Practices and Terms 2016", "ماده ۱۲", "صفرکردن", "حداقل دو فشار", "کاتتر", "بازیابی موفق", "2026-11-02T08:05:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /ترولی اورودینامیک بدون برند با لپ‌تاپ خاموش/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 4);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید اورودینامیک", excerpt: "یوروفلومتری", category: "ایران؛ اورولوژی"};
  assert.equal(filterBlogPosts([post], "اورودینامیک")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "یوروفلو")[0]?.id, slug);
});

test("Iran tonometer guide verifies model-specific checks, consumables and discovery", async () => {
  const slug = "iran-tonometer-slit-lamp-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["خرید تونومتر در ایران", "ISO 8612:2009", "۲۰۲۴", "کنترل عملکرد", "دوره قانونی یکسان", "ریباند", "ریال یا تومان", "2026-11-04T08:10:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /اسلیت‌لمپ بدون برند با بازوی تونومتر اپلانیشن/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {slug, title: "خرید تونومتر در ایران", excerpt: "اسلیت‌لمپ و پروب", category: "ایران؛ چشم‌پزشکی"};
  assert.equal(filterBlogPosts([post], "تونومتر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "اسلیت")[0]?.id, slug);
});

test("aesthetic catalog is data-driven and consumable pages omit empty equipment sections", async () => {
  const { classifyProduct, defaultProductCategories, PEPTIDES_META_FA, publicProductView, isCatalogDocumentRequest } = await import("../lib/catalog.ts");
  const mapped = classifyProduct({
    slug: "peptides",
    cat: "Aesthetic medicine",
    tag: "Aesthetic medicine",
    fa: "محلول احیاکننده مو ",
    en: "Biomimetic Peptides HCPR",
    summary: "پپتیدها قطعاتی از پروتئین‌ها هستند.\nجمله دوم.",
    procurement: {
      evidenceLevel: "verified",
      leadTime: "در پیشنهاد همان پروژه تأیید می‌شود",
      warranty: "اصالت محصول",
      serviceResponse: "در SLA پیشنهاد فنی تعریف می‌شود",
      infrastructure: ["نیازهای زیرساختی را ثبت کنید"],
      consumables: ["مصرفی و اکسسوری را ثبت کنید"],
      training: ["آموزش کاربر"],
      acceptance: ["آزمون پذیرش"],
      lifecycle: ["برنامه PM و خدمات"],
      tcoFactors: ["قیمت خرید"],
    },
  }, defaultProductCategories, false);
  assert.equal(mapped.cat, "aesthetics");
  assert.equal(mapped.subcategory, "peptides");
  assert.equal(mapped.productType, "consumable");
  assert.equal(mapped.fa, "محلول احیاکننده مو");
  assert.equal(mapped.seoDescription, PEPTIDES_META_FA);
  const hidden = publicProductView(mapped);
  assert.equal(hidden.showDecisionPack, false);
  assert.equal(hidden.showReadiness, false);
  assert.equal(hidden.infrastructure.length, 0);
  assert.equal(hidden.training.length, 0);
  assert.equal(hidden.acceptance.length, 0);
  assert.equal(hidden.lifecycle.length, 0);
  assert.equal(hidden.warranty, "");
  assert.equal(hidden.sla, "");
  assert.equal(isCatalogDocumentRequest("GET", "/products/category/aesthetics", new Headers({ accept: "text/html" })), true);
  assert.equal(isCatalogDocumentRequest("GET", "/products/peptides", new Headers({ accept: "text/html", rsc: "1" })), false);
  assert.equal(isCatalogDocumentRequest("GET", "/admin", new Headers({ accept: "text/html" })), false);

  const catalog = await request("/products");
  const catalogHtml = await catalog.text();
  assert.equal(catalog.status, 200);
  assert.match(catalogHtml, /زیبایی و پوست/);
  assert.match(catalog.headers.get("cache-control") || "", /no-store/);

  const family = await request("/products/category/aesthetics");
  const familyHtml = await family.text();
  assert.equal(family.status, 200);
  for (const name of ["کوکتل‌های مزوتراپی", "پپتیدها", "نخ و لیفت", "فیلر"]) assert.match(familyHtml, new RegExp(name));
  assert.match(familyHtml, /href="\/products\/category\/cocktails"/);
  assert.match(familyHtml, /href="\/products\/category\/peptides"/);
  assert.match(familyHtml, /href="\/products\/category\/threads"/);
  assert.match(familyHtml, /href="\/products\/category\/fillers"/);
  assert.match(familyHtml, /rel="canonical" href="https:\/\/clinoromedical\.com\/products\/category\/aesthetics"/);
  assert.match(familyHtml, /rel="alternate" hrefLang="fa-IR" href="https:\/\/clinoromedical\.com\/products\/category\/aesthetics"/);
  assert.match(familyHtml, /rel="alternate" hrefLang="en" href="https:\/\/clinoromedical\.com\/en\/products\/category\/aesthetics"/);

  const imaging = await request("/products/category/imaging");
  const imagingHtml = await imaging.text();
  assert.equal(imaging.status, 200);
  assert.match(imagingHtml, /سیستم سونوگرافی/);
  assert.match(imagingHtml, /rel="canonical" href="https:\/\/clinoromedical\.com\/products\/category\/imaging"/);

  const peptides = await request("/products/peptides");
  const peptidesHtml = await peptides.text();
  assert.equal(peptides.status, 200);
  assert.match(peptidesHtml, /<title>محلول احیاکننده مو \| تجهیزات پزشکی \| Clinoro<\/title>/);
  assert.doesNotMatch(peptidesHtml, /مو {2}\|/);
  assert.match(peptidesHtml, new RegExp(`<meta name="description" content="${PEPTIDES_META_FA}"`));
  const detail = peptidesHtml.slice(peptidesHtml.indexOf("product-detail-page"), peptidesHtml.indexOf("</main>", peptidesHtml.indexOf("product-detail-page")));
  assert.doesNotMatch(detail, /نیازهای زیرساختی را ثبت کنید|آموزش کاربر|آزمون پذیرش|برنامه PM و خدمات|PROCUREMENT DECISION PACK|BEFORE RFQ|دامنه گارانتی|SLA خدمات/);

  const englishFamily = await request("/en/products/category/aesthetics");
  const englishFamilyHtml = await englishFamily.text();
  assert.equal(englishFamily.status, 200);
  assert.match(englishFamilyHtml, /Aesthetics &amp; Skin|Aesthetics & Skin/);
  assert.match(englishFamilyHtml, /rel="canonical" href="https:\/\/clinoromedical\.com\/en\/products\/category\/aesthetics"/);
  assert.match(englishFamilyHtml, /rel="alternate" hrefLang="fa-IR" href="https:\/\/clinoromedical\.com\/products\/category\/aesthetics"/);
  assert.match(englishFamilyHtml, /rel="alternate" hrefLang="en" href="https:\/\/clinoromedical\.com\/en\/products\/category\/aesthetics"/);
  assert.match(englishFamilyHtml, /rel="alternate" hrefLang="x-default" href="https:\/\/clinoromedical\.com\/en\/products\/category\/aesthetics"/);

  const sitemap = await (await request("/sitemap.xml")).text();
  for (const path of ["/products/category/aesthetics", "/products/category/peptides", "/products/category/cocktails", "/products/category/imaging", "/products/category/surgery", "/en/products/category/aesthetics", "/en/products/category/peptides"]) {
    assert.match(sitemap, new RegExp(`<loc>https://clinoromedical\\.com${path}</loc>`));
  }
});

test("SEO: commercial entry page is direct, canonical and connected to category pages", async () => {
  const html = await (await request("/")).text();
  assert.match(html, /<title>خرید و تأمین تجهیزات پزشکی در ایران \| Clinoro<\/title>/);
  assert.match(html, /<h1>تأمین تجهیزات پزشکی در ایران/);
  assert.doesNotMatch(html, /class="brand-intro"/);
  assert.match(html, /href="\/products\/category\/imaging"/);
  assert.match(html, /href="\/products\/category\/lab"/);
  // Technical product records and injected code are not serialized as global client context.
  assert.doesNotMatch(html, /\\?"technicalSpecs\\?":/);
});

test("SEO: articles expose anchored navigation, publishing transparency and topical links", async () => {
  const html = await (await request("/blog/iran-visual-field-perimeter-procurement")).text();
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /<time dateTime="2026-11-12T08:07:50\+03:30"/i);
  assert.match(html, /href="\/editorial-policy"/);
  const links = [...html.matchAll(/href="#(section-\d+)"/g)].map(match=>match[1]);
  assert.ok(links.length > 0);
  for (const anchor of links) assert.ok(html.includes(`id="${anchor}"`), anchor);
  assert.match(html, /href="\/blog\/(?:iran-tonometer-slit-lamp-procurement|iran-ophthalmic-oct-procurement-acceptance-iso-16971-1)"/);
  assert.doesNotMatch(html.match(/<section class="related-insights">([\s\S]*?)<\/section>/)?.[1] || "", /npwt-pump-dressing-procurement/);
});

test("SEO: sitemap contains only unique destinations and excludes empty catalog groups", async () => {
  const xml = await (await request("/sitemap.xml")).text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1]);
  assert.equal(urls.length,new Set(urls).size);
  assert.ok(urls.includes("https://clinoromedical.com/editorial-policy"));
  for (const path of ["/products/category/fillers","/en/products/category/fillers"]) {
    const html=await (await request(path)).text();
    assert.match(html, /name="robots" content="noindex, follow"/);
    assert.ok(!urls.includes(`https://clinoromedical.com${path}`));
  }
  const product=await (await request("/products/ultrasound-imaging-system")).text();
  assert.match(product, /راهنماهای خرید و بهره‌برداری مرتبط/);
  assert.match(product, /href="\/blog\/ultrasound-probe-lifecycle-procurement-2026"/);
});

test("SEO: duplicate stored slugs do not duplicate public articles or conceal valid data", async () => {
  const { getPublishedBlogPosts } = await import("../lib/blog.ts");
  const valid = {slug:"same",id:"seed",published:true,publishedAt:"2026-11-18",publishedTime:"2026-11-18T08:00:00+03:30"};
  const saved = { ...valid, id:"saved", title:"stored copy" };
  const items=[valid,saved,{...valid,id:"draft",slug:"draft",published:false}];
  const result=getPublishedBlogPosts(items);
  assert.equal(result.length,1);
  assert.equal(result[0].id,"seed");
  assert.equal(items.length,3);
  const malformed={...valid,slug:"invalid",publishedAt:"invalid",publishedTime:"bad"};
  assert.equal(getPublishedBlogPosts([malformed,{...valid,slug:"invalid"}]).length,1);
});

test("commercial landing pages expose buyer answers and consistent share metadata in server HTML", async () => {
  for (const [path, expected] of [["/services", "زمان پاسخ اولیه"], ["/procurement", "تأیید موجودی نیست"]]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes(expected), path);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
    assert.equal((html.match(/<summary>/g) || []).length, 4);
    for (const target of ["/products", "/contact", "/blog"]) assert.ok(html.includes(`href="${target}"`));
    assert.ok(html.includes(`rel="canonical" href="https://clinoromedical.com${path}"`));
    const title = html.match(/<title>(.*?)<\/title>/)?.[1];
    const og = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1];
    assert.equal(og, title);
  }
});

test("SEO: key metadata descriptions are useful, localized and within snippet guidance", async () => {
  const paths = [
    "/credentials",
    "/privacy",
    "/terms",
    "/products/category/imaging",
    "/products/category/lab",
    "/products/category/critical",
    "/en/products/category/imaging",
    "/en/products/category/critical",
    "/products/hematology-analyzer",
    "/products/infusion-syringe-pumps",
  ];
  for (const path of paths) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
    assert.ok(description, "missing description: " + path);
    assert.ok(description.length >= 70 && description.length <= 160, path + ": " + description.length + " chars");
  }
});

test("SEO: generated image variants are publicly served as WebP", async () => {
  for (const path of ["/assets/patient-monitor.webp", "/assets/clinoro-logo-primary.webp"]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") || "", /image\/webp/i);
  }
});

test("global hospital glucose meter guide validates the full POC system and grouped primary sources", async () => {
  const slug = "hospital-poc-glucose-meter-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["خرید گلوکومتر بیمارستانی", "ISO 15197:2013", "Point-of-Care", "لانست یک‌بارمصرف", "Lot", "هزینهٔ هر نتیجهٔ قابل‌گزارش", "2026-11-19T08:00:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /گلوکومتر حرفه‌ای بیمارستانی با نمایشگر خاموش/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
});

test("Iran hemodialysis machine guide validates fluid balance, alarms and daily discovery", async () => {
  const slug = "iran-hemodialysis-machine-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "دستگاه همودیالیز را بدون آزمون تراز مایع نخرید",
    "IEC 60601-2-16:2025",
    "ISO 23500-1:2024",
    "اولترافیلتراسیون",
    "Blood Leak",
    "هزینهٔ هر جلسهٔ آمادهٔ درمان",
    "2026-11-28T08:00:00+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /کارشناس مهندسی پزشکی و پرستار دیالیز/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 11);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
});

test("Iran autorefractor keratometer guide validates both measurement channels and daily discovery", async () => {
  const slug = "iran-autorefractor-keratometer-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "پرینت یک‌خطی کافی نیست",
    "ISO 10342:2010",
    "ISO 10343:2014",
    "چشم مدل",
    "Sphere/Cylinder/Axis",
    "هزینهٔ هر اندازه‌گیری قابل‌استفاده",
    "2026-12-02T09:05:10+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /مهندس تجهیزات پزشکی و اپتومتریست ایرانی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
});

test("Iran clinical chemistry analyzer guide validates procurement evidence and discovery", async () => {
  const slug = "iran-clinical-chemistry-analyzer-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["خرید اتوآنالایزر بیوشیمی در ایران", "Carryover", "ISO 15189:2022", "ISO 17511:2020", "EP15", "اتصال LIS", "هزینهٔ هر نتیجهٔ قابل‌گزارش", "2026-11-26T08:00:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /اتوآنالایزر بیوشیمی بالینی بدون برند/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 12);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = { slug, title: "خرید اتوآنالایزر بیوشیمی در ایران", excerpt: "Carryover و کنترل کیفیت", category: "ایران؛ آزمایشگاه" };
  assert.equal(filterBlogPosts([post], "اتوآنالایزر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "کنترل کیفیت")[0]?.id, slug);
});

test("global molecular diagnostics platform guide validates workflow, evidence and daily discovery", async () => {
  const slug = "global-molecular-diagnostics-pcr-platform-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["سامانه PCR را با تعداد چاهک نخرید", "ISO 17822:2020", "Internal Control", "کنترل آلودگی", "LIS", "هزینهٔ هر نتیجهٔ قابل گزارش", "2026-11-29T08:00:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /دو کارشناس آزمایشگاه در حال بررسی رک نمونه/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 10);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
});

test("daily Iran ultrasound procurement guide validates acceptance, DICOM, safety and discovery", async () => {
  const slug = "iran-ultrasound-system-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["تصویر دمو، کیفیت بالینی نیست", "IEC 60601-2-37:2024", "MI/TI", "DICOM", "فانتوم", "پروب", "هزینهٔ هر مطالعه", "2026-11-30T08:30:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /مهندس تجهیزات پزشکی و پزشک رادیولوژیست ایرانی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 11);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
});

test("global immunoassay analyzer guide validates assay evidence and discovery", async () => {
  const slug = "automated-immunoassay-analyzer-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of ["خرید آنالایزر ایمونواسی", "تداخل بیوتین", "ISO 15189:2022", "EP07", "EP15", "کالیبراتور منقضی", "اتصال LIS", "هزینهٔ هر نتیجهٔ قابل‌گزارش", "2026-11-27T08:00:00+03:30"]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /آنالایزر ایمونواسی خودکار بدون برند/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 10);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = { slug, title: "خرید آنالایزر ایمونواسی", excerpt: "تداخل بیوتین و کنترل کیفیت", category: "جهانی؛ آزمایشگاه" };
  assert.equal(filterBlogPosts([post], "ایمونواسی")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "تداخل بیوتین")[0]?.id, slug);
});

test("global ophthalmic optical biometer guide validates measurement, IOL workflow and discovery", async () => {
  const slug = "global-ophthalmic-optical-biometer-iol-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "فرمول بیشتر، لنز دقیق‌تر نیست",
    "ISO 22665:2012",
    "ISO 10343:2014",
    "طول محوری",
    "ثابت IOL",
    "DICOM 2026d",
    "هزینه را بر تعداد محاسبه‌های قابل‌استفاده تقسیم کنید",
    "2026-12-03T08:02:07+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /کارشناس چشم‌پزشکی، پزشک و مهندس تجهیزات پزشکی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 10);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = { slug, title: "خرید بیومتر اپتیکال", excerpt: "محاسبه لنز داخل‌چشمی", category: "جهانی؛ چشم‌پزشکی" };
  assert.equal(filterBlogPosts([post], "بیومتر")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "لنز داخل‌چشمی")[0]?.id, slug);
});

test("daily Iran mobile digital radiography guide validates radiation, detector, workflow and discovery", async () => {
  const slug = "iran-mobile-digital-radiography-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "تصویر خوب، دز درست نیست",
    "IEC 60601-2-54:2022",
    "IEC 61223-3-8:2024",
    "دتکتور DR",
    "EI/DI",
    "DICOM Digital X-Ray Image IOD",
    "هزینه را بر تعداد تصاویر قابل‌گزارش تقسیم کنید",
    "2026-12-04T08:02:33+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /مهندس تجهیزات پزشکی و کارشناس رادیولوژی ایرانی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 11);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = { slug, title: "خرید رادیوگرافی دیجیتال سیار", excerpt: "دتکتور DR و شاخص مواجهه", category: "ایران؛ تصویربرداری" };
  assert.equal(filterBlogPosts([post], "رادیوگرافی سیار")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "دتکتور DR")[0]?.id, slug);
});

test("global transport ventilator guide validates breathing, resources, route and discovery", async () => {
  const slug = "global-transport-ventilator-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "باتری روشن، انتقال ایمن نیست",
    "ISO 80601-2-84:2023",
    "IEC 60601-1-12:2014",
    "بودجهٔ اکسیژن",
    "ریهٔ آزمایشی",
    "Route test",
    "قیمت را به هر ساعت انتقال ایمن تبدیل کنید",
    "2026-12-05T08:00:00+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /مهندس تجهیزات پزشکی و پزشک مراقبت ویژه/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 11);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = { slug, title: "خرید ونتیلاتور ترانسپورت", excerpt: "باتری و بودجه اکسیژن", category: "جهانی؛ انتقال بیمار" };
  assert.equal(filterBlogPosts([post], "ونتیلاتور ترانسپورت")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "بودجه اکسیژن")[0]?.id, slug);
});

test("daily Iran automated blood culture guide validates bottles, workflow, quality and discovery", async () => {
  const slug = "iran-automated-blood-culture-system-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "چراغ مثبت، کشت خون قابل‌اقدام نیست",
    "ISO 15189:2022",
    "CLSI M47",
    "Time to Detection",
    "Single-set",
    "Set قابل‌اقدام",
    "قرارداد بطری",
    "2026-12-10T11:10:55+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /مهندس تجهیزات پزشکی و کارشناس میکروب‌شناسی ایرانی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 12);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "خرید سامانه کشت خون خودکار",
    excerpt: "بطری، زمان تشخیص، آلودگی و اتصال LIS",
    category: "ایران؛ آزمایشگاه میکروب‌شناسی",
  };
  assert.equal(filterBlogPosts([post], "کشت خون")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "زمان تشخیص")[0]?.id, slug);
});

test("daily global MALDI-TOF guide validates library, QC, workflow, security and discovery", async () => {
  const slug = "global-malditof-microbial-identification-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const text of [
    "کتابخانهٔ بزرگ، شناسایی درست نیست",
    "CLSI M58",
    "ISO 15189:2022",
    "Bacterial Test Standard",
    "Low-confidence",
    "MALDI‑TOF معمولاً جای AST را نمی‌گیرد",
    "هزینه را به هر شناسایی قابل‌گزارش تبدیل کنید",
    "2026-12-11T08:00:00+03:30",
  ]) assert.ok(html.includes(text), text);
  assert.match(html, new RegExp(`rel="canonical" href="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, new RegExp(`<meta property="og:url" content="https://clinoromedical.com/blog/${slug}"`));
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /کارشناس میکروب‌شناسی و مهندس تجهیزات پزشکی/);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*|<p># /);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 12);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "خرید MALDI-TOF آزمایشگاهی",
    excerpt: "کتابخانه، QC، Score و اتصال LIS",
    category: "جهانی؛ میکروب‌شناسی و پذیرش فنی",
  };
  assert.equal(filterBlogPosts([post], "MALDI-TOF")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "کتابخانه QC")[0]?.id, slug);
});

 test("daily Iran wheelchair guide has metadata, references and shared discovery", async () => {
  const slug = "iran-wheelchair-fitting-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of ["ISO 7176-8:2014", "2026-12-12T08:10:00+03:30", "اندازهٔ کاربر", '"@type":"Article"', 'rel="canonical"', 'property="og:url"']) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 3);
  for (const route of ["/blog", "/sitemap.xml"]) assert.ok((await (await request(route)).text()).includes(`/blog/${slug}`), route);
  const post = {slug, title:"خرید ویلچر در ایران", excerpt:"تطبیق نشیمن", category:"ایران"};
  assert.equal(suggestBlogSearch([post], "ویلچر")[0]?.id, slug);
});

test("daily global mattress guide separates durability evidence and reaches discovery", async () => {
  const slug = "global-pressure-redistribution-mattress-cover-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of ["ISO 20342-4:2026", "ISO 20342-5:2024", "2026-12-13T08:00:00+03:30", '"@type":"Article"', `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`, `property="og:url" content="https://clinoromedical.com/blog/${slug}"`]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) assert.ok((await (await request(route)).text()).includes(`/blog/${slug}`), route);
});

test("daily Iran nebulizer guide has references metadata and discovery", async () => {
  const slug = "iran-nebulizer-kit-medication-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of ["ISO 27427:2023", "2026-12-14T08:01:00+03:30", '"@type":"Article"', `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`, `property="og:url" content="https://clinoromedical.com/blog/${slug}"`]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 4);
  for (const route of ["/blog", "/sitemap.xml"]) assert.ok((await (await request(route)).text()).includes(`/blog/${slug}`), route);
});


test("daily global thermometer guide has standards metadata references and discovery", async () => {
  const slug = "global-clinical-thermometer-performance-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of ["ISO 12487:2026", "ISO/FDIS 80601-2-56", "2026-12-15T07:59:00+03:30", '\"@type\":\"Article\"', `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`, `property="og:url" content="https://clinoromedical.com/blog/${slug}"`]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 5);
  for (const route of ["/blog", "/sitemap.xml"]) assert.ok((await (await request(route)).text()).includes(`/blog/${slug}`), route);
  const post = {slug, title:"خرید تب‌سنج بالینی", excerpt:"ارزیابی عملکرد", category:"جهانی"};
  assert.equal(suggestBlogSearch([post], "تب‌سنج")[0]?.id, slug);
});

test("daily Iran automated blood pressure guide validates model, cuff and shared discovery", async () => {
  const slug = "iran-automated-blood-pressure-monitor-cuff-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of [
    "ISO 81060-2:2018",
    "IEC 80601-2-30:2018",
    "ISO/TS 81060-5:2020",
    "مدل و کاف",
    "2026-12-16T08:02:00+03:30",
    '"@type":"Article"',
    `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`,
    `property="og:url" content="https://clinoromedical.com/blog/${slug}"`,
  ]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  for (const route of ["/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "خرید فشارسنج خودکار در ایران",
    excerpt: "اعتبارسنجی مدل و کاف",
    category: "ایران؛ فشارسنج غیرتهاجمی",
  };
  assert.equal(filterBlogPosts([post], "فشارسنج کاف")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "فشارسنج")[0]?.id, slug);
});

test("daily global human factors guide validates critical tasks, current sources and shared discovery", async () => {
  const slug = "global-medical-device-human-factors-usability-procurement";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of [
    "IEC 62366-1:2015+A1:2020",
    "ISO 14971:2019",
    "کارهای بحرانی",
    "2026-12-17T08:04:00+03:30",
    '"@type":"Article"',
    `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`,
    `property="og:url" content="https://clinoromedical.com/blog/${slug}"`,
  ]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 6);
  for (const route of ["/", "/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "خرید تجهیزات پزشکی با Human Factors",
    excerpt: "ارزیابی کارهای بحرانی و قابلیت استفاده",
    category: "جهانی؛ مهندسی قابلیت استفاده",
  };
  assert.equal(filterBlogPosts([post], "Human Factors")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "قابلیت استفاده")[0]?.id, slug);
});

test("daily Iran ultrasonic dental scaler guide validates current standards and shared discovery", async () => {
  const slug = "iran-ultrasonic-dental-scaler-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of [
    "ISO 18397:2025",
    "IEC 80601-2-60:2019",
    "ISO 17664-1:2021",
    "هندپیس و تیپ",
    "2026-12-18T08:05:00+03:30",
    '"@type":"Article"',
    `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`,
    `property="og:url" content="https://clinoromedical.com/blog/${slug}"`,
  ]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  for (const route of ["/", "/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "تیپ سازگار، جرم‌گیری قابل‌اعتماد؛ خرید اسکیلر اولتراسونیک در ایران",
    excerpt: "هندپیس، تیپ و آزمون تحویل",
    category: "ایران؛ دندان‌پزشکی",
  };
  assert.equal(filterBlogPosts([post], "جرم‌گیر تیپ")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "اسکیلر")[0]?.id, slug);
});

test("daily Iran dental intraoral X-ray guide validates radiation evidence and shared discovery", async () => {
  const slug = "iran-dental-intraoral-xray-procurement-acceptance";
  const response = await request(`/blog/${slug}`);
  const html = await response.text();
  assert.equal(response.status, 200);
  for (const value of [
    "IEC 60601-2-65",
    "Safety Reports Series No. 117",
    "حفاظت پرتویی",
    "سنسور یا PSP",
    "2026-12-20T08:05:00+03:30",
    '"@type":"Article"',
    `rel="canonical" href="https://clinoromedical.com/blog/${slug}"`,
    `property="og:url" content="https://clinoromedical.com/blog/${slug}"`,
  ]) assert.ok(html.includes(value), value);
  const body = html.match(/<div class="blog-article-body">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /href="https?:|\*\*/);
  assert.match(body, /href="\/procurement"/);
  assert.match(body, /href="\/contact"/);
  const refs = html.match(/<section class="blog-references"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(refs);
  assert.equal((refs.match(/<p>/g) || []).length, 1);
  assert.equal((refs.match(/href="https?:/g) || []).length, 8);
  for (const route of ["/", "/blog", "/sitemap.xml"]) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`/blog/${slug}`), route);
    if (route === "/sitemap.xml") assert.equal(page.split(`<loc>https://clinoromedical.com/blog/${slug}</loc>`).length, 2);
  }
  const post = {
    slug,
    title: "خرید رادیوگرافی داخل‌دهانی دندان‌پزشکی در ایران",
    excerpt: "سنسور، دز و آزمون تحویل",
    category: "ایران؛ حفاظت پرتویی دندان‌پزشکی",
  };
  assert.equal(filterBlogPosts([post], "رادیوگرافی سنسور")[0]?.slug, slug);
  assert.equal(suggestBlogSearch([post], "داخل‌دهانی")[0]?.id, slug);
});
