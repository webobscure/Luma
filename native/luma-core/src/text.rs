use rquickjs::{Context, Function, Promise, Runtime};
use serde_json::Value;
use std::time::{Duration, Instant};
/// A bounded pure ECMAScript context preserves the exact existing text rules.
/// Rust owns execution; closing/suspending the UI cannot stop postprocessing.
pub fn call(command: &str, data: Value) -> Result<Value, String> {
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(32 * 1024 * 1024);
    runtime.set_max_stack_size(512 * 1024);
    let started = Instant::now();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        started.elapsed() > Duration::from_secs(2)
    })));
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    let output = context
        .with(|ctx| -> rquickjs::Result<String> {
            ctx.eval::<(), _>(include_str!("../data/text-runtime.js"))?;
            let object: rquickjs::Object = ctx.globals().get("LumaText")?;
            let function: Function = object.get("call")?;
            let promise: Promise = function.call((command, data.to_string()))?;
            promise.finish::<String>()
        })
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&output).map_err(|e| e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preserves_developer_terms_without_a_webview() {
        assert_eq!(
            call("normalize", json!({"text":"Добавь реакт на тайп скрипт"})).unwrap(),
            json!("Добавь React на TypeScript")
        );
    }
    #[test]
    fn shares_transformations_and_model_sanitization() {
        assert_eq!(
            call(
                "transform",
                json!({"text":"hello hello world","presetId":"remove-repetitions"})
            )
            .unwrap(),
            json!("hello world")
        );
        assert_eq!(
            call(
                "sanitize-correction",
                json!({"output":"<think>private thought</think> React","text":"react"})
            )
            .unwrap(),
            json!("React")
        );
    }
}
