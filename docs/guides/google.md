# Connect to Google Kubernetes Engine

On the Mac app or in a [local browser](local-web.md), choose **Application Default Credentials (ADC)** if you already have a compatible [local ADC file](#existing-local-application-default-credentials). Check the displayed path and select **Use ADC**. Otherwise, [set up Google Sign-In](#google-sign-in-on-this-mac). On Windows, [sign in with Google](#google-sign-in-on-windows). In a [hosted browser](hosted.md), use the Google account allowed by your administrator.

1. Select the account, choose or enter the **Project ID** and click **Find clusters**.
2. Select a cluster or enter its location and name manually. Choose a reachable endpoint and click **Connect**.
3. Open **Cluster → Info** for node readiness, CPU and memory. For a single Pod, select **Pods**, open the Pod and choose **Metrics**.
4. Look for **Cloud Monitoring · 1h** above the graphs. Select **Live** to compare current Kubernetes readings. The [graph source guide](../../README.md#graph-sources) explains the units and sampling windows.

## Google Sign-In on Windows

Open **Google Sign-In → Advanced** in the installed or portable app to check which client is active.

- **Using the built-in client.** Choose **Sign in with Google**, select your account in the browser and grant access. Return to kubecmdr and choose your project.
- **Using a custom client.** Keep the imported file in place. If **Use built-in client** is available, choose it to switch future sign-ins. Saved accounts keep using their original client.

### No built-in client in this build

The v0.2.0 Windows preview and the v0.3.1 release build omit the Google client. Branch previews and local builds can also show this message. The client is included at build time, so restarting the app or switching Google accounts cannot add it.

To sign in now, choose **Advanced → Import client**, select a [Google Desktop OAuth client JSON file](#configure-a-desktop-client) and keep it in place. Choose **Sign in with Google** and complete consent in your browser. You can also connect with a trusted kubeconfig that works without Google Sign-In.

The next signed Windows release after v0.3.1 will include the client. Once available, download the installer or extract the portable ZIP. [Verify the executable](windows.md#verify-a-signed-release) before running the installer or launching the new portable `kubecmdr.exe`. Both versions share settings on the same Windows account.

## Google Sign-In on this Mac

With a configured Mac installer, no client import is required. In the Mac app, open **Google Sign-In → Sign in with Google**. Choose your account in the default browser, grant offline access and return to kubecmdr. If you cancel or the five-minute window expires, start again.

**Advanced** shows which client is active. To override it, choose **Import client** and select a Google Desktop OAuth JSON file. Keep that file in place. Choose **Use built-in client** to reset future sign-ins. Saved accounts continue to use their original client. If a custom file is unavailable, restore it at the original path or sign in again with an available client.

If the app says **No built-in client in this build**, import a custom client or [build locally](../../README.md#build-the-mac-app) with your client. Updating a GitHub Actions secret only affects future builds. It does not update an installed app.

### Configure a desktop client

These steps apply to release maintainers, custom clients and local browser setups. Development builds without a bundled client can use **Advanced → Import client**, ADC or kubeconfig.

1. Choose a Google Cloud project for your application. Enable the Cloud Resource Manager and Kubernetes Engine APIs where you will use them.
2. Configure OAuth consent with an application name, contact address and audience. For an external app in testing, add each intended Google account as a test user. Request only `openid`, `https://www.googleapis.com/auth/userinfo.email`, `https://www.googleapis.com/auth/cloud-platform.read-only`, `https://www.googleapis.com/auth/container.read-only` and `https://www.googleapis.com/auth/monitoring.read`.
3. Register a [Desktop app OAuth client](https://developers.google.com/identity/protocols/oauth2/native-app). Download its JSON file containing the `installed` client configuration. Keep it outside source control. Desktop clients are public clients.
4. For signed Windows releases, use the same Desktop client as macOS. Follow the [Windows release instructions](../releasing.md#collect-release-evidence).
5. For Mac distribution, follow the [release controls](../releasing.md#collect-release-evidence) before setting `MACOS_RELEASE_DESKTOP_OAUTH_JSON` in the protected `macos-release` environment. Use the complete Desktop JSON. For local packaging, [pass it to the build command](../../README.md#build-the-mac-app). The installer checks the JSON structure. The compiled app contains the desktop client, so never supply a web client or user token. Keep the client ID stable across releases. Test a new profile, cancellation, consent and restart before distributing.
6. For a local browser, supply the file path at server startup with `--oauth-client FILE` and keep the file in place.
7. Start Google Sign-In and choose your account in the system browser. For local web, keep kubecmdr open in its original tab. Grant offline access to allow renewal. Return to kubecmdr after the browser reaches the short-lived callback on `127.0.0.1`. Restart sign-in if five minutes elapse.

kubecmdr checks the Google subject through UserInfo and stores the refresh token in macOS Keychain or Windows Credential Manager. It uses email for display. Access tokens stay in host memory.

## Access requirements

| Operation | IAM permission |
| --- | --- |
| Search projects | `resourcemanager.projects.get` |
| List clusters | `container.clusters.list` |
| Read cluster details | `container.clusters.get` |
| Use a DNS endpoint | `container.clusters.connect` |
| Read one hour of GKE history | `monitoring.timeSeries.list` |

If discovery is denied, try a known project ID or cluster location and name. Private endpoints require a network route. Kubernetes workload and log reads also depend on effective IAM and RBAC permissions. A successful cluster connection can still have limited access to metrics.

YAML editing uses the current Google identity and existing OAuth grant. The Kubernetes API must authorize the identity to `get` and `patch` the selected object. For APIs that require routing verification, server previews also need `get` on that APIService. If this lookup returns HTTP 403, eligible namespaced resources support local review with explicit confirmation. Hosted instances require operator opt-in. See the [YAML editing guide](yaml-editing.md).

## Cloud Monitoring history

Enable the Cloud Monitoring API in the consuming project and check that GKE exports system metrics. The signed-in account needs [time series read access](https://docs.cloud.google.com/monitoring/access-control) on the cluster project. Pod history also needs permission to get that core Pod. Cloud graphs work independently of the Kubernetes Metrics API.

If Google reports insufficient scope, sign in again to grant [Monitoring read access](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list). Existing ADC credentials that already include a supported scope need no change. If access is unavailable, choose **Live** to use Kubernetes readings.

## Troubleshoot GKE graphs

| What you see | What to check |
| --- | --- |
| No **Cloud Monitoring · 1h** button | Check how you opened the cluster. Kubeconfig connections use only Live. Open the cluster through Google Sign-In or ADC to request history. |
| **No history yet** | Confirm GKE exports system metrics. For a new Pod, wait for a full minute of data after creation and for Google to publish it. |
| **Partial history** | At least one requested series has no usable samples. Available series are still shown. Check **Last sample** on each graph and retry with **Refresh**. |
| **Showing live readings** with an access error | Check the Cloud Monitoring API, the account’s `monitoring.timeSeries.list` permission and the sign-in scope. For Pod history also check `get` on the selected core Pod. After correcting access, click **Refresh**. |
| History works but the live table is empty | Check the Kubernetes Metrics API and [Kubernetes read permissions](../../README.md#cluster-metrics). Reconnect if the API was enabled after the connection opened. |

## Existing local Application Default Credentials

Check the displayed file path before connecting. A file you select takes priority over `GOOGLE_APPLICATION_CREDENTIALS`. When neither is set, kubecmdr uses `~/.config/gcloud/application_default_credentials.json`. Finder may omit shell variables. An invalid selection stops the connection.

Use an `authorized_user` file. kubecmdr reads it without modifying it and uses Google's fixed token and UserInfo endpoints. The quota project applies only to eligible Google Cloud requests. If verification fails, retry or use Google Sign-In. If the file now identifies someone else, restore the original source or add the new account separately.
