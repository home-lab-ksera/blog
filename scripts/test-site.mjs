import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const require = createRequire(new URL("../package.json", import.meta.url));
const configPath = require.resolve("./.eleventy.js");

function loadConfig(env) {
  const previous = process.env.ELEVENTY_ENV;
  if (env === undefined) delete process.env.ELEVENTY_ENV;
  else process.env.ELEVENTY_ENV = env;
  delete require.cache[configPath];
  const filters = {};
  const collections = {};
  const passthrough = [];
  const eleventyConfig = {
    addPassthroughCopy: (value) => {
      passthrough.push(value);
    },
    addFilter: (name, fn) => {
      filters[name] = fn;
    },
    addCollection: (name, fn) => {
      collections[name] = fn;
    },
  };
  const setup = require("./.eleventy.js");
  const result = setup(eleventyConfig);
  if (previous === undefined) delete process.env.ELEVENTY_ENV;
  else process.env.ELEVENTY_ENV = previous;
  return { filters, collections, passthrough, result };
}

const { filters, collections, passthrough, result } = loadConfig();

test("eleventy config wires templates and passthrough copy", () => {
  assert.deepEqual(passthrough, [{ static: "." }]);
  assert.deepEqual(result, {
    dir: { input: "content", includes: "../layouts", data: "_data", output: "public" },
    templateFormats: ["md", "njk", "11ty.js"],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  });
});

test("readableDate formats dates and tolerates invalid input", () => {
  assert.equal(filters.readableDate(new Date(2026, 0, 2)), "2026/01/02");
  assert.equal(filters.readableDate("2026-12-20T00:00:00+09:00"), "2026/12/20");
  assert.equal(filters.readableDate("not a date"), "");
  assert.equal(filters.readableDate(""), "");
  assert.equal(filters.readableDate(null), "");
});

test("monthLabel and pad2 handle boundaries", () => {
  for (let month = 1; month <= 12; month += 1) {
    assert.equal(filters.monthLabel(month), `${month}月`);
  }
  assert.equal(filters.monthLabel("12"), "12月");
  assert.equal(filters.monthLabel(0), "");
  assert.equal(filters.monthLabel(13), "");
  assert.equal(filters.monthLabel(undefined), "");
  assert.equal(filters.pad2(1), "01");
  assert.equal(filters.pad2(12), "12");
  assert.equal(filters.pad2("3"), "03");
});

test("searchText strips HTML and collapses whitespace", () => {
  assert.equal(filters.searchText("<p>hello <b>world</b></p>\n\n  again"), "hello world again");
  assert.equal(filters.searchText("<div><span>a</span><span>b</span></div>"), "a b");
  assert.equal(filters.searchText(""), "");
  assert.equal(filters.searchText(null), "");
});

test("json filter serializes values", () => {
  assert.equal(filters.json({ a: [1, "x"] }), '{"a":[1,"x"]}');
  assert.equal(filters.json(null), "null");
});

test("uniqueCategories and uniqueTags collect sorted unique values", () => {
  const items = [
    { data: { categories: ["映画", "本", ""], tags: ["z", "a"] } },
    { data: { categories: ["本", "音楽"], tags: ["a", "あ"] } },
    { data: {} },
    {},
    null,
  ];
  assert.deepEqual(filters.uniqueCategories(items), ["映画", "音楽", "本"].sort((a, b) => a.localeCompare(b, "ja")));
  assert.deepEqual(filters.uniqueTags(items), ["a", "z", "あ"].sort((a, b) => a.localeCompare(b, "ja")));
  assert.deepEqual(filters.uniqueCategories([]), []);
});

test("buildArchives groups by month, sorts posts and builds the year tree", () => {
  const older = { url: "/tech/2025/12/old/", date: new Date(2025, 11, 5), data: { date: new Date(2025, 11, 5) } };
  const newer = { url: "/tech/2025/12/new/", date: new Date(2025, 11, 20), data: { date: new Date(2025, 11, 20) } };
  const nextYear = { url: "/tech/2026/01/a/", date: new Date(2026, 0, 2), data: { date: "2026-01-02T00:00:00Z" } };
  const previousMonth = { url: "/tech/2025/11/p/", date: new Date(2025, 10, 1), data: { date: new Date(2025, 10, 1) } };
  const invalid = { url: "/tech/x/", date: new Date("bad"), data: { date: "bad" } };
  const missing = { url: "/tech/y/", data: {} };
  const archive = filters.buildArchives([older, newer, nextYear, previousMonth, invalid, missing], "tech");
  assert.deepEqual(
    archive.entries.map((entry) => ({ key: entry.key, count: entry.count, section: entry.section, url: entry.url, posts: entry.posts.map((post) => post.url) })),
    [
      { key: "2026-01", count: 1, section: "tech", url: "/tech/2026/01/", posts: ["/tech/2026/01/a/"] },
      { key: "2025-12", count: 2, section: "tech", url: "/tech/2025/12/", posts: ["/tech/2025/12/new/", "/tech/2025/12/old/"] },
      { key: "2025-11", count: 1, section: "tech", url: "/tech/2025/11/", posts: ["/tech/2025/11/p/"] },
    ]
  );
  assert.deepEqual(archive.tree, {
    2026: { 1: { count: 1, url: "/tech/2026/01/" } },
    2025: { 12: { count: 2, url: "/tech/2025/12/" }, 11: { count: 1, url: "/tech/2025/11/" } },
  });
  assert.deepEqual(filters.buildArchives(null, "tech"), { entries: [], tree: {} });
  assert.deepEqual(filters.buildArchives([], "tech"), { entries: [], tree: {} });
});

