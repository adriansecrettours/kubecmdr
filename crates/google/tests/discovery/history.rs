use super::*;
use chrono::{DateTime, Utc};
use std::{collections::HashMap, time::SystemTime};

async fn source(fake: &Arc<Fake>) -> Arc<dyn HistorySource> {
    let provider = provider(fake);
    fake.responses.lock().unwrap().push((200, cluster()));
    provider
        .resolve(&selection(&provider, Endpoint::Dns).await)
        .await
        .unwrap()
        .history
        .expect("GKE connections must include Cloud Monitoring history")
}

fn minute() -> i64 {
    DateTime::<Utc>::from(SystemTime::now()).timestamp() / 60 * 60_000
}

fn series(points: &[(i64, Value)]) -> Value {
    let points: Vec<_> = points
        .iter()
        .map(|(ms, value)| {
            let end = DateTime::from_timestamp_millis(*ms).unwrap().to_rfc3339();
            json!({"interval":{"endTime":end},"value":value})
        })
        .collect();
    json!({"timeSeries":[{"points":points}]})
}

#[tokio::test(start_paused = true)]
async fn cluster_queries_share_one_hour_and_reduce_to_cores_gib_and_ready_counts() {
    let fake = Arc::new(Fake::default());
    let history = source(&fake).await;
    tokio::time::advance(Duration::from_secs(3601)).await;
    let before = minute();
    let t = before - 180_000;
    fake.responses.lock().unwrap().extend([
        (
            200,
            series(&[
                (t, json!({"doubleValue":0.25})),
                (t - 120_000, json!({"doubleValue":1.5})),
            ]),
        ),
        (
            200,
            series(&[
                (t, json!({"doubleValue":1610612736.0})),
                (t - 120_000, json!({"doubleValue":0.0})),
            ]),
        ),
        (
            200,
            series(&[
                (t, json!({"int64Value":"3"})),
                (t - 120_000, json!({"int64Value":"0"})),
            ]),
        ),
    ]);
    let result = history.history(None).await.unwrap();
    assert_eq!(fake.refresh.load(SeqCst), 1);
    assert!(!result.partial);
    assert_eq!(
        result.points,
        vec![
            HistoryPoint {
                timestamp: t - 120_000,
                cpu: Some(1.5),
                memory: Some(0.0),
                ready: Some(0)
            },
            HistoryPoint {
                timestamp: t,
                cpu: Some(0.25),
                memory: Some(1.5),
                ready: Some(3)
            },
        ]
    );
    let calls = fake.calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    let mut ends = vec![];
    for (call, (metric, aligner, reducer, extra)) in calls[1..].iter().zip([
        ("cpu/core_usage_time", "ALIGN_RATE", "REDUCE_SUM", ""),
        ("memory/used_bytes", "ALIGN_MEAN", "REDUCE_SUM", ""),
        (
            "status_condition",
            "ALIGN_NEXT_OLDER",
            "REDUCE_COUNT_TRUE",
            r#" AND metric.labels.condition = "Ready" AND metric.labels.status = "True""#,
        ),
    ]) {
        let url = Url::parse(call).unwrap();
        assert_eq!(
            &url[..url::Position::AfterPath],
            "https://monitoring.googleapis.com/v3/projects/sample/timeSeries"
        );
        let q = url.query_pairs().collect::<HashMap<_, _>>();
        assert_eq!(
            q["filter"],
            format!(
                r#"metric.type = "kubernetes.io/node/{metric}" AND resource.type = "k8s_node" AND resource.labels.project_id = "sample" AND resource.labels.location = "us-central1" AND resource.labels.cluster_name = "demo"{extra}"#
            )
        );
        assert_eq!(q["aggregation.perSeriesAligner"], aligner);
        assert_eq!(q["aggregation.crossSeriesReducer"], reducer);
        assert_eq!(q["aggregation.alignmentPeriod"], "60s");
        assert_eq!(q["pageSize"], "120");
        assert_eq!(q["view"], "FULL");
        assert_eq!(q.len(), 8);
        let start = DateTime::parse_from_rfc3339(&q["interval.startTime"])
            .unwrap()
            .timestamp_millis();
        let end = DateTime::parse_from_rfc3339(&q["interval.endTime"])
            .unwrap()
            .timestamp_millis();
        assert_eq!(end - start, 3_600_000);
        assert_eq!(end % 60_000, 0);
        assert!((before..=minute()).contains(&end));
        ends.push(end);
    }
    assert_eq!(ends, [ends[0]; 3]);
}

