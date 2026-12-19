use std::{
    collections::HashSet,
    io::{self, Write},
};

use kubecmdr_core::{AppError, KResult};
use serde_json::{Map, Number, Value};
use yaml_rust2::{
    parser::{Event, Parser},
    scanner::{Marker, TScalarStyle},
};

const MAX_ORIGINAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_YAML_BYTES: usize = 1024 * 1024;
const MAX_DEPTH: usize = 64;
const MAX_NODES: usize = 100_000;

pub(super) const LAST_EDITED: &str = "kubecmdr.io/last-edited-at";

const HIDDEN_METADATA: &[&str] = &[
    "uid",
    "resourceVersion",
    "generation",
    "managedFields",
    "creationTimestamp",
    "deletionTimestamp",
    "deletionGracePeriodSeconds",
    "selfLink",
    "finalizers",
];

fn invalid(message: &str) -> AppError {
    AppError::new("invalid_yaml", "edit_yaml", message, false)
}

fn at(message: &str, marker: Marker) -> AppError {
    at_position(message, marker.line(), marker.col() + 1)
}

fn at_position(message: &str, line: usize, column: usize) -> AppError {
    invalid(&format!("{message} (line {line}, column {column})."))
}

/// Bound serialization without keeping a second serialized copy of the live object.
struct LimitedWriter<W> {
    output: W,
    remaining: usize,
}

impl<W: Write> Write for LimitedWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > self.remaining {
            return Err(io::Error::other("Serialization size limit exceeded"));
        }
        let written = self.output.write(data)?;
        self.remaining -= written;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

pub(super) fn project(raw: &Value) -> KResult<Value> {
    serde_json::to_writer(
        LimitedWriter {
            output: io::sink(),
            remaining: MAX_ORIGINAL_BYTES,
        },
        raw,
    )
    .map_err(|_| invalid("The original resource exceeds the 4 MiB editing limit."))?;

    let mut projected = raw.clone();
    let object = projected
        .as_object_mut()
        .ok_or_else(|| invalid("The resource must be a mapping."))?;
    object.remove("status");
    let metadata = object
        .get_mut("metadata")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| invalid("The resource must have a metadata mapping."))?;
    for key in HIDDEN_METADATA {
        metadata.remove(*key);
    }
    editable_annotations(metadata, false)?;
    Ok(projected)
}

// A resource with only the generated annotation has no editable annotations.
fn editable_annotations(metadata: &mut Map<String, Value>, draft: bool) -> KResult<()> {
    match metadata.get_mut("annotations") {
        Some(Value::Object(map)) => {
            if map.remove(LAST_EDITED).is_some() && draft {
                return Err(invalid(
                    "Remove kubecmdr.io/last-edited-at from the draft. kubecmdr sets it on Apply.",
                ));
            }
            if !map.is_empty() {
                return Ok(());
            }
        }
        Some(Value::Null) => {}
        None => return Ok(()),
        _ => return Err(invalid("Resource annotations must be a mapping.")),
    }
    metadata.remove("annotations");
    Ok(())
}

pub(super) fn snippet(value: &Value, maximum: usize) -> KResult<String> {
    let mut writer = LimitedWriter {
        output: Vec::new(),
        remaining: maximum,
    };
    serde_yaml_ng::to_writer(&mut writer, value)
        .map_err(|_| invalid("The YAML review exceeds the 4 MiB display limit."))?;
    String::from_utf8(writer.output)
        .map_err(|_| invalid("Cannot represent the value as UTF-8 YAML."))
}

pub(super) fn encode(projected: &Value) -> KResult<String> {
    let mut writer = LimitedWriter {
        output: Vec::new(),
        remaining: MAX_YAML_BYTES,
    };
    serde_yaml_ng::to_writer(&mut writer, projected).map_err(|_| {
        invalid("Cannot represent the resource as YAML within the 1 MiB editing limit.")
    })?;
    let yaml = String::from_utf8(writer.output)
        .map_err(|_| invalid("Cannot represent the resource as UTF-8 YAML."))?;
    if &decode(&yaml)? != projected {
        return Err(invalid(
            "Cannot represent the resource as YAML without changing its values.",
        ));
    }
    Ok(yaml)
}

pub(super) fn parse(base: &Value, yaml: &str) -> KResult<Value> {
    let mut draft = decode(yaml)?;
    let metadata = draft
        .get_mut("metadata")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| invalid("Keep the metadata mapping in the draft."))?;
    editable_annotations(metadata, true)?;
    let metadata = &draft["metadata"];
    for (original, edited) in [
        (base.get("apiVersion"), draft.get("apiVersion")),
        (base.get("kind"), draft.get("kind")),
        (base["metadata"].get("name"), metadata.get("name")),
        (base["metadata"].get("namespace"), metadata.get("namespace")),
    ] {
        if original != edited {
            return Err(invalid(
                "Keep apiVersion, kind, metadata.name and metadata.namespace unchanged.",
            ));
        }
    }

    if draft.get("status").is_some() {
        return Err(invalid("Remove the protected status field from the draft."));
    }
    for key in HIDDEN_METADATA {
        if metadata.get(*key).is_some() {
            return Err(invalid(&format!(
                "Remove the protected metadata.{key} field from the draft."
            )));
        }
    }
    Ok(draft)
}

