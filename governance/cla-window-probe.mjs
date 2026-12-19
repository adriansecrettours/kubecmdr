import { probeWindow } from "./cla-access.mjs";
if (import.meta.main) {
  try {
    await probeWindow(process.env);
    console.log(
      "Suspended CLA window verified and installation token revoked.",
    );
  } catch {
    console.error("CLA window verification failed.");
    process.exitCode = 1;
  }
}
