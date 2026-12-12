use kubecmdr_model::{reduce, rows, Change, Query, Row, State};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    changes: Vec<Change>,
    query: Query,
    expected_rows: Vec<Row>,
}

#[test]
fn matches_browser_view_results_for_the_same_change_sequence() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("../../../fixtures/parity.json")).unwrap();
    let mut state = State::default();
    for change in fixture.changes {
        reduce(&mut state, change);
    }
    assert_eq!(state.resource_version(), Some("rv-end"));
    assert_eq!(rows(&state, &fixture.query), fixture.expected_rows);
}