#[tokio::test]
async fn pod_queries_exclude_reused_names_and_reject_filter_injection() {
    let fake = Arc::new(Fake::default());
    let history = source(&fake).await;
    let t = minute() - 180_000;
    let name = format!("{}-785f57c99b-2nvpx.0", "a".repeat(60));
    let pod = HistoryPod {
        namespace: "apps".into(),
        name: name.clone(),
        created_ms: t - 119_999,
    };
    for bad in [
        HistoryPod {
            name: "a\" OR true".into(),
            ..pod.clone()
        },
        HistoryPod {
            namespace: "../foo".into(),
            ..pod.clone()
        },
    ] {
        assert!(history.history(Some(bad)).await.is_err());
    }
    fake.responses.lock().unwrap().extend([
        (
            200,
            series(&[
                (t, json!({"doubleValue":0.75})),
                (t - 60_000, json!({"doubleValue":12.5})),
            ]),
        ),
        (200, series(&[(t - 60_000, json!({"doubleValue":32.0}))])),
    ]);
    let result = history.history(Some(pod)).await.unwrap();
    assert!(result.partial);
    assert_eq!(
        result.points,
        vec![HistoryPoint {
            timestamp: t,
            cpu: Some(0.75),
            memory: None,
            ready: None
        }]
    );
    let calls = fake.calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    for (call, metric) in calls[1..]
        .iter()
        .zip(["cpu/core_usage_time", "memory/used_bytes"])
    {
        let url = Url::parse(call).unwrap();
        let q = url.query_pairs().collect::<HashMap<_, _>>();
        assert_eq!(
            q["filter"],
            format!(
                r#"metric.type = "kubernetes.io/container/{metric}" AND resource.type = "k8s_container" AND resource.labels.project_id = "sample" AND resource.labels.location = "us-central1" AND resource.labels.cluster_name = "demo" AND resource.labels.namespace_name = "apps" AND resource.labels.pod_name = "{name}""#
            )
        );
    }
}

#[tokio::test]
async fn invalid_or_truncated_series_never_supply_values_or_trigger_pagination() {
    let fake = Arc::new(Fake::default());
    let history = source(&fake).await;
    let t = minute() - 180_000;
    let value = json!({"doubleValue":2.5});
    let valid = series(&[(t, value.clone())]);
    let mut stale = valid.clone();
    stale["timeSeries"][0]["points"][0]["interval"]["startTime"] =
        json!(DateTime::from_timestamp_millis(t - 120_000)
            .unwrap()
            .to_rfc3339());
    for bad in [
        stale,
        series(&[(t, json!({"doubleValue":-1}))]),
        series(&[(t, json!({"doubleValue":"NaN"}))]),
        series(&[(t + 1, value.clone())]),
        series(&[(t - 3_600_000, value.clone())]),
        series(&[(t, value.clone()), (t, value.clone())]),
        json!({"timeSeries":[valid["timeSeries"][0],valid["timeSeries"][0]]}),
        json!({"timeSeries":valid["timeSeries"],"nextPageToken":"continue"}),
        json!({"timeSeries":valid["timeSeries"],"executionErrors":[{"code":8}]}),
        json!({"timeSeries":valid["timeSeries"],"partial":true}),
    ] {
        fake.responses.lock().unwrap().extend([
            (200, bad),
            (200, valid.clone()),
            (200, series(&[(t, json!({"int64Value":"4294967296"}))])),
        ]);
        let result = history.history(None).await.unwrap();
        assert!(result.partial);
        assert_eq!(
            result.points,
            vec![HistoryPoint {
                timestamp: t,
                cpu: None,
                memory: Some(2.5 / 1073741824.0),
                ready: None
            }]
        );
    }
}

#[tokio::test(start_paused = true)]
async fn dropping_a_history_read_cancels_all_in_flight_requests() {
    let fake = Arc::new(Fake {
        monitoring_delay: Duration::from_secs(5),
        ..Fake::default()
    });
    let history = source(&fake).await;
    fake.responses
        .lock()
        .unwrap()
        .extend(vec![(200, json!({})); 3]);
    assert!(
        tokio::time::timeout(Duration::from_secs(1), history.history(None))
            .await
            .is_err()
    );
    assert_eq!(fake.calls.lock().unwrap().len(), 4);
    tokio::time::advance(Duration::from_secs(10)).await;
    tokio::task::yield_now().await;
    assert_eq!(fake.responses.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn monitoring_denials_give_safe_specific_guidance_and_allow_partial_data() {
    let fake = Arc::new(Fake::default());
    let history = source(&fake).await;
    for (reason, code) in [
        ("SERVICE_DISABLED", "api_disabled"),
        ("ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficient_scope"),
        ("PERMISSION_DENIED", "forbidden"),
    ] {
        let denial = (
            403,
            json!({"error":{"details":[{"reason":reason}],"message":"sensitive"}}),
        );
        fake.responses
            .lock()
            .unwrap()
            .extend(vec![denial.clone(); 3]);
        let error = history.history(None).await.unwrap_err();
        assert_eq!(error.code, code);
        assert!(error.message.contains("Monitoring"));
        assert!(!error.message.contains("sensitive"));
        fake.responses.lock().unwrap().extend([
            denial,
            (200, json!({})),
            (
                200,
                series(&[(minute() - 60_000, json!({"int64Value":"1"}))]),
            ),
        ]);
        let result = history.history(None).await.unwrap();
        assert!(result.partial);
        assert_eq!(result.points[0].ready, Some(1));
    }
}
