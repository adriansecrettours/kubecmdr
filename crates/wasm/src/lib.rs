use kubecmdr_model::{reduce, rows, Change, Query, Row, State};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
struct Input {
    state: State,
    change: Option<Change>,
    query: Query,
}

#[derive(Serialize)]
struct Output {
    state: State,
    rows: Vec<Row>,
}

#[wasm_bindgen]
pub fn evaluate(input: JsValue) -> Result<JsValue, JsValue> {
    // Match the native JSON contract, including nulls and arbitrary object keys.
    let json = String::from(js_sys::JSON::stringify(&input)?);
    let Input {
        mut state,
        change,
        query,
    } = serde_json::from_str(&json).map_err(|_| JsValue::from_str("Invalid model input"))?;
    if let Some(change) = change {
        reduce(&mut state, change);
    }
    let rows = rows(&state, &query);
    let result = serde_json::to_string(&Output { state, rows })
        .map_err(|_| JsValue::from_str("Could not encode model output"))?;
    js_sys::JSON::parse(&result)
}
