import assert from "node:assert/strict";

export function checkPolicy(checked) {
  const job = checked.jobs.verify;
  assert.deepEqual(Object.keys(checked.jobs), ["verify"]);
  assert.equal(checked.on.workflow_dispatch, null);
  assert.equal(job.outputs, undefined);
  assert.deepEqual(job.steps[3].env, {
    CLA_COLLECTION_ENABLED: "${{ vars.CLA_COLLECTION_ENABLED }}",
    CLA_INTEGRATION_REVIEW: "${{ vars.CLA_INTEGRATION_REVIEW }}",
    NATIVE_REVIEW_ENABLED: "${{ vars.NATIVE_REVIEW_ENABLED }}",
    POLICY_ENABLED: "${{ vars.OPENAI_REVIEW_ENABLED }}",
    POLICY_INSTALLATION_ID: "${{ vars.POLICY_INSTALLATION_ID }}",
    POLICY_PRIVATE_KEY: "${{ secrets.POLICY_PRIVATE_KEY }}",
  });
  assert.equal(job.environment, "openai-policy");
  assert.equal(
    job.if,
    "github.repository_id == '1493706001' && github.ref == 'refs/heads/main' && github.run_attempt == '1' && vars.OPENAI_REVIEW_ENABLED == 'true'",
  );
  assert.deepEqual(Object.keys(checked.on).sort(), [
    "push",
    "schedule",
    "workflow_dispatch",
    "workflow_run",
  ]);
  assert.deepEqual(checked.on.workflow_run, {
    workflows: [
      "Quality",
      "Dependencies",
      "OpenAI review event",
      "Native parity",
    ],
    types: ["completed"],
  });
  assert.deepEqual(checked.on.push.branches, ["main"]);
  assert.deepEqual(checked.concurrency, {
    group: "kubecmdr-policy",
    "cancel-in-progress": false,
  });
  assert.equal(job.steps.length, 4);
  assert.match(job.steps[0].uses, /^actions\/checkout@/);
  assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
  assert.match(job.steps[1].uses, /^actions\/setup-node@/);
  assert.equal(job.steps[1].with["package-manager-cache"], false);
  assert.equal(
    job.steps[2].run,
    "npm ci --include=dev --ignore-scripts --no-audit --no-fund",
  );
  assert.equal(job.steps[3].run, "node governance/native.mjs");
  delete job.steps[3].env.POLICY_PRIVATE_KEY;
  assert.doesNotMatch(
    JSON.stringify(checked),
    /github.event|artifacts|head_sha|github.token/,
  );
}
