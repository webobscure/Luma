//! Isolated Metal inference. Interrupting a request drops the owned worker,
//! so cancelled generations cannot leak into a later dictation.
use llama_cpp_2::{
    context::params::LlamaContextParams,
    llama_backend::LlamaBackend,
    llama_batch::LlamaBatch,
    model::{params::LlamaModelParams, LlamaModel},
    sampling::LlamaSampler,
};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    num::NonZeroU32,
    path::Path,
};
pub const FILE: &str = "Qwen3.5-0.8B-Q8_0.gguf";
const SYSTEM:&str="Normalize one software developer voice transcript. Return only the normalized transcript, without labels or explanation. Keep natural Russian words in Russian. Preserve already correct words and identifiers. Restore phonetically spoken English only when clear from developer context. Canonical glossary: юзэффект=useEffect; фечт=fetch; локал сторож=localStorage; аборт контроллер=AbortController; аборт сигнал=AbortSignal; танстек квери=TanStack Query; query клиент=QueryClient. When the entire phrase uses English function words such as юз, виз, энд, restore it as English. Keep \"новая строка\" and \"new line\" unchanged.";
fn emit(value: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "LUMALLM:{value}");
    let _ = out.flush();
}
pub fn worker(path: &Path) -> Result<(), String> {
    let mut backend = LlamaBackend::init().map_err(|e| e.to_string())?;
    backend.void_logs();
    let params = LlamaModelParams::default().with_n_gpu_layers(999);
    let model = LlamaModel::load_from_file(&backend, path, &params).map_err(|e| e.to_string())?;
    emit(json!({"event":"ready"}));
    let mut reader = io::stdin().lock();
    loop {
        let mut bytes = Vec::new();
        let n = reader
            .by_ref()
            .take(262_145)
            .read_until(b'\n', &mut bytes)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        if bytes.len() > 262_144 {
            return Err("Oversized generation request".into());
        }
        let request: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let result = generate(&backend, &model, &request);
        emit(match result {
            Ok(output) => json!({"id":request["id"],"text":output}),
            Err(error) => json!({"id":request["id"],"error":error}),
        });
    }
    Ok(())
}
fn generate(backend: &LlamaBackend, model: &LlamaModel, request: &Value) -> Result<String, String> {
    let prompt = request["prompt"]
        .as_str()
        .filter(|s| s.len() <= 100_000)
        .ok_or("Invalid generation prompt")?;
    let system = if request["transform"] == true {
        "Follow the user's text transformation instruction. Return only the transformed text without explanation. Preserve facts and identifiers."
    } else {
        SYSTEM
    };
    let formatted=format!("<|im_start|>system\n{system}<|im_end|>\n<|im_start|>user\n{prompt}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n");
    let vocab = model.vocab();
    let tokens = vocab.tokenize(formatted.as_bytes(), true, true);
    let max = request["maxTokens"].as_u64().unwrap_or(256).clamp(16, 2048) as usize;
    if tokens.len() + max > 8192 {
        return Err("Text is too long for the local model".into());
    }
    let size = (tokens.len() + max + 64).clamp(2048, 8192) as u32;
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().min(8) as i32)
        .unwrap_or(4);
    let params = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(size))
        .with_n_batch(512)
        .with_n_ubatch(512)
        .with_n_threads(threads)
        .with_n_threads_batch(threads);
    let mut context = model
        .new_context(backend, params)
        .map_err(|e| e.to_string())?;
    let mut batch = LlamaBatch::new(512, 1);
    for (start, chunk) in tokens.chunks(512).enumerate() {
        batch.clear();
        for (i, token) in chunk.iter().enumerate() {
            let pos = start * 512 + i;
            batch
                .add(*token, pos as i32, &[0], pos == tokens.len() - 1)
                .map_err(|e| e.to_string())?;
        }
        context.decode(&mut batch).map_err(|e| e.to_string())?;
    }
    let mut sampler = LlamaSampler::greedy();
    let mut output = Vec::new();
    for index in 0..max {
        let token = sampler.sample(&context, -1);
        if vocab.is_eog(token) {
            break;
        }
        sampler.accept(token);
        output.extend(vocab.token_to_piece(token, false, None));
        batch.clear();
        batch
            .add(token, (tokens.len() + index) as i32, &[0], true)
            .map_err(|e| e.to_string())?;
        context.decode(&mut batch).map_err(|e| e.to_string())?;
    }
    Ok(String::from_utf8_lossy(&output).trim().to_string())
}
