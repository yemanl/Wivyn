use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub const MAX_FRAME_BYTES: usize = 1_048_576;
const QUEUE_CAPACITY: usize = 32;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub struct HostConfig {
    pub node: PathBuf,
    pub adapter: PathBuf,
    pub working_directory: PathBuf,
    pub data_directory: PathBuf,
    pub env_file: Option<PathBuf>,
}

pub enum RequestCommand {
    Health,
    Snapshot,
    Submit {
        request_id: Uuid,
        conversation_id: Uuid,
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentReadiness {
    Ready,
    NotConfigured,
    Misconfigured,
    Unavailable,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Health {
    pub schema_version: u8,
    pub service: String,
    pub status: String,
    pub runtime: String,
    pub agent: AgentReadiness,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Admission {
    pub schema_version: u8,
    pub conversation_id: Uuid,
    pub request_id: Uuid,
    pub durable: bool,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Snapshot {
    pub schema_version: u8,
    pub conversation_id: Uuid,
    pub requests: Vec<RequestState>,
    pub progress: Progress,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RequestState {
    pub request_id: Uuid,
    pub message: String,
    pub durable: bool,
    pub outcome: Outcome,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", deny_unknown_fields)]
pub enum Outcome {
    Pending,
    Answered { answer: String },
    Failed { code: String },
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Progress {
    pub durable: bool,
    pub observed_at: String,
    pub agent: AgentReadiness,
    pub state: ProgressState,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProgressState {
    Idle,
    Working,
    AwaitingConfiguration,
    Unavailable,
}

#[derive(Debug)]
pub enum HostEvent {
    Connected,
    Health(Health),
    Snapshot(Snapshot),
    Admitted(Admission),
    Error { request_id: Uuid, code: String },
    Disconnected(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    schema_version: u8,
    request_id: Uuid,
    #[serde(flatten)]
    command: WireCommand,
}
#[derive(Serialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
enum WireCommand {
    Handshake(Empty),
    Health(Empty),
    Snapshot(Empty),
    Submit(Submit),
    Shutdown(Empty),
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Submit {
    conversation_id: Uuid,
    message: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Response {
    schema_version: u8,
    request_id: Uuid,
    #[serde(rename = "type")]
    kind: String,
    payload: serde_json::Value,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Handshake {
    protocol: String,
    max_frame_bytes: usize,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Closed {
    closed: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoteError {
    code: String,
}

pub struct Host {
    commands: SyncSender<Request>,
    events: Receiver<HostEvent>,
    stopping: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    child_id: u32,
    disconnection_reported: AtomicBool,
}

impl Host {
    pub fn spawn(config: HostConfig) -> io::Result<Self> {
        for path in [
            &config.node,
            &config.adapter,
            &config.working_directory,
            &config.data_directory,
        ] {
            if !path.is_absolute() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Host paths must be absolute",
                ));
            }
        }
        if config.env_file.as_ref().is_some_and(|p| !p.is_absolute()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Engine env path must be absolute",
            ));
        }
        let mut command = Command::new(&config.node);
        command.env_clear();
        for key in ["HOME", "TMPDIR", "LANG", "LC_ALL"] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        if let Some(path) = config.env_file {
            command.arg(format!("--env-file-if-exists={}", path.display()));
        }
        command
            .arg(&config.adapter)
            .current_dir(config.working_directory)
            .env("WIVYN_DATA_DIRECTORY", config.data_directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let child = command.spawn()?;
        let child_id = child.id();
        let (commands, command_rx) = mpsc::sync_channel(QUEUE_CAPACITY);
        let (event_tx, events) = mpsc::sync_channel(QUEUE_CAPACITY);
        let stopping = Arc::new(AtomicBool::new(false));
        let stop = stopping.clone();
        let worker = thread::spawn(move || supervise(child, command_rx, event_tx, stop));
        Ok(Self {
            commands,
            events,
            stopping,
            worker: Some(worker),
            child_id,
            disconnection_reported: AtomicBool::new(false),
        })
    }

    pub fn send(&self, command: RequestCommand) -> Result<Uuid, String> {
        let (id, command) = match command {
            RequestCommand::Health => (Uuid::new_v4(), WireCommand::Health(Empty {})),
            RequestCommand::Snapshot => (Uuid::new_v4(), WireCommand::Snapshot(Empty {})),
            RequestCommand::Submit {
                request_id,
                conversation_id,
                message,
            } => {
                let message = message.trim().to_string();
                if message.is_empty() || message.encode_utf16().count() > 4_000 {
                    return Err("Message must contain 1 to 4000 characters".into());
                }
                (
                    request_id,
                    WireCommand::Submit(Submit {
                        conversation_id,
                        message,
                    }),
                )
            }
        };
        self.commands
            .try_send(Request {
                schema_version: 1,
                request_id: id,
                command,
            })
            .map_err(|_| "Engine disconnected or request queue full".to_string())?;
        Ok(id)
    }

    pub fn try_recv(&self) -> Option<HostEvent> {
        match self.events.try_recv() {
            Ok(event) => {
                if matches!(event, HostEvent::Disconnected(_)) {
                    self.disconnection_reported.store(true, Ordering::Relaxed);
                }
                Some(event)
            }
            Err(mpsc::TryRecvError::Disconnected)
                if !self.disconnection_reported.swap(true, Ordering::Relaxed) =>
            {
                Some(HostEvent::Disconnected("Engine worker stopped".into()))
            }
            _ => None,
        }
    }

    pub fn child_id(&self) -> u32 {
        self.child_id
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    read_frame_observed(reader, None)
}

fn read_frame_observed(
    reader: &mut impl BufRead,
    started: Option<&Mutex<Option<Instant>>>,
) -> io::Result<Option<Vec<u8>>> {
    let mut frame = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if frame.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Incomplete IPC frame",
                ))
            };
        }
        if frame.is_empty() {
            if let Some(started) = started {
                *started.lock().expect("frame deadline mutex") = Some(Instant::now());
            }
        }
        let count = available
            .iter()
            .position(|b| *b == b'\n')
            .map_or(available.len(), |i| i + 1);
        let complete = available[count - 1] == b'\n';
        let payload_bytes = frame.len() + count - usize::from(complete);
        if payload_bytes > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Oversize IPC frame",
            ));
        }
        frame.extend_from_slice(&available[..count]);
        reader.consume(count);
        if complete {
            if let Some(started) = started {
                *started.lock().expect("frame deadline mutex") = None;
            }
            return Ok(Some(frame));
        }
    }
}

fn kind(command: &WireCommand) -> &'static str {
    match command {
        WireCommand::Handshake(_) => "handshake",
        WireCommand::Health(_) => "health",
        WireCommand::Snapshot(_) => "snapshot",
        WireCommand::Submit(_) => "submit",
        WireCommand::Shutdown(_) => "shutdown",
    }
}

fn decode(frame: &[u8], expected: &str) -> Result<(Uuid, HostEvent), ()> {
    let response: Response = serde_json::from_slice(frame).map_err(|_| ())?;
    if response.schema_version != 1 || (response.kind != expected && response.kind != "error") {
        return Err(());
    }
    let event = match response.kind.as_str() {
        "handshake" => {
            let p: Handshake = serde_json::from_value(response.payload).map_err(|_| ())?;
            if p.protocol != "wivyn-desktop" || p.max_frame_bytes != MAX_FRAME_BYTES {
                return Err(());
            }
            HostEvent::Connected
        }
        "health" => {
            let p: Health = serde_json::from_value(response.payload).map_err(|_| ())?;
            if p.schema_version != 1
                || p.service != "wivyn-engine"
                || p.status != "ok"
                || p.runtime != "pi-durable"
            {
                return Err(());
            }
            HostEvent::Health(p)
        }
        "snapshot" => {
            let p: Snapshot = serde_json::from_value(response.payload).map_err(|_| ())?;
            if p.schema_version != 1 || p.progress.durable || !valid_timestamp(&p.progress.observed_at) || p.requests.iter().any(|r| !r.durable || matches!(&r.outcome, Outcome::Failed { code } if code != "provider_failed")) { return Err(()); }
            HostEvent::Snapshot(p)
        }
        "submit" => {
            let p: Admission = serde_json::from_value(response.payload).map_err(|_| ())?;
            if p.schema_version != 1 || !p.durable || p.request_id != response.request_id {
                return Err(());
            }
            HostEvent::Admitted(p)
        }
        "shutdown" => {
            let p: Closed = serde_json::from_value(response.payload).map_err(|_| ())?;
            if !p.closed {
                return Err(());
            }
            HostEvent::Disconnected("Engine shut down".into())
        }
        "error" => {
            let p: RemoteError = serde_json::from_value(response.payload).map_err(|_| ())?;
            if ![
                "agent_not_configured",
                "runtime_unavailable",
                "unknown_conversation",
                "request_id_conflict",
                "internal_error",
                "response_too_large",
            ]
            .contains(&p.code.as_str())
            {
                return Err(());
            }
            HostEvent::Error {
                request_id: response.request_id,
                code: p.code,
            }
        }
        _ => return Err(()),
    };
    Ok((response.request_id, event))
}

fn valid_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 20
        || bytes.len() > 30
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes.last() != Some(&b'Z')
    {
        return false;
    }
    let number = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = bytes.get(range)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        number(0..4),
        number(5..7),
        number(8..10),
        number(11..13),
        number(14..16),
        number(17..19),
    ) else {
        return false;
    };
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    if day == 0 || day > days || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    bytes.len() == 20
        || (bytes.len() >= 22
            && bytes[19] == b'.'
            && bytes[20..bytes.len() - 1].iter().all(u8::is_ascii_digit))
}

fn supervise(
    mut child: std::process::Child,
    commands: Receiver<Request>,
    events: SyncSender<HostEvent>,
    stop: Arc<AtomicBool>,
) {
    let stdout = child.stdout.take().expect("piped stdout");
    let mut stdin = child.stdin.take().expect("piped stdin");
    let (frames_tx, frames) = mpsc::sync_channel(QUEUE_CAPACITY);
    let frame_started = Arc::new(Mutex::new(None));
    let reader_started = frame_started.clone();
    let reader = thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let result = read_frame_observed(&mut reader, Some(&reader_started));
            let end = !matches!(result, Ok(Some(_)));
            if frames_tx.try_send(result).is_err() || end {
                break;
            }
        }
    });
    let (writes, write_rx) = mpsc::sync_channel::<Vec<u8>>(QUEUE_CAPACITY);
    let writer = thread::spawn(move || {
        while let Ok(frame) = write_rx.recv() {
            if stdin.write_all(&frame).and_then(|_| stdin.flush()).is_err() {
                break;
            }
        }
    });
    let mut pending = HashMap::<Uuid, (&'static str, Instant, Option<Uuid>)>::new();
    let mut closing = None;
    let mut connected = false;
    let mut reason = "Engine exited. A crash may leave an ownership lock; verify the previous owner before manual recovery.";
    let enqueue = |request: Request,
                   pending: &mut HashMap<Uuid, (&'static str, Instant, Option<Uuid>)>|
     -> Result<(), ()> {
        let limit = if matches!(request.command, WireCommand::Shutdown(_)) {
            QUEUE_CAPACITY
        } else {
            QUEUE_CAPACITY - 1
        };
        if pending.len() >= limit || pending.contains_key(&request.request_id) {
            return Err(());
        }
        let mut frame = serde_json::to_vec(&request).map_err(|_| ())?;
        if frame.len() > MAX_FRAME_BYTES {
            return Err(());
        }
        frame.push(b'\n');
        writes.try_send(frame).map_err(|_| ())?;
        let conversation = match &request.command {
            WireCommand::Submit(p) => Some(p.conversation_id),
            _ => None,
        };
        pending.insert(
            request.request_id,
            (kind(&request.command), Instant::now(), conversation),
        );
        Ok(())
    };
    let make = |command| Request {
        schema_version: 1,
        request_id: Uuid::new_v4(),
        command,
    };
    let _ = enqueue(make(WireCommand::Handshake(Empty {})), &mut pending);
    loop {
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        if stop.load(Ordering::Acquire) && closing.is_none() {
            closing = Some(Instant::now());
            let _ = enqueue(make(WireCommand::Shutdown(Empty {})), &mut pending);
        }
        if closing.is_some_and(|time: Instant| time.elapsed() > CLOSE_TIMEOUT) {
            reason = "Engine shutdown deadline exceeded";
            break;
        }
        if frame_started
            .lock()
            .expect("frame deadline mutex")
            .is_some_and(|started: Instant| started.elapsed() > REQUEST_TIMEOUT)
        {
            reason = "Engine partial frame deadline exceeded";
            break;
        }
        if pending
            .values()
            .any(|(_, start, _)| start.elapsed() > REQUEST_TIMEOUT)
        {
            reason = "Engine request deadline exceeded";
            break;
        }
        if connected && closing.is_none() {
            if let Ok(request) = commands.try_recv() {
                let id = request.request_id;
                if enqueue(request, &mut pending).is_err() {
                    if events
                        .try_send(HostEvent::Error {
                            request_id: id,
                            code: "backpressure".into(),
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        match frames.recv_timeout(Duration::from_millis(10)) {
            Ok(Ok(Some(frame))) => {
                let envelope: Response = match serde_json::from_slice(&frame) {
                    Ok(r) => r,
                    Err(_) => {
                        reason = "Invalid Engine IPC frame";
                        break;
                    }
                };
                let Some((expected, _, conversation)) = pending.remove(&envelope.request_id) else {
                    reason = "Unmatched Engine response";
                    break;
                };
                let (_, event) = match decode(&frame, expected) {
                    Ok(event) => event,
                    Err(_) => {
                        reason = "Invalid Engine response";
                        break;
                    }
                };
                if let HostEvent::Admitted(admission) = &event {
                    if Some(admission.conversation_id) != conversation {
                        reason = "Unmatched Engine conversation";
                        break;
                    }
                }
                if matches!(event, HostEvent::Connected) {
                    connected = true;
                    if enqueue(make(WireCommand::Health(Empty {})), &mut pending).is_err()
                        || enqueue(make(WireCommand::Snapshot(Empty {})), &mut pending).is_err()
                    {
                        break;
                    }
                }
                let handshake_failed =
                    expected == "handshake" && matches!(event, HostEvent::Error { .. });
                if events.try_send(event).is_err() {
                    reason = "Engine event queue full";
                    break;
                }
                if handshake_failed {
                    reason = "Engine handshake rejected";
                    break;
                }
            }
            Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                reason = "Engine IPC closed or exceeded frame limit";
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    drop(writes);
    let _ = child.kill();
    let _ = child.wait();
    let _ = writer.join();
    let _ = reader.join();
    let _ = events.try_send(HostEvent::Disconnected(reason.into()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn framing_is_bounded_and_requires_newline() {
        assert!(read_frame(&mut &b"{}"[..]).is_err());
        assert!(read_frame(&mut &vec![b'x'; MAX_FRAME_BYTES + 1][..]).is_err());
        assert_eq!(
            read_frame(&mut &b"{}\nrest"[..]).unwrap(),
            Some(b"{}\n".to_vec())
        );
    }
    #[test]
    fn frame_limit_excludes_one_trailing_newline() {
        let mut exact = vec![b'x'; MAX_FRAME_BYTES];
        exact.push(b'\n');
        assert_eq!(read_frame(&mut &exact[..]).unwrap(), Some(exact.clone()));
        let mut chunked = BufReader::with_capacity(8192, &exact[..]);
        assert_eq!(read_frame(&mut chunked).unwrap(), Some(exact));
        let mut oversize = vec![b'x'; MAX_FRAME_BYTES + 1];
        oversize.push(b'\n');
        assert!(read_frame(&mut &oversize[..]).is_err());
        assert!(read_frame(&mut BufReader::with_capacity(8192, &oversize[..])).is_err());
    }

    #[test]
    fn responses_reject_unknown_fields_and_wrong_contract() {
        let id = Uuid::new_v4();
        let good = format!(
            r#"{{"schemaVersion":1,"requestId":"{id}","type":"handshake","payload":{{"protocol":"wivyn-desktop","maxFrameBytes":1048576}}}}"#
        );
        assert!(decode(good.as_bytes(), "handshake").is_ok());
        assert!(decode(good.as_bytes(), "health").is_err());
        assert!(decode(good.replace("1048576", "2").as_bytes(), "handshake").is_err());
        assert!(
            decode(
                good.replace("\"protocol\":", "\"secret\":true,\"protocol\":")
                    .as_bytes(),
                "handshake"
            )
            .is_err()
        );
        assert!(
            decode(
                good.replace("\"schemaVersion\":1", "\"schemaVersion\":2")
                    .as_bytes(),
                "handshake"
            )
            .is_err()
        );
    }
    #[test]
    fn observed_time_requires_valid_iso_calendar_date() {
        assert!(valid_timestamp("2026-10-14T16:35:50.123Z"));
        assert!(valid_timestamp("2024-02-29T00:00:00Z"));
        for invalid in [
            "garbageZ",
            "2026-02-29T00:00:00Z",
            "2026-10-14T25:00:00Z",
            "2026-10-14T00:00:00.Z",
        ] {
            assert!(!valid_timestamp(invalid));
        }
    }

    fn fixture(source: &str) -> (Host, PathBuf) {
        let node = std::env::var_os("WIVYN_TEST_NODE")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::split_paths(&std::env::var_os("PATH")?)
                    .map(|p| p.join("node"))
                    .find(|p| p.is_file())
            })
            .expect("Node is required for process lifecycle tests")
            .canonicalize()
            .unwrap();
        let directory = std::env::temp_dir().join(format!("wivyn-host-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let adapter = directory.join("fixture.cjs");
        std::fs::write(&adapter, source).unwrap();
        let host = Host::spawn(HostConfig {
            node,
            adapter,
            working_directory: directory.clone(),
            data_directory: directory.clone(),
            env_file: None,
        })
        .unwrap();
        (host, directory)
    }

    fn disconnected(host: &Host, limit: Duration) -> String {
        let start = Instant::now();
        while start.elapsed() < limit {
            if let Some(HostEvent::Disconnected(reason)) = host.try_recv() {
                return reason;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("Host did not report disconnect within its deadline");
    }

    #[test]
    fn exited_and_malformed_children_are_isolated() {
        for source in [
            "process.exit(3)",
            "process.stdout.write('not-json\\n');setInterval(()=>{},1000)",
            "process.stdout.write(JSON.stringify({schemaVersion:1,requestId:'00000000-0000-0000-0000-000000000000',type:'handshake',payload:{protocol:'wivyn-desktop',maxFrameBytes:1048576}})+'\\n');setInterval(()=>{},1000)",
        ] {
            let (host, directory) = fixture(source);
            disconnected(&host, Duration::from_secs(2));
            drop(host);
            std::fs::remove_dir_all(directory).unwrap();
        }
    }

    #[test]
    fn stalled_child_times_out_and_drop_reaps() {
        let (host, directory) = fixture("setInterval(()=>{},1000)");
        assert!(disconnected(&host, Duration::from_secs(7)).contains("deadline"));
        let id = host.child_id();
        drop(host);
        #[cfg(unix)]
        assert!(
            !Command::new("/bin/kill")
                .args(["-0", &id.to_string()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn idle_partial_stdout_frame_times_out_without_pending_request() {
        let source = r#"
let buffered = '';
process.stdin.on('data', chunk => {
  buffered += chunk;
  let end;
  while ((end = buffered.indexOf('\n')) >= 0) {
    const request = JSON.parse(buffered.slice(0, end));
    buffered = buffered.slice(end + 1);
    let payload;
    if (request.type === 'handshake') payload = {protocol:'wivyn-desktop',maxFrameBytes:1048576};
    if (request.type === 'health') payload = {schemaVersion:1,service:'wivyn-engine',status:'ok',runtime:'pi-durable',agent:'not_configured'};
    if (request.type === 'snapshot') {
      payload = {schemaVersion:1,conversationId:'00000000-0000-0000-0000-000000000000',requests:[],progress:{durable:false,observedAt:new Date().toISOString(),agent:'not_configured',state:'idle'}};
      setTimeout(() => process.stdout.write('{'), 100);
    }
    if (payload) process.stdout.write(JSON.stringify({...request,payload}) + '\n');
  }
});
"#;
        let (host, directory) = fixture(source);
        assert!(disconnected(&host, Duration::from_secs(7)).contains("partial frame deadline"));
        drop(host);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn drop_requests_graceful_shutdown_before_reaping() {
        let source = r#"
const fs = require('node:fs');
let buffered = '';
process.stdin.on('data', chunk => {
  buffered += chunk;
  let end;
  while ((end = buffered.indexOf('\n')) >= 0) {
    const request = JSON.parse(buffered.slice(0, end));
    buffered = buffered.slice(end + 1);
    if (request.type === 'handshake') {
      process.stdout.write(JSON.stringify({...request, payload:{protocol:'wivyn-desktop',maxFrameBytes:1048576}}) + '\n');
    }
    if (request.type === 'shutdown') {
      fs.writeFileSync('closed', 'graceful');
      process.stdout.write(JSON.stringify({...request,payload:{closed:true}}) + '\n', () => process.exit(0));
    }
  }
});
"#;
        let (host, directory) = fixture(source);
        let id = host.child_id();
        drop(host);
        assert_eq!(
            std::fs::read_to_string(directory.join("closed")).unwrap(),
            "graceful"
        );
        #[cfg(unix)]
        assert!(
            !Command::new("/bin/kill")
                .args(["-0", &id.to_string()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn saturated_requests_reserve_capacity_for_graceful_shutdown() {
        let source = r#"
const fs = require('node:fs');
let buffered = '';
let healthCount = 0;
process.stdin.on('data', chunk => {
  buffered += chunk;
  let end;
  while ((end = buffered.indexOf('\n')) >= 0) {
    const request = JSON.parse(buffered.slice(0, end));
    buffered = buffered.slice(end + 1);
    let payload;
    if (request.type === 'handshake') payload = {protocol:'wivyn-desktop',maxFrameBytes:1048576};
    if (request.type === 'health' && healthCount++ === 0) payload = {schemaVersion:1,service:'wivyn-engine',status:'ok',runtime:'pi-durable',agent:'not_configured'};
    if (request.type === 'snapshot') payload = {schemaVersion:1,conversationId:'00000000-0000-0000-0000-000000000000',requests:[],progress:{durable:false,observedAt:new Date().toISOString(),agent:'not_configured',state:'idle'}};
    if (request.type === 'shutdown') {
      fs.writeFileSync('closed', 'graceful');
      process.stdout.write(JSON.stringify({...request,payload:{closed:true}}) + '\n', () => process.exit(0));
    } else if (payload) process.stdout.write(JSON.stringify({...request,payload}) + '\n');
  }
});
"#;
        let (host, directory) = fixture(source);
        let start = Instant::now();
        loop {
            assert!(start.elapsed() < Duration::from_secs(2));
            if matches!(host.try_recv(), Some(HostEvent::Snapshot(_))) {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        for _ in 0..QUEUE_CAPACITY {
            host.send(RequestCommand::Health).unwrap();
        }
        let start = Instant::now();
        loop {
            assert!(start.elapsed() < Duration::from_secs(2));
            if matches!(host.try_recv(), Some(HostEvent::Error { code, .. }) if code == "backpressure")
            {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        drop(host);
        assert_eq!(
            std::fs::read_to_string(directory.join("closed")).unwrap(),
            "graceful"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn drop_has_bounded_shutdown_and_reaps_unresponsive_child() {
        let (host, directory) = fixture("setInterval(()=>{},1000)");
        let id = host.child_id();
        let start = Instant::now();
        drop(host);
        assert!(start.elapsed() < Duration::from_secs(3));
        #[cfg(unix)]
        assert!(
            !Command::new("/bin/kill")
                .args(["-0", &id.to_string()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        );
        std::fs::remove_dir_all(directory).unwrap();
    }
}
