import {
  appleFinding,
  macosDistributionHolds,
  checkNative,
  checkOccurrences,
  desktopPayload,
  restrictedScope,
  scopes,
  verifyRestrictions,
} from "./restrictions.mjs";
import { verifyCompiler, verifyEmbeddedWasm } from "./compiler.mjs";
import { stageDebian, validDebian } from "./debian.mjs";
import { seal } from "./hosted-delivery.mjs";
import { verifyGrants, verifiedArchive, bindRuntime } from "./verification.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "smol-toml";

const text = (s) => typeof s === "string" && s.trim().length > 0;
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const validDate = (date) =>
  /^\d{4}-\d\d-\d\d$/.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().startsWith(date);

// These two decisions include terms from embedded code. Neither may fall
// back to a single license selection or a generic two-file rule.
const embeddedTerms = new Map([
  [
    "pkg:cargo/brotli-decompressor@6.4.2",
    {
      license: "BSD-3-Clause/MIT",
      files: ["LICENSE"],
      supplements: 2,
      obligations: ["BSD-3-Clause", "MIT"],
    },
  ],
  [
    "pkg:cargo/minimal-lexical@0.2.1",
    {
      license: "MIT/Apache-2.0",
      files: ["LICENSE-APACHE", "LICENSE-MIT", "LICENSE.md"],
      supplements: 1,
      obligations: [
        "Apache-2.0",
        "MIT",
        "Go BSD notice",
        "Sun permission notices",
      ],
    },
  ],
]);

function validEmbedded(row, approval, terms) {
  const { notice, licenseFiles, credit, supplements } = row;
  const { noticeSHA256, supplementalSHA256, obligations } = approval;
  const delivered = (body, digest) =>
    text(body) && sha(body) === digest && text(notice) && notice.includes(body);
  return (
    approval.treatment === "retain-all" &&
    approval.selected === undefined &&
    approval.choiceSource === undefined &&
    row.license === terms.license &&
    Array.isArray(obligations) &&
    obligations.length === terms.obligations.length &&
    terms.obligations.every((item) => obligations.includes(item)) &&
    Object.keys(noticeSHA256 ?? {}).length === terms.files.length &&
    terms.files.every((name) =>
      delivered(licenseFiles?.[name], noticeSHA256[name]),
    ) &&
    Array.isArray(supplementalSHA256) &&
    supplementalSHA256.length === terms.supplements &&
    Array.isArray(supplements) &&
    supplements.length === terms.supplements &&
    supplements.every((body, index) =>
      delivered(body, supplementalSHA256[index]),
    ) &&
    text(credit) &&
    sha(credit) === approval.attributionSHA256 &&
    text(row.attribution) &&
    row.attribution.includes(credit)
  );
}

function validSelection(row, approval) {
  const {
    id,
    license: expression,
    repositoryVerified,
    licenseFiles,
    notice,
  } = row;
  const { selected, choiceSource, treatment, obligations, noticeSHA256 } =
    approval;
  if (id.startsWith("pkg:deb/") && (approval.sources || approval.noticeSHA256))
    return validDebian(row, approval);
  const terms = embeddedTerms.get(id);
  if (terms) return validEmbedded(row, approval, terms);
  if (
    approval.attributionSHA256 !== undefined ||
    approval.supplementalSHA256 !== undefined
  )
    return false;
  // Package-specific retention decision. Do not reinterpret slash syntax.
  if (
    treatment !== undefined ||
    obligations !== undefined ||
    noticeSHA256 !== undefined
  ) {
    return (
      treatment === "retain-both" &&
      id.startsWith("pkg:cargo/") &&
      [
        "MIT/Apache-2.0",
        "Apache-2.0/MIT",
        "Apache-2.0 / MIT",
        "Apache-2.0 OR MIT",
      ].includes(expression) &&
      selected === undefined &&
      choiceSource === undefined &&
      Array.isArray(obligations) &&
      obligations.length === 2 &&
      obligations.includes("MIT") &&
      obligations.includes("Apache-2.0") &&
      Object.keys(noticeSHA256 ?? {}).length === 2 &&
      ["LICENSE-APACHE", "LICENSE-MIT"].every((name) => {
        const file = licenseFiles?.[name];
        return (
          text(file) &&
          sha(file) === noticeSHA256[name] &&
          text(notice) &&
          notice.includes(file)
        );
      })
    );
  }
  if (choiceSource === "repository-root/README.md")
    return (
      repositoryVerified === true &&
      id.startsWith("pkg:cargo/") &&
      expression === "MIT/Apache-2.0" &&
      selected === "MIT"
    );
  // A slash alone cannot establish a choice. Limit the exception to the
  // reviewed archive forms and require the upstream grant location.
  if (expression.includes("/"))
    return (
      id.startsWith("pkg:cargo/") &&
      ["MIT/Apache-2.0", "Apache-2.0/MIT", "Unlicense/MIT"].includes(
        expression,
      ) &&
      selected === "MIT" &&
      ["README.md", "src/lib.rs"].includes(choiceSource)
    );
  if (!text(selected)) return false;
  if (selected === expression) return true;
  const group = expression.match(/^\(([^()]+)\) AND ([^()]+)$/);
  if (group)
    return group[1]
      .split(" OR ")
      .some((choice) => selected === choice + " AND " + group[2]);
  return (
    !/[()]/.test(expression) &&
    !expression.includes(" AND ") &&
    expression.split(" OR ").includes(selected)
  );
}

