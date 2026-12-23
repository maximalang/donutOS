"""Offline test of the actual MCP tools/call arm and full first-stage feedback handler.
The transport fixture parses JSON-RPC requests; the upstream handler is a counting stub.
No browser, session/account, diagnostics, real data or network is opened. Requires cached serde_json.
"""
from pathlib import Path
import os, re, subprocess, tempfile
ROOT=Path(__file__).resolve().parents[1]
server=(ROOT/"src-tauri/src/mcp_server.rs").read_text(encoding="utf-8")
transport=(ROOT/"src-tauri/src/feedback.rs").read_text(encoding="utf-8")
def one(rx, text):
    hits=re.findall(rx,text,re.S)
    if len(hits)!=1:raise RuntimeError("The reviewed source shape has changed")
    return hits[0]
arm=one(r'("send_feedback" => self\.handle_send_feedback\(caller, arguments\)\.await,)',server)
handler=one(r'(  async fn handle_send_feedback\(.*?\n  \})\n\n  async fn handle_upstream_feedback',server)
gate=one(r'(pub\(crate\) fn require_feedback_delivery\(\).*?\n\})',transport)
src=r'''
use std::sync::atomic::{AtomicUsize,Ordering};
type McpCaller<'a>=&'a str;
#[derive(Debug)] struct McpError{code:i32,message:String,data:Option<serde_json::Value>}
fn backend_error(s:&str)->String{s.to_owned()}
mod feedback { GATE }
struct McpServer;
static UPSTREAM_CALLS:AtomicUsize=AtomicUsize::new(0);
impl McpServer {
    async fn call(&self, raw:&str)->Result<serde_json::Value,McpError>{
        let r:serde_json::Value=serde_json::from_str(raw).unwrap();
        assert_eq!(r["jsonrpc"],"2.0");assert_eq!(r["method"],"tools/call");
        let caller="inert-session";let name=r["params"]["name"].as_str().unwrap();
        let arguments=&r["params"]["arguments"];
        match name { ARM _=>panic!("unsupported fixture method") }
    }
    HANDLER
    async fn handle_upstream_feedback(&self,_:McpCaller<'_>,_:&serde_json::Value)->Result<serde_json::Value,McpError>{
        UPSTREAM_CALLS.fetch_add(1,Ordering::SeqCst);Ok(serde_json::json!({"stub":true}))
    }
}
fn ready<F:std::future::Future>(f:F)->F::Output{
  let mut f=Box::pin(f);let mut cx=std::task::Context::from_waker(std::task::Waker::noop());
  match f.as_mut().poll(&mut cx){std::task::Poll::Ready(v)=>v,_=>panic!("unexpected IO")}
}
#[test] fn actual_feedback_dispatch_with_and_without_logs(){
  let s=McpServer;for id in 1..=16{
    let args=if id%2==0{serde_json::json!({"message":"synthetic fixture","include_logs":true})}else{serde_json::json!({})};
    let msg=serde_json::json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"send_feedback","arguments":args}});
    let r=ready(s.call(&msg.to_string()));
    if cfg!(feature="free"){let e=r.unwrap_err();assert_eq!(e.code,-32000);assert!(!e.message.is_empty());assert_eq!(e.data.unwrap()["code"],"FEEDBACK_DISABLED_FOR_DISTRIBUTION");}
    else{assert!(r.is_ok())}
  }
  assert_eq!(UPSTREAM_CALLS.load(Ordering::SeqCst),if cfg!(feature="free"){0}else{16});
}
'''.replace("GATE",gate).replace("ARM",arm).replace("HANDLER",handler)
with tempfile.TemporaryDirectory(prefix="donut-owned-feedback-dispatch-") as d:
    p=Path(d); (p/"src").mkdir(); (p/"src/lib.rs").write_text(src,encoding="utf-8")
    (p/"Cargo.toml").write_text('[package]\nname="owned_feedback_fixture"\nversion="0.0.0"\nedition="2021"\n[features]\nfree=[]\n[dependencies]\nserde_json="1"\n',encoding="utf-8")
    env=dict(os.environ,CARGO_TARGET_DIR=str(p/"target"),CARGO_NET_OFFLINE="true")
    for flavor in [[],["--features","free"]]:
        subprocess.run(["cargo","test","--offline","--quiet","--lib",*flavor],cwd=p,env=env,check=True)
    print("Both distributions passed 16 synthetic JSON-RPC requests each; owned delivery calls: 0.")
