import { id } from "./github.mjs";

// Read the file through the same commit whose signature is checked. Never
// follow a URL or select a repository supplied by a contributor.
const query = `query($path:String!){
 repository(owner:"dadasco",name:"kubecmdr-cla-approvals"){
  databaseId name visibility isFork isArchived isDisabled
  owner{__typename ...on Organization{databaseId}}
  defaultBranchRef{name target{__typename ...on Commit{
    oid author{user{databaseId}}
    signature{__typename state isValid signer{databaseId} ...on GpgSignature{keyId}}
    file(path:$path){mode type object{__typename ...on Blob{byteSize isTruncated isBinary text}}}
  }}}
 }
}`;
function check(value) {
  if (!value) throw Error("CLA approval unavailable");
}

// Trusted construction only. currentCommit must independently look up the
// approved tip, never derive it from the private repository or R2.
export function githubApprovals({ repositoryId, keyId, currentCommit, call }) {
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
      const result = await call("/graphql", "POST", {
        query,
        variables: { path: "v1/" + key + ".sha256" },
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
          commit.oid === pinned &&
          commit.author.user.databaseId === 152498 &&
          signature.__typename === "GpgSignature" &&
          signature.isValid === true &&
          signature.state === "VALID" &&
          signature.keyId === keyId &&
          signature.signer.databaseId === 152498,
      );
      const file = commit.file;
      check(file.mode === 33188 && file.type === "blob");
      const blob = file.object;
      check(
        blob.__typename === "Blob" &&
          blob.byteSize === 65 &&
          blob.isBinary === false &&
          blob.isTruncated === false &&
          typeof blob.text === "string" &&
          /^[a-f0-9]{64}\n$/.test(blob.text),
      );
      const digest = blob.text.slice(0, 64);
      check((await currentCommit()) === pinned);
      return digest;
    } catch {
      throw Error("CLA approval unavailable");
    }
  };
}
