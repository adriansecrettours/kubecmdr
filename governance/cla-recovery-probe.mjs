import { probeRecovery } from "./cla-access.mjs";
if (import.meta.main) {
  try {
    await probeRecovery(process.env, process.argv[2]);
    console.log("Pinned recovery check passed and scoped token revoked.");
  } catch {
    console.error(
      "Recovery verification incomplete. Keep issuance suspended and verify token revocation.",
    );
    process.exitCode = 1;
  }
}
