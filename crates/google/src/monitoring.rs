use crate::{
    policy::{denied, label},
    GoogleProvider,
};
use async_trait::async_trait;
use chrono::{DateTime, SecondsFormat, Utc};
use kubecmdr_core::*;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, time::SystemTime};
use url::Url;

/// Bound only after the account, GKE selection and endpoint have been checked.
pub(crate) struct Monitoring {
    pub provider: GoogleProvider,
    pub project: String,
    pub location: String,
    pub cluster: String,
}

#[derive(Clone, Copy)]
enum Metric {
    Cpu,
    Memory,
    Ready,
}

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;

fn invalid() -> AppError {
    AppError::new(
        "invalid_history",
        "monitoring",
        "Cloud Monitoring returned incomplete or invalid data.",
        true,
    )
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Page {
    time_series: Vec<Series>,
    next_page_token: String,
    execution_errors: Vec<Value>,
    partial: bool,
}
#[derive(Deserialize)]
struct Series {
    points: Vec<Point>,
}
#[derive(Deserialize)]
struct Point {
    interval: Interval,
    value: Sample,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Interval {
    start_time: Option<String>,
    end_time: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Sample {
    DoubleValue(f64),
    Int64Value(String),
}

enum Reading {
    Cpu(f64),
    Memory(f64),
    Ready(u32),
}

impl Metric {
    // Validate the entire reduction before merging any of its buckets.
    fn parse(self, body: Value, end: i64) -> KResult<BTreeMap<i64, Reading>> {
        let page: Page = serde_json::from_value(body).map_err(|_| invalid())?;
        if !page.next_page_token.is_empty()
            || !page.execution_errors.is_empty()
            || page.partial
            || page.time_series.len() > 1
        {
            return Err(invalid());
        }
        let mut values = BTreeMap::new();
        if let Some(series) = page.time_series.into_iter().next() {
            if series.points.len() > 60 {
                return Err(invalid());
            }
            for point in series.points {
                let time = DateTime::parse_from_rfc3339(&point.interval.end_time)
                    .map_err(|_| invalid())?;
                if let Some(start) = point.interval.start_time {
                    let start = DateTime::parse_from_rfc3339(&start).map_err(|_| invalid())?;
                    if start > time || time - start > chrono::Duration::minutes(1) {
                        return Err(invalid());
                    }
                }
                let timestamp = time.timestamp_millis();
                if time.timestamp_subsec_nanos() != 0
                    || timestamp % MINUTE != 0
                    || timestamp <= end - HOUR
                    || timestamp > end
                {
                    return Err(invalid());
                }
                let value = match (self, point.value) {
                    (Self::Cpu, Sample::DoubleValue(v)) if v.is_finite() && v >= 0.0 => {
                        Reading::Cpu(v)
                    }
                    (Self::Memory, Sample::DoubleValue(v)) if v.is_finite() && v >= 0.0 => {
                        Reading::Memory(v / 1_073_741_824.0)
                    }
                    (Self::Ready, Sample::Int64Value(s))
                        if s.bytes().all(|b| b.is_ascii_digit()) =>
                    {
                        Reading::Ready(s.parse().map_err(|_| invalid())?)
                    }
                    _ => return Err(invalid()),
                };
                if values.insert(timestamp, value).is_some() {
                    return Err(invalid());
                }
            }
        }
        Ok(values)
    }
}

impl Monitoring {
    async fn read(
        &self,
        metric: Metric,
        pod: Option<&HistoryPod>,
        end: i64,
    ) -> KResult<BTreeMap<i64, Reading>> {
        let (name, aligner, reducer) = match metric {
            Metric::Cpu => ("cpu/core_usage_time", "ALIGN_RATE", "REDUCE_SUM"),
            Metric::Memory => ("memory/used_bytes", "ALIGN_MEAN", "REDUCE_SUM"),
            Metric::Ready => ("status_condition", "ALIGN_NEXT_OLDER", "REDUCE_COUNT_TRUE"),
        };
        let resource = if pod.is_some() { "container" } else { "node" };
        let mut filter = format!(
            r#"metric.type = "kubernetes.io/{resource}/{name}" AND resource.type = "k8s_{resource}" AND resource.labels.project_id = "{}" AND resource.labels.location = "{}" AND resource.labels.cluster_name = "{}""#,
            self.project, self.location, self.cluster
        );
        if let Some(pod) = pod {
            filter.push_str(&format!(
                r#" AND resource.labels.namespace_name = "{}" AND resource.labels.pod_name = "{}""#,
                pod.namespace, pod.name
            ));
        }
        if matches!(metric, Metric::Ready) {
            filter.push_str(
                r#" AND metric.labels.condition = "Ready" AND metric.labels.status = "True""#,
            );
        }
        let mut url = Url::parse(&format!(
            "https://monitoring.googleapis.com/v3/projects/{}/timeSeries",
            self.project
        ))
        .map_err(|_| denied())?;
        let format_time = |ms| {
            DateTime::from_timestamp_millis(ms)
                .unwrap()
                .to_rfc3339_opts(SecondsFormat::Secs, true)
        };
        url.query_pairs_mut().extend_pairs([
            ("filter", filter.as_str()),
            ("interval.startTime", &format_time(end - HOUR)),
            ("interval.endTime", &format_time(end)),
            ("aggregation.alignmentPeriod", "60s"),
            ("aggregation.perSeriesAligner", aligner),
            ("aggregation.crossSeriesReducer", reducer),
            ("pageSize", "120"),
            ("view", "FULL"),
        ]);
        metric.parse(self.provider.request(url, "monitoring").await?, end)
    }
}

#[async_trait]
impl HistorySource for Monitoring {
    async fn history(&self, pod: Option<HistoryPod>) -> KResult<MetricHistory> {
        let pod = pod.as_ref();
        if let Some(p) = pod {
            if !label(&p.namespace) || !valid_resource_name(&p.name) || p.created_ms <= 0 {
                return Err(denied());
            }
        }
        let end = DateTime::<Utc>::from(SystemTime::now()).timestamp_millis() / MINUTE * MINUTE;
        // No detached tasks. Dropping this future cancels all outstanding reads.
        let (cpu, memory, ready) = tokio::join!(
            self.read(Metric::Cpu, pod, end),
            self.read(Metric::Memory, pod, end),
            async {
                if pod.is_none() {
                    Some(self.read(Metric::Ready, None, end).await)
                } else {
                    None
                }
            },
        );
        let mut points = BTreeMap::new();
        let mut error = None;
        let mut partial = false;
        for result in [Some(cpu), Some(memory), ready].into_iter().flatten() {
            let values = match result {
                Ok(values) => values,
                Err(e) => {
                    error.get_or_insert(e);
                    continue;
                }
            };
            let mut found = false;
            for (timestamp, value) in values {
                // A bin spanning creation can include an older Pod with this name.
                if pod.is_some_and(|p| timestamp - MINUTE < p.created_ms) {
                    continue;
                }
                found = true;
                let point = points.entry(timestamp).or_insert(HistoryPoint {
                    timestamp,
                    cpu: None,
                    memory: None,
                    ready: None,
                });
                match value {
                    Reading::Cpu(v) => point.cpu = Some(v),
                    Reading::Memory(v) => point.memory = Some(v),
                    Reading::Ready(v) => point.ready = Some(v),
                }
            }
            partial |= !found;
        }
        if points.is_empty() {
            if let Some(e) = error {
                return Err(e);
            }
        }
        Ok(MetricHistory {
            end,
            points: points.into_values().collect(),
            partial: partial || error.is_some(),
        })
    }
}
