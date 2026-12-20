import { integrationProvenance } from "./cla-integration.mjs";
import {
  laptopEvidence,
  laptopRoute,
  names,
  requiresGuest,
} from "./laptop.mjs";
import { declaration } from "./declaration.mjs";
import { createHash } from "node:crypto";
import { releaseSnapshot } from "../scripts/release.mjs";
import { id, matches, revision } from "./github.mjs";
import {
  all,
  publisher,
  requireEvidence as verify,
  validate,
} from "./installation.mjs";

const hash = (data, alg = "sha256") =>
  createHash(alg).update(data).digest("hex");
async function tree(api, sha) {
  const result = await api("git/trees/" + sha + "?recursive=1");
  verify(result.truncated === false);
  const files = new Map();
  for (const x of result.tree) {
    if (x.type === "tree") continue;
    verify(!files.has(x.path) && /^[a-f0-9]{40}$/.test(x.sha));
    files.set(x.path, x);
  }
  return files;
}
function reader(api) {
  const cache = new Map();
  return async (file) => {
    verify(
      file?.type === "blob" &&
        ["100644", "100755"].includes(file.mode) &&
        file.size <= 2_000_000,
    );
    if (!cache.has(file.sha)) {
      const result = await api("git/blobs/" + file.sha);
      verify(result.encoding === "base64" && result.sha === file.sha);
      const bytes = Buffer.from(result.content, "base64");
      verify(
        bytes.length === file.size &&
          !bytes.includes(0) &&
          hash(
            Buffer.concat([Buffer.from("blob " + bytes.length + "\0"), bytes]),
            "sha1",
          ) === file.sha,
      );
      cache.set(
        file.sha,
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      );
    }
    return cache.get(file.sha);
  };
}

export async function changes(api, rev, limit) {
  verify(id(limit) && limit <= 1_000_000);
  const [base, head] = await Promise.all([
    tree(api, rev.baseSha),
    tree(api, rev.headSha),
  ]);
  const read = reader(api),
    files = [];
  let size = 0;
  for (const path of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const a = base.get(path),
      b = head.get(path);
    if (a?.sha === b?.sha && a?.mode === b?.mode) continue;
    size += (a?.size ?? 0) + (b?.size ?? 0);
    verify(size <= limit && files.length < 100);
    const side = async (file) =>
      file ? { mode: file.mode, text: await read(file) } : null;
    files.push({ path, before: await side(a), after: await side(b) });
  }
  const text = JSON.stringify(files);
  verify(files.length && Buffer.byteLength(text) <= limit);
  return { ...rev, text, complete: true, digest: hash(text) };
}
const paths = [
  "package.json",
  "package-lock.json",
  "src-tauri/Cargo.toml",
  "Cargo.lock",
  "src-tauri/tauri.conf.json",
  "CHANGELOG.md",
];
async function release(files, read) {
  const values = new Map();
  for (const path of paths) values.set(path, await read(files.get(path)));
  return releaseSnapshot((path) => values.get(path));
}

async function workflow(api, rev, run, issuer, head, read) {
  verify(
    run.event === "pull_request" &&
      run.head_sha === rev.headSha &&
      run.repository.id === rev.repoId &&
      run.head_repository.id === rev.sourceRepoId &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      id(run.run_attempt) &&
      id(run.id),
  );
  const links = run.pull_requests;
  verify(
    links.length === 1 &&
      links[0].number === rev.prNumber &&
      links[0].head.sha === rev.headSha &&
      links[0].base.sha === rev.baseSha &&
      links[0].head.repo.id === rev.sourceRepoId &&
      links[0].base.repo.id === rev.repoId,
  );
  const suite = await api("check-suites/" + run.check_suite_id);
  verify(
    suite.app.id === issuer &&
      suite.head_sha === rev.headSha &&
      suite.id === run.check_suite_id,
  );
  const jobs = await all(
    api,
    "actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs",
    "jobs",
  );
  const binding = {
    ...rev,
    verified: true,
    issuer,
    runId: run.id,
    attempt: run.run_attempt,
    conclusion: "success",
  };
  for (const j of jobs) {
    verify(
      j.run_id === run.id &&
        j.run_attempt === run.run_attempt &&
        j.head_sha === rev.headSha &&
        j.status === "completed" &&
        j.conclusion === "success" &&
        j.runner_group_name === "GitHub Actions" &&
        j.labels.length === 1 &&
        j.labels[0] === (j.name === "unit-tests" ? "macos-15" : "ubuntu-24.04"),
    );
  }
  return {
    run: {
      ...binding,
      path: run.path,
      digest: hash(await read(head.get(run.path))),
      event: run.event,
      isolated: true,
    },
    jobs: jobs.map((j) => ({ ...binding, id: j.id, name: j.name })),
  };
}