enum Container {
    Mapping {
        keys: HashSet<String>,
        expects_key: bool,
    },
    Sequence,
}

fn decode(yaml: &str) -> KResult<Value> {
    if yaml.len() > MAX_YAML_BYTES {
        return Err(invalid("The YAML exceeds the 1 MiB editing limit."));
    }
    // The scanner uses NUL as an end-of-input sentinel. Validate source
    // characters before scanning so a literal NUL cannot hide trailing YAML.
    if let Some((offset, _)) = yaml.char_indices().find(|&(_, character)| {
        matches!(character, '\u{0000}'..='\u{0008}' | '\u{000b}'..='\u{000c}'
            | '\u{000e}'..='\u{001f}' | '\u{007f}'..='\u{0084}' | '\u{0086}'..='\u{009f}'
            | '\u{fffe}'..='\u{ffff}')
    }) {
        let prefix = yaml[..offset].replace("\r\n", "\n");
        let line = prefix
            .bytes()
            .filter(|byte| matches!(byte, b'\r' | b'\n'))
            .count()
            + 1;
        let column = prefix
            .rsplit(['\r', '\n'])
            .next()
            .unwrap_or_default()
            .chars()
            .count()
            + 1;
        return Err(at_position("Invalid YAML source character", line, column));
    }

    let events = preflight(yaml)?;
    let mut events = events.into_iter().peekable();
    let value = read_value(&mut events)?;
    if events.next().is_some() {
        return Err(invalid("Provide exactly one YAML mapping."));
    }
    Ok(value)
}

/// Pull events individually so an invalid document stops scanning before JSON allocation.
fn preflight(yaml: &str) -> KResult<Vec<(Event, Marker)>> {
    let mut parser = Parser::new_from_str(yaml);
    let mut document_seen = false;
    let mut containers = Vec::new();
    let mut events = Vec::new();
    let mut nodes = 0;
    loop {
        let (event, marker) = parser
            .next_token()
            .map_err(|error| at("Invalid YAML syntax", *error.marker()))?;
        match &event {
            Event::StreamStart | Event::DocumentEnd => continue,
            Event::DocumentStart if !document_seen => {
                document_seen = true;
                continue;
            }
            Event::StreamEnd if nodes != 0 => return Ok(events),
            Event::DocumentStart | Event::StreamEnd => {
                return Err(at("Provide exactly one YAML mapping", marker));
            }
            Event::MappingEnd | Event::SequenceEnd => {
                containers.pop();
                events.push((event, marker));
                continue;
            }
            Event::MappingStart(0, None)
            | Event::SequenceStart(0, None)
            | Event::Scalar(_, _, 0, None) => {}
            _ => return Err(at("YAML tags, anchors and aliases are forbidden", marker)),
        }

        nodes += 1;
        if nodes > MAX_NODES {
            return Err(at("The YAML exceeds 100,000 nodes", marker));
        }

        if containers.is_empty() && !matches!(event, Event::MappingStart(..)) {
            return Err(at("Provide exactly one YAML mapping", marker));
        }
        if let Some(Container::Mapping { keys, expects_key }) = containers.last_mut() {
            if *expects_key {
                let Event::Scalar(text, style, _, _) = &event else {
                    return Err(at("Mapping keys must be strings", marker));
                };
                if *style == TScalarStyle::Plain {
                    if text == "<<" {
                        return Err(at("YAML merge keys are forbidden", marker));
                    }
                    if !matches!(plain_scalar(text), Ok(None)) {
                        return Err(at("Mapping keys must be strings", marker));
                    }
                }
                if !keys.insert(text.clone()) {
                    return Err(at("Duplicate mapping key", marker));
                }
            }
            *expects_key = !*expects_key;
        }

        let container = match event {
            Event::MappingStart(..) => Some(Container::Mapping {
                keys: HashSet::new(),
                expects_key: true,
            }),
            Event::SequenceStart(..) => Some(Container::Sequence),
            _ => None,
        };
        if let Some(container) = container {
            if containers.len() >= MAX_DEPTH {
                return Err(at("The YAML exceeds 64 levels of nesting", marker));
            }
            containers.push(container);
        }

        events.push((event, marker));
    }
}

