use kubecmdr_core::{Command, Reply};
use serde_json::{json, Value};

const ID: &str = "01234567-89ab-4cde-8f01-23456789abcd";
const PRIVATE: &str = "synthetic-private-value";

#[test]
fn yaml_debug_redaction() {
    let command = json!({"type": "reviewYaml", "edit": ID, "yaml": PRIVATE});
    let draft_command: Command = serde_json::from_value(command.clone()).unwrap();
    assert!(!format!("{draft_command:?}").contains("synthetic-private-value"));
    assert_eq!(serde_json::to_value(draft_command).unwrap(), command);

    for wire in [
        json!({"type":"yamlDraft","edit":ID,"baseline":PRIVATE,"yaml":PRIVATE}),
        json!({"type":"yamlReview","review":ID,"rows":[{"path":PRIVATE,"before":PRIVATE,"after":PRIVATE,"current":null,"server":false}]}),
        json!({"type":"yamlConflict","conflictSet":ID,"rows":[{"path":PRIVATE,"before":null,"after":PRIVATE,"current":PRIVATE,"server":false}]}),
        json!({"type":"yamlResult","object":{"data":{"key":PRIVATE}},"yaml":PRIVATE,"written":true,"adjusted":false}),
        json!({"type":"yamlCleared"}),
    ] {
        let reply: Reply = serde_json::from_value(wire.clone()).unwrap();
        assert!(!format!("{reply:?}").contains(PRIVATE));
        assert_eq!(serde_json::to_value(reply).unwrap(), wire);
    }
}

#[test]
fn yaml_wire_is_closed() {
    for invalid in [
        json!({"type":"reviewYaml","edit":ID,"yaml":"doc","path":"/api/v1"}),
        json!({"type":"reviewYaml","edit":"not-a-uuid","yaml":"doc"}),
        json!({"type":"reviewYaml","edit":ID,"yaml":{}}),
        json!({"type":"reviewYaml","edit":ID}),
        json!({"type":"applyYaml","review":ID,"patch":[]}),
        json!({"type":"applyYaml","edit":ID}),
        json!({"type":"acceptYamlCurrent","edit":ID,"conflictSet":ID,"index":-1}),
        json!({"type":"acceptYamlCurrent","edit":ID,"conflict_set":ID,"index":0}),
        json!({"type":"backToYaml","edit":ID,"connection":ID}),
        json!({"type":"cancelYaml","edit":ID,"yaml":null}),
    ] {
        assert!(
            serde_json::from_value::<Command>(invalid.clone()).is_err(),
            "{invalid}"
        );
    }
    let valid = json!({"type":"acceptYamlCurrent","edit":ID,"conflictSet":ID,"index":0});
    assert_eq!(
        serde_json::to_value(serde_json::from_value::<Command>(valid.clone()).unwrap()).unwrap(),
        valid
    );

    for invalid in [
        json!({"type":"yamlCleared","extra":true}),
        json!({"type":"yamlConflict","conflictSet":ID,"rows":[{"path":"/spec","after":"x","current":null,"server":false}]}),
        json!({"type":"yamlResult","object":{},"yaml":"doc","written":true}),
        json!({"type":"yamlReview","review":ID,"rows":[{"path":"/spec","before":null,"after":"x","current":null,"server":false,"extra":1}]}),
        json!({"type":"yamlReview","review":ID,"rows":[{"path":"/spec","before":null,"after":false,"current":null,"server":false}]}),
    ] {
        assert!(
            serde_json::from_value::<Reply>(invalid.clone()).is_err(),
            "{invalid}"
        );
    }
    let reply: Value = json!({"type":"capabilities","mode":"hosted","providers":[],"yamlEdits":false,"portForwarding":false});
    assert_eq!(
        serde_json::to_value(serde_json::from_value::<Reply>(reply.clone()).unwrap()).unwrap(),
        reply
    );
}

#[test]
fn yaml_local_confirmation_wire() {
    for wire in [
        json!({"type":"applyYaml","review":ID,"confirmLocal":true}),
        json!({"type":"applyYaml","review":ID}),
    ] {
        let command: Command = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(command).unwrap(), wire);
    }
    let wire = json!({"type":"yamlReview","review":ID,"rows":[],"localOnly":true});
    let reply: Reply = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(reply).unwrap(), wire);
    let invalid = json!({"type":"applyYaml","review":ID,"confirmLocal":"true"});
    assert!(serde_json::from_value::<Command>(invalid).is_err());
}