export function productionClient(api, config, review) {
  validate(config);
  const { repoId, maintainerId, issuer } = config;
  const pulls = () => all(api, "pulls?state=all&sort=created&direction=asc");
  const read = async (repo, number) => {
    verify(repo === repoId && id(number));
    const p = await api("pulls/" + number);
    verify(p.base.repo.id === repoId && p.number === number);
    return {
      ...revision({
        repoId,
        prNumber: number,
        sourceRepoId: p.head.repo.id,
        baseSha: p.base.sha,
        headSha: p.head.sha,
      }),
      base: p.base.ref,
      name: p.head.ref,
      authorId: p.user.id,
      createdAt: Date.parse(p.created_at),
      ready: p.state === "open" && p.draft === false,
      merge: p.merge_commit_sha,
      count: p.commits,
    };
  };
  return {
    config: { ...config, claRevision: null },
    now: Date.now,
    read,
    async review(rev, engine) {
      verify(rev.baseSha === config.trustedBase);
      const diff = await changes(api, rev, 96000);
      const current = await read(rev.repoId, rev.prNumber);
      verify(
        current.ready &&
          matches(rev, current) &&
          current.authorId === maintainerId &&
          current.base === "main" &&
          (await api("branches/main")).commit.sha === rev.baseSha,
      );
      return review(rev, diff, engine);
    },
    publish: publisher(api, config),
    async page(repo, number, key) {
      verify(repo === repoId && number === null && key === "open");
      return {
        items: (await pulls())
          .filter((p) => p.state === "open")
          .map((p) => p.number),
        next: null,
      };
    },
    async evidence(pr) {
      const rev = revision(pr);
      const blocked = { state: { ...pr, complete: false }, fields: {} };
      if (pr.base !== "main") return blocked;
      const blob = reader(api);
      let base, head, local, external;
      // The sweep already revoked this PR's policy check. Stale drafts and
      // mixed workflow pairs must stay blocked without stopping other PRs.
      try {
        external = requiresGuest(pr, config);
        base = await tree(api, rev.baseSha);
        head = await tree(api, rev.headSha);
        local = await laptopRoute(base, head, blob);
      } catch {
        return blocked;
      }
      let laptop;
      if (local) {
        try {
          verify(
            rev.baseSha === config.trustedBase &&
              (await api("branches/main")).commit.sha === rev.baseSha,
          );
          laptop = await laptopEvidence(api.laptop, rev, external);
        } catch {
          laptop = [];
        }
        for (const name of names)
          await publisher(
            api,
            config,
          )({
            ...rev,
            appId: config.appId,
            name: "laptop/" + name,
            conclusion: laptop.length === names.length ? "success" : "failure",
          });
        if (!laptop.length) return blocked;
      }
      // GitHub returns null for a conflict or while computing mergeability.
      if (!pr.ready || pr.merge === null) return blocked;
      let integration;
      if (external) {
        if (
          !local ||
          !config.integrationReview ||
          !config.collection ||
          pr.authorId !== maintainerId ||
          pr.sourceRepoId !== repoId ||
          !/^cla-integration\/[1-9]\d*$/.test(pr.name)
        )
          return blocked;
        try {
          const number = Number(pr.name.split("/")[1]);
          const source = await read(repoId, number);
          const data = await api.integration(revision(source), rev);
          integration = integrationReview(data, pr, Date.now());
        } catch {
          return blocked;
        }
      }
      const rows = await pulls();
      verify(
        rows.some(
          (p) =>
            p.number === pr.prNumber &&
            p.state === "open" &&
            p.head.sha === rev.headSha,
        ),
      );
      const competing = rows
        .filter(
          (p) =>
            p.state === "open" &&
            p.number !== pr.prNumber &&
            p.head.sha === rev.headSha,
        )
        .map((p) => p.number);
      const merged = rows
        .filter((p) => p.merged_at && p.head.repo)
        .map((p) => [p.head.repo.id, p.head.ref]);
      verify(
        !rows.some(
          (p) => p.merged_at && !p.head.repo && p.head.ref === pr.name,
        ),
      );
      const branch = await api("branches/main");
      verify(
        branch.commit.sha === rev.baseSha && /^[a-f0-9]{40}$/.test(pr.merge),
      );
      const merge = await api("git/commits/" + pr.merge);
      verify(
        merge.sha === pr.merge &&
          merge.parents.length === 2 &&
          merge.parents[0].sha === rev.baseSha &&
          merge.parents[1].sha === rev.headSha,
      );
      const compare = await api("compare/" + rev.baseSha + "..." + rev.headSha);
      verify(
        compare.merge_base_commit.sha === rev.baseSha &&
          compare.status === "ahead" &&
          compare.total_commits === pr.count &&
          compare.commits.length === pr.count,
      );
      // Original fork commits have already been authenticated on the source
      // by participants(). Keep their identities in the integration snapshot.
      // Only the two new signed commits belong to the maintainer.
      if (integration) verifyIntegrationHistory(compare.commits, integration);
      const commits = compare.commits
        .filter(
          (c) =>
            !integration || [integration.wrapper, rev.headSha].includes(c.sha),
        )
        .map((c) => {
          verify(
            c.author?.id === maintainerId &&
              c.author.type === "User" &&
              c.committer?.id === maintainerId &&
              c.commit.verification.verified === true &&
              !/co-authored-by\s*:/i.test(c.commit.message),
          );
          return {
            sha: c.sha,
            authorId: maintainerId,
            coauthors: [],
            inherited: false,
            verified: true,
          };
        });
      const headCommit = compare.commits.at(-1);
      verify(headCommit.sha === rev.headSha);
      const impact = declaration(rev, maintainerId, headCommit.commit.message);
      const threads = await api.threads(pr.prNumber);
      verify(
        threads.headRefOid === rev.headSha &&
          threads.baseRefOid === rev.baseSha &&
          threads.reviewThreads.totalCount ===
            threads.reviewThreads.nodes.length &&
          threads.reviewThreads.nodes.every((x) => x.isResolved === true),
      );
      const reviews = (await all(api, "pulls/" + pr.prNumber + "/reviews")).map(
        (r) => ({
          reviewerId: r.user.id,
          reviewId: r.id,
          commit: r.commit_id,
          submitted: r.submitted_at,
          actorType: r.user.type,
          state: r.state,
          dismissed: r.state === "DISMISSED",
        }),
      );
      verify(merge.tree.sha === compare.commits.at(-1).commit.tree.sha);
      const runs = local
        ? []
        : await all(
            api,
            "actions/runs?event=pull_request&head_sha=" + rev.headSha,
            "workflow_runs",
          );
      const check = async (name) => {
        const candidates = runs.filter(
          (r) => r.path === ".github/workflows/" + name + ".yml",
        );
        verify(candidates.length === 1);
        return workflow(api, rev, candidates[0], issuer, head, blob);
      };
      const quality = local ? null : await check("quality"),
        dependency = local ? null : await check("dependencies");
      const fields = {
        merged,
        competing,
        identities: [{ id: maintainerId, type: "human", verified: true }],
        commits,
        externalCoauthors: [],
        objections: [],
        reviews,
        jobs: laptop ?? [...quality.jobs, ...dependency.jobs],
      };
      return {
        fields,
        laptop,
        state: {
          ...pr,
          ...(integration ? { integration } : {}),
          maintainerId,
          complete: true,
          current: true,
          approvedBots: [],
          run: quality?.run,
          dependencyRun: dependency?.run,
          impact: { ...impact, verified: true },
          release: {
            base: await release(base, blob),
            head: await release(head, blob),
          },
        },
      };
    },
  };
}

