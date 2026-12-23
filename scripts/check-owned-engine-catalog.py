"""Run the exact cache-first commands and native source guards in an inert Rust fixture.
No access to a user's registry, real engines, browser processes or network. A remote
provider, cache reads and spawned tasks are separately counted instead of performed.
"""
from pathlib import Path
import re, subprocess, tempfile
ROOT=Path(__file__).resolve().parents[1]
manager=(ROOT/"src-tauri/src/browser_version_manager.rs").read_text(encoding="utf-8")
registry=(ROOT/"src-tauri/src/downloaded_browsers_registry.rs").read_text(encoding="utf-8")
downloader=(ROOT/"src-tauri/src/downloader.rs").read_text(encoding="utf-8")
api=(ROOT/"src-tauri/src/api_client.rs").read_text(encoding="utf-8")
def method(s,name,level):
    prefix=" "*level
    rx=r"^"+prefix+r"(?:pub(?:\(crate\))? )?(?:async )?fn "+name+r"\([^)]*\).*?^"+prefix+r"\}"
    hits=re.findall(rx,s,re.M|re.S)
    if len(hits)!=1: raise RuntimeError("The reviewed source shape has changed: "+name)
    return hits[0]
src=r'''
#![allow(dead_code,private_interfaces)]
use std::{future::Future, sync::atomic::{AtomicUsize,AtomicBool,Ordering::SeqCst}};
type E=Box<dyn std::error::Error+Send+Sync>;
struct ApiClient; struct BrowserVersionManager {api_client:ApiClient}
#[derive(Clone,Debug)]struct BrowserVersionInfo{version:String,date:String}
struct BrowserRelease{version:String,date:String}
#[derive(Debug)]struct BrowserVersionsResult{versions:Vec<String>,new_versions_count:Option<usize>,total_versions_count:usize}
struct DownloadInfo;
struct WayfernVersionInfo; mod tauri{pub struct AppHandle;}
mod browser_version_manager{pub(super) use super::BrowserVersionManager;}
static DIRECT:AtomicUsize=AtomicUsize::new(0);
static RAW:AtomicUsize=AtomicUsize::new(0);
async fn download_browser_from_source(_:tauri::AppHandle,_:String,_:String)->Result<String,String>{DIRECT.fetch_add(1,SeqCst);Ok("fixture".to_string())}
#[derive(serde::Deserialize)] struct RegistryData{browsers:std::collections::HashMap<String,std::collections::HashMap<String,DownloadedBrowserInfo>>}
#[derive(serde::Deserialize)] struct DownloadedBrowserInfo{browser:String,version:String,file_path:std::path::PathBuf}
static NET:AtomicUsize=AtomicUsize::new(0); static CACHE:AtomicUsize=AtomicUsize::new(0);
static SPAWN:AtomicUsize=AtomicUsize::new(0);static WARM:AtomicBool=AtomicBool::new(false);
struct Status; static BACKGROUND_UPDATE:Status=Status;
impl Status{fn succeeded(&self){}fn failed(&self,_:std::fmt::Arguments<'_>){}}
mod log_redaction{pub fn text(s:&str)->&str{s}}
mod tokio{pub fn spawn<F:std::future::Future>(_:F){super::SPAWN.fetch_add(1,super::SeqCst);}}
impl ApiClient{
 RAWENTRY
 async fn fetch_publisher_engine_metadata(&self,_:bool)->Result<WayfernVersionInfo,E>{RAW.fetch_add(1,SeqCst);Ok(WayfernVersionInfo)}
 fn load_cached_versions(&self,_:&str)->Option<Vec<BrowserRelease>>{CACHE.fetch_add(1,SeqCst);WARM.load(SeqCst).then(||vec![BrowserRelease{version:"old-candidate".into(),date:"".into()}])}
 fn is_cache_expired(&self,_:&str)->bool{CACHE.fetch_add(1,SeqCst);true}
}
impl BrowserVersionManager{
 fn instance()->&'static Self{static M:BrowserVersionManager=BrowserVersionManager{api_client:ApiClient};&M}
 MANAGER
 async fn fetch_sourced_versions(&self,_:&str,_:bool)->Result<BrowserVersionsResult,E>{NET.fetch_add(1,SeqCst);Ok(BrowserVersionsResult{versions:vec![],new_versions_count:None,total_versions_count:0})}
 async fn update_sourced_versions(&self,_:&str)->Result<usize,E>{NET.fetch_add(1,SeqCst);Ok(0)}
 fn sourced_download_info(&self,_:&str,_:&str)->Result<DownloadInfo,E>{NET.fetch_add(1,SeqCst);Ok(DownloadInfo)}
}
COMMANDS
DIRECTENTRY
PRESENT
SNAPSHOT
fn ready<F:Future>(f:F)->F::Output{let mut f=Box::pin(f);let mut cx=std::task::Context::from_waker(std::task::Waker::noop());
 match f.as_mut().poll(&mut cx){std::task::Poll::Ready(r)=>r,_=>panic!("not an offline check")}}
#[test]fn block_both_cache_states_and_manual_and_explicit_routes(){
 let m=BrowserVersionManager::instance(); let name="wayfern";
 for warm in [false,true]{
  WARM.store(warm,SeqCst);
  if cfg!(feature="free"){
   for result in [ready(fetch_browser_versions_cached_first(name.to_owned())).map(|_|()),ready(fetch_browser_versions_with_count_cached_first(name.to_owned())).map(|_|())]{
     assert!(result.unwrap_err().contains("[DONUTOS_CATALOG_UNAVAILABLE]"));
   }
   assert!(ready(m.fetch_browser_versions_with_count(name,true)).is_err());
   assert!(ready(m.update_browser_versions_incrementally(name)).is_err());assert!(m.get_download_info(name,"0.0.0").is_err());
  }else{
   assert!(ready(m.update_browser_versions_incrementally(name)).is_ok());
   assert!(m.get_download_info(name,"0.0.0").is_ok());
  }
 }
 if cfg!(feature="free"){assert_eq!((CACHE.load(SeqCst),SPAWN.load(SeqCst),NET.load(SeqCst)),(0,0,0))}
 else{assert_eq!(NET.load(SeqCst),4)}
 // A different provider's ordinary source-selection behavior is untouched. No real HTTP is implemented.
 assert!(ready(m.update_browser_versions_incrementally("ordinary-provider")).is_ok());
}
#[test]fn registered_direct_download_and_raw_source_refuse_before_all_spies(){
  let m=BrowserVersionManager::instance(); let input="missing-fixture".to_owned();
  for nocache in [false,true]{
    let raw=ready(m.api_client.fetch_wayfern_version_with_caching(nocache));
    let dl=ready(download_browser(tauri::AppHandle,"wayfern".into(),input.clone()));
    assert_eq!((raw.is_err(),dl.is_err()),(cfg!(feature="free"),cfg!(feature="free")));
  }
  let expected=if cfg!(feature="free"){0}else{2};
  assert_eq!((RAW.load(SeqCst),DIRECT.load(SeqCst)),(expected,expected));
}
#[test]fn corrupt_registry_is_unknown_not_empty_and_never_repaired(){
  let f=std::path::Path::new(env!("FIXTURE_ROOT")).join("disposable-registry.json");
  assert!(read_registered_snapshot(&f,"ordinary").unwrap().is_empty());assert!(!f.exists());
  let good=br#"{"browsers":{"ordinary":{"158":{"browser":"ordinary","version":"158","file_path":"fixture"} }}}"#;
  for bad in [b"not-json".as_slice(),b"{}".as_slice(),b"{\"browsers\":[]}".as_slice()]{
     std::fs::write(&f,bad).unwrap();assert!(read_registered_snapshot(&f,"ordinary").is_err());assert_eq!(std::fs::read(&f).unwrap(),bad);
  }
  std::fs::write(&f,br#"{"browsers":{}}"#).unwrap();assert!(read_registered_snapshot(&f,"ordinary").unwrap().is_empty());
  std::fs::write(&f,good).unwrap();assert_eq!(read_registered_snapshot(&f,"ordinary").unwrap(),["158"]);
  assert_eq!(std::fs::read(&f).unwrap(),good);std::fs::remove_file(f).unwrap();
}
#[test]fn local_display_requires_actual_separate_evidence(){
 let tmp=std::path::Path::new(env!("FIXTURE_ROOT")).join("inert-inventory");std::fs::create_dir(&tmp).unwrap();
 std::fs::write(tmp.join("v2.0"),b"synthetic fixture only").unwrap();
 let calls=std::cell::Cell::new(0);
 let rows=present_registered_versions(vec!["v2.0","v1.0","../not-allowed","v2.0",""].into_iter().map(str::to_string).collect(),|v|{
 calls.set(calls.get()+1);tmp.join(v).is_file()
 });assert_eq!(rows,["v2.0"]);assert_eq!(calls.get(),2);
 std::fs::remove_file(tmp.join("v2.0")).unwrap();std::fs::remove_dir(tmp).unwrap();
}
'''
methods=["unavailable_remote_source","require_remote_source","get_cached_browser_versions","get_cached_browser_versions_detailed","should_update_cache","fetch_browser_versions_with_count","fetch_browser_versions_detailed","update_browser_versions_incrementally","get_download_info"]
cmds=["fetch_browser_versions_cached_first","fetch_browser_versions_with_count_cached_first"]
src=src.replace("MANAGER","\n".join(method(manager,n,2) for n in methods)).replace("COMMANDS","\n".join(method(manager,n,0) for n in cmds)).replace("PRESENT",method(registry,"present_registered_versions",0))
src=src.replace("SNAPSHOT",method(registry,"read_registered_snapshot",0)).replace("RAWENTRY",method(api,"fetch_wayfern_version_with_caching",2)).replace("DIRECTENTRY",method(downloader,"download_browser",0))
import os
with tempfile.TemporaryDirectory(prefix="donut-owned-catalogue-") as d:
    p=Path(d); (p/"src").mkdir(); (p/"src/lib.rs").write_text(src,encoding="utf-8")
    (p/"Cargo.toml").write_text('[package]\nname="owned_catalogue_fixture"\nversion="0.0.0"\nedition="2021"\n[features]\nfree=[]\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\n',encoding="utf-8")
    for flavor in [[],["--features","free"]]:
        subprocess.run(["cargo","test","--offline","--quiet","--lib",*flavor,"--","--test-threads=1"],cwd=p,env=dict(os.environ,FIXTURE_ROOT=d,CARGO_NET_OFFLINE="true",CARGO_TARGET_DIR=str(p/"target")),check=True)
    print("Owned cold/warm/manual/forced/direct/raw: 0 stale-cache/remote/download/refresh calls; corrupt registry remains unchanged and is not reported empty.")
