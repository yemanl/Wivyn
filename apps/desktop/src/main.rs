mod bridge;
mod input;

use bridge::{Host, HostConfig, HostEvent, Outcome, RequestCommand};
use gpui::{prelude::*, *};
use input::TextInput;
use std::{
    fs::OpenOptions,
    io::Write,
    path::PathBuf,
    time::{Duration, Instant},
};

struct Proof {
    host: Option<Host>,
    config: HostConfig,
    input: Entity<TextInput>,
    status: String,
    restarting: bool,
    pending_input: Option<(uuid::Uuid, String)>,
    conversation: Option<uuid::Uuid>,
    messages: Vec<String>,
    fixture: usize,
    scroll: UniformListScrollHandle,
    launched: Instant,
    first_frame: bool,
    health_observed: bool,
    snapshot_observed: bool,
    engine_ready_recorded: bool,
    benchmark_frames: usize,
    last_frame: Option<Instant>,
    frame_samples: Vec<f64>,
}

fn metric(name: &str, value: f64) {
    if let Some(path) = std::env::var_os("WIVYN_POC_METRICS") {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{name},{value:.4}");
        }
    }
}

impl Proof {
    fn new(config: HostConfig, launched: Instant, cx: &mut Context<Self>) -> Self {
        let input = cx.new(TextInput::new);
        let (host, status) = match Host::spawn(config.clone()) {
            Ok(host) => {
                metric("owned_engine_pid", host.child_id() as f64);
                (Some(host), "Engine starting".into())
            }
            Err(_) => (None, "Engine launch failed; inspect trusted paths".into()),
        };
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(100)).await;
                if this.update(cx, |this, cx| {
                    let mut changed = false;
                    while let Some(event) = this.host.as_ref().and_then(Host::try_recv) {
                        changed = true;
                        match event {
                            HostEvent::Connected => this.status = "Engine connected; awaiting health".into(),
                            HostEvent::Health(health) => {
                                this.health_observed = true;
                                this.status = format!("Engine connected / model {:?}", health.agent);
                            },
                            HostEvent::Snapshot(snapshot) => {
                                this.snapshot_observed = true;
                                this.conversation = Some(snapshot.conversation_id);
                                this.messages = snapshot.requests.iter().map(|request| {
                                    let result = match &request.outcome {
                                        Outcome::Pending => "Assistant: pending".to_string(),
                                        Outcome::Answered { answer } => format!("Assistant: {answer}"),
                                        Outcome::Failed { code } => format!("Assistant failed: {code}"),
                                    };
                                    format!("Request {}\nUser: {}\n{result}", request.request_id, request.message.chars().take(80).collect::<String>())
                                }).collect();
                            }
                            HostEvent::Admitted(admission) => {
                                if let Some((id, text)) = this.pending_input.take() {
                                    if id == admission.request_id && this.input.read(cx).text() == text {
                                        this.input.update(cx, |input, cx| input.clear(cx));
                                    }
                                }
                                this.status = "Input committed; refresh snapshot for answer".into();
                                if let Some(host) = &this.host { let _ = host.send(RequestCommand::Snapshot); }
                            }
                            HostEvent::Error { request_id, code } => {
                                if this.pending_input.as_ref().is_some_and(|(id, _)| *id == request_id) { this.pending_input = None; }
                                this.status = format!("Engine refused: {code}");
                            }
                            HostEvent::Disconnected(reason) => {
                                metric("engine_disconnected", 1.);
                                this.pending_input = None;
                                this.status = format!("Disconnected: {reason}. Stale lock requires manual owner verification.");
                            }
                        }
                    }
                    if this.health_observed && this.snapshot_observed && !this.engine_ready_recorded {
                        this.engine_ready_recorded = true;
                        metric("engine_ready_ms", this.launched.elapsed().as_secs_f64() * 1000.);
                    }
                    if changed { cx.notify(); }
                }).is_err() { break; }
            }
        }).detach();
        Self {
            host,
            config,
            input,
            status,
            restarting: false,
            pending_input: None,
            conversation: None,
            messages: vec![],
            fixture: std::env::var("WIVYN_POC_FIXTURE")
                .ok()
                .and_then(|s| s.parse().ok())
                .filter(|n| [1000, 10000].contains(n))
                .unwrap_or(0),
            scroll: UniformListScrollHandle::new(),
            launched,
            first_frame: true,
            health_observed: false,
            snapshot_observed: false,
            engine_ready_recorded: false,
            benchmark_frames: if std::env::var("WIVYN_POC_SCROLL").as_deref() == Ok("1") {
                600
            } else {
                0
            },
            last_frame: None,
            frame_samples: vec![],
        }
    }

    fn button(
        &self,
        id: &'static str,
        label: &'static str,
        action: impl Fn(&mut Self, &mut Window, &mut Context<Self>) + 'static,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        div()
            .id(id)
            .border_1()
            .border_color(rgb(0x777777))
            .p_2()
            .cursor_pointer()
            .child(label)
            .on_click(cx.listener(move |this, _, window, cx| action(this, window, cx)))
    }
}