// Code review only. The merge App separately requires live private coverage.
export function integrationReview(data, pr, now) {
  const { source, target, contributors } = integrationProvenance(data, now);
  verify(
    matches(target, pr) &&
      data.targetBranch === pr.name &&
      data.targetAuthor === pr.authorId &&
      id(data.approval.reviewId) &&
      Array.isArray(data.sourceCommits) &&
      data.sourceCommits.length > 0 &&
      data.sourceCommits.includes(source.headSha) &&
      new Set(data.sourceCommits).size === data.sourceCommits.length,
  );
  return {
    source,
    target,
    contributors,
    reviewId: data.approval.reviewId,
    wrapper: data.wrapper.sha,
    sourceCommits: data.sourceCommits,
    tree: data.sourceTree,
  };
}
export function verifyIntegrationHistory(commits, integration) {
  const { wrapper, target, sourceCommits, tree } = integration;
  const expected = new Set([...sourceCommits, wrapper, target.headSha]);
  verify(
    expected.size === sourceCommits.length + 2 &&
      commits.length === expected.size,
  );
  for (const c of commits) {
    verify(expected.delete(c.sha) && c.commit.verification.verified === true);
    if (c.sha === target.headSha || c.sha === wrapper)
      verify(c.commit.tree.sha === tree);
  }
}