export function findings(
  inventory,
  advisories,
  policy,
  today,
  verifiedTargets,
) {
  const errors = [];
  for (const row of consolidate(inventory))
    if (row.conflict) errors.push(row.id + " conflicting package identity");
  if (
    !text(policy.reviewedBy) ||
    !validDate(policy.reviewedOn) ||
    !validDate(today) ||
    policy.reviewedOn > today ||
    !Array.isArray(policy.allowed) ||
    !policy.allowed.length
  )
    errors.push("License allowlist requires dated review");
  if (!inventory.length) errors.push("Empty inventory");
  const ids = new Set();
  for (const row of inventory) {
    const {
      id,
      license,
      notice,
      attribution,
      coverage,
      integrity,
      npmDev,
      runtimeVerified,
    } = row;
    ids.add(id);
    if (!/^pkg:[^/]+\/.+@.+$/.test(id) || coverage)
      errors.push(id + " incomplete coverage: " + (coverage || "identity"));
    if (
      !text(license) ||
      /^(UNKNOWN|NONE|NOASSERTION)$/i.test(license) ||
      !Array.isArray(policy.allowed) ||
      !policy.allowed.includes(license)
    )
      errors.push(id + " unreviewed license: " + (license || "unknown"));
    else if (macosDistributionHolds.includes(id)) {
      const reason = appleFinding(row, verifiedTargets);
      if (reason) errors.push(id + " " + reason);
    } else {
      const approval = policy.approvals?.[id];
      if (
        !text(integrity) ||
        (id.startsWith("pkg:deb/")
          ? runtimeVerified !== true || approval?.debSHA256 !== integrity
          : approval?.integrity !== integrity) ||
        approval.license !== license ||
        (scopes.has(id)
          ? !restrictedScope(row, approval)
          : approval.scope !== undefined &&
            !(
              approval.scope === "npm-dev" &&
              id.startsWith("pkg:npm/") &&
              npmDev === true
            )) ||
        !validSelection(row, approval)
      )
        errors.push(id + " missing or mismatched package approval");
    }
    if (!text(notice) || !text(attribution))
      errors.push(id + " missing license text or attribution");
  }
  if (!Array.isArray(advisories))
    return [...errors, "Advisory scanner unavailable"];
  for (const { id, finding, severity } of advisories) {
    if (
      !ids.has(id) ||
      !text(finding) ||
      !["Negligible", "Low", "Medium", "High", "Critical"].includes(severity)
    ) {
      errors.push(id + " unresolved advisory " + finding);
      continue;
    }
    if (
      ["High", "Critical"].includes(severity) &&
      !policy.exceptions.some(
        (e) =>
          e.id === id &&
          e.finding === finding &&
          [e.owner, e.reason, e.approvedBy].every(text) &&
          validDate(e.expires) &&
          validDate(today) &&
          e.expires > today,
      )
    )
      errors.push(id + " " + severity + " " + finding);
  }
  return errors;
}

