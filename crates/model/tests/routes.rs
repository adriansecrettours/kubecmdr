use kubecmdr_model::routes::*;
use serde_json::{json, Value};
fn obj(kind: &str, spec: Value) -> Value {
    json!({"kind":kind,"metadata":{"namespace":"shop","name":"orders","uid":"id","generation":2,"annotations":{"kubernetes.io/ingress.class":"old"}},"spec":spec})
}
#[test]
fn routes_ingress_defaults() {
    let s=project_route("id",&obj("Ingress",json!({"ingressClassName":"new","rules":[{"http":{"paths":[{"backend":{"service":{"name":"api","port":{"name":"web"}}}},{"path":"/","pathType":"Prefix","backend":{"resource":{"kind":"Bucket","name":"assets"}}}]}}],"defaultBackend":{"service":{"name":"other"}}}))).unwrap();
    assert_eq!(s.rules.len(), 3);
    assert_eq!(s.parents[0].name, "new");
    assert_eq!(s.rules[0].hosts, ["Any host"]);
    assert_eq!(s.rules[0].matches[0].mode, "Unspecified");
    assert_eq!(s.rules[0].backends[0].label, "api:web");
    assert_eq!(s.rules[0].backends[0].service_name.as_deref(), Some("api"));
    assert_eq!(s.rules[1].backends[0].service_name, None);
    assert!(s.rules[1].backends[0].label.contains("Bucket"));
    assert_eq!(s.rules[2].matches[0].path, "Fallback");
}
#[test]
fn routes_alternatives() {
    let h = json!({"name":"token","value":"private-token"});
    let s=project_route("id",&obj("HTTPRoute",json!({"rules":[{"matches":[{"method":"POST","headers":[h],"queryParams":[{"name":"v","value":"2"}]},{"path":{"type":"RegularExpression","value":"^/v"}}],"backendRefs":[{"name":"a","weight":0},{"name":"b"}],"filters":[{"type":"RequestHeaderModifier","requestHeaderModifier":{"set":[h]}},{"type":"URLRewrite","urlRewrite":{"hostname":"shop"}},{"type":"RequestRedirect","requestRedirect":{"statusCode":302}},{"type":"RequestMirror","requestMirror":{"backendRef":{"name":"mirror"}}},{"type":"Other"}]}]}))).unwrap();
    let r = &s.rules[0];
    assert_eq!(r.matches.len(), 2);
    assert_eq!(r.matches[0].path, "/");
    assert_eq!(r.matches[0].mode, "PathPrefix");
    assert_eq!(r.matches[1].mode, "RegularExpression");
    assert_eq!(r.matches[0].conditions.len(), 2);
    assert_eq!(r.backends[0].weight, Some(0));
    assert_eq!(r.backends[1].weight, None);
    assert_eq!(r.filters.len(), 5);
    assert!(!serde_json::to_string(&s).unwrap().contains("private-token"));
    let g = project_route(
        "id",
        &obj(
            "GRPCRoute",
            json!({"rules":[{},{"matches":[{"method":{"service":"shop.Cart","method":"Get"}}]}]}),
        ),
    )
    .unwrap();
    assert_eq!(g.rules[0].matches[0].path, "/*/*");
    assert!(g.rules[0].backends.is_empty());
    assert_eq!(g.rules[1].matches[0].path, "/shop.Cart/Get");
}
#[test]
fn routes_parent_status() {
    let refs = (1..=5)
        .map(|p| json!({"name":"edge","port":p}))
        .collect::<Vec<_>>();
    let mut o = obj("HTTPRoute", json!({"parentRefs":refs,"rules":[{}]}));
    o["status"]["parents"] = json!([]);
    for (port, ok, res, generation) in [
        (1, false, false, 2),
        (2, true, false, 2),
        (3, true, true, 2),
        (4, true, true, 1),
        (5, true, true, 2),
        (5, false, true, 2),
    ] {
        o["status"]["parents"].as_array_mut().unwrap().push(json!({"parentRef":{"name":"edge","namespace":"shop","port":port},"controllerName":format!("controller-{ok}"),"conditions":[{"type":"Accepted","status":if ok{"True"}else{"False"},"observedGeneration":generation},{"type":"ResolvedRefs","status":if res{"True"}else{"False"},"observedGeneration":generation}]}))
    }
    let mut src = project_route("id", &o).unwrap();
    assert_eq!(
        src.parents
            .iter()
            .map(|p| p.status.as_str())
            .collect::<Vec<_>>(),
        ["Rejected", "Unresolved", "Accepted", "Unknown", "Mixed"]
    );
    attach_gateway(
        &mut src,
        &json!({"metadata":{"name":"edge","namespace":"shop"},"spec":{"listeners":[{"protocol":"HTTP","port":1,"name":"web","hostname":"*.example.com"},{"protocol":"TCP","port":2}]}}),
        &mut 64000,
    );
    assert!(src.parents[0].listeners[0]
        .description
        .contains("*.example.com"));
    assert!(src.parents[1].listeners.is_empty());
}
#[test]
fn routes_listener_boundary() {
    assert_eq!(intersection("*.example.com", "example.com"), None);
    assert_eq!(intersection("*.example.com", "badexample.com"), None);
    for h in ["api.example.com", "*.api.example.com"] {
        assert_eq!(intersection("*.example.com", h).as_deref(), Some(h));
        assert_eq!(intersection(h, "").as_deref(), Some(h))
    }
}
#[test]
fn routes_ignore_stale_controller() {
    let mut o = obj(
        "HTTPRoute",
        json!({"parentRefs":[{"name":"edge"}],"rules":[{}]}),
    );
    o["status"]["parents"] = json!([
{"parentRef":{"name":"edge"},"controllerName":"old","conditions":[{"type":"Accepted","status":"False","observedGeneration":1}]},
{"parentRef":{"name":"edge"},"controllerName":"new","conditions":[{"type":"Accepted","status":"True","observedGeneration":2}]}]);
    assert_eq!(
        project_route("http", &o).unwrap().parents[0].status,
        "Accepted"
    )
}
#[test]
fn routes_shared_listener_limit() {
    let mut src = project_route(
        "http",
        &obj(
            "HTTPRoute",
            json!({"hostnames":["a.test","b.test"],"parentRefs":[{"name":"edge"}],"rules":[{}]}),
        ),
    )
    .unwrap();
    let mut second = src.clone();
    let gateway = json!({"metadata":{"name":"edge","namespace":"shop"},"spec":{"listeners":[{"protocol":"HTTP","port":80,"name":"http"}]}});
    let mut remaining = 3;
    assert!(attach_gateway(&mut src, &gateway, &mut remaining));
    assert!(!attach_gateway(&mut second, &gateway, &mut remaining));
    assert_eq!(remaining, 0);
    assert_eq!(second.parents[0].listeners.len(), 1);
}

#[test]
fn routes_identify_only_core_service_backends() {
    let source = project_route(
        "id",
        &obj(
            "GRPCRoute",
            json!({"rules":[{"backendRefs":[
                {"name":"api","namespace":"prod","port":8080},
                {"name":"other","kind":"Service","group":"custom.example"},
                {"name":"bucket","kind":"Bucket"}
            ]}]}),
        ),
    )
    .unwrap();
    let backends = &source.rules[0].backends;
    assert_eq!(backends[0].service_name.as_deref(), Some("api"));
    assert_eq!(backends[0].namespace, "prod");
    assert_eq!(backends[1].service_name, None);
    assert_eq!(backends[2].service_name, None);
}
