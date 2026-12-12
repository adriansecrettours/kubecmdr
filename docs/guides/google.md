# Google Sign-In on this Mac

1. Choose a Google Cloud project for your application. Enable the Cloud Resource Manager and Kubernetes Engine APIs where you will use them.
2. Configure OAuth consent with an application name, contact address and audience. For an external app in testing, add each intended Google account as a test user. Request only `openid`, `https://www.googleapis.com/auth/userinfo.email`, `https://www.googleapis.com/auth/cloud-platform.read-only`, `https://www.googleapis.com/auth/container.read-only` and `https://www.googleapis.com/auth/monitoring.read`.
3. Register a [Desktop app OAuth client](https://developers.google.com/identity/protocols/oauth2/native-app). Download its JSON file containing the `installed` client configuration. Keep it outside source control. Desktop clients are public clients.
4. Import that file using the Mac file picker or supply its path at local server startup. Keep the file in place. Each local profile stores its own reference. Missing setup leaves ADC and kubeconfig available.
5. Start Google Sign-In and choose your account in the system browser. For local web, keep kubecmdr open in its original tab. Grant offline access to allow renewal. Return to kubecmdr after the browser reaches the short-lived callback on `127.0.0.1`. Restart sign-in if five minutes elapse.

kubecmdr checks the Google subject through UserInfo and stores the refresh token in the profile's macOS Keychain service. It uses email for display. Access tokens stay in host memory.

## Access requirements

| Operation | IAM permission |
| --- | --- |
| Search projects | `resourcemanager.projects.get` |
| List clusters | `container.clusters.list` |
| Read cluster details | `container.clusters.get` |
| Use a DNS endpoint | `container.clusters.connect` |
| Read one hour of GKE history | `monitoring.timeSeries.list` |

If discovery is denied, try a known project ID or cluster location and name. Private endpoints require a network route. Kubernetes workload and log reads also depend on effective IAM and RBAC permissions. OAuth scopes alone do not ensure read-only access. If a scope proves insufficient, record the failed operation for review before changing consent.

## Cloud Monitoring history

Enable the Cloud Monitoring API in the consuming project and check that GKE exports system metrics. The signed-in account needs [time series read access](https://docs.cloud.google.com/monitoring/access-control) on the cluster project. Pod history also needs permission to get that core Pod. Cloud graphs work independently of the Kubernetes Metrics API.

If Google reports insufficient scope, sign in again to grant [Monitoring read access](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list). Existing ADC credentials that already include a supported scope need no change. If access is unavailable, choose **Live** to use Kubernetes readings.

## Existing local Application Default Credentials

Check the displayed file path before connecting. A file you select takes priority over `GOOGLE_APPLICATION_CREDENTIALS`. When neither is set, kubecmdr uses `~/.config/gcloud/application_default_credentials.json`. Finder may omit shell variables. An invalid selection stops the connection.

Use an `authorized_user` file. kubecmdr reads it without modifying it and uses Google's fixed token and UserInfo endpoints. The quota project applies only to eligible Google Cloud requests. If verification fails, retry or use Google Sign-In. If the file now identifies someone else, restore the original source or add the new account separately.
