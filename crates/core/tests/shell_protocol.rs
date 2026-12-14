use kubecmdr_core::{Command, ConnectionId, Frame, Payload, SubscriptionId};
use serde_json::json;

#[test]
fn shell_data_round_trips_as_a_string_and_is_redacted_in_debug() {
    let encoded = "aGVsbG8K";
    let connection = ConnectionId::new();
    let shell = SubscriptionId::new();
    let command = json!({
        "type": "shellInput", "connection": connection, "shell": shell, "data": encoded,
    });
    let parsed: Command = serde_json::from_value(command.clone()).unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), command);
    assert!(!format!("{parsed:?}").contains(encoded));

    let frame = json!({
        "generation": 9, "subscription": shell, "sequence": 2,
        "payload": { "type": "shellOutput", "data": encoded },
    });
    let parsed: Frame = serde_json::from_value(frame.clone()).unwrap();
    assert!(matches!(parsed.payload, Payload::ShellOutput { .. }));
    assert_eq!(serde_json::to_value(&parsed).unwrap(), frame);
    assert!(!format!("{:?}", parsed.payload).contains(encoded));
    assert!(!format!("{parsed:?}").contains(encoded));
}
