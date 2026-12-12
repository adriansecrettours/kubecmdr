import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { decodeHTMLStrict } from "entities";
import GithubSlugger from "github-slugger";
import { marked } from "marked";

const guides = [
  "CHANGELOG.md",
  "docs/releasing.md",
  "ARCHITECTURE.md",
  "CONTRIBUTING.md",
  "AGENTS.md",
  "CLAUDE.md",
  "CLA.md",
  "SECURITY.md",
  "docs/design-system.md",
  "docs/frontend-guide.md",
  "docs/open-source-policy.md",
  "docs/guides/acceptance.md",
  "docs/guides/branch-protection.md",
  "docs/guides/publication.md",
  "docs/guides/review-operations.md",
  "docs/guides/cronjob-calendar.md",
  "docs/guides/fluxcd.md",
  "docs/guides/google.md",
  "docs/guides/hosted.md",
  "docs/guides/local-web.md",
  "docs/guides/windows.md",
  "docs/guides/yaml-editing.md",
];

function headingText(tokens) {
  return tokens
    .map((token) => {
      if (token.type === "html") return "";
      if (token.tokens) return headingText(token.tokens);
      return token.type === "text"
        ? decodeHTMLStrict(token.text)
        : (token.text ?? "");
    })
    .join("");
}

function parse(path) {
  const links = [];
  const headings = new Set();
  const slugger = new GithubSlugger();
  const source = readFileSync(path, "utf8");
  if (!source.trim()) throw new Error("empty document");
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type === "heading")
      headings.add(slugger.slug(headingText(token.tokens)));
    if (token.type === "link" || token.type === "image") links.push(token);
  });
  return { links, headings };
}

export function checkDocs(root, changed = []) {
  root = realpathSync(root);
  const diagnostics = [];
  const navigation = new Set();
  const cache = new Map();
  function inside(path) {
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep))
      throw new Error("outside root");
    return path;
  }
  function document(path) {
    if (!cache.has(path)) {
      if (!statSync(path).isFile()) throw new Error("expected file");
      cache.set(path, parse(path));
    }
    return cache.get(path);
  }
  const pages = new Set([
    "README.md",
    ...guides,
    ".github/pull_request_template.md",
    ...changed.filter((p) => /\.md$/i.test(p)),
  ]);
  for (const page of pages) {
    try {
      const file = inside(resolve(root, page));
      const { links } = document(inside(realpathSync(file)));
      for (const { href, type } of links) {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
        try {
          const [url, ...hash] = href.split("#");
          const name = decodeURIComponent(url.split("?")[0]);
          const target = name ? inside(resolve(dirname(file), name)) : file;
          const path = inside(realpathSync(target));
          if (page === "README.md" && type === "link")
            navigation.add(relative(root, target).split(sep).join("/"));
          const anchor = decodeURIComponent(hash.join("#"));
          if (
            anchor &&
            /\.md$/i.test(target) &&
            !document(path).headings.has(anchor)
          )
            throw new Error("unknown heading");
        } catch (error) {
          diagnostics.push(page + " → " + href + ": " + error.message);
        }
      }
    } catch (error) {
      diagnostics.push(page + ": " + error.message);
    }
  }
  for (const path of guides)
    if (!navigation.has(path))
      diagnostics.push("README.md needs a link to " + path);
  return diagnostics;
}

if (import.meta.main) {
  const errors = checkDocs(process.cwd(), process.argv.slice(2));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
