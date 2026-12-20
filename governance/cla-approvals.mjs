import { createHash, createPublicKey, verify } from "node:crypto";
import { coveragePin } from "./cla-signing.mjs";
import { id, revision } from "./github.mjs";

// Read the file through the same commit whose signature is checked. Never
// follow a URL or select a repository supplied by a contributor.
const query = `query($path:String!){
 repository(owner:"dadasco",name:"kubecmdr-cla-approvals"){
  databaseId name visibility isFork isArchived isDisabled
  owner{__typename ...on Organization{databaseId}}
  defaultBranchRef{name target{__typename ...on Commit{
    tree{entries{name}}
    oid author{user{databaseId}}
    signature{__typename state isValid signer{databaseId} ...on GpgSignature{keyId}}
    file(path:$path){mode type object{__typename ...on Blob{byteSize isTruncated isBinary text}}}
  }}}
 }
}`;
function check(value) {
  if (!value) throw Error("CLA approval unavailable");
}

// Bind the independent decision to both the scoped lookup and the exact window.
export function approvalMessage(key, digest, windowId, deployment) {
  for (const field of [key, digest, windowId])
    check(typeof field === "string" && /^[a-f0-9]{64}$/.test(field));
  if (deployment !== undefined) {
    const { run, target } = deployment;
    check(
      typeof run === "string" && id(Number(run)) && String(Number(run)) === run,
    );
    const scope = revision(target);
    check(
      scope.repoId === 1493706001 &&
        scope.sourceRepoId === scope.repoId &&
        scope.headSha !== scope.baseSha,
    );
    return Buffer.from(
      JSON.stringify([
        "kubecmdr/cla-approval/v3",
        key,
        digest,
        windowId,
        run,
        scope,
      ]),
    );
  }
  return Buffer.from(
    JSON.stringify(["kubecmdr/cla-approval/v2", key, digest, windowId]),
  );
}

// Git holds only the custodian verification key. The detached proof travels
// privately and is valid only for the current independently verified window.
export function githubApprovals({
  repositoryId,
  keyId,
  currentCommit,
  call,
  pin,
  readProof,
  deployment,
}) {
  return async (key) => {
    try {
      check(
        id(repositoryId) &&
          repositoryId !== 1493706001 &&
          typeof keyId === "string" &&
          /^[0-9A-F]{16}$/.test(keyId),
      );
      check(typeof key === "string" && /^[a-f0-9]{64}$/.test(key));
      const pinned = await currentCommit();
      check(typeof pinned === "string" && /^[a-f0-9]{40}$/.test(pinned));
      const { publicKey, tip, signer, text } = await readCustodian(
        call,
        repositoryId,
      );
      check(tip === pinned && signer === keyId && text === pin);
      const binding = currentCommit.binding();
      const { digest, signature: proof } = await readProof(key);
      check(
        Buffer.isBuffer(proof) &&
          proof.length === 64 &&
          verify(
            null,
            approvalMessage(key, digest, binding, deployment),
            publicKey,
            proof,
          ),
      );
      check(
        (await currentCommit()) === pinned &&
          currentCommit.binding() === binding,
      );
      return digest;
    } catch {
      throw Error("CLA approval unavailable");
    }
  };
}

// The probe uses the exact same signed tree checks as the approval reader.
// Publish only a commitment to the independently verified tuple.
export async function verifyCustodianPin(call, repositoryId, expected) {
  const { tip, signer, text } = await readCustodian(call, repositoryId);
  const bytes = JSON.stringify([
    "kubecmdr/cla-custodian/v1",
    repositoryId,
    tip,
    signer,
    text,
  ]);
  check(createHash("sha256").update(bytes).digest("hex") === expected);
  return { tip, signer, text };
}
async function readCustodian(call, repositoryId) {
  check(id(repositoryId) && repositoryId !== 1493706001);
  const result = await call("/graphql", "POST", {
    query,
    variables: { path: "custodian.pub" },
  });
  check(!result.errors);
  const repo = result.data.repository;
  check(
    repo.databaseId === repositoryId &&
      repo.owner.__typename === "Organization" &&
      repo.owner.databaseId === 206176390 &&
      repo.name === "kubecmdr-cla-approvals" &&
      repo.visibility === "PRIVATE" &&
      repo.isArchived === false &&
      repo.isDisabled === false &&
      repo.isFork === false &&
      repo.defaultBranchRef.name === "main",
  );
  const commit = repo.defaultBranchRef.target;
  const signature = commit.signature;
  check(
    commit.__typename === "Commit" &&
      typeof commit.oid === "string" &&
      /^[a-f0-9]{40}$/.test(commit.oid) &&
      Array.isArray(commit.tree.entries) &&
      commit.tree.entries.length === 1 &&
      commit.tree.entries[0].name === "custodian.pub" &&
      commit.author.user.databaseId === 152498 &&
      signature.__typename === "GpgSignature" &&
      signature.isValid === true &&
      signature.state === "VALID" &&
      typeof signature.keyId === "string" &&
      /^[0-9A-F]{16}$/.test(signature.keyId) &&
      signature.signer.databaseId === 152498,
  );
  const file = commit.file;
  check(file.mode === 33188 && file.type === "blob");
  const blob = file.object;
  const pin = blob.text?.slice(0, -1);
  check(
    blob.__typename === "Blob" &&
      blob.byteSize === 61 &&
      blob.isBinary === false &&
      blob.isTruncated === false &&
      typeof pin === "string" &&
      pin !== coveragePin &&
      pin.length === 60 &&
      blob.text === pin + "\n",
  );
  const publicKey = createPublicKey({
    key: Buffer.from(pin, "base64"),
    format: "der",
    type: "spki",
  });
  check(
    publicKey.asymmetricKeyType === "ed25519" &&
      publicKey.export({ format: "der", type: "spki" }).toString("base64") ===
        pin,
  );

  return { publicKey, tip: commit.oid, signer: signature.keyId, text: pin };
}