export function consolidate(inventory) {
  const grouped = new Map();
  for (const row of inventory) {
    const prior = grouped.get(row.id);
    if (!prior) {
      grouped.set(row.id, { ...row });
      continue;
    }
    if (prior.license !== row.license || prior.integrity !== row.integrity)
      prior.conflict = true;
    for (const key of ["notice", "attribution"]) {
      if (text(row[key]) && prior[key] !== row[key])
        prior[key] = [prior[key], row[key]].filter(text).join("\n");
    }
  }
  return [...grouped.values()];
}

const noticeName = /^(licen[cs]e|copying|notice|copyright)([-_.]|$)/i;

// Keep nested terms associated with their files. Only root documents can
// satisfy the package's own license and attribution requirements.
function nestedNotices(dir, prefix = "") {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory() && !["node_modules", ".git"].includes(entry.name))
      results.push(...nestedNotices(path, relative + "/"));
    else if (
      prefix &&
      entry.isFile() &&
      noticeName.test(entry.name) &&
      !/\.(?:[cm]?[jt]sx?|rs|map)$/i.test(entry.name)
    ) {
      const body = readFileSync(path, "utf8");
      if (!text(body)) throw Error("Empty nested notice");
      results.push(relative + "\n" + body);
    }
  }
  return results;
}

export function component(id, dir, lock, manifest) {
  const row = { id, license: lock.license, integrity: lock.checksum };
  try {
    const pkg = manifest();
    if (
      pkg.name !== lock.name ||
      pkg.version !== lock.version ||
      (lock.license && pkg.license !== lock.license)
    )
      throw Error("manifest mismatch");
    row.license = pkg.license;
    const files = readdirSync(dir, { withFileTypes: true }).filter(
      (f) => f.isFile() && noticeName.test(f.name),
    );
    const parts = files.map((f) => ({
      name: f.name,
      body: readFileSync(join(dir, f.name), "utf8"),
    }));
    const licenses = parts.filter((p) => /^(licen[cs]e|copying)/i.test(p.name));
    if (id.startsWith("pkg:cargo/"))
      row.licenseFiles = Object.fromEntries(
        licenses
          .filter((p) =>
            ["LICENSE-APACHE", "LICENSE-MIT", "LICENSE", "LICENSE.md"].includes(
              p.name,
            ),
          )
          .map((p) => [p.name, p.body]),
      );
    const combined = parts.map((p) => p.body).join("\n");
    const complete = [combined, ...nestedNotices(dir).sort()]
      .filter(text)
      .join("\n");
    if (licenses.length && licenses.every((p) => text(p.body)))
      row.notice = complete;
    else row.supplement = complete;
    row.attribution = combined.match(
      /^[ \t]*(?:copyright[ \t]*(?:\(c\)|©)?|\(c\)|©)[ \t]*\d{4}(?:[ \t,–-]+\d{4})*[ \t]+[\p{L}][^\n\r]+$/imu,
    )?.[0];
  } catch {
    row.coverage = "missing or inconsistent package metadata";
  }
  return row;
}

const internal = new Set(
  parse(readFileSync("Cargo.lock", "utf8"))
    .package.filter(
      (p) =>
        !p.source &&
        /^kubecmdr-(cluster|core|desktop|engine|google|local|model|server|wasm)$/.test(
          p.name,
        ),
    )
    .map((p) => "pkg:cargo/" + p.name + "@" + p.version),
);

