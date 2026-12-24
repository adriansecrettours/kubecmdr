import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { checkPolicy } from "./policy-workflow.mjs";

const directory = ".github/workflows/";
const workflows = readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => [name, parse(readFileSync(directory + name, "utf8"))]);
const jobs = new Map();

for (const [filename, workflow] of workflows) {
  test(workflow.name + " uses reviewed permissions and pinned actions", () => {
    assert.deepEqual(workflow.permissions, { contents: "read" });
    assert.equal(Object.hasOwn(workflow.on, "pull_request_target"), false);
    const checked = structuredClone(workflow);
    if (filename === "cla-withdraw.yml" || filename === "cla-coordinate.yml") {
      const live = filename === "cla-coordinate.yml";
      const r2 = "R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY";
      const apps = "APPROVAL_APP_KEY APPROVAL_IDS WINDOW_APP_KEY WINDOW_IDS";
      const roles = live
        ? {
            reader: r2 + " " + apps + " PRIVATE_PROOF COVERAGE_SIGNING_KEY",
            intake: r2 + " ORDER_CONTEXT HANDOFF_KEY",
            merge:
              "R2_ACCOUNT_ID ORDER_CONTEXT HANDOFF_KEY MERGE_APP_KEY EXTERNAL_PROOF",
          }
        : { before: apps, withdraw: r2 + " WITHDRAWAL", after: apps };
      const pins = ["source_pr", "source_head", "target_pr", "target_head"];
      assert.deepEqual(checked.on, {
        workflow_dispatch: live
          ? {
              inputs: {
                diagnostic: {
                  type: "boolean",
                  default: false,
                  description:
                    "Test all three identities with synthetic messages only",
                },
                ...Object.fromEntries(
                  pins.map((k) => [k, { type: "string", required: true }]),
                ),
              },
            }
          : null,
      });
      assert.deepEqual(Object.keys(checked.jobs), [
        ...Object.keys(roles),
        ...(live ? Object.keys(roles).map((role) => "probe_" + role) : []),
      ]);
      for (const [role, keys] of Object.entries(roles)) {
        const job = checked.jobs[role];
        const gate =
          "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'";
        if (live) {
          const probe = checked.jobs["probe_" + role];
          assert.deepEqual(probe, {
            if:
              gate +
              " && inputs.diagnostic && vars.CLA_EXTERNAL_ENABLED == '' && vars.CLA_INTEGRATION_REVIEW == ''" +
              pins.map((k) => " && inputs." + k + " == 'probe'").join(""),
            environment: "cla-" + role,
            permissions: { contents: "read", "id-token": "write" },
            "runs-on": "ubuntu-24.04",
            "timeout-minutes": 8,
            steps: [
              ...workflows
                .find(([n]) => n === "cla-external.yml")[1]
                .jobs.reader.steps.slice(0, 2),
              { run: "node governance/cla-coordinate-probe.mjs " + role },
            ],
          });
          delete probe.permissions;
        }
        const env = { GH_TOKEN: "${{ github.token }}" };
        if (live) {
          for (const k of pins)
            env[k.toUpperCase()] = "${{ inputs." + k + " }}";
          for (const k of [
            "CLA_EXTERNAL_ENABLED",
            "CLA_COLLECTION_ENABLED",
            "CLA_INTEGRATION_REVIEW",
          ])
            env[k] = "${{ vars." + k + " }}";
        }
        for (const k of keys.split(" "))
          env[k.startsWith("R2_") ? k : "CLA_" + k] =
            "${{ secrets.CLA_" + k + " }}";
        assert.deepEqual(job, {
          ...(!live && role !== "before"
            ? { needs: role === "withdraw" ? "before" : "withdraw" }
            : {}),
          if:
            gate +
            (live
              ? " && !inputs.diagnostic && vars.CLA_EXTERNAL_ENABLED == 'true' && vars.CLA_COLLECTION_ENABLED == 'true' && vars.CLA_INTEGRATION_REVIEW == 'true'"
              : ""),
          environment:
            "cla-" + (live ? role : role === "withdraw" ? "intake" : "reader"),
          permissions: {
            contents: "read",
            actions: "read",
            ...(live ? { "id-token": "write" } : {}),
            ...(live && role !== "intake"
              ? { "pull-requests": "read", checks: "read", issues: "read" }
              : {}),
          },
          "runs-on": "ubuntu-24.04",
          "timeout-minutes": 8,
          steps: [
            ...workflows
              .find(([n]) => n === "cla-external.yml")[1]
              .jobs.reader.steps.slice(0, 2),
            {
              run:
                "node governance/cla-" +
                (live ? "coordinate-job" : "withdrawal") +
                ".mjs",
              env,
            },
          ],
        });
        delete job.permissions;
        delete job.steps[2].env;
      }
    }
    const pilot = filename === "cla-pilot.yml";
    if (pilot || filename === "cla-maintainer.yml") {
      assert.deepEqual(Object.keys(checked.on), ["workflow_dispatch"]);
      assert.deepEqual(Object.keys(checked.jobs), [pilot ? "merge" : "verify"]);
      const job = pilot ? checked.jobs.merge : checked.jobs.verify;
      assert.equal(job.environment, "cla-merge");
      assert.equal(
        job.if,
        "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
      );
      assert.deepEqual(job.permissions, {
        ...(pilot ? { checks: "read" } : {}),
        actions: "read",
        contents: "read",
        "pull-requests": "read",
      });
      assert.equal(job.steps.length, 3);
      assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
      assert.equal(
        job.steps[2].run,
        pilot
          ? "node governance/cla-pilot.mjs"
          : "node governance/cla-maintainer-probe.mjs",
      );
      assert.deepEqual(job.steps[2].env, {
        ...(pilot
          ? { CLA_MERGE_APP_KEY: "${{ secrets.CLA_MERGE_APP_KEY }}" }
          : {}),
        GH_TOKEN: "${{ github.token }}",
        PR: "${{ inputs.pr }}",
        HEAD_SHA: "${{ inputs.head }}",
        RULE_ISSUED: "${{ inputs.issued }}",
        RULE_PROOF: "${{ inputs.proof }}",
      });
      const inputs = checked.on.workflow_dispatch.inputs;
      assert.deepEqual(Object.keys(inputs).sort(), [
        "head",
        "issued",
        "pr",
        "proof",
      ]);
      for (const value of Object.values(inputs)) {
        assert.equal(value.type, "string");
        assert.equal(value.required, true);
      }
      if (pilot) delete job.steps[2].env.CLA_MERGE_APP_KEY;
      delete job.permissions;
    }
    if (filename === "cla-external.yml") {
      assert.deepEqual(checked.on, {
        workflow_dispatch: {
          inputs: {
            transport: {
              type: "boolean",
              default: false,
              description: "Test the pinned production relay",
            },
          },
        },
      });
      assert.deepEqual(Object.keys(checked.jobs), ["reader", "merge"]);
      for (const role of ["reader", "merge"]) {
        const job = checked.jobs[role];
        assert.deepEqual(job, {
          permissions: {
            actions: "read",
            contents: "read",
            "id-token": "write",
          },
          if: "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
          environment: "cla-" + role,
          "runs-on": "ubuntu-24.04",
          "timeout-minutes": 8,
          steps: [
            {
              uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
              with: { ref: "${{ github.sha }}", "persist-credentials": false },
            },
            {
              uses: "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
              with: { "node-version": 24, "package-manager-cache": false },
            },
            {
              run: "node governance/cla-identity-probe.mjs " + role,
              env: { GH_TOKEN: "${{ github.token }}" },
            },
            {
              if: "inputs.transport",
              run: "node governance/cla-transport-probe.mjs " + role,
              ...(role === "reader"
                ? {
                    env: {
                      CLA_RELAY_DIAGNOSTIC_KEY:
                        "${{ secrets.CLA_RELAY_DIAGNOSTIC_KEY }}",
                    },
                  }
                : {}),
            },
          ],
        });
        if (role === "reader") delete job.steps[3].env.CLA_RELAY_DIAGNOSTIC_KEY;
        delete job.permissions;
      }
    }
    if (filename === "cla-approval.yml") {
      assert.deepEqual(checked.on, {
        workflow_dispatch: {
          inputs: {
            mode: {
              type: "choice",
              description: "Protected read-only check",
              required: true,
              default: "suspended",
              options: ["suspended", "verify"],
            },
          },
        },
      });
      assert.deepEqual(Object.keys(checked.jobs), ["verify"]);
      const job = checked.jobs.verify;
      assert.equal(job.environment, "cla-reader");
      assert.equal(
        job.if,
        "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
      );
      assert.deepEqual(job.permissions, {
        actions: "read",
        checks: "read",
        contents: "read",
        issues: "read",
        "pull-requests": "read",
      });
      assert.equal(job.steps.length, 3);
      assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
      assert.equal(job.steps[1].with["package-manager-cache"], false);
      const env = {
        GH_TOKEN: "${{ github.token }}",
        CLA_MODE: "${{ inputs.mode }}",
        CLA_COLLECTION_ENABLED: "${{ vars.CLA_COLLECTION_ENABLED }}",
      };
      for (const key of [
        "CLA_PRIVATE_PROOF",
        "CLA_COVERAGE_SIGNING_KEY",
        "CLA_APPROVAL_APP_KEY",
        "CLA_APPROVAL_IDS",
        "CLA_WINDOW_APP_KEY",
        "CLA_WINDOW_IDS",
        "CLA_R2_ACCOUNT_ID",
        "CLA_R2_ACCESS_KEY_ID",
        "CLA_R2_SECRET_ACCESS_KEY",
      ]) {
        env[key.replace(/^CLA_R2_/, "R2_")] = "${{ secrets." + key + " }}";
      }
      assert.deepEqual(job.steps[2], {
        run: "node governance/cla-approval-job.mjs",
        env,
      });
      delete job.permissions;
      delete job.steps[2].env;
    }
    if (filename === "cla.yml") {
      assert.deepEqual(checked.on, {
        issue_comment: { types: ["created", "edited", "deleted"] },
      });
      assert.deepEqual(Object.keys(checked.jobs), ["intake", "verify"]);
      const job = checked.jobs.intake;
      const expected = structuredClone(job);
      expected.needs = "intake";
      expected.if =
        "github.event.action == 'created' && github.run_attempt == '1' && vars.CLA_COLLECTION_ENABLED == 'true'";
      expected.environment = "cla-reader";
      expected.steps[2].run = "node governance/cla-readback.mjs";
      assert.deepEqual(checked.jobs.verify, expected);
      delete checked.jobs.verify.permissions;
      delete checked.jobs.verify.steps[2].env;
      assert.equal(
        job.if,
        "github.repository_id == '1493706001' && github.ref == 'refs/heads/main' && github.run_attempt == '1' && github.event.issue.pull_request && (github.event.action == 'edited' || github.event.action == 'deleted' || (github.event.action == 'created' && vars.CLA_COLLECTION_ENABLED == 'true' && startsWith(github.event.comment.body, 'I agree to the kubecmdr CLA (SHA-256 ')))",
      );
      assert.equal(job.environment, "cla-intake");
      assert.equal(job["runs-on"], "ubuntu-24.04");
      assert.deepEqual(job.permissions, {
        contents: "read",
        "pull-requests": "read",
        issues: "read",
        checks: "read",
      });
      delete job.permissions;
      assert.equal(job.steps.length, 3);
      assert.match(job.steps[0].uses, /^actions\/checkout@/);
      assert.deepEqual(job.steps[0].with, {
        ref: "${{ github.sha }}",
        "persist-credentials": false,
      });
      assert.match(job.steps[1].uses, /^actions\/setup-node@/);
      assert.deepEqual(job.steps[2], {
        run: "node governance/cla-intake.mjs",
        env: {
          GH_TOKEN: "${{ github.token }}",
          CLA_COLLECTION_ENABLED: "${{ vars.CLA_COLLECTION_ENABLED }}",
          R2_ACCOUNT_ID: "${{ secrets.CLA_R2_ACCOUNT_ID }}",
          R2_ACCESS_KEY_ID: "${{ secrets.CLA_R2_ACCESS_KEY_ID }}",
          R2_SECRET_ACCESS_KEY: "${{ secrets.CLA_R2_SECRET_ACCESS_KEY }}",
        },
      });
      delete job.steps[2].env;
    }
    if (
      [
        "cla-signing.yml",
        "cla-access.yml",
        "cla-merge-access.yml",
        "cla-window.yml",
        "cla-recovery.yml",
      ].includes(filename)
    ) {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.deepEqual(Object.keys(checked.jobs), ["verify"]);
      const job = checked.jobs.verify;
      assert.equal(
        job.environment,
        filename === "cla-merge-access.yml" ? "cla-merge" : "cla-reader",
      );
      assert.equal(job["runs-on"], "ubuntu-24.04");
      assert.equal(
        job.if,
        "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
      );
      if (filename === "cla-recovery.yml") {
        assert.equal(job.steps.length, 7);
        const windowStep = {
          run: "node governance/cla-recovery-probe.mjs window",
          env: {
            CLA_WINDOW_IDS: "${{ secrets.CLA_WINDOW_IDS }}",
            CLA_WINDOW_APP_KEY: "${{ secrets.CLA_WINDOW_APP_KEY }}",
          },
        };
        assert.deepEqual(job.steps.slice(3, 6), [
          windowStep,
          {
            run: "node governance/cla-recovery-probe.mjs custodian",
            env: {
              CLA_APPROVAL_APP_KEY: "${{ secrets.CLA_APPROVAL_APP_KEY }}",
              CLA_APPROVAL_IDS: "${{ secrets.CLA_APPROVAL_IDS }}",
            },
          },
          windowStep,
        ]);
        job.steps.splice(4, 2);
      }
      assert.equal(job.steps.length, 5);
      assert.deepEqual(job.steps[0].with, {
        ref: "${{ github.sha }}",
        "persist-credentials": false,
      });
      for (const index of [2, 4])
        assert.deepEqual(job.steps[index], {
          run: 'test "$(gh api repos/dadasco/kubecmdr/commits/main --jq .sha)" = "$GITHUB_SHA"',
          env: { GH_TOKEN: "${{ github.token }}" },
        });
      assert.deepEqual(
        job.steps[3],
        ["cla-window.yml", "cla-recovery.yml"].includes(filename)
          ? {
              run:
                filename === "cla-window.yml"
                  ? "node governance/cla-window-probe.mjs"
                  : "node governance/cla-recovery-probe.mjs window",
              env: {
                CLA_WINDOW_IDS: "${{ secrets.CLA_WINDOW_IDS }}",
                CLA_WINDOW_APP_KEY: "${{ secrets.CLA_WINDOW_APP_KEY }}",
              },
            }
          : filename === "cla-merge-access.yml"
            ? {
                run: "node governance/cla-merge-access.mjs",
                env: { CLA_MERGE_APP_KEY: "${{ secrets.CLA_MERGE_APP_KEY }}" },
              }
            : filename === "cla-access.yml"
              ? {
                  run: "node governance/cla-access.mjs",
                  env: {
                    CLA_APPROVAL_APP_KEY: "${{ secrets.CLA_APPROVAL_APP_KEY }}",
                    CLA_APPROVAL_IDS: "${{ secrets.CLA_APPROVAL_IDS }}",
                  },
                }
              : {
                  run: "node governance/cla-signing.mjs",
                  env: {
                    CLA_COVERAGE_SIGNING_KEY:
                      "${{ secrets.CLA_COVERAGE_SIGNING_KEY }}",
                  },
                },
      );
      delete job.steps[3].env;
    }
    if (filename === "cla-initialize.yml") {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.equal(checked.concurrency, "cla-initialize");
      assert.deepEqual(Object.keys(checked.jobs), [
        "preflight",
        "initialize",
        "verify",
      ]);
      const { preflight, initialize, verify } = checked.jobs;
      assert.equal(preflight.needs, undefined);
      assert.deepEqual(preflight.outputs, {
        comparison: "${{ steps.probe.outputs.comparison }}",
      });
      assert.equal(initialize.needs, "preflight");
      assert.deepEqual(verify.needs, ["preflight", "initialize"]);
      const window = {
        run: "node governance/cla-recovery-probe.mjs window",
        env: {
          CLA_WINDOW_APP_KEY: "${{ secrets.CLA_WINDOW_APP_KEY }}",
          CLA_WINDOW_IDS: "${{ secrets.CLA_WINDOW_IDS }}",
        },
      };
      const main = {
        run: 'test "$(gh api repos/dadasco/kubecmdr/commits/main --jq .sha)" = "$GITHUB_SHA"',
        env: { GH_TOKEN: "${{ github.token }}" },
      };
      for (const [name, job] of Object.entries(checked.jobs)) {
        const reader = name !== "initialize";
        assert.equal(job.environment, reader ? "cla-reader" : "cla-intake");
        assert.equal(
          job.if,
          "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
        );
        assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
        assert.equal(job.steps[1].with["package-manager-cache"], false);
        const guard = reader ? [window] : [];
        assert.deepEqual(job.steps.slice(2), [
          main,
          ...guard,
          {
            id: "probe",
            run: "node governance/cla-initialize.mjs",
            env: {
              ...(name === "preflight"
                ? {}
                : { EXPECTED: "${{ needs.preflight.outputs.comparison }}" }),
              R2_ACCOUNT_ID: "${{ secrets.CLA_R2_ACCOUNT_ID }}",
              R2_ACCESS_KEY_ID: "${{ secrets.CLA_R2_ACCESS_KEY_ID }}",
              R2_SECRET_ACCESS_KEY: "${{ secrets.CLA_R2_SECRET_ACCESS_KEY }}",
            },
          },
          ...guard,
          main,
        ]);
        for (const step of job.steps.slice(2)) delete step.env;
      }
    }
    if (filename === "cla-handoff-check.yml") {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.deepEqual(Object.keys(checked.jobs), ["intake", "merge"]);
      assert.deepEqual(checked.jobs.intake.outputs, {
        comparison: "${{ steps.probe.outputs.comparison }}",
      });
      assert.equal(checked.jobs.merge.needs, "intake");
      for (const [role, job] of Object.entries(checked.jobs)) {
        assert.equal(job.environment, "cla-" + role);
        assert.equal(
          job.if,
          "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
        );
        assert.equal(job.steps.length, 4);
        assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
        assert.deepEqual(job.steps[2], {
          run: 'test "$(gh api repos/dadasco/kubecmdr/commits/main --jq .sha)" = "$GITHUB_SHA"',
          env: { GH_TOKEN: "${{ github.token }}" },
        });
        assert.deepEqual(job.steps[3], {
          id: "probe",
          run: "node governance/cla-handoff-check.mjs",
          env: {
            CLA_HANDOFF_KEY: "${{ secrets.CLA_HANDOFF_KEY }}",
            ...(role === "merge"
              ? { EXPECTED: "${{ needs.intake.outputs.comparison }}" }
              : {}),
            R2_ACCOUNT_ID: "${{ secrets.CLA_R2_ACCOUNT_ID }}",
          },
        });
        delete job.steps[3].env;
      }
    }
    if (filename === "cla-credentials.yml") {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.deepEqual(Object.keys(checked.jobs), ["intake", "reader"]);
      assert.deepEqual(checked.jobs.intake.outputs, {
        comparison: "${{ steps.probe.outputs.comparison }}",
      });
      assert.equal(checked.jobs.reader.needs, "intake");
      for (const [role, job] of Object.entries(checked.jobs)) {
        assert.equal(job.environment, "cla-" + role);
        assert.equal(
          job.if,
          "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
        );
        assert.equal(job.steps.length, 4);
        assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
        assert.deepEqual(job.steps[2], {
          run: 'test "$(gh api repos/dadasco/kubecmdr/commits/main --jq .sha)" = "$GITHUB_SHA"',
          env: { GH_TOKEN: "${{ github.token }}" },
        });
        assert.deepEqual(job.steps[3], {
          id: "probe",
          run: "node governance/cla-credentials.mjs",
          env: {
            ROLE: role,
            ...(role === "reader"
              ? { EXPECTED: "${{ needs.intake.outputs.comparison }}" }
              : {}),
            R2_ACCOUNT_ID: "${{ secrets.CLA_R2_ACCOUNT_ID }}",
            R2_ACCESS_KEY_ID: "${{ secrets.CLA_R2_ACCESS_KEY_ID }}",
            R2_SECRET_ACCESS_KEY: "${{ secrets.CLA_R2_SECRET_ACCESS_KEY }}",
          },
        });
        delete job.steps[3].env;
      }
    }
    if (filename === "cla-relay-test.yml") {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.deepEqual(Object.keys(checked.jobs), [
        "reader",
        "intake",
        "merge",
      ]);
      const original = workflows.find(
        ([file]) => file === "cla-rehearsal.yml",
      )[1].jobs.storage;
      for (const role of ["reader", "intake", "merge"]) {
        const expected = structuredClone(original);
        expected.permissions = { "id-token": "write", contents: "read" };
        expected.steps[3].run = "node governance/cla-relay-test.mjs " + role;
        delete expected.steps[3].env.CLA_LAB_HANDOFF;
        const secrets = expected.steps[3].env;
        if (role !== "reader")
          secrets.CLA_HANDOFF_KEY = "${{ secrets.CLA_LAB_HANDOFF_KEY }}";
        if (role === "merge") {
          delete secrets.R2_ACCESS_KEY_ID;
          delete secrets.R2_SECRET_ACCESS_KEY;
        }
        expected.steps.push(expected.steps[2]);
        const actual = checked.jobs[role];
        assert.deepEqual(actual, expected);
        delete actual.permissions;
        delete actual.steps[3].env;
      }
    }
    if (filename === "cla-rehearsal.yml") {
      assert.deepEqual(checked.on, { workflow_dispatch: null });
      assert.deepEqual(Object.keys(checked.jobs), ["storage"]);
      const job = checked.jobs.storage;
      assert.equal(
        job.if,
        "github.repository_id == '1493706001' && github.actor_id == '152498' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
      );
      assert.equal(job.environment, "cla-rehearsal");
      assert.equal(job["runs-on"], "ubuntu-24.04");
      assert.equal(job.steps.length, 4);
      assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
      assert.deepEqual(job.steps[3], {
        run: "node governance/cla-rehearsal.mjs",
        env: {
          CLA_REHEARSAL_BUCKET: "kubecmdr-cla-rehearsal",
          R2_ACCOUNT_ID: "${{ secrets.CLA_TEST_ACCOUNT_ID }}",
          R2_ACCESS_KEY_ID: "${{ secrets.CLA_TEST_ACCESS_KEY_ID }}",
          R2_SECRET_ACCESS_KEY: "${{ secrets.CLA_TEST_SECRET_ACCESS_KEY }}",
          CLA_LAB_HANDOFF: "${{ secrets.CLA_LAB_HANDOFF }}",
        },
      });
      delete job.steps[3].env;
    }
    if (filename === "openai-policy.yml") checkPolicy(checked);
    if (filename === "openai-signal.yml") {
      assert.deepEqual(checked.on.issue_comment.types, [
        "created",
        "edited",
        "deleted",
      ]);
      // Any comment edit or deletion can conceal an earlier command.
      assert.equal(
        checked.jobs.notify.if,
        "(github.event_name != 'issue_comment' || (github.event.issue.pull_request && vars.NATIVE_REVIEW_ENABLED == 'true')) && github.repository_id == '1493706001' && github.run_attempt == '1' && vars.OPENAI_REVIEW_ENABLED == 'true'",
      );
      assert.deepEqual(checked.jobs.notify.steps, [
        {
          run: 'echo "Review changed. The default branch policy reads GitHub directly."',
        },
      ]);
      assert.deepEqual(checked.on.pull_request_review.types, [
        "submitted",
        "dismissed",
        "edited",
      ]);
    }
    if (filename === "prepare-release.yml") {
      assert.deepEqual(Object.keys(checked.on), ["workflow_dispatch"]);
      const job = checked.jobs.prepare;
      assert.equal(
        job.if,
        "github.ref == 'refs/heads/main' && inputs.version != ''",
      );
      assert.deepEqual(job.permissions, {
        contents: "write",
      });
      const pr = job.steps.at(-1);
      assert.equal(pr.env.GH_TOKEN, "${{ secrets.RELEASE_PR_TOKEN }}");
      delete pr.env.GH_TOKEN;
      delete job.permissions;
    }
    if (filename === "macos-dmg.yml") {
      assert.deepEqual(checked.on, {
        workflow_dispatch: null,
        workflow_call: null,
      });
      const { eligibility, dmg: job } = checked.jobs;
      assert.deepEqual(Object.keys(checked.jobs).sort(), [
        "dmg",
        "eligibility",
      ]);
      assert.equal(eligibility.environment, undefined);
      assert.equal(eligibility["continue-on-error"], undefined);
      assert.equal(
        eligibility.steps.at(-1).run,
        "node scripts/restrictions.mjs --check-macos",
      );
      assert.equal(eligibility.steps.at(-1).if, undefined);
      assert.equal(eligibility.steps.at(-1)["continue-on-error"], undefined);
      assert.equal(job.needs, "eligibility");
      assert.equal(job.environment, "macos-release");
      assert.equal(job.if, undefined);
      assert.equal(
        eligibility.if,
        "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v'))",
      );
      const installer = job.steps.find(
        (step) => step.name === "Build and inspect installer",
      );
      assert.match(
        installer.run,
        /^ *npm run build:dmg -- --runner "\$runner"$/m,
      );
      assert.deepEqual(installer.env, {
        KUBECMDR_DESKTOP_OAUTH_JSON:
          "${{ secrets.MACOS_RELEASE_DESKTOP_OAUTH_JSON }}",
      });
      delete installer.env;
    }
    if (filename === "windows-exe.yml") {
      assert.deepEqual(Object.keys(checked.on).sort(), [
        "workflow_call",
        "workflow_dispatch",
      ]);
      assert.equal(checked.on.workflow_call.inputs.versioned.type, "boolean");
      assert.deepEqual(checked.on.workflow_call.secrets, {
        WINDOWS_RELEASE_DESKTOP_OAUTH_JSON: { required: true },
      });
      delete checked.on.workflow_call.secrets;
      assert.equal(checked.on.workflow_dispatch.inputs.versioned, undefined);
      assert.deepEqual(Object.keys(checked.jobs).sort(), [
        "preview",
        "windows",
      ]);
      const job = checked.jobs.windows;
      assert.equal(
        job.if,
        "github.ref_type == 'tag' && startsWith(github.ref, 'refs/tags/v') && inputs.versioned",
      );
      assert.deepEqual(job.permissions, {
        contents: "read",
        "id-token": "write",
      });
      assert.equal(job.environment, "windows-signing");
      assert.equal(job.env.ARTIFACT_KIND, "signed");
      assert.ok(job.steps.some((s) => s.run?.endsWith(" -RequireSignature")));
      assert.doesNotMatch(
        JSON.stringify(job),
        /self_sign|build-windows-preview/,
      );
      const login = job.steps.filter((s) => s.uses?.startsWith("azure/login@"));
      assert.equal(login.length, 1);
      assert.equal(login[0].if, "github.ref_type == 'tag'");
      const signed = job.steps.find(
        (s) => s.run === "./scripts/build-signed-windows.ps1",
      );
      assert.deepEqual(signed.env, {
        KUBECMDR_DESKTOP_OAUTH_JSON:
          "${{ secrets.WINDOWS_RELEASE_DESKTOP_OAUTH_JSON }}",
      });
      delete signed.env;
      const script = readFileSync("scripts/build-signed-windows.ps1", "utf8");
      assert.match(
        script,
        /check-desktop-oauth\.mjs[\s\S]*npm run tauri build/,
      );
      assert.equal(signed.if, "github.ref_type == 'tag'");
      assert.ok(job.steps.indexOf(login[0]) < job.steps.indexOf(signed));
      assert.match(
        script,
        /tauri build -- --runner "\$temp\/audit-runner\.cmd"/,
      );
      delete job.permissions;
    }
    if (filename === "versioned.yml") {
      assert.deepEqual(checked.on, {
        push: { tags: ["v*"] },
        workflow_dispatch: null,
      });
      const { macos, windows, hosted } = checked.jobs;
      assert.equal(macos.secrets, undefined);
      assert.deepEqual(windows.permissions, {
        contents: "read",
        "id-token": "write",
      });
      delete windows.permissions;
      assert.equal(windows.uses, "./.github/workflows/windows-exe.yml");
      assert.equal(windows.with.versioned, true);
      assert.deepEqual(windows.secrets, {
        WINDOWS_RELEASE_DESKTOP_OAUTH_JSON:
          "${{ secrets.WINDOWS_RELEASE_DESKTOP_OAUTH_JSON }}",
      });
      delete windows.secrets;
      assert.equal(macos.uses, "./.github/workflows/macos-dmg.yml");
      assert.equal(hosted.uses, "./.github/workflows/dependencies.yml");
    }
    assert.doesNotMatch(JSON.stringify(checked), /\bsecrets\b/i);
    for (const job of Object.values(checked.jobs)) {
      assert.equal(job.permissions, undefined);
      if (job.uses) {
        assert.equal(filename, "versioned.yml");
        assert.match(job.uses, /^\.\/\.github\/workflows\/[a-z-]+\.yml$/);
        continue;
      }
      assert.match(job["runs-on"], /^(ubuntu-24\.04|macos-15|windows-2022)$/);
      for (const step of job.steps) {
        if (!step.uses) continue;
        assert.match(step.uses, /@[a-f0-9]{40}$/);
        if (step.uses.startsWith("actions/checkout@"))
          assert.equal(step.with["persist-credentials"], false);
      }
    }
  });
  if (filename === "dependencies.yml") {
    assert.deepEqual(workflow.on, { workflow_call: null });
    jobs.set("dependencies", workflow.jobs.dependencies);
  } else if (filename === "parity.yml") {
    test("native parity runs only on same-repository maintainer PRs", () => {
      assert.deepEqual(workflow.on, { pull_request: null });
      assert.deepEqual(Object.keys(workflow.jobs).sort(), [
        "parity-macos",
        "parity-windows",
      ]);
      for (const job of Object.values(workflow.jobs)) {
        assert.equal(
          job.if,
          "github.event.pull_request.head.repo.id == github.repository_id && github.event.pull_request.user.id == 152498",
        );
        assert.equal(job.needs, undefined);
        assert.ok(!job["continue-on-error"]);
        assert.doesNotMatch(
          JSON.stringify(job),
          /self-hosted|secrets\.|environment|docker build/,
        );
      }
    });
  } else if (Object.hasOwn(workflow.on, "pull_request")) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      jobs.set(job.name ?? id, job);
    }
    test(workflow.name + " only builds external PRs", () => {
      assert.equal(workflow.on.pull_request, null);
      for (const job of Object.values(workflow.jobs)) {
        assert.equal(
          job.if,
          "github.event.pull_request.head.repo.id != github.repository_id || github.event.pull_request.user.id != 152498",
        );
        assert.equal(job.needs, undefined);
        assert.ok(!job["continue-on-error"]);
      }
    });
  } else if (filename === "prepare-release.yml") {
    test("manual preparation creates a fresh ref before committing and opens only a draft", () => {
      const { tags, prepare } = workflow.jobs;
      assert.equal(
        workflow.on.workflow_dispatch.inputs.version.required,
        false,
      );
      assert.match(tags.steps[0].run, /gh api --paginate/);
      assert.equal(prepare.needs, "tags");
      const [branch, pr] = prepare.steps.slice(-2);
      assert.equal(branch.env.GH_TOKEN, "${{ github.token }}");
      assert.match(branch.run, /git\/refs[\s\S]*gh api graphql/);
      assert.match(branch.run, /refs\/heads\/\$branch/);
      assert.match(branch.run, /sha="\$GITHUB_SHA"/);
      assert.match(pr.run, /\/pulls/);
      assert.match(pr.run, /base=main/);
      assert.match(pr.run, /draft=true/);
      assert.match(pr.run, /head="\$branch"/);
      assert.match(pr.run, /compare\/main\.\.\./);
      assert.doesNotMatch(
        JSON.stringify(workflow),
        /git push|gh pr merge|gh release|git\/tags|updateRef|mergePullRequest|approvePullRequest/,
      );
    });
  } else if (
    [
      "cla.yml",
      "cla-maintainer.yml",
      "cla-coordinate.yml",
      "cla-withdraw.yml",
      "cla-pilot.yml",
      "cla-approval.yml",
      "cla-external.yml",
      "cla-rehearsal.yml",
      "cla-relay-test.yml",
      "cla-handoff-check.yml",
      "cla-credentials.yml",
      "cla-initialize.yml",
      "cla-signing.yml",
      "cla-access.yml",
      "cla-merge-access.yml",
      "cla-window.yml",
      "cla-recovery.yml",
    ].includes(filename)
  ) {
    test(workflow.name + " does not upload artifacts", () => {
      assert.doesNotMatch(JSON.stringify(workflow), /upload-artifact/);
    });
  } else if (filename !== "versioned.yml" && !filename.startsWith("openai-")) {
    test(
      workflow.name + " includes reviewed inventory with each download",
      () => {
        for (const [name, job] of Object.entries(workflow.jobs)) {
          if (filename === "macos-dmg.yml" && name === "eligibility") {
            assert.ok(
              job.steps.every(
                (s) => !s.uses?.startsWith("actions/upload-artifact@"),
              ),
            );
            continue;
          }
          const scan = job.steps.findIndex(
            (s) =>
              s.run?.includes("scripts/supply.mjs") &&
              s.run.includes("--desktop"),
          );
          assert.ok(scan > 0);
          const uploads = job.steps.filter((s) =>
            s.uses?.startsWith("actions/upload-artifact@"),
          );
          assert.ok(uploads.length);
          for (const upload of uploads) {
            assert.ok(job.steps.indexOf(upload) > scan);
            assert.equal(upload.if, undefined);
            assert.match(upload.with.path, /target\/supply/);
          }
        }
      },
    );
  }
}

