import assert from "node:assert/strict";

export function checkPolicy(checked) {
  const job = checked.jobs.verify;
  assert.deepEqual(Object.keys(checked.jobs), ["verify", "codex", "publish"]);
  const { codex, publish } = checked.jobs;
  assert.equal(codex.needs, "verify");
  assert.deepEqual(codex.permissions, {});
  assert.equal(codex.environment, "codex-review");
  assert.equal(codex.steps.length, 2);
  const review = codex.steps[1];
  assert.match(review.uses, /^openai\/codex-action@/);
  assert.equal(review.with["openai-api-key"], "${{ secrets.CODEX_API_KEY }}");
  assert.equal(review.with.sandbox, "read-only");
  assert.equal(review.with["safety-strategy"], "drop-sudo");
  assert.equal(publish.needs, "codex");
  assert.equal(publish.environment, job.environment);
  assert.deepEqual(publish.steps.slice(0, 3), job.steps.slice(0, 3));
  const finish = publish.steps[3];
  assert.equal(finish.run, job.steps[3].run);
  assert.equal(
    finish.env.POLICY_PRIVATE_KEY,
    job.steps[3].env.POLICY_PRIVATE_KEY,
  );
  assert.equal(finish.env.OPENAI_API_KEY, undefined);
  assert.equal(
    finish.env.CODEX_RESULT,
    "${{ needs.codex.result == 'success' && needs.codex.outputs.verdict || '' }}",
  );
  assert.equal(
    job.steps[3].env.NATIVE_REVIEW_ENABLED,
    "${{ vars.NATIVE_REVIEW_ENABLED }}",
  );
  assert.equal(finish.env.NATIVE_REVIEW_ENABLED, undefined);
  assert.equal(job.steps[3].env.CODEX_RESULT, undefined);
  assert.equal(job.steps[3].env.CODEX_HEAD, "${{ inputs.codex_head }}");
  assert.match(codex.if, /needs.verify.outputs.payload != ''/);
  assert.match(codex.if, /vars.CODEX_REVIEW_ENABLED == 'true'/);
  assert.equal(codex.steps[0].uses, undefined);
  assert.equal(
    JSON.parse(review.with["output-schema"]).additionalProperties,
    false,
  );
  delete finish.env.POLICY_PRIVATE_KEY;
  for (const step of [codex, publish])
    assert.match(step.if, /github.run_attempt == '1'/);
  delete codex.permissions;
  delete review.with["openai-api-key"];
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
    workflows: ["Quality", "Dependencies", "OpenAI review event"],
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
  assert.equal(
    job.steps[3].env.POLICY_ENABLED,
    "${{ vars.OPENAI_REVIEW_ENABLED }}",
  );
  assert.equal(
    job.steps[3].env.POLICY_PRIVATE_KEY,
    "${{ secrets.POLICY_PRIVATE_KEY }}",
  );
  assert.equal(
    job.steps[3].env.OPENAI_API_KEY,
    "${{ secrets.OPENAI_API_KEY }}",
  );
  assert.equal(job.steps[3].env.OPENAI_MODEL, "${{ vars.OPENAI_MODEL }}");
  delete job.steps[3].env.OPENAI_API_KEY;
  delete job.steps[3].env.POLICY_PRIVATE_KEY;
  assert.doesNotMatch(
    JSON.stringify(checked),
    /github.event|artifacts|head_sha|github.token/,
  );
}