// Read supplemental material from the trusted checker checkout, never the candidate.
export function loadAttributions(
  catalog = json(new URL("../policy/attributions.json", import.meta.url)),
) {
  const documents = new Map();
  for (const [digest, name] of Object.entries(catalog.documents)) {
    if (!/^[a-zA-Z0-9._-]+\.txt$/.test(name))
      throw Error("Invalid notice path");
    const body = readFileSync(
      new URL("../policy/notices/" + name, import.meta.url),
      "utf8",
    ).replaceAll("\r\n", "\n");
    if (!text(body) || sha(body) !== digest)
      throw Error("Notice checksum failure: " + name);
    documents.set(digest, body);
  }
  const entries = {};
  for (const [id, entry] of Object.entries(catalog.packages)) {
    const deb = id.startsWith("pkg:deb/");
    if (
      ![
        entry.license,
        entry.attribution,
        entry.source,
        deb ? entry.runtime : entry.integrity,
      ].every(text)
    )
      throw Error("Incomplete attribution: " + id);
    const supplements = (entry.documents ?? []).map(({ source, sha256 }) => {
      if (!text(source) || !documents.has(sha256))
        throw Error("Invalid notice reference: " + id);
      return documents.get(sha256);
    });
    entries[id] = { ...entry, supplements, notice: supplements.join("\n") };
  }
  return entries;
}

export function supplement(row, evidence, runtime) {
  if (!evidence) return;
  if (
    ((row.integrity || evidence.integrity) &&
      row.integrity !== evidence.integrity) ||
    (evidence.runtime && evidence.runtime !== runtime) ||
    (row.license && row.license !== evidence.license)
  ) {
    row.coverage = "evidence mismatch";
    return;
  }
  row.license ??= evidence.license;
  if (embeddedTerms.has(row.id)) {
    row.credit = evidence.attribution;
    row.supplements = evidence.supplements;
  }
  if (
    text(evidence.attribution) &&
    row.attribution !== evidence.attribution &&
    !row.notice?.includes(evidence.attribution)
  )
    row.attribution = [row.attribution, evidence.attribution]
      .filter(text)
      .join("\n");
  else row.attribution ||= evidence.attribution;
  if (text(evidence.notice) && !row.notice?.includes(evidence.notice.trim()))
    row.notice = [row.notice || row.supplement, evidence.notice]
      .filter(text)
      .join("\n");
}

// Syft also describes the distribution itself, separately from installed packages.
export function isDistribution(c) {
  return (
    c.type === "operating-system" &&
    c["bom-ref"] === "os:debian@13" &&
    c.name === "debian" &&
    c.version === "13" &&
    !c.purl
  );
}

export function inventoryFromLocks(evidence = {}) {
  const rows = [];
  for (const [path, pkg] of Object.entries(
    json("package-lock.json").packages,
  )) {
    if (!path) continue;
    const name = pkg.name || path.split("node_modules/").at(-1);
    const id =
      "pkg:npm/" +
      name.replace("@", "%40") +
      "@" +
      encodeURIComponent(pkg.version);
    if (
      !path.startsWith("node_modules/") ||
      path.includes("..") ||
      !pkg.integrity
    ) {
      rows.push({ id, coverage: "unsupported npm source" });
      continue;
    }
    const row = component(id, path, { ...pkg, name }, () =>
      json(join(path, "package.json")),
    );
    row.integrity = pkg.integrity;
    row.npmDev = pkg.dev === true;
    const reviewed = evidence[id];
    if (
      pkg.optional &&
      !existsSync(path) &&
      reviewed?.integrity === pkg.integrity &&
      text(reviewed.license) &&
      (!pkg.license || pkg.license === reviewed.license) &&
      text(reviewed.notice) &&
      text(reviewed.attribution)
    ) {
      row.coverage = undefined;
      row.license = reviewed.license;
      row.notice = reviewed.notice;
      row.attribution = reviewed.attribution;
    }
    rows.push(row);
  }
  const home = process.env.CARGO_HOME || join(homedir(), ".cargo");
  for (const pkg of parse(readFileSync("Cargo.lock", "utf8")).package) {
    const id = "pkg:cargo/" + pkg.name + "@" + encodeURIComponent(pkg.version);
    if (!pkg.source && internal.has(id)) continue;
    if (
      pkg.source !== "registry+https://github.com/rust-lang/crates.io-index" ||
      !pkg.checksum
    ) {
      rows.push({ id, coverage: "unsupported Cargo source" });
      continue;
    }
    const dir = join(
      home,
      "registry/src/index.crates.io-1949cf8c6b5b557f",
      pkg.name + "-" + pkg.version,
    );
    rows.push(
      component(
        id,
        dir,
        pkg,
        () => parse(readFileSync(join(dir, "Cargo.toml"), "utf8")).package,
      ),
    );
  }
  for (const kind of ["npm", "cargo"])
    if (!rows.some((row) => row.id.startsWith("pkg:" + kind + "/")))
      throw Error("Missing " + kind + " coverage");
  return rows;
}

