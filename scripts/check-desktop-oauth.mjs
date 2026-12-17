// Never print the input or JSON parser errors, which may contain the input.
let installed;
try {
  installed = JSON.parse(process.env.KUBECMDR_DESKTOP_OAUTH_JSON)?.installed;
} catch {
  // Report missing and malformed configuration the same way.
}
if (
  ![installed?.client_id, installed?.client_secret].every(
    (value) => typeof value === "string" && value.trim().length > 0,
  )
) {
  console.error(
    "Set KUBECMDR_DESKTOP_OAUTH_JSON to a Google Desktop OAuth client JSON before packaging the desktop release.",
  );
  process.exitCode = 1;
}
