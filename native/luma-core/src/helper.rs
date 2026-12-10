use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{watch, Mutex},
    time::timeout,
};

const MAX_LINE_BYTES: usize = 256 * 1024;

/// One serialized pipe per native engine. Every request has a deadline; an
/// uncertain reply invalidates the process rather than retrying an input edit.
pub struct HelperClient {
    binary: PathBuf,
    args: Vec<String>,
    prefix: &'static str,
    deadline: Duration,
    connection: Mutex<Option<Connection>>,
    cancellation: watch::Sender<u64>,
}
struct Connection {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    next_id: u64,
}

impl HelperClient {
    pub fn new(binary: PathBuf, args: &[&str], prefix: &'static str, deadline: Duration) -> Self {
        Self {
            binary,
            args: args.iter().map(|x| x.to_string()).collect(),
            prefix,
            deadline,
            connection: Mutex::new(None),
            cancellation: watch::channel(0).0,
        }
    }
    pub async fn prepare(&self) -> Result<(), String> {
        let mut cancelled = self.cancellation.subscribe();
        let mut connection = tokio::select! {biased; _=cancelled.changed()=>return Err("Native operation cancelled".into()), connection=self.connection.lock()=>connection};
        discard_exited(&mut connection)?;
        if connection.is_none() {
            *connection = Some(
                tokio::select! {biased; _=cancelled.changed()=>return Err("Native operation cancelled".into()), result=self.start()=>result?},
            );
        }
        Ok(())
    }
    pub async fn request(&self, mut request: Value) -> Result<Value, String> {
        if !request.is_object() {
            return Err("Expected a request object".into());
        }
        let mut cancelled = self.cancellation.subscribe();
        let mut connection = tokio::select! {biased; _=cancelled.changed()=>return Err("Native operation cancelled".into()), connection=self.connection.lock()=>connection};
        discard_exited(&mut connection)?;
        if connection.is_none() {
            *connection = Some(
                tokio::select! {biased; _=cancelled.changed()=>return Err("Native operation cancelled".into()), result=self.start()=>result?},
            );
        }
        // Take ownership before sending. If the caller drops this future (for
        // example an outer timeout), kill_on_drop closes the uncertain pipe.
        // A later request always starts a fresh worker instead of reading its reply.
        let mut active = connection.take().unwrap();
        active.next_id += 1;
        let id = active.next_id.to_string();
        request["id"] = json!(id);
        let pending = timeout(self.deadline, async {
            let mut bytes = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
            bytes.push(b'\n');
            active
                .input
                .write_all(&bytes)
                .await
                .map_err(|e| e.to_string())?;
            active.input.flush().await.map_err(|e| e.to_string())?;
            let response = read_message(&mut active.output, self.prefix).await?;
            if response["id"].as_str() != Some(&id) {
                return Err("Unexpected native response ID".into());
            }
            Ok(response)
        });
        let result = tokio::select! {biased;
            _=cancelled.changed()=>Err("Native operation cancelled".to_string()),
            result=pending=>result.map_err(|_|"Native request timed out".to_string()).and_then(|v|v)
        };
        if result.is_err() {
            let _ = active.child.kill().await;
            let _ = active.child.wait().await;
        } else {
            *connection = Some(active);
        }
        let response = result?;
        if let Some(error) = response.get("error") {
            return Err(error.as_str().unwrap_or("Native operation failed").into());
        }
        Ok(response)
    }
    pub async fn stop(&self) {
        self.interrupt();
        if let Some(mut connection) = self.connection.lock().await.take() {
            let _ = connection.child.kill().await;
            let _ = connection.child.wait().await;
        }
    }
    pub fn interrupt(&self) {
        self.cancellation.send_modify(|generation| *generation += 1);
    }
    async fn start(&self) -> Result<Connection, String> {
        let mut child = Command::new(&self.binary)
            .args(&self.args)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let input = child
            .stdin
            .take()
            .ok_or("Native helper has no input pipe")?;
        let mut output = BufReader::new(
            child
                .stdout
                .take()
                .ok_or("Native helper has no output pipe")?,
        );
        let ready = timeout(self.deadline, read_message(&mut output, self.prefix))
            .await
            .map_err(|_| "Native helper startup timed out".to_string())??;
        if ready["event"] != "ready" {
            return Err("Native helper did not become ready".into());
        }
        Ok(Connection {
            child,
            input,
            output,
            next_id: 0,
        })
    }
}
fn discard_exited(connection: &mut Option<Connection>) -> Result<(), String> {
    if let Some(active) = connection.as_mut() {
        if active
            .child
            .try_wait()
            .map_err(|e| e.to_string())?
            .is_some()
        {
            *connection = None;
        }
    }
    Ok(())
}
async fn read_message(reader: &mut BufReader<ChildStdout>, prefix: &str) -> Result<Value, String> {
    loop {
        let mut bytes = Vec::new();
        // fill_buf/consume keeps a malicious or broken unterminated line bounded.
        loop {
            let buffer = reader.fill_buf().await.map_err(|e| e.to_string())?;
            if buffer.is_empty() {
                return Err("Native helper exited".into());
            }
            let consumed = buffer
                .iter()
                .position(|b| *b == b'\n')
                .map_or(buffer.len(), |n| n + 1);
            if bytes.len() + consumed > MAX_LINE_BYTES {
                return Err("Oversized native response".into());
            }
            bytes.extend_from_slice(&buffer[..consumed]);
            let complete = bytes.last() == Some(&b'\n');
            reader.consume(consumed);
            if complete {
                break;
            }
        }
        let line = std::str::from_utf8(&bytes)
            .map_err(|e| e.to_string())?
            .trim();
        if let Some(data) = line.strip_prefix(prefix) {
            return serde_json::from_str(data).map_err(|e| e.to_string());
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_uncertain_response_and_restarts_before_next_request() {
        let helper = HelperClient::new("/bin/sh".into(), &["-c", "printf 'CVINPUT:{\"event\":\"ready\"}\\n'; while IFS= read -r request; do printf 'CVINPUT:{\"id\":\"1\",\"layout\":\"en\"}\\n'; done"], "CVINPUT:", Duration::from_secs(2));
        assert_eq!(
            helper.request(json!({"type":"layout"})).await.unwrap()["layout"],
            "en"
        );
        assert!(helper
            .request(json!({"type":"layout"}))
            .await
            .unwrap_err()
            .contains("ID"));
        assert_eq!(
            helper.request(json!({"type":"layout"})).await.unwrap()["layout"],
            "en"
        );
        helper.stop().await;
    }
    #[tokio::test]
    async fn enforces_startup_deadline() {
        let helper = HelperClient::new(
            "/bin/sh".into(),
            &["-c", "read request"],
            "CVINPUT:",
            Duration::from_millis(100),
        );
        assert!(helper.prepare().await.unwrap_err().contains("timed out"));
    }
    #[tokio::test]
    async fn prepare_restarts_an_already_exited_helper() {
        let helper = HelperClient::new("/bin/sh".into(), &["-c", "printf 'CVINPUT:{\"event\":\"ready\"}\\n'; read request; printf 'CVINPUT:{\"id\":\"1\",\"layout\":\"en\"}\\n'"], "CVINPUT:", Duration::from_secs(2));
        helper.request(json!({"type":"layout"})).await.unwrap();
        helper
            .connection
            .lock()
            .await
            .as_mut()
            .unwrap()
            .child
            .wait()
            .await
            .unwrap();
        helper.prepare().await.unwrap();
        assert_eq!(
            helper.request(json!({"type":"layout"})).await.unwrap()["layout"],
            "en"
        );
        helper.stop().await;
    }
    #[tokio::test]
    async fn cancellation_interrupts_an_inflight_request_and_releases_the_next_session() {
        let helper = std::sync::Arc::new(HelperClient::new(
            "/bin/sh".into(),
            &[
                "-c",
                "printf 'CVINPUT:{\"event\":\"ready\"}\\n'; read request; read unused",
            ],
            "CVINPUT:",
            Duration::from_secs(30),
        ));
        helper.prepare().await.unwrap();
        let pending_helper = std::sync::Arc::clone(&helper);
        let pending =
            tokio::spawn(async move { pending_helper.request(json!({"type":"transcribe"})).await });
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(!pending.is_finished());
        helper.interrupt();
        let error = tokio::time::timeout(Duration::from_millis(500), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert!(error.contains("cancelled"));
        helper.prepare().await.unwrap();
        helper.stop().await;
    }
    #[tokio::test]
    async fn dropping_a_timed_out_request_discards_its_pipe_before_reuse() {
        let helper = HelperClient::new(
            "/bin/sh".into(),
            &[
                "-c",
                "printf 'CVINPUT:{\"event\":\"ready\"}\\n'; read request; read unused",
            ],
            "CVINPUT:",
            Duration::from_secs(30),
        );
        helper.prepare().await.unwrap();
        let previous = helper.connection.lock().await.as_ref().unwrap().child.id();
        assert!(tokio::time::timeout(
            Duration::from_millis(50),
            helper.request(json!({"type":"transcribe"}))
        )
        .await
        .is_err());
        helper.prepare().await.unwrap();
        assert_ne!(
            helper.connection.lock().await.as_ref().unwrap().child.id(),
            previous
        );
        helper.stop().await;
    }
}