// Syft also catalogs the product itself as two Windows PE applications
// without package URLs. Keep both in the artifact SBOM. The auditable Rust
// metadata, compiler proof and exact file checks remain mandatory.
function desktopProduct(c) {
  if (
    c.type !== "application" ||
    c.name !== "kubecmdr" ||
    c.purl !== undefined ||
    !internal.has("pkg:cargo/kubecmdr-desktop@" + c.version)
  )
    return false;
  const props = c.properties ?? [];
  const locations = props.filter((p) =>
    /^syft:location:\d+:path$/.test(p.name),
  );
  return (
    locations.length === 1 &&
    ["/portable/kubecmdr.exe", "/installer/kubecmdr-setup.exe"].includes(
      locations[0].value.replaceAll("\\", "/"),
    ) &&
    props.some(
      (p) =>
        p.name === "syft:package:foundBy" &&
        p.value === "pe-binary-package-cataloger",
    ) &&
    props.some(
      (p) => p.name === "syft:package:metadataType" && p.value === "pe-binary",
    )
  );
}

export function reconcile(
  components,
  inventory,
  target,
  platform = process.platform,
) {
  if (!components?.length) throw Error("No artifact packages detected");
  const known = new Map(inventory.map((row) => [row.id, row]));
  if (target) {
    const hosted = target === "hosted";
    const path = hosted
      ? "/kubecmdr-server"
      : platform === "win32"
        ? "/portable/kubecmdr.exe"
        : "/Contents/MacOS/kubecmdr-desktop";
    const app = hosted ? "kubecmdr-server" : "kubecmdr-desktop";
    const audited = components.filter(
      (c) =>
        c.properties?.some(
          (p) =>
            p.name === "syft:package:foundBy" &&
            p.value === "cargo-auditable-binary-cataloger",
        ) &&
        c.properties.some(
          (p) =>
            /^syft:location:\d+:path$/.test(p.name) &&
            p.value.replaceAll("\\", "/") === path,
        ),
    );
    if (
      !audited.some(
        (c) =>
          internal.has(c.purl) && c.purl.startsWith("pkg:cargo/" + app + "@"),
      ) ||
      !audited.some((c) => known.has(c.purl) && c.purl.startsWith("pkg:cargo/"))
    )
      throw Error("Rust application lacks auditable metadata at " + path);
  }
  if (
    target === "hosted" &&
    !components.some((c) => c.purl?.startsWith("pkg:deb/"))
  )
    throw Error("Missing Debian OS coverage");
  return components
    .filter(
      (c) =>
        c.type !== "file" &&
        !internal.has(c.purl) &&
        !(target === "desktop" && platform === "win32" && desktopProduct(c)),
    )
    .map(({ purl, name, version, licenses }) => {
      const license = licenses
        ?.map((l) => l.expression || l.license?.id || l.license?.name)
        .join(" AND ");
      const row = known.get(purl);
      // An artifact occurrence is runtime evidence, regardless of the lock flag.
      if (row && (!license || row.license === license))
        return row.npmDev ? { ...row, npmDev: false } : row;
      return {
        id: purl || name + "@" + version,
        license,
        coverage: row ? "license conflict" : !purl ? "missing purl" : undefined,
      };
    });
}

