import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pins = JSON.parse(
  readFileSync(new URL("../policy/runtime.json", import.meta.url)),
);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function packagesFor(arch) {
  const result = { ...pins.packages };
  const records = pins.platforms[arch]?.debian;
  if (!records || Object.keys(records).length !== 3)
    throw Error("missing Debian pins");
  for (const [id, entry] of Object.entries(records))
    result[id] = entry.debSHA256;
  return result;
}

function noticeBlock(row) {
  return [row.id, row.license, row.attribution, row.notice].join("\n");
}

export function validDebian(row, approval) {
  const record = Object.values(pins.platforms).find((p) => p.debian[row.id])
    ?.debian[row.id];
  if (!record) return false;
  return (
    record.approvalSHA256 === sha(JSON.stringify(approval)) &&
    approval.selected === row.license &&
    approval.noticeSHA256 === sha(noticeBlock(row))
  );
}

async function download(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw Error("Debian source unavailable: " + url);
  return Buffer.from(await response.arrayBuffer());
}

export async function stageDebian(rows, approvals, proof, out, get = download) {
  const platform = pins.platforms[proof.architecture];
  if (
    proof.filteredRoot !== platform?.filteredRoot ||
    proof.index !== pins.index ||
    proof.manifest !== platform?.manifest
  )
    throw Error("wrong Debian platform");
  const dir = join(out, "DEBIAN-SOURCES");
  mkdirSync(dir);
  mkdirSync(join(dir, "sources"));
  mkdirSync(join(dir, "notices"));
  const sums = [];
  function add(path, bytes) {
    writeFileSync(join(dir, path), bytes, { flag: "wx" });
    sums.push(sha(bytes) + "  " + path);
  }
  const packages = {};
  for (const id of Object.keys(platform.debian)) {
    const row = rows.find((r) => r.id === id),
      approval = approvals[id];
    if (
      !row?.runtimeVerified ||
      !approval ||
      row.integrity !== approval.debSHA256 ||
      !validDebian(row, approval)
    )
      throw Error("missing or changed Debian evidence: " + id);
    const name = id.split("/").at(-1).split("@")[0];
    packages[id] = approval;
    add("notices/" + name + ".txt", noticeBlock(row));
    for (const [file, expected] of Object.entries(approval.sources)) {
      const bytes = await get(
        "https://deb.debian.org/debian/pool/main/" +
          name[0] +
          "/" +
          name +
          "/" +
          file,
      );
      if (sha(bytes) !== expected)
        throw Error("Debian source checksum mismatch: " + file);
      add("sources/" + file, bytes);
    }
  }
  add(
    "files.json",
    readFileSync(new URL("../policy/debian-files.json", import.meta.url)),
  );
  add(
    "certs.json",
    readFileSync(new URL("../policy/certs.json", import.meta.url)),
  );
  add(
    "rebuild.py",
    readFileSync(new URL("./rebuild_certs.py", import.meta.url)),
  );
  const bundle = execFileSync("python3", ["-I", "-B", join(dir, "rebuild.py")]);
  if (sha(bundle) !== pins.caBundle) throw Error("certificate bundle mismatch");
  add(
    "manifest.json",
    JSON.stringify(
      { runtime: proof, packages, caBundle: pins.caBundle },
      null,
      2,
    ) + "\n",
  );
  const note =
    "DEBIAN-SOURCES contains original sources, build rules and notices for base-files, netbase and ca-certificates. Their own license terms apply. Mozilla certificate data is available under MPL 2.0 in certdata.txt inside the ca-certificates archive.";
  add(
    "README.txt",
    note +
      "\n\nFrom this directory run sha256sum -c SHA256SUMS. See notices/ for license terms and credits. In sources/ run dpkg-source -x FILE.dsc for each descriptor with its archive alongside. Each extracted debian/rules contains the packaging instructions. From the original directory run python3 rebuild.py > ca-certificates.crt to reproduce the installed bundle using the ordered fingerprints in certs.json. See files.json for the installed file hashes, source paths and packaging transformations. See manifest.json for the matching image and package hashes.\n",
  );
  writeFileSync(join(dir, "SHA256SUMS"), sums.join("\n") + "\n", {
    flag: "wx",
  });
  return (
    "\n\n" +
    note +
    " See DEBIAN-SOURCES/README.txt for extraction instructions.\n"
  );
}