impl Render for Proof {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.first_frame {
            self.first_frame = false;
            let launched = self.launched;
            window.on_next_frame(move |_, _| {
                metric(
                    "launch_to_next_frame_proxy_ms",
                    launched.elapsed().as_secs_f64() * 1000.,
                )
            });
        }
        if self.benchmark_frames > 0 {
            let now = Instant::now();
            if let Some(previous) = self.last_frame {
                self.frame_samples
                    .push(now.duration_since(previous).as_secs_f64() * 1000.);
            }
            self.last_frame = Some(now);
            self.scroll.scroll_to_item(
                (600 - self.benchmark_frames) * 13 % self.fixture.max(1),
                ScrollStrategy::Top,
            );
            self.benchmark_frames -= 1;
            if self.benchmark_frames == 0 {
                for value in self.frame_samples.drain(..) {
                    metric(
                        &format!("scroll_{}_frame_interval_proxy_ms", self.fixture),
                        value,
                    );
                }
            } else {
                let entity = cx.entity();
                window.on_next_frame(move |_, cx| entity.update(cx, |_, cx| cx.notify()));
            }
        }
        let count = if self.fixture > 0 {
            self.fixture
        } else {
            self.messages.len()
        };
        let fixture = self.fixture;
        let messages = self.messages.clone();
        div().size_full().bg(rgb(0xffffff)).text_color(rgb(0x111111)).p_3().flex().flex_col().gap_2()
            .child("Wivyn — native technical PoC (no product design)")
            .child(self.status.clone())
            .child(format!("Conversation: {}", self.conversation.map(|id| id.to_string()).unwrap_or_else(|| "awaiting snapshot".into())))
            .child(div().flex().gap_2()
                .child(self.button("snapshot", "Refresh", |this, _, _| { if let Some(host) = &this.host { let _ = host.send(RequestCommand::Snapshot); } }, cx))
                .child(self.button("restart", "Graceful restart", |this, _, cx| {
                    if this.restarting { return; }
                    let old_host = this.host.take();
                    this.restarting = true;
                    this.pending_input = None;
                    let config = this.config.clone();
                    this.status = "Engine restarting".into();
                    cx.spawn(async move |this, cx| {
                        let result = cx.background_executor().spawn(async move {
                            drop(old_host);
                            Host::spawn(config)
                        }).await;
                        let _ = this.update(cx, |this, cx| {
                            this.restarting = false;
                            match result {
                                Ok(host) => this.host = Some(host),
                                Err(_) => this.status = "Restart failed".into(),
                            }
                            cx.notify();
                        });
                    }).detach();
                    cx.notify();
                }, cx))
                .child(self.button("real", "Persisted", |this, _, cx| { this.fixture = 0; cx.notify(); }, cx))
                .child(self.button("1k", "Synthetic 1,000", |this, _, cx| { this.fixture = 1000; cx.notify(); }, cx))
                .child(self.button("10k", "Synthetic 10,000", |this, _, cx| { this.fixture = 10000; cx.notify(); }, cx))
                .child(self.button("scroll-proxy", "Scroll probe", |this, _, cx| { if this.fixture > 0 { this.benchmark_frames = 600; this.last_frame = None; this.frame_samples.clear(); cx.notify(); } }, cx)))
            .child(uniform_list("messages", count, move |range, _, _| {
                range.map(|index| div().h(px(if fixture > 0 { 76. } else { 112. })).w_full().border_b_1().border_color(rgb(0xcccccc)).overflow_hidden().p_2()
                    .child(if fixture > 0 { format!("Synthetic {index:05} / {fixture}\n中文消息 · English · 🧪\nfn proof() {{ /* local fixture */ }}") } else { messages[index].clone() }))
                    .collect::<Vec<_>>()
            }).track_scroll(&self.scroll).flex_1())
            .child(div().h(px(150.)).border_1().border_color(rgb(0x777777)).overflow_hidden().child(self.input.clone()))
            .child(self.button("submit", "Submit (Enter only adds a line)", |this, _, cx| {
                let input = this.input.read(cx);
                if input.composing() { this.status = "Finish IME composition before submitting".into(); }
                else if this.pending_input.is_some() { this.status = "Awaiting durable admission".into(); }
                else if let (Some(host), Some(conversation_id)) = (&this.host, this.conversation) {
                    let request_id = uuid::Uuid::new_v4();
                    let message = input.text();
                    match host.send(RequestCommand::Submit { request_id, conversation_id, message: message.clone() }) {
                        Ok(_) => this.pending_input = Some((request_id, message)),
                        Err(reason) => this.status = reason,
                    }
                }
                cx.notify();
            }, cx))
    }
}

fn main() {
    let launched = Instant::now();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    let node = std::env::var_os("WIVYN_POC_NODE")
        .map(PathBuf::from)
        .expect("Set WIVYN_POC_NODE to the trusted absolute Node 22.22.3 executable");
    let data_directory = std::env::var_os("WIVYN_POC_DATA")
        .map(PathBuf::from)
        .expect("Set WIVYN_POC_DATA to an isolated absolute data directory");
    let config = HostConfig {
        node,
        adapter: root.join("apps/engine/dist/desktop.js"),
        working_directory: root.clone(),
        data_directory,
        env_file: std::env::var_os("WIVYN_POC_ENGINE_ENV").map(PathBuf::from),
    };
    gpui_platform::application().run(move |cx| {
        TextInput::bind_keys(cx);
        if let Ok(duration) = std::env::var("WIVYN_POC_EXIT_AFTER_MS")
            .unwrap_or_default()
            .parse::<u64>()
        {
            cx.spawn(async move |cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(duration))
                    .await;
                let _ = cx.update(|cx| cx.quit());
            })
            .detach();
        }
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(1050.), px(760.)),
                    cx,
                ))),
                titlebar: Some(TitlebarOptions {
                    title: Some("Wivyn native PoC".into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| Proof::new(config, launched, cx));
                window.focus(&view.read(cx).input.read(cx).focus_handle(cx), cx);
                view
            },
        )
        .expect("Open native GPUI window");
        cx.activate(true);
    });
}