const pins = {
  grype: [
    "0.104.1",
    {
      darwin_arm64:
        "8d6e3f677e923965c782582760b43b9691bc2e1ce9d55459ba304402b056d600",
      linux_arm64:
        "069197640efe80f2e6e473df39f7c0e2e290a688f097f5fe2b079f114bfb1b24",
      linux_amd64:
        "2cb820b6c81f88fd6aff3fb4ca5a7161e9ab70af0f27fc5e99cd16deb987cd5f",
      windows_amd64:
        "e3086b6131a5313d357dd68d69b740b5a4a39e75e561ede53ccbda93073d2f97",
    },
  ],
  syft: [
    "1.38.0",
    {
      darwin_arm64:
        "e2a02cf6786e420d8fa7d7907dac86f59ecc011c014b08ef521e8ed4f4ed2cda",
      linux_arm64:
        "5e28d8e86592a0f269c3bab153de2901714382366ed783b26774a5146361e33a",
      linux_amd64:
        "bc664debb00db1b9b4b9dae4ba1a29d99621e33b641b94b78b9048374b812a3d",
      windows_amd64:
        "11a3de4c82b001dae3b69e336f1b89391b676b3e74cead73790c97ff57445941",
    },
  ],
};

function execute(cmd, args, cwd) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: {
      ...process.env,
      GRYPE_CHECK_FOR_APP_UPDATE: "false",
      SYFT_CHECK_FOR_APP_UPDATE: "false",
    },
  });
}

async function install(name, dir) {
  const [version, hashes] = pins[name];
  const win = process.platform === "win32";
  const platform =
    (win ? "windows" : process.platform) +
    "_" +
    (process.arch === "x64" ? "amd64" : process.arch);
  if (!hashes[platform]) throw Error("Unsupported scanner platform");
  const archive =
    [name, version, platform].join("_") + (win ? ".zip" : ".tar.gz");
  const url =
    "https://github.com/anchore/" +
    name +
    "/releases/download/v" +
    version +
    "/" +
    archive;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok || sha(bytes) !== hashes[platform])
    throw Error("Download or checksum failure: " + archive);
  writeFileSync(join(dir, archive), bytes);
  const exe = name + (win ? ".exe" : "");
  execute("tar", ["-xf", archive, exe], dir);
  return join(dir, exe);
}