test("sortByDateDesc sorts a copy by date", () => {
  const first = { date: new Date(2026, 0, 1) };
  const second = { date: new Date(2026, 1, 1) };
  const input = [first, second];
  const sorted = filters.sortByDateDesc(input);
  assert.deepEqual(sorted, [second, first]);
  assert.deepEqual(input, [first, second]);
  assert.deepEqual(filters.sortByDateDesc(null), []);
});

test("tech collections exclude drafts only in production", () => {
  const draft = { url: "/draft/", date: new Date(2026, 1, 1), data: { draft: true, date: new Date(2026, 1, 1) } };
  const published = { url: "/published/", date: new Date(2026, 0, 1), data: { draft: false, date: new Date(2026, 0, 1) } };
  const collectionApi = {
    getFilteredByGlob: (glob) => {
      assert.equal(glob, "./content/tech/**/*.md");
      return [published, draft];
    },
  };
  const dev = loadConfig("development");
  assert.deepEqual(dev.collections.tech(collectionApi).map((item) => item.url), ["/draft/", "/published/"]);
  assert.deepEqual(dev.collections.techArchives(collectionApi).map((entry) => entry.key), ["2026-02", "2026-01"]);

  const prod = loadConfig("production");
  assert.deepEqual(prod.collections.tech(collectionApi).map((item) => item.url), ["/published/"]);
});

test("search.json renders posts with defaults", () => {
  const Search = require("./content/search.json.11ty.js");
  const page = new Search();
  assert.deepEqual(page.data(), { permalink: "/search.json", eleventyExcludeFromCollections: true });
  const payload = JSON.parse(
    page.render({
      collections: {
        tech: [
          {
            url: "/tech/a/",
            date: new Date(2026, 0, 2),
            templateContent: "<p>Body <b>text</b></p>",
            data: { title: "Title", description: "Desc", categories: ["c"], tags: ["t"], section: "tech" },
          },
          { url: "/tech/b/", date: null, templateContent: "<span>a</span><span>b</span>", data: { title: "B" } },
          { url: "/tech/c/", date: null, data: { title: "C" } },
        ],
      },
    })
  );
  assert.deepEqual(payload, [
    {
      id: "/tech/a/",
      url: "/tech/a/",
      title: "Title",
      description: "Desc",
      date: "2026-01-01T15:00:00.000Z",
      categories: ["c"],
      tags: ["t"],
      section: "tech",
      content: "Body text",
    },
    { id: "/tech/b/", url: "/tech/b/", title: "B", date: null, categories: [], tags: [], section: "", content: "a b" },
    { id: "/tech/c/", url: "/tech/c/", title: "C", date: null, categories: [], tags: [], section: "", content: "" },
  ]);
  assert.equal(page.render({}), "[]");
});

test("new-draft creates a draft and refuses to overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "blog-draft-"));
  try {
    const script = require.resolve("./scripts/new-draft.js");
    execFileSync(process.execPath, [script, "My New Post"], { cwd: dir });
    const file = join(dir, "content", "tech", "my-new-post.md");
    const content = readFileSync(file, "utf8");
    assert.match(content, /^---\ntitle: "My New Post"\ndate: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\ndraft: true\n/);
    const duplicate = spawnSync(process.execPath, [script, "My New Post"], { cwd: dir, encoding: "utf8" });
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /File already exists: .*my-new-post\.md/);

    const output = execFileSync(process.execPath, [script, "Second Post", "--section=life"], { cwd: dir, encoding: "utf8" });
    assert.match(output, /Draft created: .*second-post\.md/);
    assert.ok(readFileSync(join(dir, "content", "life", "second-post.md"), "utf8").includes('title: "Second Post"'));

    execFileSync(process.execPath, [script, "A--B  Mixed"], { cwd: dir });
    assert.ok(readFileSync(join(dir, "content", "tech", "a-b-mixed.md"), "utf8").includes('title: "A--B  Mixed"'));

    execFileSync(process.execPath, [script, "--section=life"], { cwd: dir });
    assert.ok(readFileSync(join(dir, "content", "life", "untitled.md"), "utf8").includes('title: "Untitled"'));

    execFileSync(process.execPath, [script, "日本語のタイトル"], { cwd: dir });
    assert.ok(readdirSync(join(dir, "content", "tech")).some((name) => /^draft-\d{8}-\d{4}\.md$/.test(name)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