test("manual Windows previews cannot use deployment environments or signing credentials", () => {
  const workflow = workflows.find(([name]) => name === "windows-exe.yml")[1];
  const preview = workflow.jobs.preview;
  assert.ok(preview);
  assert.equal(
    preview.if,
    "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
  );
  assert.equal(preview["runs-on"], "windows-2022");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(preview.permissions, undefined);
  assert.equal(preview.environment, undefined);
  assert.equal(
    preview.env.ARTIFACT_KIND,
    "${{ inputs.self_sign && 'self-signed' || 'unsigned' }}",
  );
  assert.equal(preview.needs, undefined);
  assert.equal(workflow.env, undefined);
  assert.doesNotMatch(
    JSON.stringify(preview),
    /azure|id-token|windows-signing|windows-preview["']|signing_|signer_subject|build-signed-windows|\bvars\b|\bsecrets\b/i,
  );
  const unsigned = preview.steps.find((s) => s.run?.includes("tauri build"));
  const selfSigned = preview.steps.find((s) =>
    s.run?.includes("build-windows-preview.ps1"),
  );
  assert.equal(unsigned.if, "inputs.self_sign == false");
  assert.match(unsigned.run, /audit-runner\.cmd/);
  assert.equal(selfSigned.if, "inputs.self_sign");
  assert.equal(selfSigned.env.PREVIEW_RUNNER, "${{ runner.environment }}");
  assert.equal(
    preview.steps.find((s) => s.run?.includes("verify-windows.ps1")).if,
    "inputs.self_sign == false",
  );
});

test("DMG validates case-sensitive refs before checkout", () => {
  const [guard, checkout] = workflows.find(
    ([name]) => name === "macos-dmg.yml",
  )[1].jobs.eligibility.steps;
  assert.equal(guard.shell, "bash");
  assert.equal(guard.if, undefined);
  assert.equal(guard["continue-on-error"], undefined);
  assert.match(checkout.uses, /^actions\/checkout@/);
  for (const [event, ref, expected] of [
    ["workflow_dispatch", "refs/heads/main", 0],
    ["workflow_dispatch", "refs/heads/Main", 1],
    ["workflow_dispatch", "refs/tags/v0.2.0", 1],
    ["push", "refs/heads/main", 1],
    ["push", "refs/tags/v0.2.0", 0],
    ["push", "refs/tags/V0.2.0", 1],
  ]) {
    const result = spawnSync("bash", ["-ec", guard.run], {
      env: { GITHUB_EVENT_NAME: event, GITHUB_REF: ref },
    });
    assert.equal(result.status, expected, event + " " + ref);
  }
});

test("the public PR build has no private runner or quality job", () => {
  assert.deepEqual([...jobs.keys()].sort(), ["dependencies", "external-build"]);
  const job = jobs.get("external-build");
  assert.equal(job["runs-on"], "macos-15");
  assert.deepEqual(
    job.steps.filter((step) => step.run).map((step) => step.run),
    [
      "npm ci",
      "rustup target add wasm32-unknown-unknown",
      "node scripts/ci-tool.mjs wasm-bindgen",
      "npm run build:web",
      "cargo build --locked --tests -p kubecmdr-desktop",
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(job),
    /self-hosted|secrets\.|environment|docker build/,
  );
});

test("one complete suite gates both versioned packages before signing", () => {
  const { jobs: release } = workflows.find(([n]) => n === "versioned.yml")[1];
  for (const name of ["windows", "macos"]) {
    assert.deepEqual(release[name].needs, [
      "workspace",
      "windows-tests",
      "hosted",
    ]);
    assert.ok(!release[name]["continue-on-error"]);
  }
  assert.equal(release.windows.if, undefined);
  assert.equal(
    release.macos.if,
    "github.event_name == 'push' && needs.workspace.outputs.macos == 'true'",
  );
  assert.equal(release.workspace["runs-on"], "macos-15");
  assert.equal(release["windows-tests"]["runs-on"], "windows-2022");
  const commands = [...release.metadata.steps, ...release.workspace.steps]
    .map((s) => s.run)
    .join("\n");
  assert.ok(
    release.metadata.steps.some(
      (step) => step.run === 'test "$GITHUB_REF_TYPE" = tag',
    ),
  );
  assert.equal(release.metadata.if, undefined);
  assert.ok(!release.metadata["continue-on-error"]);
  for (const cmd of [
    "node scripts/release.mjs --tag",
    "node scripts/release-proof.mjs --tag",
    "npm run test:scripts",
    "npm run build:desktop",
    "npm test -- --run",
    "node scripts/parity.mjs --workspace",
    "node scripts/check-image.mjs --stream-only --workspace",
  ])
    assert.ok(commands.includes(cmd), cmd);
  assert.match(
    JSON.stringify(release["windows-tests"]),
    /node scripts\/parity\.mjs --windows/,
  );
  for (const id of ["workspace", "windows-tests", "hosted"]) {
    assert.equal(release[id].needs, "metadata");
    assert.equal(release[id].if, undefined);
    assert.ok(!release[id]["continue-on-error"]);
  }
  for (const [, workflow] of workflows)
    assert.doesNotMatch(
      JSON.stringify(workflow),
      /actions\/download-artifact@/,
    );
});

test("builds web assets before consumers in clean runners", () => {
  for (const [, workflow] of workflows) {
    for (const job of Object.values(workflow.jobs)) {
      let built = false;
      for (const step of job.steps ?? []) {
        for (const command of step.run?.split("\n") ?? []) {
          if (command.includes("npm run build:web")) built = true;
          if (
            /npm test|npm run typecheck|scripts\/check-image\.mjs --stream-only|cargo test --workspace|node scripts\/parity\.mjs/.test(
              command,
            )
          )
            assert.ok(
              built,
              workflow.name + " needs web assets for " + command,
            );
        }
      }
    }
  }
});

test("Docker context includes the brand SVG and nested Rust sources", () => {
  // The legacy Docker builder prunes ignored directories without a literal allowlist prefix.
  const included = readFileSync(".dockerignore", "utf8")
    .split("\n")
    .filter((line) => line.startsWith("!"))
    .map((line) => line.slice(1));
  assert.ok(included.includes("src/port-side.svg"));
  const sources = readdirSync("crates", { recursive: true })
    .map((path) => "crates/" + path.replaceAll("\\", "/"))
    .filter((path) => /^crates\/[^/]+\/src\/.*\.rs$/.test(path));
  assert.deepEqual(
    sources.filter((path) => !included.includes(posix.dirname(path) + "/*.rs")),
    [],
  );
});

test("only the base or scheduled commit supplies the trusted scanner", () => {
  const { steps, env } = jobs.get("dependencies");
  const checkouts = steps.filter((s) =>
    s.uses?.startsWith("actions/checkout@"),
  );
  assert.deepEqual(
    checkouts.map((s) => s.with.path),
    ["candidate", "trusted"],
  );
  assert.equal(
    env.TRUSTED_SHA,
    "${{ github.event_name != 'pull_request' && github.sha || github.event.pull_request.base.sha }}",
  );
  const [, base, guard] = steps;
  assert.equal(base.with.ref, "${{ env.TRUSTED_SHA }}");
  assert.equal(guard["working-directory"], "trusted");
  assert.equal(guard.if, undefined);
  assert.equal(guard["continue-on-error"], undefined);
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim();
  assert.match(head, /^[a-f0-9]{40}$/);
  for (const [sha, ok] of [
    [head, true],
    ["", false],
    ["0".repeat(40), false],
  ]) {
    const result = spawnSync("bash", ["-ec", guard.run], {
      env: { ...process.env, TRUSTED_SHA: sha },
    });
    assert.equal(result.status === 0, ok);
  }
  for (const file of [
    "scripts/supply.mjs",
    "scripts/check-image.mjs",
    "policy/dependencies.json",
  ])
    assert.ok(guard.run.includes("test -s " + file));
  const scan = steps.find(
    (step) => step.name === "Apply base policy and scanner",
  );
  assert.equal(scan["working-directory"], "candidate");
  assert.equal(
    scan.run,
    'node ../trusted/scripts/supply.mjs --policy ../trusted/policy/dependencies.json --out "$RUNNER_TEMP/supply" --hosted kubecmdr:test --evidence "$RUNNER_TEMP/compiler"',
  );
});

test("only the isolated dependency job authorizes the hosted inventory", () => {
  const steps = jobs.get("dependencies").steps;
  const build = steps.findIndex((s) =>
    s.run?.includes("docker build -t kubecmdr:test ."),
  );
  const scan = steps.findIndex((s) =>
    s.run?.includes("--hosted kubecmdr:test"),
  );
  assert.ok(build >= 0 && scan > build);
  assert.equal(steps[build]["working-directory"], "candidate");
  assert.equal(steps[scan].name, "Apply base policy and scanner");
  assert.ok(
    steps
      .slice(scan + 1)
      .some(
        (s) =>
          s.if === "always() && steps.inputs.outputs.unchanged != 'true'" &&
          s.with?.path === "${{ runner.temp }}/supply",
      ),
  );
});
test("PR work is cancelled per workflow and PR without cancelling releases", () => {
  for (const [, workflow] of workflows) {
    if (!Object.hasOwn(workflow.on, "pull_request")) {
      if (workflow.name === "Initialize suspended CLA order")
        assert.equal(workflow.concurrency, "cla-initialize");
      else if (
        !["Verify OpenAI policy", "Dependencies"].includes(workflow.name)
      )
        assert.equal(workflow.concurrency, undefined);
      continue;
    }
    assert.equal(
      workflow.concurrency.group,
      "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}",
    );
    assert.equal(
      workflow.concurrency["cancel-in-progress"],
      "${{ github.event_name == 'pull_request' }}",
    );
  }
});
test("only one hosted runtime is built and its scan precedes isolated proxy checks", () => {
  const steps = jobs.get("dependencies").steps;
  const scan = steps.findIndex(
    (s) => s.name === "Apply base policy and scanner",
  );
  const proxy = steps.findIndex(
    (s) => s.run === "node scripts/check-image.mjs --image-only kubecmdr:test",
  );
  assert.ok(proxy > scan);
  assert.equal(steps[proxy]["working-directory"], "trusted");
  const deps = workflows.find(([n]) => n === "dependencies.yml")[1];
  assert.equal(deps.on.workflow_call, null);
  assert.equal(
    steps.find((s) => s.id === "inputs").if,
    "github.event_name == 'pull_request'",
  );
});
test("macOS fails before installing tools and accessing packaging credentials", () => {
  const job = workflows.find(([n]) => n === "macos-dmg.yml")[1].jobs.dmg;
  const hold = job.steps.findIndex(
    (s) => s.run === "node scripts/restrictions.mjs --check-macos",
  );
  assert.ok(
    hold > 0 && hold < job.steps.findIndex((s) => s.run?.includes("npm ci")),
  );
  assert.equal(job.steps[hold].if, undefined);
  const result = spawnSync(
    process.execPath,
    ["scripts/restrictions.mjs", "--check-macos"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /macOS distribution blocked/);
});

test("only native test jobs cache downloads and compiler objects", () => {
  for (const [file, workflow] of workflows) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const steps = job.steps ?? [];
      const caches = steps.filter((s) => s.uses?.startsWith("actions/cache"));
      const native =
        file === "parity.yml" ||
        (file === "versioned.yml" &&
          ["workspace", "windows-tests"].includes(name));
      if (!native) {
        assert.equal(caches.length, 0);
        assert.doesNotMatch(JSON.stringify(job), /RUSTC_WRAPPER|SCCACHE_DIR/);
        continue;
      }
      assert.equal(caches.length, 1);
      const cache = caches[0];
      if (file === "parity.yml")
        assert.equal(
          cache.if,
          "github.head_ref && !startsWith(github.head_ref, 'cla-integration/')",
        );
      assert.deepEqual(cache.with.path.trim().split("\n"), [
        "${{ runner.temp }}/npm-downloads/_cacache",
        "~/.cargo/registry/cache",
        "${{ runner.temp }}/rust-objects",
      ]);
      assert.equal(cache.with["restore-keys"], undefined);
      for (const field of [
        "github.job",
        "runner.os",
        "runner.arch",
        "steps.rust.outputs.version",
        "Cargo.lock",
        "package-lock.json",
        "scripts/ci-tool.mjs",
      ])
        assert.ok(cache.with.key.includes(field));
      const install = steps.find((s) => s.run === "npm ci");
      assert.ok(steps.indexOf(cache) < steps.indexOf(install));
      assert.equal(
        install.env.npm_config_cache,
        "${{ runner.temp }}/npm-downloads",
      );
      for (const step of steps.filter((s) =>
        /scripts\/(parity|check-image)\.mjs/.test(s.run),
      )) {
        assert.equal(step.env.RUSTC_WRAPPER, "sccache");
        assert.equal(step.env.SCCACHE_DIR, "${{ runner.temp }}/rust-objects");
      }
    }
  }
});