function bill(rows) {
  const components = rows.map(({ id, license }) => {
    const [name, version] = id
      .split(/[?#]/)[0]
      .split("/")
      .slice(1)
      .join("/")
      .split("@");
    const item = {
      type: "library",
      name: decodeURIComponent(name),
      version: decodeURIComponent(version),
      purl: id,
    };
    if (text(license)) item.licenses = [{ license: { name: license } }];
    return item;
  });
  return { bomFormat: "CycloneDX", specVersion: "1.5", version: 1, components };
}

export function stageMplSources(
  rows,
  out,
  cache = join(
    process.env.CARGO_HOME || join(homedir(), ".cargo"),
    "registry/cache/index.crates.io-1949cf8c6b5b557f",
  ),
) {
  const sources = rows.filter(
    (r) => r.id.startsWith("pkg:cargo/") && r.license === "MPL-2.0",
  );
  if (!sources.length) return "";
  const license = readFileSync(
    new URL("../policy/notices/MPL-2.0-1f256ecad192.txt", import.meta.url),
  );
  if (
    sha(license) !==
    "1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5"
  )
    throw Error("MPL license checksum mismatch");
  const dir = join(out, "MPL-SOURCES");
  const sums = [];
  const note =
    "The MPL-SOURCES directory contains the original Cargo source archives listed in SHA256SUMS. These sources remain under the Mozilla Public License 2.0 (see MPL-SOURCES/LICENSE.txt). You may use, modify and distribute them under that license.";
  for (const { id, integrity } of sources) {
    const match =
      /^pkg:cargo\/([a-zA-Z0-9_-]+)@(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?)$/.exec(
        decodeURIComponent(id),
      );
    if (!match) throw Error("Invalid MPL source identity: " + id);
    const file = match[1] + "-" + match[2] + ".crate";
    const bytes = readFileSync(join(cache, file));
    if (sha(bytes) !== integrity)
      throw Error("MPL source checksum mismatch: " + id);
    if (!sums.length) mkdirSync(dir);
    writeFileSync(join(dir, file), bytes, { flag: "wx" });
    sums.push(integrity + "  " + file);
  }
  writeFileSync(join(dir, "LICENSE.txt"), license);
  writeFileSync(join(dir, "SHA256SUMS"), sums.join("\n") + "\n");
  writeFileSync(
    join(dir, "README.txt"),
    note +
      "\n\nFrom this directory, extract each archive with tar -xzf FILE.crate using its filename from SHA256SUMS.\n",
  );
  return "\n\n" + note + "\n";
}

async function main() {
  const {
    values: {
      out,
      desktop,
      hosted,
      prepare,
      evidence: evidenceDir,
      policy: policyPath,
    },
  } = parseArgs({
    options: {
      out: { type: "string", default: "target/supply" },
      desktop: { type: "string" },
      hosted: { type: "string" },
      prepare: { type: "boolean" },
      evidence: { type: "string" },
      policy: { type: "string", default: "policy/dependencies.json" },
    },
  });
  if (
    prepare &&
    (!hosted ||
      desktop ||
      policyPath !== "policy/dependencies.json" ||
      existsSync(out))
  )
    throw Error(
      "prepare requires a hosted-only scan, trusted default policy and a fresh output directory",
    );
  const policy = json(policyPath);
  const dir = mkdtempSync(join(tmpdir(), "kubecmdr-scan-"));
  mkdirSync(out, { recursive: true });
  function save(file, data) {
    const path = resolve(out, file);
    writeFileSync(path, JSON.stringify(data, null, 2));
    return path;
  }
  const evidence = { ...loadAttributions(), ...policy.evidence };
  const inventory = inventoryFromLocks(evidence);
  verifyGrants(inventory, policy.approvals);
  let runtimeProof;
  const systems = [];
  const runtime = hosted
    ? readFileSync("Dockerfile", "utf8").match(/^FROM (\S+) AS upstream$/m)?.[1]
    : undefined;
  const errors = [];
  const scans = [];
  const builds = [];
  function compiler(kind) {
    if (!evidenceDir) throw Error("missing --evidence directory");
    const path = join(evidenceDir, kind + ".json");
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
      throw Error("invalid compiler record");
    return json(path);
  }
  for (const [name, target] of [
    ["desktop", desktop && "dir:" + resolve(desktop)],
    ["hosted", hosted],
  ]) {
    if (!target) continue;
    try {
      const syft = await install("syft", dir);
      const image =
        name === "hosted"
          ? verifiedArchive(hosted, runtime, dir, execute)
          : undefined;
      const source = image ? "docker-archive:" + image.archive : target;
      const result = JSON.parse(
        execute(syft, [source, "-o", "cyclonedx-json"], dir),
      );
      if (image) {
        runtimeProof = image.proof;
        save("runtime.json", runtimeProof);
      }
      scans.push(save(name + ".cdx.json", result));
      if (name === "hosted")
        systems.push(...result.components.filter(isDistribution));
      inventory.push(
        ...reconcile(
          name === "hosted"
            ? result.components.filter((c) => !isDistribution(c))
            : result.components,
          inventory,
          name,
        ).filter((row) => !inventory.includes(row)),
      );
      if (image) {
        const server = compiler("server"),
          wasm = compiler("wasm");
        const triple =
          image.proof.architecture === "arm64"
            ? "aarch64-unknown-linux-musl"
            : "x86_64-unknown-linux-musl";
        if (server.target !== triple)
          throw Error("hosted compiler target mismatch");
        checkOccurrences(result.components, triple);
        const bytes = readFileSync(join(dir, "server"));
        verifyEmbeddedWasm(bytes, server, wasm);
        checkNative(bytes);
        builds.push(server, wasm);
        save("hosted-compiler.json", { server, wasm });
      } else {
        const build = compiler("desktop");
        const triple =
          process.platform === "darwin" && process.arch === "arm64"
            ? "aarch64-apple-darwin"
            : process.platform === "win32" && process.arch === "x64"
              ? "x86_64-pc-windows-msvc"
              : null;
        if (!triple || build.target !== triple)
          throw Error("unsupported desktop build");
        checkOccurrences(result.components, triple);
        const payload = desktopPayload(
          desktop,
          triple,
          process.env.GITHUB_REF_TYPE === "branch"
            ? process.env.KUBECMDR_PREVIEW_CERT_SHA256
            : undefined,
        );
        verifyCompiler(build, "desktop", payload.sha256);
        builds.push(build);
        save("desktop-compiler.json", { build, files: payload.hashes });
      }
    } catch (e) {
      errors.push(name + " inventory failed: " + e.message);
    } finally {
      if (name === "hosted") rmSync(join(dir, "server"), { force: true });
      if (name === "hosted" && !prepare)
        rmSync(join(dir, "hosted.tar"), { force: true });
    }
  }
  for (const { id, path, changes, digest } of policy.vendored) {
    inventory.push({
      id,
      coverage:
        text(changes) && sha(readFileSync(path)) === digest
          ? undefined
          : "unverified vendored changes",
    });
  }
  for (const row of inventory) supplement(row, evidence[row.id], runtime);
  let verifiedTargets = null;
  try {
    save(
      "restricted-graphs.json",
      verifyRestrictions(inventory, policy.approvals, dir, builds),
    );
    if (builds.length === (desktop ? 1 : 0) + (hosted ? 2 : 0))
      verifiedTargets = builds.map((b) => b.target);
    else errors.push("Missing verified distribution targets");
  } catch (e) {
    errors.push("Restricted dependency verification failed: " + e.message);
  }
  if (runtimeProof) {
    try {
      bindRuntime(inventory, policy.approvals, runtimeProof);
    } catch (e) {
      errors.push(e.message);
    }
  }
  const unique = consolidate(inventory);
  let sourceNote = "";
  try {
    sourceNote = stageMplSources(unique, out);
  } catch (e) {
    errors.push("MPL source staging failed: " + e.message);
  }
  if (runtimeProof) {
    try {
      sourceNote += await stageDebian(
        unique,
        policy.approvals,
        runtimeProof,
        out,
      );
    } catch (e) {
      errors.push("Debian source staging failed: " + e.message);
    }
  }
  const sbom = bill(unique);
  sbom.components.push(...systems);
  scans.unshift(save("dependencies.cdx.json", sbom));
  writeFileSync(
    join(out, "THIRD-PARTY-NOTICES.txt"),
    unique
      .map((r) => {
        const label = embeddedTerms.has(r.id)
          ? [
              "Distribution obligations: " +
                embeddedTerms.get(r.id).obligations.join(" AND "),
            ]
          : policy.approvals?.[r.id]?.treatment === "retain-both"
            ? ["Distribution obligations: Apache-2.0 AND MIT"]
            : [];
        return [r.id, r.license, ...label, r.attribution, r.notice].join("\n");
      })
      .join("\n\n") + sourceNote,
  );
  let advisories = null;
  try {
    const grype = await install("grype", dir);
    const results = [];
    for (const path of scans) {
      const report = JSON.parse(
        execute(grype, ["sbom:" + path, "-o", "json"], dir),
      );
      if (!Array.isArray(report.matches) || report.ignoredMatches?.length)
        throw Error("Incomplete scanner results");
      for (const { artifact, vulnerability } of report.matches)
        results.push({
          id: artifact.purl,
          finding: vulnerability.id,
          severity: vulnerability.severity,
        });
    }
    advisories = results;
  } catch (e) {
    errors.push(e.message);
  }
  errors.push(
    ...findings(
      inventory,
      advisories,
      policy,
      new Date().toISOString().slice(0, 10),
      verifiedTargets,
    ),
  );
  save("report.json", {
    verifiedTargets,
    macosDistributionHolds,
    advisories,
    errors,
  });
  console.log(
    unique.length +
      " components, " +
      errors.length +
      " blockers. See " +
      join(out, "report.json"),
  );
  if (errors.length) {
    for (const error of errors)
      console.error("Supply check failed: " + JSON.stringify(error));
    process.exitCode = 1;
  }
  if (prepare) {
    const archive = join(dir, "hosted.tar");
    try {
      if (!errors.length && runtimeProof) {
        copyFileSync(archive, join(out, "image.tar"));
        console.log(
          "Release manifest SHA-256 " + (await seal(out, runtimeProof)),
        );
      }
    } finally {
      rmSync(archive, { force: true });
    }
  }
}
if (import.meta.main) await main();