fn read_value(
    events: &mut std::iter::Peekable<impl Iterator<Item = (Event, Marker)>>,
) -> KResult<Value> {
    match events.next() {
        Some((Event::MappingStart(..), _)) => {
            let mut object = Map::new();
            loop {
                match events.next() {
                    Some((Event::Scalar(key, ..), _)) => {
                        object.insert(key, read_value(events)?);
                    }
                    Some((Event::MappingEnd, _)) => return Ok(Value::Object(object)),
                    _ => return Err(invalid("Invalid YAML mapping.")),
                }
            }
        }
        Some((Event::SequenceStart(..), _)) => {
            let mut array = Vec::new();
            while !matches!(events.peek(), Some((Event::SequenceEnd, _))) {
                array.push(read_value(events)?);
            }
            events.next();
            Ok(Value::Array(array))
        }
        Some((Event::Scalar(text, TScalarStyle::Plain, ..), marker)) => plain_scalar(&text)
            .map(|value| value.unwrap_or(Value::String(text)))
            .map_err(|()| at("Unsupported YAML number", marker)),
        Some((Event::Scalar(text, ..), _)) => Ok(Value::String(text)),
        _ => Err(invalid("Invalid YAML value.")),
    }
}

/// Follow the encoder's scalar conventions, retaining integers exactly and distinguishing
/// an unsupported number from a plain string.
fn plain_scalar(text: &str) -> Result<Option<Value>, ()> {
    match text {
        "" | "~" | "null" | "Null" | "NULL" => return Ok(Some(Value::Null)),
        "true" | "True" | "TRUE" => return Ok(Some(Value::Bool(true))),
        "false" | "False" | "FALSE" => return Ok(Some(Value::Bool(false))),
        _ => {}
    }
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    if unsigned.eq_ignore_ascii_case(".inf") || unsigned.eq_ignore_ascii_case(".nan") {
        return Err(());
    }

    let (radix, digits) = if let Some(digits) = unsigned.strip_prefix("0x") {
        (16, digits)
    } else if let Some(digits) = unsigned.strip_prefix("0o") {
        (8, digits)
    } else if let Some(digits) = unsigned.strip_prefix("0b") {
        (2, digits)
    } else {
        (10, unsigned)
    };

    if !digits.is_empty() && digits.chars().all(|digit| digit.is_digit(radix)) {
        // serde_yaml_ng treats leading-zero decimals as strings.
        if radix == 10 && digits.len() > 1 && digits.starts_with('0') {
            return Ok(None);
        }
        let magnitude = u64::from_str_radix(digits, radix).map_err(|_| ())?;
        let number = if text.starts_with('-') {
            Number::from(i64::try_from(-i128::from(magnitude)).map_err(|_| ())?)
        } else {
            Number::from(magnitude)
        };
        return Ok(Some(Value::Number(number)));
    }

    // Rust also accepts spellings such as "inf", which are strings in YAML.
    if unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
        if let Ok(float) = text.parse::<f64>() {
            let mantissa = unsigned.split(['e', 'E']).next().unwrap_or(unsigned);
            if float == 0.0 && mantissa.bytes().any(|byte| matches!(byte, b'1'..=b'9')) {
                return Err(());
            }
            return Number::from_f64(float)
                .map(Value::Number)
                .map(Some)
                .ok_or(());
        }
    }

    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kubecmdr_core::KResult;
    use serde_json::{json, Value};

    fn deployment() -> Value {
        json!({
            "apiVersion": "apps/v1",
            "kind": "Deployment",
            "metadata": {
                "name": "example",
                "namespace": "default",
                "uid": "synthetic-uid",
                "resourceVersion": "42",
                "generation": 2,
                "managedFields": [],
                "creationTimestamp": "2026-12-12T00:00:00Z",
                "deletionTimestamp": null,
                "deletionGracePeriodSeconds": null,
                "selfLink": "/synthetic",
                "finalizers": ["example.com/finalizer"],
                "labels": {"keep": "true"}
            },
            "spec": {"replicas": 1},
            "status": {"replicas": 1}
        })
    }

    #[test]
    fn round_trip_preserves_types() -> KResult<()> {
        let visible = project(&json!({
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": {"name": "numbers", "namespace": "default"},
            "data": {"id": "9007199254740993", "123": "001", "true": "false"}
        }))?;
        assert_eq!(decode(&encode(&visible)?)?, visible);
        assert_eq!(visible["data"]["id"], "9007199254740993");
        let large_number = decode("n: 9007199254740993")?;
        assert_eq!(large_number["n"].as_u64(), Some(9007199254740993));
        assert_eq!(decode(&encode(&large_number)?)?, large_number);

        let visible = project(&deployment())?;
        assert_eq!(decode(&encode(&visible)?)?, visible);
        assert!(visible.get("status").is_none());
        assert!(visible["metadata"].get("finalizers").is_none());
        assert_eq!(visible["metadata"]["labels"]["keep"], "true");
        Ok(())
    }

    #[test]
    fn invalid_documents() -> KResult<()> {
        for bad in [
            "a: 1\na: 2",
            "a: 1\n---\nb: 2",
            "a: &x 1\nb: *x",
            "a: !t 1",
            "1: a",
            "a: .inf",
            "[]",
            "a: {x: 1, \"\\x78\": 2}",
            "a: {<<: {x: 1}}",
            "a: 18446744073709551616",
            "a: -9223372036854775809",
            "a: 1e999",
            "a: 0x10000000000000000",
            "a: .nan",
        ] {
            assert!(decode(bad).is_err(), "{bad}");
        }
        assert!(decode(&"é".repeat(524_289)).is_err());

        let visible = project(&deployment())?;
        assert!(parse(&visible, "metadata: null").is_err());
        Ok(())
    }

    #[test]
    fn omit_and_reject_protected_fields() -> KResult<()> {
        let visible = project(&deployment())?;
        for key in [
            "uid",
            "resourceVersion",
            "generation",
            "managedFields",
            "creationTimestamp",
            "deletionTimestamp",
            "deletionGracePeriodSeconds",
            "selfLink",
            "finalizers",
        ] {
            assert!(visible["metadata"].get(key).is_none(), "{key}");
            let mut draft = visible.clone();
            draft["metadata"][key] = Value::Null;
            assert!(parse(&visible, &encode(&draft)?).is_err(), "{key}");
        }
        let mut draft = visible.clone();
        draft["status"] = Value::Null;
        assert!(parse(&visible, &encode(&draft)?).is_err());
        Ok(())
    }

    #[test]
    fn protect_identity_and_allow_other_metadata_edits() -> KResult<()> {
        let visible = project(&deployment())?;
        for (parent, key) in [
            ("", "apiVersion"),
            ("", "kind"),
            ("metadata", "name"),
            ("metadata", "namespace"),
        ] {
            let mut draft = visible.clone();
            let object = if parent.is_empty() {
                &mut draft
            } else {
                &mut draft[parent]
            };
            object.as_object_mut().unwrap().remove(key);
            assert!(parse(&visible, &encode(&draft)?).is_err(), "{key}");
        }
        let mut draft = visible.clone();
        draft["metadata"]["labels"] = json!({"keep": "changed"});
        assert_eq!(parse(&visible, &encode(&draft)?)?, draft);

        let mut cluster_scoped = visible;
        cluster_scoped["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("namespace");
        let mut draft = cluster_scoped.clone();
        draft["metadata"]["namespace"] = Value::Null;
        assert!(parse(&cluster_scoped, &encode(&draft)?).is_err());
        Ok(())
    }

    #[test]
    fn accepts_comments_quoted_keys_and_utf8_within_exact_byte_limit() -> KResult<()> {
        assert_eq!(
            decode("# note\n'1': café # comment\n\"true\": '42'\n")?,
            json!({"1": "café", "true": "42"})
        );
        let input = format!("a: é{}\n", "x".repeat(1_048_570));
        assert_eq!(input.len(), 1_048_576);
        assert!(decode(&input).is_ok());
        assert!(decode(&format!("{input} ")).is_err());
        Ok(())
    }

    #[test]
    fn rejects_raw_control_characters_and_allows_escaped_characters() -> KResult<()> {
        for character in ['\0', '\u{001f}', '\u{007f}', '\u{fffe}'] {
            let input = format!("a: valid\n{character}\nb: dropped\n");
            let error = decode(&input).unwrap_err();
            assert!(error.message.contains("line 2, column 1"));
            assert!(!error.message.contains("dropped"));
        }
        assert_eq!(decode("a: \"keep\\0this\"")?, json!({"a": "keep\0this"}));
        Ok(())
    }

    #[test]
    fn bounds_depth_and_node_count() {
        let nested = |n: usize| format!("a: {}0{}", "[".repeat(n), "]".repeat(n));
        assert!(decode(&nested(63)).is_ok());
        assert!(decode(&nested(64)).is_err());

        let nodes = |n: usize| format!("a: [{}0]", "0,".repeat(n - 1));
        assert!(decode(&nodes(99_997)).is_ok());
        assert!(decode(&nodes(99_998)).is_err());
    }

    #[test]
    fn rejects_large_originals_and_projections() {
        let mut raw = deployment();
        raw["status"]["payload"] = json!("x".repeat(4_194_304));
        assert!(project(&raw).is_err());

        let visible = json!({"a": "x".repeat(1_048_576)});
        assert!(encode(&visible).is_err());
    }

    #[test]
    fn syntax_errors_report_locations_without_source() {
        let error = decode("a: [\n  confidential: '").unwrap_err();
        assert!(error.message.contains("line"));
        assert!(error.message.contains("column"));
        assert!(!error.message.contains("confidential"));
    }
}
